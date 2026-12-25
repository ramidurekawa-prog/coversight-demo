/**
 * Benchmarks (docs/NETWORK_LAYER.md section 3.2). Every pool here is made up
 * for the test; none is a real restaurant.
 */
import { describe, expect, it } from 'vitest';

import { BANDS, BENCH_METRICS, BENCH_MIN, REFRESH_MIN, benchmark, benchmarkFacts, benchmarkSay, heldMembers, memberKey, membersOf } from '../lib/ai/benchmarks.js';
import { NETWORK } from '../lib/ai/casebook.js';
import { shareablePattern } from '../lib/ai/patterns.js';
import { numbersOk } from '../lib/ai/sous.js';

const t = (x) => Math.round(x * 1000) / 1000;
/** A valid pattern with the values a benchmark reads. */
function mk({ format = 'full_service', region = 'west', size = 's2', labor = 0.3, compsVoids = 0.02, weekendIdx = 1.2, dinner = 0.5, drink = 0.2 } = {}) {
  const p = {
    v: 'pattern-1',
    cohort: { format, region, size, key: `${format}|${region}|${size ?? 'na'}` },
    month: '2026-11', weeks: '13-26', covers: '500-999',
    dow: [1, 1, 1, 1, 1, weekendIdx, weekendIdx].map(t), dowSales: null, season: null,
    daypart: { morning: 0, lunch: t(0.95 - dinner), dinner, late: 0.05 }, daypartSales: null,
    hours: null,
    mix: { food: t(0.99 - drink), drink, other: 0.01 },
    labor, compsVoids,
    gaps: ['hours', 'season'],
  };
  const ok = shareablePattern(p);
  if (!ok.ok) throw new Error(`test fixture invalid: ${ok.why}`);
  return p;
}
/** n made-up restaurants across `groups` groups; values move with i, on even thousandths. */
const cohort = (n, groups, { prefix = 'org', ...over } = {}) => Array.from({ length: n }, (_, i) => ({
  group: `${prefix}${i % groups}`, location: `${prefix}${i % groups}:room${i}`,
  pattern: mk({ labor: t(0.2 + 0.002 * i), compsVoids: t(0.01 + 0.002 * i), weekendIdx: t(1.2 + 0.01 * i), dinner: t(0.4 + 0.002 * i), drink: t(0.1 + 0.002 * i), ...over }),
}));
/** This room: odd thousandths, so none of its values equals a cohort value. */
const own = (over = {}) => mk({ labor: 0.219, compsVoids: 0.021, weekendIdx: 1.501, dinner: 0.421, drink: 0.121, ...over });

describe('benchmark: floors', () => {
  it('is off below the pool-wide floor, with what is missing', () => {
    const b = benchmark(cohort(NETWORK.locations - 1, NETWORK.groups), own());
    expect(b).toMatchObject({ on: false, rows: [], level: null, need: { pool: NETWORK, cell: BENCH_MIN } });
    expect(b.why).toMatch(/20 restaurants from 5 groups/);
    // Never the exact pool size: read to read, it would show who joined.
    expect(b.why).not.toMatch(/19/);
    expect(b.why).toMatch(/Fewer than that share so far/);
  });

  it('is off below the cell minimum, even when the pool is big enough', () => {
    const pool = [...cohort(8, 4), ...cohort(20, 5, { prefix: 'bar', format: 'bar' })];
    const b = benchmark(pool, own());
    expect(b.on).toBe(false);
    expect(b.rows).toEqual([]);
    // 8 restaurants from 4 groups is shown as at least 5 from at least 3.
    expect(b.have).toEqual({ restaurants: 5, groups: 3 });
    expect(b.why).toMatch(/this needs 10 from 3 groups/);
    expect(b.why).not.toMatch(/\b[48]\b/);
    // Below the minimum the output holds no value at all.
    const nums = new Set((JSON.stringify(b).match(/\d+\.\d+/g) || []).map(Number));
    expect(nums.size).toBe(0);
  });

  it('never compares with another kind of place', () => {
    const b = benchmark(cohort(40, 8, { format: 'cafe' }), own());
    expect(b.on).toBe(false);
    expect(b.have.restaurants).toBe(0);
  });

  it('is off when this room has no valid pattern', () => {
    expect(benchmark(cohort(30, 6), null).on).toBe(false);
    expect(benchmark(cohort(30, 6), { ...own(), name: 'Canary Bistro' }).on).toBe(false);
  });

  it('does not count pool rows that would smuggle anything', () => {
    const pool = cohort(20, 5);
    pool[3] = { ...pool[3], pattern: { ...pool[3].pattern, supplier: 'Canary Foods' } };
    expect(benchmark(pool, own()).on).toBe(false);
    pool[3] = { ...cohort(20, 5)[3], pattern: { ...cohort(20, 5)[3].pattern, labor: 1234.57 } };
    expect(benchmark(pool, own()).on).toBe(false);
  });
});

