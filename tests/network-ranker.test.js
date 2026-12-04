/**
 * The network ranking (docs/NETWORK_LAYER.md 4.2, 4.3). Every pool here is
 * made inline from a seeded generator and is Simulated: none is a real
 * restaurant. Fixtures never import tests/helpers/synthetic-network.js.
 */
import { describe, expect, it } from 'vitest';

import { CONSULTANTS } from '../lib/ai/casebook.js';
import {
  NET_FEATURES, NET_MIN, NET_RANKER_VERSION, RANKER_TRAINER,
  evaluateNetworkRanker, featurizeNet, leverRateScore, networkRank, networkRankerFact, pickNetworkRanker,
  recordExample, scoreNetwork, toNetworkExample, trainNetworkRanker,
} from '../lib/ai/network-ranker.js';
import { RANKER_KINDS, RANKER_TOPICS } from '../lib/ai/ranker.js';
import { FORMATS, PRIVATE_LEVERS, SIZE_BANDS } from '../lib/ai/record.js';
import { evaluateCandidate } from '../lib/ai/train/evaluate.js';
import { realisticNetwork } from './helpers/realistic-network.js';

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const LEVERS = CONSULTANTS.map((c) => c.lever).filter((l) => !PRIVATE_LEVERS.includes(l));
const FMTS = ['full_service', 'bar', 'cafe'];
const FMT_EFFECT = { full_service: 0, bar: 2.2, cafe: -2.2 };
const LEVER_EFFECT = { Labour: 1.5, Purchasing: -1, Inventory: 0.5, Controls: -0.5, Throughput: 0, Kitchen: -1.5 };
const TOPIC_OF = Object.fromEntries(CONSULTANTS.map((c) => [c.lever, c.topic]));

/** A pool of restaurants spread round-robin over groups. `signal` 'cohort': tested rate follows format and lever; 'none': a coin. */
/** Records have the pooled shape lib/ai/record.js writes: an estimate only on a call that went to a test, `est: null` on every set-aside one. */
function pool({ seed = 1, restaurants = 40, groups = 10, per = 25, signal = 'cohort', situationOf = (i) => ({ industry: 'restaurant', format: FMTS[i % 3], size: SIZE_BANDS[i % 4].id, state: 'CA' }) } = {}) {
  const r = rng(seed);
  return Array.from({ length: restaurants }, (_, i) => {
    const situation = situationOf(i);
    const records = Array.from({ length: per }, () => {
      const lever = LEVERS[Math.floor(r() * LEVERS.length)];
      const p = signal === 'cohort' ? sigmoid(FMT_EFFECT[situation.format] + LEVER_EFFECT[lever]) : 0.5;
      const tested = r() < p;
      const est = Math.round(r() * 400) / 10000;
      return {
        v: 'record-1', lever, kind: RANKER_KINDS[Math.floor(r() * RANKER_KINDS.length)], situation, month: '2026-09',
        done: tested ? 'tested' : 'set_aside', ending: tested ? 'held' : null, est: tested ? est : null,
        measured: tested ? { point: 0.01, lo: 0, hi: 0.02 } : null, design: null, heldWeeks: tested ? 4 : 0, exec: 'unknown',
      };
    });
    return { group: `org-${i % groups}`, location: `org-${i % groups}:room-${i}`, situation, records, simulated: true };
  });
}
const at = (i) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString();

