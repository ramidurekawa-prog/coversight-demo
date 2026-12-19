// Say it, pack math: "12 cases of Coke, 30 packs" is 360 cans, placed in the
// unit the room counts the item in, said back before it is saved; and what a
// count makes (lib/data/stock-cover.js): "12 lb of salmon makes 24 plates",
// held against Covercast's call.
import { describe, expect, it } from 'vitest';

import { readSpoken } from '../lib/data/speak.js';
import { applyAnswer, questionsFor, questionWords } from '../lib/data/speak-ask.js';
import { coversFor, coverWords, inUnit, stockCovers } from '../lib/data/stock-cover.js';
import { RECIPES, SEED } from '../lib/data/seed.js';
import { checkRows } from '../lib/data/page/inputs.js';

const today = '2026-12-11';
const known = { items: ['Coke', 'House red', 'Romaine hearts', 'Salmon fillet'], units: { coke: 'can', 'house red': 'bottle', 'romaine hearts': 'case', 'salmon fillet': 'lb' } };
const counts = (t, k = known) => readSpoken(t, { kind: 'counts', today, known: k });

describe('pack math', () => {
  it.each([
    ['12 cases of coke 30 packs', '360'],
    ['12 cases of coke, 30 pack', '360'],
    ['counted 12 30-packs of coke', '360'],
    ['coke 12 cases of 24', '288'],
    ['12 cases of 24 cans of coke', '288'],
    ['coke, 10 cases, 24 to a case', '240'],
    ['coke 10 cases 24 per case', '240'],
  ])('%s is %s cans', (t, n) => {
    const r = counts(t);
    expect(r.rows).toEqual([expect.objectContaining({ item: 'Coke', close: n, unit: 'can' })]);
    expect(r.unused).toEqual([]);
    const u = r.unsure.find((x) => x.k === 'close');
    expect(u.why).toMatch(new RegExp(`= ${n} cans`));
    expect(u.pack.total).toBe(Number(n));
  });

  it('adds loose ones beside the cases', () => {
    const r = counts('2 cases and 5 bottles of house red, 12 to a case');
    expect(r.rows).toEqual([expect.objectContaining({ item: 'House red', close: '29', unit: 'bottle' })]);
    expect(counts('house red 2 cases of 12 and 5 bottles').rows[0].close).toBe('29');
  });

  it('keeps cases where the room counts in cases', () => {
    const r = counts('romaine 3 cases and 12 heads, 24 per case');
    expect(r.rows[0]).toEqual(expect.objectContaining({ item: 'Romaine hearts', close: '3.5', unit: 'case' }));
    expect(counts('6 cases of romaine').unsure.filter((x) => x.k === 'close')).toEqual([]);
  });

  it('asks the case size instead of guessing it', () => {
    const r = counts('4 cases of coke and 6 cans');
    expect(r.rows[0]).toEqual(expect.objectContaining({ item: 'Coke', close: '4', unit: 'case' }));
    expect(r.unsure[0].pack).toEqual(expect.objectContaining({ size: null, loose: 6 }));
    const only = counts('3 cases of coke');
    expect(only.unsure[0].why).toMatch(/You count Coke in cans/);
  });

  it('works for waste and leaves other lines alone', () => {
    const w = readSpoken('wasted 2 cases of coke 24 count, damaged', { kind: 'waste', today, known });
    expect(w.rows[0]).toEqual(expect.objectContaining({ item: 'Coke', qty: '48', unit: 'can' }));
    const two = counts('salmon fillet 14 pounds and 2 cases of coke of 24');
    expect(two.rows).toEqual([expect.objectContaining({ item: 'Salmon fillet', close: '14', unit: 'lb' }), expect.objectContaining({ item: 'Coke', close: '48' })]);
    expect(counts('6 cases of romaine 4 cases of kale').rows.map((x) => x.close)).toEqual(['6', '4']);
  });

  it('passes the row checks once placed', () => {
    const r = counts('12 cases of coke 30 packs');
    const oak = SEED.rooms.oakland;
    const room = { ...oak, counts: [...oak.counts, { item: 'Coke', unit: 'can', open: 300, received: 400, close: 320, tol: 0.03, cat: 'Bar', cost: 0.5 }] };
    const res = checkRows('counts', r.rows, room, {}, { now: new Date(`${today}T20:00:00Z`) });
    expect(res.issues.filter((x) => x.level === 'error')).toEqual([]);
    expect(res.rows[0]).toMatchObject({ item: 'Coke', close: 360 });
  });
});

