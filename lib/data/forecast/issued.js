/**
 * Covercast's live record (release record B8.1): what was issued, kept as it
 * was made, and scored once the day is in the room's data.
 *
 * The backtest (engine.js `backtestDays`) replays the past; nothing in it was
 * ever told to anyone. An *issue* is a forecast the nightly pass made for a
 * day that had not happened, stored before the day (server/forecast-issued.ts,
 * table `forecast_issues`). The live record is read from scored issues only,
 * so it is Observed; it never borrows a figure from the backtest, and below
 * the floor it gives counts and no figure.
 *
 * Pure JS: the server writes and reads the rows; every number is worked out here.
 */
import { DAY_STARTS_AT } from '../page/daily.js';
import { addDays } from './calendar.js';
import { fingerprint, seriesPrint, stable } from './cache.js';
import { normalizeSignals, score, VERSION } from './engine.js';

/**
 * Engineering settings (not promises to a customer; see the release record's handoff note).
 *  floor:       scored days at one horizon before an accuracy figure is given for it: four of each weekday.
 *               The same count is asked of the days behind the range's hit rate.
 *  rescoreDays: how far back the nightly scorer re-reads a day against the room's data, so a day that was
 *               re-pulled or corrected after it was first scored is scored on what the data says now.
 *  horizons:    the horizons reported, the same two the backtest reports (a day ahead, a week ahead).
 *  ahead:       days ahead issued each night (the forecast's own span).
 *  startDays:   how many days back the room's hours are read to find when its day starts (`dayStartsAt`).
 *  startHour:   the hour (room's local time) its day is taken to start when it has no hours on file (typed days).
 *               The scheduled pass lands at 4:30 or 5:30 am Pacific, before it.
 *  nightEnds:   hours before this belong to the night before (the business day runs 4 am to 4 am, as on Daily).
 */
export const ISSUED = Object.freeze({ floor: 28, rescoreDays: 35, horizons: Object.freeze([1, 7]), ahead: 14, startDays: 28, startHour: 6, nightEnds: DAY_STARTS_AT });

/**
 * What the live record says when it has no figure to give. Here, not on the server, so the browser-only sample
 * (no server to ask) says the same sentence the route does.
 */
export const ISSUED_SAY = Object.freeze({
  off: 'Issued forecasts are not kept in this database yet.',
  sample: 'Not kept for the sample group: a live record is a real restaurant’s own forecasts, scored against its own days.',
  none: 'No forecast has been issued for this room yet. One is kept each night once the room has days of its own.',
  ready: 'Forecasts as issued each night, scored against the days as they turned out.',
});

/** The live record of a sample group: no count and no figure, only the sentence (what GET /api/forecast answers for one). */
export const ISSUED_SAMPLE = Object.freeze({ status: 'sample', claim: null, floor: ISSUED.floor, horizons: null, say: ISSUED_SAY.sample });

/**
 * The hour (0 to 23, the room's local time) the room's day starts: the earliest hour it took an order on any
 * of its last `ISSUED.startDays` days, read from its own hours. With no hours on file, `ISSUED.startHour`.
 * @param {{ hours?: { iso: string, hour: number }[] } | null | undefined} series @param {string} today
 */
export function dayStartsAt(series, today) {
  const from = addDays(today, -ISSUED.startDays);
  let first = null;
  for (const h of series?.hours || []) {
    if (!(h.iso >= from && h.iso < today) || !Number.isInteger(h.hour) || h.hour < ISSUED.nightEnds || h.hour > 23) continue;
    if (first == null || h.hour < first) first = h.hour;
  }
  return first ?? ISSUED.startHour;
}

/**
 * May a forecast for today still be kept as issued? Only before the room's day has started: an issue written
 * with the day under way (or over) was not made ahead of it. From then on a pass issues from tomorrow.
 * @param {number} localHour the hour now in the room's time zone @param {any} series @param {string} today
 */
export function issuableToday(localHour, series, today) {
  return Number.isInteger(localHour) && localHour >= 0 && localHour < dayStartsAt(series, today);
}

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const r2 = (x) => Math.round(x * 100) / 100;

/**
 * A fingerprint of everything a forecast read: every day, hour and quarter-hour of the series, every signal,
 * the model that ran, the span, a network prior when one was used, and what Covercast's self-check reads
 * (the room's Trends notes, its test cases) when there is any. A print, not the inputs. With no prior, note
 * or case it is the print it always was.
 * @param {{ series: any, signals?: any, model?: string | null, days?: number, prior?: any, notes?: any, cases?: any[] | null }} x
 */
export function inputsPrint({ series, signals = {}, model = 'v1', days = ISSUED.ahead, prior = null, notes = null, cases = null }) {
  const noted = notes && typeof notes === 'object' && Object.keys(notes).length ? notes : null;
  const tried = Array.isArray(cases) && cases.length ? cases : null;
  return fingerprint(stable([
    VERSION, model ?? 'v1', days, seriesPrint(series), stable(normalizeSignals(signals)),
    ...(prior ? [fingerprint(stable(prior))] : []),
    ...(noted ? [`notes:${fingerprint(stable(noted))}`] : []),
    ...(tried ? [`cases:${fingerprint(stable(tried))}`] : []),
  ]));
}

const SPECIAL = new Set(['holiday', 'event']);
const closedDay = (d) => (d?.adjustments || []).some((a) => a.kind === 'closed');

/**
 * The issues in one forecast (covercastRoom's result): one per forecast day, covers and sales with their
 * 80% range, as made. A day a person entered as closed is not a forecast, so it is not issued.
 * @param {any} f
 */
