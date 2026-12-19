// The ledger (release record B6.1): every final invoice line is a locked row, a credit lands once, balances from one function.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { finalizeInvoice } from '../server/billing';
import type { Db } from '../server/db/client';
import { invoices, ledgerEntries, testWindows, users } from '../server/db/schema';
import { creditsApplied, ledgerBalance, postInvoice } from '../server/ledger';
import { createOwnOrg } from '../server/team';
import { approveMonth, dataSince } from './helpers/billing';
import { freshDb } from './helpers/db';

describe('the ledger', () => {
  let db: Db;
  let orgId: string;
  const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Owner', email: 'owner@example.com' });
    orgId = (await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] })).id;
    await dataSince(db, orgId);
    await db.insert(testWindows).values({
      orgId, roomId: 'harbor-grill', lever: 'overtime', metric: 'otMinutes', title: 'Overtime: Kitchen overtime', direction: 'down', baseline: 240, centsPerUnitWeek: 15,
      startedAt: '2026-08-08', guard: {}, status: 'verified', method: 'diff_in_diff', bookedCents: 2800, lowCents: 2800, closedAt: new Date('2026-09-05T12:00:00Z'),
    });
  });

  it('a final invoice is posted line by line, a credit once, and the balance is the ledger’s', async () => {
    await approveMonth(db, owner(), '2026-10');
    const oct = await finalizeInvoice(db, owner(), '2026-10');
    expect((await db.select().from(ledgerEntries)).map((e) => e.kind)).toEqual((oct.lines as { kind: string }[]).map((l) => l.kind));
    await db.update(testWindows).set({ status: 'reversed', bookedCents: 0, reversedAt: new Date('2026-10-22T00:00:00Z') }).where(eq(testWindows.orgId, orgId));
    await approveMonth(db, owner(), '2026-11');
    const nov = await finalizeInvoice(db, owner(), '2026-11');
    const [w] = await db.select().from(testWindows).where(eq(testWindows.orgId, orgId));
    expect(await creditsApplied(db, orgId, w!.id)).toEqual([{ sourcePeriod: '2026-10', period: '2026-11', cents: -600 }]);
    const bal = await ledgerBalance(db, orgId);
    expect(bal.netCents).toBe(oct.totalCents + nov.totalCents);
    expect(bal.creditCents).toBe(-600);
    expect((await ledgerBalance(db, orgId, { through: '2026-10' })).netCents).toBe(oct.totalCents);
    // The same credit again, on any invoice, is refused by the database.
    const [fake] = await db.insert(invoices).values({ orgId, period: '2026-12', status: 'final', lines: [], accruals: [], pricing: {}, reconciledCents: 0, totalCents: -600 }).returning();
    await expect(postInvoice(db, { ...fake!, lines: [{ kind: 'credit', label: 'again', cents: -600, windowId: w!.id, sourcePeriod: '2026-10' }] })).rejects.toThrow();
    // A posted line is never changed.
    await expect(db.update(ledgerEntries).set({ cents: 0 })).rejects.toThrow();
  });
});
