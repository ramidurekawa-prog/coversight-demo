// A POS with no guest count or pay rate (Square, Clover): guests estimated from the mains, pay from typed rates.
import { describe, expect, it } from 'vitest';

import { estimateGuests, MAX_PARTY } from '../lib/data/pos/guests.js';
import { fillPay, unpricedPeople } from '../lib/data/pos/pay.js';
import { guestFit } from '../lib/data/readers.js';

const order = (id, option = 'Dine In', guests = '') => ({ 'Order Id': id, '# of Guests': guests, 'Dining Options': option, Voided: 'false' });
const item = (id, name, price, { qty = 1, cat = 'Food', voided = false } = {}) => ({ 'Order Id': id, 'Menu Item': name, 'Menu Group': '', 'Sales Category': cat, Qty: String(qty), 'Net Price': (price * qty).toFixed(2), 'Void?': voided ? 'true' : 'false' });

describe('guests estimated from the mains on each check', () => {
  const orders = [order('a'), order('b'), order('c'), order('d', 'Take Out'), { ...order('e'), Voided: 'true' }];
  const items = [
    // a: two mains, a starter-priced plate and drinks
    item('a', 'Ribeye', 42), item('a', 'Salmon', 34), item('a', 'Fries', 8), item('a', 'Wine', 60, { cat: 'Wine' }),
    // b: three of one main on one line, one voided main
    item('b', 'Burger', 30, { qty: 3 }), item('b', 'Ribeye', 42, { voided: true }),
    // c: drinks only
    item('c', 'Beer', 9, { cat: 'Beer', qty: 4 }),
    // d: takeout with four mains
    item('d', 'Burger', 30, { qty: 4 }),
  ];
  it('counts mains near the room’s usual main price, never drinks, sides or voided lines', () => {
    const r = estimateGuests(orders, items);
    const by = Object.fromEntries(r.rows.map((x) => [x['Order Id'], x['# of Guests']]));
    expect(by).toEqual({ a: '2', b: '3', c: '1', d: '1', e: '' });
    expect(r).toMatchObject({ estimated: 4, of: 4, mainPrice: 36 });
  });
  it('leaves a room alone when its POS sent any guest count: blanks there stay missing', () => {
    const mixed = [order('a', 'Dine In', '4'), order('b')];
    const r = estimateGuests(mixed, items);
    expect(r.estimated).toBe(0);
    expect(r.rows).toBe(mixed);
  });
  it('estimates nothing with no priced food line to read a main from', () => {
    expect(estimateGuests([order('c')], items.filter((i) => i['Order Id'] === 'c')).estimated).toBe(0);
    expect(estimateGuests([], []).estimated).toBe(0);
  });
  it('never puts more than the cap on one check', () => {
    const r = estimateGuests([order('a'), order('z')], [item('a', 'Ribeye', 40), item('z', 'Ribeye', 40, { qty: 200 })]);
    expect(r.rows[1]['# of Guests']).toBe(String(MAX_PARTY));
  });
  it('nothing is billed against estimated guests: the guest comparison is refused', () => {
    const covers = [1000, 1080, 940, 1020, 960, 1100, 900, 1050, 980, 1010, 1040, 970];
    const endMs = Date.parse('2026-11-29T00:00:00Z');
    const history = covers.map((c, i) => ({ iso: new Date(endMs - (covers.length - 1 - i) * 7 * 864e5 - 6 * 864e5).toISOString().slice(0, 10), own: true, covers: c, otMin: c * 0.5 + (i % 3) * 2, net: c * 40 }));
    const room = { fromToast: { end: '2026-11-29' }, history, levers: {}, leversOwn: [], menu: [] };
    expect(guestFit(room, 'otMinutes', '2026-11-29', { own: true })).not.toBeNull();
    expect(guestFit({ ...room, fromToast: { ...room.fromToast, guestsEstimated: { checks: 900, of: 900 } } }, 'otMinutes', '2026-11-29', { own: true })).toBeNull();
  });
});

describe('pay from rates the owner typed', () => {
  const row = (who, hours, wage = '0.00', pay = '0.00') => ({ Employee: who, 'Job Title': 'Server', Wage: wage, 'Payable Hours': String(hours), 'Total Hours': String(hours), 'Total Pay': pay });
  it('prices unpaid hours at that person’s rate and never touches a row the POS priced', () => {
    const rows = [row('Ana Ruiz', 8), row('ana  ruiz', 4.5), row('Bo Chen', 6), row('Cy Diaz', 5, '20.00', '100.00')];
    const r = fillPay(rows, { 'Ana Ruiz': 18.5 });
    expect(r.rows[0]).toMatchObject({ Wage: '18.50', 'Total Pay': '148.00' });
    expect(r.rows[1]).toMatchObject({ Wage: '18.50', 'Total Pay': '83.25' });
    expect(r.rows[2]).toBe(rows[2]);
    expect(r.rows[3]).toBe(rows[3]);
    expect(r).toMatchObject({ filled: 2, missing: ['Bo Chen'] });
  });
  it('lists who still has no rate, and ignores a rate that is not a positive number', () => {
    const rows = [row('Ana Ruiz', 8), row('Bo Chen', 6), row('Cy Diaz', 5, '20.00', '100.00')];
    expect(unpricedPeople(rows)).toEqual(['Ana Ruiz', 'Bo Chen']);
    expect(fillPay(rows, { 'Ana Ruiz': 0, 'Bo Chen': NaN }).filled).toBe(0);
  });
});
