// The delivery check: short deliveries owed back to the cent, repeated invoice numbers, and where each credit stands.
import { describe, expect, test } from 'vitest';

import { creditBook, creditKey, creditRequest, receivingStats } from '../lib/data/receiving.js';
import { applyInputs } from '../lib/data/apply.js';
import { mapColumns, parseCSV, templateCSV, validate } from '../lib/data/ingest.js';
import { deriveRoom } from '../lib/data/model.js';
import { lineCheck } from '../lib/ai/playbook.js';
import { appendsKind, mergeRows } from '../lib/data/page/inputs.js';
import { SEED } from '../lib/data/seed.js';

const line = (o) => ({ date: '2026-10-20', invoice: '48213', vendor: 'Hollis Meats', item: 'Short rib', unit: 'lb', billed: 40, received: 40, price: 8.4, ...o });

describe('what is owed back', () => {
  test('short is billed minus what arrived, at the invoice price, to the cent', () => {
    const r = receivingStats([line({ received: 36.4 }), line({ item: 'Ground chuck', billed: 80, received: 80, price: 4.6 })]);
    expect(r.owedCents).toBe(3024); // 3.6 lb × $8.40
    expect(r.invoices).toHaveLength(1);
    expect(r.invoices[0].shortLines.map((l) => l.item)).toEqual(['Short rib']);
    expect(r.billedCents).toBe(33600 + 36800);
  });

  test('more arriving than billed owes nothing, and is kept as extra', () => {
    const r = receivingStats([line({ received: 42 })]);
    expect(r.owedCents).toBe(0);
    expect(r.invoices[0].extraLines).toHaveLength(1);
    expect(r.matched).toBe(1);
  });

  test('cents never drift on awkward decimals', () => {
    // 1.5 × 9.60 = 14.40 and 0.1 + 0.2 style float error must not leak into cents.
    expect(receivingStats([line({ billed: 28, received: 26.5, price: 9.6 })]).owedCents).toBe(1440);
    expect(receivingStats([line({ billed: 0.3, received: 0.1, price: 10 })]).owedCents).toBe(200);
  });

  test('the same invoice number from one supplier on two dates is flagged once, with the repeat billed', () => {
    const r = receivingStats([line({ date: '2026-10-16', invoice: '11870' }), line({ date: '2026-10-23', invoice: '11870' }), line({ invoice: '99', vendor: 'Other' }), line({ invoice: '99', vendor: 'Third' })]);
    expect(r.duplicates).toHaveLength(1);
    expect(r.duplicates[0].dates).toEqual(['2026-10-16', '2026-10-23']);
    expect(r.duplicates[0].billedCents).toBe(33600);
  });

  test('incomplete lines are ignored, never guessed', () => {
    expect(receivingStats([line({ price: undefined }), line({ invoice: '' })]).lines).toHaveLength(0);
  });
});

describe('where each credit stands', () => {
  const recv = receivingStats([line({ received: 36.4 }), line({ invoice: 'VG-7731', vendor: 'Valley Greens', item: 'Avocados', billed: 2, received: 1, price: 66 })]);
  const rib = creditKey('Hollis Meats', '48213', '2026-10-20');
  const avo = creditKey('Valley Greens', 'VG-7731', '2026-10-20');

  test('with nothing marked, everything is open', () => {
    const b = creditBook(recv, null);
    expect(b.openCents).toBe(3024 + 6600);
    expect(b.outstandingCents).toBe(b.openCents);
  });

  test('every short invoice is in exactly one state; a partial credit counts what was given', () => {
    const b = creditBook(recv, { [rib]: { state: 'received', at: 'x', cents: 2500 }, [avo]: { state: 'asked', at: 'x' } });
    expect(b.openCents).toBe(0);
    expect(b.askedCents).toBe(6600);
    expect(b.creditedCents).toBe(2500);
    expect(b.open + b.asked + b.credited).toBe(2);
  });

  test('a credit marked received with no amount counts the full amount owed; unknown states read as open', () => {
    const b = creditBook(recv, { [rib]: { state: 'received', at: 'x' }, [avo]: { state: 'lost', at: 'x' } });
    expect(b.creditedCents).toBe(3024);
    expect(b.openCents).toBe(6600);
  });

  test('the request is written from the invoice lines, with the total', () => {
    const r = creditRequest(recv.short.find((i) => i.vendor === 'Hollis Meats'), { room: 'Rosewood Oakland', from: 'Dana' });
    expect(r.subject).toBe('Credit for short delivery: invoice 48213 (Oct 20, 2026)');
    expect(r.body).toContain('Short rib: billed 40 lb, received 36.4 lb. Short 3.6 lb at $8.40 = $30.24');
    expect(r.body).toContain('Total credit due: $30.24.');
  });

  test('credit keys fit the action key id limit', () => {
    expect(creditKey('x'.repeat(200), 'y'.repeat(200), '2026-10-20').length).toBeLessThanOrEqual(120);
  });
});

