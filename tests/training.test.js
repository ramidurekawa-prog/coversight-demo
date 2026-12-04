import { describe, expect, it } from 'vitest';

import { casebook } from '../lib/ai/casebook.js';
import { PRIVATE_LEVERS, decisionRecords, shareable, situationOf } from '../lib/ai/record.js';
import { TRAINING_MIN, TRAINING_VERSION, exportDataset, leaks, looksPrivate, readinessSay, toExample, toJsonl, toPromptPair } from '../lib/ai/training.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';

const d = deriveRoom(SEED, 'oakland');
const records = decisionRecords(d, casebook(d, {}));
const shared = shareable(records);
/** A pool in the shape server/network.ts loadPool() returns. */
const poolOf = (groups, per, recs = shared) => Array.from({ length: groups }, (_, g) => Array.from({ length: per }, (_, l) => ({ group: `g${g}`, location: `g${g}:${l}`, situation: situationOf(d), records: recs }))).flat();
const held = shared.find((r) => r.measured);

/** Every key path in a value, so "nothing else survived" can be checked exactly. */
const paths = (x, p = '') => (x && typeof x === 'object' ? Object.entries(x).flatMap(([k, v]) => [`${p}${k}`, ...paths(v, `${p}${k}.`)]) : []);

describe('a training example', () => {
  it('is built only from the shared fields', () => {
    const e = toExample(held);
    expect(e).toEqual({
      v: TRAINING_VERSION,
      input: { situation: held.situation, lever: held.lever, kind: held.kind, month: held.month, est: held.est, design: held.design },
      output: { done: 'tested', ending: held.ending, measured: held.measured, heldWeeks: held.heldWeeks, exec: held.exec ?? 'unknown' },
    });
    expect(paths(e).sort()).toEqual([
      'input', 'input.design', 'input.est', 'input.kind', 'input.lever', 'input.month', 'input.situation',
      'input.situation.format', 'input.situation.industry', 'input.situation.size', 'input.situation.state',
      'output', 'output.done', 'output.ending', 'output.exec', 'output.heldWeeks', 'output.measured', 'output.measured.hi', 'output.measured.lo', 'output.measured.point', 'v',
    ]);
  });

  it('refuses a record carrying anything outside the shared fields', () => {
    // The room's own full records carry the call's title: none may become an example.
    expect(records.every((r) => 'title' in r)).toBe(true);
    expect(records.map(toExample).every((e) => e === null)).toBe(true);
    expect(toExample({ ...held, title: 'Pull Thursday prep start back to 8:00' })).toBeNull();
    expect(toExample({ ...held, room: 'oakland' })).toBeNull();
    expect(toExample({ ...held, situation: { ...held.situation, city: 'Oakland' } })).toBeNull();
    expect(toExample({ ...held, measured: { ...held.measured, dollars: 112 } })).toBeNull();
    expect(toExample(null)).toBeNull();
  });

  it('refuses a value that is not a standard word or a share', () => {
    expect(toExample({ ...held, kind: 'Pull Thursday prep' })).toBeNull();
    expect(toExample({ ...held, est: 130 })).toBeNull();
    expect(toExample({ ...held, measured: { point: 112, lo: 90, hi: 130 } })).toBeNull();
    expect(toExample({ ...held, situation: { ...held.situation, state: 'Oakland' } })).toBeNull();
    expect(toExample({ ...held, month: '2026-06-14' })).toBeNull();
    expect(toExample({ ...held, v: 'record-0' })).toBeNull();
  });

  it('never takes a price lever', () => {
    for (const lever of PRIVATE_LEVERS) expect(toExample({ ...held, lever })).toBeNull();
    const priced = poolOf(2, 2, [...shared, ...PRIVATE_LEVERS.map((lever) => ({ ...held, lever }))]);
    const ds = exportDataset(priced);
    expect(ds.examples.some((e) => PRIVATE_LEVERS.includes(e.input.lever))).toBe(false);
    expect(Object.keys(ds.counts.byLever).some((l) => PRIVATE_LEVERS.includes(l))).toBe(false);
    expect(ds.dropped).toBe(4 * PRIVATE_LEVERS.length);
  });
});

