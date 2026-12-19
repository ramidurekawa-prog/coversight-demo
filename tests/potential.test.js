import { describe, expect, test } from 'vitest';

import { deriveRoom } from '../lib/data/model.js';
import { fullPotential } from '../lib/data/potential.js';
import { SEED } from '../lib/data/seed.js';
import { sousFacts } from '../lib/ai/sous.js';

/* The full weekly total (Ramidu, 2026-12-18): every change found, each dollar once, potential and never saved. */
describe('the full weekly total', () => {
  test('Oakland: $2,446 a week across 8 changes, $500 of it waiting on recipe costs', () => {
    const d = deriveRoom(SEED, 'oakland');
    const p = d.potential;
    expect(Math.round(p.value)).toBe(2446);
    expect(p.count).toBe(8);
    expect(Math.round(p.held.value)).toBe(500);
    expect(p.held.count).toBe(1);
    expect(p.claim).toBe('est');
    expect(p.lo).toBeLessThan(p.value);
    expect(p.hi).toBeGreaterThan(p.value);
    // The figure the Giveaways page showed alone is one part of it.
    expect(p.ids).toContain('voids');
    expect(d.exposure).toBe(p.value);
  });

  test('is far bigger than any one lever\u2019s move', () => {
    for (const id of Object.keys(SEED.rooms)) {
      const d = deriveRoom(SEED, id);
      const top = Math.max(...d.candidates.map((c) => c.value));
      expect(d.potential.value).toBeGreaterThan(top * 2);
    }
  });

  test('never counts prevented cost or a finding worth nothing', () => {
    const p = fullPotential([
      { id: 'a', value: 100, lo: 50, hi: 120, claim: 'est' },
      { id: 'ot', value: 40, lo: 40, hi: 40, claim: 'obs', prevent: true },
      { id: 'z', value: 0, lo: 0, hi: 0, claim: 'obs' },
    ]);
    expect(p.value).toBe(100);
    expect(p.count).toBe(1);
  });

  test('counts clashing dollars once: of two findings on the same dish, the bigger', () => {
    const p = fullPotential([
      { id: 'price', item: 'salmon', value: 300, lo: 200, hi: 400, claim: 'mod' },
      { id: 'plate', item: 'salmon', value: 120, lo: 60, hi: 150, claim: 'est' },
      { id: 'labor', value: 80, lo: 0, hi: 80, claim: 'est', overlaps: ['trim'] },
      { id: 'trim', value: 50, lo: 0, hi: 50, claim: 'est' },
      { id: 'vendor', value: 200, lo: 160, hi: 220, claim: 'est' },
    ]);
    expect(p.value).toBe(580);
    expect(p.ids.sort()).toEqual(['labor', 'price', 'vendor']);
    expect(p.left).toEqual([{ id: 'plate', with: 'price' }, { id: 'trim', with: 'labor' }]);
  });

  test('a potential total is never stronger than Modeled', () => {
    expect(fullPotential([{ id: 'a', value: 10, lo: 10, hi: 10, claim: 'obs' }]).claim).toBe('mod');
  });

  test('an empty list is zero, with nothing to show', () => {
    const p = fullPotential([]);
    expect(p.value).toBe(0);
    expect(p.count).toBe(0);
  });

  test('Sous knows the same total and calls it potential', () => {
    const d = deriveRoom(SEED, 'oakland');
    const f = sousFacts(d).facts?.find?.((x) => x.id === 'potential') || sousFacts(d).find?.((x) => x.id === 'potential');
    expect(f).toBeTruthy();
    expect(f.text).toContain('$2,446');
    expect(f.text).toMatch(/potential, not saved/);
  });
});
