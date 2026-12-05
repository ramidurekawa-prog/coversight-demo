/**
 * Shadow mode: a new model runs quietly next to the one in use before it
 * replaces it (docs/NETWORK_LAYER.md section 6.2, item 12 of the learning plan).
 *
 * Two places use it:
 *
 *  1. The network models (prior, ranker). When promote.js decide() says a
 *     candidate should replace what is in use, trainStep({ shadow: true })
 *     starts a shadow instead. Each later nightly run scores the shadow and
 *     the model in use (or the plain baseline when nothing is in use) on the
 *     same held-out restaurants. The night a candidate is picked never counts
 *     (it was picked because it did well that night). It replaces the model in
 *     use only after SHADOW_RUNS runs on real restaurants, beating it by
 *     PROMOTE_MARGIN on the pooled runs and on enough runs one by one to rule
 *     out luck (beyondChance). Simulated runs never count.
 *
 *  2. Covercast, per room (advisory only). shadowLedger() keeps a candidate
 *     forecast's day-before call beside the live one and the actual, real
 *     nights only. ledgerVerdict() says when the candidate has done better on
 *     SHADOW_NIGHTS nights. It never changes what select.js picks.
 *
 * Pure: no I/O, no clock (`at` is a parameter), no Math.random.
 */
import { beats, beyondChance } from './promote.js';
import { evaluateCurrent } from './evaluate.js';
import { currentModel } from './registry.js';

export const SHADOW_VERSION = 'shadow-model-1';
/** Nightly runs on real restaurants a network candidate must sit in shadow. */
export const SHADOW_RUNS = 7;
/** Real nights a Covercast candidate must sit beside the live forecast. */
export const SHADOW_NIGHTS = 28;
/** Nights a room ledger keeps. */
export const LEDGER_MAX = 60;
/** A shadow that has not won after this many real runs is dropped. */
export const SHADOW_GIVE_UP = SHADOW_RUNS * 3;
/** Runs kept on a shadow (real and simulated). */
const RUNS_MAX = SHADOW_GIVE_UP + 7;

const isObj = (x) => x != null && typeof x === 'object' && !Array.isArray(x);
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const copy = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const round = (x) => (fin(x) ? Math.round(x * 1e4) / 1e4 : null);

/**
 * @typedef {{ at: string|null, n: number, candidate: number|null, live: number|null, alone: number|null, baseline: number|null,
 *   vsLive: boolean, won: boolean, tied: boolean, simulated: boolean }} ShadowRun
 * @typedef {{ v: 'shadow-model-1', version: number|null, since: string|null, params: any, runs: ShadowRun[] }} Shadow
 */

/** A usable shadow on a registry, or null. */
export function shadowOf(reg) {
  const s = isObj(reg) ? reg.shadow : null;
  if (!isObj(s) || s.v !== SHADOW_VERSION || !Array.isArray(s.runs) || !isObj(s.params)) return null;
  return s;
}

/**
 * The registry with a new shadow (replacing any shadow already there).
 * @param {any} reg
 * @param {{ version: number|null, params: any, at?: string|null }} opts
 */
export function startShadow(reg, { version, params, at = null }) {
  return { ...reg, shadow: { v: SHADOW_VERSION, version: Number.isInteger(version) ? version : null, since: at ?? null, params: copy(params), runs: [] } };
}

/** The registry with its shadow taken off. */
export function endShadow(reg) {
  if (!isObj(reg) || !('shadow' in reg)) return reg;
  const { shadow: _s, ...rest } = reg;
  return rest;
}

/**
 * Better in the trainer's direction, strictly.
 * @returns {1|0|-1}
 */
const side = (trainer, a, b) => {
  if (!fin(a) || !fin(b) || a === b) return 0;
  const lower = trainer?.better === 'lower';
  return (lower ? a < b : a > b) ? 1 : -1;
};

/**
 * One more run of the shadow, scored on tonight's held-out restaurants next
 * to the model in use (head to head, on the restaurants both cover) and the
 * plain baseline (on the restaurants the shadow covers).
 * @param {any} reg
 * @param {any} trainer
 * @param {any[]} units from buildDataset()
 * @param {{ at?: string|null, share?: number, salt?: string }} [opts]
 */