describe('benchmark: bands', () => {
  it('puts the room in the right fifth by rank', () => {
    const pool = cohort(20, 5);
    const b = benchmark(pool, own());
    expect(b).toMatchObject({ on: true, level: 'cell', have: { restaurants: 20, groups: 5 }, simulated: false, why: '' });
    const labor = b.rows.find((r) => r.k === 'labor');
    // 10 of 20 are below 0.219: the middle fifth.
    expect(labor).toMatchObject({ own: 0.219, band: 2, bandLabel: 'middle fifth', cohortN: 20, claim: 'Observed', better: 'low' });
    expect(labor.say).toBe('Among 20 or more restaurants like yours, your labor share is in the middle fifth.');
    expect(benchmark(pool, own({ labor: 0.999 })).rows[0]).toMatchObject({ band: 4, bandLabel: 'top fifth' });
    expect(benchmark(pool, own({ labor: 0.001 })).rows[0]).toMatchObject({ band: 0, bandLabel: 'bottom fifth' });
    expect(benchmark(pool, own({ labor: 0.205 })).rows[0]).toMatchObject({ band: 0 }); // 3 of 20 below
    expect(benchmark(pool, own({ labor: 0.227 })).rows[0]).toMatchObject({ band: 3 }); // 14 of 20 below
    expect(b.rows.map((r) => r.k)).toEqual(BENCH_METRICS.map((m) => m.k));
    expect(BANDS).toHaveLength(5);
  });

  it('reports the ladder level it used', () => {
    const pool = [...cohort(4, 3, { prefix: 'cell' }), ...cohort(20, 5, { region: 'northeast' })];
    expect(benchmark(pool, own()).level).toBe('format_size');
    const pool2 = [...cohort(4, 3, { prefix: 'cell' }), ...cohort(20, 5, { region: 'northeast', size: 's4' })];
    expect(benchmark(pool2, own()).level).toBe('format');
  });

  it('never shows the exact count of a rare kind of place below the floor (review: one known chain)', () => {
    // The only other bars sharing: 2 rooms of one group.
    const pool = [...cohort(2, 1, { prefix: 'chain', format: 'bar' }), ...cohort(25, 6)];
    const b = benchmark(pool, own({ format: 'bar' }));
    expect(b.on).toBe(false);
    expect(b.have).toEqual({ restaurants: 0, groups: 0 });
    expect(b.why).not.toMatch(/\b2 restaurants|\b1 group/);
    expect(JSON.stringify(b)).not.toMatch(/"restaurants":2|"groups":1\b/);
  });

  it('two groups can never fill a cell around one other restaurant (review: fake-group fill)', () => {
    // Groups B and C set 9 values; V is the one real restaurant in the cell.
    const fill = (prefix, n, base) => Array.from({ length: n }, (_, i) => ({ group: prefix, location: `${prefix}:room${i}`, pattern: mk({ labor: t(base + 0.02 * i) }) }));
    const pool = [...fill('b', 5, 0.2), ...fill('c', 4, 0.3), { group: 'v', location: 'v:room0', pattern: mk({ labor: 0.287 }) }, ...cohort(20, 5, { prefix: 'cafe', format: 'cafe' })];
    const b = benchmark(pool, own(), { group: 'a' });
    expect(b.on).toBe(false);
    expect(b.rows).toEqual([]);
  });

  it('shows the cohort size coarse, so one more restaurant does not show (review: read-to-read differencing)', () => {
    const a = benchmark(cohort(20, 5), own()).rows.find((r) => r.k === 'labor');
    const b = benchmark(cohort(24, 5), own()).rows.find((r) => r.k === 'labor');
    expect(a.cohortN).toBe(20);
    expect(b.cohortN).toBe(20);
    expect(benchmark(cohort(25, 5), own()).rows[0].cohortN).toBe(25);
    expect(benchmark(cohort(24, 6), own()).have).toEqual({ restaurants: 20, groups: 5 });
  });

  it('never returns another restaurant’s value, a cut point or a dollar', () => {
    const pool = cohort(20, 5);
    const b = benchmark(pool, own());
    const text = JSON.stringify(b);
    const values = new Set(pool.flatMap((r) => BENCH_METRICS.map((m) => t(m.of(r.pattern)))));
    const ownValues = new Set(BENCH_METRICS.map((m) => t(m.of(own()))));
    for (const v of ownValues) expect(values.has(v)).toBe(false); // the fixture keeps them apart
    const nums = (text.match(/\d+(?:\.\d+)?/g) || []).map(Number);
    for (const n of nums) expect(values.has(n)).toBe(false);
    for (const w of ['org', 'room', 'median', 'min', 'max', '$']) expect(text).not.toContain(w);
    expect(text).not.toMatch(/save/i);
  });

  it('leaves the viewer’s own group out of everything', () => {
    const others = cohort(20, 5);
    const mine = Array.from({ length: 10 }, (_, i) => ({ group: 'mine', location: `mine:${i}`, pattern: mk({ labor: 0.9 }) }));
    const a = benchmark(others, own());
    const b = benchmark([...others, ...mine], own(), { group: 'mine' });
    expect(b.rows).toEqual(a.rows);
    expect(b.have).toEqual({ restaurants: 20, groups: 5 });
    // Without its own group the pool is under the floor.
    const fewer = cohort(15, 4);
    expect(benchmark([...fewer, ...mine], own()).on).toBe(true);
    expect(benchmark([...fewer, ...mine], own(), { group: 'mine' }).on).toBe(false);
  });

  it('leaves a metric without a band when too few restaurants report it', () => {
    const pool = cohort(20, 5).map((r, i) => (i < 12 ? { ...r, pattern: { ...r.pattern, labor: null, gaps: ['hours', 'season', 'labor'] } } : r));
    const labor = benchmark(pool, own()).rows.find((r) => r.k === 'labor');
    expect(labor).toMatchObject({ band: null, bandLabel: null, cohortN: 0 });
    expect(labor.say).toMatch(/Not enough restaurants like yours report their labor share/);
    const mineNull = benchmark(cohort(20, 5), own({ labor: null })).rows.find((r) => r.k === 'labor');
    expect(mineNull).toMatchObject({ own: null, band: null });
    expect(mineNull.say).toMatch(/We do not have your labor share yet/);
  });
});

