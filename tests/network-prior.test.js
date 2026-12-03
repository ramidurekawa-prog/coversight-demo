/**
 * The network prior (docs/NETWORK_LAYER.md 4.1, 4.3). Every pool row here is
 * made inline from a seeded generator and is Simulated: none is a real
 * restaurant. Fixtures never import tests/helpers/synthetic-network.js.
 */
import { describe, expect, it } from 'vitest';

import { addDays } from '../lib/data/forecast/calendar.js';
import { buildDays } from '../lib/data/forecast/engine.js';
import { METHOD_KEYS, METHODS, V1_KEYS } from '../lib/data/forecast/methods.js';
import {
  PRIOR_LEVEL_DAYS, PRIOR_MIN_DAYS, PRIOR_STRENGTH, PRIOR_TRAINER, PRIOR_VERSION, YOUNG_FROM,
  blendDow, fitPrior, pickPrior, priorDay, priorFact, priorMethod, priorShape, priorStatus,
} from '../lib/data/forecast/network-prior.js';

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const sum = (a) => a.reduce((s, x) => s + x, 0);
const r3 = (x) => Math.round(x * 1000) / 1000;
const meanOne = (a) => a.map((x) => r3(x / (sum(a) / a.length)));
const sumOne = (a) => a.map((x) => r3(x / sum(a)));

/** The cohort's true weekly rhythm (Sun..Sat). */
const COHORT_DOW = meanOne([0.7, 1.4, 0.6, 0.6, 0.7, 1.2, 1.4]);
const DINNER = Array.from({ length: 24 }, (_, h) => (h >= 17 && h <= 21 ? 3 : h >= 11 && h <= 14 ? 1 : 0));

/** One pattern row, close to the cohort's rhythm with seeded wobble. */
function patternRow(r, i, { group, cohort = 'full_service|west|s2', season = true, hours = true, dow = COHORT_DOW } = {}) {
  const [format, region, size] = cohort.split('|');
  return {
    group, location: `${group}:room-${i}`, simulated: true,
    pattern: {
      v: 'pattern-1', cohort: { format, region, size: size === 'na' ? null : size, key: cohort }, month: '2026-10', weeks: '27-52', covers: '1000-1999',
      dow: meanOne(dow.map((x) => x * (1 + (r() - 0.5) * 0.1))),
      dowSales: null,
      season: season ? meanOne(Array.from({ length: 12 }, (_, m) => 1 + 0.2 * Math.sin(m / 2) + (r() - 0.5) * 0.05)) : null,
      daypart: null, daypartSales: null,
      hours: hours ? Array.from({ length: 7 }, () => sumOne(DINNER.map((x) => x * (1 + (r() - 0.5) * 0.2)))) : null,
      mix: null, labor: null, compsVoids: null, gaps: [],
    },
  };
}
/** n restaurants spread round-robin over g groups. */
function cell(n, g, seed = 3, opt = {}) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => patternRow(r, i, { group: `org-${i % g}`, ...opt }));
}
const OPT = { cohort: 'full_service|west|s2', level: 'cell' };

/** A room's days from a weekday shape and seeded noise. */
function room(n, shape, noise, seed, start = '2026-02-02') {
  const r = rng(seed);
  return {
    days: Array.from({ length: n }, (_, i) => {
      const iso = addDays(start, i);
      const wd = new Date(`${iso}T12:00:00Z`).getUTCDay();
      return { iso, covers: Math.round(120 * shape[wd] * (1 + (r() - 0.5) * 2 * noise)) };
    }),
  };
}