describe('the sum said back', () => {
  const ask = (t) => { const r = counts(t); return { r, q: questionsFor(r, { today, known })[0] }; };

  it('confirms the total first, without reading the choices aloud', () => {
    const { q } = ask('12 cases of coke 30 packs');
    expect(q.type).toBe('pack');
    expect(q.text).toBe('12 cases of 30 is 360 cans of Coke. Count 360 cans?');
    expect(questionWords(q)).toBe(q.text);
    expect(q.answers.map((a) => a.label)).toEqual(['360 cans', 'Just 12 cases']);
  });

  it('takes yes, the cases, or a corrected number', () => {
    const { r, q } = ask('12 cases of coke 30 packs');
    const yes = applyAnswer(r, q, { text: 'yes' }, { today }).read;
    expect(yes.rows[0]).toEqual(expect.objectContaining({ close: '360', unit: 'can' }));
    expect(yes.unsure).toEqual([]);
    expect(applyAnswer(r, q, { id: 'outer' }, { today }).read.rows[0]).toEqual(expect.objectContaining({ close: '12', unit: 'case' }));
    expect(applyAnswer(r, q, { text: '350' }, { today }).read.rows[0].close).toBe('350');
  });

  it('does the math once the case size is said', () => {
    const a = ask('4 cases of coke and 6 cans');
    expect(a.q.text).toBe('How many cans come in a case of Coke?');
    expect(applyAnswer(a.r, a.q, { text: 'twenty four' }, { today }).read.rows[0]).toEqual(expect.objectContaining({ close: '102', unit: 'can' }));
    expect(applyAnswer(a.r, a.q, { text: 'not sure' }, { today }).again).toMatch(/like 24/);
    const kept = ask('romaine 3 cases and 12 heads');
    expect(applyAnswer(kept.r, kept.q, { text: '24' }, { today }).read.rows[0]).toEqual(expect.objectContaining({ close: '3.5', unit: 'case' }));
  });
});

describe('what a count makes', () => {
  const room = SEED.rooms.oakland;
  const salmonDish = room.menu.find((m) => (RECIPES[m.key] || []).some(([s]) => s === 'Salmon fillet'));
  const prep = [{ item: salmonDish.name, forecast: 47 }];
  const base = { counts: room.counts, menu: room.menu, recipes: RECIPES };

  it('divides the count by the recipe portion', () => {
    const per = RECIPES[salmonDish.key].find(([s]) => s === 'Salmon fillet')[1];
    const c = stockCovers({ item: 'Salmon fillet', qty: 12, unit: 'lb' }, base);
    expect(c.dishes).toEqual([expect.objectContaining({ name: salmonDish.name, plates: Math.floor(12 / per), need: null })]);
    expect(c.short).toBeNull();
  });

  it('flags a count short of Covercast’s call', () => {
    const per = RECIPES[salmonDish.key].find(([s]) => s === 'Salmon fillet')[1];
    const c = stockCovers({ item: 'Salmon fillet', qty: 12, unit: 'lb' }, { ...base, prep });
    expect(c.need).toBe(47 * per);
    expect(c.short).toBe(true);
    expect(c.shortBy).toBeCloseTo(47 * per - 12);
    const w = coverWords(c, 'tonight');
    expect(w.tone).toBe('short');
    expect(w.say).toMatch(new RegExp(`makes ${Math.floor(12 / per)} ${salmonDish.name}\\. Covercast expects 47 ${salmonDish.name} tonight`));
    expect(coverWords(stockCovers({ item: 'Salmon fillet', qty: 200, unit: 'lb' }, { ...base, prep }), 'tonight').tone).toBe('ok');
  });

  it('converts weights and names a shared ingredient’s dishes', () => {
    expect(inUnit(96, 'oz', 'lb')).toBe(6);
    expect(inUnit(3, 'bottle', 'oz')).toBeNull();
    const moz = stockCovers({ item: 'Mozzarella, fresh', qty: 10, unit: 'lb' }, base);
    expect(moz.dishes.length).toBeGreaterThan(1);
    expect(coverWords(moz).say).toMatch(/ or .*if it all went to one dish/);
  });

  it('says what is missing instead of guessing', () => {
    expect(stockCovers({ item: 'Coke', qty: 360, unit: 'can' }, base)).toBeNull();
    expect(coverWords(stockCovers({ item: 'Bourbon', qty: 300, unit: 'oz' }, { ...base, recipes: {} })).say).toMatch(/No recipe on file uses Bourbon/);
    expect(coverWords(stockCovers({ item: 'House red', qty: 29, unit: 'bottle' }, base)).say).toMatch(/measure House red \(oz\) in oz|measure House red in oz/);
    expect(coversFor([{ item: 'Salmon fillet', close: '' }], base)).toEqual([]);
  });
});

describe('an item the room has no unit for', () => {
  it('says the singles as the item', () => {
    const r = readSpoken('12 cases of Coke 30 packs', { kind: 'counts', today, known: { items: [] } });
    expect(r.rows[0]).toEqual(expect.objectContaining({ close: '360', unit: 'each' }));
    const q = questionsFor(r, { today, known: {} })[0];
    expect(q.text).toBe('12 cases of 30 is 360 Coke. Count 360 Coke?');
  });
});
