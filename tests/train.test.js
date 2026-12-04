// The training loop (docs/NETWORK_LAYER.md section 6). Every number here is
// computed on the Simulated network in tests/helpers/synthetic-network.js or
// on hand-made units; none is a real result. The trainers are fakes written
// to the Trainer shape in 6.1 (this step never imports network-prior.js or
// network-ranker.js; the wiring step runs the real ones end to end).
import { describe, expect, test } from 'vitest';
import { buildDataset, countUnits, fnv1a32, recordOk, splitByGroup } from '../lib/ai/train/dataset.js';
import { evaluateCandidate, evaluateCurrent } from '../lib/ai/train/evaluate.js';
import { REGISTRY_MAX, REGISTRY_VERSION, addRecord, currentModel, emptyRegistry, registrySummary } from '../lib/ai/train/registry.js';
import { HOLDOUT_SHARE, PROMOTE_MARGIN, PROMOTE_MIN, beats, beyondChance, decide, rollback, shouldRollback, trainStep } from '../lib/ai/train/promote.js';
import { syntheticNetwork } from './helpers/synthetic-network.js';
import { rankerTrainer } from '../lib/ai/network-ranker.js';

const NOW = '2026-12-03T12:00:00.000Z';
const validate = (p) => p && typeof p === 'object' && p.v === 'pattern-1' && Array.isArray(p.dow) && p.dow.length === 7;
const mean = (xs) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
const fmtOf = (u) => u.cohort.split('|')[0];
const mae = (a, b) => mean(a.map((v, i) => Math.abs(v - b[i])));
const meanDow = (units) => [0, 1, 2, 3, 4, 5, 6].map((i) => mean(units.map((u) => u.rows[0].dow[i])));

/** A fake shape trainer (prior-like): the format's mean weekday shape vs one shape for everyone. */
// `strict`: like the real prior, a unit whose format has no fitted cell is not scored at all (n drops).
// `skipFit`: formats left out of fitting only (they still sit in the held-out set).
function shapeTrainer({ seen = [], scored = [], shareable = () => true, version = 'fake-prior-1', withIds = false, strict = false, skipFit = [] } = {}) {
  return {
    id: 'prior', version, metric: 'shape_mae', better: 'lower', min: { restaurants: 5, groups: 3 },
    toUnits: ({ patterns }) => patterns.map((p) => ({ unit: p.location, group: p.group, cohort: p.pattern.cohort.key, rows: [p.pattern], ...(p.simulated ? { simulated: true } : {}) })),
    fit(all) {
      const units = all.filter((u) => !skipFit.includes(fmtOf(u)));
      seen.push(...units);
      const byFormat = {};
      for (const f of new Set(units.map(fmtOf))) {
        const cell = units.filter((u) => fmtOf(u) === f);
        if (new Set(cell.map((u) => u.unit)).size >= 5 && new Set(cell.map((u) => u.group)).size >= 3) byFormat[f] = meanDow(cell);
      }
      return { version, byFormat, all: meanDow(units), ...(withIds ? { from: units.map((u) => u.unit) } : {}) };
    },
    score(model, units) {
      scored.push({ model, units });
      const vals = units.map((u) => model.byFormat?.[fmtOf(u)] || (strict ? null : model.all)).flatMap((p, i) => (p ? [mae(p, units[i].rows[0].dow)] : []));
      return { value: mean(vals), n: vals.length, restaurants: new Set(units.map((u) => u.unit)).size };
    },
    baseline(train, test) {
      const all = meanDow(train);
      const vals = test.map((u) => mae(all, u.rows[0].dow));
      return { name: 'all', value: mean(vals), n: vals.length };
    },
    shareable,
  };
}

