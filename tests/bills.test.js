// Supplier invoices, the pure part: which lines are one invoice, how new ones
// join the ones already in, what a draft is checked for, and the sample's book.
import { describe, expect, it } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { billKey, mergeBillRows, rollBills } from '../lib/data/bill-rows.js';
import { sheetBills } from '../lib/data/bill-files.js';
import { billBook, billContext, billRows, billToDraft, checkBill, gmailCode, knownVendor, likelyItem, nameKey, num, sampleBills, tidyName, toDraft, tryDraft } from '../lib/data/bills.js';
import { deriveRoom } from '../lib/data/model.js';
import { dataEnd } from '../lib/data/readers.js';
import { SEED } from '../lib/data/seed.js';

const TODAY = '2026-12-22';
const row = (o) => ({ item: 'Salmon fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 12, qty: 10, date: '2026-12-01', invoice: 'A-1', ...o });
const draft = (o = {}) => toDraft({ vendor: 'Bay Fish Co.', invoice: 'A-9', date: '2026-12-20', lines: [{ item: 'Salmon fillet', unit: 'lb', qty: '10', price: '12.00', amount: '120.00' }], extras: [], total: '120.00', ...o });
const ctxOf = (bills, invoices = []) => billContext({ bills, invoices }, TODAY);

describe('invoices join the ones already in', () => {
  it('a new invoice adds; the same one again replaces its own copy only', () => {
    const a = [row(), row({ item: 'Halibut', unit_price: 20 })], b = [row({ invoice: 'A-2', date: '2026-12-08' })];
    expect(mergeBillRows(a, b)).toHaveLength(3);
    const again = mergeBillRows(mergeBillRows(a, b), [row({ qty: 11 })]);
    expect(again).toHaveLength(2);
    expect(again.find((r) => billKey(r) === billKey(row())).qty).toBe(11);
  });
  it('the number is the same however it is spaced, and another supplier may use it too', () => {
    expect(billKey(row({ invoice: 'a 1' }))).toBe(billKey(row()));
    expect(billKey(row({ vendor: 'Other' }))).not.toBe(billKey(row()));
  });
  it('a price list replaces the earlier list and never a saved invoice', () => {
    const list = [{ item: 'Butter', vendor: 'Dairy', unit_price: 4, qty: 1 }];
    const out = mergeBillRows([row(), { item: 'Old', vendor: 'X', unit_price: 1, qty: 1 }], list);
    expect(out).toEqual([row(), ...list]);
  });
});

describe('the prices a room reads from its invoices', () => {
  it('compares the last 28 days with before, on the same unit only', () => {
    const rows = [row({ date: '2026-10-23', invoice: '1', unit_price: 10, qty: 30 }), row({ date: '2026-11-10', invoice: '2', unit_price: 10, qty: 40 }), row({ date: '2026-12-10', invoice: '3', unit_price: 12, qty: 25 }), row({ date: '2026-12-17', invoice: '4', unit_price: 12, qty: 20 }), row({ date: '2026-12-17', invoice: '5', unit: 'case', unit_price: 300, qty: 1 })];
    const lb = rollBills(rows).filter((r) => r.unit === 'lb');
    expect(lb.map((r) => [r.unit_price, r.qty])).toEqual([[10, 70], [12, 45]]);
    expect(rollBills(rows).filter((r) => r.unit === 'case')).toHaveLength(1);
  });
  it('never claims more was bought when the invoices do not go back far enough', () => {
    const out = rollBills([row({ unit_price: 10, qty: 5 }), row({ invoice: '2', date: '2026-12-20', unit_price: 12, qty: 50 })]);
    expect(new Set(out.map((r) => r.qty)).size).toBe(1);
  });
  it('saving nothing back (the only invoice removed) leaves the room standing', () => {
    const ds = applyInputs(SEED, { oakland: { invoices: { rows: [] } } });
    expect(() => deriveRoom(ds, 'oakland')).not.toThrow();
  });
});

describe('reading a draft', () => {
  it('reads money as printed and never turns a blank into a zero', () => {
    expect([num('$1,204.50'), num('(12.00)'), num('12.00-'), num(''), num('n/a')]).toEqual([1204.5, -12, -12, null, null]);
  });
  it('uses the names on file: the supplier’s, and an item someone matched before', () => {
    expect(knownVendor('BAY FISH CO, INC.', ['Bay Fish Co.'])).toBe('Bay Fish Co.');
    expect(toDraft({ vendor: 'HARBOR PRODUCE CO, INC.' }).vendor).toBe('Harbor Produce Co, Inc.');
    expect(tidyName('ROMAINE HEARTS 48CT')).toBe('Romaine hearts 48CT');
    expect(likelyItem('SALMON FLT ATL 10LB', ['Salmon fillet', 'Butter'])).toBe('Salmon fillet');
    const d = toDraft({ vendor: 'BAY FISH CO', lines: [{ item: 'SALMON FLT', qty: 1, price: 2 }] }, { vendors: ['Bay Fish Co.'], names: { [nameKey('Bay Fish Co.', 'SALMON FLT')]: 'Salmon fillet' } });
    expect(d.lines[0]).toMatchObject({ item: 'Salmon fillet', printed: 'SALMON FLT', settled: true });
  });
  it('one tap is enough only when it reads whole and adds up', () => {
    expect(checkBill(draft(), ctxOf([])).clean).toBe(true);
    expect(checkBill(draft({ total: '125' }), ctxOf([])).flags[0]).toMatchObject({ level: 'look', field: 'total' });
    expect(checkBill(draft({ total: '' }), ctxOf([])).clean).toBe(false);
    expect(checkBill(draft({ vendor: '' }), ctxOf([])).stops).toBe(1);
    expect(checkBill(draft({ credit: true }), ctxOf([])).stops).toBe(1);
    expect(checkBill(draft({ lines: [{ item: 'X', qty: '', price: 2 }] }), ctxOf([])).stops).toBe(1);
  });
  it('asks before a messy name becomes a new item, says what a price move costs, and spots a second copy', () => {
    const saved = [row({ unit_price: 10 })];
    const like = checkBill(draft({ lines: [{ item: 'SALMON FLT', unit: 'lb', qty: 10, price: 12, amount: 120 }] }), ctxOf(saved));
    expect(like.flags.find((f) => f.like).like).toBe('Salmon fillet');
    const up = checkBill(draft(), ctxOf(saved));
    expect(up).toMatchObject({ clean: true, moreCents: 2000 });
    expect(checkBill(draft({ lines: [{ item: 'Salmon fillet', unit: 'lb', qty: 10, price: 120 }], total: 1200 }), ctxOf(saved)).clean).toBe(false);
    expect(checkBill(draft({ invoice: 'A-1', date: '2026-12-01' }), ctxOf(saved)).flags.some((f) => f.twin)).toBe(true);
  });
  it('keeps the same item at two prices as two lines, and joins the same price', () => {
    const l = { item: 'Eggs', unit: 'case', qty: 1, price: 40 };
    expect(billRows(draft({ lines: [l, l, { ...l, price: 42 }] })).map((r) => r.qty)).toEqual([2, 1]);
  });
  it('comes back from the book as it was saved', () => {
    const d = draft({ extras: [{ name: 'Tax', amount: 5 }], total: 125 });
    const back = billToDraft(billBook(billRows(d)).list[0]);
    expect(billRows(back)).toEqual(billRows(d));
  });
});

describe('a supplier’s own spreadsheet', () => {
  it('is one draft per invoice number, with no AI', () => {
    const text = 'Invoice #,Vendor,Date,Description,Unit,Qty,Unit price\n77,Bay Fish Co.,12/20/2026,Salmon,lb,10,12.00\n77,Bay Fish Co.,12/20/2026,Halibut,lb,5,20.00\n78,Bay Fish Co.,12/21/2026,Salmon,lb,4,12.00\n';
    const r = sheetBills([{ name: 'invoices.csv', text }]);
    expect(r.bills.map((b) => [b.invoice, b.lines.length])).toEqual([['77', 2], ['78', 1]]);
    expect(toDraft(r.bills[0]).date).toBe('2026-12-20');
  });
});

describe('Gmail’s confirmation', () => {
  it('is read only from Gmail’s own forwarding address', () => {
    expect(gmailCode({ from: 'Gmail Team <forwarding-noreply@google.com>', subject: '(#123456789) Gmail Forwarding Confirmation', text: '' })).toBe('123456789');
    expect(gmailCode({ from: 'forwarding-noreply@google.com.evil.com', subject: '(#123456789)', text: '' })).toBe(null);
  });
});

describe('the sample’s invoice book', () => {
  for (const id of Object.keys(SEED.rooms)) {
    it(`${id}: adds up to the same money Supplier prices shows, and the try-it invoice adds up`, () => {
      const d = deriveRoom(SEED, id);
      const book = billBook(sampleBills(d.room, dataEnd(d.room)));
      expect(book.cents).toBe(Math.round(d.inv.after * 100));
      const ctx = billContext(d.room, dataEnd(d.room));
      const t = checkBill(toDraft(tryDraft(d.room, dataEnd(d.room)), ctx), ctx);
      expect(t).toMatchObject({ stops: 0, addsUp: true, looks: 1 });
    });
  }
});