describe('benchmark: simulated and facts', () => {
  it('carries simulated from any simulated row, and every sentence says so', () => {
    const pool = cohort(20, 5).map((r) => ({ ...r, simulated: true }));
    const b = benchmark(pool, own());
    expect(b.simulated).toBe(true);
    expect(b.rows.every((r) => r.say.startsWith('Simulated'))).toBe(true);
    const off = benchmark(pool.slice(0, 10), own());
    expect(off.simulated).toBe(true);
    expect(off.why).toMatch(/^Simulated/);
    expect(benchmarkFacts(b).every((f) => /Simulated/.test(f.say) && /Simulated/.test(f.text))).toBe(true);
  });

  it('gives facts only when on, each figure from its own text', () => {
    expect(benchmarkFacts(benchmark(cohort(10, 5), own()))).toEqual([]);
    expect(benchmarkFacts(null)).toEqual([]);
    const facts = benchmarkFacts(benchmark(cohort(20, 5), own({ labor: 0.999 })));
    expect(facts.map((f) => f.id)).toEqual(BENCH_METRICS.map((m) => `bench:${m.k}`));
    const labor = facts.find((f) => f.id === 'bench:labor');
    expect(labor).toMatchObject({ topic: 'labor', go: 'labour', claim: 'Observed' });
    expect(labor.todo).toMatch(/Labor/);
    for (const f of facts) {
      expect(numbersOk(f.say, f.text)).toBe(true);
      expect(numbersOk(f.todo, f.text)).toBe(true);
      expect(`${f.text} ${f.say} ${f.todo}`).not.toMatch(/—|\$|save /i);
    }
  });

  it('says a row in one plain sentence', () => {
    expect(benchmarkSay(null)).toBe('');
    expect(benchmarkSay({ k: 'dinner', own: 0.5, band: 4, bandLabel: 'top fifth', cohortN: 10 })).toBe('Among 10 or more restaurants like yours, your dinner share of covers is in the top fifth.');
  });

  it('is deterministic', () => {
    expect(JSON.stringify(benchmark(cohort(25, 6), own()))).toBe(JSON.stringify(benchmark(cohort(25, 6), own())));
  });
});