/** AUC by ranks (ties count half). */
function auc(pairs) {
  const pos = pairs.filter((p) => p.y === 1);
  const neg = pairs.filter((p) => p.y === 0);
  if (!pos.length || !neg.length) return null;
  let s = 0;
  for (const a of pos) for (const b of neg) s += a.s > b.s ? 1 : a.s === b.s ? 0.5 : 0;
  return s / (pos.length * neg.length);
}
const rates = (rows, key) => {
  const t = {};
  for (const r of rows) { const k = key(r); t[k] = t[k] || [0, 0]; t[k][0] += r.y; t[k][1] += 1; }
  return Object.fromEntries(Object.entries(t).map(([k, [a, n]]) => [k, (a + 1) / (n + 2)]));
};
/** A fake ranker trainer: tested rate by lever x format vs by lever only. */
function rankTrainer({ seen = [] } = {}) {
  const lf = (r) => `${r.lever}|${r.format}`;
  const flat = (units) => units.flatMap((u) => u.rows);
  return {
    id: 'ranker', version: 'fake-ranker-1', metric: 'auc', better: 'higher', min: { restaurants: 20, groups: 5 },
    toUnits: ({ records }) => records.map((p) => ({ unit: p.location, group: p.group, cohort: `${p.situation.format}|x|na`, rows: p.records.map((r) => ({ lever: r.lever, format: r.situation.format, y: r.done === 'tested' ? 1 : 0 })), ...(p.simulated ? { simulated: true } : {}) })),
    fit(units) { seen.push(...units); return { version: 'fake-ranker-1', rate: rates(flat(units), lf) }; },
    score(model, units) { const rows = flat(units); return { value: auc(rows.map((r) => ({ y: r.y, s: model.rate[lf(r)] ?? 0.5 }))), n: rows.length, restaurants: units.length }; },
    baseline(train, test) { const r = rates(flat(train), (x) => x.lever); const rows = flat(test); return { name: 'lever rates', value: auc(rows.map((x) => ({ y: x.y, s: r[x.lever] ?? 0.5 }))), n: rows.length }; },
    shareable: (m) => !JSON.stringify(m).includes('sim-'),
  };
}

const unitsOf = (n, groups, { prefix = 'g' } = {}) => Array.from({ length: n }, (_, i) => ({ unit: `${prefix}${i % groups}:r${i}`, group: `${prefix}${i % groups}`, cohort: 'bar|west|s2', rows: [{}] }));
const evalOf = (o = {}) => ({ trainedOn: { restaurants: 30, groups: 7, rows: 30 }, heldOut: { restaurants: 12, groups: 3, rows: 12 }, candidate: { value: 0.1, n: 12 }, baseline: { name: 'all', value: 0.2, n: 12 }, model: { version: 'fake-prior-1' }, enough: true, ...o });

describe('dataset and the group split', () => {
  test('fnv1a32 matches the published FNV-1a vectors', () => {
    expect(fnv1a32('')).toBe(0x811c9dc5);
    expect(fnv1a32('a')).toBe(0xe40c292c);
    expect(fnv1a32('foobar')).toBe(0xbf9cf968);
  });

  test('no group on both sides, deterministic, roughly the share', () => {
    const units = unitsOf(4000, 1000);
    const a = splitByGroup(units);
    const b = splitByGroup([...units].reverse());
    const tg = new Set(a.test.map((u) => u.group));
    expect(a.train.some((u) => tg.has(u.group))).toBe(false);
    expect(new Set(b.test.map((u) => u.unit))).toEqual(new Set(a.test.map((u) => u.unit)));
    const share = tg.size / 1000;
    expect(share).toBeGreaterThan(HOLDOUT_SHARE - 0.05);
    expect(share).toBeLessThan(HOLDOUT_SHARE + 0.05);
    // sister locations always land together
    for (const g of new Set(units.map((u) => u.group))) {
      const sides = new Set(units.filter((u) => u.group === g).map((u) => (tg.has(u.group) ? 'test' : 'train')));
      expect(sides.size).toBe(1);
    }
  });

  test('the salt changes which groups are held out, and the default salt is the registry version', () => {
    const units = unitsOf(200, 100);
    expect(splitByGroup(units)).toEqual(splitByGroup(units, { salt: REGISTRY_VERSION }));
    expect(splitByGroup(units, { salt: 'other' }).test).not.toEqual(splitByGroup(units).test);
  });

  test('patterns need the validator; with none, nothing is trusted', () => {
    const net = syntheticNetwork({ seed: 7 });
    const t = shapeTrainer();
    expect(buildDataset(net, t).units).toHaveLength(0);
    expect(buildDataset(net, t).dropped).toBeGreaterThanOrEqual(net.patterns.length);
    const ok = buildDataset(net, t, { validate });
    expect(ok.units).toHaveLength(40);
    expect(ok.counts).toEqual({ restaurants: 40, groups: 10, rows: 40 });
    expect(ok.simulated).toBe(true);
    expect(ok.units.every((u) => u.simulated === true)).toBe(true);
    // a validator that throws drops the row, never crashes
    expect(buildDataset(net, t, { validate: () => { throw new Error('x'); } }).units).toHaveLength(0);
    // {ok} form is accepted too
    expect(buildDataset(net, t, { validate: (p) => ({ ok: validate(p) }) }).units).toHaveLength(40);
  });

  test('smuggled record fields are dropped whole (name, dollar, price lever, free text, fine dates, ids)', () => {
    const net = syntheticNetwork({ seed: 3 });
    const good = net.records[0].records.find((r) => r.done === 'tested');
    expect(recordOk(good)).toBe(true);
    const bad = [
      { ...good, title: 'Canary Burger' },
      { ...good, lever: 'Menu' },
      { ...good, lever: 'Channels' },
      { ...good, lever: 'Canary Foods' },
      { ...good, est: 1234.57 },
      { ...good, measured: { point: 1234.57, lo: 0, hi: 0 } },
      { ...good, measured: { point: 0.01, lo: 0, hi: 0.02, note: 'Zed Canaryman' } },
      { ...good, ending: 'Zed said it worked' },
      { ...good, kind: 'Canary special' },
      { ...good, month: '2026-10-03' },
      { ...good, exec: 'zed@canary.test' },
      { ...good, design: 'by hand' },
      { ...good, heldWeeks: 2.5 },
      { ...good, situation: { ...good.situation, city: 'Oakland' } },
      { ...good, situation: { ...good.situation, state: 'California' } },
      { ...good, situation: { ...good.situation, format: 'Canary Bistro' } },
      { ...good, group: 'org_1' },
      { ...good, v: 'record-9' },
      'Canary Bistro',
      null,
    ];
    for (const r of bad) expect(recordOk(r)).toBe(false);
    const pool = { patterns: [], records: [{ ...net.records[0], records: [good, ...bad] }] };
    const seen = [];
    const t = { ...rankTrainer(), toUnits: (p) => { seen.push(...p.records.flatMap((x) => x.records)); return rankTrainer().toUnits(p); } };
    const ds = buildDataset(pool, t, { validate });
    expect(ds.dropped).toBe(bad.length);
    expect(seen).toEqual([good]);
    const json = JSON.stringify(seen);
    for (const canary of ['Canary', 'Zed', '@', '1234.57', 'Oakland', 'org_1']) expect(json).not.toContain(canary);
  });

  test('rows without a group or location are dropped; a trainer that throws gives no units', () => {
    const net = syntheticNetwork({ seed: 4, restaurants: 6, groups: 3 });
    const pool = { patterns: [{ ...net.patterns[0], group: '' }, { pattern: net.patterns[1].pattern }, ...net.patterns.slice(2)], records: [] };
    const ds = buildDataset(pool, shapeTrainer(), { validate });
    expect(ds.dropped).toBe(2);
    expect(ds.units).toHaveLength(4);
    expect(buildDataset(net, { toUnits: () => { throw new Error('boom'); } }, { validate }).units).toEqual([]);
    expect(buildDataset(null, shapeTrainer(), { validate })).toEqual({ units: [], counts: { restaurants: 0, groups: 0, rows: 0 }, simulated: false, dropped: 0 });
  });
});

