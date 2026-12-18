/**
 * Covercast grades the shape of each service, not only its total (engine
 * pass, 2026-12-10). The scorecard (scorecard.js) already scores each day,
 * lunch and dinner and corrects a kind of night that keeps running high or
 * low. Staffing turns on *when* guests come as much as how many, so this
 * scores the share of each dinner the hour forecast put in each part of it:
 *
 *   early dinner (4 to 6 pm), the peak (6 to 8), late dinner (8 on)
 *
 * against the share that came, night by night, by kind of night (lunch
 * against dinner is the scorecard's own service drift). When one part keeps
 * getting too much or too little of the dinner (the scorecard's own
 * gates: DRIFT_MIN nights, a t of DRIFT_T on the latest, the correction fit on
 * the older half cutting the miss on the newer half), the hours in that part
 * are moved by the miss (capped at SHAPE_CAP) and the dinner is put back to
 * its own total, so the day's call, each service and every week stay the
 * same numbers: only when in the evening the guests are expected moves.
 *
 * Reads only a real room's stored hours (detail.hours), never a sample, so
 * the sample's forecast is the very same object. Pure, no clock.
 */
import { addDays } from './calendar.js';
import { shapeFor } from './engine.js';
import { dayTypeOf, DAY_TYPE_WORDS, DRIFT_MIN, DRIFT_T } from './scorecard.js';

export const SHAPE_VERSION = 'shape-1';
/** The parts of a day graded, by the hour they start at. */
export const DINNER_FROM = 16;
export const PARTS = [
  { key: 'early', label: 'early dinner', from: 16, to: 18 },
  { key: 'peak', label: 'the dinner peak', from: 18, to: 20 },
  { key: 'late', label: 'late dinner', from: 20, to: 29 },
];
/** The most a shape correction moves one part's share, either way. */
export const SHAPE_CAP = 0.15;
/** A part under this share of the dinner on a night is too small to grade that night. */
const MIN_SHARE = 0.03;

const sum = (a) => a.reduce((s, x) => s + x, 0);
const mean = (a) => (a.length ? sum(a) / a.length : null);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const r3 = (x) => Math.round(x * 1000) / 1000;
const partOf = (hour) => PARTS.find((p) => hour >= p.from && hour < p.to)?.key ?? null;

/** detail.hours as the engine reads it: iso → hour → covers. Hours with unknown guests leave their day out. */
export function hourMap(hours) {
  const m = new Map();
  const bad = new Set();
  for (const h of Array.isArray(hours) ? hours : []) {
    if (!h?.iso || !Number.isFinite(h.hour)) continue;
    if (!Number.isFinite(h.covers) || h.covers < 0) { bad.add(h.iso); continue; }
    if (!m.has(h.iso)) m.set(h.iso, new Map());
    const d = m.get(h.iso);
    d.set(h.hour, (d.get(h.hour) ?? 0) + h.covers);
  }
  for (const iso of bad) m.delete(iso);
  return m;
}

/**
 * Each graded night's parts: the share the hour forecast gave it (from the
 * days before only, shapeFor) and the share that came.
 * @param {string[]} isos the nights the scorecard graded (plain nights only)
 * @param {Map<string, Map<number, number>>} detail
 */
export function shapeNights(isos, detail, { skip = new Set() } = {}) {
  const out = [];
  for (const iso of isos) {
    const act = detail.get(iso);
    const tot = act ? sum([...act.values()]) : 0;
    if (!(tot > 0) || skip.has(iso)) continue;
    const shape = shapeFor(detail, iso, { skip });
    if (!shape) continue;
    const dayType = dayTypeOf(iso);
    const wantDinner = sum([...shape.shares].filter(([h]) => partOf(h)).map(([, s]) => s));
    const gotDinner = sum([...act].filter(([h]) => partOf(h)).map(([, v]) => v));
    if (!(wantDinner > 0) || !(gotDinner > 0)) continue;
    for (const p of PARTS) {
      const want = sum([...shape.shares].filter(([h]) => partOf(h) === p.key).map(([, s]) => s)) / wantDinner;
      const got = sum([...act].filter(([h]) => partOf(h) === p.key).map(([, v]) => v)) / gotDinner;
      if (want < MIN_SHARE || got < MIN_SHARE) continue;
      out.push({ iso, dayType, part: p.key, want, got, logRatio: Math.log(want / got) });
    }
  }
  return out;
}

const missOf = (ns, mult = 1) => mean(ns.map((x) => Math.abs(x.got - x.want * mult)));

/**
 * Per kind of night and part, the shape correction that cleared every gate.
 * `mult` multiplies the part's share before the day is put back to its total.
 * @returns {Record<string, { mult: number, n: number, t: number, missBefore: number, missAfter: number }>}
 */
