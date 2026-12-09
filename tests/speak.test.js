// Say it: loose words into rows for review (lib/data/speak.js). Only figures
// said, every doubt marked, nothing placed by guesswork.
import { describe, expect, it } from 'vitest';

import { guessKind, numbersIn, readSpoken, SAY_EXAMPLES, tidy } from '../lib/data/speak.js';
import { checkRows } from '../lib/data/page/inputs.js';
import { SEED } from '../lib/data/seed.js';

const today = '2026-12-09'; // a Wednesday
const known = { items: ['Salmon fillet', 'Romaine', 'Lemons', 'Ribeye steak'], invoiceItems: ['Romaine hearts', 'Salmon fillet'], vendors: ['Sysco', 'Restaurant Depot'] };
const read = (text, kind = null) => readSpoken(text, { kind, today, known });
const marks = (r) => r.unsure.map((u) => `${u.row}:${u.k}`);

describe('numbers as people say them', () => {
  it.each([
    ['12,400', 12400], ['$1,200.50', 1200.5], ['12k', 12000], ['9.8k', 9800], ['8 grand', 8000],
    ['twelve thousand four hundred', 12400], ['a hundred and twenty', 120], ['fourteen thousand two hundred and fifty', 14250],
    ['two and a half', 2.5], ['twelve point five', 12.5], ['twenty five', 25], ['12 thousand 400', 12400], ['ninety six', 96],
  ])('%s', (said, v) => expect(numbersIn(said)).toEqual([v]));

  it('keeps separate figures apart', () => {
    expect(numbersIn('9.8k 210 guests 70 hours')).toEqual([9800, 210, 70]);
    expect(numbersIn('6 cases at 32.50')).toEqual([6, 32.5]);
  });
});

describe('a day of sales and labor', () => {
  it('reads the usual sentence, with yesterday as the date', () => {
    const r = read('Yesterday we did 12,400 in sales, 310 covers, labor was 2,150 dollars, 96 hours.');
    expect(r.kind).toBe('days');
    expect(r.rows).toEqual([{ date: '2026-12-08', sales: '12400', covers: '310', labor_cost: '2150', labor_hours: '96' }]);
    expect(r.unsure).toEqual([]);
  });

  it('drops fillers, takes the corrected figure and marks it, marks "about"', () => {
    const r = read('um so we did twelve thousand four hundred bucks today, about 140 covers, labor was 2100 no wait 2150 dollars and 62 hours');
    expect(r.rows[0]).toMatchObject({ date: today, sales: '12400', covers: '140', labor_cost: '2150', labor_hours: '62' });
    expect(marks(r)).toEqual(expect.arrayContaining(['1:covers', '1:labor_cost']));
    expect(r.unsure.find((u) => u.k === 'labor_cost').why).toMatch(/2100 and then 2150/);
    expect(r.heard).not.toMatch(/\bum\b/i);
  });

  it('labor said without dollars or hours is read and marked, never silently', () => {
    const r = read('sales 9,000, labor 2,100');
    expect(r.rows[0].labor_cost).toBe('2100');
    expect(r.unsure.find((u) => u.k === 'labor_cost').why).toMatch(/dollars, not hours/);
  });

  it('several fields in a row each find their own words', () => {
    const r = read('sales 9.8k 210 guests 70 labor hours overtime 45 minutes comps were 180 dollars');
    expect(r.rows[0]).toMatchObject({ sales: '9800', covers: '210', labor_hours: '70', overtime_minutes: '45', voids_comps: '180' });
  });

  it('two days said make two lines', () => {
    const r = read('monday 10k sales 200 covers, tuesday 11,200 sales 230 covers');
    expect(r.rows).toEqual([{ date: '2026-12-07', sales: '10000', covers: '200' }, { date: '2026-12-08', sales: '11200', covers: '230' }]);
  });

  it('a day not said is today, and marked', () => {
    const r = read('we did 8 grand and 180 covers');
    expect(r.rows[0].date).toBe(today);
    expect(marks(r)).toContain('1:date');
  });

  it.each([
    ['the 3rd we did 8 grand', '2026-12-03'], ['december 5th sales were 9000', '2026-12-05'], ['on 12/1 sales 9000', '2026-12-01'],
    ['last night sales 9000', '2026-12-08'], ['the day before yesterday sales 9000', '2026-12-07'], ['last wednesday sales 9000', '2026-12-02'],
  ])('%s', (said, date) => expect(read(said).rows[0].date).toBe(date));

  it('a number with no word for what it is goes nowhere, and is listed as heard', () => {
    const r = read('sales 9000 and then 300');
    expect(r.rows[0]).not.toHaveProperty('covers');
    expect(r.unused).toEqual(['300']);
  });

  it('what it reads passes the editor’s own checks', () => {
    const room = SEED.rooms[Object.keys(SEED.rooms)[0]];
    const r = read('Yesterday we did 12,400 in sales, 310 covers, labor was 2,150 dollars, 96 hours.');
    const res = checkRows('days', r.rows, room, {}, { now: new Date(`${today}T20:00:00Z`) });
    expect(res.issues.filter((x) => x.level === 'error')).toEqual([]);
    expect(res.rows[0]).toMatchObject({ sales: 12400, covers: 310 });
  });
});

