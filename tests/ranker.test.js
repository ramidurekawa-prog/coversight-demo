import { describe, expect, it } from 'vitest';

import { CONSULTANTS } from '../lib/ai/casebook.js';
import { rankMoves } from '../lib/ai/learn.js';
import {
  FEATURES, HOLDOUT_MIN, MARGIN, RANKER_KINDS, RANKER_TOPICS, RANKER_VERSION, TRAIN_MIN,
  auc, evaluateRanker, featurize, learnedRank, pickRanker, rankerFact, ruleScore, scoreWith, trainRanker,
} from '../lib/ai/ranker.js';
import { moveKind } from '../lib/ai/record.js';

/** A seeded generator, so every synthetic record is the same on every run. */
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const TOPICS = CONSULTANTS.map((k) => k.topic);
const at = (i) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString();

/** `label(e, r)` decides the ending; everything else is drawn the same way. */
function synth(n, seed, label) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const e = {
      topic: TOPICS[Math.floor(r() * TOPICS.length)], kind: RANKER_KINDS[Math.floor(r() * RANKER_KINDS.length)],
      trust: r(), netHeld: r() < 0.3 ? null : r(), est: r() < 0.2 ? null : r() * 0.04, claim: r() < 0.5 ? 'est' : 'mod',
      weekday: i % 7, at: at(i),
    };
    return { ...e, label: label(e, r) };
  });
}
/** Approval truly follows what similar restaurants saw, which the rules (trust only) cannot see. */
const signal = (n, seed = 11) => synth(n, seed, (e, r) => ((e.netHeld ?? 0.5) + (r() - 0.5) * 0.2 > 0.5 ? 1 : 0));
const noise = (n, seed = 5) => synth(n, seed, (_e, r) => (r() < 0.5 ? 1 : 0));

const moves = [
  { id: 'loop', topic: 'labor', loop: true },
  { id: 'a', topic: 'labor', netHeld: 0.1 },
  { id: 'seen', topic: 'comps', source: 'noticed' },
  { id: 'b', topic: 'stock', netHeld: 0.95 },
  { id: 'today', topic: 'today', source: 'today' },
  { id: 'c', topic: 'kitchen', netHeld: 0.5 },
];
const toExample = (m) => ({ topic: m.topic, kind: 'cut', trust: 0.5, netHeld: m.netHeld ?? null, est: 0.01, claim: 'est' });

describe('the features', () => {
  it('are a fixed-length row whatever the example holds', () => {
    expect(FEATURES).toHaveLength(RANKER_TOPICS.length + RANKER_KINDS.length + 7);
    for (const e of [{}, null, { topic: 'nowhere', kind: '???', est: 99, trust: 7, claim: 'Bookable' }, signal(1)[0]]) {
      const x = featurize(e);
      expect(x).toHaveLength(FEATURES.length);
      expect(x.every(Number.isFinite)).toBe(true);
      expect(x.at(-1)).toBe(1);
    }
    const odd = featurize({ topic: 'nowhere', kind: '???', est: 99, trust: 7, claim: 'Bookable' });
    expect(odd[FEATURES.indexOf('topic:other')]).toBe(1);
    expect(odd[FEATURES.indexOf('kind:other')]).toBe(1);
    expect(odd[FEATURES.indexOf('est')]).toBe(1);
    expect(odd[FEATURES.indexOf('trust')]).toBe(1);
    expect(odd[FEATURES.indexOf('claim')]).toBe(1);
    const bare = featurize({});
    expect(bare[FEATURES.indexOf('netHeld:missing')]).toBe(1);
    expect(bare[FEATURES.indexOf('est:missing')]).toBe(1);
  });

  it('cover every consultant’s area and every kind of move the record knows', () => {
    for (const k of CONSULTANTS) expect(RANKER_TOPICS).toContain(k.topic);
    for (const t of ['Add a server Friday', 'Trim one cook', 'Move the start to 4', 'Lower the par', 'Raise the price', 'New comp limit', 'Something else']) expect(RANKER_KINDS).toContain(moveKind(t));
  });

  it('order claims by strength', () => {
    const c = (claim) => featurize({ claim })[FEATURES.indexOf('claim')];
    expect(c('none')).toBeLessThan(c('est'));
    expect(c('est')).toBeLessThan(c('mod'));
    expect(c('mod')).toBeLessThan(c('causal'));
    expect(c('causal')).toBeLessThan(c('book'));
  });
});

