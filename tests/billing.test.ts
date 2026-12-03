import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { accrual, billable, buildInvoice, previousPeriod } from '../lib/data/billing.js';
import { DELIVERY_BACKOFF_HOURS, deliverInvoices, draftInvoice, finalizeInvoice, listInvoices, retryDelivery, runBilling } from '../server/billing';
import { saveAction } from '../server/actions';
import type { Db } from '../server/db/client';
import { auditLog, invoices, notifications, orgs, testWindows, users } from '../server/db/schema';
import { createOwnOrg } from '../server/team';
import { createSampleOrg } from '../server/org';
import { freshDb } from './helpers/db';

const w = (o: Partial<{ id: string; status: string; bookedCents: number; bookedCentsBeforeReversal: number; closedAt: string; reversedAt: string | null }>) =>
  ({ id: 'w1', title: 'Overtime: kitchen', roomId: 'a', status: 'verified', method: 'diff_in_diff', bookedCents: 700, closedAt: '2026-09-10T12:00:00Z', reversedAt: null, ...o });

describe('the invoice math', () => {
  it('accrues a verified result from the day after it closed, per day of the month', () => {
    expect(accrual(w({}), '2026-09')).toMatchObject({ days: 20, cents: 2000 }); // Sep 11–30 at $7/wk = $1/day
    expect(accrual(w({}), '2026-10')).toMatchObject({ days: 31, cents: 3100 });
    expect(accrual(w({}), '2026-08').days).toBe(0);
    expect(accrual(w({ status: 'reversed', bookedCents: 0, bookedCentsBeforeReversal: 700, reversedAt: '2026-10-21T08:00:00Z' }), '2026-10')).toMatchObject({ days: 20, cents: 2000 });
  });

  it('subscription per room, fee on reconciled savings only, and what you kept', () => {
    const inv = buildInvoice({ period: '2026-10', rooms: 3, pricing: { perRoomMonthlyCents: 34900, feePct: 15 }, windows: [w({}), w({ id: 'w2', bookedCents: 1400, closedAt: '2026-10-15T00:00:00Z' })] });
    expect(inv.lines.map((l) => l.cents)).toEqual([104700, Math.round((3100 + 3200) * 0.15)]);
    expect(inv.reconciledCents).toBe(3100 + 3200);
    expect(inv.totalCents).toBe(104700 + 945);
    expect(inv.keptCents).toBe(6300 - inv.totalCents);
  });

  it('credits the fee on days already billed after a later reversal', () => {
    const billed = [{ windowId: 'w1', period: '2026-10', days: 31, from: Date.UTC(2026, 9, 1) / 864e5, to: Date.UTC(2026, 10, 1) / 864e5, cents: 3100 }];
    // Reversed Oct 21, found after October was finalized: 11 days of fee come back.
    const inv = buildInvoice({ period: '2026-11', rooms: 1, windows: [w({ status: 'reversed', bookedCents: 0, bookedCentsBeforeReversal: 700, reversedAt: '2026-10-21T00:00:00Z' })], billed });
    const credit = inv.lines.find((l) => l.kind === 'credit')!;
    expect(credit.cents).toBe(-Math.round(100 * 11 * 0.15));
    expect(credit.label).toMatch(/fee on 11 days of 2026-10 returned/);
  });

  it('previous period', () => {
    expect(previousPeriod(new Date('2026-11-02T14:00:00Z'))).toBe('2026-10');
    expect(previousPeriod(new Date('2026-01-02T14:00:00Z'))).toBe('2025-12');
  });
});

