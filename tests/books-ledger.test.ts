// What the books support, shown apart from what is still awaiting them (handoff of 2026-12-18, fix 1).
// A line with no books figure is Awaiting books and is never shown as reconciled; a books figure of $0 is a checked
// line the books support at $0. Pure math first (the acceptance example), then the database: a draft with every
// kind of line, and a finalized invoice whose figures stay frozen.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { booksSplit, buildInvoice, packageCsv, utcDay } from '../lib/data/billing.js';
import { draftInvoice, finalizeInvoice, listInvoices, previewInvoices } from '../server/billing';
import { saveAction } from '../server/actions';
import type { Db } from '../server/db/client';
import { testWindows, users } from '../server/db/schema';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { approveMonth, booksAgree, dataSince } from './helpers/billing';

const d = (s: string) => utcDay(s);
const win = (o: Record<string, unknown>) => ({ id: 'w1', title: 'Overtime: kitchen', roomId: 'a', status: 'verified', method: 'diff_in_diff', bookedCents: 7700, closedAt: '2026-09-30T12:00:00Z', reversedAt: null, ...o });

describe('the acceptance example: $220 of operational savings', () => {
  // Ten days at $11 a day each: $110 from a result with a comparison (eligible), $110 measured before/after only (excluded).
  const windows = [win({ id: 'dd' }), win({ id: 'ba', title: 'Labor: dinner', method: 'before_after' })];
  const until = d('2026-10-11');

  it('before the books arrive: $110 awaiting books, $0 reconciled, $110 excluded', () => {
    const inv = buildInvoice({ period: '2026-10', rooms: 1, windows, untilDay: until });
    expect(inv.ledger).toMatchObject({ operationalCents: 22000, excludedCents: 11000, eligibleCents: 11000, pendingBooksCents: 11000, pendingLines: 1, confirmedReconciledCents: 0, unsupportedByBooksCents: 0 });
    expect([inv.pendingBooksCents, inv.confirmedReconciledCents, inv.pendingLines]).toEqual([11000, 0, 1]);
    // The fee is still worked out on the line's lower bound, and its line says it is provisional, never "reconciled".
    expect(inv.lines.find((l) => l.kind === 'fee')!.label).toMatch(/provisional: \$110\.00 awaiting books/);
    expect(inv.lines.find((l) => l.kind === 'fee')!.label).not.toMatch(/reconciled/);
  });

  it('when the books support $60: $60 reconciled, $50 unsupported by the books, the $110 still excluded', () => {
    const inv = buildInvoice({ period: '2026-10', rooms: 1, windows, untilDay: until, books: { dd: 6000 } });
    expect(inv.ledger).toMatchObject({ operationalCents: 22000, excludedCents: 11000, pendingBooksCents: 0, pendingLines: 0, confirmedReconciledCents: 6000, unsupportedByBooksCents: 5000 });
    expect(inv.reconciledCents).toBe(6000);
    expect(inv.lines.find((l) => l.kind === 'fee')!.label).toMatch(/× \$60\.00 reconciled$/);
    // Every cent accrued is accounted for once.
    const l = inv.ledger;
    expect(l.excludedCents + l.pendingBooksCents + l.confirmedReconciledCents + l.unsupportedByBooksCents).toBe(l.operationalCents);
  });
});