describe('fitPrior', () => {
  it('is null below the minimums, with no partial value', () => {
    expect(fitPrior(cell(4, 3), OPT)).toBeNull(); // 4 restaurants
    expect(fitPrior(cell(5, 2), OPT)).toBeNull(); // 2 groups
    expect(fitPrior([], OPT)).toBeNull();
    expect(fitPrior(cell(5, 3), OPT)).not.toBeNull();
    // A caller cannot lower the floor below 3.
    expect(fitPrior(cell(2, 2), { ...OPT, minRestaurants: 1, minGroups: 1 })).toBeNull();
  });

  it('counts a restaurant once, however many rows it sends', () => {
    const one = cell(1, 1)[0];
    const rows = Array.from({ length: 9 }, (_, i) => ({ ...one, group: `org-${i % 3}` }));
    expect(fitPrior(rows, OPT)).toBeNull();
  });

  it('has a weekday shape of mean 1 and hour rows that sum to 1', () => {
    const p = fitPrior(cell(12, 4), OPT);
    expect(p.v).toBe(PRIOR_VERSION);
    expect(p).toMatchObject({ cohort: OPT.cohort, level: 'cell', restaurants: 12, groups: 4 });
    expect(sum(p.dow) / 7).toBeCloseTo(1, 3);
    expect(sum(p.season) / 12).toBeCloseTo(1, 3);
    for (const row of p.hours) expect(sum(row)).toBeCloseTo(1, 3);
  });

  it('leaves out a part too few restaurants hold', () => {
    const rows = [...cell(4, 3, 3), ...cell(4, 3, 9, { season: false, hours: false }).map((x) => ({ ...x, location: `${x.location}-b` }))];
    const p = fitPrior(rows, OPT);
    expect(p.restaurants).toBe(8);
    expect(p.season).toBeNull(); // only 4 rooms have a season
    expect(p.hours).toBeNull();
    expect(priorShape(p, 5)).toBeNull();
  });

  it('drops malformed rows (wrong length, not a number, out of range) instead of trusting them', () => {
    const good = cell(5, 3);
    const bad = [
      { ...good[0], location: 'x1', pattern: { ...good[0].pattern, dow: [1, 1, 1] } },
      { ...good[0], location: 'x2', pattern: { ...good[0].pattern, dow: [1, 1, 1, 1, 1, 1, 'Canary Bistro'] } },
      { ...good[0], location: 'x3', pattern: { ...good[0].pattern, dow: [1, 1, 1, 1, 1, 1, 1234.57] } },
      { ...good[0], location: 'x4', pattern: { ...good[0].pattern, dow: [1, 1, 1, 1, 1, 1, Number.NaN] } },
      { location: 'x5', group: 'org-9' },
      null,
    ];
    const p = fitPrior([...good.slice(0, 4), ...bad], OPT);
    expect(p).toBeNull(); // only 4 good restaurants are left
    expect(fitPrior([...good, ...bad], OPT).restaurants).toBe(5);
  });

  it('refuses a cohort key that is not a closed-vocabulary key (no free text rides along)', () => {
    expect(fitPrior(cell(6, 3), { ...OPT, cohort: 'Canary Bistro' })).toBeNull();
    expect(fitPrior(cell(6, 3), { ...OPT, cohort: 'full_service|oakland|s2' })).toBeNull();
    expect(fitPrior(cell(6, 3), { ...OPT, level: 'city' })).toBeNull();
  });

  it('breach test: no name, email, id or marker value survives into the prior', () => {
    const rows = cell(6, 3).map((x, i) => ({
      ...x, location: `Canary Bistro ${i}`, group: ['Zed Canaryman', 'zed@canary.test', '1 Canary Way'][i % 3],
      pattern: { ...x.pattern, dish: 'Canary Burger', supplier: 'Canary Foods', netSales: 1234.57, dow: x.pattern.dow.map((v, wd) => (wd === 3 && i === 0 ? 0.123 : v)) },
    }));
    const p = fitPrior(rows, OPT);
    expect(p).not.toBeNull();
    const json = JSON.stringify(p);
    for (const canary of ['Canary', 'Zed', '@', 'canary', '1234.57', '1234.6', 'org-']) expect(json).not.toContain(canary);
    expect(Object.keys(p).sort()).toEqual(['cohort', 'dow', 'groups', 'hours', 'level', 'restaurants', 'season', 'simulated', 'through', 'v']);
    expect(p.through).toBe('2026-10'); // a month, no finer
  });

  it('carries the Simulated label from any simulated row', () => {
    expect(fitPrior(cell(6, 3), OPT).simulated).toBe(true);
    const real = cell(6, 3).map(({ simulated, ...x }) => x);
    expect(fitPrior(real, OPT).simulated).toBeUndefined();
    expect(fitPrior([...real.slice(0, 5), { ...cell(6, 3)[5] }], OPT).simulated).toBe(true);
  });

  it('one chain with most of a cell does not make the prior its own shape', () => {
    // Chain X: three near-identical restaurants. Y and Z: one each, both unlike X the same way.
    const X = [1.6, 0.6, 0.6, 0.7, 0.8, 1.2, 1.5], YZ = [0.6, 1.4, 1.4, 1.0, 1.0, 0.8, 0.8];
    const hX = DINNER.map((x, h) => (h === 12 ? 4 : x)), hYZ = DINNER;
    const r = rng(11);
    const row = (group, i, dow, hrs) => {
      const x = patternRow(r, i, { group, dow });
      return { ...x, pattern: { ...x.pattern, dow: meanOne(dow), hours: Array.from({ length: 7 }, () => sumOne(hrs)) } };
    };
    const rows = [row('X', 0, X, hX), row('X', 1, X, hX), row('X', 2, X, hX), row('Y', 3, YZ, hYZ), row('Z', 4, YZ, hYZ)];
    const p = fitPrior(rows, OPT);
    expect(p).toMatchObject({ restaurants: 5, groups: 3 });
    const dist = (a, b) => sum(a.map((x, i) => Math.abs(x - b[i])));
    // Each group is one voice: the median of X, Y and Z is Y and Z's shape, never X's.
    expect(dist(p.dow, meanOne(YZ))).toBeLessThan(0.01);
    expect(dist(p.dow, meanOne(X))).toBeGreaterThan(1);
    expect(dist(p.hours[3], sumOne(hYZ))).toBeLessThan(0.01);
    expect(priorShape(p, 3).shares.get(12)).toBeCloseTo(sumOne(hYZ)[12], 3);
    // Restaurants still count one by one toward the floor.
    expect(fitPrior(rows.slice(0, 4), OPT)).toBeNull();
  });

  it('is deterministic', () => {
    expect(JSON.stringify(fitPrior(cell(12, 4, 7), OPT))).toBe(JSON.stringify(fitPrior(cell(12, 4, 7), OPT)));
    // Row order does not matter.
    expect(fitPrior(cell(12, 4, 7).reverse(), OPT).dow).toEqual(fitPrior(cell(12, 4, 7), OPT).dow);
  });
});