describe('features and examples', () => {
  it('has one indicator per lever and kind, one per lever and format, and a bias, and no estimate or size', () => {
    expect(NET_FEATURES).toHaveLength(RANKER_TOPICS.length * RANKER_KINDS.length + RANKER_TOPICS.length * Object.keys(FORMATS).length + 1);
    expect(NET_FEATURES.at(-1)).toBe('bias');
    expect(NET_FEATURES.some((f) => /est|size/.test(f))).toBe(false);
    const x = featurizeNet({ topic: 'labor', kind: 'cut', format: 'bar', size: 's3' });
    expect(x).toHaveLength(NET_FEATURES.length);
    expect(x.filter((v) => v === 1)).toHaveLength(3);
    for (const f of ['topic:labor|kind:cut', 'topic:labor|format:bar', 'bias']) expect(x[NET_FEATURES.indexOf(f)]).toBe(1);
    // No format: the lever and kind cell and the bias only. Unknown words fall to 'other'.
    expect(featurizeNet({ topic: 'labor', kind: 'cut' }).filter((v) => v === 1)).toHaveLength(2);
    expect(featurizeNet({ topic: 'Canary', kind: 'x' })[NET_FEATURES.indexOf('topic:other|kind:other')]).toBe(1);
    // An estimate, or none, changes nothing.
    expect(featurizeNet({ topic: 'labor', kind: 'cut', format: 'bar', size: 's3', est: 0.05 })).toEqual(featurizeNet({ topic: 'labor', kind: 'cut', format: 'bar', size: 's3', est: null }));
  });

  it('an estimate never reaches an example: in pooled records only tested calls carry one', () => {
    const base = pool({ restaurants: 1 })[0].records[0];
    expect(recordExample({ ...base, done: 'tested', est: 0.02 })).not.toHaveProperty('est');
    expect(recordExample({ ...base, done: 'set_aside', est: null })).not.toHaveProperty('est');
    const { label: _a, ...tested } = recordExample({ ...base, done: 'tested', est: 0.02 });
    const { label: _b, ...aside } = recordExample({ ...base, done: 'set_aside', est: null });
    expect(tested).toEqual(aside);
  });

  it('labels tested 1 and set aside 0, and drops open, private and malformed records', () => {
    const base = pool({ restaurants: 1 })[0].records[0];
    expect(recordExample({ ...base, done: 'tested' }).label).toBe(1);
    expect(recordExample({ ...base, done: 'set_aside' }).label).toBe(0);
    expect(recordExample({ ...base, done: 'open' })).toBeNull();
    expect(recordExample({ ...base, done: undefined })).toBeNull();
    for (const lever of PRIVATE_LEVERS) expect(recordExample({ ...base, lever })).toBeNull();
    expect(recordExample({ ...base, lever: 'Canary Foods' })).toBeNull();
    expect(recordExample({ ...base, lever: 'labour' })).toBeNull(); // only the pooled spelling
    expect(recordExample({ ...base, kind: 'Canary Burger' })).toBeNull(); // free text
    expect(recordExample({ ...base, situation: { ...base.situation, format: 'Canary Bistro' } })).toBeNull();
    expect(recordExample({ ...base, situation: { ...base.situation, size: '1 Canary Way' } })).toBeNull();
    expect(recordExample({ ...base, est: 1234.57 })).toBeNull(); // a dollar where a share belongs
    expect(recordExample({ ...base, est: Number.NaN })).toBeNull();
    expect(recordExample(null)).toBeNull();
    expect(recordExample('Canary Bistro')).toBeNull();
  });

  it('never turns an outcome into a feature (changing it does not change the score)', () => {
    const model = trainNetworkRanker(pool().flatMap((p) => p.records.map(recordExample).filter(Boolean)));
    const rec = { ...pool({ restaurants: 1 })[0].records[0], done: 'tested' };
    const s = scoreNetwork(model, recordExample(rec));
    for (const change of [{ ending: 'reversed' }, { ending: 'open' }, { measured: { point: 0.9, lo: 0, hi: 1 } }, { heldWeeks: 99 }, { exec: 'contradicted' }, { design: 'matched' }]) {
      expect(scoreNetwork(model, recordExample({ ...rec, ...change }))).toBe(s);
    }
  });

  it('breach test: no name, email, dollar or id reaches an example or the model', () => {
    const p = pool({ restaurants: 30, groups: 6 }).map((x, i) => ({
      ...x, group: ['Zed Canaryman', 'zed@canary.test', '1 Canary Way', 'Canary Foods', 'Canary Burger', 'Canary Bistro'][i % 6],
      location: `Canary Bistro ${i}`,
      records: x.records.map((r) => ({ ...r, title: 'Cut Canary Burger prep', person: 'Zed Canaryman', dollars: 1234.57 })),
    }));
    const rows = p.flatMap((x) => x.records.map(recordExample).filter(Boolean));
    const json = JSON.stringify([rows, trainNetworkRanker(rows), RANKER_TRAINER.fit(RANKER_TRAINER.toUnits({ records: p })), evaluateNetworkRanker(p)]);
    for (const canary of ['Canary', 'canary', 'Zed', '@', '1234.57']) expect(json).not.toContain(canary);
  });

  it('a room example uses its situation and closed vocabularies only', () => {
    expect(toNetworkExample({ topic: 'labor', kind: 'cut', est: 0.01, title: 'Canary' }, { format: 'bar', size: 's2', state: 'CA' })).toEqual({ topic: 'labor', kind: 'cut', format: 'bar', size: 's2' });
    expect(toNetworkExample({ topic: 'x', kind: 'y' }, { format: 'Canary', size: 'z' })).toEqual({ topic: 'other', kind: 'other', format: null, size: null });
  });
});

