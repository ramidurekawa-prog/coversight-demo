// The golden set (item 13): a fixed set of past restaurants (network models)
// or past nights (Covercast) every model change is re-scored on. Every number
// here is made up on hand-built units; none is a real result. Pools without
// `simulated` stand in for real restaurants only because the flag is what the
// rules read.
import { describe, expect, test } from 'vitest';
import {
  GOLDEN_MIN, GOLDEN_NIGHTS_MAX, GOLDEN_SHARE, GOLDEN_TOL, GOLDEN_VERSION, freezeGolden, goldenHead, goldenNights, pickGolden, regression, scoreGolden, scoreNights,
} from '../lib/ai/train/golden.js';
import { GOLDEN_REASON, SHADOW_REASON, trainStep } from '../lib/ai/train/promote.js';
import { splitByGroup } from '../lib/ai/train/dataset.js';

const NOW = '2026-12-03T12:00:00.000Z';
const validate = () => true;
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const mean = (xs) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);

function errTrainer(key) {
  return {
    id: 'prior', version: 'fake-err-1', metric: 'shape_mae', better: 'lower', min: { restaurants: 5, groups: 3 },
    toUnits: ({ patterns }) => patterns.map((p) => ({ unit: p.location, group: p.group, cohort: 'x', rows: [p.pattern], ...(p.simulated ? { simulated: true } : {}) })),
    fit: () => ({ version: 'fake-err-1', key }),
    score(model, units) { const v = units.map((u) => u.rows[0].err[model.key]).filter(fin); return { value: mean(v), n: v.length }; },
    baseline: (_t, test) => ({ name: 'plain', value: mean(test.map((u) => u.rows[0].err.base)), n: test.length }),
    shareable: () => true,
  };
}
const patternsOf = ({ n, groups, prefix, b, sim = false }) => Array.from({ length: n }, (_, i) => ({
  group: `${prefix}${i % groups}`, location: `${prefix}${i % groups}:r${i}`,
  pattern: { err: { a: 1 + 0.01 * (i % 5), b: b + 0.01 * (i % 7), base: 2 } },
  ...(sim ? { simulated: true } : {}),
}));
const unitsOf = (patterns) => patterns.map((p) => ({ unit: p.location, group: p.group, cohort: 'x', rows: [p.pattern], ...(p.simulated ? { simulated: true } : {}) }));

/** Night 1: 200 restaurants where b is 10% worse than a. Night 2 adds 300 where b is far better. */
const pool1 = { patterns: patternsOf({ n: 200, groups: 40, prefix: 'g', b: 1.1 }), records: [] };
const pool2 = { patterns: [...pool1.patterns, ...patternsOf({ n: 300, groups: 60, prefix: 'n', b: 0.3 })], records: [] };

