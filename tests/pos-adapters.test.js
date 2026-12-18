import { describe, expect, it } from 'vitest';

import { figuresAllowed, POS_SOURCES, summarizeDay, toExportRows, validateDay, withoutPeople } from '../lib/data/pos/canonical.js';
import { fromClover } from '../lib/data/pos/clover.js';
import { csvTable, fromGeneric, GENERIC_FIELDS, parseMoney, personRef, sniffColumns, wallClock } from '../lib/data/pos/generic.js';
import { adaptDay, detectPos, POS_ADAPTERS } from '../lib/data/pos/index.js';
import { fromLightspeed } from '../lib/data/pos/lightspeed.js';
import { fromRevel } from '../lib/data/pos/revel.js';
import { fromSimphony } from '../lib/data/pos/simphony.js';
import { fromSpotOn } from '../lib/data/pos/spoton.js';
import { fromToast } from '../lib/data/pos/toast.js';
import { daysToFiles } from '../lib/data/toast-api.js';
import { summarizeToast } from '../lib/data/toast.js';
import {
  CLOVER_SAME_DAY, GENERIC_DAYS_CSV, GENERIC_ITEMS_CSV, GENERIC_ORDERS_CSV, GENERIC_SHIFTS_CSV, LIGHTSPEED_SAME_DAY,
  PEOPLE, PINNED, REVEL_SAME_DAY, SPOTON_SAME_DAY, TOAST_SAME_DAY,
} from './helpers/pos-fixtures.js';

const files = (day) => daysToFiles([toExportRows(day)]);
const toast = fromToast(TOAST_SAME_DAY);
const toastSummary = summarizeToast(files(toast));
const genericTables = () => [csvTable('orders.csv', GENERIC_ORDERS_CSV), csvTable('items.csv', GENERIC_ITEMS_CSV), csvTable('shifts.csv', GENERIC_SHIFTS_CSV)];
const genericDay = () => fromGeneric(genericTables(), { tz: 'America/Los_Angeles' });

const NAMES = PEOPLE.flatMap((p) => [p.first, p.last]);
const noNames = (day) => {
  const bare = JSON.stringify(withoutPeople(day));
  for (const n of NAMES) expect(bare).not.toContain(n);
  for (const o of day.orders) if (o.serverRef) expect(o.serverRef).not.toMatch(/[\s@]/);
  for (const l of day.labor) expect(l.employeeRef).not.toMatch(/[\s@]/);
};
/** Every money field, in cents, is a whole number: minor units were divided exactly once. */
const centsClean = (day) => {
  const whole = (v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6;
  for (const o of day.orders) {
    for (const k of ['net', 'tax', 'tips', 'discounts', 'voids', 'comps']) expect(whole(o[k]), `${o.id}.${k}=${o[k]}`).toBe(true);
    for (const it of o.items) { expect(whole(it.net)).toBe(true); expect(whole(it.gross)).toBe(true); }
  }
  for (const l of day.labor) expect(whole(l.wages)).toBe(true);
};
const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o[k]]));

describe('the registry', () => {
  it('lists every adapter and every source is one the canonical day accepts', () => {
    expect(Object.keys(POS_ADAPTERS).sort()).toEqual(['clover', 'generic', 'lightspeed', 'revel', 'simphony', 'spoton', 'square', 'toast']);
    expect(POS_SOURCES).toEqual(['toast', 'square', 'clover', 'lightspeed', 'revel', 'spoton', 'simphony', 'generic']);
    for (const [id, a] of Object.entries(POS_ADAPTERS)) {
      expect(a.id).toBe(id);
      expect(typeof a.label).toBe('string');
      expect(typeof a.adapt).toBe('function');
      expect(typeof a.detect).toBe('function');
    }
  });
});