describe('the prompt pair', () => {
  /** The numbers an example holds: its month, size band, weeks, and each share as a percentage. */
  const numbersOf = (e) => {
    const shares = [e.input.est, e.output.measured?.point, e.output.measured?.lo, e.output.measured?.hi].filter(Number.isFinite).map((x) => (Math.round(x * 1e4) / 100).toFixed(2));
    const plain = `${e.input.month || ''} ${e.input.situation.size || ''} ${e.output.heldWeeks}`.match(/\d+/g) || [];
    return new Set([...shares, ...plain]);
  };

  it('says the situation and the call, then what happened, with no number the example lacks', () => {
    for (const r of shared) {
      const e = toExample(r);
      const pair = toPromptPair(e);
      expect(pair.prompt).toContain('Situation:');
      expect(pair.prompt).toContain('Call:');
      expect(pair.completion.length).toBeGreaterThan(0);
      const allowed = numbersOf(e);
      for (const n of `${pair.prompt} ${pair.completion}`.match(/\d+(\.\d+)?/g) || []) expect(allowed.has(n), `${n} in ${JSON.stringify(pair)}`).toBe(true);
    }
  });

  it('writes a share as a percentage of weekly sales and keeps the outcome out of the prompt', () => {
    const pair = toPromptPair(toExample(held));
    const pct = (x) => `${(Math.round(x * 1e4) / 100).toFixed(2)}%`;
    expect(pair.prompt).toContain(`Estimated: ${pct(held.est)} of weekly sales.`);
    expect(pair.completion).toContain(`Measured: ${pct(held.measured.point)} of weekly sales`);
    expect(pair.completion).toContain(`Held for ${held.heldWeeks} weeks.`);
    expect(pair.prompt).not.toContain('Held up');
    expect(pair.prompt).not.toMatch(/Labour/);
    expect(`${pair.prompt}${pair.completion}`).not.toMatch(/\$|—/);
  });

  it('says a set-aside call was not tested, and a bad example gives nothing', () => {
    const aside = toExample({ ...held, done: 'set_aside', ending: null, est: null, measured: null, design: null, heldWeeks: 0 });
    const pair = toPromptPair(aside);
    expect(pair.prompt).toContain('Estimated: no estimate.');
    expect(pair.completion).toBe('It was set aside and not tested.');
    expect(toPromptPair(null)).toBeNull();
  });
});

describe('the dataset', () => {
  it('exports the sample room’s records cleanly', () => {
    const ds = exportDataset(poolOf(1, 1));
    expect(ds).toMatchObject({ version: TRAINING_VERSION, generatedFor: 'fine-tuning', dropped: 0 });
    expect(ds.examples).toHaveLength(shared.length);
    expect(ds.examples.length).toBeGreaterThan(0);
    expect(leaks(ds)).toEqual([]);
    const text = JSON.stringify(ds);
    for (const word of ['Oakland', 'oakland', 'Rosewood', 'Telegraph', 'Marcus', 'Maria', 'Thursday', 'g0']) expect(text).not.toContain(word);
    for (const e of ds.examples) for (const s of Object.values(toPromptPair(e))) expect(s).not.toMatch(/Oakland|Rosewood|@|\$/);
  });

  it('counts records, measured results, restaurants and groups from the pool', () => {
    const ds = exportDataset(poolOf(3, 2));
    const outcomes = shared.filter((r) => Number.isFinite(r.measured?.point)).length;
    expect(ds.counts).toMatchObject({ records: shared.length * 6, outcomes: outcomes * 6, locations: 6, groups: 3 });
    expect(Object.values(ds.counts.byLever).reduce((s, l) => s + l.records, 0)).toBe(ds.counts.records);
    expect(Object.values(ds.counts.byLever).reduce((s, l) => s + l.outcomes, 0)).toBe(ds.counts.outcomes);
    expect(ds.counts.byLever[held.lever].outcomes).toBeGreaterThan(0);
  });

  it('is not ready on a small pool, and says how far', () => {
    const ds = exportDataset(poolOf(5, 4));
    expect(ds.ready).toBe(false);
    expect(ds.need).toEqual({ outcomes: TRAINING_MIN.outcomes, more: TRAINING_MIN.outcomes - ds.counts.outcomes });
    expect(readinessSay(ds.counts)).toBe(`A Coversight model needs about 10,000 measured results to train on. The network has ${ds.counts.outcomes}.`);
    expect(readinessSay(null)).toContain('The network has 0.');
    const empty = exportDataset([]);
    expect(empty).toMatchObject({ examples: [], ready: false, counts: { records: 0, outcomes: 0, locations: 0, groups: 0, byLever: {} } });
    expect(exportDataset(undefined).examples).toEqual([]);
  });

  it('is ready only at the floor of measured results', () => {
    const one = [held];
    const rooms = (n) => Array.from({ length: n }, (_, i) => ({ group: `g${i % 50}`, location: `g${i % 50}:${i}`, situation: held.situation, records: one }));
    expect(exportDataset(rooms(TRAINING_MIN.outcomes - 1)).ready).toBe(false);
    const full = exportDataset(rooms(TRAINING_MIN.outcomes));
    expect(full.ready).toBe(true);
    expect(full.need.more).toBe(0);
    expect(readinessSay(full.counts)).toContain('The network has 10,000.');
  });

  it('writes one JSON object per line', () => {
    const ds = exportDataset(poolOf(2, 1));
    const lines = toJsonl(ds.examples).split('\n');
    expect(lines).toHaveLength(ds.examples.length);
    expect(lines.map((l) => JSON.parse(l))).toEqual(ds.examples);
    expect(toJsonl([])).toBe('');
  });
});

