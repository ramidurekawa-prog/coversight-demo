/**
 * Noticing when the restaurant changes. A new menu, a new chef, a remodel or
 * new hours can move a room's covers to a new level; the forecast then
 * learns slowly from weeks that describe a place that no longer exists.
 *
 * The test, over the last REGIME_LOOK_WEEKS weeks:
 *  1. Where did the level most clearly change? Each day against its
 *     weekday's usual (so a busy Saturday is not a shift), split where the
 *     days before and after differ most, leaving at least REGIME_BASE_WEEKS
 *     before and REGIME_RECENT_WEEKS after.
 *  2. Did it really? The days since against the median of the same weekday
 *     in the REGIME_BASE_WEEKS weeks before: REGIME_MIN_SHIFT or more, clear
 *     (a t of REGIME_T), and at least 3 of the latest 4 weeks on that side.
 * With a year on file (YEAR_SHARE of the days), every day is first read
 * against the same weekday a year before, so a season is not a change.
 * Searching for the split (rather than comparing fixed windows) keeps a
 * change recognised as its weeks pile up, so the forecast does not flip back
 * to the old level once the change is 8 weeks old. A change older than
 * REGIME_LOOK_WEEKS − REGIME_BASE_WEEKS weeks is just the room's level.
 *
 * A note on Trends that says the place changed ("We changed something")
 * moves `since` to that week only when the covers moved the same way after
 * it, clearly; a note on its own never triggers anything.
 *
 * Once shifted, and once there are enough days since (the caller's
 * minDays), regimeSeries gives the days since the change plus a
 * REGIME_HALF_LIFE_DAYS lead-in. The forecast learns from them only when
 * that would have forecast the days since better (tune.js relearnHolds),
 * and then says it is relearning.
 *
 * Pure: no clock (`asOf` is passed), nothing random.
 */
import { addDays, daysBetween, holidayOn, isIso, wdOf } from './calendar.js';
import { CAUSES as TREND_CAUSES } from '../page/trends.js';

export const REGIME_VERSION = 'regime-1';
export const REGIME_RECENT_WEEKS = 4;
export const REGIME_BASE_WEEKS = 8;
export const REGIME_LOOK_WEEKS = 26;
export const REGIME_MIN_SHIFT = 0.15;
export const REGIME_T = 3;
export const REGIME_HALF_LIFE_DAYS = 28;
/** Share of the window's days with the same weekday a year before on file, to read the window against last year. */
export const YEAR_SHARE = 0.75;
/** Trends causes that mean the place itself changed (menu, prices, staffing, hours). The rest (one-off, season, data, looking) never move `since`. */
export const PLACE_CHANGED = Object.freeze(TREND_CAUSES.filter((c) => c.value === 'change').map((c) => c.value));

const sum = (a) => a.reduce((s, x) => s + x, 0);
const mean = (a) => (a.length ? sum(a) / a.length : 0);
const variance = (a) => { const m = mean(a); return a.length > 1 ? sum(a.map((x) => (x - m) ** 2)) / (a.length - 1) : 0; };
const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const r1 = (x) => Math.round(x * 10) / 10;
const r3 = (x) => Math.round(x * 1000) / 1000;
/** Welch t for a difference of means. */
const tOf = (a, b) => {
  const se = Math.sqrt(variance(a) / a.length + variance(b) / b.length);
  return se > 0 ? (mean(a) - mean(b)) / se : 0;
};
const group = (rows, key) => { const m = new Map(); for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };

const NONE = (weeks = 0, basis = 'weeks') => ({ version: REGIME_VERSION, shifted: false, since: null, size: 0, t: 0, cause: 'level', weeks, basis });

/**
 * The level test from a split day: the days since against the same weekdays
 * in the REGIME_BASE_WEEKS weeks before it. Null when there is too little.
 */