/* ===================================================================== Clover */
describe('Clover into the canonical day (ready, not connected)', () => {
  const day = fromClover(CLOVER_SAME_DAY);

  it('1. builds a valid canonical day', () => {
    expect(day).toMatchObject({ version: 'pos-1', date: '2026-10-24', source: 'clover', currency: 'USD' });
    expect(validateDay(day)).toEqual({ ok: true, errors: [] });
    expect(day.orders.map((o) => o.channel)).toEqual(['dine_in', 'dine_in', 'takeout', 'delivery', 'dine_in']);
    expect(day.orders.map((o) => o.diningOption)).toEqual(['Dine In', 'Dine In', 'Take Out', 'DoorDash Delivery', 'Dine In']);
  });

  it('2. turns cents into dollars once, to the cent', () => {
    centsClean(day);
    expect(day.orders[0]).toMatchObject({ net: 71.99, tax: 7.38, tips: 14.4, discounts: 0 });
    expect(day.orders[1]).toMatchObject({ net: 137.7, tax: 14.11, tips: 27.5, discounts: 15.3 }); // declined card not counted
    expect(day.orders[2].payments).toEqual([{ id: 'CP3', paidAt: '2026-10-25T01:58:00.000Z', refund: 14, refundedAt: '2026-10-25T02:10:00.000Z' }]);
    expect(day.orders[4]).toMatchObject({ voided: true, net: 0, voids: 42 });
    expect(day.orders[4].items.every((i) => i.voided)).toBe(true);
    // Ten 10-cent lines: summed as whole cents, exactly 1.
    const tiny = fromClover({ date: '2026-10-24', orders: [{ id: 'x', createdTime: Date.parse('2026-10-25T00:00:00Z'), lineItems: { elements: Array.from({ length: 10 }, (_, i) => ({ id: `l${i}`, name: 'Mint', price: 10 })) } }] });
    expect(tiny.orders[0].net).toBe(1);
    // An item priced by weight: unitQty in thousandths.
    const weighed = fromClover({ date: '2026-10-24', orders: [{ id: 'w', createdTime: Date.parse('2026-10-25T00:00:00Z'), lineItems: { elements: [{ id: 'l', name: 'Bulk Olives', price: 1299, unitQty: 1500 }] } }] });
    expect(weighed.orders[0].items[0]).toMatchObject({ qty: 1.5, net: 19.49, gross: 19.49 });
  });

  it('3. keeps names out of everything that leaves the room', () => {
    noNames(day);
    expect(day.people).toEqual({ 'TM-ana': 'Ana Ruiz', 'TM-ben': 'Ben Cho', 'TM-dee': 'Dee Park' });
  });

  it('reads Clover’s voided items list onto their checks, and leaves voids unknown when the list is missing or odd', () => {
    const at = Date.parse('2026-10-25T00:30:00Z');
    const withVoids = fromClover({ ...CLOVER_SAME_DAY, voidedItems: [
      { lineItem: { name: 'Fries', price: 600, printed: true, orderRef: { id: 'CLV1' } }, deletedTime: at, reason: 'Guest changed mind' },
      { lineItem: { name: 'Soda', price: 300, orderRef: { id: 'CLV1' } }, deletedTime: at },
      { lineItem: { name: 'Elsewhere', price: 900, orderRef: { id: 'not-today' } }, deletedTime: at },
    ] });
    expect(withVoids.gaps).not.toContain('voids');
    const o = withVoids.orders.find((x) => x.id === 'CLV1');
    expect(o.voids).toBe(9);
    expect(o.net).toBe(day.orders.find((x) => x.id === 'CLV1').net); // a removed item never changes what was sold
    const fries = o.items.find((i) => i.name === 'Fries'), soda = o.items.find((i) => i.name === 'Soda');
    expect(fries).toMatchObject({ voided: true, gross: 6 });
    expect(fries.sentAt).toBeTruthy(); // printed: it had gone to the kitchen
    expect(soda.sentAt).toBeNull();
    expect(validateDay(withVoids).ok).toBe(true);
    expect(fromClover({ ...CLOVER_SAME_DAY, voidedItems: null }).gaps).toContain('voids');
    expect(fromClover({ ...CLOVER_SAME_DAY, voidedItems: [{ item: 'Fries', amount: '6.00' }] }).gaps).toContain('voids');
    expect(fromClover({ ...CLOVER_SAME_DAY, voidedItems: [] }).gaps).not.toContain('voids'); // an empty list is a day with no voids
  });

  it('4. lists what Clover cannot say: null, never 0', () => {
    expect(day.gaps.sort()).toEqual(['comps', 'guests', 'overtime', 'tables', 'voids', 'wages']);
    expect(day.orders.every((o) => o.guests === null)).toBe(true);
    expect(day.labor.every((l) => l.regularHours === null && l.overtimeHours === null)).toBe(true);
    expect(figuresAllowed(day)).toMatchObject({ covers: false, overtime: false });
    const r = adaptDay('clover', CLOVER_SAME_DAY);
    expect(r.ok).toBe(true);
    expect(r.allowed).toMatchObject({ covers: false, overtime: false, wages: false });
    expect(r.allowed.say.join(' ')).toMatch(/labor cost cannot be read/);
  });

  it('5. matches the Toast totals on everything Clover reports', () => {
    const same = ['date', 'orders', 'net', 'tax', 'tips', 'discounts', 'voids', 'comps', 'laborHours'];
    expect(pick(summarizeDay(day), same)).toEqual(pick(PINNED, same));
    expect(pick(summarizeDay(toast), same)).toEqual(pick(PINNED, same));
    expect(summarizeDay(day).guests).toBeNull();
    const s = summarizeToast(files(day));
    expect(s.ok).toBe(true);
    expect(s.rows.recipes).toEqual(toastSummary.rows.recipes);
    expect(s.rows.channels).toEqual(toastSummary.rows.channels);
  });

  it('refuses dollars in a cents field instead of guessing', () => {
    const wrong = structuredClone(CLOVER_SAME_DAY);
    wrong.orders[0].lineItems.elements[0].price = 28.0001;
    expect(() => fromClover(wrong)).toThrow(/not whole cents/);
    const r = adaptDay('clover', wrong);
    expect(r).toMatchObject({ ok: false, day: null });
    expect(r.errors[0]).toMatch(/looks like dollars/);
    const text = structuredClone(CLOVER_SAME_DAY);
    text.payments[0].tipAmount = 'lots';
    expect(adaptDay('clover', text).ok).toBe(false);
  });
});

