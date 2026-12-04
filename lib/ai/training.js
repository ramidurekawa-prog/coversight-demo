/**
 * The training export: decision records as a clean dataset, so a Coversight
 * model can be fine-tuned the day there is enough real data.
 *
 * Today Coversight learns by memory (lib/ai/learn.js, lib/ai/casebook.js) and
 * nothing is retrained. This module only gets the data ready: it turns the
 * shared pool (server/network.ts `loadPool()`: real groups whose owner said
 * yes, in the `shareable()` form of lib/ai/record.js) into examples of
 * "this situation, this call -> what happened", and says how far the pool is
 * from being worth training on.
 *
 * Honesty rules (docs/NETWORK.md):
 *  - An example is built ONLY from the fields `shareable()` allows, and each
 *    value must be one of the standard words or a share of weekly sales. A
 *    record carrying anything else (a title, a name, a dollar figure, an id)
 *    is refused whole, never trimmed: something upstream went wrong.
 *  - A price-setting lever (`PRIVATE_LEVERS`) never becomes an example.
 *  - No group, room or location id is kept on an example. They are counted,
 *    then dropped.
 *  - `leaks()` re-checks a finished dataset and must come back empty before
 *    anything is written out.
 *  - Money stays a share of weekly sales. Nothing here is a dollar, and
 *    nothing here is any one room's result to book.
 *
 * Pure. Nothing here invents a figure: every number in an example, a prompt
 * or a count comes from the records it was given.
 */
import { CONSULTANTS, endingOf } from './casebook.js';
import { FORMATS, PRIVATE_LEVERS, RECORD_VERSION, SIZE_BANDS } from './record.js';

export const TRAINING_VERSION = 'training-1';

/**
 * Measured results the pool needs before training is worth doing. Below this,
 * fine-tuning a language model is not worth doing: it would learn a handful of
 * restaurants by heart. The export still runs, so readiness can be shown.
 */
export const TRAINING_MIN = { outcomes: 10000 };

/** The fields a shared record may carry (the same list as record.js `shareable()`), and a situation's. */
const RECORD_KEYS = ['v', 'lever', 'kind', 'situation', 'month', 'done', 'ending', 'est', 'measured', 'design', 'heldWeeks', 'exec'];
/** Whether the change was made (record.js EXEC_STATES). A record from before the field has none. */
const EXECS = ['confirmed', 'not_seen', 'contradicted', 'waiting', 'unknown'];
const SITUATION_KEYS = ['industry', 'format', 'size', 'state'];
const MEASURED_KEYS = ['point', 'lo', 'hi'];

/** The standard words each field may hold. Anything else is not a shared value. */
const LEVERS = CONSULTANTS.map((c) => c.lever).filter((l) => !PRIVATE_LEVERS.includes(l));
const KINDS = ['add', 'cut', 'move', 'par', 'price', 'policy', 'other'];
const DONE = ['tested', 'set_aside'];
const ENDINGS = ['verified', 'limited', 'directional', 'reversed', 'inconclusive', 'open'];
const DESIGNS = ['matched', 'before_after'];
const SIZES = SIZE_BANDS.map((b) => b.id);

