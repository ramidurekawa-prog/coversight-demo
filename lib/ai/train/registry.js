/**
 * The model registry: every model the training loop tried, what it was
 * scored on, and which one is in use (docs/NETWORK_LAYER.md section 6.2).
 *
 * One registry per model ('prior' or 'ranker'). The history keeps the newest
 * REGISTRY_MAX records; the fitted parameters are kept only for the model in
 * use and the one before it (so a rollback has somewhere to go). Parameters
 * are stored only for a promoted model, and a model is promoted only when its
 * trainer says it is shareable (aggregates over enough restaurants, no ids),
 * so nothing here holds a restaurant, a group or a row.
 *
 * A record built from synthetic rows carries `simulated: true` and the summary
 * says so: a route or screen that receives it says "Simulated" or refuses it.
 *
 * Pure: no I/O, no clock (`at` and `trainedAt` come from the caller).
 */

export const REGISTRY_VERSION = 'registry-1';
export const REGISTRY_MAX = 20;

const isObj = (x) => x != null && typeof x === 'object' && !Array.isArray(x);
const copy = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

/**
 * @typedef {{ restaurants: number, groups: number, rows: number }} Counts
 * @typedef {{
 *   v: 'registry-1', model: 'prior'|'ranker', version: number, format: string,
 *   trainedAt: string|null, trainedOn: Counts, heldOut: Counts,
 *   metric: 'shape_mae'|'auc', value: number|null, baseline: { name: string, value: number|null },
 *   current: { version: number, value: number|null } | null,
 *   decision: 'promote'|'keep'|'rollback', reason: string, simulated: boolean,
 *   evidence?: 'real'|'simulated'|'mixed', shadow?: { version: number|null, nights?: number, real?: boolean, dropped?: boolean },
 *   golden?: { n: number, candidate: number|null, live: number|null, baseline?: number|null }
 * }} ModelRecord
 * @typedef {{ v: 'registry-1', model: 'prior'|'ranker', current: number|null, history: ModelRecord[], params: Record<string, any>,
 *   shadow?: any, golden?: any }} Registry
 *
 * `shadow` (lib/ai/train/shadow.js) and `golden` (lib/ai/train/golden.js) are
 * optional: a registry without them is as valid as before, and addRecord()
 * carries them over only when they are there.
 */

/**
 * A registry with nothing in it: no model in use, so the app runs on rules / V1.
 * @param {'prior'|'ranker'} model
 * @returns {Registry}
 */
export function emptyRegistry(model) {
  return { v: REGISTRY_VERSION, model, current: null, history: [], params: {} };
}

/** A usable registry, or null (another version, another model, or not a registry at all). */
function valid(reg, model) {
  if (!isObj(reg) || reg.v !== REGISTRY_VERSION || !Array.isArray(reg.history) || !isObj(reg.params)) return null;
  if (model && reg.model !== model) return null;
  return reg;
}

/** The version number the next record gets: one more than any seen. */
export function nextVersion(reg) {
  const r = valid(reg);
  return r ? r.history.reduce((m, h) => Math.max(m, Number.isInteger(h?.version) ? h.version : 0), 0) + 1 : 1;
}

/** The version in use before `current`: the newest earlier version whose parameters are still kept. */
export function previousVersion(reg) {
  const r = valid(reg);
  if (!r || r.current == null) return null;
  const kept = Object.keys(r.params).map(Number).filter((v) => Number.isInteger(v) && v < r.current);
  return kept.length ? Math.max(...kept) : null;
}

/**
 * The registry with one more record. A 'promote' with params makes that
 * version current and keeps params for it and the one in use before it only.
 * 'keep' and 'rollback' records change nothing but the history (a rollback's
 * change of `current` is made by `rollback()` in promote.js).
 * @param {Registry} reg
 * @param {ModelRecord} record
 * @param {any} [params] the fitted model, only for a promote
 * @returns {Registry}
 */
export function addRecord(reg, record, params) {
  const base = valid(reg, record?.model) || emptyRegistry(record?.model);
  const history = [...base.history, copy(record)].slice(-REGISTRY_MAX);
  let current = base.current;
  let kept = { ...base.params };
  if (record?.decision === 'promote' && params !== undefined && Number.isInteger(record.version)) {
    const before = base.current;
    current = record.version;
    kept = { [String(current)]: copy(params) };
    if (before != null && base.params[String(before)] !== undefined) kept[String(before)] = base.params[String(before)];
  }
  return {
    v: REGISTRY_VERSION, model: base.model, current, history, params: kept,
    ...(base.shadow != null ? { shadow: base.shadow } : {}),
    ...(base.golden != null ? { golden: base.golden } : {}),
  };
}

/**
 * The model in use, or null: nothing promoted yet, the params gone, or a
 * model fitted by another trainer version (a stored model with another
 * version is ignored).
 * @param {Registry|null} reg
 * @param {{ id: string, version: string }} trainer
 */
export function currentModel(reg, trainer) {
  const r = valid(reg, trainer?.id);
  if (!r || r.current == null) return null;
  const m = r.params[String(r.current)];
  if (!isObj(m) || m.version !== trainer.version) return null;
  const rec = r.history.find((h) => h.version === r.current);
  if (rec && rec.format !== trainer.version) return null;
  return m;
}

/** The record of the model in use, when it is still in the history. */
export function currentRecord(reg) {
  const r = valid(reg);
  if (!r || r.current == null) return null;
  return r.history.find((h) => h.version === r.current) || null;
}

/**
 * What a route may return: no params, no rows, no ids. `simulated` is true
 * when the last record or the model in use came from synthetic rows.
 * @param {Registry|null} reg
 */
export function registrySummary(reg) {
  const r = valid(reg);
  if (!r) return { model: isObj(reg) ? reg.model ?? null : null, current: null, lastDecision: null, lastReason: null, trainedOn: null, heldOut: null, simulated: false };
  const last = r.history[r.history.length - 1] || null;
  const cur = currentRecord(r);
  return {
    model: r.model,
    current: r.current,
    lastDecision: last ? last.decision : null,
    lastReason: last ? last.reason : null,
    trainedOn: last ? { ...last.trainedOn } : null,
    heldOut: last ? { ...last.heldOut } : null,
    simulated: Boolean(last?.simulated || cur?.simulated),
    // Counts only, and only when there is one: a model running in the background, a fixed set of past restaurants.
    ...(isObj(r.shadow) && Array.isArray(r.shadow.runs) ? { shadow: { since: r.shadow.since ?? null, nights: r.shadow.runs.filter((x) => x?.simulated === false).length } } : {}),
    ...(isObj(r.golden) && Array.isArray(r.golden.ids) ? { golden: { restaurants: r.golden.ids.length, at: r.golden.at ?? null } } : {}),
  };
}