describe('what may be billed (decision D3)', () => {
  it('only a result measured against a comparison accrues; the rest are listed as shown only', () => {
    const windows = [
      { id: 'w1', title: 'Price: burger', roomId: 'a', status: 'verified', method: 'diff_in_diff', bookedCents: 700, closedAt: '2026-09-10T12:00:00Z', reversedAt: null },
      { id: 'w2', title: 'Overtime: kitchen', roomId: 'a', status: 'verified', method: 'before_after', bookedCents: 700, closedAt: '2026-09-10T12:00:00Z', reversedAt: null },
      { id: 'w3', title: 'Old result', roomId: 'a', status: 'verified', bookedCents: 700, closedAt: '2026-09-10T12:00:00Z', reversedAt: null },
    ];
    const inv = buildInvoice({ period: '2026-10', rooms: 1, windows });
    expect(inv.accruals.map((a) => a.windowId)).toEqual(['w1']);
    expect(inv.shownOnly.map((a) => a.windowId)).toEqual(['w2', 'w3']);
    expect(inv.reconciledCents).toBe(3100); // 31 days at $1 a day, one result
    expect(billable({ method: 'diff_in_diff' })).toBe(true);
    for (const m of ['before_after', null, undefined, '', 'DIFF_IN_DIFF']) expect(billable({ method: m })).toBe(false);
  });
});