describe('blendDow and priorDay', () => {
  const prior = { v: PRIOR_VERSION, cohort: OPT.cohort, level: 'cell', restaurants: 12, groups: 4, dow: COHORT_DOW, season: null, hours: null };
  const flat = [1, 1, 1, 1, 1, 1, 1];

  it('moves from the prior toward the room\'s own shape as history grows', () => {
    const { D } = buildDays(room(120, flat, 0, 1).days, 'covers');
    const dist = (a) => sum(a.map((x, i) => Math.abs(x - flat[i])));
    const early = blendDow(prior, D, 6), mid = blendDow(prior, D, 20), late = blendDow(prior, D, 100);
    expect(dist(early)).toBeGreaterThan(dist(mid));
    expect(dist(mid)).toBeGreaterThan(dist(late));
    // Capped at 8 same weekdays: the prior always keeps PRIOR_STRENGTH / (8 + PRIOR_STRENGTH) of the say.
    expect(dist(late)).toBeCloseTo(dist(COHORT_DOW) * (PRIOR_STRENGTH / (8 + PRIOR_STRENGTH)), 2);
    for (const b of [early, mid, late]) expect(sum(b) / 7).toBeCloseTo(1, 6);
    // No days at all: the prior's own shape.
    expect(blendDow(prior, D, -1).map(r3)).toEqual(COHORT_DOW.map(r3));
  });

  it('never reads a day after the origin', () => {
    const s = room(60, COHORT_DOW, 0.2, 4);
    const { D } = buildDays(s.days, 'covers');
    const o = 40, t = 45;
    const before = priorDay(D, o, t, prior);
    for (let i = o + 1; i < D.length; i++) D[i] = { ...D[i], v: D[i].v == null ? 999 : D[i].v * 7 + 1000, skip: false };
    expect(priorDay(D, o, t, prior)).toBe(before);
    expect(before).toBeGreaterThan(0);
  });

  it('is null with no prior or under PRIOR_MIN_DAYS known days', () => {
    const { D } = buildDays(room(30, flat, 0, 1, '2026-08-03').days, 'covers');
    expect(D.some((x) => x.skip)).toBe(false);
    expect(priorDay(D, 20, 21, null)).toBeNull();
    expect(priorDay(D, PRIOR_MIN_DAYS - 2, PRIOR_MIN_DAYS, prior)).toBeNull();
    expect(priorDay(D, PRIOR_MIN_DAYS - 1, PRIOR_MIN_DAYS, prior)).not.toBeNull();
    expect(priorDay(D, 10, 10, prior)).toBeNull(); // the target must be after the origin
  });

  it('forecasts level × weekday × season, the level from the last PRIOR_LEVEL_DAYS days', () => {
    const p = { ...prior, through: '2027-01', dow: [1, 1, 1, 1, 1, 1, 1], season: Array.from({ length: 12 }, (_, m) => (m === 2 ? 1.5 : 1)) };
    // 60 flat days of 100 from February 1 (no holidays in the window): March days are worth 150.
    const days = Array.from({ length: 60 }, (_, i) => { const iso = addDays('2027-02-01', i); return { iso, covers: iso.slice(5, 7) === '03' ? 150 : 100 }; });
    const { D } = buildDays(days, 'covers');
    const f = priorDay(D, 40, 41, p);
    expect(D[41].iso.slice(5, 7)).toBe('03');
    expect(f).toBeCloseTo(150, 6);
    expect(PRIOR_LEVEL_DAYS).toBe(28);
  });

  it('never uses a season seen after the origin (a backtest on the past cannot read other restaurants\' same months)', () => {
    const season = Array.from({ length: 12 }, (_, m) => (m === 8 ? 1.6 : 0.95));
    const p = { ...prior, dow: [1, 1, 1, 1, 1, 1, 1], season, through: '2026-11' };
    const days = Array.from({ length: 120 }, (_, i) => ({ iso: addDays('2026-07-01', i), covers: 100 }));
    const { D } = buildDays(days, 'covers');
    const t = D.findIndex((x) => x.iso === '2026-09-15');
    // The pooled data runs to November 2026: on September 14 its September was not known yet.
    expect(priorDay(D, t - 1, t, p)).toBeCloseTo(priorDay(D, t - 1, t, { ...p, season: null }), 9);
    expect(priorDay(D, t - 1, t, p)).toBeCloseTo(100, 6);
    // A prior that does not say when it was seen does not use its season.
    expect(priorDay(D, t - 1, t, { ...p, through: undefined })).toBeCloseTo(100, 6);
    // Live: the data ends no later than the origin's month, so the season is used.
    const live = { ...p, through: '2026-08' };
    expect(priorDay(D, t - 1, t, live)).toBeGreaterThan(130);
  });

  it('priorMethod has a METHODS entry\'s shape and is never in METHODS', () => {
    const m = priorMethod(prior);
    expect(m.label).toBe('Restaurants like yours: weekday and season shape');
    const { D } = buildDays(room(40, COHORT_DOW, 0.1, 2).days, 'covers');
    expect(m.fn(D, 30, 31)).toBe(priorDay(D, 30, 31, prior));
    expect(V1_KEYS).not.toContain('prior');
    expect(METHOD_KEYS).not.toContain('prior');
    expect(METHODS.prior).toBeUndefined();
  });
});