/* ================================================================= Lightspeed */
describe('Lightspeed into the canonical day (ready, not connected)', () => {
  const day = fromLightspeed(LIGHTSPEED_SAME_DAY);

  it('1. builds a valid canonical day and skips accounts that are not sales', () => {
    expect(day).toMatchObject({ version: 'pos-1', date: '2026-10-24', source: 'lightspeed' });
    expect(validateDay(day)).toEqual({ ok: true, errors: [] });
    expect(day.orders.map((o) => o.id)).toEqual(['A-1001', 'A-1002', 'A-1003', 'A-1004', 'A-1005']);
    expect(day.orders.map((o) => o.channel)).toEqual(['dine_in', 'dine_in', 'takeout', 'delivery', 'dine_in']);
    expect(day.orders.map((o) => o.diningOption)).toEqual(['Dine In', 'Dine In', 'Take Out', 'DoorDash', 'Dine In']);
  });

  it('2. parses decimal strings once and sums in cents', () => {
    centsClean(day);
    expect(day.orders[1]).toMatchObject({ net: 137.7, tax: 14.11, tips: 27.5, discounts: 15.3 });
    expect(day.orders[2].payments.find((p) => p.refund)).toMatchObject({ refund: 14, refundedAt: '2026-10-25T02:10:00.000Z' });
    expect(day.labor.map((l) => l.wages)).toEqual([99, 86.63, 182.63]);
  });

  it('3. keeps names out of everything that leaves the room', () => {
    noNames(day);
    expect(Object.values(day.people).sort()).toEqual(['Ana Ruiz', 'Ben Cho', 'Dee Park']);
  });

  it('4. lists gaps instead of guessing', () => {
    expect(day.gaps.sort()).toEqual(['comps', 'overtime']);
    expect(day.labor.every((l) => l.overtimeHours === null)).toBe(true);
    const noCovers = fromLightspeed({ ...LIGHTSPEED_SAME_DAY, sales: LIGHTSPEED_SAME_DAY.sales.map(({ nbCovers: _n, ...a }) => a) });
    expect(noCovers.gaps).toContain('guests');
    expect(noCovers.orders[0].guests).toBeNull();
    expect(figuresAllowed(noCovers).covers).toBe(false);
    const noRate = fromLightspeed({ ...LIGHTSPEED_SAME_DAY, shifts: LIGHTSPEED_SAME_DAY.shifts.map(({ hourlyRate: _h, ...s }) => s) });
    expect(noRate.gaps).toContain('wages');
    expect(noRate.labor.every((l) => l.wages === 0 && l.rate === undefined)).toBe(true);
    expect(adaptDay('lightspeed', { ...LIGHTSPEED_SAME_DAY, shifts: LIGHTSPEED_SAME_DAY.shifts.map(({ hourlyRate: _h, ...s }) => s) }).allowed.wages).toBe(false);
  });

  it('5. matches the pinned Toast totals and summarizeToast() figures', () => {
    expect(summarizeDay(day)).toEqual(PINNED);
    const s = summarizeToast(files(day));
    expect(s.rows.recipes).toEqual(toastSummary.rows.recipes);
    expect(s.rows.channels).toEqual(toastSummary.rows.channels);
    expect(s.toast.wage).toEqual(toastSummary.toast.wage);
  });

  it('refuses an amount it cannot read', () => {
    const bad = structuredClone(LIGHTSPEED_SAME_DAY);
    bad.sales[0].salesLines[0].totalNetAmountWithoutTax = '56,00 EUR';
    expect(adaptDay('lightspeed', bad).ok).toBe(false);
    const missing = structuredClone(LIGHTSPEED_SAME_DAY);
    delete missing.sales[0].salesLines[0].totalNetAmountWithoutTax;
    expect(adaptDay('lightspeed', missing).errors[0]).toMatch(/totalNetAmountWithoutTax/);
  });
});

/* ===================================================================== Revel */
describe('Revel into the canonical day (ready, not connected)', () => {
  const day = fromRevel(REVEL_SAME_DAY);

  it('1. builds a valid canonical day, reading wall-clock times in the restaurant zone', () => {
    expect(day).toMatchObject({ version: 'pos-1', date: '2026-10-24', source: 'revel' });
    expect(validateDay(day)).toEqual({ ok: true, errors: [] });
    expect(day.orders[0].openedAt).toBe('2026-10-25T00:10:00.000Z');
    expect(day.orders.map((o) => o.channel)).toEqual(['dine_in', 'dine_in', 'takeout', 'delivery', 'dine_in']);
    expect(day.orders.map((o) => o.diningOption)).toEqual(['Dine In', 'Dine In', 'Take Out', 'DoorDash Delivery', 'Dine In']);
  });

  it('2. parses decimals once and sums in cents', () => {
    centsClean(day);
    expect(day.orders[1]).toMatchObject({ net: 137.7, tax: 14.11, tips: 27.5, discounts: 15.3 });
    expect(day.orders[4]).toMatchObject({ voided: true, net: 0, tax: 0, voids: 42 });
  });

  it('3. keeps names out of everything that leaves the room', () => {
    noNames(day);
    expect(day.orders[0].serverRef).toBe('rv-11');
  });

  it('4. keeps an overtime split when Revel gives one, and lists gaps otherwise', () => {
    expect(day.gaps.sort()).toEqual(['comps', 'tables']);
    expect(day.labor.map((l) => [l.regularHours, l.overtimeHours])).toEqual([[6, 0], [5.25, 0], [7.5, 0]]);
    expect(figuresAllowed(day)).toEqual({ covers: true, overtime: true, say: [] });
    const bare = fromRevel({ ...REVEL_SAME_DAY, timesheets: REVEL_SAME_DAY.timesheets.map(({ regular_hours: _r, overtime_hours: _o, ...t }) => t) });
    expect(bare.gaps).toContain('overtime');
    expect(bare.labor.every((l) => l.overtimeHours === null)).toBe(true);
  });

  it('5. matches the pinned Toast totals and summarizeToast() figures', () => {
    expect(summarizeDay(day)).toEqual(PINNED);
    const s = summarizeToast(files(day));
    expect(s.rows.recipes).toEqual(toastSummary.rows.recipes);
    expect(s.rows.channels).toEqual(toastSummary.rows.channels);
    expect(s.toast.wage).toEqual(toastSummary.toast.wage);
  });

  it('an unknown dining code reads as the canonical default and keeps no made-up label', () => {
    const odd = fromRevel({ ...REVEL_SAME_DAY, orders: [{ ...REVEL_SAME_DAY.orders[0], dining_option: 9 }] });
    expect(odd.orders[0]).toMatchObject({ channel: 'dine_in', diningOption: 'Dine In' });
  });
});

