// Shadow mode (item 12): a new model runs next to the one in use before it
// replaces it. Every number here is made up on hand-built units; none is a
// real result. Pools without `simulated` stand in for real restaurants only
// because the flag is what the rules read.
import { describe, expect, test } from 'vitest';
import { trainStep, SHADOW_REASON, promotable } from '../lib/ai/train/promote.js';
import { REGISTRY_VERSION, addRecord, emptyRegistry, registrySummary } from '../lib/ai/train/registry.js';
import { buildDataset } from '../lib/ai/train/dataset.js';
import {
  LEDGER_MAX, SHADOW_NIGHTS, SHADOW_RUNS, SHADOW_VERSION, ledgerVerdict, scoreShadow, shadowFact, shadowLedger, shadowOf, shadowVerdict, startShadow,
} from '../lib/ai/train/shadow.js';
import { syntheticNetwork } from './helpers/synthetic-network.js';

const NOW = '2026-12-03T12:00:00.000Z';
const night = (k) => `2026-12-${String(3 + k).padStart(2, '0')}T12:00:00.000Z`;
const validate = () => true;
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const mean = (xs) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);

/** A fake trainer: each unit carries the error each model key would make on it. */
function errTrainer(key, { version = 'fake-err-1' } = {}) {
  return {
    id: 'prior', version, metric: 'shape_mae', better: 'lower', min: { restaurants: 5, groups: 3 },
    toUnits: ({ patterns }) => patterns.map((p) => ({ unit: p.location, group: p.group, cohort: 'x', rows: [p.pattern], ...(p.simulated ? { simulated: true } : {}) })),
    fit: () => ({ version, key }),
    score(model, units) {
      const v = units.map((u) => u.rows[0].err[model.key]).filter(fin);
      return { value: mean(v), n: v.length };
    },
    baseline: (_train, test) => ({ name: 'plain', value: mean(test.map((u) => u.rows[0].err.base)), n: test.length }),
    shareable: () => true,
  };
}

/** 200 restaurants in 40 groups. err: a (in use) 1.0, b (better) 0.6, c (worse) 1.3, baseline 2. */
function poolOf({ n = 200, groups = 40, prefix = 'g', sim = false, err = () => ({}) } = {}) {
  return {
    patterns: Array.from({ length: n }, (_, i) => ({
      group: `${prefix}${i % groups}`, location: `${prefix}${i % groups}:r${i}`,
      pattern: { err: { a: 1 + 0.01 * (i % 5), b: 0.6 + 0.01 * (i % 7), c: 1.3 + 0.01 * (i % 3), base: 2, ...err(i) } },
      ...(sim ? { simulated: true } : {}),
    })),
    records: [],
  };
}

const live = (pool = poolOf()) => trainStep(errTrainer('a'), pool, null, { now: NOW, validate });

