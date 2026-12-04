/**
 * The training dataset: the pool, checked again, cut into one unit per
 * restaurant, then split by whole group (docs/NETWORK_LAYER.md section 6.2).
 *
 * Every row is checked before a trainer sees it, and a row that fails is
 * dropped whole and counted (validators reject, never trim):
 *  - a pattern must pass the `validate` the caller passes in
 *    (`shareablePattern` in production). With no validator nothing is
 *    trusted, so every pattern is dropped.
 *  - a decision record must hold only `shareable()` fields with their
 *    standard words and bounded shares (lib/ai/record.js), and never a
 *    price-setting lever's.
 *
 * The split puts whole groups on one side, so a held-out restaurant never has
 * a sister location in training. It hashes the group with a fixed salt, so the
 * same group lands on the same side every night and a model in use is never
 * scored on a restaurant it was fitted on.
 *
 * `unit` and `group` are opaque ids. They never leave lib/ai/train.
 *
 * Pure: no I/O, no clock, no Math.random.
 */
import { CONSULTANTS, endingOf } from '../casebook.js';
import { EXEC_STATES, FORMATS, MOVE_KINDS, PRIVATE_LEVERS, SHARED_FIELDS, SIZE_BANDS } from '../record.js';
import { REGISTRY_VERSION } from './registry.js';
import { HOLDOUT_SHARE } from './promote.js';

/**
 * @typedef {{ unit: string, group: string, cohort: string, rows: any[], simulated?: true }} TrainUnit
 * @typedef {{ group: string, location: string, pattern: any, simulated?: true }} PoolPattern
 * @typedef {{ group: string, location: string, situation: any, records: any[], simulated?: true }} PoolRecords
 */