describe('auc', () => {
  it('is 1 for a perfect order, 0.5 for ties and null with one kind of label', () => {
    expect(auc([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1])).toBe(1);
    expect(auc([0.9, 0.8, 0.2, 0.1], [0, 0, 1, 1])).toBe(0);
    expect(auc([0.5, 0.5, 0.5, 0.5], [0, 1, 0, 1])).toBe(0.5);
    expect(auc([0.1, 0.2], [1, 1])).toBeNull();
  });
});

describe('the rules’ baseline', () => {
  it('scores by trust, the same order rankMoves gives', () => {
    expect(ruleScore({ trust: 0.9 })).toBeGreaterThan(ruleScore({ trust: 0.5 }));
    expect(ruleScore({ trust: 0.5 })).toBeGreaterThan(ruleScore({ trust: 0.1 }));
    expect(ruleScore({})).toBe(0.5);
    const ranked = rankMoves([{ id: 'passed', topic: 'stock' }, { id: 'plain', topic: 'seats' }, { id: 'proven', topic: 'labor' }], { labor: { worked: 1, week: 100 }, stock: { skipped: 2 } });
    expect(ranked.map((m) => m.id)).toEqual(['proven', 'plain', 'passed']);
  });
});

describe('too little to learn from', () => {
  const few = signal(12);
  it('does not use the model and says how far there is to go', () => {
    const report = evaluateRanker(few);
    expect(report).toMatchObject({ n: 12, use: false, modelAuc: null, ruleAuc: null });
    expect(report.reason).toBe(`Not enough answered calls yet: 12 of ${TRAIN_MIN + HOLDOUT_MIN}.`);
    expect(evaluateRanker(signal(TRAIN_MIN + HOLDOUT_MIN - 1)).use).toBe(false);
    expect(evaluateRanker([]).n).toBe(0);
    expect(evaluateRanker(undefined).use).toBe(false);
  });
  it('leaves the moves untouched', () => {
    const pick = pickRanker(few);
    expect(pick).toMatchObject({ use: false, model: null });
    expect(learnedRank(moves, toExample, pick)).toBe(moves);
  });
  it('does not count calls nobody has answered', () => {
    expect(evaluateRanker([...few, { ...few[0], label: null }, { ...few[0], at: 'never' }]).n).toBe(12);
  });
  it('keeps the rules when the calls it would check on all ended the same way', () => {
    const report = evaluateRanker(signal(100).map((e, i) => (i >= 70 ? { ...e, label: 1 } : e)));
    expect(report.use).toBe(false);
    expect(report.reason).toMatch(/all ended the same way/);
  });
});

