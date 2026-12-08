// A reversal is credited once. The credit is the fee on the days billed after
// the reversal, at the rate that month was charged, less anything already
// returned; an approval is for one month and one set of totals.
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { buildInvoice, creditDue, creditSource } from '../lib/data/billing.js';
import { saveAction } from '../server/actions';
import { draftInvoice, finalizeInvoice, previewInvoices, shown } from '../server/billing';
import type { Db } from '../server/db/client';
import { auditLog, invoices, testWindows, users } from '../server/db/schema';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { approveMonth, booksAgree, dataSince } from './helpers/billing';

const DAY = 864e5;
const reversed = { id: 'w1', title: 'Overtime: kitchen', roomId: 'a', status: 'reversed', bookedCents: 0, bookedCentsBeforeReversal: 700, closedAt: '2026-09-10T12:00:00Z', reversedAt: '2026-10-21T00:00:00Z' };
/** October as it was billed: 31 days at $1 a day, at the 15% fee charged then. */
const oct = { windowId: 'w1', period: '2026-10', days: 31, from: Date.UTC(2026, 9, 1) / DAY, to: Date.UTC(2026, 10, 1) / DAY, cents: 3100, feePct: 15 };
const credits = (inv: { lines: { kind: string; cents: number }[] }) => inv.lines.filter((l) => l.kind === 'credit');

describe('credit math, worked by hand', () => {
  it('11 days of October at $1 a day and 15% is 165 cents back', () => {
    expect(creditDue(oct, reversed.reversedAt, 15)).toEqual({ overDays: 11, cents: 165, feePct: 15 });
  });

  it('a replayed reversal returns nothing more on later invoices', () => {
    const nov = buildInvoice({ period: '2026-11', rooms: 1, windows: [reversed], billed: [oct] });
    expect(credits(nov).map((c) => c.cents)).toEqual([-165]);
    expect(credits(nov)[0]).toMatchObject({ windowId: 'w1', sourcePeriod: '2026-10', feePct: 15, overDays: 11 });
    // November is final; December sees the same reversal and the same billed October again.
    const credited = credits(nov).map((c: any) => ({ windowId: c.windowId, sourcePeriod: c.sourcePeriod, cents: -c.cents }));
    const dec = buildInvoice({ period: '2026-12', rooms: 1, windows: [reversed], billed: [oct], credited });
    expect(credits(dec)).toEqual([]);
    expect(nov.totalCents + dec.totalCents).toBe(2 * 34900 - 165);
  });

  it('uses the rate the month was charged, not today’s', () => {
    const now = buildInvoice({ period: '2026-11', rooms: 1, pricing: { perRoomMonthlyCents: 34900, feePct: 10 }, windows: [reversed], billed: [oct] });
    expect(credits(now).map((c) => c.cents)).toEqual([-165]); // 15% as charged, though the fee is 10% now
  });

  it('a reversal date moved earlier credits only the difference', () => {
    const credited = [{ windowId: 'w1', sourcePeriod: '2026-10', cents: 165 }];
    const earlier = { ...reversed, reversedAt: '2026-10-11T00:00:00Z' }; // 21 days after, 315 cents owed in all
    const inv = buildInvoice({ period: '2026-12', rooms: 1, windows: [earlier], billed: [oct], credited });
    expect(credits(inv).map((c) => c.cents)).toEqual([-150]);
  });

  it('credit lines written before they carried a source month are still counted', () => {
    const old = { kind: 'credit', label: 'Credit: Overtime: kitchen reversed; fee on 11 days of 2026-10 returned', cents: -165, windowId: 'w1' };
    expect(creditSource(old)).toBe('2026-10');
    const inv = buildInvoice({ period: '2026-12', rooms: 1, windows: [reversed], billed: [oct], credited: [{ windowId: 'w1', sourcePeriod: creditSource(old), cents: 165 }] });
    expect(credits(inv)).toEqual([]);
  });

  it('a month never credits its own accrual', () => {
    const inv = buildInvoice({ period: '2026-10', rooms: 1, windows: [reversed], billed: [oct] });
    expect(credits(inv)).toEqual([]);
  });
});

