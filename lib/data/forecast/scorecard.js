/**
 * Covercast's nightly scorecard: every day-before call scored against what
 * the night did, by kind of day (weeknight, weekend, holiday) and service
 * (the whole day, or lunch and dinner when the room has services on file).
 *
 *  - A night is scored only when it was a plain night: no holiday or event
 *    effect, not closed, not a sellout with no count, and not a day the data
 *    checks blocked (missing, typo-looking or from a stale feed).
 *  - A rate (how often the range held) is shown only from SCORE_MIN nights.
 *  - Drift: when one kind of night keeps running high or low (DRIFT_MIN
 *    nights, a t of DRIFT_T on the latest ones) and correcting it on the
 *    older half of those nights would have cut the miss on the newer half
 *    (the same holds-up check the model pick uses), the call for that kind
 *    of night is nudged by the miss, capped at DRIFT_CAP. Otherwise nothing.
 *
 * Pure: no clock, nothing random. The browser and the server run the same code.
 */
import { holidayOn, wdOf } from './calendar.js';

export const SCORE_VERSION = 'scorecard-1';
/** Nights in a segment before its rate is shown. */
export const SCORE_MIN = 14;
/** Nights in a segment before it can be corrected. */
export const DRIFT_MIN = 21;
/** How clear the drift must be on the latest DRIFT_MIN nights (mean log miss ÷ its standard error). */
export const DRIFT_T = 2;
/** The most a drift correction moves a call, either way. */
export const DRIFT_CAP = 0.1;

const sum = (a) => a.reduce((s, x) => s + x, 0);
const mean = (a) => (a.length ? sum(a) / a.length : null);
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const r1 = (x) => Math.round(x * 10) / 10;
const r3 = (x) => Math.round(x * 1000) / 1000;

/** 'holiday', 'weekend' (Friday to Sunday) or 'weeknight'. */
export const dayTypeOf = (iso) => (holidayOn(iso) ? 'holiday' : [5, 6, 0].includes(wdOf(iso)) ? 'weekend' : 'weeknight');
export const DAY_TYPE_WORDS = { weeknight: 'weeknights', weekend: 'weekends', holiday: 'holidays' };
export const segKey = (dayType, service) => `${dayType}:${service}`;

/**
 * The room's usual share of the day for each service on a date, from up to 8
 * past same weekdays that have both services on file (never the night itself).
 * Null with fewer than 3 such days.
 */
function serviceShares(byDay, iso) {
  const wd = wdOf(iso);
  const past = [...byDay.keys()].filter((d) => d < iso && wdOf(d) === wd).sort().slice(-8);
  const shares = { lunch: [], dinner: [] };
  for (const d of past) {
    const s = byDay.get(d);
    const tot = (s.lunch ?? 0) + (s.dinner ?? 0);
    if (!(tot > 0) || s.lunch == null || s.dinner == null) continue;
    shares.lunch.push(s.lunch / tot);
    shares.dinner.push(s.dinner / tot);
  }
  if (shares.lunch.length < 3) return null;
  return { lunch: mean(shares.lunch), dinner: mean(shares.dinner) };
}

/**
 * Day-before calls, scored. `rows`: the engine's walk rows (backtestDays and
 * dayAheadRows give them: { iso, h, final, actual, special, censored, q, calibrated }).
 * `services`: detail.services ({ iso, service, covers }) when the room has them;
 * each day's call is then split by the room's usual service share as well.
 * logRatio is log(call ÷ actual): above 0 is a call that ran high.
 * @param {any[]} rows
 * @param {{ blocked?: Set<string>, services?: { iso: string, service: string, covers: number }[] | null }} [opt]
 */
