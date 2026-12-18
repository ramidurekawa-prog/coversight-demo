/**
 * Covercast's self-check, the one entry the room's forecast calls: score
 * every day-before call (scorecard.js), price the misses (miss-cost.js),
 * check the range and the consultants' claims (calibration.js) and notice a
 * new level of business (regime.js). What it changes, and only once each
 * check's own floor is met:
 *  - the call for a kind of night that keeps running high or low (drift),
 *  - the width of the range, when it has clearly held less than 8 in 10,
 *  - the days the forecast learns from, after a clear change of level
 *    (tuneSeries, applied before the forecast is made).
 * With nothing past those floors (every sample room) applyTune returns the
 * very forecast it was given and tuneSeries the very series.
 *
 * Pure: no clock (asOf comes in or is the day after the last day on file), nothing random.
 */
import { addDays, daysBetween } from './calendar.js';
import { buildDays, dayContext, normalizeSignals, TUNING, walk } from './engine.js';
import { driftCorrection, nightlyCalls, scorecard, scorecardFact, dayTypeOf, segKey } from './scorecard.js';
import { missCostCard, missCostFact, staffingMissCost } from './miss-cost.js';
import { calibrationFact, claimCalibration, rangeCalibration, widenFor } from './calibration.js';
import { detectRegime, regimeFact, regimeSeries } from './regime.js';
import { reshapeHours, shapeCheck } from './shape-check.js';

export const TUNE_VERSION = 'tune-1';
const sum = (a) => a.reduce((s, x) => s + x, 0);
/** Days since a change before the forecast learns only from them: the engine's own history floor plus two weeks to score on. */
export const TUNE_MIN_DAYS = TUNING.minHistory + 14;
/** The miss cost reads the latest four weeks. */
export const MISS_DAYS = 28;

/**
 * The day-before calls Covercast would have made on the room's past days
 * (the same walk as the accuracy report's day-ahead horizon), over its
 * report window. Null with too little history.
 * @param {any} series @param {{ signals?: any, metric?: 'covers'|'net', evalDays?: number }} [opt]
 */
export function dayAheadRows(series, { signals = {}, metric = 'covers', evalDays = TUNING.evalDays } = {}) {
  if (!series?.days?.length) return null;
  const { special, closed, capacity } = dayContext(normalizeSignals(signals));
  const { D, last } = buildDays(series.days, metric, { special, closed, capacity });
  if (last < TUNING.minHistory + 14) return null;
  const evalFrom = Math.max(TUNING.minHistory + 14, last - evalDays + 1);
  return walk(D, 1, Math.max(0, evalFrom - TUNING.warmDays), last).filter((r) => r.t >= evalFrom).map((r) => ({ ...r, closed: !!D[r.t].closed }));
}

/**
 * Everything the self-check knows about a room.
 * @param {any} series
 * @param {{ rows?: any[] | null, blocked?: Set<string>, notes?: Record<string, any>, asOf?: string, rate?: number | null,
 *   costs?: { shortHour: number, idleHour: number } | null, detail?: { hours?: any[], services?: any[] } | null, cases?: any[],
 *   entries?: any[], signals?: any, logged?: boolean }} [opt]
 *   rows: day-ahead walk rows (computed here when absent); logged: the rows are calls logged before each night (Observed), not the backtest's re-run (Simulated, the default)
 */
export function covercastTune(series, { rows = null, blocked = new Set(), notes = {}, asOf, rate = null, costs = null, detail = null, cases = [], entries = [], signals = {}, logged = false } = {}) {
  const lastIso = series?.days?.length ? series.days.reduce((m, d) => (d.iso > m ? d.iso : m), series.days[0].iso) : null;
  const at = asOf ?? (lastIso ? addDays(lastIso, 1) : null);
  const regime = detectRegime(series, { asOf: at, blocked, notes });
  const claim = logged ? 'Observed' : 'Simulated';
  const all = nightlyCalls(rows ?? dayAheadRows(series, { signals }) ?? [], { blocked, services: detail?.services ?? null });
  // After a change of level, only the nights since it say how the forecast does now.
  const nights = regime.shifted ? all.filter((x) => x.iso >= regime.since) : all;
  const card = scorecard(nights, { claim });
  const drift = driftCorrection(card, nights);
  const range = rangeCalibration(nights);
  const widen = widenFor(nights, range);
  const recent = card.through ? nights.filter((x) => daysBetween(x.iso, card.through) < MISS_DAYS) : [];
  const miss = missCostCard(recent, { rate, costs, claim });
  const staffing = costs ? staffingMissCost(entries, { costs, hours: detail?.hours ?? null, rate }) : null;
  const claims = claimCalibration(cases);
  const cut = regimeSeries(series, regime, { minDays: TUNE_MIN_DAYS });
  const relearnCheck = cut !== series ? relearnHolds(series, cut, regime.since, signals) : null;
  const relearn = !!relearnCheck?.holds;
  // When in the day guests come, graded by part of the day on a real room's stored hours (shape-check.js).
  const shape = detail?.hours?.length ? shapeCheck([...new Set(nights.filter((x) => x.service === 'day').map((x) => x.iso))], detail.hours, { blocked, claim }) : null;
  const facts = [
    scorecardFact(card, drift),
    shape?.fact ?? null,
    missCostFact(miss),
    calibrationFact(range, claims, widen, { claim }),
    regimeFact(regime, { relearning: relearn, held: relearnCheck ? relearnCheck.holds : null }),
  ].filter(Boolean);
  return { version: TUNE_VERSION, asOf: at, rate: rate > 0 ? rate : null, regime, relearning: relearn, relearnCheck, card, drift, range, widen, miss, staffing, claims, shape: shape ? { card: shape.card, correction: shape.correction } : null, facts };
}

