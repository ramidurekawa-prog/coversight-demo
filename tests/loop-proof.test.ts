// Stage 5 of the loop audit: the ledger's three amounts, accrual paused while
// a guardrail has no reading, and an approval bound to its lines, not only
// its total. Pure math first, then the database.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { buildInvoice, ledgerSplit, packageKey, pausedDays, utcDay } from '../lib/data/billing.js';
import { draftInvoice, finalizeInvoice } from '../server/billing';
import { saveAction } from '../server/actions';
import type { Db } from '../server/db/client';
import { testWindows, users } from '../server/db/schema';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { approveMonth, booksAgree, dataSince } from './helpers/billing';

const d = (s: string) => utcDay(s);
const win = (o: Record<string, unknown>) => ({ id: 'w1', title: 'Overtime: kitchen', roomId: 'a', status: 'verified', method: 'diff_in_diff', bookedCents: 700, closedAt: '2026-09-30T12:00:00Z', reversedAt: null, ...o });

describe('the ledger keeps three amounts apart (audit fixture)', () => {
  // October: a billable result at $2/day and a before/after-only one at $5/day: $217 accrued, $62 billable before the books.
  const windows = [win({ id: 'dd', bookedCents: 1400 }), win({ id: 'ba', title: 'Labor: dinner', method: 'before_after', bookedCents: 3500 })];
  it('accrued, excluded and billable are never the same figure', () => {
    const s = ledgerSplit(windows, d('2026-10-01'), d('2026-11-01'));
    expect(s).toMatchObject({ operationalCents: 21700, excludedCents: 15500, billableCents: 6200 });
    expect(s.rows.map((r) => [r.id, r.billable])).toEqual([['dd', true], ['ba', false]]);
  });
  it('the invoice is built from the same split, and the books cap only what is billable', () => {
    const inv = buildInvoice({ period: '2026-10', rooms: 1, windows, books: { dd: 6000 } });
    expect(inv.ledger).toMatchObject({ operationalCents: 21700, excludedCents: 15500, overBooksCents: 200, reconciledCents: 6000, pendingBooksCents: 0, confirmedReconciledCents: 6000, unsupportedByBooksCents: 200 });
    expect(inv.reconciledCents).toBe(6000);
    // Every cent accrued is accounted for: excluded + over the books + reconciled.
    expect(inv.ledger.excludedCents + inv.ledger.overBooksCents + inv.ledger.reconciledCents).toBe(inv.ledger.operationalCents);
  });
});

describe('a guardrail with no reading pauses new accrual', () => {
  const paused = win({ bookedCents: 700, accrualPauses: [{ from: d('2026-10-11'), to: d('2026-10-21') }, { from: d('2026-10-28'), to: null }] });
  it('the paused days earn nothing, on the ledger and on the invoice', () => {
    expect(pausedDays(paused, d('2026-10-01'), d('2026-11-01'))).toBe(10 + 4);
    expect(ledgerSplit([paused], d('2026-10-01'), d('2026-11-01')).operationalCents).toBe((31 - 14) * 100);
    expect(buildInvoice({ period: '2026-10', rooms: 1, windows: [paused] }).reconciledCents).toBe((31 - 14) * 100);
  });
  it('a pause never takes more days than the span has', () => {
    expect(pausedDays(win({ accrualPauses: [{ from: d('2026-01-01'), to: null }] }), d('2026-10-01'), d('2026-10-05'))).toBe(4);
  });
});

describe('an approval is bound to its lines', () => {
  it('two lines moving by the same amount change the package key, not the total', () => {
    const a = { lines: [{ label: 'Fee', cents: 100 }], accruals: [{ windowId: 'x', days: 31, opCents: 500, booksCents: 400, cents: 400 }, { windowId: 'y', days: 31, opCents: 500, booksCents: 500, cents: 500 }] };
    const b = { lines: [{ label: 'Fee', cents: 100 }], accruals: [{ windowId: 'x', days: 31, opCents: 500, booksCents: 500, cents: 500 }, { windowId: 'y', days: 31, opCents: 500, booksCents: 400, cents: 400 }] };
    expect(packageKey(a)).not.toBe(packageKey(b));
    expect(packageKey(a)).toBe(packageKey({ ...a, accruals: [...a.accruals].reverse() }));
  });

  describe('in the database', () => {
    let db: Db;
    let orgId: string;
    const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
    beforeEach(async () => {
      db = await freshDb();
      await db.insert(users).values({ id: 'u1', name: 'Owner', email: 'owner@example.com' });
      orgId = (await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] })).id;
      await dataSince(db, orgId);
      const base = { orgId, roomId: 'harbor-grill', metric: 'otMinutes', direction: 'down', baseline: 240, centsPerUnitWeek: 15, startedAt: '2026-08-08', guard: { avgCheckBase: 30, turnBase: 70 }, status: 'verified' as const, method: 'diff_in_diff', bookedCents: 2800, lowCents: 2800, closedAt: new Date('2026-09-05T12:00:00Z') };
      await db.insert(testWindows).values([{ ...base, lever: 'overtime', title: 'Overtime: kitchen' }, { ...base, lever: 'labour', metric: 'idleServerHours', title: 'Labor: dinner' }]);
    });

    it('a correction that keeps the total but moves the lines needs a fresh approval', async () => {
      const ws = await db.select().from(testWindows).where(eq(testWindows.orgId, orgId));
      const [x, y] = ws.map((w) => w.id) as [string, string];
      // Approved with the books $1 under on the first saving.
      await booksAgree(db, owner(), '2026-10', { [x]: 12300 });
      await saveAction(db, owner(), { roomId: '', key: 'billing', value: { status: 'approved', period: '2026-10' } });
      const before = await draftInvoice(db, orgId, '2026-10');
      // The accountant corrects the books: the first saving is right after all, the second is $1 under. Same total.
      await booksAgree(db, owner(), '2026-10', { [x]: 12400, [y]: 12300 });
      const after = await draftInvoice(db, orgId, '2026-10');
      expect(after.totalCents).toBe(before.totalCents);
      await expect(finalizeInvoice(db, owner(), '2026-10')).rejects.toThrow(/A line in the 2026-10 package changed after it was approved/);
      await approveMonth(db, owner(), '2026-10');
      expect((await finalizeInvoice(db, owner(), '2026-10')).status).toBe('final');
    });
  });
});
