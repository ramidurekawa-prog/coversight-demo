/**
 * The alternating-day test: one restaurant proves a change against its own
 * off days. No second location and no matched controls are needed, so a
 * single room can run it.
 *
 * The plan pairs the same weekday in consecutive weeks (two Tuesdays, two
 * Fridays) and puts the change on for one day of each pair and off for the
 * other. Which one is decided by a hash of the seed and the pair, never by
 * Math.random, so the whole plan is known the day the test is set up and can
 * be posted with the schedule (fair-workweek rules need that).
 *
 * The reading is the paired difference, improvement-signed like pilot.js:
 *   d_i = s × (on_i − off_i)        s = +1 when up is better, −1 when down is
 * with a two-sided 90% Student-t interval on the mean of d (t90 from
 * pilot.js, the same table the proof loop uses). Readings are the day's total
 * of the same metric a test window reads by the week, so a per-day difference
 * times the room's open days a week is the weekly move, and centsPerUnitWeek
 * prices it exactly as it does in measureEffect. Below MIN_PAIRS complete
 * pairs no range is shown and nothing is claimed. A day with no reading is
 * reported as missing and its pair left out; it is never filled in.
 *
 * Pure JS (no React, no server imports): screens, the server and tests
 * import it.
 */
import { t90 } from './pilot.js';

export const SWITCHBACK_VERSION = 'switchback-1';
/** Complete pairs needed before any range is shown or anything is claimed. */
export const MIN_PAIRS = 6;
export const MIN_WEEKS = 2;
export const MAX_WEEKS = 8;

/**
 * May an alternating-day result be booked and billed like a verified test
 * window? Yes (Ramidu, 2026-12-10, "fix all 3 of these in full": proof is a
 * wedge). The result carries the Causal claim (CV_CLAIM `cau`: measured
 * against the room's own Off days, picked ahead of time). `bookable()` gives
 * the cautious end of a result with enough pairs; the nightly proof pass
 * (server/proof.ts bookSwitchbacks) records a finished plan as a closed test
 * window after the guardrails a 28-day test meets, and billing reads only
 * verified windows (lib/data/billing.js billable: method 'switchback').
 */
export const SWITCHBACK_BILLABLE = true;

/** The CV_CLAIM key a result carries once it has enough pairs; 'none' before that. */
export const SWITCHBACK_CLAIM = 'cau';

export const SWITCHBACK_LABEL = 'Alternating days at this restaurant';
export const SWITCHBACK_EXPLAIN = 'The change runs on some days and not on matching days, picked ahead of time, and the difference between them is what the change did.';
/** The method's name as screens show it, beside pilot.js's METHOD_LABEL. */
export const switchbackLabel = SWITCHBACK_LABEL;
export const switchbackExplain = SWITCHBACK_EXPLAIN;

const DAY_MS = 86_400_000;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
/* Noon UTC, as live.js and apply.js read a date's weekday: no timezone can move it a day. */
const msOf = (iso) => Date.parse(`${iso}T12:00:00Z`);
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const validDate = (iso) => typeof iso === 'string' && ISO.test(iso) && Number.isFinite(msOf(iso)) && isoOf(msOf(iso)) === iso;
const finite = (x) => typeof x === 'number' && Number.isFinite(x);

/** FNV-1a with a final mix, so one changed character moves every bit. Deterministic everywhere. */
function hash32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * The schedule, known in full before the first day. Within each weekday the
 * weeks are paired in order (1 with 2, 3 with 4); one day of a pair is 'on',
 * the other 'off'. An odd week left over is 'off' and unpaired. A bad start
 * date or no open days gives an empty plan.
 *
 * @param {{ start: string, weeks: number, openDays: number[], seed: string }} input
 *   start YYYY-MM-DD; weeks 2..8 (clamped); openDays weekday numbers, 0 = Sunday;
 *   seed any string that stays with the test (its id).
 * @returns {{ version: string, start: string | null, weeks: number, seed: string,
 *   days: { date: string, weekday: number, arm: 'on' | 'off', pair: string | null }[],
 *   pairs: { id: string, weekday: number, on: string, off: string }[] }}
 */