describe('the sample and the deliveries input', () => {
  test('Oakland: three short deliveries owe $110.64; one invoice number repeats', () => {
    const d = deriveRoom(SEED, 'oakland');
    expect(d.recv.owedCents).toBe(11064);
    expect(d.recv.short.map((i) => i.vendor).sort()).toEqual(['Bay Fish Co.', 'Hollis Meats', 'Valley Greens']);
    expect(d.recv.duplicates.map((x) => x.invoice)).toEqual(['11870']);
  });

  test('a room with no deliveries says what it needs instead of a figure', () => {
    const d = deriveRoom(SEED, 'berkeley');
    expect(d.recv.lines).toHaveLength(0);
    const c = lineCheck('purchasing', d).checks.find((x) => x.id === 'purchasing:short');
    expect(c.status).toBe('needs');
  });

  test('the line check reads saved credits: asked for means no longer "not asked yet"', () => {
    const d = deriveRoom(SEED, 'oakland');
    const open = lineCheck('purchasing', d).checks.find((x) => x.id === 'purchasing:short');
    expect(open.status).toBe('found');
    expect(open.value).toBe('$110.64');
    expect(open.claim).toBe('obs');
    const credits = Object.fromEntries(d.recv.short.map((i) => [i.key, { state: 'asked', at: 'x' }]));
    const later = lineCheck('purchasing', d, { credits }).checks.find((x) => x.id === 'purchasing:short');
    expect(later.status).toBe('clear');
    expect(later.text).toContain('$110.64 asked for');
  });

  test('delivery figures never enter exposure or savings', () => {
    const withLines = deriveRoom(SEED, 'oakland');
    const none = deriveRoom({ ...SEED, rooms: { ...SEED.rooms, oakland: { ...SEED.rooms.oakland, deliveries: [] } } }, 'oakland');
    expect(none.recv.owedCents).toBe(0);
    expect(withLines.exposure).toBe(none.exposure);
    expect(withLines.candidates.some((c) => /deliver/i.test(c.kind || ''))).toBe(false);
  });

  test('entered deliveries replace the sample\'s, a typed line validates, and a repeat line replaces itself', () => {
    const now = new Date('2026-10-27T18:00:00Z');
    const { headers, rows } = parseCSV('Delivered,Invoice #,Supplier,Item,Unit,Billed,Received,Unit price\n10/24,A-1,Hollis Meats,Pork chop,lb,20,18.5,6.10\n');
    const m = mapColumns(headers, 'deliveries');
    expect(m.missing).toEqual([]);
    const res = validate('deliveries', rows, SEED.rooms.oakland, m.map, { now });
    expect(res.errors).toBe(0);
    expect(res.rows[0].date).toBe('2026-10-24');
    const ds = applyInputs(SEED, { oakland: { deliveries: { rows: res.rows } } });
    const d = deriveRoom(ds, 'oakland');
    expect(d.recv.lines).toHaveLength(1);
    expect(d.recv.owedCents).toBe(915); // 1.5 lb × $6.10
    expect(appendsKind('deliveries', {})).toBe(true);
    const again = mergeRows('deliveries', res.rows, [{ ...res.rows[0], received: 20 }]);
    expect(again.rows).toHaveLength(1);
    expect(again.rows[0].received).toBe(20);
  });

  test('refuses what cannot be right: future dates, nothing billed, the same line twice', () => {
    const now = new Date('2026-10-27T18:00:00Z');
    const base = { date: '2026-10-24', invoice: 'A-1', vendor: 'Hollis', item: 'Pork chop', billed: '20', received: '18', unit_price: '6.1' };
    expect(validate('deliveries', [{ ...base, date: '2026-11-30' }], SEED.rooms.oakland, null, { now }).errors).toBe(1);
    expect(validate('deliveries', [{ ...base, billed: '0' }], SEED.rooms.oakland, null, { now }).errors).toBe(1);
    expect(validate('deliveries', [base, base], SEED.rooms.oakland, null, { now }).errors).toBe(1);
    expect(validate('deliveries', [{ ...base, received: '25' }], SEED.rooms.oakland, null, { now }).warnings).toBe(1);
  });

  test('the template round-trips clean', () => {
    const { headers, rows } = parseCSV(templateCSV('deliveries', SEED.rooms.oakland));
    expect(validate('deliveries', rows, SEED.rooms.oakland, mapColumns(headers, 'deliveries').map, { now: new Date('2026-10-27T18:00:00Z') }).errors).toBe(0);
  });
});