describe('evaluate on held-out restaurants', () => {
  test('never fits on a held-out row, and the model scored is the model returned', () => {
    const seen = [];
    const scored = [];
    const t = shapeTrainer({ seen, scored });
    const ds = buildDataset(syntheticNetwork({ seed: 11 }), t, { validate });
    const ev = evaluateCandidate(t, ds.units);
    const { test: held } = splitByGroup(ds.units);
    const heldGroups = new Set(held.map((u) => u.group));
    expect(held.length).toBeGreaterThan(0);
    expect(seen.length).toBe(ds.units.length - held.length);
    expect(seen.some((u) => heldGroups.has(u.group))).toBe(false);
    expect(scored.every((s) => s.model === ev.model)).toBe(true);
    expect(scored.at(-1).units.map((u) => u.unit).sort()).toEqual(held.map((u) => u.unit).sort());
    expect(ev.trainedOn.restaurants + ev.heldOut.restaurants).toBe(40);
    expect(ev.enough).toBe(true);
  });

  test('a restaurant id on both sides is kept out of training', () => {
    const units = unitsOf(60, 20);
    const { test: held } = splitByGroup(units);
    let k = 0;
    while (!splitByGroup([{ ...held[0], group: `train-group-${k}` }]).train.length) k += 1;
    const extra = [{ ...held[0], group: `train-group-${k}` }];
    const seen = [];
    const t = { ...shapeTrainer(), min: { restaurants: 1, groups: 1 }, fit: (u) => { seen.push(...u); return { version: 'x' }; }, score: () => ({ value: 1, n: 1 }), baseline: () => ({ name: 'b', value: 1, n: 1 }) };
    evaluateCandidate(t, [...units, ...extra]);
    expect(seen.some((u) => u.unit === held[0].unit)).toBe(false);
  });

  test('below the trainer minimum nothing is fitted', () => {
    let fits = 0;
    const t = { ...shapeTrainer(), fit: () => { fits += 1; return {}; } };
    const ev = evaluateCandidate(t, unitsOf(4, 2));
    expect(fits).toBe(0);
    expect(ev.model).toBeNull();
    expect(ev.enough).toBe(false);
    expect(ev.why).toMatch(/needs 5 restaurants from 3 groups/);
  });

  test('the model in use is scored on the same held-out units, null when there is none', () => {
    const scored = [];
    const t = shapeTrainer({ scored });
    const ds = buildDataset(syntheticNetwork({ seed: 5 }), t, { validate });
    expect(evaluateCurrent(t, null, ds.units)).toBeNull();
    const ev = evaluateCandidate(t, ds.units);
    const k = scored.length;
    const cur = evaluateCurrent(t, ev.model, ds.units);
    expect({ value: cur.value, n: cur.n }).toEqual(ev.candidate);
    expect(cur.baseline).toEqual(ev.baseline);
    expect(scored.at(-1).units.map((u) => u.unit)).toEqual(scored[k - 1].units.map((u) => u.unit));
  });

  // Review finding: a candidate with no cell for a held-out format skipped those units while the
  // baseline was scored on all of them, so it could win by leaving out the hard restaurants.
  const net7 = () => syntheticNetwork({ seed: 7, restaurants: 60, groups: 15 });
  test('the candidate and the baseline are scored on the same held-out restaurants', () => {
    const t = shapeTrainer({ strict: true, skipFit: ['cafe'] });
    const ds = buildDataset(net7(), t, { validate });
    const ev = evaluateCandidate(t, ds.units);
    const { test: held } = splitByGroup(ds.units);
    const cafes = held.filter((u) => fmtOf(u) === 'cafe').length;
    expect(cafes).toBeGreaterThan(0);
    expect(ev.candidate.n).toBe(held.length - cafes);
    expect(ev.baseline.n).toBe(ev.candidate.n);
    expect(ev.covered.restaurants).toBe(held.length - cafes);
    // the baseline on the covered units only, computed by hand
    const on = held.filter((u) => fmtOf(u) !== 'cafe');
    expect(ev.baseline.value).toBeCloseTo(t.baseline(splitByGroup(ds.units).train, on).value, 12);
  });

  test('the model in use and the candidate are compared head to head on the restaurants both cover', () => {
    const t = shapeTrainer({ strict: true });
    const ds = buildDataset(net7(), t, { validate });
    const full = evaluateCandidate(t, ds.units).model;
    const partial = evaluateCandidate(shapeTrainer({ strict: true, skipFit: ['cafe'] }), ds.units).model;
    const cur = evaluateCurrent(t, partial, ds.units, { candidate: full });
    const { test: held } = splitByGroup(ds.units);
    const nonCafe = held.filter((u) => fmtOf(u) !== 'cafe').length;
    expect(cur.n).toBe(nonCafe);
    expect(cur.baseline.n).toBe(nonCafe);
    expect(cur.head.candidate.n).toBe(nonCafe);
    expect(cur.head.current.n).toBe(nonCafe);
    // decide compares the head-to-head figures, never the candidate's wider average
    const ev = evalOf({ candidate: { value: 0.01, n: 20 }, baseline: { name: 'all', value: 0.2, n: 20 }, covered: { restaurants: 20, groups: 5, rows: 20 } });
    const head = { candidate: { value: 0.1, n: 15 }, current: { value: 0.1, n: 15 }, covered: { restaurants: 15, groups: 4, rows: 15 } };
    expect(decide(t, ev, { value: 0.1, n: 15, head }).reason).toMatch(/model in use/);
    expect(decide(t, ev, { value: 0.1, n: 15, head: { ...head, candidate: { value: 0.05, n: 15 } } }).decision).toBe('promote');
    // too few shared restaurants: keep
    expect(decide(t, ev, { value: 0.1, n: 15, head: { ...head, candidate: { value: 0.05, n: 15 }, covered: { restaurants: 6, groups: 2, rows: 6 } } }).reason).toMatch(/share only 6 restaurants/);
    // a bare result on a different number of units is never compared
    expect(decide(t, ev, { value: 0.5, n: 15 }).reason).toMatch(/not scored on the same restaurants/);
  });

  test('a candidate is kept when it covers too few held-out restaurants or the baseline count differs', () => {
    const t = shapeTrainer();
    expect(decide(t, evalOf({ covered: { restaurants: 6, groups: 3, rows: 6 } }), null).reason).toMatch(/could only be checked on 6 restaurants/);
    expect(decide(t, evalOf({ baseline: { name: 'all', value: 0.2, n: 20 } }), null).reason).toMatch(/baseline were not scored on the same restaurants/);
  });
});