export function nightlyCalls(rows, { blocked = new Set(), services = null } = {}) {
  const out = [];
  const byDay = new Map();
  for (const s of Array.isArray(services) ? services : []) {
    if (!s?.iso || (s.service !== 'lunch' && s.service !== 'dinner') || !Number.isFinite(s.covers) || s.covers < 0) continue;
    if (blocked.has(s.iso)) continue;
    const d = byDay.get(s.iso) ?? {};
    d[s.service] = (d[s.service] ?? 0) + s.covers;
    byDay.set(s.iso, d);
  }
  const seen = new Set();
  for (const r of [...(rows || [])].sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0))) {
    if (!r || (r.h != null && r.h !== 1)) continue;
    if (r.special || r.censored || r.closed || blocked.has(r.iso) || seen.has(r.iso)) continue;
    if (!(r.actual > 0) || !(r.final > 0)) continue;
    seen.add(r.iso);
    const dayType = dayTypeOf(r.iso);
    const ranged = !!r.calibrated && Array.isArray(r.q) && r.q[0] > 0 && r.q[1] > 0;
    const night = (service, call, actual) => {
      const low = ranged ? call * r.q[0] : null, high = ranged ? call * r.q[1] : null;
      return { iso: r.iso, dayType, service, call, low, high, actual, inside: ranged ? actual >= low && actual <= high : null, logRatio: Math.log(call / actual) };
    };
    out.push(night('day', r.final, r.actual));
    const svc = byDay.get(r.iso);
    if (!svc) continue;
    const share = serviceShares(byDay, r.iso);
    if (!share) continue;
    for (const s of /** @type {const} */ (['lunch', 'dinner'])) if (svc[s] > 0 && share[s] > 0) out.push(night(s, r.final * share[s], svc[s]));
  }
  return out;
}

/** n, WAPE (%), bias (mean log miss as a %, above 0 = calls ran high), and how often the range held. */
function stats(ns) {
  const A = sum(ns.map((x) => x.actual));
  const ranged = ns.filter((x) => x.inside != null);
  const inside = ranged.filter((x) => x.inside).length;
  return {
    n: ns.length,
    wape: A > 0 ? r1((sum(ns.map((x) => Math.abs(x.actual - x.call))) / A) * 100) : null,
    bias: ns.length ? r1((Math.exp(mean(ns.map((x) => x.logRatio))) - 1) * 100) : null,
    ranged: ranged.length,
    inside,
    insideRate: ranged.length >= SCORE_MIN ? Math.round((inside / ranged.length) * 1000) / 1000 : null,
  };
}

/**
 * The running record by 'dayType:service'. `n` and `overall` are whole days
 * (service 'day'); per-service nights are scored in their own segments only.
 * `claim`: 'Simulated' when the calls are the engine's re-run of past days
 * (the backtest walk, the default), 'Observed' only for calls that were
 * logged before the night happened.
 * @param {ReturnType<typeof nightlyCalls>} nights @param {{ claim?: 'Simulated' | 'Observed' }} [opt]
 */
export function scorecard(nights, { claim = 'Simulated' } = {}) {
  const groups = new Map();
  for (const x of nights || []) {
    const k = segKey(x.dayType, x.service);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  const days = (nights || []).filter((x) => x.service === 'day');
  return {
    version: SCORE_VERSION,
    claim: claim === 'Observed' ? 'Observed' : 'Simulated',
    n: days.length,
    from: days[0]?.iso ?? null,
    through: days.at(-1)?.iso ?? null,
    overall: stats(days),
    segments: Object.fromEntries([...groups].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, ns]) => [k, stats(ns)])),
  };
}

const wapeOf = (ns, mult = 1) => {
  const A = sum(ns.map((x) => x.actual));
  return A > 0 ? sum(ns.map((x) => Math.abs(x.actual - x.call * mult))) / A : null;
};
const capMult = (meanLog) => clamp(Math.exp(-meanLog), 1 - DRIFT_CAP, 1 + DRIFT_CAP);

/**
 * Per-segment corrections that cleared every gate: DRIFT_MIN nights, a clear
 * miss on the latest DRIFT_MIN (|t| >= DRIFT_T) in the same direction as the
 * older ones, and a correction fit on the older half that cuts the newer
 * half's miss. `mult` multiplies the call (capped to 1 ± DRIFT_CAP).
 * @param {ReturnType<typeof scorecard>} card @param {ReturnType<typeof nightlyCalls>} nights
 * @returns {Record<string, { mult: number, n: number, t: number }>}
 */