describe('lines: invoices, counts, waste', () => {
  it('an invoice: supplier, units, prices, names matched to the room’s list and marked', () => {
    const r = read('Sysco invoice: 6 cases of romaine at 32.50 a case, 20 pounds of salmon at 11.80 a pound.');
    expect(r.kind).toBe('invoices');
    expect(r.rows).toEqual([
      { item: 'Romaine hearts', vendor: 'Sysco', unit: 'case', qty: '6', unit_price: '32.5' },
      { item: 'Salmon fillet', vendor: 'Sysco', unit: 'lb', qty: '20', unit_price: '11.8' },
    ]);
    expect(marks(r)).toEqual(['1:item', '2:item']);
  });

  it('a total is turned into a unit price only with a mark that says so', () => {
    const r = read('romaine 4 cases for 130 dollars and 2 bags of lemons at 18 each from restaurant depot');
    expect(r.rows[0]).toMatchObject({ item: 'Romaine hearts', unit: 'case', qty: '4', unit_price: '32.5', vendor: 'Restaurant Depot' });
    expect(r.unsure.find((u) => u.row === 1 && u.k === 'unit_price').why).toMatch(/\$130 total/);
    expect(r.rows[1]).toMatchObject({ item: 'Lemons', unit: 'bag', qty: '2', unit_price: '18' });
  });

  it('a count', () => {
    const r = read('we have twelve and a half pounds of salmon on hand and three cases romaine');
    expect(r.kind).toBe('counts');
    expect(r.rows).toEqual([{ item: 'Salmon fillet', close: '12.5', unit: 'lb' }, { item: 'Romaine', close: '3', unit: 'case' }]);
  });

  it('a bare list is asked about, not guessed', () => {
    expect(guessKind('Salmon 14 pounds, romaine 3 cases')).toBeNull();
    expect(read('Salmon 14 pounds, romaine 3 cases').kind).toBeNull();
    expect(read('Salmon 14 pounds, romaine 3 cases', 'counts').rows).toHaveLength(2);
  });

  it('waste: the reason said after the line belongs to it; a missing reason is left to pick', () => {
    const r = read('Threw out 4 pounds of salmon, it spoiled. Dropped 2 steaks. Tossed 3 lemons.');
    expect(r.kind).toBe('waste');
    expect(r.rows.map((x) => [x.item, x.qty, x.reason])).toEqual([['Salmon fillet', '4', 'spoiled'], ['Ribeye steak', '2', 'dropped'], ['Lemons', '3', '']]);
    expect(marks(r)).toContain('3:reason');
  });

  it('a text from the chef: the item is the words next to its quantity, the supplier is the word before "invoice"', () => {
    const r = readSpoken('Hey chef here - we threw out 4 lb salmon last night, it went bad. Dropped 2 ribeyes too.', { today });
    expect(r.rows.map((x) => [x.item, x.qty, x.reason, x.date])).toEqual([['Salmon', '4', 'spoiled', '2026-12-08'], ['Ribeyes', '2', 'dropped', '2026-12-08']]);
    expect(readSpoken('Sysco invoice, 6 cases of romaine at 32.50 a case', { today, kind: 'invoices' }).rows[0]).toMatchObject({ item: 'Romaine', vendor: 'Sysco' });
  });

  it('every example under the mic reads to rows', () => {
    for (const [kind, said] of Object.entries(SAY_EXAMPLES)) expect(read(said, kind).rows.length, kind).toBeGreaterThan(0);
  });
});

describe('tidy', () => {
  it('takes out fillers and fixes the first capital', () => {
    expect(tidy('um so uh we did 12,400 , yeah')).toBe('We did 12,400, yeah'.replace(', yeah', ','));
  });
});
