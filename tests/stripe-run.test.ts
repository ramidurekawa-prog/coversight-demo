// Billing, end to end on a stand-in Stripe (tests/helpers/fake-stripe.ts): two months of one real group, from the
// monthly draft to the accountant's approval, the owner's finalize, a delivery that lost its answer and was read back
// before sending again, and next month's credit after the result was reversed. What Stripe holds for each invoice adds
// up to the invoice, to the cent, with one Stripe object per line. The real Stripe is never called; a run against a
// test-mode key waits on STRIPE_SECRET_KEY.
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { deliverInvoices, finalizeInvoice, runBilling } from '../server/billing';
import type { Db } from '../server/db/client';
import { invoices, memberships, testWindows, users } from '../server/db/schema';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { approveMonth, dataSince } from './helpers/billing';
import { fakeStripe } from './helpers/fake-stripe';

describe('a month billed through Stripe, and the next month’s credit', () => {
  let db: Db;
  let orgId: string;
  const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
  const accountant = () => ({ orgId, userId: 'u2', role: 'accountant' as const, rooms: null });
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'owner@example.com' }, { id: 'u2', name: 'Books', email: 'books@example.com' }]);
    orgId = (await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] })).id;
    await db.insert(memberships).values({ orgId, userId: 'u2', role: 'accountant' });
    await dataSince(db, orgId);
    await db.insert(testWindows).values({
      orgId, roomId: 'harbor-grill', lever: 'overtime', metric: 'otMinutes', title: 'Overtime: Kitchen overtime', direction: 'down', baseline: 240, centsPerUnitWeek: 15,
      startedAt: '2026-08-08', guard: { avgCheckBase: 30, turnBase: 70 }, status: 'verified', method: 'diff_in_diff', bookedCents: 2800, lowCents: 2800, closedAt: new Date('2026-09-05T12:00:00Z'),
    });
    process.env.STRIPE_SECRET_KEY = 'sk_test_standin';
  });
  afterEach(() => { delete process.env.STRIPE_SECRET_KEY; });

  const row = async (period: string) => (await db.select().from(invoices).where(eq(invoices.period, period)))[0]!;
  /** What Stripe holds on one of its invoices, in cents. */
  const onStripe = (s: ReturnType<typeof fakeStripe>, id: string) => s.made.filter((m) => m.kind === 'ii' && m.invoice === id).reduce((t, m) => t + (m.amount ?? 0), 0);

  it('draft, approve, send, lose an answer, read back, send once; then a credit the next month', async () => {
    // One Stripe for both months. The first line of October's invoice is made but its answer is lost on the way back.
    let lose = true;
    const s = fakeStripe((path) => (path === 'invoiceitems' && lose ? ((lose = false), 'lost') : null));

    // 1. The monthly job drafts October; nothing is sent while it is a draft.
    await runBilling(db, orgId, '2026-10');
    expect(await row('2026-10')).toMatchObject({ status: 'draft' });
    expect(s.calls).toEqual([]);

    // 2. The owner cannot finalize before the accountant approves; the accountant enters the books and approves.
    await expect(finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl })).rejects.toThrow(/hasn’t approved/);
    await approveMonth(db, accountant(), '2026-10');

    // 3. Finalize: the invoice is final at once; the lost answer leaves delivery uncertain, never resent blind.
    const T = new Date('2026-11-03T15:00:00Z');
    const fin = await finalizeInvoice(db, owner(), '2026-10', { fetchImpl: s.fetchImpl, now: T });
    expect(fin.status).toBe('final');
    expect(fin.delivery).toBe('pending');
    expect(fin.deliveryError).toMatch(/^Not sure Stripe received this/);

    // 4. The retry reads Stripe first, finds the line it already has, and sends only what is missing.
    await deliverInvoices(db, { fetchImpl: s.fetchImpl, now: new Date(T.getTime() + 24 * 3_600_000) });
    const oct = await row('2026-10');
    expect(oct).toMatchObject({ delivery: 'sent', stripeInvoiceId: 'in_1' });
    const octLines = oct.lines as { cents: number }[];
    expect(s.made.filter((m) => m.kind === 'ii' && m.invoice === 'in_1')).toHaveLength(octLines.length);
    expect(onStripe(s, 'in_1')).toBe(oct.totalCents);

    // 5. The result is reversed on Oct 22: November's invoice credits the fee billed for Oct 22 to 31.
    await db.update(testWindows).set({ status: 'reversed', bookedCents: 0, reversedAt: new Date('2026-10-22T00:00:00Z') }).where(eq(testWindows.orgId, orgId));
    await runBilling(db, orgId, '2026-11');
    await approveMonth(db, accountant(), '2026-11');
    await finalizeInvoice(db, owner(), '2026-11', { fetchImpl: s.fetchImpl, now: new Date('2026-12-03T15:00:00Z') });
    const nov = await row('2026-11');
    const credit = (nov.lines as { kind: string; cents: number }[]).find((l) => l.kind === 'credit')!;
    expect(credit.cents).toBe(-Math.round(400 * 10 * 0.15));
    expect(nov).toMatchObject({ delivery: 'sent', stripeInvoiceId: 'in_2' });
    // The credit reached Stripe as a negative line on November's invoice; the customer was made once.
    expect(s.made.some((m) => m.kind === 'ii' && m.invoice === 'in_2' && m.amount === credit.cents)).toBe(true);
    expect(onStripe(s, 'in_2')).toBe(nov.totalCents);
    expect(s.made.filter((m) => m.kind === 'cus')).toHaveLength(1);
    // Every call that made something carried an idempotency key.
    expect(s.calls.every((c) => c.key.startsWith('cv-'))).toBe(true);
  });
});