function levelFrom(days, since, asOf) {
  const baseFrom = addDays(since, -7 * REGIME_BASE_WEEKS);
  const base = days.filter((d) => d.iso >= baseFrom && d.iso < since);
  const after = days.filter((d) => d.iso >= since);
  const usual = new Map([...group(base, (d) => wdOf(d.iso))].filter(([, v]) => v.length >= 4).map(([w, v]) => [w, median(v.map((d) => d.covers))]));
  const x = (d) => Math.log(d.covers / usual.get(wdOf(d.iso)));
  const xb = base.filter((d) => usual.has(wdOf(d.iso))).map(x);
  const xa = after.filter((d) => usual.has(wdOf(d.iso))).map((d) => ({ iso: d.iso, x: x(d) }));
  if (xb.length < 20 || xa.length < 14) return null;
  const diff = mean(xa.map((d) => d.x)) - mean(xb);
  const mb = mean(xb);
  // The latest 4 weeks, each on its own: on the same side as the shift?
  const wk = [...group(xa.filter((d) => daysBetween(d.iso, asOf) <= 7 * REGIME_RECENT_WEEKS), (d) => Math.floor((daysBetween(d.iso, asOf) - 1) / 7)).values()];
  return {
    diff, size: Math.exp(diff) - 1, t: tOf(xa.map((d) => d.x), xb),
    sameSide: wk.filter((a) => Math.sign(mean(a.map((d) => d.x)) - mb) === Math.sign(diff)).length,
  };
}

/**
 * @param {{ days: { iso: string, covers?: number|null }[] } | null} series
 * @param {{ asOf: string, blocked?: Set<string>, notes?: Record<string, { cause: string, text?: string }> }} opt
 * @returns {{ version: string, shifted: boolean, since: string|null, size: number, t: number, cause: 'said'|'level', said?: string, weeks: number, basis: 'year'|'weeks' }}
 */
export function detectRegime(series, { asOf, blocked = new Set(), notes = {} }) {
  if (!isIso(asOf) || !series?.days?.length) return NONE();
  const lookFrom = addDays(asOf, -7 * REGIME_LOOK_WEEKS);
  const plain = (d) => d && d.covers > 0 && !blocked.has(d.iso) && !holidayOn(d.iso);
  const raw = series.days.filter((d) => d.iso >= lookFrom && d.iso < asOf && plain(d)).sort((a, b) => (a.iso < b.iso ? -1 : 1));
  // With a year on file, each day is read against the same weekday a year before (364 days), so the
  // season (a patio summer, a quiet January) is not taken for a change; without one, the days as they are.
  const byIso = new Map(series.days.map((d) => [d.iso, d]));
  const yearAgo = raw.map((d) => ({ d, y: byIso.get(addDays(d.iso, -364)) })).filter(({ y }) => plain(y));
  const basis = raw.length && yearAgo.length >= YEAR_SHARE * raw.length ? 'year' : 'weeks';
  const days = basis === 'year' ? yearAgo.map(({ d, y }) => ({ iso: d.iso, covers: d.covers / y.covers })) : raw;
  // 1. Where: each day against its weekday's average over the window (in logs), split where before and after differ most.
  const wdMean = new Map([...group(days, (d) => wdOf(d.iso))].filter(([, v]) => v.length >= 4).map(([w, v]) => [w, mean(v.map((d) => Math.log(d.covers)))]));
  const xs = days.filter((d) => wdMean.has(wdOf(d.iso))).map((d) => ({ iso: d.iso, x: Math.log(d.covers) - wdMean.get(wdOf(d.iso)) }));
  const earliest = addDays(lookFrom, 7 * REGIME_BASE_WEEKS), latest = addDays(asOf, -7 * REGIME_RECENT_WEEKS);
  let since = null, best = -1;
  const pre = [0];
  for (const d of xs) pre.push(pre.at(-1) + d.x);
  for (let k = 1; k < xs.length; k++) {
    if (xs[k].iso < earliest || xs[k].iso > latest) continue;
    const nb = k, na = xs.length - k;
    const s = Math.abs((pre[xs.length] - pre[k]) / na - pre[k] / nb) * Math.sqrt((nb * na) / xs.length);
    if (s > best) { best = s; since = xs[k].iso; }
  }
  if (!since) return NONE(0, basis);
  // 2. Whether: the level test from that day.
  const lv = levelFrom(days, since, asOf);
  const weeks = Math.ceil(daysBetween(since, asOf) / 7);
  if (!lv) return NONE(weeks, basis);
  const shifted = Math.abs(lv.size) >= REGIME_MIN_SHIFT && Math.abs(lv.t) >= REGIME_T && lv.sameSide >= 3;
  if (!shifted) return { ...NONE(weeks, basis), size: r3(lv.size), t: r1(lv.t) };
  // A person's note that the place changed, inside the window, when the covers after it moved the same way, clearly.
  const said = Object.entries(notes || {})
    .map(([k, n]) => ({ iso: k.slice(0, 10), n }))
    .filter(({ iso, n }) => isIso(iso) && PLACE_CHANGED.includes(n?.cause) && iso >= earliest && iso <= latest)
    .sort((a, b) => Math.abs(daysBetween(a.iso, since)) - Math.abs(daysBetween(b.iso, since)) || (a.iso < b.iso ? -1 : 1))
    .map(({ iso, n }) => ({ iso, n, lv: levelFrom(days, iso, asOf) }))
    .find(({ lv: l }) => l && Math.sign(l.diff) === Math.sign(lv.diff) && Math.abs(l.size) >= REGIME_MIN_SHIFT && Math.abs(l.t) >= REGIME_T);
  // The note explains the change and is kept beside it (`noted`), but `since` stays the day the covers
  // themselves say: the series the forecast learns from must not depend on a note only the server reads.
  return {
    version: REGIME_VERSION, shifted: true, since, size: r3(lv.size), t: r1(lv.t), cause: said ? 'said' : 'level',
    // The cause's own label, never the typed text (a note can name someone).
    ...(said ? { said: TREND_CAUSES.find((c) => c.value === said.n.cause)?.label || 'We changed something', noted: said.iso } : {}),
    weeks: Math.ceil(daysBetween(since, asOf) / 7), basis,
  };
}

