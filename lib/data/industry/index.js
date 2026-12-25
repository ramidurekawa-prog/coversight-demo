/**
 * Industry readers and Sous facts (docs/NETWORK_LAYER.md section 5.3). Pure.
 *
 * Points come from a feed (server/industry-feeds.ts) or a manual entry
 * (manual.js); this file merges and reads them. No value is ever typed in
 * here: with no point for a series, the reader says what is missing.
 * Industry data is per group and never pooled. No clock: `today` is a
 * parameter.
 *
 * IndustryPoint = { series, period, value: number | null, label?, asOf: 'YYYY-MM-DD', from: 'feed' | 'manual' }
 */

import { seriesById, wageSeriesFor } from './series.js';
import { MANUAL_PATH, isDay } from './manual.js';
import { RULES_AS_OF, wageAt } from '../pay-rules.js';

export { INDUSTRY_VERSION, FOOD_CATEGORIES, SERIES, seriesById, wageSeriesFor, eventSeriesFor, citySlug } from './series.js';
export { MANUAL_KEY, MANUAL_MAX, MANUAL_PATH, VALUE_RANGE, validateEntry, addEntry, entriesToPoints } from './manual.js';

const DAY_MS = 864e5;
/** Round to one place, the same both sides of zero. */
const round1 = (x) => (Math.sign(x) * Math.round(Math.abs(x) * 10)) / 10;
const dayMs = (iso) => Date.parse(`${iso}T12:00:00Z`);
const daysBetween = (a, b) => Math.round((dayMs(b) - dayMs(a)) / DAY_MS);

/**
 * The day a period stands for: a day is itself, a month is its last day (the
 * index covers the whole month), a year is January 1 (the day a yearly rate
 * usually starts). Null for anything else.
 */
export function periodDay(period) {
  if (typeof period !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(period)) return isDay(period) ? period : null;
  const m = /^(\d{4})-(\d{2})$/.exec(period);
  if (m) {
    const mo = +m[2];
    if (mo < 1 || mo > 12) return null;
    return new Date(Date.UTC(+m[1], mo, 0)).toISOString().slice(0, 10);
  }
  if (/^\d{4}$/.test(period)) return `${period}-01-01`;
  return null;
}

const pointOk = (p) => !!p && typeof p === 'object' && typeof p.series === 'string' && periodDay(p.period) !== null
  && (p.value === null || (typeof p.value === 'number' && Number.isFinite(p.value)))
  && isDay(p.asOf) && (p.from === 'feed' || p.from === 'manual' || p.from === 'rules');

const clean = (p) => {
  const out = { series: p.series, period: p.period, value: p.value, asOf: p.asOf, from: p.from };
  if (typeof p.label === 'string') out.label = p.label;
  return out;
};

const byPeriod = (a, b) => (a.series < b.series ? -1 : a.series > b.series ? 1 : 0)
  || (dayMs(periodDay(a.period)) - dayMs(periodDay(b.period))) || (a.period < b.period ? -1 : a.period > b.period ? 1 : 0);

/**
 * Feed and manual points as one list. A manual point wins over a feed point
 * for the same series and period (the owner corrected it). Malformed points
 * are dropped. Sorted by series, then period.
 */
export function mergePoints(feed, manual) {
  const map = new Map();
  for (const p of Array.isArray(feed) ? feed : []) if (pointOk(p) && p.from === 'feed') map.set(`${p.series}|${p.period}`, clean(p));
  for (const p of Array.isArray(manual) ? manual : []) if (pointOk(p) && p.from === 'manual') map.set(`${p.series}|${p.period}`, clean(p));
  return [...map.values()].sort(byPeriod);
}

/**
 * The feed points to keep after a run. A series whose feed answered this run
 * ('ok' with points) takes the new points; any other series keeps the feed
 * points stored before, so one failed fetch never wipes good data (they age
 * into 'stale' on their own). Manual points in `prev` are left out: the
 * caller merges the current entries on top with mergePoints().
 */
export function keepLastFeed(prev, statuses, fresh) {
  const now = (Array.isArray(fresh) ? fresh : []).filter((p) => pointOk(p) && p.from === 'feed');
  const answered = new Set(now.map((p) => p.series));
  for (const s of Array.isArray(statuses) ? statuses : []) if (s && s.state === 'ok' && typeof s.series === 'string') answered.add(s.series);
  const kept = (Array.isArray(prev) ? prev : []).filter((p) => pointOk(p) && p.from === 'feed' && !answered.has(p.series));
  return mergePoints([...kept, ...now], []);
}

/**
 * The day a period starts: a day is itself, a month its first day, a year
 * January 1. Used to tell whether a period is in effect yet.
 */
const periodStart = (period) => {
  const d = periodDay(period);
  if (!d) return null;
  return /^\d{4}-\d{2}$/.test(period) ? `${period}-01` : d;
};

/**
 * The most recent point of a series, or null. With `today`, a period that has
 * not started yet (an announced future rate) is skipped: it is not in effect.
 */
