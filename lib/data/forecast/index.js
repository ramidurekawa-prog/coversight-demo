/**
 * Covercast for one room, as the pages and the server both ask for it:
 * covers and sales ahead, plus how accurate it has been on this room.
 * The accuracy report is the slow part (about a tenth of a second a figure),
 * so it's kept per room and data day.
 */
import { measuredServiceRate } from '../levers.js';
import { addDays } from './calendar.js';
import { backtestDays, backtestHours, dayContext, ENGINE, forecast, nightCalls, normalizeSignals, reforecast, TUNING, VERSION } from './engine.js';
import { seriesFromDays, seriesFromOrders, seriesFromSample, withManualDays } from './series.js';
import { pilotReport, prepPlan, staffingCost } from './decisions.js';
import { arrivalsForecast, backtestArrivals, learnArrivals } from './live.js';
import { pickModels, reportStart } from './select.js';
import { pickPrior, priorDay, priorShape } from './network-prior.js';
import { boundedCache, fingerprint, seriesPrint, stable } from './cache.js';
import { backtestShiftPulse, covercastPace, livePace, liveTuning, quarterCurve, servicePlanOf, shiftPulseDay } from './shift-pulse.js';
import { applyTune, covercastTune, dayAheadRows, driftBefore, TUNE_VERSION, tunedCall, tuneSeries } from './tune.js';
import { scorecardFact } from './scorecard.js';
import { calibrationFact } from './calibration.js';
import { cleanSeries, dayQuality, QUALITY_VERSION } from '../day-quality.js';
import { goldenNights, scoreNights } from '../../ai/train/golden.js';

export { backtestShiftPulse, covercastPace, livePace, liveTuning, quarterCurve, servicePlanOf, shiftPulseDay };
export { arrivalsForecast, backtestArrivals, learnArrivals, pickModels, reportStart, pilotReport, prepPlan, staffingCost };
export { ENGINE, VERSION, TUNING, forecast, reforecast, backtestDays, backtestHours, seriesFromDays, seriesFromOrders, seriesFromSample, withManualDays, normalizeSignals };

const CACHE = boundedCache({ max: 50 });
/** Everything in the signals, as a fingerprint: any change to any of them is a different result. */
const sigKey = (sig) => fingerprint(stable(sig));
/** Forget what is kept for one scope (a tenant's room) or, with none, everything. */
export function dropForecastCache(scope) { CACHE.drop(scope); PICKS.drop(scope); }

/**
 * Accuracy for a room's series: day, week, service, hour and intraday, Covercast against the current method.
 * Kept only under a `scope` (tenant and room on the server; a person's own tab in the browser).
 *
 * `picks`: the room's model pick, when one was made. The day figures then come
 * only from its report period (days that played no part in picking the model
 * or confirming it), and covers are scored with the model that runs. Sales
 * always run on V1. The hour, service and rest-of-day figures are that same
 * model split by the weekday's shape (what the live forecast shows), on days
 * outside the service and slot picks as well. With no pick (the browser's
 * sample path, or a room too young for one) the day figures are V1 scored from
 * the report period a pick would leave out (`reportStart`), so Labor and How
 * We Work show the same held-out figure signed in or not; a history too short
 * for three periods, and the hour figures, are scored whole, as before.
 * @param {any} series @param {{ scope?: string, signals?: any, picks?: any, prior?: any }} [opt]
 */
export function accuracyOf(series, { scope, signals, picks = null, prior = null } = {}) {
  const sig = normalizeSignals(signals);
  // With no pick (the browser's sample path) V1 is still scored on the same report period the server's pick leaves
  // out, so every page shows one held-out figure, never the whole window (B8.1, How We Work and Labor).
  const held = picks?.ready && picks.reportFrom ? { from: picks.reportFrom, model: picks.uses?.day ?? 'v1' } : null;
  const plainFrom = held ? null : reportStart(series.days, { signals });
  // Hours and services: the service and slot picks were made on hours on file for a shorter stretch, each with a report
  // period of its own (never before the room's). The latest of them is the first day no pick read.
  const hoursFrom = held ? [held.from, picks.tasks?.service?.reportFrom, picks.tasks?.slot?.reportFrom].filter((x) => typeof x === 'string').sort().at(-1) : null;
  const k = CACHE.key(scope, 'acc', VERSION, seriesPrint(series), sigKey(sig), ...(held ? [held.from, hoursFrom, held.model, ...priorKey(prior)] : [plainFrom]));
  const hit = CACHE.get(k);
  if (hit) return hit;
  const ctx = dayContext(sig);
  const out = {};
  for (const m of /** @type {const} */ (['covers', 'net'])) {
    const opt = held ? { ...ctx, from: held.from, model: m === 'covers' ? held.model : 'v1', ...(m === 'covers' && held.model === 'prior' ? { prior, net: PRIOR_HOOKS } : {}) } : ctx;
    // With no pick the day figures still start where a pick's report period would, on V1; the hours are as before.
    const dayOpt = held || !plainFrom ? opt : { ...ctx, from: plainFrom, model: 'v1' };
    out[m] = { days: backtestDays(series.days, m, dayOpt), hours: series.hours?.length ? backtestHours(series.days, series.hours, m, held ? { ...opt, from: hoursFrom } : ctx) : null };
  }
  return CACHE.set(k, out);
}