describe('shadow mode for the network models', () => {
  test('a winning candidate is not promoted on its first night, and is after SHADOW_RUNS winning real nights', () => {
    const pool = poolOf();
    const a = live(pool);
    expect(a.record.decision).toBe('promote');
    const t = errTrainer('b');
    let { registry, record } = trainStep(t, pool, a.registry, { now: night(0), validate, shadow: true });
    expect(record.decision).toBe('keep');
    expect(record.reason).toBe(SHADOW_REASON);
    expect(record.shadow).toEqual({ version: 2, nights: 0 });
    expect(registry.current).toBe(1);
    expect(shadowOf(registry)).toEqual(expect.objectContaining({ v: SHADOW_VERSION, version: 2, since: night(0), runs: [] }));
    expect(promotable(registry, t)).toBe(true); // the model in use is still fine to serve
    for (let k = 1; k < SHADOW_RUNS; k++) {
      ({ registry, record } = trainStep(t, pool, registry, { now: night(k), validate, shadow: true }));
      expect(record.decision).toBe('keep');
      expect(record.reason).toMatch(/^Watching it next to the model in use/);
      expect(record.shadow.nights).toBe(k);
      expect(registry.current).toBe(1);
    }
    ({ registry, record } = trainStep(t, pool, registry, { now: night(SHADOW_RUNS), validate, shadow: true }));
    expect(record.decision).toBe('promote');
    expect(record.reason).toBe(`It beat the model in use on ${SHADOW_RUNS} real nights it ran beside it.`);
    expect(record.shadow).toEqual({ version: 2, nights: SHADOW_RUNS, real: true });
    expect(registry.current).toBe(record.version);
    expect(registry.params[String(registry.current)]).toEqual({ version: 'fake-err-1', key: 'b' });
    expect(registry.shadow).toBeUndefined();
    expect(promotable(registry, t)).toBe(true);
  });

  test('without shadow the same candidate replaces the model in use the first night (today)', () => {
    const pool = poolOf();
    const { record, registry } = trainStep(errTrainer('b'), pool, live(pool).registry, { now: night(0), validate });
    expect(record.decision).toBe('promote');
    expect(registry.current).toBe(2);
  });

  test('a shadow that loses is dropped after SHADOW_RUNS nights and the model in use stays', () => {
    const pool = poolOf();
    const t = errTrainer('a');
    let registry = startShadow(live(pool).registry, { version: 9, params: { version: 'fake-err-1', key: 'c' }, at: night(0) });
    let record;
    for (let k = 1; k <= SHADOW_RUNS; k++) ({ registry, record } = trainStep(t, pool, registry, { now: night(k), validate, shadow: true }));
    expect(record.decision).toBe('keep');
    expect(record.shadow).toEqual({ version: 9, nights: SHADOW_RUNS, dropped: true });
    expect(record.reason).toMatch(/did worse than the model in use on 7 of 7 real nights/);
    expect(registry.shadow).toBeUndefined();
    expect(registry.current).toBe(1);
  });

  test('simulated runs never count', () => {
    const t = errTrainer('b');
    let registry = startShadow(live().registry, { version: 2, params: { version: 'fake-err-1', key: 'b' }, at: night(0) });
    const simUnits = buildDataset(poolOf({ sim: true }), t, { validate }).units;
    for (let k = 1; k <= SHADOW_RUNS * 2; k++) registry = scoreShadow(registry, t, simUnits, { at: night(k) });
    expect(shadowOf(registry).runs.every((r) => r.simulated === true && r.won === true)).toBe(true);
    expect(shadowVerdict(registry, t)).toEqual(expect.objectContaining({ decision: 'wait', nights: 0 }));
    // and through trainStep: a simulated pool on a real registry never promotes the shadow
    let reg2 = startShadow(live().registry, { version: 2, params: { version: 'fake-err-1', key: 'b' }, at: night(0) });
    let rec;
    for (let k = 1; k <= SHADOW_RUNS + 1; k++) ({ registry: reg2, record: rec } = trainStep(t, poolOf({ sim: true }), reg2, { now: night(k), validate, shadow: true }));
    expect(rec.decision).not.toBe('promote');
    expect(reg2.current).toBe(1);
  });

  test('a shadow with nothing in use is compared with the baseline', () => {
    const pool = poolOf();
    const t = errTrainer('b');
    let { registry, record } = trainStep(t, pool, null, { now: night(0), validate, shadow: true });
    expect(record.decision).toBe('keep');
    expect(registry.current).toBeNull();
    for (let k = 1; k <= SHADOW_RUNS; k++) ({ registry, record } = trainStep(t, pool, registry, { now: night(k), validate, shadow: true }));
    expect(record.decision).toBe('promote');
    expect(record.reason).toBe(`It beat the plain baseline on ${SHADOW_RUNS} real nights it ran beside it.`);
  });

  test('a shadow fitted by another trainer version is ended', () => {
    const t = errTrainer('a');
    const reg = startShadow(live().registry, { version: 2, params: { version: 'old', key: 'b' }, at: night(0) });
    const { registry } = trainStep(t, poolOf(), reg, { now: night(1), validate, shadow: true });
    expect(registry.shadow).toBeUndefined();
  });

  test('shadow: false is today, byte for byte', () => {
    for (const [t, pool, reg] of [
      [errTrainer('b'), poolOf(), live().registry],
      [errTrainer('a'), poolOf(), null],
      [errTrainer('b'), poolOf({ sim: true }), null],
    ]) {
      const a = trainStep(t, pool, reg, { now: NOW, validate });
      const b = trainStep(t, pool, reg, { now: NOW, validate, shadow: false, golden: false });
      expect(b).toEqual(a);
      expect(JSON.stringify(b)).toBe(JSON.stringify(a));
      expect(Object.keys(a.registry).sort()).toEqual(['current', 'history', 'model', 'params', 'v']);
    }
    const net = syntheticNetwork({ seed: 21, restaurants: 60, groups: 15 });
    const shapeValidate = (p) => p && p.v === 'pattern-1';
    const st = { ...errTrainer('a'), toUnits: ({ patterns }) => patterns.map((p) => ({ unit: p.location, group: p.group, cohort: 'x', rows: [{ err: { a: 1, base: 2 } }], simulated: true })) };
    expect(trainStep(st, net, null, { now: NOW, validate: shapeValidate, shadow: false })).toEqual(trainStep(st, net, null, { now: NOW, validate: shapeValidate }));
  });

  test('registries without the new fields stay valid and keep their shape', () => {
    const reg = emptyRegistry('prior');
    const rec = { v: REGISTRY_VERSION, model: 'prior', version: 1, format: 'fake-err-1', decision: 'promote', simulated: false };
    const out = addRecord(reg, rec, { version: 'fake-err-1', key: 'a' });
    expect(Object.keys(out).sort()).toEqual(['current', 'history', 'model', 'params', 'v']);
    expect(Object.keys(registrySummary(out)).sort()).toEqual(['current', 'heldOut', 'lastDecision', 'lastReason', 'model', 'simulated', 'trainedOn']);
    // and a shadow is carried through addRecord and summarized as counts only
    const withShadow = addRecord(startShadow(out, { version: 2, params: { version: 'fake-err-1', key: 'b' }, at: NOW }), { ...rec, version: 2, decision: 'keep' });
    expect(shadowOf(withShadow)).not.toBeNull();
    expect(registrySummary(withShadow).shadow).toEqual({ since: NOW, nights: 0 });
    expect(JSON.stringify(registrySummary(withShadow))).not.toMatch(/key|params/);
  });
});