export function planSwitchback({ start, weeks, openDays, seed } = {}) {
  const w = Math.min(MAX_WEEKS, Math.max(MIN_WEEKS, Number.isFinite(weeks) ? Math.floor(weeks) : MIN_WEEKS));
  const key = String(seed ?? '');
  const open = [...new Set((Array.isArray(openDays) ? openDays : []).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))];
  if (!validDate(start) || !open.length) return { version: SWITCHBACK_VERSION, start: validDate(start) ? start : null, weeks: w, seed: key, days: [], pairs: [] };
  const t0 = msOf(start);
  const days = [];
  const byWeekday = new Map();
  for (let i = 0; i < w * 7; i++) {
    const ms = t0 + i * DAY_MS;
    const weekday = new Date(ms).getUTCDay();
    if (!open.includes(weekday)) continue;
    const day = { date: isoOf(ms), weekday, arm: 'off', pair: null };
    days.push(day);
    if (!byWeekday.has(weekday)) byWeekday.set(weekday, []);
    byWeekday.get(weekday).push(day);
  }
  const pairs = [];
  for (const [weekday, list] of byWeekday) {
    for (let p = 0; p + 1 < list.length; p += 2) {
      const id = `${weekday}-${p / 2}`;
      /* A middle bit of the mixed hash decides which week of the pair gets the change. */
      const firstOn = ((hash32(`${key}|${id}`) >>> 15) & 1) === 1;
      const on = firstOn ? list[p] : list[p + 1];
      const off = firstOn ? list[p + 1] : list[p];
      on.arm = 'on';
      on.pair = id;
      off.pair = id;
      pairs.push({ id, weekday, on: on.date, off: off.date });
    }
  }
  pairs.sort((a, b) => (a.on < a.off ? a.on : a.off).localeCompare(b.on < b.off ? b.on : b.off));
  return { version: SWITCHBACK_VERSION, start, weeks: w, seed: key, days, pairs };
}

/**
 * Readings by date. A reading counts only with a finite value; one that says
 * it had no services (services 0) is a closed day, which is no reading. When
 * a date appears twice the later row wins.
 */
function readingMap(readings) {
  const by = new Map();
  for (const r of Array.isArray(readings) ? readings : []) {
    if (!r || typeof r.date !== 'string') continue;
    if (!finite(r.value) || (r.services != null && !(finite(r.services) && r.services > 0))) by.delete(r.date);
    else by.set(r.date, r.value);
  }
  return by;
}

const meanOf = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
/** Sample variance (n − 1). */
const varOf = (xs, m = meanOf(xs)) => xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);

/**
 * The measured effect of the change, from complete pairs only.
 *
 * Units are per day (the mean on-minus-off difference, improvement-signed).
 * Cents are a week's worth: units × daysPerWeek × centsPerUnitWeek, whole
 * cents. With fewer than MIN_PAIRS complete pairs the mean so far is still
 * returned in pointUnits, but the range is unbounded, every cent figure is 0
 * and the claim is 'none': nothing is claimed. weeklyCents is the cautious
 * (low) end of the range, never below 0. It is a measured figure to show, not
 * a booked one: see bookable() and server/proof.ts bookSwitchbacks.
 *
 * @param {{ plan: ReturnType<typeof planSwitchback>, readings: { date: string, value: number, services?: number }[],
 *   direction: 'up' | 'down', centsPerUnitWeek: number | null, daysPerWeek?: number }} input
 *   daysPerWeek defaults to the number of weekdays in the plan.
 */
export function analyzeSwitchback({ plan, readings, direction, centsPerUnitWeek, daysPerWeek } = {}) {
  const days = plan?.days ?? [];
  const by = readingMap(readings);
  const missing = days.filter((d) => !by.has(d.date)).map((d) => d.date);
  const sign = direction === 'up' ? 1 : -1;
  const used = [];
  for (const p of plan?.pairs ?? []) {
    if (!by.has(p.on) || !by.has(p.off)) continue;
    used.push({ id: p.id, weekday: p.weekday, on: p.on, off: p.off, diff: sign * (by.get(p.on) - by.get(p.off)) });
  }
  const n = used.length;
  const perWeek = finite(daysPerWeek) && daysPerWeek > 0 ? daysPerWeek : new Set(days.map((d) => d.weekday)).size;
  const priced = finite(centsPerUnitWeek) && perWeek > 0;
  const enough = n >= MIN_PAIRS;
  const d = used.map((u) => u.diff);
  const mean = n ? meanOf(d) : 0;
  const sdPair = n >= 2 ? Math.sqrt(varOf(d, mean)) : null;
  /* One pair has no spread to measure, and below MIN_PAIRS the range is too wide to mean anything: show none. */
  const half = enough ? t90(n - 1) * (sdPair / Math.sqrt(n)) : Number.POSITIVE_INFINITY;
  const lowUnits = mean - half;
  const highUnits = mean + half;
  const claimed = enough && priced;
  const cents = (u) => (claimed && Number.isFinite(u) ? Math.round(u * perWeek * centsPerUnitWeek) : 0);
  const lowCents = cents(lowUnits);
  return {
    method: 'switchback',
    version: SWITCHBACK_VERSION,
    n,
    pairsPlanned: (plan?.pairs ?? []).length,
    pointUnits: mean, lowUnits, highUnits,
    pointCents: cents(mean), lowCents, highCents: cents(highUnits),
    weeklyCents: Math.max(0, lowCents),
    enough,
    missing,
    sdPair,
    /* The smallest per-day change this many pairs could show, or null before there is a spread to measure. */
    detectableUnits: sdPair == null ? null : minDetectable({ sdPair, pairs: n }),
    daysPerWeek: perWeek,
    claim: claimed ? SWITCHBACK_CLAIM : 'none',
    pairs: used,
  };
}