describe('promote or keep', () => {
  test('a candidate that learns the cohort shape is promoted on a Simulated network', () => {
    const t = shapeTrainer();
    const { registry, record } = trainStep(t, syntheticNetwork({ seed: 21, restaurants: 60, groups: 15 }), null, { now: NOW, validate });
    expect(record.heldOut.restaurants).toBeGreaterThanOrEqual(PROMOTE_MIN.restaurants);
    expect(record.decision).toBe('promote');
    expect(record.value).toBeLessThan(record.baseline.value * (1 - PROMOTE_MARGIN));
    expect(record.simulated).toBe(true);
    expect(registry.current).toBe(1);
    expect(currentModel(registry, t)).toEqual(expect.objectContaining({ version: 'fake-prior-1' }));
  });

  test('the ranker-shaped trainer is promoted with real signal and kept on noise', () => {
    const t = rankTrainer();
    const on = trainStep(t, syntheticNetwork({ seed: 8, restaurants: 60, groups: 15 }), null, { now: NOW, validate });
    expect(on.record.decision).toBe('promote');
    expect(on.record.value).toBeGreaterThan(on.record.baseline.value);
    const off = trainStep(t, syntheticNetwork({ seed: 8, restaurants: 60, groups: 15, signal: 'none' }), null, { now: NOW, validate });
    expect(off.record.decision).toBe('keep');
    expect(off.registry.current).toBeNull();
    expect(off.registry.params).toEqual({});
  });

  test('the chance floor: a pooled win must hold across held-out groups, not just overall', () => {
    expect(beyondChance({ won: 5, lost: 0 })).toBe(true);
    expect(beyondChance({ won: 4, lost: 0 })).toBe(false);
    expect(beyondChance({ won: 7, lost: 1 })).toBe(true);
    expect(beyondChance({ won: 6, lost: 2 })).toBe(false);
    expect(beyondChance({ won: 0, lost: 0 })).toBe(false);
    const ev = { ...evalOf(), wins: { won: 3, lost: 2, tied: 0 } };
    const kept = decide(shapeTrainer(), ev, null);
    expect(kept.decision).toBe('keep');
    expect(kept.reason).toMatch(/not at enough of the groups it never saw to rule out luck/);
    expect(decide(shapeTrainer(), { ...ev, wins: { won: 5, lost: 0, tied: 0 } }, null).decision).toBe('promote');
  });

  test('a candidate that does not beat the baseline is never used (noise network)', () => {
    const { registry, record } = trainStep(shapeTrainer(), syntheticNetwork({ seed: 21, restaurants: 60, groups: 15, signal: 'none' }), null, { now: NOW, validate });
    expect(record.decision).toBe('keep');
    expect(record.reason).toMatch(/did not beat all/);
    expect(registry.current).toBeNull();
    expect(registry.params).toEqual({});
  });

  test('keep below NETWORK, below the trainer minimum and below PROMOTE_MIN', () => {
    const t = shapeTrainer();
    expect(decide(t, evalOf({ trainedOn: { restaurants: 7, groups: 4, rows: 7 } }), null)).toEqual({ decision: 'keep', reason: expect.stringMatching(/network needs 20 restaurants from 5 groups/) });
    expect(decide({ ...t, min: { restaurants: 50, groups: 5 } }, evalOf(), null).reason).toMatch(/needs 50 restaurants/);
    expect(decide(t, evalOf({ heldOut: { restaurants: 9, groups: 3, rows: 9 } }), null).reason).toMatch(/needs 10 from 3/);
    expect(decide(t, evalOf({ heldOut: { restaurants: 12, groups: 2, rows: 12 } }), null).decision).toBe('keep');
    // a real small pool: nothing stored at all
    const small = trainStep(t, syntheticNetwork({ seed: 2, restaurants: 12, groups: 4 }), null, { now: NOW, validate });
    expect(small.record.decision).toBe('keep');
    expect(small.registry.params).toEqual({});
  });

  test('a baseline worse than a coin does not lower the bar: the ranker is measured against max(baseline, 0.5)', () => {
    // The seed-20 case from the review: lever rates 0.459 on held-out groups, candidate 0.517.
    // 0.517 beats 0.459 x 1.05 = 0.482, but it does not beat a coin by the margin (0.525).
    const real = rankerTrainer();
    expect(real.chance).toBe(0.5);
    expect(beats(real, 0.517, 0.459)).toBe(false);
    expect(beats(real, 0.53, 0.459)).toBe(true);
    expect(beats(real, 0.70, 0.62)).toBe(beats({ better: 'higher' }, 0.70, 0.62));
    const higher = { ...rankTrainer(), chance: 0.5, min: { restaurants: 5, groups: 3 } };
    const low = { name: 'lever rates', value: 0.459, n: 100 };
    expect(decide(higher, evalOf({ baseline: low, candidate: { value: 0.517, n: 100 } }), null).decision).toBe('keep');
    // rollback: a model in use at a coin's value no longer counts as beating a baseline below it
    expect(shouldRollback(higher, { value: 0.49 }, { value: 0.45 })).toBe(true);
    // a trainer without a chance value is unchanged
    expect(beats({ better: 'lower' }, 0.1, 0.2)).toBe(true);
  });

  test('keep within the margin, both directions', () => {
    const lower = shapeTrainer();
    expect(decide(lower, evalOf({ candidate: { value: 0.2 * (1 - PROMOTE_MARGIN) + 0.001, n: 12 } }), null).decision).toBe('keep');
    expect(decide(lower, evalOf({ candidate: { value: 0.2 * (1 - PROMOTE_MARGIN) - 0.001, n: 12 } }), null).decision).toBe('promote');
    const higher = { ...rankTrainer(), min: { restaurants: 5, groups: 3 } };
    const base = { name: 'lever rates', value: 0.6, n: 100 };
    expect(decide(higher, evalOf({ baseline: base, candidate: { value: 0.62, n: 100 } }), null).decision).toBe('keep');
    expect(decide(higher, evalOf({ baseline: base, candidate: { value: 0.64, n: 100 } }), null).decision).toBe('promote');
    // a worse candidate is never promoted
    expect(decide(lower, evalOf({ candidate: { value: 0.3, n: 12 } }), null).decision).toBe('keep');
    expect(decide(higher, evalOf({ baseline: base, candidate: { value: 0.4, n: 100 } }), null).decision).toBe('keep');
  });

  test('keep when not shareable, when it does not beat the model in use, and when nothing can be scored', () => {
    expect(decide(shapeTrainer({ shareable: () => false }), evalOf(), null).reason).toMatch(/may not be shared/);
    expect(decide(shapeTrainer({ shareable: () => { throw new Error('x'); } }), evalOf(), null).decision).toBe('keep');
    expect(decide(shapeTrainer(), evalOf(), { value: 0.102, n: 12 }).reason).toMatch(/model in use/);
    expect(decide(shapeTrainer(), evalOf(), { value: 0.2, n: 12 }).decision).toBe('promote');
    expect(decide(shapeTrainer(), evalOf(), { value: null, n: 0 }).decision).toBe('keep');
    expect(decide(shapeTrainer(), evalOf({ candidate: { value: null, n: 0 } }), null).decision).toBe('keep');
    expect(decide(shapeTrainer(), evalOf({ baseline: { name: 'all', value: null, n: 0 } }), null).decision).toBe('keep');
    expect(decide(shapeTrainer(), evalOf({ model: null, enough: false, why: 'x' }), null).decision).toBe('keep');
  });

  test('a model that holds a restaurant or group id is never promoted, even if its trainer says shareable', () => {
    const { record, registry } = trainStep(shapeTrainer({ withIds: true }), syntheticNetwork({ seed: 21, restaurants: 60, groups: 15 }), null, { now: NOW, validate });
    expect(record.decision).toBe('keep');
    expect(JSON.stringify(registry)).not.toContain('sim-');
  });

  test('a second promote must beat the model in use; an equal candidate is kept', () => {
    const t = shapeTrainer();
    const net = syntheticNetwork({ seed: 21, restaurants: 60, groups: 15 });
    const a = trainStep(t, net, null, { now: NOW, validate });
    const b = trainStep(t, net, a.registry, { now: NOW, validate });
    expect(b.record.decision).toBe('keep');
    expect(b.record.current).toEqual({ version: 1, value: a.record.value });
    expect(b.registry.current).toBe(1);
  });
});