/** The Service page's record on a room (per service: hours, staffing, live), kept under the caller's scope. */
export function shiftPulseOf(series, { scope, rate, signals } = {}) {
  if (!series?.hours?.length) return null;
  const sig = normalizeSignals(signals);
  const k = CACHE.key(scope, 'sp', VERSION, seriesPrint(series), String(rate), sigKey(sig));
  const hit = CACHE.get(k);
  if (hit) return hit;
  const { special, closed } = dayContext(sig);
  return CACHE.set(k, backtestShiftPulse(series, { rate, special, closed }));
}

/** The covers-per-server-hour a room has shown it can handle, if measured. */
export const serverRate = (room) => measuredServiceRate(room?.levers?.serviceHours || [])?.coversPerServerHour ?? null;

/**
 * The network prior's functions, handed to the engine and the pick with a prior
 * (they cannot import network-prior.js themselves: it would close an import
 * cycle through seed.js and the Service page's reader).
 */
export const PRIOR_HOOKS = Object.freeze({ day: priorDay, shape: priorShape, young: pickPrior });

const PICKS = boundedCache({ max: 30 });
/** A network prior as part of a cache key; nothing at all when there is none, so every key stays as it was. */
const priorKey = (prior) => (prior ? [fingerprint(stable(prior))] : []);
/**
 * The per-task model pick for a room's series (the slow part), kept under the caller's scope. `prior`: restaurants like yours, when one is passed.
 * @param {any} series @param {{ scope?: string, signals?: any, prior?: any }} [opt]
 */
export function modelsOf(series, { scope, signals, prior = null } = {}) {
  const sig = normalizeSignals(signals);
  const k = PICKS.key(scope, 'pk', VERSION, seriesPrint(series), sigKey(sig), ...priorKey(prior));
  const hit = PICKS.get(k);
  if (hit) return hit;
  return PICKS.set(k, pickModels(series, prior ? { signals: sig, prior, net: PRIOR_HOOKS } : { signals: sig }));
}

/**
 * Prep for one forecast day: each item's units from the covers forecast × its
 * recent share of covers (4 same weekdays from daily counts, else 4 weeks),
 * sized by its own price and cost when the menu has them.
 */
export function prepFor(room, series, day, misses = []) {
  if (!day?.value) return [];
  const menu = new Map((room?.menu || []).map((m) => [m.name, m]));
  const share = new Map();
  if (series.items?.length) {
    const back = [1, 2, 3, 4].map((k) => addDays(day.iso, -7 * k));
    const cov = new Map(series.days.map((d) => [d.iso, d.covers]));
    const C = back.reduce((t, b) => t + (cov.get(b) ?? 0), 0);
    if (C > 0) for (const it of series.items) if (back.includes(it.iso)) share.set(it.item, (share.get(it.item) ?? 0) + it.qty / C);
  } else if (series.itemWeeks?.length) {
    const weeks = [...new Set(series.itemWeeks.map((w) => w.week))].sort().slice(-4);
    const cov = series.days.filter((d) => d.iso >= weeks[0] && d.iso < addDays(weeks.at(-1), 7)).reduce((t, d) => t + (d.covers ?? 0), 0);
    if (cov > 0) for (const w of series.itemWeeks) if (weeks.includes(w.week)) share.set(w.item, (share.get(w.item) ?? 0) + w.qty / cov);
  }
  // Kitchen prep only: drinks and other non-food lines are left out when the menu says so.
  const items = [...share].filter(([item, x]) => x > 0 && (!menu.get(item)?.cat || menu.get(item).cat === 'Food'))
    .map(([item, x]) => ({ item, forecast: day.value * x, price: menu.get(item)?.price ?? null, cost: menu.get(item)?.cost ?? null }));
  const from = series.items?.length ? 'days' : 'weeks';
  return prepPlan(items, misses).map((x) => ({ ...x, missesFrom: from })).sort((a, b) => b.forecast - a.forecast);
}