describe('benchmark: the cohort moves in steps, never for one newcomer', () => {
  it('heldMembers keeps the last members until REFRESH_MIN have joined; one that left goes at once', () => {
    expect(heldMembers(['a', 'b'], null)).toEqual({ use: ['a', 'b'], refreshed: true, waiting: 0 });
    expect(heldMembers(['a', 'b', 'c', 'd'], ['a', 'b'])).toEqual({ use: ['a', 'b'], refreshed: false, waiting: 2 });
    expect(heldMembers(['b', 'c', 'd', 'e'], ['a', 'b'])).toEqual({ use: ['b', 'c', 'd', 'e'], refreshed: true, waiting: 0 });
    expect(heldMembers(['b'], ['a', 'b'])).toEqual({ use: ['b'], refreshed: false, waiting: 0 });
    expect(REFRESH_MIN).toBe(3);
  });

  it('one restaurant joining leaves this room’s band where it was; the third newcomer moves it', () => {
    const base = cohort(25, 5);
    const me = own({ labor: 0.229 });
    const first = benchmark(base, me, { members: membersOf(base, me) });
    const was = first.rows.find((r) => r.k === 'labor').band;
    // Newcomers with the highest labor share of all: even one would move this room down a fifth if it counted.
    const low = (i) => ({ group: `new${i}`, location: `new${i}:r`, pattern: mk({ labor: 0.501 + i / 1000 }) });
    const one = [...base, low(0)];
    expect(benchmark(one, me).rows.find((r) => r.k === 'labor').band).toBeLessThan(was);
    const step1 = heldMembers(membersOf(one, me), membersOf(base, me));
    expect(step1.refreshed).toBe(false);
    expect(benchmark(one, me, { members: step1.use }).rows.find((r) => r.k === 'labor').band).toBe(was);
    const many = [...base, low(0), low(1), low(2)];
    const step3 = heldMembers(membersOf(many, me), membersOf(base, me));
    expect(step3.refreshed).toBe(true);
    expect(benchmark(many, me, { members: step3.use }).rows.find((r) => r.k === 'labor').band).toBeLessThan(was);
    // Restaurants of another kind never wait: the cell only ever reads this room's kind.
    expect(membersOf([...base, { group: 'b', location: 'b:r', pattern: mk({ format: 'bar' }) }], me)).toEqual(base.map(memberKey));
  });
});

describe('the playbook line never gives the exact pool size below the floor', () => {
  it('says fewer than 5, then at least a step of 5', async () => {
    const { networkSay } = await import('../lib/ai/network.js');
    expect(networkSay({ on: false, size: { locations: 3, groups: 2 } })).toBe('Not yet: this needs 20 restaurants from 5 groups. Fewer than 5 so far.');
    expect(networkSay({ on: false, size: { locations: 13, groups: 4 } })).toBe('Not yet: this needs 20 restaurants from 5 groups. At least 10 so far.');
  });
});