describe('scoring and the lever-rate baseline', () => {
  it('scores 0.5 on a version or length mismatch', () => {
    const m = trainNetworkRanker(pool({ restaurants: 6 }).flatMap((p) => p.records.map(recordExample).filter(Boolean)));
    const ex = { topic: 'labor', kind: 'cut', format: 'bar', size: 's1', est: 0.01 };
    expect(scoreNetwork(m, ex)).not.toBe(0.5);
    expect(scoreNetwork({ ...m, version: 'ranker-1' }, ex)).toBe(0.5);
    expect(scoreNetwork({ ...m, weights: m.weights.slice(1) }, ex)).toBe(0.5);
    expect(scoreNetwork(null, ex)).toBe(0.5);
  });
  it('lever rates are Laplace-smoothed per lever and kind', () => {
    const rate = leverRateScore([{ topic: 'labor', kind: 'cut', label: 1 }, { topic: 'labor', kind: 'cut', label: 1 }, { topic: 'labor', kind: 'cut', label: 0 }]);
    expect(rate({ topic: 'labor', kind: 'cut' })).toBeCloseTo(3 / 5);
    expect(rate({ topic: 'stock', kind: 'cut' })).toBe(0.5);
  });
  it('is deterministic', () => {
    const rows = pool().flatMap((p) => p.records.map(recordExample).filter(Boolean));
    expect(JSON.stringify(trainNetworkRanker(rows))).toBe(JSON.stringify(trainNetworkRanker(rows)));
    expect(JSON.stringify(evaluateNetworkRanker(pool({ seed: 4 })))).toBe(JSON.stringify(evaluateNetworkRanker(pool({ seed: 4 }))));
  });
});

describe('the shrunk rate model', () => {
  const ex = (topic, kind, format, label) => ({ topic, kind, format, size: null, label });
  const rows = (topic, kind, format, t, n) => Array.from({ length: n }, (_, i) => ex(topic, kind, format, i < t ? 1 : 0));

  it('with no rows scores every call 0.5', () => {
    const m = trainNetworkRanker([]);
    expect(m.n).toBe(0);
    expect(scoreNetwork(m, { topic: 'labor', kind: 'cut', format: 'bar' })).toBeCloseTo(0.5, 12);
  });

  it('learns lever x format, which lever and format alone cannot express', () => {
    // Labour is tested at bars and set aside at cafes; Kitchen the other way round. Each lever, and each format, is 50% overall.
    const data = [
      ...rows('labor', 'cut', 'bar', 40, 50), ...rows('labor', 'cut', 'cafe', 10, 50),
      ...rows('kitchen', 'cut', 'bar', 10, 50), ...rows('kitchen', 'cut', 'cafe', 40, 50),
    ];
    const m = trainNetworkRanker(data);
    expect(scoreNetwork(m, ex('labor', 'cut', 'bar'))).toBeGreaterThan(scoreNetwork(m, ex('labor', 'cut', 'cafe')) + 0.3);
    expect(scoreNetwork(m, ex('kitchen', 'cut', 'cafe'))).toBeGreaterThan(scoreNetwork(m, ex('kitchen', 'cut', 'bar')) + 0.3);
    // With no format it falls back to the lever and kind rate.
    expect(scoreNetwork(m, ex('labor', 'cut', null))).toBeCloseTo(0.5, 1);
  });

  it('pulls a thin cell toward its lever rate, and a format it never saw sits at the lever rate', () => {
    const data = [...rows('labor', 'cut', 'bar', 60, 100), ...rows('labor', 'cut', 'cafe', 60, 100), ...rows('kitchen', 'cut', 'bar', 30, 100), ...rows('labor', 'cut', 'pizza', 2, 2)];
    const m = trainNetworkRanker(data);
    const lever = scoreNetwork(m, ex('labor', 'cut', null));
    const thin = scoreNetwork(m, ex('labor', 'cut', 'pizza'));
    expect(thin).toBeGreaterThan(lever);
    expect(thin).toBeLessThan(0.9); // two of two is not read as 100%
    expect(scoreNetwork(m, ex('labor', 'cut', 'quick_service'))).toBeCloseTo(lever, 12);
  });

  it('the trainer leaves a cell seen at too few restaurants or groups at its lever rate', () => {
    const unit = (i, g, format, rs) => ({ unit: `sim-r${i}`, group: `sim-g${g}`, cohort: 'x', rows: rs, simulated: true });
    const units = [];
    for (let i = 0; i < 24; i++) units.push(unit(i, i % 6, 'bar', [...rows('labor', 'cut', 'bar', 3, 5), ...rows('kitchen', 'cut', 'bar', 2, 5)]));
    // Pizza only at two restaurants of one group: below the per-cell floor.
    units.push(unit(30, 0, 'pizza', rows('labor', 'cut', 'pizza', 10, 10)), unit(31, 0, 'pizza', rows('labor', 'cut', 'pizza', 10, 10)));
    const m = RANKER_TRAINER.fit(units);
    expect(m.weights[NET_FEATURES.indexOf('topic:labor|format:pizza')]).toBe(0);
    expect(m.weights[NET_FEATURES.indexOf('topic:labor|format:bar')]).not.toBe(0);
    expect(RANKER_TRAINER.shareable(m)).toBe(true);
    // Without the floor the same rows would move the pizza cell.
    expect(trainNetworkRanker(units.flatMap((u) => u.rows)).weights[NET_FEATURES.indexOf('topic:labor|format:pizza')]).toBeGreaterThan(0);
  });
});

