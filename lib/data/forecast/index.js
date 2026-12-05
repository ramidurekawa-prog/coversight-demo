/**
 * Covercast for one room, as the pages and the server both ask for it:
 * covers and sales ahead, plus how accurate it has been on this room.
 * The accuracy report is the slow part (about a tenth of a second a figure),
 * so it's kept per room and data day.
 */
import { measuredServiceRate } from '../levers.js';
import { addDays } from './calendar.js';
import { backtestDays, backtestHours, dayContext, ENGINE, forecast, normalizeSignals, reforecast, TUNING, VERSION } from './engine.js';
import { seriesFromDays, seriesFromOrders, seriesFromSample, withManualDays } from './series.js';
import { pilotReport, prepPlan, staffingCost } from './decisions.js';
import { arrivalsForecast, backtestArrivals, learnArrivals } from './live.js';
import { pickModels } from './select.js';
import { pickPrior, priorDay, priorShape } from './network-prior.js';
import { boundedCache, fingerprint, seriesPrint, stable } from './cache.js';
import { backtestShiftPulse, covercastPace, livePace, liveTuning, quarterCurve, servicePlanOf, shiftPulseDay } from './shift-pulse.js';

export { backtestShiftPulse, covercastPace, livePace, liveTuning, quarterCurve, servicePlanOf, shiftPulseDay };
export { arrivalsForecast, backtestArrivals, learnArrivals, pickModels, pilotReport, prepPlan, staffingCost };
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
 * outside the service and slot picks as well. With no pick nothing was chosen
 * on these days, and the whole window is scored as before.
 * @param {any} series @param {{ scope?: string, signals?: any, picks?: any, prior?: any }} [opt]
 */
export function accuracyOf(series, { scope, signals, picks = null, prior = null } = {}) {
  const sig = normalizeSignals(signals);
  const held = picks?.ready && picks.reportFrom ? { from: picks.reportFrom, model: picks.uses?.day ?? 'v1' } : null;
  // Hours and services: the service and slot picks were made on hours on file for a shorter stretch, each with a report
  // period of its own (never before the room's). The latest of them is the first day no pick read.
  const hoursFrom = held ? [held.from, picks.tasks?.service?.reportFrom, picks.tasks?.slot?.reportFrom].filter((x) => typeof x === 'string').sort().at(-1) : null;
  const k = CACHE.key(scope, 'acc', VERSION, seriesPrint(series), sigKey(sig), ...(held ? [held.from, hoursFrom, held.model, ...priorKey(prior)] : []));
  const hit = CACHE.get(k);
  if (hit) return hit;
  const ctx = dayContext(sig);
  const out = {};
  for (const m of /** @type {const} */ (['covers', 'net'])) {
    const opt = held ? { ...ctx, from: held.from, model: m === 'covers' ? held.model : 'v1', ...(m === 'covers' && held.model === 'prior' ? { prior, net: PRIOR_HOOKS } : {}) } : ctx;
    out[m] = { days: backtestDays(series.days, m, opt), hours: series.hours?.length ? backtestHours(series.days, series.hours, m, held ? { ...opt, from: hoursFrom } : ctx) : null };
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
 * Covercast for a room in the browser (sample rooms, or any series handed in).
 * models: pick the model per task (slower; the server always does).
 * live:   logged services with the host's counts ({ services: [...] }), costs and pilot from 'forecast.decisions'.
 * @param {any} room
 * scope:  who may share the slow parts (the server passes tenant and room; with none on the server nothing is kept).
 * @param {{ scope?: string, series?: any, today?: string, days?: number, signals?: any, accuracy?: boolean, models?: boolean, live?: any, decisions?: any, prior?: any }} [opt]
 */
export function covercastRoom(room, { series, today, days = 14, signals = {}, accuracy = true, models = false, live = null, decisions = null, scope, prior = null } = {}) {
  const sig = signals || {};
  const s = withManualDays(series ?? seriesFromSample(room), sig.days || []);
  if (!s?.days?.length) return { engine: ENGINE, ready: false, why: 'No days on file yet.' };
  const day = today ?? addDays(s.days.at(-1).iso, 1);
  const rate = serverRate(room);
  // `prior`: restaurants like yours (docs/NETWORK_LAYER.md 4.1). Only the server passes one, only for a real group's room.
  const picks = models ? modelsOf(s, prior ? { scope, signals: sig, prior } : { scope, signals: sig }) : null;
  const covers = forecast(s, 'covers', { today: day, days, signals: sig, rate, model: picks?.uses?.day ?? 'v1', ...(prior ? { prior, net: PRIOR_HOOKS } : {}) });
  const shiftPulse = shiftPulseOf(s, { scope, rate, signals: sig });
  // An idle staffing hour is a server on the floor with no one to serve: priced at servers' own pay.
  const wage = [room?.levers?.serverWage, room?.levers?.wage].find((x) => Number.isFinite(x) && x > 0) ?? null;
  const costs = decisions?.costs?.shortHour > 0 ? { shortHour: decisions.costs.shortHour, idleHour: decisions.costs.idleHour ?? wage } : null;
  const logs = Array.isArray(live?.services) ? live.services : [];
  return {
    engine: ENGINE, version: VERSION, ready: true, today: day, rate, costs,
    covers,
    sales: forecast(s, 'net', { today: day, days, signals: sig }),
    accuracy: accuracy ? accuracyOf(s, { scope, signals: sig, picks, prior }) : null,
    shiftPulse,
    models: picks,
    prep: covers.ready ? prepFor(room, s, covers.days[0], picks?.tasks?.prep?.misses ?? []) : [],
    live: { learned: learnArrivals(logs), validation: backtestArrivals(logs) },
    decisions: {
      costs: costs ?? { shortHour: null, idleHour: wage, note: 'Set what a short server-hour costs you to size staffing by cost.' },
      staffing: costs ? Object.fromEntries(['lunch', 'dinner'].map((sv) => [sv, staffingCost(shiftPulse?.staffing?.[sv], costs)])) : null,
      pilot: pilotReport(decisions?.entries ?? []),
    },
  };
}