describe('the leak check', () => {
  const clean = () => structuredClone(exportDataset(poolOf(2, 2)));

  it('catches a planted title, email and dollar string', () => {
    const ds = clean();
    ds.examples[0].title = 'Pull Thursday prep start back to 8:00';
    ds.examples[1].input.kind = 'maria@rosewood.example';
    ds.examples[2].output.ending = 'saved $112 a week';
    const found = leaks(ds);
    expect(found).toHaveLength(3);
    expect(found[0]).toMatchObject({ at: 'examples[0].title', problem: expect.stringContaining('outside the allowed set') });
    expect(found[1]).toMatchObject({ at: 'examples[1].input.kind', problem: expect.stringContaining('an email') });
    expect(found[2]).toMatchObject({ at: 'examples[2].output.ending', problem: expect.stringContaining('a dollar figure') });
  });

  it('catches a room id, a name, a dollar amount in a share field and a price lever', () => {
    const ds = clean();
    ds.examples[0].input.situation.state = 'org_9f2:oakland';
    ds.examples[1].input.situation.format = 'Rosewood';
    ds.examples[2].input.est = 130;
    ds.examples[3].input.lever = 'Menu';
    ds.examples[0].input.location = 'g0:1';
    ds.counts.byLever.Menu = { records: 1, outcomes: 0 };
    ds.pool = [];
    const at = Object.fromEntries(leaks(ds).map((l) => [l.at, l.problem]));
    expect(at['examples[0].input.situation.state']).toContain('a room id');
    expect(at['examples[1].input.situation.format']).toContain('a name');
    expect(at['examples[2].input.est']).toContain('a dollar figure');
    expect(at['examples[3].input.lever']).toBeTruthy();
    expect(at['examples[0].input.location']).toContain('a room id');
    expect(at['counts.byLever.Menu']).toBe('a price-setting lever');
    expect(at.pool).toBeTruthy();
  });

  it('reads free text for what it gives away', () => {
    expect(looksPrivate('maria@rosewood.example')).toBe('an email');
    expect(looksPrivate('$1,240')).toBe('a dollar figure');
    expect(looksPrivate('about 3k')).toBe('a dollar figure');
    expect(looksPrivate('walnut-creek')).toBe('a room id');
    expect(looksPrivate('Marcus')).toBe('a name');
    expect(looksPrivate('cut')).toBeNull();
  });

  it('takes a bare list of examples, and says so when there is none', () => {
    expect(leaks(exportDataset(poolOf(1, 1)).examples)).toEqual([]);
    expect(leaks({})).toEqual([{ at: 'examples', problem: 'no list of examples' }]);
    expect(leaks([null])).toEqual([{ at: 'examples[0]', problem: 'not an example' }]);
  });
});