describe('on the realistic Simulated network (docs/MODEL_BENCHMARK.md), whole groups held out', () => {
  const run = (signal, seeds) => seeds.map((seed) => {
    const net = realisticNetwork({ seed, signal, restaurants: 80, groups: 24, parts: { series: false } });
    const ev = evaluateCandidate(RANKER_TRAINER, RANKER_TRAINER.toUnits({ records: net.records }));
    return ev.candidate.value - ev.baseline.value;
  });
  const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const seeds = [1, 2, 3, 4, 5, 6, 7, 8];

  it('orders held-out calls better than the lever rates on average, and most seeds', () => {
    const d = run('realistic', seeds);
    expect(mean(d)).toBeGreaterThan(0.01);
    expect(d.filter((x) => x > 0).length).toBeGreaterThanOrEqual(5);
  });
  it('finds nothing in the noise control', () => {
    expect(Math.abs(mean(run('none', seeds)))).toBeLessThan(0.03);
  });
});

describe('evaluateNetworkRanker (leave one restaurant out)', () => {
  it('is off below NET_MIN, with no score at all', () => {
    for (const p of [pool({ restaurants: 19, groups: 5 }), pool({ restaurants: 40, groups: 4 }), pool({ restaurants: 20, groups: 5, per: 9 })]) {
      const e = evaluateNetworkRanker(p);
      expect(e.use).toBe(false);
      expect(e.auc).toBeNull();
      expect(e.baselineAuc).toBeNull();
      expect(e.reason).toMatch(/Not enough shared calls yet/);
    }
    expect(NET_MIN).toEqual({ restaurants: 20, groups: 5, rows: 200 });
  });

  it('never fits on the held-out restaurant\'s group', () => {
    // Each group gets a format and size only its restaurants have, as a marker.
    const mark = (g) => ({ industry: 'restaurant', format: FMTS[g % 3], size: SIZE_BANDS[Math.floor(g / 3) % 4].id, state: 'CA' });
    const p = pool({ situationOf: (i) => mark(i % 10) });
    const key = (x) => `${x.format}|${x.size}`;
    const marks = Array.from({ length: 10 }, (_, g) => key(mark(g)));
    expect(new Set(marks).size).toBe(10);
    const fits = [];
    const spy = (rows) => { fits.push(new Set(rows.map(key))); return trainNetworkRanker(rows); };
    evaluateNetworkRanker(p, { fit: spy });
    expect(fits).toHaveLength(10); // one fit per group
    const left = fits.map((s) => marks.filter((m) => !s.has(m)));
    for (const l of left) expect(l).toHaveLength(1); // exactly one whole group left out of each fit
    expect(new Set(left.map((l) => l[0])).size).toBe(10); // and each group is left out once
  });

  it('a pool with a real signal beats the lever rates', () => {
    const e = evaluateNetworkRanker(pool({ seed: 2 }));
    expect(e).toMatchObject({ restaurants: 40, groups: 10, use: true, simulated: true });
    expect(e.auc).toBeGreaterThanOrEqual(e.baselineAuc + 0.05);
  });

  it('a pool of coin flips keeps the rules', () => {
    for (const seed of [1, 2, 3]) {
      const e = evaluateNetworkRanker(pool({ seed, signal: 'none' }));
      expect(e.use).toBe(false);
    }
  });

  it('a pool of coin flips in the pooled record shape (estimate only on tested calls) cannot learn the label from the estimate', () => {
    for (const seed of [1, 2, 3, 7]) {
      const p = pool({ seed, signal: 'none' });
      // The fixture has the leak's shape: every set-aside record has no estimate, every tested one has one.
      for (const r of p.flatMap((x) => x.records)) expect(r.est == null).toBe(r.done === 'set_aside');
      const e = evaluateNetworkRanker(p);
      expect(e.use).toBe(false);
      expect(e.auc).toBeLessThan(0.6);
      const units = RANKER_TRAINER.toUnits({ records: p });
      const m = RANKER_TRAINER.fit(units.slice(8));
      expect(RANKER_TRAINER.score(m, units.slice(0, 8)).value).toBeLessThan(0.6);
    }
  });
});