describe('a draft with every kind of line', () => {
  const windows = [win({ id: 'a' }), win({ id: 'b', title: 'Voids' }), win({ id: 'c', title: 'Labor: lunch' })];
  const until = d('2026-10-11');

  it('pending, reconciled and an explicit $0 are each counted where they belong', () => {
    // a: no books figure. b: books $40 of $110. c: the books were checked and support $0.
    const inv = buildInvoice({ period: '2026-10', rooms: 1, windows, untilDay: until, books: { b: 4000, c: 0 } });
    expect(inv.ledger).toMatchObject({ pendingBooksCents: 11000, pendingLines: 1, confirmedReconciledCents: 4000, unsupportedByBooksCents: 7000 + 11000, checkedLines: 2 });
    const c = inv.accruals.find((a) => a.windowId === 'c')!;
    expect([c.booksCents, c.cents]).toEqual([0, 0]);
    // The package export says the same, line by line and in its totals row.
    const csv = packageCsv({ period: '2026-10', accruals: inv.accruals, lines: inv.lines, approvedBy: 'Not approved', accountOf: () => '' }).split('\n');
    expect(csv.find((r) => r.startsWith('2026-10,Overtime: kitchen'))).toMatch(/Awaiting books,110\.00,,$/);
    expect(csv.find((r) => r.startsWith('2026-10,Labor: lunch'))).toMatch(/,0\.00,Checked,,0\.00,110\.00$/);
    expect(csv.find((r) => r.startsWith('2026-10,Totals'))).toMatch(/"2 checked, 1 awaiting",110\.00,40\.00,180\.00$/);
  });

  it('the split reads the same from stored lines alone', () => {
    expect(booksSplit([{ opCents: 500, booksCents: null, cents: 500 }, { opCents: 500, booksCents: 0, cents: 0 }, { cents: 300, booksCents: 300 }]))
      .toEqual({ eligibleCents: 1300, pendingBooksCents: 500, pendingLines: 1, confirmedReconciledCents: 300, unsupportedByBooksCents: 500, checkedLines: 2 });
  });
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
    await db.insert(testWindows).values([{ ...base, lever: 'overtime', title: 'Overtime: kitchen' }, { ...base, lever: 'labour', metric: 'idleServerHours', title: 'Labor: dinner' }, { ...base, lever: 'void_comp', metric: 'voidRate', title: 'Voids' }]);
  });

  it('a draft shows what awaits the books and what is reconciled, and the server sends the same split for it', async () => {
    const ws = await db.select().from(testWindows).where(eq(testWindows.orgId, orgId));
    const [x, y] = ws.map((w) => w.id) as [string, string, string];
    // October: $124 a saving. The books are entered for one ($100) and checked at $0 for another; the third has none.
    await saveAction(db, owner(), { roomId: '', key: 'billing.books', value: { '2026-10': { [x]: 10000, [y]: 0 } } });
    const draft = await draftInvoice(db, orgId, '2026-10');
    const op = (draft.accruals as { opCents: number }[])[0]!.opCents;
    const [shown] = (await listInvoices(db, orgId)).filter((i) => i.period === '2026-10');
    expect(shown!.books).toMatchObject({ pendingLines: 1, pendingBooksCents: op, confirmedReconciledCents: 10000, unsupportedByBooksCents: (op - 10000) + op, checkedLines: 2 });
    // The approval gate refuses it: one saving has no books figure (an explicit $0 is a figure).
    await expect(saveAction(db, owner(), { roomId: '', key: 'billing', value: { status: 'approved', period: '2026-10' } })).rejects.toThrow(/the 1 saving/);
  });

  it('a finalized invoice keeps its figures when the books or the results change afterwards', async () => {
    await approveMonth(db, owner(), '2026-10');
    const fin = await finalizeInvoice(db, owner(), '2026-10');
    expect(fin.status).toBe('final');
    const before = (await listInvoices(db, orgId)).find((i) => i.period === '2026-10')!;
    expect(before.books).toMatchObject({ pendingLines: 0, confirmedReconciledCents: before.reconciledCents });
    // Later: the books for October are "corrected" and a result is reversed. The final invoice does not move.
    await booksAgree(db, owner(), '2026-10', Object.fromEntries((before.accruals as { windowId: string }[]).map((a) => [a.windowId, 0])));
    await db.update(testWindows).set({ status: 'reversed', reversedAt: new Date('2026-10-02T00:00:00Z') }).where(eq(testWindows.orgId, orgId));
    const after = (await previewInvoices(db, orgId, '2026-10', new Date('2026-10-31T12:00:00Z'))).find((i) => i.period === '2026-10')!;
    expect([after.status, after.totalCents, after.reconciledCents]).toEqual(['final', before.totalCents, before.reconciledCents]);
    expect(after.books).toEqual(before.books);
  });
});
