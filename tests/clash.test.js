// Fixes that can't share a plan (lib/data/clash.js, choosePlan in model.js).
import { describe, expect, test } from 'vitest';
import { clashOf } from '../lib/data/clash.js';
import { buildSeed } from '../lib/data/seed.js';
import { choosePlan, deriveRoom } from '../lib/data/model.js';

const c = (id, perHour, extra = {}) => ({ id, title: id, perHour, hours: 0.5, ...extra });

describe('clashing fixes', () => {
  test('the same dollars, the same dish, the same hours', () => {
    expect(clashOf(c('own-labor-share', 1, { overlaps: ['own-trim'] }), c('own-trim', 1))).toMatch(/same dollars/);
    expect(clashOf(c('own-trim', 1), c('own-labor-share', 1, { overlaps: ['own-trim'] }))).toMatch(/same dollars/);
    expect(clashOf(c('price', 1, { item: 'burger' }), c('own-workhorse', 1, { item: 'burger' }))).toMatch(/same dish/);
    expect(clashOf(c('own-slow', 1, { items: ['soup', 'liver'] }), c('price', 1, { item: 'liver' }))).toMatch(/same dish/);
    expect(clashOf(c('a', 1, { days: ['Fri'], from: 18, to: 20 }), c('b', 1, { days: ['Fri', 'Sat'], from: 19, to: 21 }))).toMatch(/server hours/);
    expect(clashOf(c('a', 1, { days: ['Fri'], from: 18, to: 20 }), c('b', 1, { days: ['Fri'], from: 20, to: 22 }))).toBeNull();
    expect(clashOf(c('a', 1, { item: 'x' }), c('b', 1, { item: 'y' }))).toBeNull();
  });

  test('the plan keeps the better of a clashing pair and says why the other waits', () => {
    const share = c('own-labor-share', 50, { overlaps: ['own-trim', 'own-ot-worked'] });
    const trim = c('own-trim', 80);
    const other = c('own-vendor', 30);
    const plan = choosePlan([share, trim, other], 5);
    expect([...plan.chosen].sort()).toEqual(['own-trim', 'own-vendor']);
    expect(share.clash).toEqual({ with: 'own-trim', title: 'own-trim', why: expect.stringMatching(/twice/) });
    // Once the trim is off the table the share finding is planned, and its old reason is gone.
    const again = choosePlan([share, other], 5);
    expect(again.chosen.has('own-labor-share')).toBe(true);
    expect(share.clash).toBeUndefined();
  });

  test('the sample’s plans have no clashing pair', () => {
    const ds = buildSeed();
    for (const id of Object.keys(ds.rooms)) {
      const d = deriveRoom(ds, id);
      const chosen = d.candidates.filter((x) => d.plan.chosen.has(x.id));
      for (const a of chosen) for (const b of chosen) expect(clashOf(a, b)).toBeNull();
      expect(d.candidates.filter((x) => x.clash)).toEqual([]);
    }
  });
});