const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const onlyKeys = (o, allowed) => Object.keys(o).every((k) => allowed.includes(k));
const orNull = (x, ok) => x == null || ok(x);
/** A share of weekly sales. More than the whole week's sales is not a share: it is a dollar figure in the wrong field. */
const isShare = (x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 1;
const isMonth = (x) => typeof x === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(x);
const isState = (x) => typeof x === 'string' && /^[A-Z]{2}$/.test(x);
const isWeeks = (x) => Number.isInteger(x) && x >= 0 && x < 1000;

/** Why a record cannot be an example, or null when it can. */
function refusal(r) {
  if (!isObj(r)) return 'not a record';
  if (!onlyKeys(r, RECORD_KEYS)) return 'a field outside the shared set';
  if (r.v !== RECORD_VERSION) return 'an unknown record version';
  if (PRIVATE_LEVERS.includes(r.lever)) return 'a price-setting lever';
  if (!LEVERS.includes(r.lever)) return 'an unknown lever';
  if (!KINDS.includes(r.kind)) return 'an unknown kind of move';
  if (!DONE.includes(r.done)) return 'an unknown "done"';
  if (!isObj(r.situation) || !onlyKeys(r.situation, SITUATION_KEYS)) return 'a situation outside the shared set';
  const s = r.situation;
  if (!orNull(s.industry, (x) => x === 'restaurant') || !orNull(s.format, (x) => typeof x === 'string' && Object.hasOwn(FORMATS, x)) || !orNull(s.size, (x) => SIZES.includes(x)) || !orNull(s.state, isState)) return 'a situation value that is not a standard word';
  if (!orNull(r.month, isMonth)) return 'a month that is not a year and month';
  if (!orNull(r.ending, (x) => ENDINGS.includes(x))) return 'an unknown ending';
  if (!orNull(r.design, (x) => DESIGNS.includes(x))) return 'an unknown design';
  if (!orNull(r.est, isShare)) return 'an estimate that is not a share of weekly sales';
  if (r.measured != null && (!isObj(r.measured) || !onlyKeys(r.measured, MEASURED_KEYS) || !MEASURED_KEYS.every((k) => orNull(r.measured[k], isShare)))) return 'a result that is not a share of weekly sales';
  if (!orNull(r.heldWeeks, isWeeks)) return 'weeks held that is not a count';
  if (!orNull(r.exec, (x) => EXECS.includes(x))) return 'an unknown "exec"';
  return null;
}

/**
 * One training example from one shared record: what was known when the call
 * was made (`input`) and what happened (`output`). Returns null for anything
 * that is not exactly a shared record (defence in depth: `shareable()` should
 * already have removed it).
 * @param {any} record one record from shareable()
 */
export function toExample(record) {
  if (refusal(record)) return null;
  const s = record.situation;
  const m = record.measured;
  return {
    v: TRAINING_VERSION,
    input: {
      situation: { industry: s.industry ?? null, format: s.format ?? null, size: s.size ?? null, state: s.state ?? null },
      lever: record.lever, kind: record.kind, month: record.month ?? null, est: record.est ?? null, design: record.design ?? null,
    },
    output: {
      done: record.done, ending: record.ending ?? null,
      measured: m ? { point: m.point ?? null, lo: m.lo ?? null, hi: m.hi ?? null } : null,
      heldWeeks: record.heldWeeks ?? 0, exec: record.exec ?? 'unknown',
    },
  };
}

/** A share as a percentage to two places, which is exact for a share kept to four (0.0031 -> "0.31%"). */
const pct = (x) => `${(Math.round(x * 1e4) / 100).toFixed(2)}%`;
const AREA = Object.fromEntries(CONSULTANTS.map((c) => [c.lever, c.area]));
const KIND_WORDS = {
  add: 'add hours, people or stock', cut: 'cut something back', move: 'move when something happens', par: 'change a prep or order amount',
  price: 'change a price paid', policy: 'change a rule', other: 'make a change',
};
const DESIGN_WORDS = { matched: 'against matched services that did not change', before_after: 'before and after only' };
const DONE_WORDS = { tested: 'It was tested.', set_aside: 'It was set aside and not tested.' };

/**
 * An example as plain text for fine-tuning: the situation and the call in
 * words, then what happened. Every number in the text is in the example (a
 * share is written as a percentage of weekly sales). Null for a bad example.
 * @param {any} example from toExample()
 */
export function toPromptPair(example) {
  const i = example?.input;
  const o = example?.output;
  if (!isObj(i) || !isObj(o) || !isObj(i.situation)) return null;
  const s = i.situation;
  const place = [
    s.format && FORMATS[s.format] ? FORMATS[s.format] : 'Restaurant',
    s.size ? `size band ${s.size}` : null,
    s.state ? `state ${s.state}` : null,
    i.month ? `month ${i.month}` : null,
  ].filter(Boolean).join(', ');
  const prompt = [
    `Situation: ${place}.`,
    `Call: ${KIND_WORDS[i.kind] || KIND_WORDS.other}, in ${AREA[i.lever] || 'operations'}.`,
    Number.isFinite(i.est) ? `Estimated: ${pct(i.est)} of weekly sales.` : 'Estimated: no estimate.',
    i.design ? `Measured ${DESIGN_WORDS[i.design] || 'by a test'}.` : null,
    'What happened?',
  ].filter(Boolean).join('\n');
  const m = o.measured;
  const range = m && Number.isFinite(m.lo) && Number.isFinite(m.hi) ? `, likely between ${pct(m.lo)} and ${pct(m.hi)}` : '';
  const completion = [
    DONE_WORDS[o.done] || 'Nothing was recorded.',
    o.done === 'tested' ? (o.ending === 'open' || !o.ending ? 'The test is still open.' : `Ending: ${endingOf(o.ending).label}.`) : null,
    m && Number.isFinite(m.point) ? `Measured: ${pct(m.point)} of weekly sales${range}.` : (o.done === 'tested' ? 'No measured result.' : null),
    o.heldWeeks > 0 ? `Held for ${o.heldWeeks} ${o.heldWeeks === 1 ? 'week' : 'weeks'}.` : null,
  ].filter(Boolean).join(' ');
  return { prompt, completion };
}

/** Whether an example carries a measured result (the thing a model would learn to predict). */
const hasOutcome = (e) => Number.isFinite(e?.output?.measured?.point);

/**
 * The dataset for the whole pool.
 * @param {{ group: string, location: string, situation: any, records: any[] }[]} pool what server/network.ts loadPool() returns
 * @returns {{ version: string, generatedFor: 'fine-tuning', examples: any[], counts: { records: number, outcomes: number, locations: number, groups: number, byLever: Record<string, { records: number, outcomes: number }> }, ready: boolean, need: { outcomes: number, more: number }, dropped: number }}
 */
export function exportDataset(pool) {
  const rows = (Array.isArray(pool) ? pool : []).filter((p) => p && p.group && p.location);
  const examples = [];
  const byLever = {};
  let dropped = 0;
  for (const p of rows) {
    for (const r of Array.isArray(p.records) ? p.records : []) {
      const e = toExample(r);
      if (!e) { dropped += 1; continue; }
      examples.push(e);
      const l = (byLever[e.input.lever] ||= { records: 0, outcomes: 0 });
      l.records += 1;
      if (hasOutcome(e)) l.outcomes += 1;
    }
  }
  const outcomes = examples.filter(hasOutcome).length;
  return {
    version: TRAINING_VERSION, generatedFor: 'fine-tuning', examples,
    counts: { records: examples.length, outcomes, locations: new Set(rows.map((p) => p.location)).size, groups: new Set(rows.map((p) => p.group)).size, byLever },
    ready: outcomes >= TRAINING_MIN.outcomes,
    need: { outcomes: TRAINING_MIN.outcomes, more: Math.max(0, TRAINING_MIN.outcomes - outcomes) },
    // Records refused by toExample(). Anything above zero means the pool holds something it should not.
    dropped,
  };
}

/** Examples as JSONL: one JSON object per line, no trailing newline. */
export function toJsonl(examples) {
  return (Array.isArray(examples) ? examples : []).map((e) => JSON.stringify(e)).join('\n');
}

const count = (n) => (Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0).toLocaleString('en-US');

/** Where training stands, in one plain sentence pair. */
export function readinessSay(counts) {
  return `A Coversight model needs about ${count(TRAINING_MIN.outcomes)} measured results to train on. The network has ${count(counts?.outcomes)}.`;
}

/** What a string that should not be here looks like. Order matters: the first match names the problem. */
const LOOKS = [
  ['an email', /[^\s@]+@[^\s@]+\.[^\s@]+/],
  ['a dollar figure', /\$\s?\d|\b\d[\d,.]*\s?(dollars?|usd|bucks)\b|\b\d[\d,.]*k\b/i],
  ['a room id', /[\w-]+:[\w-]+|\b[0-9a-f]{8}-[0-9a-f]{4}-|\b(org|room|loc|user|chan|cmsg)_[\w-]+|\b[a-z]+(-[a-z0-9]+)+\b/i],
  ['a name', /[A-Z][a-z]+|\s/],
];

/**
 * What a piece of free text gives away, if anything: 'an email', 'a dollar
 * figure', 'a room id', 'a name', or null. For checking text (a prompt pair,
 * a file line) that is not a standard word.
 */
export function looksPrivate(text) {
  const s = String(text ?? '');
  return (LOOKS.find(([, re]) => re.test(s)) || [null])[0];
}

/** The standard word each string field of an example may hold. */
const WORD = {
  'v': (x) => x === TRAINING_VERSION,
  'input.lever': (x) => LEVERS.includes(x),
  'input.kind': (x) => KINDS.includes(x),
  'input.month': isMonth,
  'input.design': (x) => DESIGNS.includes(x),
  'input.situation.industry': (x) => x === 'restaurant',
  'input.situation.format': (x) => Object.hasOwn(FORMATS, x),
  'input.situation.size': (x) => SIZES.includes(x),
  'input.situation.state': isState,
  'output.done': (x) => DONE.includes(x),
  'output.ending': (x) => ENDINGS.includes(x),
  'output.exec': (x) => EXECS.includes(x),
};
const SHARES = ['input.est', 'output.measured.point', 'output.measured.lo', 'output.measured.hi'];
const SHAPE = {
  '': ['v', 'input', 'output'],
  'input': ['situation', 'lever', 'kind', 'month', 'est', 'design'],
  'input.situation': SITUATION_KEYS,
  'output': ['done', 'ending', 'measured', 'heldWeeks', 'exec'],
  'output.measured': MEASURED_KEYS,
};
const DATASET_KEYS = ['version', 'generatedFor', 'examples', 'counts', 'ready', 'need', 'dropped'];
const COUNT_KEYS = ['records', 'outcomes', 'locations', 'groups', 'byLever'];

/** Problems in one example, each as { at, problem }. */
function exampleLeaks(e, at) {
  const out = [];
  const walk = (node, path) => {
    if (node === null || node === undefined) return;
    const where = `${at}${path ? `.${path}` : ''}`;
    if (isObj(node)) {
      const allowed = SHAPE[path];
      for (const [k, v] of Object.entries(node)) {
        if (!allowed || !allowed.includes(k)) {
          const text = typeof v === 'string' ? v : JSON.stringify(v ?? null);
          out.push({ at: `${where}.${k}`.replace(/^\./, ''), problem: `a field outside the allowed set${looksPrivate(text) ? ` (looks like ${looksPrivate(text)})` : ''}` });
          continue;
        }
        walk(v, path ? `${path}.${k}` : k);
      }
      return;
    }
    if (typeof node === 'string') {
      if (!(WORD[path] && WORD[path](node))) out.push({ at: where, problem: `not a standard word (looks like ${looksPrivate(node) || 'free text'})` });
      return;
    }
    if (typeof node === 'number') {
      if (SHARES.includes(path) ? !isShare(node) : !(path === 'output.heldWeeks' && isWeeks(node))) out.push({ at: where, problem: SHARES.includes(path) ? 'not a share of weekly sales (looks like a dollar figure)' : 'a number that should not be here' });
      return;
    }
    out.push({ at: where, problem: 'a value that should not be here' });
  };
  if (!isObj(e)) return [{ at, problem: 'not an example' }];
  walk(e, '');
  if (isObj(e.input) && PRIVATE_LEVERS.includes(e.input.lever)) out.push({ at: `${at}.input.lever`, problem: 'a price-setting lever' });
  return out;
}

/**
 * Everything in a dataset that should not be there: a key outside the allowed
 * set, or a string that looks like a name, an email, a dollar figure or a room
 * id. Empty for a valid export; write nothing out while it is not.
 * @param {any} dataset from exportDataset() (or a bare list of examples)
 * @returns {{ at: string, problem: string }[]}
 */
export function leaks(dataset) {
  const out = [];
  const examples = Array.isArray(dataset) ? dataset : dataset?.examples;
  if (!Array.isArray(examples)) return [{ at: 'examples', problem: 'no list of examples' }];
  if (!Array.isArray(dataset)) {
    for (const k of Object.keys(dataset)) if (!DATASET_KEYS.includes(k)) out.push({ at: k, problem: 'a field outside the allowed set' });
    const c = dataset.counts;
    if (isObj(c)) {
      for (const k of Object.keys(c)) if (!COUNT_KEYS.includes(k)) out.push({ at: `counts.${k}`, problem: 'a field outside the allowed set' });
      for (const k of Object.keys(isObj(c.byLever) ? c.byLever : {})) if (!LEVERS.includes(k)) out.push({ at: `counts.byLever.${k}`, problem: PRIVATE_LEVERS.includes(k) ? 'a price-setting lever' : `not a standard lever (looks like ${looksPrivate(k) || 'free text'})` });
    }
    for (const k of ['version', 'generatedFor']) if (dataset[k] !== undefined && dataset[k] !== (k === 'version' ? TRAINING_VERSION : 'fine-tuning')) out.push({ at: k, problem: 'not a standard word' });
  }
  examples.forEach((e, n) => out.push(...exampleLeaks(e, `examples[${n}]`)));
  return out;
}