describe('priorShape', () => {
  it('is the hourly fallback in shapeFor()\'s Map shape', () => {
    const p = fitPrior(cell(8, 3), OPT);
    const s = priorShape(p, 5);
    expect(s.from).toBe('network');
    expect(s.shares).toBeInstanceOf(Map);
    expect(sum([...s.shares.values()])).toBeCloseTo(1, 3);
    expect([...s.shares.keys()].every((h) => Number.isInteger(h) && h >= 0 && h < 24)).toBe(true);
  });
  it('is null with no hours, no prior or a weekday with no shape', () => {
    expect(priorShape(null, 1)).toBeNull();
    expect(priorShape({ dow: COHORT_DOW, hours: null }, 1)).toBeNull();
    expect(priorShape({ dow: COHORT_DOW, hours: Array.from({ length: 7 }, () => new Array(24).fill(0)) }, 1)).toBeNull();
  });
});

describe('pickPrior', () => {
  const prior = { v: PRIOR_VERSION, cohort: OPT.cohort, level: 'cell', restaurants: 12, groups: 4, dow: COHORT_DOW, season: null, hours: null };

  it('runs on young rooms only', () => {
    expect(pickPrior(room(YOUNG_FROM - 1, COHORT_DOW, 0.2, 1), { prior })).toMatchObject({ ready: false });
    expect(pickPrior(room(89, COHORT_DOW, 0.2, 1), { prior })).toMatchObject({ ready: false });
    expect(pickPrior(room(80, COHORT_DOW, 0.2, 1), { prior: null })).toMatchObject({ ready: false });
    expect(pickPrior(room(YOUNG_FROM, COHORT_DOW, 0.2, 1), { prior }).ready).toBe(true);
    expect(pickPrior(room(88, COHORT_DOW, 0.2, 1), { prior }).ready).toBe(true);
  });

  it('uses the prior when a young room is shaped like its cohort and it held up', () => {
    const p = pickPrior(room(80, COHORT_DOW, 0.3, 1), { prior });
    expect(p.ready).toBe(true);
    expect(p.uses.day).toBe('prior');
    expect(p.tasks.day.unit).toBe('covers per day');
    expect(p.tasks.day.check.heldUp).toBe(true);
    expect(p.tasks.day.candidates.prior.pick.wape).toBeLessThan(p.tasks.day.candidates.v1.pick.wape * 0.95);
  });

  it('keeps V1 for a room unlike its cohort', () => {
    const unlike = [...COHORT_DOW].reverse();
    for (const n of [60, 80]) {
      const p = pickPrior(room(n, unlike, 0.08, 7), { prior });
      expect(p.uses.day).toBe('v1');
      expect(p.tasks.day.candidates.prior.pick.wape).toBeGreaterThan(p.tasks.day.candidates.v1.pick.wape);
    }
  });

  it('keeps V1 when the prior won the pick but did not hold up on the second half', () => {
    const p = pickPrior(room(60, COHORT_DOW, 0.3, 7), { prior });
    expect(p.tasks.day.pick).toBe('prior');
    expect(p.tasks.day.check.heldUp).toBe(false);
    expect(p.uses.day).toBe('v1');
    expect(p.tasks.day.use).toBe('v1');
  });

  it('is deterministic', () => {
    const a = pickPrior(room(80, COHORT_DOW, 0.3, 3), { prior });
    const b = pickPrior(room(80, COHORT_DOW, 0.3, 3), { prior });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });
});