describe('pickNetworkRanker (the per-room gate)', () => {
  const model = trainNetworkRanker(pool({ seed: 9 }).flatMap((p) => p.records.map(recordExample).filter(Boolean)));
  const situation = { industry: 'restaurant', format: 'full_service', size: 's2', state: 'CA' };
  /** Room calls: approved when the lever is one restaurants like it test (Labour, Inventory), a flat trust so the rules cannot tell. */
  const roomRows = (n, flip = false) => Array.from({ length: n }, (_, i) => {
    const lever = ['Labour', 'Kitchen', 'Inventory', 'Purchasing'][i % 4];
    const yes = lever === 'Labour' || lever === 'Inventory';
    return { topic: TOPIC_OF[lever], kind: 'cut', trust: 0.5, netHeld: null, est: 0.01, claim: 'est', label: (yes !== flip) ? 1 : 0, at: at(i) };
  });

  it('is off under 15 answered calls', () => {
    const p = pickNetworkRanker(roomRows(10), model, situation);
    expect(p.use).toBe(false);
    expect(p.model).toBeNull();
    expect(p.report.reason).toMatch(/10 of 15/);
  });

  it('at 30 calls compares on all of them against the rules', () => {
    const p = pickNetworkRanker(roomRows(30), model, situation);
    expect(p.report.holdout).toBe(30);
    expect(p.use).toBe(true);
    expect(p.model).toBe(model);
    expect(p.report.netAuc).toBeGreaterThanOrEqual(p.report.ruleAuc + 0.05);
    expect(p.report.roomAuc).toBeNull();
  });

  it('a network that orders this room\'s calls wrongly is not used', () => {
    const p = pickNetworkRanker(roomRows(30, true), model, situation);
    expect(p.use).toBe(false);
    expect(p.model).toBeNull();
  });

  it('at 60 calls compares on the newest 30% against the room\'s own ranking too', () => {
    const rows = roomRows(60);
    const p = pickNetworkRanker(rows, model, situation, { roomReport: { modelAuc: null } });
    expect(p.report.holdout).toBe(18);
    expect(p.use).toBe(true);
    // The room's own ranking is already as good: the network must beat it by the margin, and cannot.
    const q = pickNetworkRanker(rows, model, situation, { roomReport: { modelAuc: 0.99 } });
    expect(q.use).toBe(false);
    expect(q.report.roomAuc).toBe(0.99);
  });

  it('is off with no model, a wrong version or labels all the same', () => {
    expect(pickNetworkRanker(roomRows(30), null, situation).use).toBe(false);
    expect(pickNetworkRanker(roomRows(30), { ...model, version: 'ranker-1' }, situation).use).toBe(false);
    expect(pickNetworkRanker(roomRows(30).map((r) => ({ ...r, label: 1 })), model, situation).use).toBe(false);
    expect(pickNetworkRanker(roomRows(30).map((r) => ({ ...r, at: 'not a date' })), model, situation).report.n).toBe(0);
  });
});

