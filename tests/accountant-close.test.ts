// The monthly close on the Accountant page (B6.2) and a hand-sent invoice:
// books figures cap what is billed, an approval is named, numbered and frozen,
// the subscription starts with the group's first data, and an unanswered
// Stripe call is shown as its own state (B6.4).
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { buildInvoice, invoiceCsv, invoiceNumber, reconcileLine, SHADOW_DAYS, shadowMonth, subscriptionDays, utcDay } from '../lib/data/billing.js';
import { draftInvoice, finalizeInvoice, firstDataDay, listInvoices, runBilling } from '../server/billing';
import { saveAction } from '../server/actions';
import type { Db } from '../server/db/client';
import { invoices, testWindows, users } from '../server/db/schema';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { approveMonth, booksAgree, dataSince } from './helpers/billing';

const w = { id: 'w1', title: 'Overtime: kitchen', roomId: 'a', status: 'verified', method: 'diff_in_diff', bookedCents: 700, closedAt: '2026-09-10T12:00:00Z', reversedAt: null };

describe('the close, in pure math', () => {
  it('the books cap a saving, never raise it', () => {
    expect(reconcileLine(5000, 3000)).toEqual({ cents: 3000, opCents: 5000, booksCents: 3000, capped: true });
    expect(reconcileLine(5000, 9000)).toEqual({ cents: 5000, opCents: 5000, booksCents: 9000, capped: false });
    expect(reconcileLine(5000, undefined)).toMatchObject({ cents: 5000, booksCents: null });
    const inv = buildInvoice({ period: '2026-10', rooms: 1, windows: [w], books: { w1: 1000 } });
    expect(inv.accruals[0]).toMatchObject({ cents: 1000, opCents: 3100, booksCents: 1000 });
    expect(inv.reconciledCents).toBe(1000);
    expect(inv.unreconciled).toBe(0);
    expect(buildInvoice({ period: '2026-10', rooms: 1, windows: [w] }).unreconciled).toBe(1);
  });

  it('the subscription starts after the free shadow month, prorated by day', () => {
    // First data Nov 21: the shadow month runs Nov 21 to Dec 20, so charging starts Dec 21.
    expect(SHADOW_DAYS).toBe(30);
    expect(subscriptionDays('2026-11', utcDay('2026-11-21T09:00:00Z'))).toEqual({ days: 0, of: 30, shadow: 10 });
    expect(subscriptionDays('2026-10', utcDay('2026-11-21T09:00:00Z'))).toEqual({ days: 0, of: 31, shadow: 0 });
    expect(subscriptionDays('2026-12', utcDay('2026-11-21T09:00:00Z'))).toEqual({ days: 11, of: 31, shadow: 20 });
    expect(subscriptionDays('2027-01', utcDay('2026-11-21T09:00:00Z'))).toEqual({ days: 31, of: 31, shadow: 0 });
    expect(subscriptionDays('2026-12', null)).toEqual({ days: 0, of: 31, shadow: 0 });
    const nov = buildInvoice({ period: '2026-11', rooms: 2, pricing: { perRoomMonthlyCents: 30000, feePct: 15 }, windows: [], dataFrom: utcDay('2026-11-21') });
    expect(nov.lines[0]).toMatchObject({ cents: 0, label: expect.stringMatching(/free: shadow month \(10 days this month\)/) });
    const dec = buildInvoice({ period: '2026-12', rooms: 2, pricing: { perRoomMonthlyCents: 31000, feePct: 15 }, windows: [], dataFrom: utcDay('2026-11-21') });
    expect(dec.lines[0]).toMatchObject({ cents: 22000, label: expect.stringMatching(/11 of 31 days \(after your free shadow month\)/) });
    expect(buildInvoice({ period: '2026-11', rooms: 1, windows: [], dataFrom: null }).lines[0]).toMatchObject({ cents: 0, label: expect.stringMatching(/after your free shadow month/) });
  });

  it('no fee accrues inside the shadow month, even for a verified result', () => {
    const early = { ...w, closedAt: '2026-10-01T00:00:00Z' };
    // First data Oct 1: the shadow month runs to Oct 30, so a result verified Oct 1 accrues from Oct 31 only.
    const inv = buildInvoice({ period: '2026-10', rooms: 1, windows: [early], dataFrom: utcDay('2026-10-01') });
    expect(inv.accruals).toEqual([expect.objectContaining({ days: 1 })]);
    expect(shadowMonth(utcDay('2026-10-01'), utcDay('2026-10-10'))).toEqual({ status: 'active', day: 10, of: 30, daysLeft: 21, endsDay: utcDay('2026-10-31') });
    expect(shadowMonth(utcDay('2026-10-01'), utcDay('2026-10-31')).status).toBe('over');
    expect(shadowMonth(null, utcDay('2026-10-31')).status).toBe('waiting');
  });

  it('a month still under way counts savings to today, never ahead', () => {
    const inv = buildInvoice({ period: '2026-10', rooms: 1, windows: [w], untilDay: utcDay('2026-10-09T15:00:00Z') + 1 });
    expect(inv.accruals[0]).toMatchObject({ days: 9, cents: 900 });
    expect(buildInvoice({ period: '2026-10', rooms: 1, windows: [w], untilDay: utcDay('2026-12-08') + 1 }).accruals[0]).toMatchObject({ days: 31 });
  });

  it('an invoice to send by hand: a stable number and a CSV whose total matches', () => {
    expect(invoiceNumber('1a2b3c4d-5e6f-0000-0000-000000000000', '2026-10')).toBe('CV-202610-1A2B3C4D');
    const inv = { period: '2026-10', status: 'final', lines: [{ label: 'Subscription, 1 room × $349.00', cents: 34900 }, { label: 'Fee, "15%"', cents: 465 }], totalCents: 35365 };
    const csv = invoiceCsv(inv, { group: 'Harbor', number: 'CV-1' }).split('\n');
    expect(csv[0]).toBe('Invoice,Group,Month,Status,Line,Amount (USD)');
    expect(csv[2]).toContain('"Fee, ""15%"""');
    expect(csv.at(-1)).toBe('CV-1,Harbor,2026-10,final,Total,353.65');
  });
});

