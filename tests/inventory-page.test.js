// Food & drink used (finish-inventory, 2026-12-08): the page's reader on a real group's own counts and on the
// sample, the count sheet's Kitchen-or-bar column, and the page agreeing with its Lever Check cards.
import { describe, expect, it } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { SCHEMAS, validate } from '../lib/data/ingest.js';
import { deriveRoom } from '../lib/data/model.js';
import { PROOF_NOTE, allowanceOf, inventoryView, sideOf } from '../lib/data/page/inventory.js';
import { leverSummary } from '../lib/data/page/summary.js';
import { buildSeed } from '../lib/data/seed.js';
import { LEVER_METRIC } from '../lib/data/readers.js';
import { COUNTS, DAYS, MENU, ownRoom } from './helpers/own-rooms.js';

const TEQUILA = { item: 'Tequila', unit: 'oz', open: 100, received: 400, close: 50, unit_cost: 1.1, expected: 380, area: 'Bar' };
const SAMPLE_ITEMS = /Salmon|Romaine|Ribeye|Bourbon|House red/;

describe('a real group’s own counts', () => {
  it('a typed item is on the kitchen side unless the count says bar', () => {
    const d = ownRoom({ days: DAYS, recipes: MENU, counts: [...COUNTS, TEQUILA] });
    expect(d.usage.rows.map((r) => [r.item, sideOf(r)])).toEqual([['Ground beef', 'Kitchen'], ['Tequila', 'Bar']]);
    // Bar & drinks reads the bar count; Food used reads the kitchen one. Neither is "no data".
    const L = leverSummary(d).levers;
    expect(L.find((l) => l.id === 'bar').status).not.toBe('nodata');
    expect(L.find((l) => l.id === 'inventory').status).not.toBe('nodata');
  });

  it('a bar-only count opens the page on the bar, with the room’s own allowance and no sample item', () => {
    const d = ownRoom({ days: DAYS, counts: [TEQUILA] });
    const v = inventoryView(d);
    expect(v.cat).toBe('Bar');
    expect(v.both).toBe(false);
    expect(v.allowance).toBe('5%'); // an item a restaurant adds carries 5%, not the sample's 3% or 4%
    expect(v.expectedFrom).toBe('typed');
    expect(v.sampleCounts).toBe(false);
    expect(JSON.stringify(v.shown)).not.toMatch(SAMPLE_ITEMS);
    // Asking for the kitchen side on a room with none keeps the side that has rows.
    expect(inventoryView(d, 'Kitchen').cat).toBe('Bar');
  });

  it('the figures are the counts’ own: used = open + received − close, past the allowance only', () => {
    const d = ownRoom({ days: DAYS, counts: [TEQUILA] });
    const r = inventoryView(d).rows[0];
    expect(r.actual).toBe(450);
    expect(r.theo).toBe(380);
    expect(r.pct).toBeCloseTo(70 / 380);
    expect(r.flag).toBe(true);
    expect(d.usage.barWeek).toBeCloseTo((70 * 1.1) / 4);
    expect(d.usage.kitchenWeek).toBe(0);
  });

  it('the side’s headline is Lever Check’s card for it, so the two pages agree', () => {
    const d = ownRoom({ days: DAYS, recipes: MENU, counts: [...COUNTS, TEQUILA] });
    const L = leverSummary(d).levers;
    expect(L.find((l) => l.id === 'bar').big.value).toBe(`$${Math.round(d.usage.barWeek)}/wk`);
    expect(L.find((l) => l.id === 'inventory').big.value).toBe(`$${Math.round(d.usage.kitchenWeek)}/wk`);
  });
});

describe('the count sheet takes Kitchen or bar', () => {
  const room = buildSeed().rooms.oakland;
  it('is optional, and only Kitchen or Bar', () => {
    const col = SCHEMAS.counts.columns.find((c) => c.k === 'area');
    expect(col).toMatchObject({ type: 'enum', required: false, options: ['Kitchen', 'Bar'] });
    const ok = validate('counts', [{ item: 'Tequila', close: 50, received: 400, unit_cost: 1.1, expected: 380, area: 'bar' }], room);
    expect(ok.errors).toBe(0);
    expect(ok.rows[0].area).toBe('Bar');
    const bad = validate('counts', [{ item: 'Tequila', close: 50, received: 400, unit_cost: 1.1, area: 'patio' }], room);
    expect(bad.issues.some((i) => i.col === 'area' && i.level === 'error')).toBe(true);
  });
  it('leaves an existing item’s side alone when the column is blank', () => {
    const entry = (rows) => ({ rows, n: rows.length, date: '2026-11-30', label: 'test' });
    const kept = applyInputs(buildSeed(), { oakland: { counts: entry([{ item: 'Bourbon (oz)', close: 400 }]) } });
    expect(kept.rooms.oakland.counts.find((c) => c.item === 'Bourbon (oz)').cat).toBe('Bar');
  });
});

describe('the sample, and what can be proven', () => {
  it('the sample opens on its worst item and keeps its written allowances', () => {
    const d = deriveRoom(buildSeed(), 'oakland');
    const v = inventoryView(d);
    expect(v.cat).toBe('Kitchen');
    expect(v.top.item).toBe('Salmon fillet');
    expect(v.allowance).toBe('3%');
    expect(inventoryView(d, 'Bar').allowance).toBe('4%');
    expect(v.both).toBe(true);
    expect(v.expectedFrom).toBe('menu');
  });
  it('no lever test measures usage, so the page says so instead of promising a saving', () => {
    expect(Object.values(LEVER_METRIC).some((m) => /usage|waste|count/i.test(m.metric))).toBe(false);
    expect(inventoryView(deriveRoom(buildSeed(), 'oakland')).testable).toBe(false);
    expect(PROOF_NOTE).toMatch(/No test can prove/);
    expect(PROOF_NOTE).not.toMatch(/\$/);
  });
  it('allowance words', () => {
    expect(allowanceOf([])).toBeNull();
    expect(allowanceOf([{ tol: 0.03 }, { tol: 0.05 }])).toBe('3% to 5%');
  });
});
