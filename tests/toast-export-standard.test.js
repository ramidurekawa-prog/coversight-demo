// Toast export rows read back into the canonical day (lib/data/pos/toast-export.js), so an
// uploaded or nightly-file day is stored as standard rows like a synced one. Nothing the
// readers use may change: the rows written back out, and every figure, are the same.
import { describe, expect, it } from 'vitest';

import { summarizeDay, toExportRows, validateDay } from '../lib/data/pos/canonical.js';
import { fromToast } from '../lib/data/pos/toast.js';
import { fromToastExport, personRef, wallInstant } from '../lib/data/pos/toast-export.js';
import { toStandard } from '../lib/data/standard.js';
import { daysToFiles, mapToastDay } from '../lib/data/toast-api.js';
import { summarizeToast } from '../lib/data/toast.js';
import { ordersFor, timeFor } from './helpers/fake-toast';

const REFS = {
  employees: [{ guid: 'e1', firstName: 'Ana', lastName: 'Ruiz' }, { guid: 'e2', firstName: 'Ben', lastName: 'Cho' }, { guid: 'e3', firstName: 'Cam', lastName: 'Diaz' }, { guid: 'e4', firstName: 'Dee', lastName: 'Park' }, { guid: 'e5', firstName: 'Eli', lastName: 'Moss' }],
  jobs: [{ guid: 'j1', title: 'Server' }, { guid: 'j2', title: 'Line Cook' }, { guid: 'j3', title: 'Bartender' }],
  diningOptions: [{ guid: 'd1', name: 'Dine In' }, { guid: 'd2', name: 'Take Out' }, { guid: 'd3', name: 'DoorDash Delivery' }],
  salesCategories: [{ guid: 'c1', name: 'Food' }, { guid: 'c2', name: 'Liquor' }],
  tables: Array.from({ length: 12 }, (_, i) => ({ guid: `t${i + 1}`, name: String(i + 1) })),
};
const TZ = 'America/Los_Angeles';
const DATES = ['2026-10-20', '2026-10-24', '2026-11-01', '2026-11-02'];
const exportRows = (date) => mapToastDay({ orders: ordersFor(date), timeEntries: timeFor(date), refs: REFS, tz: TZ });

describe('fromToastExport', () => {
  it.each(DATES)('reads %s back with every column the readers use unchanged', (date) => {
    const rows = exportRows(date);
    const day = fromToastExport(rows, { date, tz: TZ });
    expect(validateDay(day)).toEqual({ ok: true, errors: [] });
    const again = toExportRows(day);
    for (const k of ['orders', 'items', 'payments', 'time']) expect(again[k], k).toEqual(rows[k]);
    expect(summarizeToast(daysToFiles([{ day: date, ...again }]))).toEqual(summarizeToast(daysToFiles([{ day: date, ...rows }])));
  });

  it('agrees with the synced day on every total two lanes must share', () => {
    const date = '2026-10-24';
    const synced = summarizeDay(fromToast({ orders: ordersFor(date), timeEntries: timeFor(date), refs: REFS, tz: TZ, date }));
    const fromFile = summarizeDay(fromToastExport(exportRows(date), { date, tz: TZ }));
    for (const k of ['orders', 'guests', 'net', 'discounts', 'laborHours', 'laborCost']) expect(fromFile[k], k).toEqual(synced[k]);
  });

  it('keeps names out of the rows: references in the checks and shifts, names only in people', () => {
    const date = '2026-10-24';
    const std = toStandard(fromToastExport(exportRows(date), { date, tz: TZ }));
    const text = JSON.stringify({ c: std.checks, l: std.lines, s: std.shifts });
    for (const e of REFS.employees) expect(text).not.toContain(e.lastName);
    expect(Object.values(std.people)).toContain('Ana Ruiz');
    expect(personRef('Ana Ruiz')).toBe(personRef(' ana ruiz '));
  });

  it('says what an export does not hold instead of writing 0', () => {
    const rows = exportRows('2026-10-24');
    const day = fromToastExport(rows, { date: '2026-10-24', tz: TZ });
    expect(day.gaps).toEqual(expect.arrayContaining(['comps', 'tax', 'tips']));
    const withTax = { ...rows, orders: rows.orders.map((r) => ({ ...r, Tax: '2.50', Tip: '4.00' })) };
    const d2 = fromToastExport(withTax, { date: '2026-10-24', tz: TZ });
    expect(d2.gaps).not.toContain('tax');
    expect(d2.orders[0]).toMatchObject({ tax: 2.5, tips: 4 });
  });

  it('turns wall-clock stamps into instants across a daylight-saving change', () => {
    expect(wallInstant('2026-10-24 18:03:00', TZ)).toBe('2026-10-25T01:03:00Z');
    expect(wallInstant('11/02/26 6:03 PM', TZ)).toBe('2026-11-03T02:03:00Z');
    expect(wallInstant('', TZ)).toBeNull();
  });
});