/** 32-bit FNV-1a of a string, as an unsigned integer. */
export function fnv1a32(s) {
  let h = 0x811c9dc5;
  const str = String(s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const isObj = (x) => x != null && typeof x === 'object' && !Array.isArray(x) && [Object.prototype, null].includes(Object.getPrototypeOf(x));
const okId = (x) => typeof x === 'string' && x.length > 0;
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const share = (x) => x === null || (fin(x) && Math.abs(x) <= 1);

const LEVERS = CONSULTANTS.map((c) => c.lever).filter((l) => !PRIVATE_LEVERS.includes(l));
const SIZES = SIZE_BANDS.map((b) => b.id);
const SITUATION_KEYS = ['industry', 'format', 'size', 'state'];
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Is this decision record exactly a `shareable()` record, with nothing that
 * could carry a name, a dollar or free text? Every string is a standard word,
 * every number a bounded share or a whole count of weeks.
 * @param {unknown} r
 */
export function recordOk(r) {
  const x = /** @type {any} */ (r);
  if (!isObj(x)) return false;
  if (!Object.keys(x).every((k) => SHARED_FIELDS.includes(k))) return false;
  if (Object.getOwnPropertySymbols(x).length) return false;
  if (x.v !== undefined && x.v !== 'record-1') return false;
  if (!LEVERS.includes(x.lever)) return false;
  if (x.kind !== undefined && !MOVE_KINDS.includes(x.kind)) return false;
  const s = x.situation;
  if (s !== undefined) {
    if (!isObj(s) || !Object.keys(s).every((k) => SITUATION_KEYS.includes(k))) return false;
    if (s.industry != null && s.industry !== 'restaurant') return false;
    if (s.format != null && !Object.prototype.hasOwnProperty.call(FORMATS, s.format)) return false;
    if (s.size != null && !SIZES.includes(s.size)) return false;
    if (s.state != null && !(typeof s.state === 'string' && /^[A-Z]{2}$/.test(s.state))) return false;
  }
  if (x.month != null && !(typeof x.month === 'string' && MONTH.test(x.month))) return false;
  if (!['tested', 'set_aside'].includes(x.done)) return false;
  if (x.ending != null && !(x.ending === 'open' || (typeof x.ending === 'string' && !endingOf(x.ending).open) || ['testing', 'data'].includes(x.ending))) return false;
  if (x.est !== undefined && !share(x.est)) return false;
  if (x.measured != null) {
    const m = x.measured;
    if (!isObj(m) || !Object.keys(m).every((k) => ['point', 'lo', 'hi'].includes(k))) return false;
    if (![m.point, m.lo, m.hi].every((v) => v === undefined || share(v))) return false;
  }
  if (x.design != null && !['matched', 'before_after'].includes(x.design)) return false;
  if (x.heldWeeks !== undefined && !(Number.isInteger(x.heldWeeks) && x.heldWeeks >= 0 && x.heldWeeks <= 520)) return false;
  if (x.exec !== undefined && !EXEC_STATES.includes(x.exec)) return false;
  return true;
}

const passes = (validate, p) => {
  if (typeof validate !== 'function') return false;
  try {
    const out = validate(p);
    return out === true || (isObj(out) && out.ok === true);
  } catch {
    return false;
  }
};

/**
 * The pool, checked, as the trainer's units.
 * @param {{ patterns?: PoolPattern[], records?: PoolRecords[] }} pool
 * @param {{ toUnits: (pool: { patterns: PoolPattern[], records: PoolRecords[] }) => TrainUnit[] }} trainer
 * @param {{ validate?: (p: any) => boolean | { ok: boolean } }} [opts]
 * @returns {{ units: TrainUnit[], counts: { restaurants: number, groups: number, rows: number }, simulated: boolean, dropped: number }}
 */
export function buildDataset(pool, trainer, { validate } = {}) {
  let dropped = 0;
  const patterns = [];
  for (const row of Array.isArray(pool?.patterns) ? pool.patterns : []) {
    if (isObj(row) && okId(row.group) && okId(row.location) && passes(validate, row.pattern)) patterns.push(row);
    else dropped += 1;
  }
  const records = [];
  for (const row of Array.isArray(pool?.records) ? pool.records : []) {
    if (!isObj(row) || !okId(row.group) || !okId(row.location) || !Array.isArray(row.records)) { dropped += 1; continue; }
    const ok = row.records.filter(recordOk);
    dropped += row.records.length - ok.length;
    records.push({ ...row, records: ok });
  }
  const simulatedIn = patterns.some((p) => p.simulated === true) || records.some((r) => r.simulated === true);
  /** @type {TrainUnit[]} */
  let units = [];
  try {
    units = (trainer.toUnits({ patterns, records }) || []).filter((u) => isObj(u) && okId(u.unit) && okId(u.group) && Array.isArray(u.rows));
  } catch {
    units = [];
  }
  const simulated = simulatedIn || units.some((u) => u.simulated === true);
  if (simulated) units = units.map((u) => ({ ...u, simulated: /** @type {true} */ (true) }));
  return { units, counts: countUnits(units), simulated, dropped };
}

/** Distinct restaurants and groups, and rows, in a list of units. */
export function countUnits(units) {
  const list = Array.isArray(units) ? units : [];
  return {
    restaurants: new Set(list.map((u) => u.unit)).size,
    groups: new Set(list.map((u) => u.group)).size,
    rows: list.reduce((s, u) => s + (Array.isArray(u.rows) ? u.rows.length : 0), 0),
  };
}

/** Is this group held out? Whole groups, by a salted hash, so the side never changes for a group. */
export const heldOutGroup = (group, { share = HOLDOUT_SHARE, salt = REGISTRY_VERSION } = {}) => fnv1a32(`${salt}:${group}`) / 2 ** 32 < share;

/**
 * Whole groups to test, the rest to train.
 * @param {TrainUnit[]} units
 * @param {{ share?: number, salt?: string }} [opts]
 */
export function splitByGroup(units, { share = HOLDOUT_SHARE, salt = REGISTRY_VERSION } = {}) {
  const train = [];
  const test = [];
  for (const u of Array.isArray(units) ? units : []) (heldOutGroup(u.group, { share, salt }) ? test : train).push(u);
  return { train, test };
}