/**
 * The feeds a room's own days are judged against (lib/data/day-quality.js), read
 * from the room itself so the browser and the server judge the same days: the
 * stored feed states, and a Toast export's last day.
 */
export function qualityFeeds(room) {
  const out = Object.entries(room?.feeds && typeof room.feeds === 'object' ? room.feeds : {})
    .map(([name, v]) => ({ name, state: Array.isArray(v) ? String(v[0] ?? '') : String(v?.state ?? '') }))
    .filter((f) => f.state);
  const end = room?.fromToast?.end;
  if (typeof end === 'string' && end) {
    const at = out.findIndex((f) => f.name === 'Toast');
    const toast = { name: 'Toast', state: 'healthy', dataEnd: end };
    if (at >= 0) out[at] = toast; else out.push(toast);
  }
  return out;
}

/**
 * Last night's day-before call with and without the tune, for the room's
 * shadow ledger (lib/ai/train/shadow.js shadowLedger): `live` the call in
 * use, `candidate` the tuned call as it would have been made the day before,
 * with the drift fit only on the nights before it (never on last night's own
 * actual), whole-day or per service as applyTune applies it. Null with no
 * scored night.
 */
function lastNight(rows, tune, blocked, services) {
  const r = [...(rows || [])].reverse().find((x) => x && x.final > 0 && x.actual > 0 && !x.special && !x.closed && !blocked.has(x.iso));
  if (!r) return null;
  const since = tune?.regime?.shifted ? tune.regime.since : null;
  const drift = driftBefore(rows, r.iso, { blocked, services, since });
  const r1 = (n) => Math.round(n * 10) / 10;
  return { iso: r.iso, live: r1(r.final), candidate: r1(tunedCall(r, drift, { services, blocked })), actual: r.actual, model: TUNE_VERSION };
}

/**
 * Covercast's self-check for a room (lib/data/forecast/tune.js), kept under the
 * caller's scope: the day-before calls re-run on the room's own good days,
 * scored by kind of night and service, priced, the range checked and a change
 * of level looked for. `golden` (the room's frozen past nights, kept by Mise)
 * re-scores the same nights on every change, each night's tuned call using
 * only the drift fit on the nights before it.
 */
function tuneOf(s, { scope, sig, day, rate, costs, blocked, notes, cases, entries, detail, golden }) {
  const extra = fingerprint(stable({ day, rate, costs, notes, blocked: [...blocked].sort(), cases, entries, detail, golden }));
  const k = CACHE.key(scope, 'tune', VERSION, TUNE_VERSION, seriesPrint(s), sigKey(sig), extra);
  const hit = CACHE.get(k);
  if (hit) return hit;
  const rows = dayAheadRows(s, { signals: sig }) ?? [];
  const t = covercastTune(s, { rows, blocked, notes, asOf: day, rate, costs, detail, cases, entries, signals: sig });
  const services = detail?.services ?? null;
  const night = lastNight(rows, t, blocked, services);
  const first = rows[0]?.iso ?? null;
  // The fixed nights are picked from the days the walk scores, so they can be re-scored on every change.
  const pick = first ? goldenNights(s.days.filter((x) => x.iso >= first && !blocked.has(x.iso)), { asOf: day }) : [];
  let scored = null;
  if (Array.isArray(golden) && golden.length) {
    const want = new Set(golden);
    const since = t.regime?.shifted ? t.regime.since : null;
    // Each golden night's tuned call uses only what was known the day before it.
    const tuned = rows.filter((r) => want.has(r.iso)).map((r) => ({ iso: r.iso, actual: r.actual, final: tunedCall(r, driftBefore(rows, r.iso, { blocked, services, since }), { services, blocked }) }));
    scored = { live: scoreNights(rows, golden), candidate: scoreNights(tuned, golden) };
  }
  return CACHE.set(k, { ...t, night, golden: { pick, scored } });
}