/**
 * The drift correction as it stood before one night: fit only on the nights
 * before `iso` (and, after a change of level, from its day on), so scoring a
 * night against it never uses that night's own actual. What the self-check
 * would have served the day before.
 * @param {any[]} rows day-ahead walk rows @param {string} iso
 * @param {{ blocked?: Set<string>, services?: any[] | null, since?: string | null }} [opt]
 */
export function driftBefore(rows, iso, { blocked = new Set(), services = null, since = null } = {}) {
  const before = (rows || []).filter((r) => r && r.iso < iso && (!since || r.iso >= since));
  const nights = nightlyCalls(before, { blocked, services: Array.isArray(services) ? services.filter((x) => x?.iso < iso) : null });
  return driftCorrection(scorecard(nights), nights);
}

/**
 * One night's whole-day call with a drift applied the way applyTune applies
 * it: the day's own multiplier, else each service's on that service's part of
 * the call (from the room's usual service split, when service rows exist).
 * @param {any} row a day-ahead walk row @param {Record<string, { mult: number }>} drift
 * @param {{ services?: any[] | null, blocked?: Set<string> }} [opt]
 */
export function tunedCall(row, drift, { services = null, blocked = new Set() } = {}) {
  if (!row || !(row.final > 0)) return row?.final ?? null;
  const dt = dayTypeOf(row.iso);
  const whole = drift?.[segKey(dt, 'day')]?.mult;
  if (whole != null) return row.final * whole;
  const parts = nightlyCalls([row], { blocked, services }).filter((x) => x.service !== 'day');
  return row.final + sum(parts.map((x) => x.call * ((drift?.[segKey(dt, x.service)]?.mult ?? 1) - 1)));
}

/** True when the tune changes nothing in a forecast. */
export const tuneIsIdentity = (t) => !t || ((!t.drift || Object.keys(t.drift).length === 0) && (t.widen ?? 1) === 1 && !Object.keys(t.shape?.correction || {}).length);

/** The series to forecast from: cut to the weeks since a change of level when that held up, else the same object. */
export const tuneSeries = (series, tune) => (tune?.relearning && tune.regime ? regimeSeries(series, tune.regime, { minDays: TUNE_MIN_DAYS }) : series);

/** Days after the change before the relearned forecast is judged (its own warm-up). */
export const RELEARN_WARM = 14;
/** Days it is judged on, at least. */
export const RELEARN_MIN = 14;

/**
 * Does learning from the weeks since the change hold up? Both forecasts
 * (all the history, and only the weeks since plus the lead-in) are made a
 * day ahead, the way they would have been, over the days since the change
 * after RELEARN_WARM; relearning is used only when it missed by less. A
 * season taken for a change, where last year's weeks still help, fails here.
 */
export function relearnHolds(series, cut, since, signals = {}) {
  const ctx = dayContext(normalizeSignals(signals));
  const from = addDays(since, RELEARN_WARM);
  const rowsOf = (s) => {
    const { D, last } = buildDays(s.days, 'covers', ctx);
    const at = D.findIndex((d) => d.iso >= from);
    if (at < 0 || last < TUNING.minHistory + 1) return new Map();
    return new Map(walk(D, 1, Math.max(0, at - TUNING.warmDays), last).filter((r) => r.t >= at && !r.special && r.actual > 0 && r.final > 0).map((r) => [r.iso, r]));
  };
  const full = rowsOf(series), mine = rowsOf(cut);
  const isos = [...mine.keys()].filter((iso) => full.has(iso));
  if (isos.length < RELEARN_MIN) return { n: isos.length, full: null, cut: null, holds: false };
  const A = sum(isos.map((i) => full.get(i).actual));
  const err = (m) => sum(isos.map((i) => Math.abs(m.get(i).actual - m.get(i).final))) / A;
  const f = err(full), c = err(mine);
  return { n: isos.length, full: Math.round(f * 1000) / 10, cut: Math.round(c * 1000) / 10, holds: c < f };
}

