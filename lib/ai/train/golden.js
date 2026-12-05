/**
 * The golden set: a fixed set of past restaurants (network models) or past
 * nights (Covercast, per room) that every model change is re-scored on, so a
 * change that looks better on tonight's numbers but worse on the same old
 * yardstick is caught (item 13 of the learning plan).
 *
 * Network models: freezeGolden() picks the set once, by a salted hash of the
 * restaurant's opaque id, from real units only (never simulated), and keeps it
 * frozen while at least GOLDEN_MIN of its restaurants are still in the pool.
 * A model change never re-picks it. trainStep({ golden: true }) passes only the
 * held-out restaurants (never trained on by the candidate or the model in use)
 * and turns a promote into a keep when the candidate does worse than the model
 * in use (or, with nothing in use, the plain baseline) on the set by more than
 * GOLDEN_TOL.
 *
 * Covercast: goldenNights() picks fixed past days from the room's own data
 * (never a sample day), and scoreNights() scores any forecast's day-before
 * rows on exactly those days, so every Covercast change is compared on the
 * same nights.
 *
 * Pure: no I/O, no clock (`at` and `asOf` are parameters), no Math.random.
 */
import { fnv1a32 } from './dataset.js';
import { coveredBy } from './evaluate.js';

export const GOLDEN_VERSION = 'golden-1';
/** Share of eligible units (or past days) the hash picks. */
export const GOLDEN_SHARE = 0.2;
/** Restaurants a golden set needs before it gates anything. */
export const GOLDEN_MIN = 30;
/** How much worse (relative) a candidate may be on the golden set before it is held back. */
export const GOLDEN_TOL = 0.02;
/** Past nights a room's golden set holds at most. */
export const GOLDEN_NIGHTS_MAX = 60;

const isObj = (x) => x != null && typeof x === 'object' && !Array.isArray(x);
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const round = (x) => (fin(x) ? Math.round(x * 1e4) / 1e4 : null);
const picked = (salt, id, share) => fnv1a32(`${salt}:${id}`) / 2 ** 32 < share;
const realUnits = (units) => (Array.isArray(units) ? units : []).filter((u) => isObj(u) && typeof u.unit === 'string' && u.unit && u.simulated !== true);

/**
 * The unit ids the hash picks, sorted. Real units only: a simulated unit is
 * never in a golden set.
 * @param {any[]} units
 * @param {{ salt?: string, share?: number }} [opts]
 * @returns {string[]}
 */
export function pickGolden(units, { salt = GOLDEN_VERSION, share = GOLDEN_SHARE } = {}) {
  return [...new Set(realUnits(units).map((u) => u.unit))].filter((id) => picked(salt, id, share)).sort();
}

/** A usable golden set, or null. */
export function goldenOf(g) {
  return isObj(g) && g.v === GOLDEN_VERSION && Array.isArray(g.ids) && g.ids.every((x) => typeof x === 'string') ? g : null;
}

/**
 * The golden set to use tonight: `prev` while at least GOLDEN_MIN of its
 * restaurants are still among `units` (frozen, never re-picked because a model
 * changed), else a fresh pick, or null when a fresh pick has fewer than
 * GOLDEN_MIN (too few to gate anything).
 * @param {any} prev
 * @param {any[]} units
 * @param {{ at?: string|null, salt?: string, share?: number }} [opts]
 * @returns {{ v: 'golden-1', ids: string[], at: string|null, salt: string } | null}
 */
export function freezeGolden(prev, units, { at = null, salt = GOLDEN_VERSION, share = GOLDEN_SHARE } = {}) {
  const have = new Set(realUnits(units).map((u) => u.unit));
  const p = goldenOf(prev);
  if (p && p.ids.filter((id) => have.has(id)).length >= GOLDEN_MIN) return p;
  const ids = pickGolden(units, { salt, share });
  if (ids.length < GOLDEN_MIN) return null;
  return { v: GOLDEN_VERSION, ids, at: at ?? null, salt };
}

/** The golden units among `units` (real only), in id order. */
function goldenUnits(units, golden) {
  const g = goldenOf(golden);
  if (!g) return [];
  const ids = new Set(g.ids);
  return realUnits(units).filter((u) => ids.has(u.unit)).sort((a, b) => (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : 0));
}

function scoreOn(trainer, model, units) {
  if (model == null || !units.length) return { value: null, n: 0 };
  try {
    const s = trainer.score(model, units);
    return { value: fin(s?.value) ? s.value : null, n: s?.n ?? 0 };
  } catch {
    return { value: null, n: 0 };
  }
}

/**
 * One model on the golden restaurants it covers (scored with trainer.score,
 * as evaluate.js does). With `also`, only those that model covers too, so two
 * models are compared on the same restaurants.
 * @param {any} trainer
 * @param {any} model
 * @param {any[]} units
 * @param {any} golden
 * @param {{ also?: any }} [opts]
 * @returns {{ n: number, restaurants: number, value: number|null }}
 */