export function issuesOf(f) {
  if (!f?.ready) return [];
  const covers = f.covers?.ready ? f.covers.days : [];
  const sales = f.sales?.ready ? f.sales.days : [];
  const through = f.covers?.through ?? f.sales?.through ?? null;
  if (!through) return [];
  const net = new Map(sales.map((d) => [d.iso, d]));
  const isos = [...new Set([...covers.map((d) => d.iso), ...sales.map((d) => d.iso)])].sort();
  const cov = new Map(covers.map((d) => [d.iso, d]));
  const out = [];
  for (const iso of isos) {
    const c = cov.get(iso) ?? null, n = net.get(iso) ?? null;
    if (closedDay(c) || closedDay(n)) continue;
    const horizon = (c ?? n).horizon;
    if (!Number.isInteger(horizon) || horizon < 1) continue;
    out.push({
      targetDay: iso, dataThrough: through, horizon, engine: f.version ?? VERSION, model: f.covers?.model ?? 'v1',
      special: [...(c?.adjustments || []), ...(n?.adjustments || [])].some((a) => SPECIAL.has(a.kind)),
      covers: num(c?.value), coversLow: num(c?.low), coversHigh: num(c?.high), coversCalibrated: !!c?.calibrated,
      net: num(n?.value), netLow: num(n?.low), netHigh: num(n?.high), netCalibrated: !!n?.calibrated,
    });
  }
  return out;
}

/**
 * One issue against the day as the room's data has it. The error is forecast less actual (the sign of the
 * backtest's bias). A figure the day does not have is unknown, never zero; with neither there is no score.
 * @param {any} issue @param {{ covers?: number | null, net?: number | null } | null | undefined} day
 */
export function scoreIssue(issue, day) {
  const actualCovers = num(day?.covers), actualNet = num(day?.net);
  if (actualCovers == null && actualNet == null) return null;
  const err = (f, a) => (num(f) != null && a != null ? r2(f - a) : null);
  const inside = (lo, hi, a) => (num(lo) != null && num(hi) != null && a != null ? a >= lo && a <= hi : null);
  return {
    actualCovers, actualNet,
    coversError: err(issue.covers, actualCovers), netError: err(issue.net, actualNet),
    coversInside: inside(issue.coversLow, issue.coversHigh, actualCovers), netInside: inside(issue.netLow, issue.netHigh, actualNet),
  };
}

const FIELDS = { covers: ['covers', 'actualCovers', 'coversInside', 'coversCalibrated'], net: ['net', 'actualNet', 'netInside', 'netCalibrated'] };

/** One figure at one horizon: counts below the floor, the engine's own score at or above it. */
function measure(rows, metric, floor) {
  const [f, a, inside, calibrated] = FIELDS[metric];
  // A day with nobody in cannot be a share of anything, and the backtest never scores one either.
  const ok = rows.filter((r) => num(r[f]) != null && num(r[a]) != null && r[a] > 0);
  if (ok.length < floor) return { n: ok.length, need: floor, enough: false };
  const s = score(ok.map((r) => ({ actual: r[a], f: r[f] })), (r) => r.f);
  // The range's hit rate, as in the backtest: ordinary days whose range came from the room's own misses.
  const ranged = ok.filter((r) => !r.special && r[calibrated] && r[inside] != null);
  return {
    n: s.n, need: floor, enough: true, wape: s.wape, mape: s.mape, bias: s.bias,
    rangeN: ranged.length,
    coverage: ranged.length >= floor ? Math.round((ranged.filter((r) => r[inside]).length / ranged.length) * 1000) / 10 : null,
  };
}

/**
 * One issue per forecast day and horizon: the first one made. When the room's data stands still for some
 * nights, each night keeps a forecast for the same day at the same horizon (the horizon is counted from the
 * last day of data); they are one day, not several, and the first is the one made furthest ahead. Rows with
 * no issue day (none are written so) keep the order they came in.
 * @param {any[]} rows
 */
export function firstIssues(rows) {
  const by = new Map();
  for (const r of rows || []) {
    const k = `${r.targetDay}|${r.horizon}`, had = by.get(k);
    if (!had || (r.issueDay != null && had.issueDay != null && r.issueDay < had.issueDay)) by.set(k, r);
  }
  return [...by.values()];
}

/**
 * The live record for one room from its issue rows. A day counts once per horizon (`firstIssues`).
 *  status: 'none' (nothing issued yet), 'collecting' (issued, too few scored for any figure), 'ready'.
 *  claim:  'Observed' once any figure is given; null while there is none.
 *  counts: days issued (per horizon), scored, waiting (the day has passed and is not in the data yet, or not
 *          whole in it) and ahead.
 * @param {any[]} rows @param {{ today: string, floor?: number }} opt
 */
export function issuedRecord(rows, { today, floor = ISSUED.floor }) {
  const all = firstIssues(rows);
  const scored = all.filter((r) => r.scoredAt != null);
  const open = all.filter((r) => r.scoredAt == null);
  const horizons = Object.fromEntries(ISSUED.horizons.map((h) => {
    const at = scored.filter((r) => r.horizon === h);
    return [h, { covers: measure(at, 'covers', floor), net: measure(at, 'net', floor) }];
  }));
  const ready = Object.values(horizons).some((h) => h.covers.enough || h.net.enough);
  const days = scored.map((r) => r.targetDay).sort();
  return {
    claim: ready ? 'Observed' : null,
    status: ready ? 'ready' : all.length ? 'collecting' : 'none',
    floor,
    counts: { issued: all.length, scored: scored.length, waiting: open.filter((r) => r.targetDay < today).length, ahead: open.filter((r) => r.targetDay >= today).length },
    from: days[0] ?? null, through: days.at(-1) ?? null,
    horizons,
  };
}