/**
 * A covers forecast (forecast() result) with the tune applied: each day's
 * call scaled by its kind of night's drift (the whole day's, else lunch's or
 * dinner's on that service only, so every level still adds up), and the
 * range widened by `widen`. The very same object when the tune is identity.
 * @param {any} covers @param {ReturnType<typeof covercastTune>} tune
 */
export function applyTune(covers, tune) {
  if (!covers?.ready || !Array.isArray(covers.days) || tuneIsIdentity(tune)) return covers;
  const drift = tune.drift || {};
  const s = tune.widen ?? 1;
  const wide = (v, edge) => (v > 0 && edge > 0 ? Math.round(v * (edge / v) ** s) : edge);
  const days = covers.days.map((d) => {
    if (!(d.value > 0)) return d;
    const dt = dayTypeOf(d.iso);
    const whole = drift[segKey(dt, 'day')]?.mult ?? null;
    const svc = { lunch: drift[segKey(dt, 'lunch')]?.mult ?? 1, dinner: drift[segKey(dt, 'dinner')]?.mult ?? 1 };
    const multOf = (hour) => (whole ?? (hour >= 16 ? svc.dinner : svc.lunch));
    const scaled = (x, m) => ({ ...x, value: Math.round(x.value * m), low: Math.round(x.low * m), high: Math.round(x.high * m) });
    let out = { ...d };
    if (whole != null) {
      out = scaled(d, whole);
      if (d.shifts) out.shifts = Object.fromEntries(Object.entries(d.shifts).map(([k, v]) => [k, scaled(v, whole)]));
    } else if ((svc.lunch !== 1 || svc.dinner !== 1) && d.shifts) {
      // Only one service moves: its own figures, and the day by the same covers.
      const shifts = Object.fromEntries(Object.entries(d.shifts).map(([k, v]) => [k, scaled(v, svc[k] ?? 1)]));
      const delta = (f) => sum(Object.keys(d.shifts).map((k) => shifts[k][f] - d.shifts[k][f]));
      out = { ...d, value: d.value + delta('value'), low: d.low + delta('low'), high: d.high + delta('high'), shifts };
    }
    const hm = whole != null || (d.shifts && (svc.lunch !== 1 || svc.dinner !== 1));
    if (hm && d.hours) out.hours = d.hours.map((h) => ({ ...h, value: Math.round(h.value * multOf(h.hour)), low: Math.round(h.low * multOf(h.hour)), high: Math.round(h.high * multOf(h.hour)) }));
    if (hm && d.quarters) out.quarters = d.quarters.map((q) => ({ ...q, value: Math.round(q.value * multOf(Math.floor(q.min / 60)) * 10) / 10 }));
    if (s !== 1) {
      out.low = wide(out.value, out.low); out.high = wide(out.value, out.high);
      if (out.shifts) out.shifts = Object.fromEntries(Object.entries(out.shifts).map(([k, v]) => [k, { ...v, low: wide(v.value, v.low), high: wide(v.value, v.high) }]));
      if (out.hours) out.hours = out.hours.map((h) => ({ ...h, low: wide(h.value, h.low), high: wide(h.value, h.high) }));
    }
    // When in the day: a part of the day that keeps getting too much or too little of it, the day's total kept.
    const hoursBefore = out.hours;
    const shaped = reshapeHours(out, tune.shape?.correction);
    if (shaped !== hoursBefore) out.hours = shaped;
    // Servers by hour follow the tuned covers (the engine's own rule: one per `rate` covers, at least one on an open hour).
    if (out.hours && out.hours !== d.hours) {
      const r = tune.rate;
      out.hours = out.hours.map((h) => ({ ...h, servers: h.value > 0.5 && r ? Math.max(1, Math.ceil(h.value / r)) : h.value > 0.5 ? null : 0, serversHigh: r && h.value > 0.5 ? Math.max(1, Math.ceil(h.high / r)) : null }));
    }
    const m = whole ?? null;
    out.tuned = { ...(m != null ? { drift: m } : svc.lunch !== 1 || svc.dinner !== 1 ? { drift: svc } : {}), ...(s !== 1 ? { widen: s } : {}), ...(shaped !== hoursBefore ? { shape: true } : {}), version: TUNE_VERSION };
    return out;
  });
  const byIso = new Map(days.map((d) => [d.iso, d]));
  const weeks = (covers.weeks || []).map((w) => {
    const part = [0, 1, 2, 3, 4, 5, 6].map((k) => byIso.get(addDays(w.start, k))).filter(Boolean);
    return part.length === 7 ? { ...w, value: sum(part.map((d) => d.value)), low: sum(part.map((d) => d.low)), high: sum(part.map((d) => d.high)) } : w;
  });
  return { ...covers, days, weeks, tuned: { version: TUNE_VERSION, drift: tune.drift, widen: s } };
}