export function latest(points, seriesId, today) {
  const cut = isDay(today) ? dayMs(today) : null;
  let best = null;
  for (const p of Array.isArray(points) ? points : []) {
    if (!pointOk(p) || p.series !== seriesId) continue;
    if (cut !== null && dayMs(periodStart(p.period)) > cut) continue;
    if (!best || dayMs(periodDay(p.period)) > dayMs(periodDay(best.period))
      || (periodDay(p.period) === periodDay(best.period) && p.from === 'manual' && best.from !== 'manual')) best = p;
  }
  return best;
}

/**
 * How old a point is against its series' staleAfterDays. A calendar is
 * measured from when it was last entered (asOf); a figure is measured from the
 * day its period stands for, so an old month fetched today is still stale.
 */
export function staleness(point, def, today) {
  if (!point || !def || !isDay(today)) return { state: 'missing', ageDays: null };
  const from = def.kind === 'calendar' ? point.asOf : periodDay(point.period);
  if (!from || !isDay(from)) return { state: 'missing', ageDays: null };
  const ageDays = Math.max(0, daysBetween(from, today));
  return { state: ageDays > def.staleAfterDays ? 'stale' : 'fresh', ageDays };
}

const at = (points, seriesId, period) => {
  const hits = (Array.isArray(points) ? points : []).filter((p) => pointOk(p) && p.series === seriesId && p.period === period && typeof p.value === 'number');
  return hits.find((p) => p.from === 'manual') || hits[0] || null;
};

/**
 * Percent change of a series between two months, rounded to one place. Null
 * when either end is missing or the start is not above zero.
 */
export function changeOver(points, seriesId, { from, to } = {}) {
  const a = at(points, seriesId, from);
  const b = at(points, seriesId, to);
  if (!a || !b || !(a.value > 0)) return null;
  const pct = round1(((b.value / a.value) - 1) * 100);
  return { pct: Object.is(pct, -0) ? 0 : pct, from, to, asOf: a.asOf > b.asOf ? a.asOf : b.asOf };
}

const placeOf = (state, city) => {
  const st = String(state ?? '').trim().toUpperCase();
  const c = String(city ?? '').trim();
  return c ? `${c}, ${st}` : st;
};

/**
 * The confirmed rate from the dated rules tables (lib/data/labor-law/, read by
 * lib/data/pay-rules.js wageAt) as a point on the place's own series, so an
 * entered or fed rate and the tables are read the same way. The tables know
 * whether a city has its own rate, so a city with none gets the state's rate,
 * which is the one that applies there. Only a confirmed rate becomes a point;
 * an entered or fed rate for the same or a later period wins.
 */
export function rulePoints(state, city, today) {
  const def = wageSeriesFor(state, city);
  if (!def) return [];
  const w = wageAt({ state, city }, isDay(today) ? today : undefined);
  const t = w?.current?.trusted ? w.current : w?.sure;
  if (!t) return [];
  // A rate that has held for years (the federal $7.25) stands for the tables' own year, so its age is the tables' age.
  const year = `${RULES_AS_OF.slice(0, 4)}-01-01`;
  return [{ series: def.id, period: t.from > year ? t.from : year, value: t.rate, asOf: RULES_AS_OF, from: 'rules' }];
}

const withRules = (points, state, city, today) => [...(Array.isArray(points) ? points : []), ...rulePoints(state, city, today)];

/**
 * The minimum wage for a place: entered or fed, or else the confirmed rate in
 * the rules tables. A city asks for the city's own series: an entered state
 * figure is never assumed to apply in a city. With `today`, a rate that has
 * not started yet is not the one in effect.
 */
export function wageFloor(points, state, city, today) {
  const def = wageSeriesFor(state, city);
  const needs = `The current minimum wage for ${def ? placeOf(state, city) : 'this restaurant'}, from the state or city labor office.`;
  if (!def) return { value: null, needs };
  const p = latest(withRules(points, state, city, today).filter((x) => typeof x?.value === 'number'), def.id, today);
  if (!p) return { value: null, needs };
  return { value: p.value, period: p.period, asOf: p.asOf, from: p.from };
}

/**
 * What outside data is missing or out of date for this room: the food indexes
 * it buys and its minimum wage. Each says where to get it.
 */
export function industryNeeds(points, { state, city, categories = [], today } = {}) {
  const out = [];
  for (const cat of Array.isArray(categories) ? categories : []) {
    const def = seriesById(`food.index.${cat}`);
    if (!def) continue;
    const s = staleness(latest(points, def.id, today), def, today);
    if (s.state === 'fresh') continue;
    out.push({
      series: def.id,
      label: def.label,
      needs: s.state === 'missing'
        ? `The ${def.label.toLowerCase()} for the latest month, from the ${def.source.name}.`
        : `A newer month of the ${def.label.toLowerCase()}. The last one is ${s.ageDays} days old.`,
    });
  }
  const wdef = wageSeriesFor(state, city);
  if (!wdef) {
    out.push({ series: 'profile.state', label: 'Your state', needs: 'The state this restaurant is in, so its minimum wage can be looked up.' });
  } else {
    const p = latest(withRules(points, state, city, today).filter((x) => typeof x?.value === 'number'), wdef.id, today);
    const s = staleness(p, wdef, today);
    if (s.state !== 'fresh') {
      out.push({
        series: wdef.id,
        label: wdef.label,
        needs: s.state === 'missing'
          ? `The current minimum wage for ${placeOf(state, city)}, from the state or city labor office.`
          : `A check of the minimum wage for ${placeOf(state, city)}. The one on file is ${s.ageDays} days old.`,
      });
    }
  }
  return out;
}

