import { describe, expect, it } from 'vitest';

import { CHANNEL_LABEL, channelFromLabel, figuresAllowed, POS_VERSION, summarizeDay, toExportRows, validateDay, withoutPeople } from '../lib/data/pos/canonical.js';
import { fromSquare } from '../lib/data/pos/square.js';
import { fromToast } from '../lib/data/pos/toast.js';
import { daysToFiles, mapToastDay } from '../lib/data/toast-api.js';
import { summarizeToast } from '../lib/data/toast.js';
import { ordersFor, timeFor } from './helpers/fake-toast';

/* The reference lists the sync's own tests use (tests/pos-sync.test.ts). */
const REFS = {
  employees: [{ guid: 'e1', firstName: 'Ana', lastName: 'Ruiz' }, { guid: 'e2', firstName: 'Ben', lastName: 'Cho' }, { guid: 'e3', firstName: 'Cam', lastName: 'Diaz' }, { guid: 'e4', firstName: 'Dee', lastName: 'Park' }, { guid: 'e5', firstName: 'Eli', lastName: 'Moss' }],
  jobs: [{ guid: 'j1', title: 'Server' }, { guid: 'j2', title: 'Line Cook' }, { guid: 'j3', title: 'Bartender' }],
  diningOptions: [{ guid: 'd1', name: 'Dine In' }, { guid: 'd2', name: 'Take Out' }, { guid: 'd3', name: 'DoorDash Delivery' }],
  salesCategories: [{ guid: 'c1', name: 'Food' }, { guid: 'c2', name: 'Liquor' }],
  tables: Array.from({ length: 12 }, (_, i) => ({ guid: `t${i + 1}`, name: String(i + 1) })),
};
const TZ = 'America/Los_Angeles';
const toastDay = (date) => ({ orders: ordersFor(date), timeEntries: timeFor(date), refs: REFS, tz: TZ });
const files = (rows) => daysToFiles([rows]);

describe('the canonical POS day', () => {
  it('carries its version and accepts a day built from Toast', () => {
    const day = fromToast({ ...toastDay('2026-10-24'), date: 20261024 });
    expect(POS_VERSION).toBe('pos-1');
    expect(day).toMatchObject({ version: 'pos-1', date: '2026-10-24', source: 'toast', tz: TZ });
    expect(validateDay(day)).toEqual({ ok: true, errors: [] });
    expect(day.orders).toHaveLength(130);
    expect(day.orders[0]).toMatchObject({ channel: 'delivery', diningOption: 'DoorDash Delivery', guests: 1, serverRef: 'e1', net: 36, discounts: 5 });
    expect(Object.keys(day.orders[0].items[0])).toEqual(expect.arrayContaining(['name', 'category', 'qty', 'net']));
  });

  it('works out the business day when nobody states it', () => {
    expect(fromToast(toastDay('2026-10-24')).date).toBe('2026-10-24'); // first clock-in, 4 pm Pacific
    expect(fromToast({ ...toastDay('2026-10-24'), orders: ordersFor('2026-10-24').map((o) => ({ ...o, businessDate: 20261023 })) }).date).toBe('2026-10-23');
    expect(fromToast({}).date).toBe('');
  });

  it('keeps names out of the record: references only, names in a directory that can be dropped', () => {
    const day = fromToast(toastDay('2026-10-24'));
    const names = REFS.employees.flatMap((e) => [e.firstName, e.lastName]);
    const bare = JSON.stringify(withoutPeople(day));
    for (const n of names) expect(bare).not.toContain(n);
    expect(day.labor.every((l) => /^e\d$/.test(l.employeeRef))).toBe(true);
    expect(day.people.e1).toBe('Ana Ruiz');
    // With no directory the rows still tell people apart, by reference.
    const rows = toExportRows(withoutPeople(day));
    expect(new Set(rows.time.map((r) => r.Employee))).toEqual(new Set(['e1', 'e2', 'e3', 'e4', 'e5']));
    expect(validateDay(withoutPeople(day)).ok).toBe(true);
  });

  it('refuses a day that is not in shape, and says why', () => {
    const day = fromToast(toastDay('2026-10-20'));
    const broken = {
      ...day, date: '10/20/26', source: 'nope',
      orders: [{ ...day.orders[0], channel: 'drive_thru', guests: 2.5, net: Number.NaN }, { ...day.orders[1], id: day.orders[0].id, closedAt: '2020-01-01T00:00:00.000Z' }],
      labor: [{ ...day.labor[0], employeeRef: 'Ana Ruiz', hours: -1 }],
    };
    const v = validateDay(broken);
    expect(v.ok).toBe(false);
    const all = v.errors.join('\n');
    for (const part of ['date must be', 'source must be', 'channel must be', 'guests must be a whole number', 'net must be a number', 'appears twice', 'ends before it starts', 'looks like a name', 'hours must be at least 0']) expect(all).toContain(part);
    expect(validateDay(null).ok).toBe(false);
    expect(validateDay({ date: '2026-10-20', source: 'toast' }).errors).toEqual(['orders must be a list', 'labor must be a list']);
  });

  it('totals a day, leaving voided orders out', () => {
    const date = '2026-10-24';
    const day = fromToast(toastDay(date));
    const s = summarizeDay(day);
    const orders = ordersFor(date), time = timeFor(date);
    expect(s).toEqual({
      date, orders: orders.length,
      guests: orders.reduce((n, o) => n + o.numberOfGuests, 0),
      net: orders.reduce((n, o) => n + o.checks[0].amount, 0),
      tax: 0, tips: 0,
      discounts: orders.reduce((n, o) => n + o.checks[0].appliedDiscounts.reduce((m, d) => m + d.discountAmount, 0), 0),
      voids: orders.flatMap((o) => o.checks[0].selections).filter((x) => x.voided).reduce((n, x) => n + x.preDiscountPrice, 0),
      comps: 0,
      laborHours: time.reduce((n, t) => n + t.regularHours + t.overtimeHours, 0),
      laborCost: time.reduce((n, t) => n + t.hourlyWage * t.regularHours + t.hourlyWage * 1.5 * t.overtimeHours, 0),
    });
    const voided = { ...day, orders: day.orders.map((o, i) => (i === 0 ? { ...o, voided: true } : o)) };
    expect(summarizeDay(voided).orders).toBe(s.orders - 1);
    expect(summarizeDay(voided).net).toBe(s.net - day.orders[0].net);
  });
});