describe('priorStatus and priorFact', () => {
  const prior = fitPrior(cell(12, 4).map(({ simulated, ...x }) => x), OPT);

  it('is off below the floor and says how far', () => {
    const s = priorStatus({ prior, have: { restaurants: 3, groups: 2 }, need: { restaurants: 20, groups: 5 } });
    expect(s).toEqual({ on: false, say: 'Off: 3 of 20 restaurants like yours so far.' });
  });
  it('is on only at the floor with a real prior', () => {
    expect(priorStatus({ prior, have: { restaurants: 20, groups: 5 } }).on).toBe(true);
    expect(priorStatus({ prior: null, have: { restaurants: 20, groups: 5 } }).on).toBe(false);
  });
  it('never says on for a Simulated prior', () => {
    const s = priorStatus({ prior: { ...prior, simulated: true }, have: { restaurants: 400, groups: 50 } });
    expect(s.on).toBe(false);
    expect(s.say).toContain('Simulated');
  });
  it('is a fact in the shared shape, plain copy', () => {
    for (const st of [priorStatus({ prior, have: { restaurants: 20, groups: 5 } }), priorStatus({ prior: null }), priorStatus({ prior: { ...prior, simulated: true }, have: { restaurants: 20, groups: 5 } })]) {
      const f = priorFact(st);
      expect(f).toMatchObject({ id: 'forecast:network', topic: 'track', go: 'how' });
      for (const k of ['label', 'text', 'say', 'todo']) expect(typeof f[k]).toBe('string');
      expect(`${f.text} ${f.say}`).not.toMatch(/—|\$|modelled|labour/i);
    }
  });
});