export function scoreShadow(reg, trainer, units, { at = null, share, salt } = {}) {
  const s = shadowOf(reg);
  if (!s) return reg;
  const split = { ...(share != null ? { share } : {}), ...(salt != null ? { salt } : {}) };
  const live = currentModel(reg, trainer);
  const list = Array.isArray(units) ? units : [];
  const ev = evaluateCurrent(trainer, s.params, list, { ...split, ...(live != null ? { candidate: live } : {}) });
  const head = ev?.head;
  const vsLive = live != null && head != null && fin(head.current?.value) && fin(head.candidate?.value) && (head.current?.n ?? 0) > 0;
  const candidate = vsLive ? head.current.value : ev?.value ?? null;
  const ref = vsLive ? head.candidate.value : ev?.baseline?.value ?? null;
  const n = vsLive ? head.current.n : ev?.n ?? 0;
  const w = side(trainer, candidate, ref);
  // Simulated when any unit the run read was synthetic (buildDataset marks them all when any is).
  const simulated = list.some((u) => u?.simulated === true);
  /** @type {ShadowRun} */
  const run = {
    at: at ?? null, n, candidate: round(candidate), live: vsLive ? round(ref) : null,
    alone: round(ev?.value ?? null), baseline: round(ev?.baseline?.value ?? null),
    vsLive, won: w === 1, tied: w === 0 && fin(candidate) && fin(ref), simulated,
  };
  return { ...reg, shadow: { ...s, runs: [...s.runs, run].slice(-RUNS_MAX) } };
}

const pooled = (runs, key) => {
  const ok = runs.filter((r) => fin(r[key]) && r.n > 0);
  const n = ok.reduce((t, r) => t + r.n, 0);
  return n ? ok.reduce((t, r) => t + r[key] * r.n, 0) / n : null;
};

/**
 * Promote, wait or drop the shadow.
 *  - promote: at least SHADOW_RUNS runs on real restaurants (simulated runs
 *    never count), the shadow beat the model in use (or, with nothing in use,
 *    the baseline) by PROMOTE_MARGIN on the pooled runs and on enough runs one
 *    by one to rule out luck, and it still beats the plain baseline;
 *  - drop: after SHADOW_RUNS real runs it lost more runs than it won, or it
 *    has not earned a promote in SHADOW_GIVE_UP real runs;
 *  - wait: otherwise.
 * @param {any} reg
 * @param {any} trainer
 * @returns {{ decision: 'promote'|'wait'|'drop', reason: string, nights: number, won: number, lost: number, real: boolean }}
 */
export function shadowVerdict(reg, trainer) {
  const s = shadowOf(reg);
  if (!s) return { decision: 'wait', reason: 'No new model is running in the background.', nights: 0, won: 0, lost: 0, real: false };
  const real = s.runs.filter((r) => r && r.simulated === false && fin(r.candidate) && (fin(r.live) || fin(r.baseline)));
  const won = real.filter((r) => r.won).length;
  const lost = real.filter((r) => !r.won && !r.tied).length;
  const out = (decision, reason) => ({ decision, reason, nights: real.length, won, lost, real: true });
  if (real.length < SHADOW_RUNS) return out('wait', `It has run next to the model in use on ${real.length} of ${SHADOW_RUNS} real nights.`);
  // Compare like with like: when any run had a model in use, the runs against it; else the runs against the baseline.
  const head = real.filter((r) => r.vsLive);
  const vs = head.length ? head : real;
  const c = pooled(vs, 'candidate');
  const ref = head.length ? pooled(vs, 'live') : pooled(vs, 'baseline');
  const w = vs.filter((r) => r.won).length;
  const l = vs.filter((r) => !r.won && !r.tied).length;
  const alone = pooled(real, 'alone');
  const base = pooled(real, 'baseline');
  const stillBeatsBase = !fin(base) || beats(trainer, alone, base, 0);
  if (vs.length >= SHADOW_RUNS && beats(trainer, c, ref) && beyondChance({ won: w, lost: l }) && stillBeatsBase) {
    return { ...out('promote', head.length ? `It beat the model in use on ${vs.length} real nights it ran beside it.` : `It beat the plain baseline on ${vs.length} real nights it ran beside it.`), nights: vs.length };
  }
  if (lost > won) return out('drop', `It did worse than ${head.length ? 'the model in use' : 'the plain baseline'} on ${lost} of ${real.length} real nights, so it was dropped.`);
  if (real.length >= SHADOW_GIVE_UP) return out('drop', `It did not clearly beat ${head.length ? 'the model in use' : 'the plain baseline'} in ${real.length} real nights, so it was dropped.`);
  return out('wait', `It has run on ${real.length} real nights and has not clearly done better yet.`);
}