export function scoreGolden(trainer, model, units, golden, { also } = {}) {
  let on = coveredBy(trainer, model, goldenUnits(units, golden));
  if (also != null) {
    const other = new Set(coveredBy(trainer, also, on).map((u) => u.unit));
    on = on.filter((u) => other.has(u.unit));
  }
  const s = scoreOn(trainer, model, on);
  return { n: s.n, restaurants: on.length, value: round(s.value) };
}

/**
 * The candidate, the model in use and the plain baseline on the same golden
 * restaurants (those the candidate and the model in use both cover).
 * @param {any} trainer
 * @param {any} candidate
 * @param {any} live the model in use, or null
 * @param {any[]} units
 * @param {any} golden
 * @param {any[]} [train] the training units the baseline is fitted on
 */
export function goldenHead(trainer, candidate, live, units, golden, train = []) {
  let on = coveredBy(trainer, candidate, goldenUnits(units, golden));
  if (live != null) {
    const both = new Set(coveredBy(trainer, live, on).map((u) => u.unit));
    on = on.filter((u) => both.has(u.unit));
  }
  const c = scoreOn(trainer, candidate, on);
  const l = live != null ? scoreOn(trainer, live, on) : { value: null, n: 0 };
  let base = null;
  if (on.length) {
    try {
      const b = trainer.baseline(train, on);
      base = fin(b?.value) ? b.value : null;
    } catch {
      base = null;
    }
  }
  return { n: c.n, restaurants: on.length, candidate: round(c.value), live: round(l.value), baseline: round(base) };
}

/**
 * Is `after` no worse than `before` by more than GOLDEN_TOL (relative), in the
 * trainer's direction? Either side missing is not a regression (nothing to
 * compare); the caller records that it was not checked.
 * @param {any} trainer
 * @param {number|{ value: number|null }|null} before
 * @param {number|{ value: number|null }|null} after
 * @returns {{ ok: boolean, worse: number }}
 */
export function regression(trainer, before, after, tol = GOLDEN_TOL) {
  const b = isObj(before) ? before.value : before;
  const a = isObj(after) ? after.value : after;
  if (!fin(a) || !fin(b)) return { ok: true, worse: 0 };
  const lower = trainer?.better === 'lower';
  const scale = Math.abs(b) || 1;
  const worse = Math.max(0, (lower ? a - b : b - a) / scale);
  return { ok: worse <= tol, worse: round(worse) ?? 0 };
}

/* ------------------------------------------------------------------ Covercast, per room */

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Fixed past days to re-score every Covercast change on: from the room's own
 * days before `asOf` (never a sample day or a sample series), picked by a
 * salted hash of the date, the earliest GOLDEN_NIGHTS_MAX kept so the set does
 * not move as new days arrive.
 * @param {{ days?: any[], source?: string } | any[]} series
 * @param {{ asOf: string, salt?: string, share?: number }} opts
 * @returns {string[]}
 */
export function goldenNights(series, { asOf, salt = GOLDEN_VERSION, share = GOLDEN_SHARE } = /** @type {any} */ ({})) {
  if (!Array.isArray(series) && series?.source === 'sample') return [];
  const days = Array.isArray(series) ? series : Array.isArray(series?.days) ? series.days : [];
  if (typeof asOf !== 'string' || !ISO.test(asOf)) return [];
  const isos = new Set();
  for (const d of days) {
    if (!isObj(d) || d.source === 'sample' || typeof d.iso !== 'string' || !ISO.test(d.iso) || d.iso >= asOf) continue;
    if (!(fin(d.covers) && d.covers >= 0)) continue;
    if (picked(salt, d.iso, share)) isos.add(d.iso);
  }
  return [...isos].sort().slice(0, GOLDEN_NIGHTS_MAX);
}

/**
 * A forecast's error on the golden nights: WAPE (sum of misses over sum of
 * actuals) on the rows whose date is a golden night. A row is
 * `{ iso, actual, forecast }` (or `final`, as backtest rows carry it).
 * @param {any[]} rows
 * @param {string[]} nights
 * @returns {{ n: number, wape: number|null }}
 */
export function scoreNights(rows, nights) {
  const want = new Set(Array.isArray(nights) ? nights : []);
  const seen = new Set();
  let n = 0;
  let miss = 0;
  let total = 0;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!isObj(r) || !want.has(r.iso) || seen.has(r.iso)) continue;
    const f = fin(r.forecast) ? r.forecast : fin(r.final) ? r.final : null;
    if (f == null || !fin(r.actual) || r.actual < 0) continue;
    seen.add(r.iso);
    n += 1;
    miss += Math.abs(f - r.actual);
    total += r.actual;
  }
  return { n, wape: n && total > 0 ? round(miss / total) : null };
}
