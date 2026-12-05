// The honesty checks (item 14): every gain has to hold on real restaurants.
// Every number here is Simulated (tests/helpers/synthetic-network.js,
// tests/helpers/realistic-network.js) or made up on hand-built units; none is
// a real result. Pools without `simulated` stand in for real restaurants only
// because the flag is what the rules read.
import { describe, expect, test } from 'vitest';
import { evidenceKind, evidenceOf, honestyFact, honestyGate, misspecification, promotable } from '../lib/ai/train/honesty.js';
import { trainStep } from '../lib/ai/train/promote.js';
import { buildDataset } from '../lib/ai/train/dataset.js';
import { evaluateCandidate } from '../lib/ai/train/evaluate.js';
import { REGISTRY_VERSION, addRecord, emptyRegistry } from '../lib/ai/train/registry.js';
import { SHADOW_RUNS } from '../lib/ai/train/shadow.js';
import { rankerTrainer } from '../lib/ai/network-ranker.js';
import { numbersOk } from '../lib/ai/sous.js';
import { syntheticNetwork } from './helpers/synthetic-network.js';
import { realisticNetwork } from './helpers/realistic-network.js';

const NOW = '2026-12-03T12:00:00.000Z';
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const mean = (xs) => (xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null);
const validate = () => true;
const LOWER = { better: 'lower' };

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
const poolOf = ({ n = 200, groups = 40, sim = () => false } = {}) => ({
  patterns: Array.from({ length: n }, (_, i) => ({
    group: `g${i % groups}`, location: `g${i % groups}:r${i}`, pattern: { err: { a: 1, b: 0.5, base: 2 } }, ...(sim(i) ? { simulated: true } : {}),
  })),
  records: [],
});

describe('evidence: real or Simulated', () => {
  test('evidenceOf counts each side', () => {
    const units = [
      { unit: 'a', group: 'g1' }, { unit: 'b', group: 'g1' }, { unit: 'c', group: 'g2', simulated: true },
    ];
    expect(evidenceOf(units)).toEqual({ real: { restaurants: 2, groups: 1, units: 2 }, simulated: { restaurants: 1, groups: 1, units: 1 } });
    expect(evidenceOf({ units })).toEqual(evidenceOf(units));
    expect(evidenceOf(null)).toEqual({ real: { restaurants: 0, groups: 0, units: 0 }, simulated: { restaurants: 0, groups: 0, units: 0 } });
  });

  test('every record says what its evidence was', () => {
    const t = errTrainer('a');
    expect(trainStep(t, poolOf(), null, { now: NOW, validate }).record.evidence).toBe('real');
    expect(trainStep(t, poolOf({ sim: () => true }), null, { now: NOW, validate }).record.evidence).toBe('simulated');
    const mixed = trainStep(t, poolOf({ sim: (i) => i % 2 === 0 }), null, { now: NOW, validate }).record;
    expect(mixed.evidence).toBe('mixed');
    expect(mixed.simulated).toBe(true);
    expect(evidenceKind(null, false)).toBe('real');
  });
});

describe('the honesty gate', () => {
  test('a Simulated-only promote is never promotable, though its decision is unchanged', () => {
    const t = errTrainer('a');
    const sim = trainStep(t, poolOf({ sim: () => true }), null, { now: NOW, validate });
    // decisions for simulated pools stay as they were (the benchmark reads them)
    expect(sim.record.decision).toBe('promote');
    expect(sim.registry.current).toBe(1);
    expect(honestyGate(sim.record)).toEqual({ ok: false, reason: 'Only Simulated evidence. A gain has to hold on real restaurants first.' });
    expect(promotable(sim.registry, t)).toBe(false);
    expect(promotable(sim.registry)).toBe(false);
    // the same pool marked real is promotable
    const real = trainStep(t, poolOf(), null, { now: NOW, validate });
    expect(honestyGate(real.record).ok).toBe(true);
    expect(promotable(real.registry, t)).toBe(true);
    // and so is a mixed one not
    const mixed = trainStep(t, poolOf({ sim: (i) => i % 3 === 0 }), null, { now: NOW, validate });
    expect(promotable(mixed.registry, t)).toBe(false);
  });

  test('also on the Simulated network the existing tests promote on', () => {
    const t = rankerTrainer();
    const net = syntheticNetwork({ seed: 31, restaurants: 60, groups: 15 });
    const { registry, record } = trainStep(t, net, null, { now: NOW, validate });
    expect(record.evidence).toBe('simulated');
    expect(promotable(registry, t)).toBe(false);
  });

  test('promotable needs the newest promote to be the one in use, the right trainer, and real shadow nights', () => {
    const t = errTrainer('a');
    const real = trainStep(t, poolOf(), null, { now: NOW, validate });
    expect(promotable(real.registry, { id: 'prior', version: 'other' })).toBe(false);
    expect(promotable(real.registry, { id: 'ranker', version: 'fake-err-1' })).toBe(false);
    expect(promotable(null)).toBe(false);
    expect(promotable(emptyRegistry('prior'))).toBe(false);
    const rec = { v: REGISTRY_VERSION, model: 'prior', version: 1, format: 'fake-err-1', decision: 'promote', simulated: false, evidence: 'real' };
    const params = { version: 'fake-err-1', key: 'a' };
    expect(promotable(addRecord(null, { ...rec, shadow: { version: 1, nights: SHADOW_RUNS, real: true } }, params), t)).toBe(true);
    expect(promotable(addRecord(null, { ...rec, shadow: { version: 1, nights: SHADOW_RUNS, real: false } }, params), t)).toBe(false);
    expect(promotable(addRecord(null, { ...rec, shadow: { version: 1, nights: SHADOW_RUNS - 1, real: true } }, params), t)).toBe(false);
    // a rollback after it turns it off
    const rolled = addRecord(addRecord(null, rec, params), { ...rec, version: 2, decision: 'rollback' });
    expect(promotable(rolled, t)).toBe(false);
    // the promote fell out of the history: stands only when nothing on file is Simulated
    const lost = { ...addRecord(null, rec, params), history: [{ ...rec, version: 5, decision: 'keep' }] };
    expect(promotable(lost, t)).toBe(true);
    expect(promotable({ ...lost, history: [{ ...rec, version: 5, decision: 'keep', simulated: true }] }, t)).toBe(false);
    // records from before `evidence` existed are read by `simulated`
    const { evidence: _e, ...old } = rec;
    expect(promotable(addRecord(null, old, params), t)).toBe(true);
  });
});