describe('the close, in the database', () => {
  let db: Db;
  let orgId: string;
  const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
  const acct = () => ({ orgId, userId: 'u2', role: 'accountant' as const, rooms: null });
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'owner@example.com' }, { id: 'u2', name: 'Elena Park', email: 'elena@example.com' }]);
    orgId = (await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] })).id;
    const { memberships } = await import('../server/db/schema');
    await db.insert(memberships).values({ orgId, userId: 'u2', role: 'accountant' });
    await db.insert(testWindows).values({
      orgId, roomId: 'harbor-grill', lever: 'overtime', metric: 'otMinutes', title: 'Overtime: Kitchen overtime', direction: 'down', baseline: 240, centsPerUnitWeek: 15,
      startedAt: '2026-08-08', guard: { avgCheckBase: 30, turnBase: 70 }, status: 'verified', method: 'diff_in_diff', bookedCents: 2800, lowCents: 2800, closedAt: new Date('2026-09-05T12:00:00Z'),
    });
  });

  it('no data yet: no subscription, and the monthly job drafts nothing', async () => {
    expect(await firstDataDay(db, orgId)).toBeNull();
    expect((await draftInvoice(db, orgId, '2026-10')).lines).toMatchObject([{ kind: 'subscription', cents: 0 }, { kind: 'fee' }]);
    await db.delete(invoices);
    expect(await runBilling(db, orgId, '2026-10')).toEqual({ skipped: 'no data that month' });
    await dataSince(db, orgId, '2026-10-17T08:00:00Z');
    expect(await runBilling(db, orgId, '2026-09')).toEqual({ skipped: 'no data that month' });
    // Oct 17 is the first data: October is all shadow month, so nothing is drafted for it.
    expect(await runBilling(db, orgId, '2026-10')).toEqual({ skipped: 'shadow month' });
    const nov = await runBilling(db, orgId, '2026-11');
    expect(nov).toMatchObject({ period: '2026-11' });
    // The shadow month ends Nov 15: Nov 16 to 30 is 15 of 30 days of one room.
    const [row] = await db.select().from(invoices).where(eq(invoices.period, '2026-11'));
    expect((row!.lines as { cents: number }[])[0]!.cents).toBe(Math.round((34900 * 15) / 30));
  });

  it('an approval needs the books for every saving, names the person, and freezes the package as approved', async () => {
    await dataSince(db, orgId);
    await expect(saveAction(db, acct(), { roomId: '', key: 'billing', value: { status: 'approved', period: '2026-10' } })).rejects.toThrow(/Enter what your books show for the 1 saving/);
    // The books show less than our lower bound: the saving is billed at the books.
    await booksAgree(db, acct(), '2026-10', { [(await db.select().from(testWindows))[0]!.id]: 10000 });
    const first = await saveAction(db, acct(), { roomId: '', key: 'billing', value: { status: 'approved', period: '2026-10', by: { userId: 'u1', name: 'Forged' }, version: 99 } });
    expect(first.value).toMatchObject({ status: 'approved', period: '2026-10', version: 1, by: { userId: 'u2', name: 'Elena Park' }, reconciledCents: 10000, totalCents: 34900 + 1500 });
    expect((first.value as { accruals: unknown[] }).accruals).toEqual([expect.objectContaining({ opCents: 12400, booksCents: 10000, cents: 10000 })]);
    expect((first.value as { lines: unknown[] }).lines).toHaveLength(2);
    // A second approval of the same month is version 2.
    const second = await approveMonth(db, acct(), '2026-10');
    expect(second.value).toMatchObject({ version: 2, reconciledCents: 12400 });
    // The books change after approval: the owner can't finalize on the old package.
    await booksAgree(db, acct(), '2026-10', { [(await db.select().from(testWindows))[0]!.id]: 5000 });
    await expect(finalizeInvoice(db, owner(), '2026-10')).rejects.toThrow(/changed after it was approved/);
    await approveMonth(db, acct(), '2026-10');
    expect(await finalizeInvoice(db, owner(), '2026-10')).toMatchObject({ status: 'final', reconciledCents: 12400 });
  });

  it('a dispute is named too', async () => {
    const saved = await saveAction(db, acct(), { roomId: '', key: 'billing', value: { status: 'disputed', period: '2026-10', note: '6020 shows less' } });
    expect(saved.value).toMatchObject({ status: 'disputed', by: { userId: 'u2', name: 'Elena Park' } });
  });

  it('a Stripe call with no answer is shown as its own state, and Stripe ids stay on the server', async () => {
    await dataSince(db, orgId);
    await approveMonth(db, owner(), '2026-10');
    const fin = await finalizeInvoice(db, owner(), '2026-10');
    await db.update(invoices).set({ delivery: 'pending', deliveryProgress: { customer: 'cus_1', uncertain: { step: 'invoice', at: '2026-11-03T00:00:00Z', why: 'timed out' } } }).where(eq(invoices.id, fin.id));
    const [shown] = await listInvoices(db, orgId);
    expect(shown).toMatchObject({ deliveryUncertain: true, delivery: 'pending' });
    expect(JSON.stringify(shown)).not.toContain('cus_1');
  });
});