describe('rollback', () => {
  test('shouldRollback when the model in use loses to the baseline', () => {
    const lower = shapeTrainer();
    expect(shouldRollback(lower, { value: 0.3 }, { value: 0.2 })).toBe(true);
    expect(shouldRollback(lower, { value: 0.2 }, { value: 0.2 })).toBe(true);
    expect(shouldRollback(lower, { value: 0.1 }, { value: 0.2 })).toBe(false);
    expect(shouldRollback(rankTrainer(), { value: 0.55 }, { value: 0.6 })).toBe(true);
    expect(shouldRollback(rankTrainer(), { value: 0.7 }, { value: 0.6 })).toBe(false);
    expect(shouldRollback(lower, null, { value: 0.2 })).toBe(false);
    expect(shouldRollback(lower, { value: null }, { value: 0.2 })).toBe(false);
  });

  test('trainStep rolls back to the version before when the one in use stops beating the baseline', () => {
    const t = shapeTrainer();
    const good = { version: 'fake-prior-1', byFormat: {}, all: [1, 1, 1, 1, 1, 1, 1] };
    const bad = { version: 'fake-prior-1', byFormat: {}, all: [5, 0, 5, 0, 5, 0, 5] };
    const rec = (version) => ({ v: REGISTRY_VERSION, model: 'prior', version, format: 'fake-prior-1', trainedAt: NOW, trainedOn: { restaurants: 40, groups: 10, rows: 40 }, heldOut: { restaurants: 12, groups: 3, rows: 12 }, metric: 'shape_mae', value: 0.1, baseline: { name: 'all', value: 0.2 }, current: null, decision: 'promote', reason: 'x', simulated: true });
    let reg = addRecord(emptyRegistry('prior'), rec(1), good);
    reg = addRecord(reg, rec(2), bad);
    expect(reg.current).toBe(2);
    const { registry, record } = trainStep(t, syntheticNetwork({ seed: 21, restaurants: 60, groups: 15, signal: 'none' }), reg, { now: NOW, validate });
    expect(record.decision).toBe('rollback');
    expect(record.reason).toMatch(/no longer beats all/);
    expect(registry.current).toBe(1);
    expect(currentModel(registry, t)).toEqual(good);
    expect(Object.keys(registry.params)).toEqual(['1']);
    // a second rollback goes to the rules
    expect(rollback(registry).current).toBeNull();
    expect(rollback(registry).params).toEqual({});
  });
});