/* ==================================================================== SpotOn */
describe('SpotOn into the canonical day (ready, not connected)', () => {
  const day = fromSpotOn(SPOTON_SAME_DAY);

  it('1. builds a valid canonical day', () => {
    expect(day).toMatchObject({ version: 'pos-1', date: '2026-10-24', source: 'spoton' });
    expect(validateDay(day)).toEqual({ ok: true, errors: [] });
    expect(day.orders.map((o) => o.diningOption)).toEqual(['Dine In', 'Dine In', 'Take Out', 'DoorDash Delivery', 'Dine In']);
  });

  it('2. parses decimals once, sums in cents, and leaves a declined card out', () => {
    centsClean(day);
    expect(day.orders[1]).toMatchObject({ net: 137.7, tips: 27.5, discounts: 15.3 });
  });

  it('3. keeps names out of everything that leaves the room', () => noNames(day));

  it('4. lists gaps instead of guessing', () => {
    expect(day.gaps.sort()).toEqual(['comps', 'tables']);
    const noGuests = fromSpotOn({ ...SPOTON_SAME_DAY, checks: SPOTON_SAME_DAY.checks.map(({ guestCount: _g, ...c }) => c) });
    expect(noGuests.orders.filter((o) => !o.voided).every((o) => o.guests === null)).toBe(true);
    expect(figuresAllowed(noGuests).covers).toBe(false);
  });

  it('5. matches the pinned Toast totals and summarizeToast() figures', () => {
    expect(summarizeDay(day)).toEqual(PINNED);
    const s = summarizeToast(files(day));
    expect(s.rows.recipes).toEqual(toastSummary.rows.recipes);
    expect(s.rows.channels).toEqual(toastSummary.rows.channels);
    expect(s.toast.wage).toEqual(toastSummary.toast.wage);
  });
});