/**
 * The smallest per-day effect a test with this many pairs could tell from
 * noise at 90%: t90(pairs − 1) × sdPair / √pairs. So a screen can say "this
 * test can see a change of X or more" before it starts (sdPair from the
 * room's history) or while it runs. Null when it cannot be worked out.
 * @param {{ sdPair: number, pairs: number }} input
 * @returns {number | null}
 */
export function minDetectable({ sdPair, pairs } = {}) {
  if (!finite(sdPair) || sdPair < 0 || !Number.isInteger(pairs) || pairs < 2) return null;
  return (t90(pairs - 1) * sdPair) / Math.sqrt(pairs);
}

/** How often a planned test should catch a change of the size it promises. */
export const CATCH_RATE = 0.8;
/* 0.84 in theory; real daily sales have heavier tails, so it is set to 1.0, which caught a change of the promised size
   80% of the time on 24 real stores (600 tests each at 4 and 8 weeks; the old half-way size caught 52%). */
const Z_CATCH = 1.0;

/**
 * The smallest change per day a test of `pairs` pairs catches CATCH_RATE of
 * the time (minDetectable is the size it catches only half the time). On real
 * sales with no change made (2026-12-10, 24 stores), an 8-week test caught a
 * 10% change 84-87% of the time and a 5% change only about 40%: promise the
 * size it catches, not the size it might.
 * @param {{ sdPair: number, pairs: number }} input
 * @returns {number | null}
 */
export function minCatchable({ sdPair, pairs } = {}) {
  if (!finite(sdPair) || sdPair < 0 || !Number.isInteger(pairs) || pairs < 2) return null;
  return ((t90(pairs - 1) + Z_CATCH) * sdPair) / Math.sqrt(pairs);
}

/**
 * Cents a week this result may book and bill: the cautious end of a result
 * with enough pairs, never below 0 (0 if SWITCHBACK_BILLABLE is ever turned off).
 */
export function bookable(result) {
  if (!SWITCHBACK_BILLABLE) return 0;
  return result?.method === 'switchback' && result.enough && finite(result.weeklyCents) ? Math.max(0, result.weeklyCents) : 0;
}

/**
 * Does the change linger into the next day? Off days that come right after an
 * on day (the previous open day in the plan) are compared with the other off
 * days: the difference of their means against a two-sided 90% t interval
 * (unequal variances, the smaller group's degrees of freedom). If the
 * difference is outside the noise, the off days are not a clean comparison
 * and the measured effect is probably understated or overstated. It is a
 * plain mean comparison, so weekday mix can hide or mimic carryover in a
 * short test; it flags, it does not correct.
 *
 * @returns {{ suspected: boolean, checked: boolean, after: number, other: number,
 *   diffUnits: number | null, halfUnits: number | null, note: string }}
 *   after/other count the off days in each group; diffUnits is after minus other, raw units.
 */
export function carryoverCheck(plan, readings) {
  const by = readingMap(readings);
  const days = plan?.days ?? [];
  const after = [];
  const other = [];
  for (let i = 0; i < days.length; i++) {
    const day = days[i];
    if (day.arm !== 'off' || !by.has(day.date)) continue;
    (i > 0 && days[i - 1].arm === 'on' ? after : other).push(by.get(day.date));
  }
  const base = { suspected: false, checked: false, after: after.length, other: other.length, diffUnits: null, halfUnits: null };
  if (after.length < 2 || other.length < 2) {
    return { ...base, note: 'Not enough off days yet to tell whether the change carries into the next day.' };
  }
  const diffUnits = meanOf(after) - meanOf(other);
  const halfUnits = t90(Math.min(after.length, other.length) - 1) * Math.sqrt(varOf(after) / after.length + varOf(other) / other.length);
  const suspected = Math.abs(diffUnits) > halfUnits;
  return {
    ...base, checked: true, suspected, diffUnits, halfUnits,
    note: suspected
      ? 'Off days right after an on day look different from the other off days, so the change may be carrying into the next day. Read this result with care.'
      : 'Off days right after an on day look like the other off days. No sign the change carries into the next day.',
  };
}