describe('shadow ledger for Covercast (per room, advisory)', () => {
  const iso = (k) => new Date(Date.UTC(2026, 0, 1 + k)).toISOString().slice(0, 10);
  test('dedupes by night, keeps the newest LEDGER_MAX, and starts over for another model', () => {
    let l = [];
    for (let k = 0; k < 80; k++) l = shadowLedger(l, { iso: iso(k), live: 100, candidate: 98, actual: 99, model: 'v2' });
    expect(l).toHaveLength(LEDGER_MAX);
    expect(l[0].iso).toBe(iso(80 - LEDGER_MAX));
    l = shadowLedger(l, { iso: iso(79), live: 1, candidate: 2, actual: 3, model: 'v2' });
    expect(l).toHaveLength(LEDGER_MAX);
    expect(l.at(-1)).toEqual({ iso: iso(79), live: 1, candidate: 2, actual: 3, model: 'v2' });
    expect(shadowLedger(l, { iso: iso(90), live: 1, candidate: 1, actual: 1, model: 'gbm' })).toHaveLength(1);
    expect(shadowLedger(l, { iso: 'bad', live: 1, candidate: 1, actual: 1, model: 'v2' })).toHaveLength(LEDGER_MAX);
    expect(shadowLedger(null, { iso: iso(1), live: NaN, candidate: 1, actual: 1 })).toEqual([]);
  });

  test('ready only after SHADOW_NIGHTS nights of clearly better calls', () => {
    let l = [];
    for (let k = 0; k < SHADOW_NIGHTS - 1; k++) l = shadowLedger(l, { iso: iso(k), live: 120, candidate: 102, actual: 100 });
    expect(ledgerVerdict(l)).toEqual(expect.objectContaining({ nights: SHADOW_NIGHTS - 1, ready: false, liveWape: 0.2, candidateWape: 0.02 }));
    l = shadowLedger(l, { iso: iso(SHADOW_NIGHTS), live: 120, candidate: 102, actual: 100 });
    expect(ledgerVerdict(l).ready).toBe(true);
    // a candidate no better than live is never ready
    let even = [];
    for (let k = 0; k < 40; k++) even = shadowLedger(even, { iso: iso(k), live: 110, candidate: k % 2 ? 90 : 111, actual: 100 });
    expect(ledgerVerdict(even).ready).toBe(false);
  });

  test('the fact waits for 7 nights and speaks plainly', () => {
    expect(shadowFact({ nights: 6 })).toBeNull();
    expect(shadowFact(null)).toBeNull();
    let l = [];
    for (let k = 0; k < 10; k++) l = shadowLedger(l, { iso: iso(k), live: 120, candidate: 102, actual: 100 });
    const f = shadowFact(ledgerVerdict(l));
    expect(f.say).toBe('A new forecast is running quietly next to Covercast. It replaces it only after it does better on real nights.');
    expect(f.todo).toBe('Nothing to do. I will tell you if it takes over.');
    expect(f.topic).toBe('track');
    expect(f.text).not.toMatch(/—/);
  });
});
