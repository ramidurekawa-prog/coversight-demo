/**
 * Manual industry entries (docs/NETWORK_LAYER.md section 5.2). Pure.
 *
 * Every feed has a manual path: an owner or manager copies a value from the
 * source (the state labor office, the price index page) and enters it here.
 * Entries are kept per group under the `industry.entries` action key and are
 * never pooled. A label is allowed on local events only.
 *
 * The bounds below are shape checks (is this plausibly an index, an hourly
 * rate) and say nothing about what the value should be.
 */

import { seriesById } from './series.js';

export const MANUAL_KEY = 'industry.entries';
export const MANUAL_MAX = 200;
/**
 * What owner copy says about the manual path. The action key and route exist,
 * but no screen writes `industry.entries` yet (NETWORK_LAYER.md open question
 * 3), so the copy never sends anyone to a form. Change this one line when the
 * form lands.
 */
export const MANUAL_PATH = 'There is no place to enter it in the app yet.';
export const VALUE_RANGE = Object.freeze({ index: Object.freeze([0, 10000]), usd_per_hour: Object.freeze([0, 200]), dates: null });

const ID_RE = /^[\w-]{1,40}$/;
const ENTRY_KEYS = new Set(['id', 'series', 'period', 'value', 'label', 'asOf', 'at']);
const LABEL_MAX = 60;

const realDate = (y, m, d) => {
  const t = Date.UTC(y, m - 1, d);
  const x = new Date(t);
  return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d;
};
const okYear = (y) => y >= 1900 && y <= 2100;

/** Is `s` a real 'YYYY-MM-DD' date? */
export function isDay(s) {
  const m = typeof s === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return !!m && okYear(+m[1]) && realDate(+m[1], +m[2], +m[3]);
}
const isMonth = (s) => {
  const m = typeof s === 'string' && /^(\d{4})-(\d{2})$/.exec(s);
  return !!m && okYear(+m[1]) && +m[2] >= 1 && +m[2] <= 12;
};
const isYear = (s) => typeof s === 'string' && /^\d{4}$/.test(s) && okYear(+s);
const isIsoTime = (s) => typeof s === 'string' && s.length <= 40 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(s) && Number.isFinite(Date.parse(s));

/** Which period forms a cadence takes. */
function periodOk(cadence, p) {
  if (cadence === 'monthly') return isMonth(p);
  if (cadence === 'yearly') return isYear(p) || isDay(p);   // a year, or the day a new rate took effect
  if (cadence === 'event') return isDay(p);
  return false;
}

/** Check one entry's shape. Never says whether a value is right, only whether it is the right kind of value. */
export function validateEntry(e) {
  const errors = [];
  if (!e || typeof e !== 'object' || Array.isArray(e)) return { ok: false, errors: ['Entry must be an object.'] };
  for (const k of Object.keys(e)) if (!ENTRY_KEYS.has(k)) errors.push(`Unknown field: ${String(k).slice(0, 20)}.`);
  if (typeof e.id !== 'string' || !ID_RE.test(e.id)) errors.push('id must be 1 to 40 letters, digits, _ or -.');
  const def = seriesById(e.series);
  if (!def) errors.push('series is not a known industry series.');
  else if (def.id === 'calendar.holidays.US') errors.push('US holidays come from the calendar rules and cannot be entered.');
  if (def && !periodOk(def.cadence, e.period)) {
    errors.push(def.cadence === 'monthly' ? 'period must be a month, YYYY-MM.' : def.cadence === 'yearly' ? 'period must be a year, YYYY, or the day it took effect, YYYY-MM-DD.' : 'period must be a day, YYYY-MM-DD.');
  }
  if (def) {
    const range = VALUE_RANGE[def.unit];
    if (range === null) {
      if (e.value !== null) errors.push('value must be empty for a date.');
    } else if (typeof e.value !== 'number' || !Number.isFinite(e.value)) {
      errors.push('value must be a number.');
    } else if (e.value < range[0] || e.value > range[1]) {
      errors.push(`value is out of range for ${def.unit === 'index' ? 'an index' : 'an hourly rate'}.`);
    }
    if (e.label !== undefined) {
      if (def.id.startsWith('calendar.events.')) {
        // eslint-disable-next-line no-control-regex
        if (typeof e.label !== 'string' || !e.label.trim() || e.label.length > LABEL_MAX || /[\u0000-\u001f\u007f]/.test(e.label)) errors.push(`label must be 1 to ${LABEL_MAX} plain characters.`);
      } else errors.push('label is only allowed on local events.');
    }
  }
  if (!isDay(e.asOf)) errors.push('asOf must be a day, YYYY-MM-DD.');
  if (!isIsoTime(e.at)) errors.push('at must be an ISO time.');
  return { ok: errors.length === 0, errors };
}

const iso = (now) => (now instanceof Date ? now : new Date(now)).toISOString();

/**
 * Add an entry. Replaces any entry for the same series and period, keeps the
 * newest MANUAL_MAX (by `at`), and drops anything already in the list that is
 * not a valid entry. `at` is set from `now`. Throws on an invalid entry.
 */
export function addEntry(list, e, now) {
  const entry = { ...e, at: iso(now) };
  const v = validateEntry(entry);
  if (!v.ok) throw new Error(`Invalid industry entry: ${v.errors.join(' ')}`);
  const kept = (Array.isArray(list) ? list : []).filter((x) => validateEntry(x).ok && !(x.series === entry.series && x.period === entry.period) && x.id !== entry.id);
  const all = [...kept, entry];
  // Newest first by `at`, ties broken by position (later added counts as newer).
  const ranked = all.map((x, i) => ({ x, i })).sort((a, b) => (Date.parse(b.x.at) - Date.parse(a.x.at)) || (b.i - a.i)).slice(0, MANUAL_MAX);
  return ranked.sort((a, b) => a.i - b.i).map((r) => r.x);
}

/** Valid entries as industry points (from: 'manual'). Invalid ones are dropped. */
export function entriesToPoints(list) {
  return (Array.isArray(list) ? list : []).filter((x) => validateEntry(x).ok).map((x) => {
    const p = { series: x.series, period: x.period, value: x.value, asOf: x.asOf, from: 'manual' };
    if (x.label !== undefined) p.label = x.label.trim();
    return p;
  });
}
