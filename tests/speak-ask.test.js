// Say it, asking back (lib/data/speak-ask.js): what is missing or unclear
// becomes a short question with answers to tap, and the answer (tapped,
// typed or said) goes back into the rows. A figure only ever comes from
// the person's words.
import { describe, expect, it } from 'vitest';

import { readSpoken } from '../lib/data/speak.js';
import { applyAnswer, dayWords, questionsFor, questionWords, sharpen } from '../lib/data/speak-ask.js';

const today = '2026-12-09';
const known = { items: ['Salmon fillet', 'Salmon side', 'Romaine'], invoiceItems: ['Salmon fillet', 'Salmon side', 'Romaine hearts'], vendors: ['Sysco'] };
const read = (t, kind = null) => readSpoken(t, { kind, today, known });
const ask = (r) => questionsFor(r, { today, known });
const answer = (r, q, a) => applyAnswer(r, q, a, { today });

describe('questionsFor', () => {
  it('asks for net sales first when a day has none', () => {
    const r = read('yesterday 300 covers labor 900');
    const qs = ask(r);
    expect(qs[0]).toMatchObject({ type: 'number', k: 'sales', text: 'What were net sales yesterday?' });
    expect(qs.some((q) => q.type === 'labor')).toBe(true);
  });

  it('keeps a corrected figure without asking again, marked for the table', () => {
    const r = read('yesterday sales 9,800, labor was 2100 no wait 2150');
    expect(ask(r).some((q) => q.k === 'labor_cost' && q.type === 'pick')).toBe(false);
    expect(r.unsure.some((u) => u.k === 'labor_cost')).toBe(true);
  });

  it('asks what a stray number was, offering only empty columns', () => {
    const r = read('yesterday sales 9,800 and 77');
    const q = ask(r).find((x) => x.type === 'unused');
    expect(q.text).toBe('You said 77. What was it?');
    expect(q.answers.map((a) => a.label)).not.toContain('Net sales');
    expect(q.answers.at(-1).id).toBe('drop');
  });

  it('asks which name when one word fits several on the list', () => {
    const q = ask(read('threw out 4 pounds of salmon, it spoiled')).find((x) => x.k === 'item');
    expect(q.answers.map((a) => a.label)).toEqual(['Salmon fillet', 'Salmon side']);
  });

  it('asks for a price, a unit and a reason when they were not said', () => {
    const inv = ask(read('Sysco invoice: 20 salmon fillet'));
    expect(inv.map((q) => q.k)).toEqual(expect.arrayContaining(['unit_price', 'unit']));
    const waste = ask(read('tossed 3 romaine', 'waste'));
    expect(waste.length).toBeGreaterThan(0);
  });

  it('asks the day once for every day line that has none, and never more than three', () => {
    const r = read('sales 9,800 and 77 and 41');
    const qs = ask(r);
    expect(qs.filter((q) => q.type === 'day').length).toBeLessThanOrEqual(1);
    expect(qs.length).toBeLessThanOrEqual(3);
    // Waste with no day is today, marked, not asked.
    expect(ask(read('threw out 2 romaine, it spoiled', 'waste')).some((q) => q.type === 'day')).toBe(false);
  });

  it('asks nothing about a clear reading', () => {
    expect(ask(read('yesterday sales 9,800 dollars, 210 covers, labor cost 2,100 dollars'))).toEqual([]);
    expect(ask({ kind: null, rows: [], unsure: [], unused: [] })).toEqual([]);
  });

  it('reads a question aloud with its choices', () => {
    const q = ask(read('yesterday sales 9800, labor 900')).find((x) => x.type === 'labor');
    expect(questionWords(q)).toBe('Was 900 for labor dollars or hours? Dollars, or Hours?');
    expect(dayWords('2026-12-08', today)).toBe('yesterday');
    expect(dayWords('2026-12-07', today)).toBe('Monday, Dec 7');
  });
});