/* =================================================================== Generic */
describe('any POS export by column sniffing', () => {
  it('reads money and time the way exports write them', () => {
    expect(['$1,234.50', '(12.00)', '-$5', '', '  ', 'abc', '1.2.3', '12'].map(parseMoney)).toEqual([1234.5, -12, -5, null, null, NaN, NaN, 12]);
    expect(wallClock('10/24/2026 5:10 PM', 'America/Los_Angeles')).toBe('2026-10-25T00:10:00.000Z');
    expect(wallClock('2026-10-24 17:10:00', 'America/Los_Angeles')).toBe('2026-10-25T00:10:00.000Z');
    expect(wallClock('5:10 PM', 'America/Los_Angeles', '2026-10-24')).toBe('2026-10-25T00:10:00.000Z');
    expect(wallClock('2026-10-24T17:10:00-07:00')).toBe('2026-10-25T00:10:00.000Z');
    expect(wallClock('13:70', 'America/Los_Angeles', '2026-10-24')).toBeNull();
    expect(wallClock('02/30/2026 5:00 PM')).toBeNull();
    expect(personRef('Ana  Ruiz')).toBe(personRef('ana ruiz'));
    expect(personRef('Ana Ruiz')).toMatch(/^p-[0-9a-f]{8}$/);
  });

  it('sniffs a messy order export: reordered, renamed, extra columns', () => {
    const s = sniffColumns(csvTable('o', GENERIC_ORDERS_CSV).headers);
    expect(s).toMatchObject({ kind: 'orders', sure: true, missing: [] });
    expect(s.map).toMatchObject({ id: 'Check #', opened: 'Time Opened', net: 'Net Sales', tax: 'Sales Tax', tips: 'Gratuity', guests: 'Party Size', channel: 'Order Type', server: 'Employee Name', voided: 'Void?' });
    expect(s.unmapped.sort()).toEqual(['Comments', 'Register']);
    expect(sniffColumns(csvTable('i', GENERIC_ITEMS_CSV).headers)).toMatchObject({ kind: 'items', sure: true });
    expect(sniffColumns(csvTable('s', GENERIC_SHIFTS_CSV).headers)).toMatchObject({ kind: 'shifts', sure: true, unmapped: ['Notes'] });
    expect(sniffColumns(csvTable('d', GENERIC_DAYS_CSV).headers)).toMatchObject({ kind: 'days', sure: true, unmapped: ['Weather'] });
    // Every synonym is lower case, so matching is on lower-cased headers.
    for (const fields of Object.values(GENERIC_FIELDS)) for (const syns of Object.values(fields)) for (const s2 of syns) expect(s2).toBe(s2.toLowerCase());
  });

  it('is not sure of a table with missing columns, and says which', () => {
    expect(sniffColumns(['Check #', 'Net Sales'])).toMatchObject({ kind: null, sure: false });
    expect(sniffColumns(['Check #', 'Net Sales']).missing.length).toBeGreaterThan(0);
    expect(sniffColumns(['Check #', 'Net Sales', 'Menu Item']).kind).toBe('items');
    expect(sniffColumns(['Employee', 'Clock In'])).toMatchObject({ kind: null, missing: ['out or hours'] });
    expect(sniffColumns(['Foo', 'Bar', 'Baz'])).toMatchObject({ kind: null, map: {} });
    expect(sniffColumns([])).toMatchObject({ kind: null });
    expect(sniffColumns(null)).toMatchObject({ kind: null });
  });

  it('1-5. builds a valid day equal to the Toast totals', () => {
    const out = genericDay();
    expect(out.days).toHaveLength(1);
    expect(out.manualDays).toEqual([]);
    const [day] = out.days;
    expect(day).toMatchObject({ version: 'pos-1', date: '2026-10-24', source: 'generic' });
    expect(validateDay(day)).toEqual({ ok: true, errors: [] });
    centsClean(day);
    noNames(day);
    expect(summarizeDay(day)).toEqual(PINNED);
    const s = summarizeToast(files(day));
    expect(s.rows.recipes).toEqual(toastSummary.rows.recipes);
    expect(s.rows.channels).toEqual(toastSummary.rows.channels);
    expect(s.toast.wage).toEqual(toastSummary.toast.wage);
  });

  it('fills unmapped and cannot, and lists gaps with null not 0', () => {
    const { days, report } = genericDay();
    expect(report.tables.map((t) => [t.name, t.kind])).toEqual([['orders.csv', 'orders'], ['items.csv', 'items'], ['shifts.csv', 'shifts']]);
    expect(report.tables[0].unmapped.sort()).toEqual(['Comments', 'Register']);
    const cannot = report.cannot.join('\n');
    expect(cannot).toContain('these columns were not used: Register, Comments');
    expect(cannot).toMatch(/No regular and overtime hours columns, so overtime cannot be read/);
    expect(days[0].gaps).toContain('overtime');
    expect(days[0].gaps).toContain('tips'); // one blank tip cell
    expect(days[0].labor.every((l) => l.overtimeHours === null)).toBe(true);

    const noGuests = fromGeneric([csvTable('orders.csv', GENERIC_ORDERS_CSV.replace('Party Size', 'Pager'))]);
    expect(noGuests.report.cannot).toContain('No guest count column, so covers cannot be read.');
    expect(noGuests.days[0].orders.every((o) => o.guests === null)).toBe(true);
    expect(figuresAllowed(noGuests.days[0]).covers).toBe(false);
    expect(validateDay(noGuests.days[0]).ok).toBe(true);

    const noPay = fromGeneric([csvTable('s.csv', GENERIC_SHIFTS_CSV.replace('Hourly Rate', 'Badge'))]);
    expect(noPay.days[0].gaps).toContain('wages');
    expect(noPay.report.cannot).toContain('No pay or wage column, so labor cost cannot be read.');
  });

  it('turns a day-level file into manual days, never into orders', () => {
    const out = fromGeneric([csvTable('days.csv', GENERIC_DAYS_CSV)]);
    expect(out.days).toEqual([]);
    expect(out.manualDays).toEqual([
      { date: '2026-10-23', covers: 118, net: 4210.5, laborHours: 61.5, laborCost: 1180.25 },
      { date: '2026-10-24', covers: 142, net: 5034.75, laborHours: 70, laborCost: 1342 },
      { date: '2026-10-25', covers: null, net: null, laborHours: null, laborCost: null },
    ]);
    expect(out.report.cannot.join(' ')).toMatch(/row 3: net '\(12\.00\)' is not a number/);
    expect(out.report.cannot.join(' ')).toContain('Weather');
    const r = adaptDay('generic', { tables: [csvTable('days.csv', GENERIC_DAYS_CSV)] });
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/manual days/);
  });

  it('leaves malformed rows out and says so, never drops them silently', () => {
    const messy = [
      'Check #,Time Opened,Net Sales,Party Size',
      '1,10/24/2026 5:10 PM,$10.00,2',
      ',10/24/2026 5:20 PM,$5.00,1', // no id
      '3,not a time,$5.00,1', // unreadable time
      '4,10/24/2026 5:30 PM,$abc,1', // unreadable money
      '1,10/24/2026 5:40 PM,$7.00,1', // duplicate id
      '5,10/24/2026 5:50 PM,,1', // no amount
      '6,10/24/2026 6:00 PM,"$1,200.00",-3', // negative guests read as unknown
      ',,,',
    ].join('\n');
    const out = fromGeneric([csvTable('m.csv', messy)]);
    expect(out.days[0].orders.map((o) => o.id)).toEqual(['1', '6']);
    expect(out.days[0].orders[1]).toMatchObject({ net: 1200, guests: null });
    const c = out.report.cannot.join('\n');
    for (const part of ['row 2: no order id', 'row 3: the time could not be read', "row 4: net '$abc' is not an amount", 'row 5: order 1 appears twice', 'row 6: no sales amount']) expect(c).toContain(part);
    expect(validateDay(out.days[0]).ok).toBe(true);
    // Items naming an order that is not there.
    const orphan = fromGeneric([csvTable('m.csv', messy), csvTable('i.csv', 'Check #,Item,Net Price\n99,Ghost,1.00')]);
    expect(orphan.report.cannot.join(' ')).toMatch(/1 item line named an order that is not in the orders table/);
  });

  it('reads the total less tax when there is no net column, and says so', () => {
    const out = fromGeneric([csvTable('t.csv', 'Order Id,Opened,Total,Tax,Guests\nA,2026-10-24 17:10,$110.00,$10.00,2')]);
    expect(out.days[0].orders[0].net).toBe(100);
    expect(out.report.cannot).toContain('No net sales column, so net sales were read as the total less tax.');
    const noTax = fromGeneric([csvTable('t.csv', 'Order Id,Opened,Total,Guests\nA,2026-10-24 17:10,$110.00,2')]);
    expect(noTax.days[0].orders[0].net).toBe(110);
    expect(noTax.report.cannot.join(' ')).toMatch(/may include tax/);
    expect(noTax.days[0].gaps).toContain('tax');
  });

  it('a hand-set mapping wins over sniffing', () => {
    const t = csvTable('x.csv', 'Ref,When,Money\nA,2026-10-24 17:10,12.50');
    expect(fromGeneric([t]).days).toEqual([]);
    const out = fromGeneric([t], { maps: { 'x.csv': { kind: 'orders', map: { id: 'Ref', opened: 'When', net: 'Money', bogus: 'Ref' } } } });
    expect(out.days[0].orders[0]).toMatchObject({ id: 'A', net: 12.5 });
  });

  it('splits orders into business days, a 1 am check belonging to the night before', () => {
    const out = fromGeneric([csvTable('o.csv', 'Order Id,Opened,Net,Guests\nA,2026-10-24 23:30,10,1\nB,2026-10-25 01:15,10,1\nC,2026-10-25 12:00,10,1')]);
    expect(out.days.map((d) => [d.date, d.orders.map((o) => o.id)])).toEqual([['2026-10-24', ['A', 'B']], ['2026-10-25', ['C']]]);
    expect(adaptDay('generic', { tables: [csvTable('o.csv', 'Order Id,Opened,Net,Guests\nA,2026-10-24 23:30,10,1\nC,2026-10-25 12:00,10,1')] }).errors[0]).toMatch(/2 business days/);
  });
});