describe('registry', () => {
  const rec = (version, decision = 'keep', o = {}) => ({ v: REGISTRY_VERSION, model: 'prior', version, format: 'fake-prior-1', trainedAt: NOW, trainedOn: { restaurants: 1, groups: 1, rows: 1 }, heldOut: { restaurants: 1, groups: 1, rows: 1 }, metric: 'shape_mae', value: null, baseline: { name: 'all', value: null }, current: null, decision, reason: 'r', simulated: true, ...o });

  test('keeps REGISTRY_MAX records', () => {
    let reg = emptyRegistry('prior');
    for (let v = 1; v <= REGISTRY_MAX + 5; v++) reg = addRecord(reg, rec(v));
    expect(reg.history).toHaveLength(REGISTRY_MAX);
    expect(reg.history[0].version).toBe(6);
  });

  test('params only for the model in use and the one before it', () => {
    let reg = emptyRegistry('prior');
    for (let v = 1; v <= 4; v++) reg = addRecord(reg, rec(v, 'promote'), { version: 'fake-prior-1', n: v });
    expect(reg.current).toBe(4);
    expect(Object.keys(reg.params).sort()).toEqual(['3', '4']);
    reg = addRecord(reg, rec(5, 'keep'), { version: 'fake-prior-1', n: 5 });
    expect(reg.current).toBe(4);
    expect(Object.keys(reg.params).sort()).toEqual(['3', '4']);
  });

  test('a stored model of another version is ignored', () => {
    const reg = addRecord(emptyRegistry('prior'), rec(1, 'promote'), { version: 'fake-prior-1' });
    expect(currentModel(reg, { id: 'prior', version: 'fake-prior-1' })).toEqual({ version: 'fake-prior-1' });
    expect(currentModel(reg, { id: 'prior', version: 'fake-prior-2' })).toBeNull();
    expect(currentModel(reg, { id: 'ranker', version: 'fake-prior-1' })).toBeNull();
    expect(currentModel({ ...reg, v: 'registry-0' }, { id: 'prior', version: 'fake-prior-1' })).toBeNull();
    expect(currentModel(null, { id: 'prior', version: 'fake-prior-1' })).toBeNull();
    // trainStep ignores a mismatched model in use and a registry of another version
    const t = shapeTrainer({ version: 'fake-prior-2' });
    const { record } = trainStep(t, syntheticNetwork({ seed: 21, restaurants: 60, groups: 15 }), reg, { now: NOW, validate });
    expect(record.current).toBeNull();
    expect(record.version).toBe(2);
  });

  test('the summary holds no params, ids or rows', () => {
    const { registry } = trainStep(shapeTrainer(), syntheticNetwork({ seed: 21, restaurants: 60, groups: 15 }), null, { now: NOW, validate });
    const s = registrySummary(registry);
    expect(Object.keys(s).sort()).toEqual(['current', 'heldOut', 'lastDecision', 'lastReason', 'model', 'simulated', 'trainedOn']);
    expect(s.simulated).toBe(true);
    expect(JSON.stringify(s)).not.toMatch(/sim-|byFormat|params|dow/);
    expect(registrySummary(null)).toEqual(expect.objectContaining({ current: null, simulated: false }));
  });
});