describe('applyAnswer', () => {
  it('takes a number from what was said, and asks again when there is none', () => {
    const r = read('yesterday 300 covers');
    const q = ask(r)[0];
    expect(answer(r, q, { text: 'twelve thousand four hundred' }).read.rows[0].sales).toBe('12400');
    expect(answer(r, q, { text: 'not sure' }).again).toMatch(/number/);
    expect(answer(r, q, { text: 'we were closed' }).read.rows[0].closed).toBe('yes');
  });

  it('moves a labor figure to hours when told, and clears its mark', () => {
    const r = read('yesterday sales 9800, labor 900');
    const q = ask(r).find((x) => x.type === 'labor');
    const out = answer(r, q, { text: 'that was hours' }).read;
    expect(out.rows[0]).toMatchObject({ labor_hours: '900', labor_cost: '' });
    expect(out.unsure.some((u) => u.k === 'labor_cost' || u.k === 'labor_hours')).toBe(false);
  });

  it('takes a tapped or spoken pick', () => {
    const r = read('threw out 4 pounds of salmon, it spoiled');
    const q = ask(r).find((x) => x.k === 'item');
    expect(answer(r, q, { id: 'Salmon side' }).read.rows[0].item).toBe('Salmon side');
    expect(answer(r, q, { text: 'the fillet' }).read.rows[0].item).toBe('Salmon fillet');
  });

  it('sets the day when told', () => {
    const r = read('sales 9,800, 300 covers');
    const q = ask(r).find((x) => x.type === 'day');
    const out = answer(r, q, { text: 'last monday' }).read;
    expect(out.rows[0].date).toBe('2026-12-07');
    expect(out.unsure.some((u) => u.k === 'date')).toBe(false);
  });

  it('places a stray number only where it was told, or leaves it out', () => {
    const r = read('yesterday sales 9,800 and 77');
    const q = ask(r).find((x) => x.type === 'unused');
    const placed = answer(r, q, { text: 'guests' }).read;
    expect(placed.rows[0].covers).toBe('77');
    expect(placed.unused).toEqual([]);
    const dropped = answer(r, q, { id: 'drop' }).read;
    expect(dropped.rows[0].covers).toBeUndefined();
    expect(dropped.unused).toEqual([]);
  });

  it('does not ask whether a rough figure is exact: it stays marked for the table', () => {
    const r = read('yesterday sales 9800, about 300 covers');
    expect(ask(r).some((q) => q.k === 'covers')).toBe(false);
    expect(r.unsure.some((u) => u.k === 'covers')).toBe(true);
  });
});

describe('waste reasons in other words', () => {
  it('reads “it went bad” as spoiled', () => {
    const r = read('threw out 2 romaine', 'waste');
    const q = ask(r).find((x) => x.k === 'reason');
    expect(answer(r, q, { text: 'it went bad' }).read.rows[0].reason).toBe('spoiled');
    expect(answer(r, q, { text: 'somebody burnt it' }).read.rows[0].reason).toBe('overcooked');
  });
});

describe('checked against the room’s own usual', () => {
  const usual = { sales: 17800, covers: 600, labor_cost: 4500, labor_hours: 210 };
  const askU = (r, extra = {}) => questionsFor(r, { today, known, usual, ...extra });

  it('asks about a figure far off a usual day, offering the slipped point', () => {
    const r = read('yesterday sales 178,000 dollars, 600 covers');
    const q = askU(r).find((x) => x.type === 'check');
    expect(q.text).toBe('Net sales of 178,000 is far above a usual day here (about 17,800). Did you mean 17,800?');
    expect(q.answers.map((a) => a.id)).toEqual(['17800', 'keep']);
    expect(answer(r, q, { id: '17800' }).read.rows[0].sales).toBe('17800');
    expect(answer(r, q, { text: 'yes that is right' }).read.rows[0].sales).toBe('178000');
  });

  it('asks nothing about figures near the usual', () => {
    expect(askU(read('yesterday sales 18,200 dollars, 610 covers, labor cost 4,400 dollars'))).toEqual([]);
  });

  it('settles dollars or hours from the usual, without asking', () => {
    const cost = sharpen(read('yesterday sales 18,000, labor 4,300'), { usual });
    expect(cost.rows[0]).toMatchObject({ labor_cost: '4300' });
    expect(askU(cost).some((q) => q.type === 'labor')).toBe(false);
    const hours = sharpen(read('yesterday sales 18,000, labor 205'), { usual });
    expect(hours.rows[0]).toMatchObject({ labor_hours: '205', labor_cost: '' });
  });

  it('checks an invoice price against the last price paid', () => {
    const r = read('Sysco invoice: 20 pounds of salmon fillet at 118 a pound');
    const q = askU(r, { lastPrices: { 'salmon fillet': { price: 11.8, unit: 'lb' } } }).find((x) => x.type === 'check');
    expect(q.text).toBe('Salmon fillet was 11.8 a lb last time. You said 118. Did you mean 11.8?');
    expect(answer(r, q, { text: 'eleven eighty' }).read.rows[0].unit_price).toBe('11.8');
  });
});