describe('Toast through the canonical day', () => {
  it('writes exactly the rows the Toast lane writes today, on the sync fixtures', () => {
    // A Saturday (two pages of orders), a Friday, and ordinary weekdays.
    for (const date of ['2026-10-24', '2026-10-23', '2026-10-20', '2026-10-19', '2026-07-05']) {
      const api = toastDay(date);
      expect(toExportRows(fromToast(api))).toEqual(mapToastDay(api));
    }
  });

  it('writes the same rows for an untidy day too', () => {
    const api = {
      tz: 'America/New_York',
      refs: { ...REFS, employees: [...REFS.employees, { guid: 'e9', email: 'nameless@example.test' }, { guid: 'e10', chosenName: 'Jo', firstName: 'Joanna', lastName: 'Lee' }], menuGroups: [{ guid: 'g1', name: 'Mains' }] },
      orders: [
        null,
        { displayNumber: 41, createdDate: '2026-10-24T22:10:00.000+0000', closedDate: '2026-10-24T23:02:31.000+0000', numberOfGuests: -2, server: { guid: 'e10' }, table: { guid: 't3' }, diningOption: { guid: 'd2' },
          checks: [
            { amount: 31.005, paidDate: '2026-10-24T23:02:31.000+0000', appliedDiscounts: [{ discountAmount: -2.5 }],
              selections: [
                { displayName: '  Salmon ', quantity: 1, price: 26.5, preDiscountPrice: 29, itemGroup: { guid: 'g1' }, salesCategory: { guid: 'c1' }, sentDate: '2026-10-24T22:14:00.000+0000', appliedDiscounts: [{ discountAmount: 2.5 }] },
                { displayName: 'Old Fashioned', quantity: 0, price: 'x', salesCategory: { guid: 'c2' }, fulfillmentStatus: 'NEW', voided: true },
                { displayName: 'Deleted', quantity: 1, price: 9, deleted: true },
              ],
              payments: [{ guid: 'p1', paidDate: '2026-10-24T23:02:31.000+0000', tipAmount: 6, refund: { refundAmount: 4.5, refundDate: '2026-10-25T15:00:00.000+0000' } }, { guid: 'p2', refund: { refundAmount: 'n/a' } }] },
            { amount: 99, deleted: true, paidDate: '2026-10-24T23:59:00.000+0000', selections: [{ displayName: 'Ghost', price: 99 }], payments: [{ guid: 'p3' }] },
            { amount: 12, voided: true, selections: [{ displayName: 'Salad', quantity: 2, price: 28, fulfillmentStatus: 'READY', createdDate: '2026-10-24T22:20:00.000+0000' }] },
          ] },
        { guid: 'o-void', openedDate: 'not a date', createdDate: '2026-10-24T22:30:00.000+0000', voided: true, server: { guid: 'gone' }, checks: [{ amount: 18, selections: [{ displayName: 'Burger', quantity: 1, price: 18, createdDate: '2026-10-24T22:31:00.000+0000' }] }] },
        { guid: 'o-bare', paidDate: '2026-10-24T23:30:00.000+0000', deleted: true },
      ],
      timeEntries: [
        { employeeReference: { guid: 'e9' }, jobReference: { guid: 'j2' }, inDate: '2026-10-24T19:00:00.000+0000', outDate: '2026-10-25T03:30:00.000+0000', regularHours: 8, overtimeHours: 0.5, hourlyWage: 21.33 },
        { employeeReference: { guid: 'missing' }, inDate: '2026-10-24T20:00:00.000+0000', regularHours: 3.25, hourlyWage: 16 },
        { jobReference: { guid: 'j1' }, inDate: '', outDate: '2026-10-25T02:00:00.000+0000' },
        { employeeReference: { guid: 'e1' }, deleted: true, regularHours: 9 },
      ],
    };
    const mine = toExportRows(fromToast(api));
    expect(mine).toEqual(mapToastDay(api));
    expect(mine.orders).toHaveLength(3);
    expect(mine.orders[0]).toMatchObject({ 'Order Id': '41', Opened: '2026-10-24 18:10:00', Server: 'Jo Lee', Table: '3', 'Duration (Opened to Paid)': '1:49:00' }); // as the Toast lane does today: the latest paid stamp on any check
    const day = fromToast(api);
    expect(day.orders[0]).toMatchObject({ channel: 'takeout', tips: 6, discounts: 5, voids: 28, net: 31.005 });
    expect(day.date).toBe('2026-10-24');
  });

  it('gives summarizeToast() the same figures either way', () => {
    const api = toastDay('2026-10-24');
    const direct = summarizeToast(files(mapToastDay(api)));
    const viaCanonical = summarizeToast(files(toExportRows(fromToast(api))));
    expect(direct.ok).toBe(true);
    expect(viaCanonical).toEqual(direct);
  });
});