describe('networkRank', () => {
  const model = trainNetworkRanker(pool({ seed: 9 }).flatMap((p) => p.records.map(recordExample).filter(Boolean)));
  const situation = { format: 'full_service', size: 's2' };
  const moves = [
    { id: 'loop', topic: 'kitchen', loop: true },
    { id: 'k', topic: 'kitchen', kind: 'cut' },
    { id: 'seen', topic: 'kitchen', source: 'noticed' },
    { id: 'p', topic: 'purchasing', kind: 'cut' },
    { id: 'today', topic: 'kitchen', source: 'today' },
    { id: 'l', topic: 'labor', kind: 'cut' },
  ];
  const toEx = (m) => (m.topic ? toNetworkExample(m, situation) : null);

  it('reorders only what is not urgent, and tags it', () => {
    const out = networkRank(moves, toEx, { use: true, model });
    expect(out.map((m) => m.id)).toEqual(['loop', 'l', 'seen', 'p', 'today', 'k']);
    expect(out.filter((m) => m.networkRank).map((m) => m.id).sort()).toEqual(['k', 'l', 'p']);
    for (const id of ['loop', 'seen', 'today']) expect(out.find((m) => m.id === id)).toBe(moves.find((m) => m.id === id));
  });
  it('leaves moves untouched when not in use', () => {
    expect(networkRank(moves, toEx, { use: false, model })).toBe(moves);
    expect(networkRank(moves, toEx, { use: true, model: null })).toBe(moves);
  });
  it('is deterministic', () => {
    expect(networkRank(moves, toEx, { use: true, model })).toEqual(networkRank(moves, toEx, { use: true, model }));
  });
});

describe('networkRankerFact', () => {
  const situation = { format: 'full_service', size: 's2' };
  const model = trainNetworkRanker(pool({ seed: 9 }).flatMap((p) => p.records.map(recordExample).filter(Boolean)));
  const rows = Array.from({ length: 30 }, (_, i) => ({ topic: i % 2 ? 'labor' : 'kitchen', kind: 'cut', trust: 0.5, est: 0.01, label: i % 2, at: at(i) }));

  it('says what is in use and never claims to beat a person or a consultant', () => {
    const facts = [networkRankerFact(pickNetworkRanker(rows, model, situation).report), networkRankerFact(pickNetworkRanker(rows.slice(0, 5), model, situation).report), networkRankerFact(null)];
    expect(facts[0].say).toMatch(/order suggestions by what restaurants like yours/);
    for (const f of facts) {
      expect(f).toMatchObject({ id: 'learn:network-ranking', topic: 'track' });
      for (const k of ['label', 'text', 'say', 'todo']) expect(typeof f[k]).toBe('string');
      const all = `${f.text} ${f.say} ${f.todo}`;
      expect(all).not.toMatch(/person|consultant|people|manager|—|\$|modelled|labour/i);
    }
  });
  it('labels a Simulated model', () => {
    const f = networkRankerFact(pickNetworkRanker(rows, { ...model, simulated: true }, situation).report);
    expect(f.text).toContain('Simulated');
  });
});

describe('RANKER_TRAINER', () => {
  const units = RANKER_TRAINER.toUnits({ records: pool({ seed: 2 }) });

  it('has the section 6.1 shape, one unit per restaurant', () => {
    expect(RANKER_TRAINER).toMatchObject({ id: 'ranker', version: NET_RANKER_VERSION, metric: 'auc', better: 'higher', min: { restaurants: 20, groups: 5 } });
    expect(units).toHaveLength(40);
    expect(units[0]).toMatchObject({ group: 'org-0', simulated: true });
    expect(units[0].rows.every((r) => r.label === 0 || r.label === 1)).toBe(true);
  });

  it('a candidate fitted on some groups beats the lever rates on groups it never saw', () => {
    const train = units.filter((u) => !/^org-[01]:/.test(u.unit)), test = units.filter((u) => /^org-[01]:/.test(u.unit));
    const m = RANKER_TRAINER.fit(train);
    expect(m).toMatchObject({ restaurants: 32, groups: 8, simulated: true });
    const s = RANKER_TRAINER.score(m, test), b = RANKER_TRAINER.baseline(train, test);
    expect(b.name).toBe('lever rates');
    expect(s.value).toBeGreaterThan(b.value);
    expect(RANKER_TRAINER.score(null, test).value).toBeNull();
    expect(RANKER_TRAINER.shareable(m)).toBe(true);
  });

  it('is not shareable with an id, too few restaurants or an extra key', () => {
    const m = RANKER_TRAINER.fit(units);
    for (const bad of [{ ...m, locations: ['org-1:room-1'] }, { ...m, restaurants: 4 }, { ...m, groups: 2 }, { ...m, weights: m.weights.slice(1) }, { ...m, version: 'ranker-1' }, trainNetworkRanker(units.flatMap((u) => u.rows))]) {
      expect(RANKER_TRAINER.shareable(bad)).toBe(false);
    }
  });
});