/** Days on file from `since` on. */
const daysSince = (series, since) => series.days.filter((d) => d.iso >= since).length;

/**
 * The series the forecast should learn from: once shifted and with `minDays`
 * days since the change, only the days from REGIME_HALF_LIFE_DAYS before it
 * on (days, hours, quarters and items alike). Otherwise the same object.
 * @param {any} series @param {ReturnType<typeof detectRegime>} regime @param {{ minDays: number }} opt
 */
export function regimeSeries(series, regime, { minDays }) {
  if (!series?.days?.length || !regime?.shifted || !isIso(regime.since) || !(minDays > 0)) return series;
  if (daysSince(series, regime.since) < minDays) return series;
  const cut = addDays(regime.since, -REGIME_HALF_LIFE_DAYS);
  const keep = (rows) => (Array.isArray(rows) ? rows.filter((r) => r.iso >= cut) : rows);
  return {
    ...series,
    days: keep(series.days), hours: keep(series.hours), quarters: keep(series.quarters), items: keep(series.items),
    itemWeeks: Array.isArray(series.itemWeeks) ? series.itemWeeks.filter((w) => w.week >= addDays(cut, -6)) : series.itemWeeks,
    learnFrom: cut,
  };
}


const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayLabel = (iso) => `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}`;

/**
 * The shift as a Sous fact; null when nothing shifted. `relearning`: whether
 * the forecast already learns from the weeks since; `held`: false when the
 * check that it would forecast better failed (else it says it will relearn
 * once there are enough weeks).
 * @param {ReturnType<typeof detectRegime>} regime @param {{ relearning?: boolean, held?: boolean | null }} [opt]
 */
export function regimeFact(regime, { relearning: on = true, held = null } = {}) {
  if (!regime?.shifted || !regime.since) return null;
  const p = Math.round(Math.abs(regime.size) * 100);
  const dir = regime.size > 0 ? 'up' : 'down';
  const when = dayLabel(regime.since);
  const next = on ? 'I am relearning from the weeks since then.'
    : held === false ? 'Learning from only those weeks did not forecast better, so I still use all your history.'
      : 'I will relearn from the weeks since then once there are enough of them.';
  const say = `Your covers moved ${dir} about ${p}% since ${when}. ${next}`;
  const todo = regime.cause === 'said' ? 'Nothing to do. Your note on Trends told me why.' : 'If something changed (menu, chef, hours), add a note on Trends so I know why.';
  const why = (regime.cause === 'said' ? ` You noted a change that week: "${regime.said}".` : '')
    + (regime.basis === 'year' ? '' : ' With no year on file I cannot tell a change from the season.');
  const text = `${say} Across the ${regime.weeks} weeks since, covers sat ${p}% ${regime.size > 0 ? 'above' : 'below'} the same weekdays in the 8 weeks before${regime.basis === 'year' ? ', each read against the same weekday a year earlier so the season is not taken for a change' : ''}, and at least 3 of those weeks were on that side.${why}`;
  return { id: 'forecast:regime', topic: 'forecast', label: 'Covers moved to a new level', go: 'trends', text, say, todo, claim: 'Observed' };
}