/* ================================================================= detection */
describe('detectPos reads the shape only', () => {
  it('6. picks the right POS on each fixture and nothing on {}', () => {
    const cases = { toast: TOAST_SAME_DAY, clover: CLOVER_SAME_DAY, lightspeed: LIGHTSPEED_SAME_DAY, revel: REVEL_SAME_DAY, spoton: SPOTON_SAME_DAY };
    for (const [id, input] of Object.entries(cases)) expect(detectPos(input), id).toMatchObject({ id, confidence: 'sure' });
    expect(detectPos({ headers: csvTable('o', GENERIC_ORDERS_CSV).headers })).toMatchObject({ id: 'generic', confidence: 'sure' });
    expect(detectPos({ tables: genericTables() })).toMatchObject({ id: 'generic', confidence: 'sure' });
    expect(detectPos({})).toEqual({ id: null, confidence: null, why: 'Nothing to read.' });
    expect(detectPos(null).id).toBeNull();
    expect(detectPos({ orders: [] }).id).toBeNull();
    expect(detectPos({ headers: ['Foo', 'Bar'] }).id).toBeNull();
    expect(detectPos({ orders: [{ id: 1, colour: 'red' }] }).id).toBeNull();
  });

  it('never reads a value: the same keys with junk values give the same answer', () => {
    const junk = { sales: [{ accountReference: null, salesLines: [] }] };
    expect(detectPos(junk)).toMatchObject({ id: 'lightspeed', confidence: 'sure' });
  });
});