/* ----------------------------------------------------------------------------
 * TEST FIXTURE, hand-made: one Saturday dinner at a made-up restaurant, written
 * out twice. Once as Toast's Standard API would return it and once as Square's
 * Orders, Payments and Labor APIs would. Nothing here is a real restaurant's
 * data. Five orders (one canceled before it was sent) and three clock-ins.
 * Pacific time; 2026-10-25T00:10Z is 5:10 pm on Saturday 2026-10-24.
 * -------------------------------------------------------------------------- */
const PEOPLE = [{ id: 'TM-ana', first: 'Ana', last: 'Ruiz' }, { id: 'TM-ben', first: 'Ben', last: 'Cho' }, { id: 'TM-dee', first: 'Dee', last: 'Park' }];

const TOAST_SAME_DAY = {
  tz: TZ, date: '2026-10-24',
  refs: {
    employees: PEOPLE.map((p) => ({ guid: p.id, firstName: p.first, lastName: p.last })),
    jobs: [{ guid: 'job-server', title: 'Server' }, { guid: 'job-cook', title: 'Line Cook' }],
    diningOptions: [{ guid: 'do-in', name: 'Dine In' }, { guid: 'do-out', name: 'Take Out' }, { guid: 'do-dd', name: 'DoorDash Delivery' }],
    salesCategories: [{ guid: 'sc-food', name: 'Food' }, { guid: 'sc-wine', name: 'Wine' }],
  },
  orders: [
    { guid: 'toast-1', openedDate: '2026-10-25T00:10:00.000+0000', closedDate: '2026-10-25T01:22:00.000+0000', numberOfGuests: 2, server: { guid: 'TM-ana' }, diningOption: { guid: 'do-in' },
      checks: [{ amount: 71.99, taxAmount: 7.38, paidDate: '2026-10-25T01:22:00.000+0000', appliedDiscounts: [],
        selections: [
          { displayName: 'Grilled Salmon', quantity: 2, price: 56, preDiscountPrice: 56, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T00:10:00.000+0000' },
          { displayName: 'Glass of Pinot', quantity: 1, price: 15.99, preDiscountPrice: 15.99, salesCategory: { guid: 'sc-wine' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T00:10:00.000+0000' },
        ],
        payments: [{ guid: 'pay-1', paidDate: '2026-10-25T01:22:00.000+0000', amount: 79.37, tipAmount: 14.4 }] }] },
    { guid: 'toast-2', openedDate: '2026-10-25T01:05:00.000+0000', closedDate: '2026-10-25T02:35:30.000+0000', numberOfGuests: 4, server: { guid: 'TM-ben' }, diningOption: { guid: 'do-in' },
      checks: [{ amount: 137.7, taxAmount: 14.11, paidDate: '2026-10-25T02:35:30.000+0000', appliedDiscounts: [{ discountAmount: 15.3 }],
        selections: [
          { displayName: 'Ribeye Steak', quantity: 2, price: 75.6, preDiscountPrice: 84, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T01:05:00.000+0000' },
          { displayName: 'House Burger', quantity: 2, price: 34.2, preDiscountPrice: 38, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T01:05:00.000+0000' },
          { displayName: 'Glass of Pinot', quantity: 2, price: 27.9, preDiscountPrice: 31, salesCategory: { guid: 'sc-wine' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T01:05:00.000+0000' },
        ],
        payments: [
          { guid: 'pay-2a', paidDate: '2026-10-25T02:34:00.000+0000', amount: 75.9, tipAmount: 12 },
          { guid: 'pay-2b', paidDate: '2026-10-25T02:35:30.000+0000', amount: 75.91, tipAmount: 15.5 },
        ] }] },
    { guid: 'toast-3', openedDate: '2026-10-25T01:40:00.000+0000', closedDate: '2026-10-25T01:58:00.000+0000', numberOfGuests: 1, server: { guid: 'TM-ana' }, diningOption: { guid: 'do-out' },
      checks: [{ amount: 33, taxAmount: 3.38, paidDate: '2026-10-25T01:58:00.000+0000', appliedDiscounts: [],
        selections: [
          { displayName: 'House Burger', quantity: 1, price: 19, preDiscountPrice: 19, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T01:40:00.000+0000' },
          { displayName: 'Caesar Salad', quantity: 1, price: 14, preDiscountPrice: 14, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T01:40:00.000+0000' },
        ],
        payments: [{ guid: 'pay-3', paidDate: '2026-10-25T01:58:00.000+0000', amount: 36.38, tipAmount: 0, refund: { refundAmount: 14, refundDate: '2026-10-25T02:10:00.000+0000' } }] }] },
    { guid: 'toast-4', openedDate: '2026-10-25T02:15:00.000+0000', closedDate: '2026-10-25T02:40:00.000+0000', numberOfGuests: 2, server: { guid: 'TM-ben' }, diningOption: { guid: 'do-dd' },
      checks: [{ amount: 52, taxAmount: 5.33, paidDate: '2026-10-25T02:40:00.000+0000', appliedDiscounts: [],
        selections: [
          { displayName: 'Mushroom Risotto', quantity: 1, price: 24, preDiscountPrice: 24, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T02:15:00.000+0000' },
          { displayName: 'Grilled Salmon', quantity: 1, price: 28, preDiscountPrice: 28, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'SENT', createdDate: '2026-10-25T02:15:00.000+0000' },
        ],
        payments: [{ guid: 'pay-4', paidDate: '2026-10-25T02:40:00.000+0000', amount: 57.33, tipAmount: 0 }] }] },
    // Rung in and canceled before anything went to the kitchen.
    { guid: 'toast-5', openedDate: '2026-10-25T03:00:00.000+0000', voided: true, numberOfGuests: 2, diningOption: { guid: 'do-in' },
      checks: [{ amount: 42, voided: true, selections: [{ displayName: 'Ribeye Steak', quantity: 1, price: 42, preDiscountPrice: 42, salesCategory: { guid: 'sc-food' }, fulfillmentStatus: 'NEW' }], payments: [] }] },
  ],
  timeEntries: [
    { employeeReference: { guid: 'TM-ana' }, jobReference: { guid: 'job-server' }, inDate: '2026-10-24T23:30:00.000+0000', outDate: '2026-10-25T05:30:00.000+0000', regularHours: 6, overtimeHours: 0, hourlyWage: 16.5 },
    { employeeReference: { guid: 'TM-ben' }, jobReference: { guid: 'job-server' }, inDate: '2026-10-25T00:00:00.000+0000', outDate: '2026-10-25T05:15:00.000+0000', regularHours: 5.25, overtimeHours: 0, hourlyWage: 16.5 },
    { employeeReference: { guid: 'TM-dee' }, jobReference: { guid: 'job-cook' }, inDate: '2026-10-24T22:00:00.000+0000', outDate: '2026-10-25T06:00:00.000+0000', regularHours: 7.5, overtimeHours: 0, hourlyWage: 24.35 },
  ],
};

const usd = (amount) => ({ amount, currency: 'USD' });
const line = (name, catalog_object_id, quantity, each, discount = 0) => {
  const gross = each * +quantity;
  const tax = Math.round((gross - discount) * 0.1025);
  return { uid: `li-${name}`, name, catalog_object_id, quantity, base_price_money: usd(each), gross_sales_money: usd(gross), total_discount_money: usd(discount), total_tax_money: usd(tax), total_money: usd(gross - discount + tax) };
};
const SQUARE_SAME_DAY = {
  tz: TZ, date: '2026-10-24',
  teamMembers: PEOPLE.map((p) => ({ id: p.id, given_name: p.first, family_name: p.last })),
  categories: { 'cat-salmon': 'Food', 'cat-ribeye': 'Food', 'cat-burger': 'Food', 'cat-caesar': 'Food', 'cat-risotto': 'Food', 'cat-pinot': 'Wine' },
  guests: { 'sq-1': 2, 'sq-2': 4, 'sq-5': 2 },
  orders: [
    { id: 'sq-1', location_id: 'LOC-TEST', state: 'COMPLETED', created_at: '2026-10-25T00:10:00Z', closed_at: '2026-10-25T01:22:00Z', source: { name: 'Square Point of Sale' },
      line_items: [line('Grilled Salmon', 'cat-salmon', '2', 2800), line('Glass of Pinot', 'cat-pinot', '1', 1599)],
      total_money: usd(9377), total_tax_money: usd(738), total_discount_money: usd(0), total_tip_money: usd(1440), total_service_charge_money: usd(0) },
    { id: 'sq-2', location_id: 'LOC-TEST', state: 'COMPLETED', created_at: '2026-10-25T01:05:00Z', closed_at: '2026-10-25T02:35:30Z', source: { name: 'Square Point of Sale' },
      line_items: [line('Ribeye Steak', 'cat-ribeye', '2', 4200, 840), line('House Burger', 'cat-burger', '2', 1900, 380), line('Glass of Pinot', 'cat-pinot', '2', 1550, 310)],
      total_money: usd(17931), total_tax_money: usd(1411), total_discount_money: usd(1530), total_tip_money: usd(2750), total_service_charge_money: usd(0) },
    { id: 'sq-3', location_id: 'LOC-TEST', state: 'COMPLETED', created_at: '2026-10-25T01:40:00Z', closed_at: '2026-10-25T01:58:00Z', source: { name: 'Square Online' }, metadata: { covers: '1' },
      fulfillments: [{ uid: 'f3', type: 'PICKUP', state: 'COMPLETED' }],
      line_items: [line('House Burger', 'cat-burger', '1', 1900), line('Caesar Salad', 'cat-caesar', '1', 1400)],
      total_money: usd(3638), total_tax_money: usd(338), total_discount_money: usd(0), total_tip_money: usd(0) },
    { id: 'sq-4', location_id: 'LOC-TEST', state: 'COMPLETED', created_at: '2026-10-25T02:15:00Z', closed_at: '2026-10-25T02:40:00Z', source: { name: 'DoorDash' }, metadata: { guests: '2' },
      fulfillments: [{ uid: 'f4', type: 'DELIVERY', state: 'COMPLETED' }],
      line_items: [line('Mushroom Risotto', 'cat-risotto', '1', 2400), line('Grilled Salmon', 'cat-salmon', '1', 2800)],
      total_money: usd(5733), total_tax_money: usd(533), total_discount_money: usd(0), total_tip_money: usd(0) },
    { id: 'sq-5', location_id: 'LOC-TEST', state: 'CANCELED', created_at: '2026-10-25T03:00:00Z', source: { name: 'Square Point of Sale' },
      line_items: [line('Ribeye Steak', 'cat-ribeye', '1', 4200)],
      total_money: usd(4631), total_tax_money: usd(431), total_discount_money: usd(0), total_tip_money: usd(0) },
  ],
  payments: [
    { id: 'sqpay-1', order_id: 'sq-1', status: 'COMPLETED', created_at: '2026-10-25T01:22:00Z', updated_at: '2026-10-25T01:22:05Z', amount_money: usd(7937), tip_money: usd(1440), total_money: usd(9377), team_member_id: 'TM-ana' },
    { id: 'sqpay-2a', order_id: 'sq-2', status: 'COMPLETED', created_at: '2026-10-25T02:34:00Z', updated_at: '2026-10-25T02:34:04Z', amount_money: usd(7590), tip_money: usd(1200), total_money: usd(8790), team_member_id: 'TM-ben' },
    { id: 'sqpay-2b', order_id: 'sq-2', status: 'COMPLETED', created_at: '2026-10-25T02:35:30Z', updated_at: '2026-10-25T02:35:33Z', amount_money: usd(7591), tip_money: usd(1550), total_money: usd(9141), team_member_id: 'TM-ben' },
    { id: 'sqpay-2x', order_id: 'sq-2', status: 'FAILED', created_at: '2026-10-25T02:33:00Z', amount_money: usd(15181), tip_money: usd(9999), team_member_id: 'TM-ana' }, // a declined card: never counted
    { id: 'sqpay-3', order_id: 'sq-3', status: 'COMPLETED', created_at: '2026-10-25T01:58:00Z', updated_at: '2026-10-25T02:10:00Z', amount_money: usd(3638), total_money: usd(3638), refunded_money: usd(1400), team_member_id: 'TM-ana' },
    { id: 'sqpay-4', order_id: 'sq-4', status: 'COMPLETED', created_at: '2026-10-25T02:40:00Z', updated_at: '2026-10-25T02:40:02Z', amount_money: usd(5733), tip_money: usd(0), total_money: usd(5733), team_member_id: 'TM-ben' },
  ],
  shifts: [
    { id: 'sh-1', team_member_id: 'TM-ana', location_id: 'LOC-TEST', status: 'CLOSED', start_at: '2026-10-24T16:30:00-07:00', end_at: '2026-10-24T22:30:00-07:00', wage: { title: 'Server', hourly_rate: usd(1650) } },
    { id: 'sh-2', team_member_id: 'TM-ben', location_id: 'LOC-TEST', status: 'CLOSED', start_at: '2026-10-24T17:00:00-07:00', end_at: '2026-10-24T22:15:00-07:00', wage: { title: 'Server', hourly_rate: usd(1650) } },
    { id: 'sh-3', team_member_id: 'TM-dee', location_id: 'LOC-TEST', status: 'CLOSED', start_at: '2026-10-24T15:00:00-07:00', end_at: '2026-10-24T23:00:00-07:00', wage: { title: 'Line Cook', hourly_rate: usd(2435) },
      breaks: [{ id: 'br-1', start_at: '2026-10-24T19:00:00-07:00', end_at: '2026-10-24T19:30:00-07:00', name: 'Meal', is_paid: false }, { id: 'br-2', start_at: '2026-10-24T21:00:00-07:00', end_at: '2026-10-24T21:10:00-07:00', name: 'Rest', is_paid: true }] },
  ],
};

describe('Square into the canonical day (ready, not connected)', () => {
  const day = fromSquare(SQUARE_SAME_DAY);

  it('builds a valid canonical day', () => {
    expect(day).toMatchObject({ version: 'pos-1', date: '2026-10-24', source: 'square', currency: 'USD' });
    expect(validateDay(day)).toEqual({ ok: true, errors: [] });
    expect(day.orders.map((o) => o.channel)).toEqual(['dine_in', 'dine_in', 'takeout', 'delivery', 'dine_in']);
    expect(day.orders.map((o) => o.diningOption)).toEqual(['Dine In', 'Dine In', 'Take Out', 'DoorDash Delivery', 'Dine In']);
    expect(day.orders.map((o) => o.guests)).toEqual([2, 4, 1, 2, 2]);
    expect(day.orders[4]).toMatchObject({ voided: true, voids: 42, serverRef: '' });
  });

  it('turns integer cents into dollars without losing a cent', () => {
    expect(day.orders[0]).toMatchObject({ net: 71.99, tax: 7.38, tips: 14.4, discounts: 0 });
    expect(day.orders[1]).toMatchObject({ net: 137.7, tax: 14.11, tips: 27.5, discounts: 15.3 }); // the declined card's tip is not counted
    expect(day.orders[1].items.map((i) => [i.name, i.qty, i.net, i.gross])).toEqual([['Ribeye Steak', 2, 75.6, 84], ['House Burger', 2, 34.2, 38], ['Glass of Pinot', 2, 27.9, 31]]);
    expect(day.orders[2].payments).toEqual([{ id: 'sqpay-3', paidAt: '2026-10-25T01:58:00.000Z', refund: 14, refundedAt: '2026-10-25T02:10:00.000Z' }]);
    // 0.1 + 0.2 cents: summed as whole cents, so three 10-cent and 20-cent lines come to exactly 0.9.
    const tiny = fromSquare({ date: '2026-10-24', orders: [{ id: 'x', state: 'COMPLETED', created_at: '2026-10-25T00:00:00Z', line_items: [line('A', 'a', '3', 10), line('B', 'b', '3', 20)] }] });
    expect(tiny.orders[0].net).toBe(0.9);
    expect(tiny.orders[0].items.map((i) => i.net)).toEqual([0.3, 0.6]);
  });

  it('reads shifts: opaque references, unpaid breaks off, pay to the cent', () => {
    expect(day.labor).toEqual([
      { employeeRef: 'TM-ana', role: 'Server', inAt: '2026-10-24T23:30:00.000Z', outAt: '2026-10-25T05:30:00.000Z', hours: 6, wages: 99, regularHours: null, overtimeHours: null, rate: 16.5 },
      { employeeRef: 'TM-ben', role: 'Server', inAt: '2026-10-25T00:00:00.000Z', outAt: '2026-10-25T05:15:00.000Z', hours: 5.25, wages: 86.63, regularHours: null, overtimeHours: null, rate: 16.5 },
      { employeeRef: 'TM-dee', role: 'Line Cook', inAt: '2026-10-24T22:00:00.000Z', outAt: '2026-10-25T06:00:00.000Z', hours: 7.5, wages: 182.63, regularHours: null, overtimeHours: null, rate: 24.35 },
    ]);
    const bare = JSON.stringify(withoutPeople(day));
    for (const p of PEOPLE) { expect(bare).not.toContain(p.first); expect(bare).not.toContain(p.last); }
  });

  it('says what Square could not tell it instead of guessing', () => {
    expect(day.gaps).toEqual(['overtime', 'tables', 'voids', 'comps']); // every live order had a cover count
    const noCovers = fromSquare({ ...SQUARE_SAME_DAY, guests: {} });
    expect(noCovers.gaps).toContain('guests');
    // Unknown is carried as unknown, never as a measured zero.
    expect(noCovers.orders[0].guests).toBeNull();
    expect(validateDay(noCovers).ok).toBe(true);
    expect(validateDay({ ...noCovers, gaps: noCovers.gaps.filter((g) => g !== 'guests') }).ok).toBe(false);
    expect(toExportRows(noCovers).orders.map((r) => r['# of Guests'])).toEqual(noCovers.orders.map((o) => (o.guests == null ? '' : String(o.guests))));
    expect(toExportRows(noCovers).orders.map((r) => r['# of Guests'])).toContain('');
    expect(summarizeDay(noCovers).guests).toBeNull();
    expect(figuresAllowed(noCovers)).toMatchObject({ covers: false, overtime: false });
    expect(figuresAllowed(noCovers).say).toHaveLength(2);
    // Square never splits overtime: the shift says so and the export row leaves it empty.
    expect(day.labor.every((l) => l.overtimeHours === null && l.regularHours === null)).toBe(true);
    expect(toExportRows(day).time.every((r) => r['Overtime Hours'] === '' && r['Regular Hours'] === '' && r['Payable Hours'] !== '')).toBe(true);
    expect(figuresAllowed(day)).toMatchObject({ covers: true, overtime: false });
    expect(figuresAllowed(fromToast(TOAST_SAME_DAY))).toEqual({ covers: true, overtime: true, say: [] });
    const open = fromSquare({ shifts: [{ team_member_id: 'TM-ana', start_at: '2026-10-24T16:30:00-07:00', wage: { title: 'Server', hourly_rate: usd(1650) } }] });
    expect(open.labor[0]).toMatchObject({ outAt: null, hours: 0, wages: 0 });
    expect(open.date).toBe('2026-10-24');
    expect(validateDay(open).ok).toBe(true);
  });

  it('handles a currency with no cents', () => {
    const yen = fromSquare({ date: '2026-10-24', orders: [{ id: 'y', state: 'COMPLETED', created_at: '2026-10-25T00:00:00Z', total_money: { amount: 3300, currency: 'JPY' }, total_tax_money: { amount: 300, currency: 'JPY' }, line_items: [] }] });
    expect(yen.currency).toBe('JPY');
    expect(yen.orders[0]).toMatchObject({ net: 3000, tax: 300 });
  });
});

describe('the same day from two POS systems', () => {
  const toast = fromToast(TOAST_SAME_DAY);
  const square = fromSquare(SQUARE_SAME_DAY);

  it('gives identical day totals', () => {
    expect(validateDay(toast).ok).toBe(true);
    expect(summarizeDay(square)).toEqual(summarizeDay(toast));
    expect(summarizeDay(toast)).toEqual({ date: '2026-10-24', orders: 4, guests: 9, net: 294.69, tax: 30.2, tips: 41.9, discounts: 15.3, voids: 42, comps: 0, laborHours: 18.75, laborCost: 368.26 });
  });

  it('gives summarizeToast() identical figures through the export rows', () => {
    const a = toExportRows(toast), b = toExportRows(square);
    // The rows differ only in each system's own ids, and in the overtime split Square cannot give (left empty, never 0).
    const noIds = (rows) => Object.fromEntries(Object.entries(rows).map(([k, list]) => [k, list.map(({ 'Order Id': _o, 'Payment Id': _p, 'Regular Hours': _r, 'Overtime Hours': _t, ...r }) => r)]));
    expect(noIds(b)).toEqual(noIds(a));
    const fromToastRows = summarizeToast(files(a)), fromSquareRows = summarizeToast(files(b));
    expect(fromToastRows.ok).toBe(true);
    // Everything matches but overtime, which Square never states: unknown there, never a zero.
    const weeks = (x) => x.toast.history;
    expect(weeks(fromToastRows).every((w) => w.otMin === 0)).toBe(true);
    expect(weeks(fromSquareRows).every((w) => w.otMin === null)).toBe(true);
    expect(fromToastRows.toast.ot).toBeDefined();
    expect(fromSquareRows.toast.ot).toBeUndefined();
    const noOvertime = ({ toast: { ot: _ot, history, ...rest }, ...x }) => ({ ...x, toast: { ...rest, history: history.map(({ otMin: _m, ...w }) => w) } });
    expect(noOvertime(fromSquareRows)).toEqual(noOvertime(fromToastRows));
    expect(fromToastRows.rows.channels.map((c) => c.channel).sort()).toEqual(['Dine-in', 'DoorDash', 'Takeout']);
  });

  it('labels a channel when the POS gave none, and reads labels back', () => {
    expect(CHANNEL_LABEL).toEqual({ dine_in: 'Dine In', takeout: 'Take Out', delivery: 'Delivery' });
    expect(['Dine In', 'Take Out', 'DoorDash Delivery', 'Uber Eats', 'Online Ordering - Takeout', ''].map(channelFromLabel)).toEqual(['dine_in', 'takeout', 'delivery', 'delivery', 'takeout', 'dine_in']);
    const rows = toExportRows({ ...square, orders: square.orders.map(({ diningOption: _d, ...o }) => o) });
    expect(rows.orders.map((r) => r['Dining Options'])).toEqual(['Dine In', 'Dine In', 'Take Out', 'Delivery', 'Dine In']);
  });
});