/**
 * The tune with its corrections held back when the day's model is not V1:
 * the drift and the range check were measured on V1's own day-before calls,
 * so neither is applied to another model's forecast, the shadow ledger logs
 * the call actually served, and the facts say only what still applies.
 */
export function holdTune(tuned, model) {
  if (!model || model === 'v1') return tuned;
  const why = 'another model is in use';
  const hasDrift = Object.keys(tuned.drift || {}).length > 0;
  const hasWiden = (tuned.widen ?? 1) !== 1;
  if (!hasDrift && !hasWiden) return tuned;
  const facts = (tuned.facts || []).map((f) => {
    if (f?.id === 'forecast:scorecard') return scorecardFact(tuned.card, {});
    if (f?.id === 'forecast:calibration') return calibrationFact(tuned.range, tuned.claims, 1, { claim: tuned.card?.claim === 'Observed' ? 'Observed' : 'Simulated' });
    return f;
  }).filter(Boolean);
  const night = tuned.night ? { ...tuned.night, candidate: tuned.night.live } : null;
  const golden = tuned.golden?.scored ? { ...tuned.golden, scored: { ...tuned.golden.scored, candidate: tuned.golden.scored.live } } : tuned.golden;
  return {
    ...tuned, facts, night, golden,
    ...(hasDrift ? { drift: {}, driftHeld: why } : {}),
    ...(hasWiden ? { widen: 1, widenHeld: why } : {}),
  };
}

/**
 * Covercast for a room in the browser (sample rooms, or any series handed in).
 * models: pick the model per task (slower; the server always does).
 * live:   logged services with the host's counts ({ services: [...] }), costs and pilot from 'forecast.decisions'.
 * @param {any} room
 * scope:  who may share the slow parts (the server passes tenant and room; with none on the server nothing is kept).
 * notes:  the room's Trends notes ('trends.notes'): a note that the place changed can date a change of level.
 * cases:  the room's casebook cases from a real group's test windows, for the claim check (calibration.js).
 * detail: service- and hour-level actuals (lib/data/detail.js) once stored rows exist; std: the POS day's revisions.
 * golden: the room's frozen past nights (Mise keeps them), re-scored on every change.
 *
 * Before anything learns, the room's bad days are left out (lib/data/day-quality.js: a typo-looking day, a
 * partial or stale one, a corrected one still settling, a day marked closed that has sales); then the
 * self-check (tune.js) may correct a kind of night that keeps running high or low, widen a range that held
 * less than 8 nights in 10, and learn from the weeks since a clear change of level. On a sample room every
 * one of these is a no-op: the same series and the same forecast come back.
 * @param {{ scope?: string, series?: any, today?: string, days?: number, signals?: any, accuracy?: boolean, models?: boolean, live?: any, decisions?: any, prior?: any, notes?: any, cases?: any[], detail?: any, std?: any[] | null, golden?: string[] | null, trial?: { model: string | null, ready: boolean, nights?: number } | null }} [opt]
 */