export function driftCorrection(card, nights) {
  const out = {};
  for (const [k, seg] of Object.entries(card?.segments || {})) {
    if (seg.n < DRIFT_MIN) continue;
    const [dayType, service] = k.split(':');
    const ns = (nights || []).filter((x) => x.dayType === dayType && x.service === service).sort((a, b) => (a.iso < b.iso ? -1 : 1));
    if (ns.length < DRIFT_MIN) continue;
    const last = ns.slice(-DRIFT_MIN).map((x) => x.logRatio);
    const m = mean(last);
    const sd = Math.sqrt(sum(last.map((x) => (x - m) ** 2)) / (last.length - 1));
    const t = sd > 0 ? m / (sd / Math.sqrt(last.length)) : 0;
    if (!(Math.abs(t) >= DRIFT_T)) continue;
    // Holds up: fit on the older half, judged on the newer half it never saw.
    const half = Math.floor(ns.length / 2);
    const older = ns.slice(0, half), newer = ns.slice(half);
    const mOld = mean(older.map((x) => x.logRatio));
    if (Math.sign(mOld) !== Math.sign(m)) continue;
    const before = wapeOf(newer), after = wapeOf(newer, capMult(mOld));
    if (before == null || after == null || !(after < before)) continue;
    const mult = r3(capMult(m));
    if (mult === 1) continue;
    out[k] = { mult, n: seg.n, t: r1(t), wapeBefore: r1(before * 100), wapeAfter: r1(after * 100) };
  }
  return out;
}

const pctWord = (p) => `${Math.abs(Math.round(p))}%`;

/**
 * The scorecard as a Sous fact, or null below SCORE_MIN nights. Its claim is
 * the card's: Simulated for the backtest's re-run calls, Observed for logged ones.
 * @param {ReturnType<typeof scorecard>} card @param {ReturnType<typeof driftCorrection>} [drift]
 */
export function scorecardFact(card, drift = {}) {
  if (!card || card.n < SCORE_MIN || card.overall?.wape == null) return null;
  const wape = Math.round(card.overall.wape);
  const fixes = Object.entries(drift || {}).sort((a, b) => Math.abs(b[1].mult - 1) - Math.abs(a[1].mult - 1));
  const segLine = (k) => {
    const [dt, sv] = k.split(':');
    return `${sv === 'day' ? '' : `${sv} on `}${DAY_TYPE_WORDS[dt] ?? dt}`;
  };
  const how = card.claim === 'Observed' ? 'my day-before call' : 'my day-before call, re-run on past nights,';
  let say = `Over the last ${card.n} nights, ${how} was off by ${wape}% on average.`;
  let todo = 'Nothing to do. If a night went oddly, add a note on Trends so I learn from it.';
  if (fixes.length) {
    const [k, f] = fixes[0];
    const p = (f.mult - 1) * 100;
    say += ` I ran ${p > 0 ? 'low' : 'high'} on ${segLine(k)}, so I moved those calls ${p > 0 ? 'up' : 'down'} ${pctWord(p)}.`;
    todo = `Check ${segLine(k)} staffing still fits the new call.`;
  }
  const parts = Object.entries(card.segments)
    .filter(([, s]) => s.n >= SCORE_MIN && s.wape != null)
    .map(([k, s]) => `${segLine(k)}: off by ${Math.round(s.wape)}% over ${s.n} nights, ${Math.round(Math.abs(s.bias)) === 0 ? 'about even' : `${s.bias > 0 ? 'running high' : 'running low'} by ${pctWord(s.bias)}`}${s.insideRate != null ? `, inside the range on ${s.inside} of ${s.ranged}` : ''}`);
  const fixText = fixes.map(([k, f]) => `${segLine(k)} calls moved ${f.mult > 1 ? 'up' : 'down'} ${pctWord((f.mult - 1) * 100)}`);
  const text = [say, parts.length ? `${parts.join('; ')}.` : '', fixText.length ? `Corrections: ${fixText.join('; ')}.` : ''].filter(Boolean).join(' ');
  return { id: 'forecast:scorecard', topic: 'forecast', label: 'How Covercast is doing', go: 'service', text, say, todo, claim: card.claim === 'Observed' ? 'Observed' : 'Simulated' };
}