export function shapeCorrection(nights) {
  const groups = new Map();
  for (const x of nights || []) {
    const k = `${x.dayType}:${x.part}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  const out = {};
  for (const [k, all] of groups) {
    const ns = [...all].sort((a, b) => (a.iso < b.iso ? -1 : 1));
    if (ns.length < DRIFT_MIN) continue;
    const last = ns.slice(-DRIFT_MIN).map((x) => x.logRatio);
    const m = mean(last);
    const sd = Math.sqrt(sum(last.map((x) => (x - m) ** 2)) / (last.length - 1));
    const t = sd > 0 ? m / (sd / Math.sqrt(last.length)) : 0;
    if (!(Math.abs(t) >= DRIFT_T)) continue;
    const half = Math.floor(ns.length / 2);
    const older = ns.slice(0, half), newer = ns.slice(half);
    const mOld = mean(older.map((x) => x.logRatio));
    if (Math.sign(mOld) !== Math.sign(m)) continue;
    const cap = (lr) => clamp(Math.exp(-lr), 1 - SHAPE_CAP, 1 + SHAPE_CAP);
    const before = missOf(newer), after = missOf(newer, cap(mOld));
    if (!(after < before)) continue;
    const mult = r3(cap(m));
    if (mult === 1) continue;
    out[k] = { mult, n: ns.length, t: Math.round(t * 10) / 10, missBefore: r3(before), missAfter: r3(after) };
  }
  return out;
}

/** The grade per kind of night and part: nights and the average share missed, in points of the dinner. */
export function shapeCard(nights) {
  const by = {};
  for (const x of nights || []) {
    const k = `${x.dayType}:${x.part}`;
    (by[k] ??= []).push(x);
  }
  return Object.fromEntries(Object.entries(by).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, ns]) => [k, { n: ns.length, miss: r3(missOf(ns)), bias: r3(mean(ns.map((x) => x.want - x.got))) }]));
}

/**
 * One day's hours with the shape correction for its kind of night, the
 * dinner put back to its own total (and each hour's range scaled with it).
 * Lunch hours are never touched.
 * The same array when nothing applies.
 * @param {{ iso: string, hours?: any[] }} day @param {ReturnType<typeof shapeCorrection>} shape
 */
export function reshapeHours(day, shape) {
  const hours = day?.hours;
  if (!Array.isArray(hours) || !hours.length || !shape || !Object.keys(shape).length) return hours;
  const dt = dayTypeOf(day.iso);
  const mults = hours.map((h) => (partOf(h.hour) ? shape[`${dt}:${partOf(h.hour)}`]?.mult ?? 1 : null));
  if (mults.every((m) => m == null || m === 1)) return hours;
  const tot = sum(hours.map((h, i) => (mults[i] == null ? 0 : h.value || 0)));
  const moved = sum(hours.map((h, i) => (mults[i] == null ? 0 : (h.value || 0) * mults[i])));
  if (!(tot > 0) || !(moved > 0)) return hours;
  const k = tot / moved;
  return hours.map((h, i) => {
    if (mults[i] == null) return h;
    const f = mults[i] * k;
    return f === 1 ? h : { ...h, value: Math.round(h.value * f), low: Math.round(h.low * f), high: Math.round(h.high * f), reshaped: r3(f) };
  });
}

/**
 * The shape check as a Sous fact, or null with nothing graded.
 * Its claim follows the scorecard's: Simulated for re-run calls.
 */
export function shapeFact(card, corr, { claim = 'Simulated' } = {}) {
  const rows = Object.entries(card || {}).filter(([, s]) => s.n >= DRIFT_MIN);
  if (!rows.length) return null;
  const word = (k) => { const [dt, p] = k.split(':'); return `${PARTS.find((x) => x.key === p)?.label ?? p} on ${DAY_TYPE_WORDS[dt] ?? dt}`; };
  const fixes = Object.entries(corr || {}).sort((a, b) => Math.abs(b[1].mult - 1) - Math.abs(a[1].mult - 1));
  const pts = (x) => `${Math.round(Math.abs(x) * 100)} points`;
  let say = 'When in the evening guests come is landing where I expect.';
  let todo = 'Nothing to do.';
  if (fixes.length) {
    const [k, f] = fixes[0];
    say = `I kept putting too ${f.mult > 1 ? 'few' : 'many'} guests in ${word(k)}, so I moved them ${f.mult > 1 ? 'in' : 'out'}. The night’s total stays the same.`;
    todo = `Check who starts and leaves around ${word(k)}.`;
  }
  const text = `How well I place guests across the evening. ${rows.map(([k, s]) => `${word(k)}: off by ${pts(s.miss)} of dinner on average over ${s.n} nights`).join('; ')}.${fixes.length ? ` Moved: ${fixes.map(([k, f]) => `${word(k)} ${f.mult > 1 ? 'up' : 'down'} ${Math.round(Math.abs(f.mult - 1) * 100)}%`).join('; ')}.` : ''}`;
  return { id: 'forecast:shape', topic: 'forecast', label: 'When guests come', go: 'service', text, say, todo, claim: claim === 'Observed' ? 'Observed' : 'Simulated' };
}

/**
 * Everything the shape check knows about a room, from its graded nights.
 * Null without stored hours.
 * @param {string[]} isos @param {any[] | null | undefined} hours detail.hours
 */
export function shapeCheck(isos, hours, { blocked = new Set(), claim = 'Simulated' } = {}) {
  const detail = hourMap(hours);
  if (!detail.size) return null;
  const nights = shapeNights(isos, detail, { skip: blocked });
  if (!nights.length) return null;
  const card = shapeCard(nights);
  const correction = shapeCorrection(nights);
  return { version: SHAPE_VERSION, card, correction, fact: shapeFact(card, correction, { claim }) };
}