describe('a record where something truly predicts approval', () => {
  const examples = signal(200);
  const pick = pickRanker(examples);
  it('beats the rules on calls it never saw, and is used', () => {
    const report = evaluateRanker(examples);
    expect(report).toMatchObject({ n: 200, train: 140, holdout: 60, use: true });
    expect(report.modelAuc).toBeGreaterThanOrEqual(report.ruleAuc + MARGIN);
    expect(report.modelAuc).toBeGreaterThan(0.8);
    expect(report.reason).toBe('The learned ranking beat the rules on 60 calls it had not seen.');
    expect(pick.use).toBe(true);
    expect(pick.model).toMatchObject({ version: RANKER_VERSION, n: 140 });
    expect(pick.report).toEqual(report);
  });
  it('is fitted on the earlier calls only, whatever order they arrive in', () => {
    expect(evaluateRanker([...examples].reverse())).toEqual(evaluateRanker(examples));
    expect(pick.model).toEqual(trainRanker(examples.slice(0, 140)));
  });
  it('trains the same model every time, and the model alone reproduces its scores', () => {
    const a = trainRanker(examples);
    expect(trainRanker(examples)).toEqual(a);
    expect(a.weights).toHaveLength(FEATURES.length);
    expect(a.weights.every(Number.isFinite)).toBe(true);
    const copy = JSON.parse(JSON.stringify(a));
    for (const e of examples.slice(0, 10)) {
      const p = scoreWith(copy, e);
      expect(p).toBe(scoreWith(a, e));
      expect(p).toBeGreaterThan(0);
      expect(p).toBeLessThan(1);
    }
    expect(scoreWith(null, examples[0])).toBe(0.5);
    expect(scoreWith({ ...a, version: 'ranker-0' }, examples[0])).toBe(0.5);
  });
  it('reorders suggestions by score and never moves anything urgent', () => {
    const out = learnedRank(moves, toExample, pick);
    expect(out.map((m) => m.id)).toEqual(['loop', 'b', 'seen', 'c', 'today', 'a']);
    expect(out[0]).toBe(moves[0]);
    expect(out[2]).toBe(moves[2]);
    expect(out[4]).toBe(moves[4]);
    expect(out.filter((m) => m.learnedRank).map((m) => m.id)).toEqual(['b', 'c', 'a']);
    expect(moves.some((m) => m.learnedRank)).toBe(false);
    expect(learnedRank(moves, toExample, pick)).toEqual(out);
  });
  it('leaves a move it cannot describe where it was', () => {
    const out = learnedRank(moves, (m) => (m.id === 'c' ? null : toExample(m)), pick);
    expect(out.map((m) => m.id)).toEqual(['loop', 'b', 'seen', 'a', 'today', 'c']);
    expect(out[5]).toBe(moves[5]);
  });
});

describe('a record that is only noise', () => {
  it('keeps the rules', () => {
    const examples = noise(200);
    const report = evaluateRanker(examples);
    expect(report.use).toBe(false);
    expect(report.reason).toBe('The learned ranking did no better than the rules on the last 60 calls, so the rules stay.');
    const pick = pickRanker(examples);
    expect(pick.model).toBeNull();
    expect(learnedRank(moves, toExample, pick)).toBe(moves);
  });
  it('rarely lets noise through across many records', () => {
    const used = Array.from({ length: 40 }, (_, s) => evaluateRanker(noise(s % 2 ? 300 : 60, 100 + s)).use).filter(Boolean).length;
    expect(used).toBeLessThanOrEqual(4);
  });
});

describe('the fact Sous answers from', () => {
  const plain = (f) => `${f.text} ${f.say} ${f.todo}`;
  it('says the rules are in use, and why, until the model earns it', () => {
    const f = rankerFact(evaluateRanker(signal(12)));
    expect(f).toMatchObject({ id: 'learn:ranking', topic: 'track', label: 'Learned ranking', go: 'consultants' });
    expect(f.text).toMatch(/simple rules/);
    expect(f.text).toContain('Not enough answered calls yet: 12 of 55.');
    expect(f.say).toMatch(/12 of the 55/);
    expect(f.todo).toBeTruthy();
    expect(rankerFact(evaluateRanker(noise(200))).say).toMatch(/simple rules/);
    expect(rankerFact(undefined).text).toMatch(/0 of 55/);
  });
  it('says the learned ranking is in use only when it is, with the figures from the report', () => {
    const report = evaluateRanker(signal(200));
    const f = rankerFact(report);
    expect(f.text).toContain(report.reason);
    expect(f.text).toContain(`${Math.round(report.modelAuc * 100)}%`);
    expect(f.text).toContain(`${Math.round(report.ruleAuc * 100)}%`);
    expect(f.say).toMatch(/60 calls/);
  });
  it('never claims to beat a person or a consultant, and keeps to plain copy', () => {
    for (const r of [evaluateRanker(signal(12)), evaluateRanker(noise(200)), evaluateRanker(signal(200)), undefined]) {
      const t = plain(rankerFact(r));
      expect(t).not.toMatch(/consultant|manager|owner|people|person|human|\bGM\b/i);
      expect(t).not.toMatch(/[—–]/);
      expect(t).not.toMatch(/\$/);
    }
  });
});