describe('PRIOR_TRAINER', () => {
  const units = PRIOR_TRAINER.toUnits({ patterns: [...cell(10, 4, 3), ...cell(10, 4, 5, { cohort: 'bar|south|s1', dow: [1.6, 0.5, 0.5, 0.6, 0.9, 1.4, 1.5] }).map((x) => ({ ...x, group: `b${x.group}` }))] });

  it('has the section 6.1 shape', () => {
    expect(PRIOR_TRAINER).toMatchObject({ id: 'prior', version: PRIOR_VERSION, metric: 'shape_mae', better: 'lower' });
    expect(units).toHaveLength(20);
    expect(units[0]).toMatchObject({ cohort: 'full_service|west|s2', simulated: true });
    expect(units[0].rows).toHaveLength(1);
  });

  it('fits a prior for every key a room of a seen format could have, from the first ladder level with enough', () => {
    const m = PRIOR_TRAINER.fit(units);
    expect(m.priors['full_service|west|s2'].level).toBe('cell');
    expect(m.priors['full_service|west|s3'].level).toBe('format');
    expect(m.priors['full_service|south|s2'].level).toBe('format_size');
    expect(m.priors['cafe|west|s2']).toBeUndefined(); // never coarser than the format
    expect(m.simulated).toBe(true);
    expect(PRIOR_TRAINER.shareable(m)).toBe(true);
  });

  it('beats one prior for everyone on held-out restaurants of mixed kinds', () => {
    const train = units.filter((u) => !/room-(0|1)$/.test(u.unit));
    const test = units.filter((u) => /room-(0|1)$/.test(u.unit));
    const m = PRIOR_TRAINER.fit(train);
    const s = PRIOR_TRAINER.score(m, test), b = PRIOR_TRAINER.baseline(train, test);
    expect(s.n).toBe(test.length);
    expect(b.name).toBe('all');
    expect(s.value).toBeLessThan(b.value);
    expect(PRIOR_TRAINER.score(null, test).value).toBeNull();
    expect(PRIOR_TRAINER.score({ ...m, version: 'prior-0' }, test).value).toBeNull();
  });

  it('is not shareable with an id, a name, a small cell or an extra key', () => {
    const m = PRIOR_TRAINER.fit(units);
    const k = 'full_service|west|s2';
    const bad = [
      { ...m, groups: ['org-1'] },
      { ...m, priors: { ...m.priors, [k]: { ...m.priors[k], location: 'org-1:room-1' } } },
      { ...m, priors: { ...m.priors, [k]: { ...m.priors[k], restaurants: 4 } } },
      { ...m, priors: { ...m.priors, [k]: { ...m.priors[k], groups: 2 } } },
      { ...m, priors: { ...m.priors, 'Canary Bistro': m.priors[k] } },
      { ...m, priors: { ...m.priors, [k]: { ...m.priors[k], dow: [...m.priors[k].dow.slice(0, 6), 1234.57] } } },
      { ...m, version: 'prior-0' },
    ];
    for (const x of bad) expect(PRIOR_TRAINER.shareable(x)).toBe(false);
  });
});
