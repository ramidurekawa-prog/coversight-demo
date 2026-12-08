import { describe, expect, it } from 'vitest';

import { compareQuote, concentration, creep, itemKey, packSizes, parseUnit, quoteRequest, sameItemAcrossVendors, scanFacts } from '../lib/data/purchasing-scan.js';
import { deriveRoom, invoiceStats, money } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';
import { numbersOk, sousSheet } from '../lib/ai/sous.js';

const oak = deriveRoom(SEED, 'oakland');
/** A room shaped like a derived one, from invoice rows alone. */
const roomOf = (invoices, packBuys = []) => ({ profile: { name: 'Test Kitchen', gm: 'Pat' }, room: { invoices, packBuys }, inv: invoiceStats(invoices) });

describe('names and units', () => {
  it('matches the same item however it is written, and never a different product', () => {
    expect(itemKey('Salmon Fillets')).toBe(itemKey('salmon fillet'));
    expect(itemKey('Fresh salmon fillet')).toBe(itemKey('Salmon fillet'));
    expect(itemKey('Smoked salmon')).not.toBe(itemKey('Salmon fillet'));
    expect(itemKey('Ribeye, prime')).not.toBe(itemKey('Ribeye, choice'));
  });
  it('reads pack expressions into a comparable base', () => {
    expect(parseUnit('lb')).toEqual({ base: 'lb', per: 1 });
    expect(parseUnit('40 lb case')).toEqual({ base: 'lb', per: 40 });
    expect(parseUnit('6x5 lb')).toEqual({ base: 'lb', per: 30 });
    expect(parseUnit('oz').per).toBeCloseTo(1 / 16);
    expect(parseUnit('case of 24')).toEqual({ base: 'each', per: 24 });
    expect(parseUnit('dozen')).toEqual({ base: 'each', per: 12 });
    expect(parseUnit('case').base).toBe('case');
  });
});

describe('what the invoices already show', () => {
  it('creep reuses the model’s own price leg: one source for each figure', () => {
    const rises = creep(oak);
    const salmon = oak.inv.invoices.find((r) => r.item === 'Salmon fillet');
    expect(rises[0].item).toBe('Salmon fillet');
    expect(rises[0].period).toBe(salmon.priceLeg);
    expect(rises[0].weekly).toBe(salmon.priceLeg / 4);
    expect(rises[0].claim).toBe('obs');
    expect(rises.every((r) => r.to > r.from)).toBe(true);
    expect(rises[0].when).toMatch(/28 days/);
  });
  it('concentration shares add up to the whole', () => {
    const c = concentration(oak);
    expect(c.reduce((s, v) => s + v.share, 0)).toBeCloseTo(1);
    expect(c.reduce((s, v) => s + v.spend, 0)).toBeCloseTo(oak.inv.after);
  });
  it('finds the same item bought from two suppliers, per unit', () => {
    const d = roomOf([
      { item: 'Butter, unsalted', unit: 'lb', vendor: 'Valley Greens', p0: 4.1, p1: 4.35, q0: 200, q1: 200 },
      { item: 'Unsalted butter', unit: '36 lb case', vendor: 'Bayline Dairy', p0: 140, p1: 144, q0: 2, q1: 2 },
    ]);
    const s = sameItemAcrossVendors(d);
    expect(s).toHaveLength(1);
    expect(s[0].cheaper.vendor).toBe('Bayline Dairy');
    expect(s[0].weekly).toBeCloseTo(((4.35 - 4) * 200) / 4);
    expect(sameItemAcrossVendors(oak)).toEqual([]);
  });
  it('finds a cheaper pack of the same thing', () => {
    const d = roomOf([], [
      { item: 'NAPKIN DINNER 6000CT', unit: 'case', vendor: 'Bay Paper Co.', p0: 45, p1: 45, q0: 2, q1: 2 },
      { item: 'NAPKIN DINNER 3000CT', unit: 'case', vendor: 'Bay Paper Co.', p0: 30, p1: 30, q0: 1, q1: 1 },
    ]);
    const p = packSizes(d);
    expect(p).toHaveLength(1);
    expect(p[0].better.pieces).toBe(6000);
    expect(p[0].weekly).toBeCloseTo(((0.01 - 0.0075) * 3000) / 4);
  });
});

describe('a quote the person added', () => {
  const quote = [
    { item: 'Salmon Fillets', unit: 'lb', price: 12.2 },
    { item: 'Romaine hearts', unit: 'case', price: 52 },
    { item: 'Olive oil, EVOO', unit: 'gal', price: 30 },
    { item: 'Wagyu striploin', unit: 'lb', price: 40 },
    { item: 'Cod fillet', unit: 'lb', price: 'call' },
  ];
  const c = compareQuote(oak, quote, { vendor: 'Pacific Seafood' });

  it('compares line by line at what you buy now, as an estimate', () => {
    const salmon = c.lines.find((l) => l.item === 'Salmon fillet');
    expect(salmon.now.price).toBe(13.65);
    expect(salmon.weekly).toBeCloseTo(((13.65 - 12.2) * 1164) / 4);
    expect(c.cheaper.map((l) => l.item)).toEqual(['Salmon fillet']);
    expect(c.dearer.map((l) => l.item)).toEqual(['Romaine hearts']);
    expect(c.claim).toBe('est');
    expect(c.weekly).toBeCloseTo(salmon.weekly);
  });
  it('lists what it cannot match, with the reason and never a figure', () => {
    expect(c.unmatched).toEqual([
      { item: 'Olive oil, EVOO', reason: 'unit' },
      { item: 'Wagyu striploin', reason: 'no-match' },
      { item: 'Cod fillet', reason: 'price' },
    ]);
    for (const u of c.unmatched) expect(Object.keys(u).sort()).toEqual(['item', 'reason']);
    const fact = scanFacts(oak, { quotes: [{ vendor: 'Pacific Seafood', rows: quote }] }).find((f) => f.id === 'scan:quote:0');
    expect(fact.text).not.toMatch(/wagyu|striploin/i);
    expect(fact.claim).toBe('est');
  });
});

describe('the quote request and the records', () => {
  it('asks for a price from the invoices, never sharing what you pay', () => {
    const q = quoteRequest(oak, ['Salmon fillet', 'Romaine hearts'], 'Pacific Seafood');
    expect(q.to).toBe('Pacific Seafood');
    expect(q.body).toContain('Salmon fillet: about 1164 lb every four weeks');
    expect(q.body).not.toContain('13.65');
    expect(q.body).toContain(oak.profile.gm);
    expect(quoteRequest(oak, ['Salmon fillet']).to).toBe('A second supplier');
  });
  it('every figure the scan says is in its own record', () => {
    for (const id of Object.keys(SEED.rooms)) {
      const facts = scanFacts(deriveRoom(SEED, id));
      expect(facts.length, id).toBeGreaterThan(0);
      for (const f of facts) {
        expect(f.text, f.id).not.toMatch(/undefined|NaN|\{[a-z]+\}/);
        expect(numbersOk(`${f.say} ${f.todo || ''}`, sousSheet(facts)), f.id).toBe(true);
        expect(f.go).toBe('purchasing');
      }
    }
    const creepFact = scanFacts(oak).find((f) => f.id === 'scan:creep');
    expect(creepFact.say).toContain(money(Math.round(creep(oak)[0].weekly)));
  });
});
