import { describe, expect, it } from 'vitest';

import { casesFrom } from '../lib/ai/casebook.js';
import { OVERLAP_VERSION, WINDOW_DAYS, creditShares, creditedCases, creditedPoint, overlapFact, overlaps, windowSpan } from '../lib/ai/overlap.js';
import { numbersOk } from '../lib/ai/sous.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';

const ASOF = '2026-12-01';
const c = (id, room, since, ended, est, point = 100) => ({ id, room, since, ended, est, point, lever: 'Labour', title: 'Trim one server', outcome: 'verified' });

describe('test windows', () => {
  it('has the agreed constants', () => {
    expect(OVERLAP_VERSION).toBe('overlap-2');
    expect(WINDOW_DAYS).toBe(28);
  });

  it('spans start to end, or 28 days while open, clipped to the day it is read on', () => {
    expect(windowSpan(c('a', 'oak', '2026-10-01', '2026-10-10'), ASOF)).toEqual({ from: '2026-10-01', to: '2026-10-10' });
    expect(windowSpan(c('a', 'oak', '2026-10-01', null), ASOF)).toEqual({ from: '2026-10-01', to: '2026-10-28' });
    expect(windowSpan(c('a', 'oak', '2026-11-20', null), ASOF)).toEqual({ from: '2026-11-20', to: '2026-12-01' });
    expect(windowSpan(c('a', 'oak', '2026-12-05', null), ASOF)).toBeNull();
    expect(windowSpan({ id: 'x' }, ASOF)).toBeNull();
  });
});

describe('splitting the credit', () => {
  it('splits only the shared days of two overlapping tests, by what each estimated', () => {
    // Oct 15 to 28 shared (14 of each test's 28 days): a keeps 14 + 14 x 0.75, b keeps 14 + 14 x 0.25.
    const cases = [c('a', 'oak', '2026-10-01', '2026-10-28', 300), c('b', 'oak', '2026-10-15', '2026-11-11', 100)];
    const s = creditShares(cases, ASOF);
    expect(s.a).toEqual({ share: 0.875, with: ['b'] });
    expect(s.b).toEqual({ share: 0.625, with: ['a'] });
    expect(overlaps(cases, ASOF)).toEqual([{ ids: ['a', 'b'], room: 'oak', from: '2026-10-15', to: '2026-10-28', days: 14 }]);
    expect(creditedPoint(cases[0], s)).toBe(87.5);
    expect(creditedPoint({ ...cases[1], point: null }, s)).toBeNull();
    // The same two tests on exactly the same days split the whole result.
    const same = creditShares([c('a', 'oak', '2026-10-01', '2026-10-28', 300), c('b', 'oak', '2026-10-01', '2026-10-28', 100)], ASOF);
    expect(same.a.share + same.b.share).toBeCloseTo(1, 10);
  });

  it('never chains: tests that shared one day each keep nearly all their credit', () => {
    const cases = [c('A', 'oak', '2026-01-01', '2026-01-28', 900), c('B', 'oak', '2026-01-28', '2026-02-24', 100), c('C', 'oak', '2026-02-24', '2026-03-23', 900)];
    const s = creditShares(cases, ASOF);
    expect(s.A.share).toBeCloseTo((27 + 0.9) / 28, 10);
    expect(s.C.share).toBeCloseTo((27 + 0.9) / 28, 10);
    expect(s.B.share).toBeCloseTo((26 + 0.1 + 0.1) / 28, 10);
    expect(s.A.with).toEqual(['B']);
    expect(s.C.with).toEqual(['B']);
    expect(overlaps(cases, ASOF).map((k) => k.ids)).toEqual([['A', 'B'], ['B', 'C']]);
    expect(overlapFact(overlaps(cases, ASOF)).say).toMatch(/^Three of your tests/);
  });

  it('keeps full credit in different rooms or on days that do not touch', () => {
    const rooms = [c('a', 'oak', '2026-10-01', '2026-10-28', 300), c('b', 'brk', '2026-10-15', '2026-11-11', 100)];
    expect(creditShares(rooms, ASOF)).toEqual({ a: { share: 1, with: [] }, b: { share: 1, with: [] } });
    const apart = [c('a', 'oak', '2026-09-01', '2026-09-28', 300), c('b', 'oak', '2026-10-15', '2026-11-11', 100)];
    expect(creditShares(apart, ASOF).a.share).toBe(1);
    expect(overlaps(rooms, ASOF)).toEqual([]);
    expect(overlaps(apart, ASOF)).toEqual([]);
    expect(creditedCases(rooms, ASOF)).toBe(rooms);
  });

  it('splits a shared day equally when nothing was estimated', () => {
    // a Oct 1-10, b Oct 9-20, c Oct 19-30: a shares Oct 9-10 with b, b also Oct 19-20 with c.
    const cases = [c('a', 'oak', '2026-10-01', '2026-10-10', null), c('b', 'oak', '2026-10-09', '2026-10-20', 0), c('c', 'oak', '2026-10-19', '2026-10-30', null)];
    const s = creditShares(cases, ASOF);
    expect(s.a.share).toBeCloseTo((8 + 2 * 0.5) / 10, 10);
    expect(s.b.share).toBeCloseTo((8 + 4 * 0.5) / 12, 10);
    expect(s.c.share).toBeCloseTo((10 + 2 * 0.5) / 12, 10);
    // Three on one day split it three ways.
    const three = creditShares([c('a', 'oak', '2026-10-01', '2026-10-01', null), c('b', 'oak', '2026-10-01', '2026-10-01', null), c('c', 'oak', '2026-10-01', '2026-10-01', null)], ASOF);
    expect(three.a.share).toBeCloseTo(1 / 3, 10);
  });

  it('credits the measured point and range for learning only, leaving the inputs untouched', () => {
    const cases = [c('a', 'oak', '2026-10-01', '2026-10-28', 100), c('b', 'oak', '2026-10-15', '2026-11-11', 100)];
    const out = creditedCases(cases, ASOF);
    expect(out[0].point).toBe(75);
    expect(cases[0].point).toBe(100);
  });
});

describe('what Sous says', () => {
  it('says nothing with no overlap', () => {
    expect(overlapFact([], 'Oakland')).toBeNull();
    expect(overlapFact(undefined)).toBeNull();
  });

  it('says the credit is split for learning, and that booked and billed results do not change', () => {
    const f = overlapFact([{ ids: ['a', 'b'], room: 'oak', from: '2026-10-01', to: '2026-10-28' }], 'Oakland');
    expect(f.id).toBe('learn:overlap');
    expect(f.say).toBe('Two of your tests ran in the same weeks. I split the credit between them when I learn, so neither counts twice.');
    expect(f.todo).toBe('Start one change at a time in a room when you can.');
    expect(f.text).toMatch(/learn only/);
    expect(f.text).toMatch(/never changes a booked or billed result/);
    expect(f.text).not.toMatch(/—/);
    expect(numbersOk(f.say, f.text)).toBe(true);
  });

  it('does nothing on the sample rooms (no real windows)', () => {
    for (const id of Object.keys(SEED.rooms)) {
      const cases = casesFrom(deriveRoom(SEED, id), { windows: [] });
      expect(cases).toEqual([]);
      expect(overlaps(cases, ASOF)).toEqual([]);
      expect(creditShares(cases, ASOF)).toEqual({});
      expect(creditedCases(cases, ASOF)).toBe(cases);
      expect(overlapFact(overlaps(cases, ASOF))).toBeNull();
    }
  });
});