/* ------------------------------------------------------------------ Covercast, per room */

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A room's shadow ledger with one more night: the live forecast's day-before
 * call, the candidate's, and the actual. Real nights only (the caller passes
 * nothing from a sample). One entry per night (a later write replaces it), the
 * newest LEDGER_MAX kept. A ledger for another candidate model starts over.
 * @param {any[]|null} prev
 * @param {{ iso: string, live: number, candidate: number, actual: number, model?: string }} night
 * @returns {{ iso: string, live: number, candidate: number, actual: number, model?: string }[]}
 */
export function shadowLedger(prev, { iso, live, candidate, actual, model } = /** @type {any} */ ({})) {
  let rows = (Array.isArray(prev) ? prev : []).filter((r) => isObj(r) && typeof r.iso === 'string' && ISO.test(r.iso));
  if (model != null) rows = rows.filter((r) => r.model === model);
  if (typeof iso !== 'string' || !ISO.test(iso) || ![live, candidate, actual].every(fin) || actual < 0) return rows.slice(-LEDGER_MAX);
  const entry = { iso, live, candidate, actual, ...(model != null ? { model: String(model) } : {}) };
  rows = [...rows.filter((r) => r.iso !== iso), entry].sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0));
  return rows.slice(-LEDGER_MAX);
}

/**
 * How the candidate did next to the live forecast on the ledger's nights.
 * Error is WAPE (sum of misses over sum of actuals). Ready only when it ran
 * SHADOW_NIGHTS nights, beat the live forecast by PROMOTE_MARGIN, and won
 * enough nights one by one to rule out luck. Advisory: nothing switches on it.
 * @param {any[]} ledger
 */
export function ledgerVerdict(ledger) {
  const rows = (Array.isArray(ledger) ? ledger : []).filter((r) => isObj(r) && [r.live, r.candidate, r.actual].every(fin) && r.actual >= 0);
  const total = rows.reduce((t, r) => t + r.actual, 0);
  const wape = (k) => (total > 0 ? round(rows.reduce((t, r) => t + Math.abs(r[k] - r.actual), 0) / total) : null);
  const liveWape = wape('live');
  const candidateWape = wape('candidate');
  let won = 0;
  let lost = 0;
  for (const r of rows) {
    const c = Math.abs(r.candidate - r.actual);
    const l = Math.abs(r.live - r.actual);
    if (c < l) won += 1;
    else if (c > l) lost += 1;
  }
  const ready = rows.length >= SHADOW_NIGHTS && beats({ better: 'lower' }, candidateWape, liveWape) && beyondChance({ won, lost });
  return { nights: rows.length, need: SHADOW_NIGHTS, liveWape, candidateWape, won, lost, ready };
}

/**
 * The Sous fact for a forecast on trial, or null below 7 nights.
 * @param {ReturnType<typeof ledgerVerdict>} verdict
 * @param {string} [label]
 */
export function shadowFact(verdict, label = 'New forecast on trial') {
  const v = verdict;
  if (!v || !fin(v.nights) || v.nights < 7) return null;
  const left = Math.max(0, SHADOW_NIGHTS - v.nights);
  const where = v.ready
    ? `It has done better than Covercast on ${v.won} of ${v.nights} real nights, enough to rule out luck. Nothing changes until a person checks it.`
    : left > 0
      ? `It has run on ${v.nights} real nights so far and needs ${SHADOW_NIGHTS} before it can be compared fairly.`
      : `It has run on ${v.nights} real nights and has not clearly done better yet.`;
  return {
    id: 'learn:shadow', topic: 'track', label, go: 'how',
    text: `A new forecast is running quietly next to Covercast, on the same real nights. ${where} Covercast stays the one in use until the new one wins on real nights.`,
    say: 'A new forecast is running quietly next to Covercast. It replaces it only after it does better on real nights.',
    todo: 'Nothing to do. I will tell you if it takes over.',
  };
}