/* ================================================================ adaptDay */
describe('adaptDay never throws', () => {
  it('8. returns ok:false on garbage', () => {
    const garbage = [undefined, null, 42, 'orders', [], {}, { orders: 'nope' }, { orders: [null, 7, 'x'] }, { orders: [{ lineItems: { elements: [{ price: 'NaN' }] } }] }, { sales: [{ salesLines: [{}] }] }, { checks: [{ items: [{ netAmount: {} }] }] }, { tables: [{ name: 'x', headers: ['a'], rows: 'zzz' }] }];
    for (const id of Object.keys(POS_ADAPTERS)) {
      for (const g of garbage) {
        let r;
        expect(() => { r = adaptDay(id, g); }).not.toThrow();
        // An empty input can be a valid empty day only when it has a date; garbage never yields a day that fails validation.
        if (r.ok) expect(validateDay(r.day).ok).toBe(true);
        else expect(r.errors.length).toBeGreaterThan(0);
      }
    }
    expect(adaptDay('nope', {})).toMatchObject({ ok: false, day: null });
    expect(adaptDay('__proto__', {})).toMatchObject({ ok: false });
    expect(adaptDay('toString', {})).toMatchObject({ ok: false });
  });

  it('runs each adapter through the registry with the same result as calling it directly', () => {
    expect(adaptDay('toast', TOAST_SAME_DAY).day).toEqual(toast);
    expect(adaptDay('clover', CLOVER_SAME_DAY).day).toEqual(fromClover(CLOVER_SAME_DAY));
    expect(adaptDay('spoton', SPOTON_SAME_DAY)).toMatchObject({ ok: true, errors: [], allowed: { covers: true, overtime: true } });
    expect(adaptDay('generic', { tables: genericTables(), tz: 'America/Los_Angeles' }).day).toEqual(genericDay().days[0]);
  });

  it('refuses a name smuggled in as a reference', () => {
    const smuggle = structuredClone(SPOTON_SAME_DAY);
    smuggle.checks[0].employeeId = 'Zed Canaryman';
    smuggle.timecards[0].employeeId = 'zed@canary.test';
    const r = adaptDay('spoton', smuggle);
    expect(r.ok).toBe(true); // made opaque, not passed through
    const bare = JSON.stringify(withoutPeople(r.day));
    expect(bare).not.toContain('Canaryman');
    expect(bare).not.toContain('@');
  });

  it('is deterministic', () => {
    expect(JSON.stringify(adaptDay('generic', { tables: genericTables() }))).toBe(JSON.stringify(adaptDay('generic', { tables: genericTables() })));
    expect(JSON.stringify(fromRevel(REVEL_SAME_DAY))).toBe(JSON.stringify(fromRevel(REVEL_SAME_DAY)));
  });
});

/* ======================================================= review fixes (pos) */
describe('POS review fixes', () => {
  const T = (name, lines) => csvTable(name, lines.join('\n'));

  it('picking one date of a multi-day file keeps every other day off it', () => {
    const t = T('orders.csv', ['Order ID,Business Date,Opened,Net Sales,Tax,Tip,Guests', 'A1,2026-10-24,5:10 PM,100.00,9.00,15.00,2', 'B1,2026-10-25,6:00 PM,70.00,6.00,10.00,3']);
    expect(adaptDay('generic', { tables: [t] }).ok).toBe(false);
    const r = adaptDay('generic', { tables: [t] }, { date: '2026-10-24' });
    expect(r.ok).toBe(true);
    expect(r.day.orders.map((o) => o.id)).toEqual(['A1']);
    expect(summarizeDay(r.day).net).toBe(100);
    const r2 = adaptDay('generic', { tables: [t] }, { date: '2026-10-25' });
    expect(r2.day.orders.map((o) => o.net)).toEqual([70]);
  });

  it('a check number reused on another day is a different order, and items join by date', () => {
    const o = T('orders.csv', ['Check #,Business Date,Opened,Net Sales,Guests', '1,2026-10-24,5:10 PM,100.00,2', '1,2026-10-25,6:00 PM,70.00,3']);
    const out = fromGeneric([o]);
    expect(out.days.map((d) => [d.date, d.orders[0].net, d.orders[0].guests])).toEqual([['2026-10-24', 100, 2], ['2026-10-25', 70, 3]]);
    expect(out.report.cannot.join(' ')).not.toMatch(/appears twice/);
    const dated = T('items.csv', ['Check #,Date,Menu Item,Net Price', '1,2026-10-24,Burger,100.00', '1,2026-10-25,Salad,70.00']);
    const w = fromGeneric([o, dated]);
    expect(w.days.map((d) => d.orders[0].items.map((i) => i.name))).toEqual([['Burger'], ['Salad']]);
    const undated = T('items.csv', ['Check #,Menu Item,Net Price', '1,Burger,100.00']);
    const u = fromGeneric([o, undated]);
    expect(u.days.every((d) => d.orders[0].items.length === 0)).toBe(true);
    expect(u.report.cannot.join(' ')).toMatch(/more than one day/);
  });

  it('a grand total with a tip column is read less tax and tips', () => {
    const out = fromGeneric([T('orders.csv', ['Order ID,Opened,Grand Total,Tax,Tip', '1,2026-10-24 17:10,124.00,9.00,15.00'])]);
    const o = out.days[0].orders[0];
    expect([o.net, o.tips]).toEqual([100, 15]);
    expect(out.report.cannot.join(' ')).toMatch(/total less tax and tips/);
    const sales = fromGeneric([T('orders.csv', ['Order ID,Opened,Total Sales,Tax,Tip', '1,2026-10-24 17:10,109.00,9.00,15.00'])]);
    expect(sales.days[0].orders[0].net).toBe(100);
  });

  it('an overnight shift and an after-midnight order roll to the next morning', () => {
    const s = fromGeneric([T('shifts.csv', ['Employee,Clock In,Clock Out', 'Pat Lee,5:00 PM,1:00 AM'])], { date: '2026-10-24' });
    const l = s.days[0].labor[0];
    expect(s.days[0].date).toBe('2026-10-24');
    expect(l.hours).toBe(8);
    expect(l.inAt).toBe('2026-10-25T00:00:00.000Z');
    expect(l.outAt).toBe('2026-10-25T08:00:00.000Z');
    const late = fromGeneric([T('shifts.csv', ['Employee,Clock In,Clock Out', 'Pat Lee,6:00 PM,5:00 AM'])], { date: '2026-10-24' });
    expect(late.days[0].labor[0].hours).toBe(11);
    const o = fromGeneric([T('orders.csv', ['Order ID,Business Date,Time,Net Sales,Guests', '9,2026-10-24,12:30 AM,20.00,1'])]);
    expect(o.days[0].date).toBe('2026-10-24');
    expect(o.days[0].orders[0].openedAt).toBe('2026-10-25T07:30:00.000Z');
    const bad = fromGeneric([T('shifts.csv', ['Employee,Clock In,Clock Out', 'Pat Lee,2026-10-24 17:00,2026-10-24 16:00'])]);
    expect(bad.days).toEqual([]);
    expect(bad.report.cannot.join(' ')).toMatch(/clock-out comes before the clock-in/);
  });

  it('Lightspeed counts a payment once when it is embedded and top-level, and gaps a refund account', () => {
    const sales = [{ accountReference: 'A1', type: 'SALE', timeOfOpening: '2026-10-24T17:10:00-07:00', nbCovers: 2,
      salesLines: [{ name: 'x', quantity: '1', totalNetAmountWithoutTax: '50.00', taxAmount: '0' }],
      payments: [{ uuid: 'p1', netAmountWithTax: '55.00', tip: '5.00' }] }];
    const day = fromLightspeed({ sales, payments: [{ accountReference: 'A1', uuid: 'p1', netAmountWithTax: '55.00', tip: '5.00' }], tz: 'America/Los_Angeles' });
    expect(day.orders[0].tips).toBe(5);
    expect(day.orders[0].payments).toHaveLength(1);
    expect(day.gaps).not.toContain('refunds');
    const withRefund = fromLightspeed({ sales: [...sales, { accountReference: 'R1', type: 'REFUND', salesLines: [{ name: 'x', quantity: '-1', totalNetAmountWithoutTax: '-20.00' }] }], tz: 'America/Los_Angeles' });
    expect(withRefund.gaps).toContain('refunds');
    expect(validateDay(withRefund).ok).toBe(true);
  });
});

