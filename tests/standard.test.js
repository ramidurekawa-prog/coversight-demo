// The standard layer keeps every figure: a day stored as standard rows and
// read back gives the same export rows, so the same numbers (docs/STORAGE.md).
import { describe, expect, it } from 'vitest';

import { summarizeDay, toExportRows } from '../lib/data/pos/canonical.js';
import { adaptDay } from '../lib/data/pos/index.js';
import { fromToast } from '../lib/data/pos/toast.js';
import { countLines, duplicateLines, fromStandard, invoiceLines, scheduledShifts, stableJson, STD_VERSION, toCents, toStandard } from '../lib/data/standard.js';
import { CLOVER_SAME_DAY, LIGHTSPEED_SAME_DAY, PINNED, REVEL_SAME_DAY, SPOTON_SAME_DAY, TOAST_SAME_DAY } from './helpers/pos-fixtures.js';
import { ordersFor, timeFor } from './helpers/fake-toast';

const REFS = {
  employees: [{ guid: 'e1', firstName: 'Ana', lastName: 'Ruiz' }, { guid: 'e2', firstName: 'Ben', lastName: 'Cho' }, { guid: 'e3', firstName: 'Cam', lastName: 'Diaz' }, { guid: 'e4', firstName: 'Dee', lastName: 'Park' }, { guid: 'e5', firstName: 'Eli', lastName: 'Moss' }],
  jobs: [{ guid: 'j1', title: 'Server' }, { guid: 'j2', title: 'Line Cook' }, { guid: 'j3', title: 'Bartender' }],
  diningOptions: [{ guid: 'd1', name: 'Dine In' }, { guid: 'd2', name: 'Take Out' }, { guid: 'd3', name: 'DoorDash Delivery' }],
  salesCategories: [{ guid: 'c1', name: 'Food' }, { guid: 'c2', name: 'Liquor' }],
  tables: Array.from({ length: 12 }, (_, i) => ({ guid: `t${i + 1}`, name: String(i + 1) })),
};

/** Through storage and back: JSON, as the database hands rows back, then the canonical day. */
const roundTrip = (day) => {
  const std = JSON.parse(JSON.stringify(toStandard(day)));
  return fromStandard(std, { date: std.date, source: std.source, tz: std.tz, gaps: std.gaps, people: std.people });
};

describe('the standard layer', () => {
  it('a busy Toast night comes back with the same export rows and totals', () => {
    const day = fromToast({ orders: ordersFor('2026-10-24'), timeEntries: timeFor('2026-10-24'), refs: REFS, tz: 'America/Los_Angeles', date: 20261024 });
    expect(day.orders.length).toBe(130);
    const back = roundTrip(day);
    expect(toExportRows(back)).toEqual(toExportRows(day));
    expect(summarizeDay(back)).toEqual(summarizeDay(day));
  });

  it.each([
    ['toast', TOAST_SAME_DAY], ['clover', CLOVER_SAME_DAY], ['lightspeed', LIGHTSPEED_SAME_DAY], ['revel', REVEL_SAME_DAY], ['spoton', SPOTON_SAME_DAY],
  ])('%s: the same evening survives storage to the cent', (pos, input) => {
    const r = adaptDay(pos, input);
    expect(r.ok).toBe(true);
    const back = roundTrip(r.day);
    expect(toExportRows(back)).toEqual(toExportRows(r.day));
    expect(summarizeDay(back)).toEqual(summarizeDay(r.day));
  });

  it('keeps money in whole cents, totals that match the pinned evening, and no names in the rows', () => {
    const std = toStandard(adaptDay('toast', TOAST_SAME_DAY).day);
    expect(std.version).toBe(`${STD_VERSION}/pos-1`);
    expect(std.totals).toMatchObject({ checks: PINNED.orders, guests: PINNED.guests, netCents: toCents(PINNED.net), taxCents: toCents(PINNED.tax), tipsCents: toCents(PINNED.tips), voidCents: toCents(PINNED.voids), wageCents: toCents(PINNED.laborCost) });
    for (const c of std.checks) for (const k of ['netCents', 'taxCents', 'tipsCents']) expect(Number.isInteger(c[k])).toBe(true);
    const rows = JSON.stringify({ c: std.checks, l: std.lines, p: std.payments, s: std.shifts });
    expect(rows).not.toMatch(/Ana|Ruiz|Ben Cho|Dee Park/);
  });

  it('an unknown guest count stays unknown, never zero', () => {
    const day = adaptDay('toast', TOAST_SAME_DAY).day;
    day.orders[0].guests = null;
    const std = toStandard(day);
    expect(std.checks[0].guests).toBeNull();
    expect(std.totals.guests).toBeNull();
    expect(roundTrip(day).orders[0].guests).toBeNull();
  });

  it('fingerprints the same content the same way, whatever the key order', () => {
    expect(stableJson({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(stableJson({ a: [2, { c: 4, d: 3 }], b: 1 }));
  });
});

describe('invoice, count and schedule lines', () => {
  it('turns deliveries into invoice lines in cents and catches the same line entered twice', () => {
    const rows = [
      { date: '2026-11-20', invoice: 'INV-1', vendor: 'Coast Fish', item: 'Salmon', unit: 'lb', billed: 20, received: 18, unit_price: 12.35 },
      { date: '2026-11-20', invoice: 'INV-1', vendor: 'Coast Fish', item: 'salmon ', unit: 'lb', billed: 20, received: 18, unit_price: 12.35 },
      { item: '', unit_price: 3, billed: 1 },
    ];
    const { lines, skipped } = invoiceLines('deliveries', rows);
    expect(skipped).toBe(1);
    expect(lines[0]).toMatchObject({ day: '2026-11-20', invoiceRef: 'INV-1', billedQty: 20, receivedQty: 18, unitCents: 1235, totalCents: 24700 });
    expect(duplicateLines(lines)).toEqual([1]);
  });

  it('reads a period invoice row and a count row', () => {
    expect(invoiceLines('invoices', [{ item: 'Butter', vendor: 'Dairy Co', unit: 'case', unit_price: 48.5, qty: 3 }]).lines[0]).toMatchObject({ day: null, unitCents: 4850, totalCents: 14550, receivedQty: null });
    expect(countLines([{ item: 'Butter', close: 4, unit: 'case', unit_cost: 48.5 }, { item: 'X' }], '2026-11-29')).toEqual({ lines: [{ day: '2026-11-29', item: 'Butter', unit: 'case', onHand: 4, opening: null, received: null, expected: null, unitCents: 4850 }], skipped: 1 });
  });

  it('keeps a 7shifts schedule as scheduled shifts, references only, no pay', () => {
    const rows = scheduledShifts([
      { user_id: 11, role_id: 3, start: '2026-11-29T00:30:00Z', end: '2026-11-29T05:00:00Z' },
      { user_id: 12, start: '2026-11-29T01:00:00Z', end: '2026-11-29T01:00:00Z' },
      { user_id: 13, deleted: true, start: '2026-11-29T01:00:00Z', end: '2026-11-29T04:00:00Z' },
    ], { roleName: (id) => (id === 3 ? 'Server' : null) });
    expect(rows).toEqual([{ kind: 'scheduled', shiftNo: 1, employeeRef: '7s:11', role: 'Server', startAt: '2026-11-29T00:30:00.000Z', endAt: '2026-11-29T05:00:00.000Z', hours: 4.5, regularHours: null, overtimeHours: null, rateCents: null, wageCents: null }]);
  });
});