describe('golden set for the network models', () => {
  test('the pick is deterministic, sorted, about GOLDEN_SHARE of units, and real only', () => {
    const units = unitsOf(patternsOf({ n: 1000, groups: 100, prefix: 'g', b: 1 }));
    const a = pickGolden(units);
    expect(a).toEqual(pickGolden([...units].reverse()));
    expect(a).toEqual([...a].sort());
    expect(a.length / units.length).toBeGreaterThan(GOLDEN_SHARE - 0.05);
    expect(a.length / units.length).toBeLessThan(GOLDEN_SHARE + 0.05);
    expect(pickGolden(units, { salt: 'other' })).not.toEqual(a);
    const sim = unitsOf(patternsOf({ n: 1000, groups: 100, prefix: 'g', b: 1, sim: true }));
    expect(pickGolden(sim)).toEqual([]);
    expect(freezeGolden(null, sim, { at: NOW })).toBeNull();
    expect(freezeGolden(null, units, { at: NOW })).toEqual({ v: GOLDEN_VERSION, ids: a, at: NOW, salt: GOLDEN_VERSION });
  });

  test('frozen: kept while GOLDEN_MIN of it is present, re-picked only when it is not', () => {
    const units = unitsOf(patternsOf({ n: 1000, groups: 100, prefix: 'g', b: 1 }));
    const g = freezeGolden(null, units, { at: NOW });
    const more = [...units, ...unitsOf(patternsOf({ n: 500, groups: 50, prefix: 'z', b: 1 }))];
    expect(freezeGolden(g, more, { at: '2027-01-01T00:00:00.000Z' })).toBe(g);
    const left = units.filter((u) => !g.ids.slice(GOLDEN_MIN - 1).includes(u.unit));
    expect(freezeGolden(g, left, { at: 'later' })).not.toBe(g);
    // simulated copies of the same ids do not keep it alive
    expect(freezeGolden(g, units.map((u) => ({ ...u, simulated: true })), { at: 'later' })).toBeNull();
  });

  test('scoreGolden and goldenHead score only golden units, both models on the same ones', () => {
    const units = unitsOf(pool1.patterns);
    const g = freezeGolden(null, units, { share: 1, at: NOW });
    const half = { v: GOLDEN_VERSION, ids: g.ids.slice(0, 50), at: NOW, salt: GOLDEN_VERSION };
    const t = errTrainer('a');
    const s = scoreGolden(t, { version: 'fake-err-1', key: 'a' }, units, half);
    expect(s.n).toBe(50);
    const h = goldenHead(t, { key: 'b' }, { key: 'a' }, units, half, []);
    expect(h.n).toBe(50);
    expect(h.candidate).toBeGreaterThan(h.live);
    expect(h.baseline).toBe(2);
  });

  test('regression() in the trainer direction with GOLDEN_TOL', () => {
    const lower = { better: 'lower' };
    const higher = { better: 'higher' };
    expect(regression(lower, 1, 1 + GOLDEN_TOL / 2).ok).toBe(true);
    expect(regression(lower, 1, 1.1)).toEqual({ ok: false, worse: 0.1 });
    expect(regression(lower, 1, 0.5).ok).toBe(true);
    expect(regression(higher, 0.7, 0.6).ok).toBe(false);
    expect(regression(higher, 0.7, 0.8).ok).toBe(true);
    expect(regression(lower, null, 2)).toEqual({ ok: true, worse: 0 });
  });

  test('a candidate better on held-out but worse on the golden set is kept back', () => {
    // night 1: the model in use (a) is promoted and the golden set frozen on the held-out restaurants
    const r1 = trainStep(errTrainer('a'), pool1, null, { now: NOW, validate, golden: true });
    expect(r1.record.decision).toBe('promote');
    expect(r1.registry.golden.ids.length).toBeGreaterThanOrEqual(GOLDEN_MIN);
    const held = new Set(splitByGroup(unitsOf(pool1.patterns)).test.map((u) => u.unit));
    expect(r1.registry.golden.ids.every((id) => held.has(id))).toBe(true);
    // night 2: without the golden set, b replaces a; with it, b is kept back
    const off = trainStep(errTrainer('b'), pool2, r1.registry, { now: NOW, validate });
    expect(off.record.decision).toBe('promote');
    const on = trainStep(errTrainer('b'), pool2, r1.registry, { now: NOW, validate, golden: true });
    expect(on.record.decision).toBe('keep');
    expect(on.record.reason).toBe(GOLDEN_REASON);
    expect(on.record.golden.n).toBe(r1.registry.golden.ids.length);
    expect(on.record.golden.candidate).toBeGreaterThan(on.record.golden.live);
    expect(on.registry.current).toBe(1);
    // frozen across the model change
    expect(on.registry.golden).toEqual(r1.registry.golden);
    // and a shadow never starts for it
    const both = trainStep(errTrainer('b'), pool2, r1.registry, { now: NOW, validate, golden: true, shadow: true });
    expect(both.record.reason).toBe(GOLDEN_REASON);
    expect(both.registry.shadow).toBeUndefined();
    // a candidate that is better on the golden set too goes on to the shadow
    const good = trainStep(errTrainer('b'), { patterns: patternsOf({ n: 200, groups: 40, prefix: 'g', b: 0.6 }), records: [] }, r1.registry, { now: NOW, validate, golden: true, shadow: true });
    expect(good.record.reason).toBe(SHADOW_REASON);
  });

  test('below GOLDEN_MIN held-out restaurants there is no golden set and nothing is gated', () => {
    const small = { patterns: patternsOf({ n: 40, groups: 40, prefix: 'g', b: 0.5 }), records: [] };
    const heldN = splitByGroup(unitsOf(small.patterns)).test.length;
    expect(heldN).toBeLessThan(GOLDEN_MIN);
    const r = trainStep(errTrainer('b'), small, null, { now: NOW, validate, golden: true });
    expect(r.registry.golden).toBeUndefined();
    expect(r.record.decision).toBe('promote');
    expect(r.record.golden).toEqual({ n: 0, candidate: null, live: null, baseline: null });
  });
});

describe('golden nights for Covercast', () => {
  const iso = (k) => new Date(Date.UTC(2025, 0, 1 + k)).toISOString().slice(0, 10);
  const days = Array.from({ length: 700 }, (_, k) => ({ iso: iso(k), covers: 100 + (k % 7), net: 3000 }));

  test('fixed past days from the room own data, never a sample', () => {
    const asOf = iso(600);
    const a = goldenNights({ days, source: 'toast' }, { asOf });
    expect(a.length).toBeGreaterThan(30);
    expect(a.length).toBeLessThanOrEqual(GOLDEN_NIGHTS_MAX);
    expect(a.every((d) => d < asOf)).toBe(true);
    expect(a).toEqual([...a].sort());
    expect(goldenNights(days, { asOf })).toEqual(a);
    // more days later never move the set
    expect(goldenNights({ days, source: 'toast' }, { asOf: iso(699) })).toEqual(a);
    // samples never
    expect(goldenNights({ days, source: 'sample' }, { asOf })).toEqual([]);
    expect(goldenNights(days.map((d) => ({ ...d, source: 'sample' })), { asOf })).toEqual([]);
    const mixed = days.map((d, k) => (k % 2 ? { ...d, source: 'sample' } : d));
    const m = goldenNights(mixed, { asOf });
    expect(m.length).toBeGreaterThan(0);
    for (const d of m) expect(mixed.find((x) => x.iso === d).source).toBeUndefined();
    expect(goldenNights(days, { asOf: 'nope' })).toEqual([]);
  });

  test('scoreNights scores only the golden nights, once each', () => {
    const nights = goldenNights(days, { asOf: iso(600) });
    const rows = days.map((d) => ({ iso: d.iso, final: d.covers * 1.1, actual: d.covers }));
    const s = scoreNights([...rows, ...rows], nights);
    expect(s.n).toBe(nights.length);
    expect(s.wape).toBeCloseTo(0.1, 6);
    expect(scoreNights(rows.map((r) => ({ iso: r.iso, forecast: r.actual, actual: r.actual })), nights)).toEqual({ n: nights.length, wape: 0 });
    expect(scoreNights(rows, [])).toEqual({ n: 0, wape: null });
  });
});