export function covercastRoom(room, { series, today, days = 14, signals = {}, accuracy = true, models = false, live = null, decisions = null, scope, prior = null, notes = {}, cases = [], detail = null, std = null, golden = null, trial = null } = {}) {
  const sig = signals || {};
  const raw = withManualDays(series ?? seriesFromSample(room), sig.days || []);
  if (!raw?.days?.length) return { engine: ENGINE, ready: false, why: 'No days on file yet.' };
  const day = today ?? addDays(raw.days.at(-1).iso, 1);
  // Fix inputs first: a bad day is left out of everything that learns or scores (the same object back when none is).
  const q = dayQuality(raw, { asOf: day, feeds: qualityFeeds(room), closed: Array.isArray(sig.closures) ? sig.closures : [], notes: {}, std, special: normalizeSignals(sig).events.map((e) => e.date) });
  const s = cleanSeries(raw, q);
  if (!s?.days?.length) return { engine: ENGINE, ready: false, why: 'No days on file yet.' };
  const rate = serverRate(room);
  // An idle staffing hour is a server on the floor with no one to serve: priced at servers' own pay.
  const wage = [room?.levers?.serverWage, room?.levers?.wage].find((x) => Number.isFinite(x) && x > 0) ?? null;
  const costs = decisions?.costs?.shortHour > 0 ? { shortHour: decisions.costs.shortHour, idleHour: decisions.costs.idleHour ?? wage } : null;
  // `prior`: restaurants like yours (docs/NETWORK_LAYER.md 4.1). Only the server passes one, only for a real group's room.
  const picked = models ? modelsOf(s, prior ? { scope, signals: sig, prior } : { scope, signals: sig }) : null;
  // A new day model runs in shadow first (`trial`, real rooms only, kept by Mise): a pick other than V1 goes live only once it
  // has done better than V1 on SHADOW_NIGHTS real nights, beyond chance (lib/ai/train/shadow.js ledgerVerdict). Until then V1 runs
  // and the pick's call is kept beside it each night. With no trial (the sample, the browser) the pick runs as before.
  const want = picked?.uses?.day ?? 'v1';
  const onTrial = !!(trial && picked?.ready && want !== 'v1' && want !== 'prior');
  const waiting = onTrial && !(trial.model === want && trial.ready === true);
  const picks = waiting ? { ...picked, uses: { ...picked.uses, day: 'v1' }, waiting: want } : picked;
  const tuned = tuneOf(s, { scope, sig, day, rate, costs, blocked: q.blocked, notes: notes && typeof notes === 'object' ? notes : {}, cases: Array.isArray(cases) ? cases : [], entries: decisions?.entries ?? [], detail, golden });
  // Drift and the range check are measured on V1's day-before calls: when the pick runs another model, neither applies to it.
  const tune = holdTune(tuned, picks?.uses?.day);
  // After a clear change of level every product learns from the same weeks (covers, sales, the Service record, prep),
  // so a covers forecast is never paired with a sales one from the old level. The drift correction is covers-only.
  // Accuracy stays a record of all the good history. The same object as `s` on every sample room.
  const ts = tuneSeries(s, tune);
  const covers = applyTune(forecast(ts, 'covers', { today: day, days, signals: sig, rate, model: picks?.uses?.day ?? 'v1', ...(prior ? { prior, net: PRIOR_HOOKS } : {}) }), tune);
  const shiftPulse = shiftPulseOf(ts, { scope, rate, signals: sig });
  const logs = Array.isArray(live?.services) ? live.services : [];
  return {
    engine: ENGINE, version: VERSION, ready: true, today: day, rate, costs,
    covers,
    sales: forecast(ts, 'net', { today: day, days, signals: sig }),
    accuracy: accuracy ? accuracyOf(s, { scope, signals: sig, picks, prior }) : null,
    shiftPulse,
    models: picks,
    prep: covers.ready ? prepFor(room, ts, covers.days[0], picks?.tasks?.prep?.misses ?? []) : [],
    // The same prep for the first three forecast days, so the Kitchen's prep list can show today and tomorrow (additive).
    prepDays: covers.ready ? covers.days.slice(0, 3).map((x) => ({ iso: x.iso, weekday: x.weekday, covers: x.value, rows: prepFor(room, ts, x, picks?.tasks?.prep?.misses ?? []) })) : [],
    live: { learned: learnArrivals(logs), validation: backtestArrivals(logs) },
    decisions: {
      costs: costs ?? { shortHour: null, idleHour: wage, note: 'Set what a short server-hour costs you to size staffing by cost.' },
      staffing: costs ? Object.fromEntries(['lunch', 'dinner'].map((sv) => [sv, staffingCost(shiftPulse?.staffing?.[sv], costs)])) : null,
      pilot: pilotReport(decisions?.entries ?? []),
    },
    // Additive: which days were left out and why (counts), and the self-check with its facts for Sous.
    quality: { version: QUALITY_VERSION, counts: q.counts, blocked: [...q.blocked].sort(), days: q.days.filter((x) => !x.ok) },
    tune,
    // The day pick's shadow trial (additive; real rooms only): which model, whether V1 still runs, and last night's two calls.
    trial: onTrial ? { model: want, waiting, night: trialNight(s, sig, q.blocked, want) } : null,
  };
}

/** Last good night's day-before calls by V1 and by the model on trial, for the shadow ledger; null with none. */
function trialNight(s, sig, blocked, model) {
  const ctx = dayContext(normalizeSignals(sig));
  const night = [...s.days].reverse().find((d) => d.covers > 0 && !blocked.has(d.iso) && !ctx.special?.has?.(d.iso) && !ctx.closed?.has?.(d.iso));
  return night ? nightCalls(s.days, 'covers', { iso: night.iso, model, ...ctx }) : null;
}