describe('credits and approvals in the database', () => {
  let db: Db;
  let orgId: string;
  const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
  const approve = (period: string) => approveMonth(db, owner(), period);
  const final = async (period: string) => { await approve(period); return finalizeInvoice(db, owner(), period); };
  const creditsOf = (inv: { lines: unknown }) => (inv.lines as { kind: string; cents: number }[]).filter((l) => l.kind === 'credit');
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Owner', email: 'owner@example.com' });
    orgId = (await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] })).id;
    await dataSince(db, orgId);
    await db.insert(testWindows).values({
      orgId, roomId: 'harbor-grill', lever: 'overtime', metric: 'otMinutes', title: 'Overtime: Kitchen overtime', direction: 'down', baseline: 240, centsPerUnitWeek: 15,
      startedAt: '2026-08-08', guard: { avgCheckBase: 30, turnBase: 70 }, status: 'verified', method: 'diff_in_diff', bookedCents: 2800, lowCents: 2800, closedAt: new Date('2026-09-05T12:00:00Z'),
    });
  });
  const reverse = () => db.update(testWindows).set({ status: 'reversed', bookedCents: 0, reversedAt: new Date('2026-10-22T00:00:00Z') }).where(eq(testWindows.orgId, orgId));

  it('a before/after-only result is shown and never billed (decision D3)', async () => {
    // The same verified result, measured with no comparison: the fee line is zero and the result is listed as shown only.
    await db.update(testWindows).set({ method: 'before_after' }).where(eq(testWindows.orgId, orgId));
    const oct = await draftInvoice(db, orgId, '2026-10');
    expect(oct.reconciledCents).toBe(0);
    expect(oct.totalCents).toBe(34900); // the subscription alone
    expect(oct.accruals).toEqual([]);
    // A result from before methods were recorded (null) is not billed either.
    await db.update(testWindows).set({ method: null }).where(eq(testWindows.orgId, orgId));
    expect((await draftInvoice(db, orgId, '2026-10')).reconciledCents).toBe(0);
    // Measured against a comparison, it is.
    await db.update(testWindows).set({ method: 'diff_in_diff' }).where(eq(testWindows.orgId, orgId));
    expect((await draftInvoice(db, orgId, '2026-10')).reconciledCents).toBe(12400);
  });

  it('a result billed before the rule, then reversed, still gets its credit', async () => {
    const oct = await final('2026-10');
    expect(oct.reconciledCents).toBe(12400);
    await db.update(testWindows).set({ method: 'before_after' }).where(eq(testWindows.orgId, orgId));
    await reverse();
    expect(creditsOf(await final('2026-11')).map((c) => c.cents)).toEqual([-600]);
  });

  it('looking at Billing stores nothing, and shows the same figures the draft would hold (F33)', async () => {
    const seen = await previewInvoices(db, orgId, '2026-10');
    expect(await db.select().from(invoices)).toEqual([]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ period: '2026-10', status: 'draft', unsaved: true });
    const stored = await draftInvoice(db, orgId, '2026-10');
    expect(seen[0]!.totalCents).toBe(stored.totalCents);
    expect(seen[0]!.lines).toEqual(stored.lines);
    // With a stored draft, a look shows fresh figures and still leaves the row as it was.
    await reverse();
    const before = await db.select().from(invoices);
    const again = await previewInvoices(db, orgId, '2026-10');
    expect(await db.select().from(invoices)).toEqual(before);
    expect(again).toHaveLength(1);
    expect(again[0]!.id).toBe(stored.id);
    // A final invoice is shown exactly as finalized.
    const oct = await final('2026-10');
    expect((await previewInvoices(db, orgId, '2026-10'))[0]).toEqual(shown(oct));
  });

  it('the Billing read route never drafts', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../app/api/billing/route.ts', import.meta.url), 'utf8');
    const get = src.slice(src.indexOf('export async function GET'));
    expect(get).not.toMatch(/draftInvoice|finalizeInvoice|\.insert\(|\.update\(/);
  });

  it('month close, later reversal: exactly one credit across every later invoice', async () => {
    const oct = await final('2026-10');
    expect(oct.totalCents).toBe(34900 + 1860); // $124.00 reconciled at 15%
    await reverse();
    const nov = await final('2026-11');
    expect(creditsOf(nov).map((c) => c.cents)).toEqual([-600]); // Oct 22–31 at $4 a day, 15%
    // Every later month is drafted and finalized against the same reversal: nothing more comes back.
    const dec = await final('2026-12');
    const jan = await draftInvoice(db, orgId, '2027-01');
    expect(creditsOf(dec)).toEqual([]);
    expect(creditsOf(jan)).toEqual([]);
    expect(oct.totalCents + nov.totalCents + dec.totalCents).toBe(3 * 34900 + 1860 - 600);
    const audit = await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'invoice.finalized')));
    expect(audit.flatMap((a) => (a.detail as { credits: unknown[] }).credits)).toHaveLength(1);
  });

  it('the credit keeps October’s 15% even after the fee changes', async () => {
    await final('2026-10');
    await reverse();
    await saveAction(db, owner(), { roomId: '', key: 'pricing', value: { perRoomMonthlyCents: 34900, feePct: 10 } });
    expect(creditsOf(await draftInvoice(db, orgId, '2026-11')).map((c) => c.cents)).toEqual([-600]);
  });

  it('two months finalized at the same moment: the credit lands on one of them', async () => {
    await final('2026-10');
    await reverse();
    await draftInvoice(db, orgId, '2026-11');
    await draftInvoice(db, orgId, '2026-12'); // both drafts show the credit until one is final
    await approve('2026-11');
    const [a, b] = await Promise.all([finalizeInvoice(db, owner(), '2026-11').catch((e) => e as Error), (async () => {
      // December's approval is taken against its own draft; it must not finalize with a credit November already returned.
      try { await approve('2026-12'); return await finalizeInvoice(db, owner(), '2026-12'); } catch (e) { return e as Error; }
    })()]);
    const finals = await db.select().from(invoices).where(and(eq(invoices.orgId, orgId), eq(invoices.status, 'final')));
    expect(finals.flatMap((f) => creditsOf(f)).map((c) => c.cents)).toEqual([-600]);
    // Which of the two gets there first is the scheduler's choice (a group's approval is one saved value, and since
    // B9.3g its save takes the key's lock, so December's approval can land before November's finalize reads its own).
    // Pinned on purpose instead of "November is final": at least one month is final, and a month that is not was
    // refused for its approval and for nothing else. The same race on real connections is in tests/postgres-race.test.ts.
    expect(finals.length).toBeGreaterThanOrEqual(1);
    for (const r of [a, b]) if (r instanceof Error) expect(r.message).toMatch(/hasn’t approved the 2026-1[12] package/);
  });

  it('an approval is for one month: none named, or another month’s, approves nothing', async () => {
    await expect(saveAction(db, owner(), { roomId: '', key: 'billing', value: { status: 'approved' } })).rejects.toThrow(/name the month/);
    await approve('2026-09');
    await expect(finalizeInvoice(db, owner(), '2026-10')).rejects.toThrow(/hasn’t approved the 2026-10 package/);
    expect((await draftInvoice(db, orgId, '2026-10')).status).toBe('draft');
  });

  it('a correction after the approval needs a fresh approval; totals come from the server, not the browser', async () => {
    await booksAgree(db, owner(), '2026-10');
    const saved = await saveAction(db, owner(), { roomId: '', key: 'billing', value: { status: 'approved', period: '2026-10', totalCents: 1, reconciledCents: 1 } });
    expect(saved.value).toMatchObject({ totalCents: 34900 + 1860, reconciledCents: 12400 });
    // The result is reversed mid-October after the accountant approved: the package is different now.
    await reverse();
    await expect(finalizeInvoice(db, owner(), '2026-10')).rejects.toThrow(/changed after it was approved/);
    expect((await draftInvoice(db, orgId, '2026-10')).status).toBe('draft');
    const fin = await final('2026-10');
    expect(fin.status).toBe('final');
    expect(fin.reconciledCents).toBe(400 * 21); // Oct 1–21 only
  });

  it('a look at Billing after the invoice is final never rewrites it', async () => {
    const fin = await final('2026-10');
    await reverse();
    const again = await draftInvoice(db, orgId, '2026-10');
    expect(again.status).toBe('final');
    expect(again.lines).toEqual(fin.lines);
    expect(again.totalCents).toBe(fin.totalCents);
  });
});