const one = (n) => Math.abs(n).toFixed(1);
const noun = (def) => def.label.replace(/ prices, producer index$/, '').toLowerCase();

/**
 * Your supplier's price change for a category next to the market index over
 * the same months. supplierPct comes from the caller (model.js invoice
 * figures). Null when the index is missing or stale.
 */
export function supplierRiseFact({ category, supplierPct, from, to, points, today } = {}) {
  const def = seriesById(`food.index.${category}`);
  if (!def || def.kind !== 'food_index') return null;
  if (typeof supplierPct !== 'number' || !Number.isFinite(supplierPct)) return null;
  if (staleness(latest(points, def.id, today), def, today).state !== 'fresh') return null;
  const ch = changeOver(points, def.id, { from, to });
  if (!ch) return null;
  const sp = round1(supplierPct);
  const n = noun(def);
  const yours = sp > 0 ? `Your ${n} prices went up ${one(sp)}%.` : sp < 0 ? `Your ${n} prices went down ${one(sp)}%.` : `Your ${n} prices held flat.`;
  const market = ch.pct > 0 ? `The ${n} price index rose ${one(ch.pct)}% over the same months.` : ch.pct < 0 ? `The ${n} price index fell ${one(ch.pct)}% over the same months.` : `The ${n} price index held flat over the same months.`;
  const say = `${yours} ${market}`;
  return {
    id: `industry:${category}`,
    topic: 'purchasing',
    label: `${def.label.replace(/, producer index$/, '')} against the market`,
    go: 'purchasing',
    text: `${say} Months compared: ${from} to ${to}. Index from the ${def.source.name}, as of ${ch.asOf}.`,
    say,
    todo: sp > ch.pct ? 'Ask your supplier why your price rose faster than the market.' : '',
    claim: 'Observed',
  };
}

/**
 * The minimum wage on file for the room's place. States only an entered or fed
 * value, always as a summary to confirm with payroll. With none, it says what
 * to enter.
 */
export function wageFact(points, { state, city, today } = {}) {
  const def = wageSeriesFor(state, city);
  const place = def ? placeOf(state, city) : 'this restaurant';
  const w = wageFloor(points, state, city, today);
  const base = { id: 'industry:wage', topic: 'labor', label: 'Minimum wage', go: 'labour' };
  if (w.value === null) {
    return {
      ...base,
      text: `I don't have the minimum wage for ${place}. ${w.needs} ${MANUAL_PATH} Any rate is a summary to confirm with payroll.`,
      say: `I don't have the minimum wage for ${place}. With it, I can check your schedule against it.`,
      todo: 'Look up the current minimum wage with the state or city labor office.',
    };
  }
  const s = staleness(latest(withRules(points, state, city, today), def.id, today), def, today);
  const rate = `$${w.value.toFixed(2)} an hour`;
  const how = w.from === 'manual' ? 'you entered' : w.from === 'rules' ? `from the published rate (our wage rules, checked ${RULES_AS_OF})` : 'from the feed';
  const old = s.state === 'stale' ? ` It is ${s.ageDays} days old, so check it is still current.` : '';
  return {
    ...base,
    text: `The minimum wage on file for ${place} is ${rate}, ${how}, for ${w.period}, as of ${w.asOf}.${old} This is a summary to confirm with payroll.`,
    say: `The minimum wage on file for ${place} is ${rate}. This is a summary to confirm with payroll.`,
    todo: s.state === 'stale' ? 'Check the current rate with the state or city labor office.' : '',
    claim: 'Observed',
  };
}

const lead = (label) => label.charAt(0).toLowerCase() + label.slice(1);

/** One fact listing the outside data that is missing. Null when nothing is. */
export function industryNeedsFact(needs) {
  const list = (Array.isArray(needs) ? needs : []).filter((n) => n && typeof n.label === 'string' && typeof n.needs === 'string');
  if (!list.length) return null;
  const count = list.length === 1 ? 'one thing' : `${list.length} things`;
  return {
    id: 'industry:needs',
    topic: 'data',
    label: 'Outside data missing',
    go: 'inputs',
    text: `I'm missing ${count} from outside data. ${list.map((n) => n.needs).join(' ')} There is no place to enter them in the app yet.`,
    say: `I'm missing ${count} from outside data. Start with ${lead(list[0].label)}.`,
    todo: `Look up ${lead(list[0].label)}.`,
  };
}