describe('Simulated, privacy and determinism', () => {
  test('every record from synthetic data is simulated, and so is the summary', () => {
    let reg = null;
    for (const seed of [1, 2, 3]) {
      const out = trainStep(shapeTrainer(), syntheticNetwork({ seed, restaurants: 60, groups: 15 }), reg, { now: NOW, validate });
      expect(out.record.simulated).toBe(true);
      reg = out.registry;
    }
    expect(reg.history.every((h) => h.simulated === true)).toBe(true);
    expect(registrySummary(reg).simulated).toBe(true);
  });

  test('synthetic rows never replace a model trained on real restaurants', () => {
    const t = shapeTrainer();
    const real = (n) => ({ patterns: n.patterns.map(({ simulated, ...p }) => p), records: [] });
    const net = syntheticNetwork({ seed: 21, restaurants: 60, groups: 15 });
    // treated as real for this test only: the flag is what the rule reads
    const r = trainStep(t, real(net), null, { now: NOW, validate });
    expect(r.record.simulated).toBe(false);
    const s = trainStep(t, syntheticNetwork({ seed: 22, restaurants: 80, groups: 20 }), r.registry, { now: NOW, validate });
    expect(s.record.simulated).toBe(true);
    expect(s.record.decision).not.toBe('promote');
    expect(s.registry.current).toBe(r.registry.current);
    // and a real pool starts clean instead of building on simulated records
    const sim = trainStep(t, net, null, { now: NOW, validate });
    const after = trainStep(t, real(net), sim.registry, { now: NOW, validate });
    expect(after.registry.history.every((h) => h.simulated === false)).toBe(true);
    expect(after.record.version).toBe(1);
  });

  test('breach: canaries in the pool never reach the registry', () => {
    const net = syntheticNetwork({ seed: 21, restaurants: 60, groups: 15 });
    const canary = { name: 'Canary Bistro', person: 'Zed Canaryman', email: 'zed@canary.test', dish: 'Canary Burger', supplier: 'Canary Foods', address: '1 Canary Way', money: 1234.57 };
    const pool = {
      patterns: net.patterns.map((p, i) => (i % 5 ? p : { ...p, pattern: { ...p.pattern, name: canary.name, dish: canary.dish } })),
      records: net.records.map((r, i) => ({ ...r, records: [...r.records, { ...r.records[0], title: canary.dish, supplier: canary.supplier }, { ...r.records[0], est: canary.money }, { ...r.records[0], exec: canary.email }, { ...r.records[0], ending: canary.person }, { ...r.records[0], situation: { ...r.records[0].situation, address: canary.address } }] })),
    };
    const strict = (p) => validate(p) && !('name' in p) && !('dish' in p);
    for (const t of [shapeTrainer(), rankTrainer()]) {
      const { registry, record } = trainStep(t, pool, null, { now: NOW, validate: strict });
      const json = JSON.stringify({ registry, record, summary: registrySummary(registry) });
      for (const v of ['Canary', 'Zed', '@', '1 Canary Way', '1234.57', 'sim-g', 'sim-r']) expect(json).not.toContain(v);
    }
  });

  test('determinism: same seed, same registry', () => {
    const run = () => {
      let reg = null;
      for (const seed of [31, 32]) reg = trainStep(rankTrainer(), syntheticNetwork({ seed, restaurants: 60, groups: 15 }), reg, { now: NOW, validate }).registry;
      return JSON.stringify(reg);
    };
    expect(run()).toBe(run());
    expect(JSON.stringify(syntheticNetwork({ seed: 9 }))).toBe(JSON.stringify(syntheticNetwork({ seed: 9 })));
    expect(JSON.stringify(syntheticNetwork({ seed: 9 }))).not.toBe(JSON.stringify(syntheticNetwork({ seed: 10 })));
  });

  test('the synthetic network labels every row Simulated and holds no shared-field outsiders', () => {
    const net = syntheticNetwork({ seed: 12 });
    expect(net.simulated).toBe(true);
    expect([...net.patterns, ...net.records].every((r) => r.simulated === true)).toBe(true);
    expect(net.records.flatMap((r) => r.records).every(recordOk)).toBe(true);
    expect(countUnits(buildDataset(net, shapeTrainer(), { validate }).units)).toEqual({ restaurants: 40, groups: 10, rows: 40 });
  });

  test('trainedAt comes only from the caller', () => {
    const { record } = trainStep(shapeTrainer(), syntheticNetwork({ seed: 1 }), null, { now: NOW, validate });
    expect(record.trainedAt).toBe(NOW);
    expect(trainStep(shapeTrainer(), syntheticNetwork({ seed: 1 }), null, { now: 'not a date', validate }).record.trainedAt).toBeNull();
  });
});