describe('invoices in the database', () => {
  let db: Db;
  let orgId: string;
  const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Owner', email: 'owner@example.com' });
    orgId = (await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }, { name: 'Pier Nine', seats: 40 }] })).id;
    await db.insert(testWindows).values({
      orgId, roomId: 'harbor-grill', lever: 'overtime', metric: 'otMinutes', title: 'Overtime: Kitchen overtime', direction: 'down', baseline: 240, centsPerUnitWeek: 15,
      startedAt: '2026-08-08', guard: { avgCheckBase: 30, turnBase: 70 }, status: 'verified', method: 'diff_in_diff', bookedCents: 2800, lowCents: 2800, closedAt: new Date('2026-09-05T12:00:00Z'),
    });
  });
  afterEach(() => { delete process.env.STRIPE_SECRET_KEY; });

  it('drafts from verified tests with the group’s pricing; a draft recalculates, a final one is frozen', async () => {
    let inv = await draftInvoice(db, orgId, '2026-10');
    expect(inv.status).toBe('draft');
    expect(inv.reconciledCents).toBe(12400); // 31 days × $4/day
    expect(inv.totalCents).toBe(2 * 34900 + 1860);
    await saveAction(db, owner(), { roomId: '', key: 'pricing', value: { perRoomMonthlyCents: 29900, feePct: 10 } });
    inv = await draftInvoice(db, orgId, '2026-10');
    expect(inv.totalCents).toBe(2 * 29900 + 1240);
    await expect(finalizeInvoice(db, owner(), '2026-10')).rejects.toThrow(/hasn’t approved the 2026-10 package/);
    await saveAction(db, owner(), { roomId: '', key: 'billing', value: { status: 'disputed', note: 'line 6020' } });
    await expect(finalizeInvoice(db, owner(), '2026-10')).rejects.toThrow(/dispute open/);
    await saveAction(db, owner(), { roomId: '', key: 'billing', value: { status: 'approved', period: '2026-10' } });
    await expect(finalizeInvoice(db, { ...owner(), role: 'admin' }, '2026-10')).rejects.toThrow(/Only an owner/);
    const fin = await finalizeInvoice(db, owner(), '2026-10');
    expect(fin.status).toBe('final');
    await saveAction(db, owner(), { roomId: '', key: 'pricing', value: { perRoomMonthlyCents: 1, feePct: 1 } });
    expect((await draftInvoice(db, orgId, '2026-10')).totalCents).toBe(fin.totalCents);
    expect((await listInvoices(db, orgId)).map((i) => i.period)).toEqual(['2026-10']);
  });

  it('a reversal after a month was finalized credits it on the next one', async () => {
    await saveAction(db, owner(), { roomId: '', key: 'billing', value: { status: 'approved', period: '2026-10' } });
    await finalizeInvoice(db, owner(), '2026-10');
    await db.update(testWindows).set({ status: 'reversed', bookedCents: 0, reversedAt: new Date('2026-10-22T00:00:00Z') }).where(eq(testWindows.orgId, orgId));
    const nov = await draftInvoice(db, orgId, '2026-11');
    expect(nov.reconciledCents).toBe(0);
    const credit = (nov.lines as { kind: string; cents: number }[]).find((l) => l.kind === 'credit')!;
    expect(credit.cents).toBe(-Math.round(400 * 10 * 0.15)); // Oct 22–31 billed at $4/day
  });

  /**
   * A fake Stripe that remembers idempotency keys and what it made, like the
   * real one, and answers reads from that. `fail` may answer a status, drop
   * the connection before the request arrives ('network'), or act on the
   * request and then lose the answer ('lost'). `calls` are the calls that
   * make something; `reads` are the GETs. `forget()` stands for the day after,
   * when Stripe no longer knows the keys.
   */
  type Made = { id: string; kind: string; status?: string; hosted_invoice_url?: string | null; customer?: string; invoice?: string; email?: string; amount?: number; description?: string; metadata: Record<string, string> };
  function fakeStripe(fail: (path: string, n: number) => number | 'network' | 'lost' | null = () => null, { pageSize = 100 }: { pageSize?: number } = {}) {
    const calls: { path: string; key: string; body: string }[] = [];
    const reads: string[] = [];
    const seen = new Map<string, unknown>();
    const made: Made[] = [];
    let n = 0;
    const ids: Record<string, number> = {};
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const fetchImpl = (async (url: string, init: RequestInit = {}) => {
      const path = url.replace('https://api.stripe.com/v1/', '');
      const f = fail(path, n++);
      if (f === 'network') throw new Error('socket hang up');
      if (typeof f === 'number') return json({ error: { message: `Stripe says ${f}` } }, f);
      if ((init.method ?? 'GET') === 'GET') {
        expect((init.headers as Record<string, string>)['idempotency-key']).toBeUndefined();
        reads.push(path);
        const [name, query = ''] = path.split('?');
        const q = new URLSearchParams(query);
        if (name!.startsWith('invoices/')) {
          const inv = made.find((m) => m.kind === 'in' && m.id === name!.slice('invoices/'.length));
          return inv ? json(inv) : json({ error: { message: 'No such invoice' } }, 404);
        }
        const kind = name === 'customers' ? 'cus' : name === 'invoices' ? 'in' : 'ii';
        let rows = made.filter((m) => m.kind === kind && ['email', 'customer', 'invoice'].every((k) => !q.has(k) || m[k as 'email'] === q.get(k)));
        const after = q.get('starting_after');
        if (after) rows = rows.slice(rows.findIndex((m) => m.id === after) + 1);
        const size = Math.min(Number(q.get('limit') ?? 10), pageSize);
        return json({ object: 'list', data: rows.slice(0, size), has_more: rows.length > size });
      }
      const key = (init.headers as Record<string, string>)['idempotency-key']!;
      calls.push({ path, key, body: String(init.body) });
      if (!seen.has(key)) {
        const b = new URLSearchParams(String(init.body));
        const metadata = Object.fromEntries([...b].filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v]));
        if (path.endsWith('/finalize')) {
          const id = path.split('/')[1]!;
          ids.fin = (ids.fin ?? 0) + 1;
          let inv = made.find((m) => m.kind === 'in' && m.id === id);
          if (!inv) made.push((inv = { id, kind: 'in', metadata: {} }));
          Object.assign(inv, { status: 'open', hosted_invoice_url: `https://pay.stripe.com/i/${id.slice(3)}` });
          seen.set(key, { id, status: 'open', hosted_invoice_url: inv.hosted_invoice_url });
        } else {
          const kind = path === 'customers' ? 'cus' : path === 'invoices' ? 'in' : 'ii';
          ids[kind] = (ids[kind] ?? 0) + 1;
          const row: Made = { id: `${kind}_${ids[kind]}`, kind, metadata, ...(kind === 'in' ? { status: 'draft' } : {}), customer: b.get('customer') ?? undefined, invoice: b.get('invoice') ?? undefined, email: b.get('email') ?? undefined, amount: b.has('amount') ? Number(b.get('amount')) : undefined, description: b.get('description') ?? undefined };
          made.push(row);
          seen.set(key, row);
        }
      }
      if (f === 'lost') throw new Error('timed out');
      return json(seen.get(key));
    }) as unknown as typeof fetch;
    return { calls, reads, made, fetchImpl, created: () => ids, forget: () => seen.clear() };
  }
  const approve = () => saveAction(db, owner(), { roomId: '', key: 'billing', value: { status: 'approved', period: '2026-10' } });
  const oct = async () => (await db.select().from(invoices).where(eq(invoices.period, '2026-10')))[0]!;
  const T = new Date('2026-11-03T15:00:00Z');
  const hours = (h: number) => new Date(T.getTime() + h * 3_600_000);

  it('delivers a final invoice to Stripe with an idempotency key on every call', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    await approve();
    const s = fakeStripe();
    const fin = await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
    // Draft invoice first, then its items attached to it, then finalize.
    expect(s.calls.map((c) => c.path)).toEqual(['customers', 'invoices', 'invoiceitems', 'invoiceitems', 'invoices/in_1/finalize']);
    expect(s.calls.every((c) => c.key.startsWith('cv-'))).toBe(true);
    expect(s.calls.find((c) => c.path === 'invoices')!.body).toContain('pending_invoice_items_behavior=exclude');
    expect(s.calls.filter((c) => c.path === 'invoiceitems').every((c) => c.body.includes('invoice=in_1'))).toBe(true);
    expect(fin).toMatchObject({ status: 'final', delivery: 'sent', stripeInvoiceId: 'in_1', stripeUrl: 'https://pay.stripe.com/i/1' });
    const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
    expect((org!.meta as { stripeCustomerId: string }).stripeCustomerId).toBe('cus_1');
  });

  it('Stripe down: the invoice is still final, and delivery retries with backoff', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    await approve();
    let down = true;
    const s = fakeStripe(() => (down ? 503 : null));
    const fin = await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
    // (2026-12-03, B6.4: a 5xx may have gone through, so the error now says it will check first. Was 'Stripe says 503'.)
    expect(fin).toMatchObject({ status: 'final', delivery: 'pending', deliveryAttempts: 1, deliveryError: 'Not sure Stripe received this; checking before sending again. Stripe says 503' });
    expect(fin.nextDeliveryAt!.getTime()).toBe(hours(DELIVERY_BACKOFF_HOURS[0]!).getTime());
    expect((await db.select().from(auditLog).where(eq(auditLog.action, 'invoice.finalized'))).length).toBe(1);
    const notes = await db.select().from(notifications).where(eq(notifications.orgId, orgId));
    expect(notes.some((n) => /will retry/.test(n.title))).toBe(true);

    // Not due yet: nothing is tried.
    expect(await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: hours(0.5) })).toEqual([]);
    down = false;
    await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: hours(1) });
    expect(await oct()).toMatchObject({ status: 'final', delivery: 'sent', stripeInvoiceId: 'in_1' });
    expect(s.created()).toEqual({ cus: 1, in: 1, ii: 2, fin: 1 });
  });

  it('a crash halfway resumes where it stopped: no second Stripe invoice, no duplicate line', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    await approve();
    // Customer, invoice and the first item go through; the second item times out.
    const s = fakeStripe((path) => (path === 'invoiceitems' && s.calls.filter((c) => c.path === 'invoiceitems').length === 1 ? 'network' : null));
    await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
    expect((await oct()).deliveryProgress).toMatchObject({ customer: 'cus_1', invoice: 'in_1', items: { 0: 'ii_1' } });
    const ok = fakeStripe();
    await deliverInvoices(db, { fetchImpl: ok.fetchImpl, now: hours(1) });
    // The retry only adds the missing line and finalizes.
    expect(ok.calls.map((c) => c.path)).toEqual(['invoiceitems', 'invoices/in_1/finalize']);
    expect(ok.calls[0]!.key).toMatch(/-1$/);
    expect(await oct()).toMatchObject({ delivery: 'sent', stripeInvoiceId: 'in_1' });
  });

  it('a refusal a person must fix stops delivery at once; Retry sends it again', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    await approve();
    const s = fakeStripe((path) => (path === 'customers' ? 400 : null));
    await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
    expect(await oct()).toMatchObject({ status: 'final', delivery: 'failed', deliveryError: 'Stripe says 400', nextDeliveryAt: null });
    expect(await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: hours(48) })).toEqual([]);
    await expect(retryDelivery(db, { ...owner(), role: 'admin' }, '2026-10')).rejects.toThrow(/Only an owner/);
    const ok = fakeStripe();
    const row = await retryDelivery(db, owner(), '2026-10', { fetchImpl: ok.fetchImpl, now: hours(48) });
    expect(row).toMatchObject({ delivery: 'sent', stripeInvoiceId: 'in_1' });
  });

  it('gives up after the last backoff step and says so', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    await approve();
    const s = fakeStripe(() => 500);
    await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
    let at = T;
    for (let i = 0; i < DELIVERY_BACKOFF_HOURS.length; i++) {
      at = (await oct()).nextDeliveryAt!;
      await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: at });
    }
    expect(await oct()).toMatchObject({ delivery: 'failed', deliveryAttempts: DELIVERY_BACKOFF_HOURS.length + 1 });
    const notes = await db.select().from(notifications).where(eq(notifications.orgId, orgId));
    expect(notes.some((n) => /delivery stopped/.test(n.title))).toBe(true);
  });

  it('two deliveries racing make one Stripe invoice', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    await approve();
    const down = fakeStripe(() => 503);
    await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: down.fetchImpl, now: T });
    const s = fakeStripe();
    await Promise.all([deliverInvoices(db, { fetchImpl: s.fetchImpl, now: hours(2) }), deliverInvoices(db, { fetchImpl: s.fetchImpl, now: hours(2) })]);
    expect(s.created()).toEqual({ cus: 1, in: 1, ii: 2, fin: 1 });
    expect(await oct()).toMatchObject({ delivery: 'sent' });
  });

  describe('a call whose answer never came (B6.4)', () => {
    const progress = async () => (await oct()).deliveryProgress as { customer?: string; invoice?: string; items?: Record<string, string>; finalized?: boolean; inflight?: { step: string }; uncertain?: { step: string; why: string } };
    const lines = async () => ((await oct()).lines as { cents: number }[]).filter((l) => l.cents !== 0).length;
    /** Stripe acts on the nth call of one kind, then the answer is lost. */
    const loseAnswer = (which: (path: string) => boolean, nth = 0) => {
      let hits = 0;
      let done = false;
      const s = fakeStripe((path) => {
        if (done || path.includes('?') || !which(path) || /^invoices\/[^/]+$/.test(path)) return null;
        if (hits++ < nth) return null;
        done = true;
        return 'lost';
      });
      return s;
    };
    beforeEach(async () => { process.env.STRIPE_SECRET_KEY = 'sk_test_x'; await approve(); });

    for (const [name, which, step, nth] of [
      ['the customer', (p: string) => p === 'customers', 'customer', 0],
      ['the invoice', (p: string) => p === 'invoices', 'invoice', 0],
      ['the first line', (p: string) => p === 'invoiceitems', 'item:0', 0],
      ['the second line', (p: string) => p === 'invoiceitems', 'item:1', 1],
      ['finalize', (p: string) => p.endsWith('/finalize'), 'finalize', 0],
    ] as const) {
      it(`Stripe took ${name} and the answer timed out: the retry reads Stripe and makes nothing twice, even after the keys expire`, async () => {
        const s = loseAnswer(which, nth);
        const fin = await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
        expect(fin).toMatchObject({ status: 'final', delivery: 'pending', deliveryAttempts: 1 });
        expect(fin.deliveryError).toMatch(/^Not sure Stripe received this; checking before sending again\. /);
        expect(await progress()).toMatchObject({ uncertain: { step } });
        expect((await progress()).inflight).toBeUndefined();
        expect(s.reads).toEqual([]);
        const notes = await db.select().from(notifications).where(eq(notifications.orgId, orgId));
        expect(notes.some((n) => /not sure Stripe has it yet/.test(n.title))).toBe(true);

        // Days later Stripe has forgotten every key: only the read stands between this and a duplicate.
        s.forget();
        const before = s.calls.length;
        await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: hours(72) });
        expect(s.reads.length).toBeGreaterThan(0);
        expect(s.created()).toEqual({ cus: 1, in: 1, ii: await lines(), fin: 1 });
        expect(s.made.filter((m) => m.kind === 'cus')).toHaveLength(1);
        expect(s.made.filter((m) => m.kind === 'in')).toHaveLength(1);
        expect(s.made.filter((m) => m.kind === 'ii').map((m) => m.metadata.line).sort()).toEqual([...Array(await lines()).keys()].map(String));
        // The call that was in doubt is not sent a second time.
        expect(s.calls.slice(before).some((c) => which(c.path) && c.key === s.calls[before - 1]!.key)).toBe(false);
        expect(await oct()).toMatchObject({ delivery: 'sent', deliveryError: null, stripeInvoiceId: 'in_1', stripeUrl: 'https://pay.stripe.com/i/1' });
        expect((await progress()).uncertain).toBeUndefined();
        const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
        expect((org!.meta as { stripeCustomerId: string }).stripeCustomerId).toBe('cus_1');
      });
    }

    it('reads every page of a long list before deciding a line is missing', async () => {
      let hits = 0;
      const s = fakeStripe((path) => (path === 'invoiceitems' && hits++ === 1 ? 'lost' : null), { pageSize: 1 });
      await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
      expect(await progress()).toMatchObject({ uncertain: { step: 'item:1' } });
      s.forget();
      await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: hours(72) });
      expect(s.reads.filter((r) => r.startsWith('invoiceitems?'))).toHaveLength(2);
      expect(s.reads[1]).toContain('starting_after=ii_1');
      expect(s.created().ii).toBe(await lines());
      expect(await oct()).toMatchObject({ delivery: 'sent' });
    });

    it('a line sent before lines carried a number is matched by its text and amount', async () => {
      let hits = 0;
      const s = fakeStripe((path) => (path === 'invoiceitems' && hits++ === 0 ? 'lost' : null));
      await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
      for (const m of s.made) if (m.kind === 'ii') m.metadata = {};
      s.forget();
      await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: hours(72) });
      expect(s.created().ii).toBe(await lines());
      expect(await oct()).toMatchObject({ delivery: 'sent' });
    });

    it('the read fails: nothing is sent, it stays uncertain and backs off', async () => {
      const s = loseAnswer((p) => p === 'invoices');
      await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
      s.forget();
      const down = fakeStripe(() => 503);
      const at = (await oct()).nextDeliveryAt!;
      const [out] = await deliverInvoices(db, { fetchImpl: down.fetchImpl, now: at });
      expect(out).toMatchObject({ uncertain: true, failed: false, attempts: 2 });
      expect(down.calls).toEqual([]);
      const row = await oct();
      expect(row).toMatchObject({ delivery: 'pending', deliveryAttempts: 2 });
      expect(row.deliveryError).toMatch(/^Couldn’t check what Stripe already has, so nothing was sent again\. /);
      expect(row.nextDeliveryAt!.getTime()).toBe(at.getTime() + DELIVERY_BACKOFF_HOURS[1]! * 3_600_000);
      expect(await progress()).toMatchObject({ uncertain: { step: 'invoice' } });
      // Stripe is back: the read finds the invoice and the rest goes through once.
      await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: (await oct()).nextDeliveryAt! });
      expect(s.created()).toEqual({ cus: 1, in: 1, ii: await lines(), fin: 1 });
      expect(await oct()).toMatchObject({ delivery: 'sent', stripeInvoiceId: 'in_1' });
    });

    it('the read shows Stripe never got it: it is sent once', async () => {
      // The connection dropped before the request arrived.
      let dropped = false;
      const s = fakeStripe((path) => (path === 'invoices' && !dropped ? ((dropped = true), 'network') : null));
      await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
      expect(await progress()).toMatchObject({ customer: 'cus_1', uncertain: { step: 'invoice' } });
      await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: hours(1) });
      expect(s.reads).toEqual(['invoices?customer=cus_1&limit=100']);
      expect(s.calls.filter((c) => c.path === 'invoices')).toHaveLength(1);
      expect(s.created()).toEqual({ cus: 1, in: 1, ii: await lines(), fin: 1 });
      expect(await oct()).toMatchObject({ delivery: 'sent' });
    });

    it('a clean refusal is not uncertain: 429 retries plainly with no read, 400 stops', async () => {
      let busy = true;
      const s = fakeStripe((path) => (path === 'invoices' && busy ? 429 : null));
      const fin = await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
      expect(fin).toMatchObject({ delivery: 'pending', deliveryError: 'Stripe says 429' });
      expect((await progress()).uncertain).toBeUndefined();
      expect((await progress()).inflight).toBeUndefined();
      const notes = await db.select().from(notifications).where(eq(notifications.orgId, orgId));
      expect(notes.some((n) => /not sure/.test(n.title))).toBe(false);
      busy = false;
      await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: hours(1) });
      expect(s.reads).toEqual([]);
      expect(await oct()).toMatchObject({ delivery: 'sent' });

      const [second] = await db.insert(invoices).values({ ...(await oct()), id: undefined, period: '2026-09', delivery: 'pending', deliveryAttempts: 0, deliveryError: null, deliveryProgress: {}, nextDeliveryAt: null, stripeInvoiceId: null, stripeUrl: null }).returning();
      const no = fakeStripe((path) => (path === 'invoices' ? 400 : null));
      await deliverInvoices(db, { fetchImpl: no.fetchImpl, now: hours(2) });
      const [row] = await db.select().from(invoices).where(eq(invoices.id, second!.id));
      expect(row).toMatchObject({ delivery: 'failed', deliveryError: 'Stripe says 400' });
      expect((row!.deliveryProgress as { uncertain?: unknown; inflight?: unknown }).uncertain).toBeUndefined();
      expect((row!.deliveryProgress as { uncertain?: unknown; inflight?: unknown }).inflight).toBeUndefined();
      expect(no.reads).toEqual([]);
    });

    it('a run that died mid-call leaves its mark, and the next run reads Stripe before sending', async () => {
      // The process stops while the invoice call is out: Stripe made it, nothing after the mark was saved.
      const s = fakeStripe();
      const dies = (async (url: string, init: RequestInit) => {
        if (String(url).endsWith('/v1/invoices')) { await s.fetchImpl(url, init); return new Promise<Response>(() => {}); }
        return s.fetchImpl(url, init);
      }) as unknown as typeof fetch;
      void finalizeInvoice(db, owner(), '2026-10', { fetchImpl: dies, now: T });
      await expect.poll(() => s.created().in, { timeout: 20_000 }).toBe(1);
      expect(await progress()).toMatchObject({ customer: 'cus_1', inflight: { step: 'invoice' } });
      expect((await progress()).invoice).toBeUndefined();
      // The lease runs out, the keys are long gone.
      s.forget();
      await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: hours(72) });
      expect(s.reads).toEqual(['invoices?customer=cus_1&limit=100']);
      expect(s.created()).toEqual({ cus: 1, in: 1, ii: await lines(), fin: 1 });
      expect(await oct()).toMatchObject({ delivery: 'sent', stripeInvoiceId: 'in_1' });
      expect((await progress()).inflight).toBeUndefined();
    });

    it('after giving up it is still marked, so an owner’s Retry reads Stripe before sending', async () => {
      const s = loseAnswer((p) => p === 'invoices');
      await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
      const down = fakeStripe(() => 'network');
      for (let i = 0; i < DELIVERY_BACKOFF_HOURS.length; i++) await deliverInvoices(db, { fetchImpl: down.fetchImpl, now: (await oct()).nextDeliveryAt! });
      expect(await oct()).toMatchObject({ delivery: 'failed' });
      expect(await progress()).toMatchObject({ uncertain: { step: 'invoice' } });
      expect(down.calls).toEqual([]);
      const notes = await db.select().from(notifications).where(eq(notifications.orgId, orgId));
      expect(notes.some((n) => /delivery stopped/.test(n.title) && /checks what Stripe has before it sends anything/.test(n.body ?? ''))).toBe(true);
      s.forget();
      const row = await retryDelivery(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: hours(200) });
      expect(row).toMatchObject({ delivery: 'sent', stripeInvoiceId: 'in_1' });
      expect(s.created()).toEqual({ cus: 1, in: 1, ii: await lines(), fin: 1 });
    });

    it('never puts the Stripe key in what it saves or tells people', async () => {
      const s = fakeStripe(() => 'network');
      await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
      const notes = await db.select().from(notifications).where(eq(notifications.orgId, orgId));
      expect(JSON.stringify([await oct(), notes])).not.toContain('sk_test_x');
    });
  });

  it('a sample group is never sent to Stripe, even if its invoice were queued', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_x';
    await db.insert(users).values({ id: 'u9', name: 'S', email: 's@example.com' });
    const sample = await createSampleOrg(db, { ownerId: 'u9' });
    const guest = { orgId: sample.id, userId: 'u9', role: 'owner' as const, rooms: null };
    await saveAction(db, guest, { roomId: '', key: 'billing', value: { status: 'approved', period: '2026-10' } });
    const s = fakeStripe();
    const fin = await finalizeInvoice(db, guest, '2026-10', { fetchImpl: s.fetchImpl, now: T });
    expect(fin).toMatchObject({ status: 'final', delivery: 'none' });
    await expect(retryDelivery(db, guest, '2026-10', { fetchImpl: s.fetchImpl, now: T })).rejects.toThrow(/No 2026-10 invoice is waiting/);
    // Forced into the queue, with a call marked as in doubt: still nothing leaves, not even a read.
    await db.update(invoices).set({ delivery: 'pending', deliveryProgress: { uncertain: { step: 'invoice', at: T.toISOString(), why: 'x' }, customer: 'cus_9' } }).where(eq(invoices.id, fin.id));
    expect(await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: hours(1) })).toEqual([{ skipped: 'sample group' }]);
    expect(s.calls).toEqual([]);
    expect(s.reads).toEqual([]);
    const [row] = await db.select().from(invoices).where(eq(invoices.id, fin.id));
    expect(row).toMatchObject({ status: 'final', delivery: 'none', stripeInvoiceId: null });
  });

  it('without Stripe, a final invoice is simply final', async () => {
    await approve();
    expect(await finalizeInvoice(db, owner(), '2026-10')).toMatchObject({ status: 'final', delivery: 'none' });
  });

  it('the monthly job drafts real groups, never the sample', async () => {
    expect(await runBilling(db, orgId, '2026-10')).toMatchObject({ period: '2026-10' });
    await db.insert(users).values({ id: 'u9', name: 'S', email: 's@example.com' });
    const sample = await createSampleOrg(db, { ownerId: 'u9' });
    expect(await runBilling(db, sample.id, '2026-10')).toEqual({ skipped: 'sample group' });
    expect((await db.select().from(invoices)).length).toBe(1);
  });
});

describe('the ledger spans', () => {
  it('day, week and month are the same accrual over different spans', async () => {
    const { bookedBetween, utcDay } = await import('../lib/data/billing.js');
    const win = w({ bookedCents: 700, closedAt: '2026-10-01T12:00:00Z' });
    const d = (s: string) => utcDay(s);
    expect(bookedBetween(win, d('2026-10-01'), d('2026-10-03'))).toEqual({ days: 1, cents: 100 }); // accrues from Oct 2
    expect(bookedBetween(win, d('2026-10-01'), d('2026-11-01')).cents).toBe(3000);
    expect(bookedBetween(w({ status: 'reversed', bookedCents: 0, bookedCentsBeforeReversal: 700, closedAt: '2026-10-01T12:00:00Z', reversedAt: '2026-10-11T00:00:00Z' }), d('2026-10-01'), d('2026-11-01')).cents).toBe(900);
  });
});