describe('Oracle MICROS Simphony', () => {
  const input = {
    menuItems: [{ num: 501, name: 'Grilled Salmon', majGrpName: 'Food', famGrpName: 'Mains' }], employees: [{ num: 7, fName: 'Ana', lName: 'Ruiz' }],
    orderTypes: [{ num: 1, name: 'Dine In' }], jobCodes: [{ num: 3, name: 'Server' }],
    guestChecks: [
      { guestCheckId: 9001, chkNum: 41, opnUTC: '2026-10-25T02:00:00', clsdUTC: '2026-10-25T03:10:00', gstCnt: 2, dscTtl: -4, tipTotal: 11, taxes: [{ taxCollTtl: 5.6 }], tblName: '12', otNum: 1, empNum: 7,
        detailLines: [{ dspQty: 2, aggTtl: 60, menuItem: { miNum: 501 } }, { dspQty: 1, aggTtl: 30, vdFlag: true, menuItem: { miNum: 501 } }, { aggTtl: -4, discount: { dscNum: 1 } }, { aggTtl: 72.6, tenderMedia: { tmedNum: 2 } }] },
    ],
    timeCards: [{ empNum: 7, jcNum: 3, clkInUTC: '2026-10-24T23:00:00', clkOutUTC: '2026-10-25T05:30:00', regHrs: 6, ovt1Hrs: 0.5, regPay: 108, ovt1Pay: 13.5 }],
  };

  it('reads a check from its own lines: net is items less discounts, a voided line is a void, names stay in people', () => {
    const day = fromSimphony(input);
    expect(day).toMatchObject({ version: 'pos-1', date: '2026-10-24', source: 'simphony' });
    expect(day.orders[0]).toMatchObject({ id: '9001', guests: 2, net: 56, tax: 5.6, tips: 11, discounts: 4, voids: 30, table: '12', channel: 'dine_in', serverRef: 'sim:7' });
    expect(day.orders[0].items.map((l) => [l.name, l.net, l.voided])).toEqual([['Grilled Salmon', 60, false], ['Grilled Salmon', 0, true]]);
    expect(day.labor[0]).toMatchObject({ employeeRef: 'sim:7', role: 'Server', hours: 6.5, wages: 121.5, overtimeHours: 0.5 });
    expect(day.people).toEqual({ 'sim:7': 'Ana Ruiz' });
    expect(JSON.stringify({ ...day, people: {} })).not.toMatch(/Ana|Ruiz/);
    expect(detectPos(input)).toMatchObject({ id: 'simphony' });
    expect(adaptDay('simphony', input)).toMatchObject({ ok: true, errors: [] });
  });

  it('refuses an amount it can’t read, and says when guest counts are missing instead of guessing', () => {
    expect(() => fromSimphony({ guestChecks: [{ chkNum: 1, opnUTC: '2026-10-25T02:00:00', detailLines: [{ aggTtl: 'lots', menuItem: { miNum: 1 } }] }] })).toThrow(/is not an amount/);
    const { gstCnt: _g, ...noGuests } = input.guestChecks[0];
    expect(fromSimphony({ ...input, guestChecks: [noGuests] }).gaps).toContain('guests');
  });
});