describe('misspecification: a gain on Simulated that does not hold on real', () => {
  test('flags a Simulated gain with no real gain, never the reverse', () => {
    const m = misspecification({ simulated: { candidate: 0.5, baseline: 1 }, real: { candidate: 1, baseline: 1 } }, LOWER);
    expect(m.flag).toBe(true);
    expect(m.text).toBe('It looked better on made-up restaurants but not on real ones, so the made-up ones are missing something real.');
    expect(m.simulatedGain).toBe(0.5);
    expect(m.realGain).toBe(0);
    expect(misspecification({ simulated: { candidate: 1, baseline: 1 }, real: { candidate: 0.5, baseline: 1 } }, LOWER).flag).toBe(false);
    expect(misspecification({ simulated: { candidate: 0.5, baseline: 1 }, real: { candidate: 0.5, baseline: 1 } }, LOWER).flag).toBe(false);
    // not checked on real yet is not a flag
    expect(misspecification({ simulated: { candidate: 0.5, baseline: 1 }, real: { candidate: null, baseline: 1 } }, LOWER)).toEqual(expect.objectContaining({ flag: false, checked: false }));
    // higher-is-better metrics (AUC) use the trainer's coin-flip floor through beats()
    expect(misspecification({ simulated: { candidate: 0.7, baseline: 0.55 }, real: { candidate: 0.51, baseline: 0.5 } }, { better: 'higher', chance: 0.5 }).flag).toBe(true);
  });

  test('measured (Simulated both sides): the ranker gains on the synthetic network, not on a no-signal stand-in for real', () => {
    // Both sides are made up. The "real" side is the realistic network with no signal and its flag
    // stripped, standing in for real restaurants where the synthetic cohorts do not hold.
    const t = rankerTrainer();
    const score = (pool) => {
      const ev = evaluateCandidate(t, buildDataset(pool, t, { validate }).units);
      return { candidate: ev.candidate.value, baseline: ev.baseline.value };
    };
    const sim = score(syntheticNetwork({ seed: 31, restaurants: 60, groups: 15 }));
    const noise = realisticNetwork({ seed: 3, restaurants: 60, groups: 18, signal: 'none', parts: { series: false } });
    const real = score({ patterns: [], records: noise.records.map(({ simulated: _s, ...r }) => r) });
    const m = misspecification({ simulated: sim, real }, t);
    expect(m.checked).toBe(true);
    expect(m.simulatedGain).toBeGreaterThan(0.05);
    expect(m.flag).toBe(true);
    // and the reverse pairing is not flagged
    expect(misspecification({ simulated: real, real: sim }, t).flag).toBe(false);
  });

  test('the fact speaks only when flagged, in plain words that pass the number check', () => {
    expect(honestyFact(null)).toBeNull();
    expect(honestyFact({ flag: false, text: 'x' })).toBeNull();
    const f = honestyFact(misspecification({ simulated: { candidate: 0.5, baseline: 1 }, real: { candidate: 1, baseline: 1 } }, LOWER));
    expect(f).toEqual(expect.objectContaining({ topic: 'track', label: 'Checked on real restaurants' }));
    expect(f.say.length).toBeGreaterThan(0);
    expect(f.todo.length).toBeGreaterThan(0);
    for (const s of [f.say, f.todo, f.text]) {
      expect(s).not.toMatch(/—/);
      expect(numbersOk(s, f.text)).toBe(true);
    }
  });
});
