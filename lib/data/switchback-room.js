/**
 * The alternating-day test, for one room: the plans a person saved
 * ('brain.switchback') read against the room's own days, ready for the Proof
 * screen to show.
 *
 * A restaurant with one site has no other room to compare with, so it compares
 * its own days: the change runs on some days and not on matching days, picked
 * ahead of time (lib/data/switchback.js). This module only joins the saved
 * plan to the room's daily readings (lib/data/readers.js dailySeries) and says
 * where the test stands, in weeks of the room's *data*, never the wall clock.
 *
 * Rules:
 *  - It books nothing itself. Once a plan has finished, the nightly proof pass
 *    (server/proof.ts bookSwitchbacks) records its result as a closed test
 *    window, method 'switchback', after the same guardrails a 28-day test
 *    meets; only a verified one there is booked, and billing reads only those
 *    (Ramidu, 2026-12-10: alternating-day results bill). `bookableCents` is
 *    what that pass would book (bookable(): the cautious end, never below 0).
 *  - What one unit is worth and, for server-hours, the pace a day is read at
 *    are frozen on the plan when the server saves it (`unitCents`, `pace`,
 *    server/actions.ts guardSwitchback), so the rules are fixed before the
 *    first day. A plan saved before they were kept reads today's, and is shown
 *    but never booked (`frozen: false`).
 *  - A dollar figure appears only with enough pairs and a known price for one
 *    unit, and always with the Causal claim ('cau'). The range is shown as
 *    measured, negative end included: a change that hurt says so.
 *  - A lever whose data is not kept by the day says so (`readable: false`); a
 *    day with no reading is listed as missing, never filled in.
 *  - A plan is read only when it was saved before its first day (`ahead`).
 *    The On and Off days of a plan laid over days that had already happened
 *    were not picked ahead of time, so it shows no result and no claim.
 *  - A reading is kept once it lands (`kept`, the 'switchback.readings'
 *    snapshot the nightly pass writes with keepReadings()): the source of a
 *    daily metric may hold only its last weeks (DAILY_KEPT_DAYS), and a
 *    result a person saw must not shrink or vanish as the data moves on.
 *  - A plan is a person's: agents never save one.
 *
 * Pure.
 */
import { money } from './model.js';
import { METHOD_LABEL } from './pilot.js';
import { DAILY_METRICS, LEVER_METRIC, baselineOf, dailySeries, dataEnd, ownWage, weeklySeries } from './readers.js';
import { MAX_WEEKS, MIN_PAIRS, SWITCHBACK_BILLABLE, SWITCHBACK_CLAIM, SWITCHBACK_EXPLAIN, CATCH_RATE, analyzeSwitchback, bookable, carryoverCheck, minCatchable, planSwitchback } from './switchback.js';

/** Levers an alternating-day test can read today: the ones whose metric is kept by the day. */
export const SWITCHBACK_LEVERS = Object.keys(LEVER_METRIC).filter((k) => DAILY_METRICS.includes(LEVER_METRIC[k].metric));
/** The snapshot kind the kept readings are stored under, one row per room: { [planId]: [{ date, value, services }] }. */
export const SWITCHBACK_KEPT_KIND = 'switchback.readings';

/**
 * What one unit of a lever's metric is worth, in cents, from the room's own
 * data (a real group's own pay, as a 28-day test prices it; the sample's seed
 * wage). Null when the room has not said (never a typed rate): the result then
 * shows units only. The server freezes this on a plan when it is saved.
 */
export function unitCentsFor(room, metric, { own = false } = {}) {
  const wage = own ? ownWage(room) : room?.levers?.wage;
  if (metric === 'idleServerHours') return Number.isFinite(wage) && wage > 0 ? Math.round(wage * 100) : null;
  return null;
}
/**
 * The guest check on a labor test (Ramidu, 2026-12-18: a billable test for labor savings). Fewer servers can
 * cost guests: a slower greet, a section that walks. So an alternating-day labor test also reads the guests the
 * same hours seated, On days against Off days, on the same pairs, as a guardrail:
 *  - a clear drop (the whole 90% range below zero) means the leaner days cost guests: nothing is booked;
 *  - a labor test whose guests cannot be read books nothing: it waits, never booked unchecked;
 *  - otherwise the cautious labor saving books as it stands. A gap inside the noise is not taken off: on the
 *    sample, plain day-to-day noise in guests is worth as much as the saving itself, so taking off the point
 *    estimate would mostly bill noise, not harm. The check says how big a drop it could see (`catches`).
 * The levers whose change can turn guests away; their tests carry `guests`.
 */
export const GUEST_CHECKED = Object.freeze(['labour']);
/** A sustained fall in guests, as a share of the weeks before the change, that pauses new savings (guestWatch). */
export const GUEST_WATCH_SHARE = 0.1;
/** Weeks averaged on each side of guestWatch's comparison. */
export const GUEST_WATCH_WEEKS = 4;
const shiftDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * The slow guest watch, after a labor saving is verified. Alternating days catch guests turned away on the days
 * themselves (guestCheck); they cannot see guests who stop coming over weeks because the room runs thinner. So
 * every week after the test closes, the last GUEST_WATCH_WEEKS weeks of guests are set against the same number of
 * weeks before the test started. When a year of weeks is kept, each side is read against the same weeks a year
 * earlier, so a season is not taken for a loss. A fall past GUEST_WATCH_SHARE is `slipped`: server/proof.ts
 * runReverify pauses new savings (never reverses the result) until guests are back. Too few weeks says `ready: false`.
 * @param {{ weekEnd: string, value: number }[]} covers the room's weekly guests (weeklySeries 'covers')
 * @param {{ startedAt: string, closeDay: string }} at
 */
export function guestWatch(covers, { startedAt, closeDay }) {
  const ok = (covers ?? []).filter((p) => Number.isFinite(p?.value) && p.value > 0);
  const mean = (xs) => (xs.length === GUEST_WATCH_WEEKS ? xs.reduce((a, p) => a + p.value, 0) / xs.length : null);
  const before = ok.filter((p) => p.weekEnd <= startedAt).slice(-GUEST_WATCH_WEEKS);
  const after = ok.filter((p) => p.weekEnd >= closeDay).slice(-GUEST_WATCH_WEEKS);
  const b = mean(before), a = mean(after);
  if (b == null || a == null) return { ready: false, slipped: false, change: null, seasonal: false };
  const yearAgo = (side) => mean(side.map((p) => ok.find((q) => q.weekEnd === shiftDays(p.weekEnd, -364))).filter(Boolean));
  const bLast = yearAgo(before), aLast = yearAgo(after);
  const seasonal = bLast != null && aLast != null;
  const change = seasonal ? (a / aLast) / (b / bLast) - 1 : a / b - 1;
  const r = Math.round(change * 1000) / 1000;
  return { ready: true, slipped: r <= -GUEST_WATCH_SHARE, change: r, seasonal };
}
/** Kept readings of the guest check sit beside the plan's own, under this key. */
export const guestKey = (id) => `${id}~guests`;
const dayBefore = (iso) => new Date(Date.parse(`${iso}T12:00:00Z`) - 864e5).toISOString().slice(0, 10);

/**
 * The room's average check in cents from the four weeks before `first` (frozen on the plan when it was saved: `guestCents`).
 * @param {any} room @param {string} first @param {{ seedNow?: string, own?: boolean }} [opts]
 */
export function guestCentsFor(room, first, { seedNow, own = false } = {}) {
  if (!room || !Array.isArray(room.history) || !ISO_DAY.test(String(first))) return null;
  const v = baselineOf(weeklySeries(room, 'avgCheck', { seedNow, own }), dayBefore(first));
  return Number.isFinite(v) && v > 0 ? Math.round(v * 100) : null;
}

function guestReadings(room, p, plan, { seedNow, own, kept }) {
  if (!GUEST_CHECKED.includes(p.lever) || !plannedAhead(p)) return [];
  const through = [dataEnd(room, seedNow), stopDay(p)].filter(Boolean).sort()[0] ?? null;
  const dates = new Set(plan.days.map((x) => x.date));
  const live = dailySeries(room, 'serviceGuests', { seedNow, own }).filter((r) => dates.has(r.date) && (!through || r.date <= through));
  return withKept(kept?.[guestKey(p.id)], live, plan);
}

/**
 * The guest check for one labor plan, read on the same planned pairs.
 * @returns {{ readable: boolean, ready: boolean, n: number, guestCents: number|null, point: number|null, low: number|null,
 *   high: number|null, catches: number|null, clearDrop: boolean, note: string } | null}
 *   point/low/high are guests a day, On minus Off; catches the smallest drop a day the check could tell from noise;
 *   guestCents the average check the weeks before (what a guest a day is worth, for the words only).
 */
export function guestCheck(room, p, plan, { seedNow, own = false, kept = null } = {}) {
  if (!GUEST_CHECKED.includes(p?.lever)) return null;
  const readings = guestReadings(room, p, plan, { seedNow, own, kept });
  const first = plan.days[0]?.date;
  const guestCents = Number.isFinite(p?.guestCents) && p.guestCents > 0 ? p.guestCents : guestCentsFor(room, first, { seedNow, own });
  const r = readings.length ? analyzeSwitchback({ plan, readings, direction: 'up', centsPerUnitWeek: guestCents }) : null;
  const ready = !!r?.enough;
  const clearDrop = ready && r.highUnits < 0;
  const g = (x) => Math.round(x * 10) / 10;
  const catches = ready && Number.isFinite(r.detectableUnits) ? g(r.detectableUnits) : null;
  const note = !r ? 'Guests on the planned days have not been read yet.'
    : !ready ? `${plural(r.n, 'matched pair')} of days with guests read so far. The guest check needs ${MIN_PAIRS}.`
      : clearDrop ? `Fewer guests came on the leaner days: ${g(-r.pointUnits)} a day fewer, and the whole range is below zero. Nothing is booked.`
        : `Guests held on the leaner days (${g(r.pointUnits) >= 0 ? '+' : ''}${g(r.pointUnits)} a day against the Off days, inside the noise).${catches != null ? ` This check would see a drop of about ${catches} a day or more.` : ''}`;
  return {
    readable: readings.length > 0, ready, n: r?.n ?? 0, guestCents,
    point: r ? g(r.pointUnits) : null, low: ready ? g(r.lowUnits) : null, high: ready ? g(r.highUnits) : null,
    catches, clearDrop, note,
  };
}

/** What a finished test may book, in cents a week: the cautious end; for a labor test nothing on a clear guest drop or while guests can't be read. */
export function netBookable(result, guests) {
  const base = bookable(result);
  if (!guests) return base;
  return guests.ready && !guests.clearDrop ? base : 0;
}

/** The plan's frozen price for one unit, else today's. */
const centsPerUnit = (room, metric, p, own) => (Number.isFinite(p?.unitCents) && p.unitCents > 0 ? p.unitCents : unitCentsFor(room, metric, { own }));
/** Were the rules this plan is read by (the pace for server-hours, the price of one unit) frozen when it was saved? */
export const frozenRules = (p) => {
  const metric = LEVER_METRIC[p?.lever]?.metric;
  const paced = metric !== 'idleServerHours' || (Number.isFinite(p?.pace) && p.pace > 0);
  return paced && Number.isFinite(p?.unitCents) && p.unitCents > 0;
};

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Dec 8": a date the way the screens write it, with no locale or clock involved. */
const inWords = (iso) => (ISO_DAY.test(String(iso)) ? `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}` : String(iso));

/**
 * Was this plan saved before its first day? `at` is when it was saved (the
 * server stamps it). A plan whose first day is earlier than that date was laid
 * over days that had already happened: it is never read.
 */
export function plannedAhead(p) {
  const saved = typeof p?.at === 'string' && Number.isFinite(Date.parse(p.at)) ? new Date(Date.parse(p.at)).toISOString().slice(0, 10) : null;
  return !!saved && ISO_DAY.test(String(p?.start)) && p.start >= saved;
}

/** The last day a stopped plan is read: the room's own day when the stop was tapped (`stoppedDay`), else the date of `stoppedAt`. */
const stopDay = (p) => (ISO_DAY.test(String(p?.stoppedDay)) ? p.stoppedDay : typeof p?.stoppedAt === 'string' ? p.stoppedAt.slice(0, 10) : null);

/** One plan's readings as the room's data holds them now: its planned days only, up to the data's last day or the stop. */
function liveReadings(room, p, plan, { seedNow, own }) {
  const spec = LEVER_METRIC[p.lever];
  if (!room || !spec || !SWITCHBACK_LEVERS.includes(p.lever) || !plannedAhead(p)) return [];
  const through = [dataEnd(room, seedNow), stopDay(p)].filter(Boolean).sort()[0] ?? null;
  const dates = new Set(plan.days.map((x) => x.date));
  return dailySeries(room, spec.metric, { seedNow, own, pace: p.pace }).filter((r) => dates.has(r.date) && (!through || r.date <= through));
}

/** Kept readings with today's laid over them: a day the data still holds reads as the data has it now; a day it has let go keeps the reading that was kept. */
function withKept(kept, live, plan) {
  const dates = new Set(plan.days.map((x) => x.date));
  const by = new Map();
  for (const r of Array.isArray(kept) ? kept : []) if (r && dates.has(r.date) && Number.isFinite(r.value)) by.set(r.date, { date: r.date, value: r.value, ...(Number.isFinite(r.services) ? { services: r.services } : {}) });
  for (const r of live) by.set(r.date, r);
  return [...by.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * The readings to keep for a room's plans, for the nightly pass to store
 * (snapshot kind SWITCHBACK_KEPT_KIND): everything kept before, plus every
 * planned day the data holds now. Readings of a plan that is no longer saved
 * are dropped. Returns the same object when nothing changed, so the caller
 * can skip the write.
 * @param {any} room an applied room @param {any[]} saved the saved 'brain.switchback' list
 * @param {Record<string, { date: string, value: number, services?: number }[]>} kept what was kept before
 * @param {{ seedNow?: string, own?: boolean }} [opts]
 */
export function keepReadings(room, saved, kept, { seedNow, own = false } = {}) {
  const before = kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : {};
  const out = {};
  for (const p of (Array.isArray(saved) ? saved : []).filter((x) => x && x.id && LEVER_METRIC[x.lever])) {
    const plan = planSwitchback({ start: p.start, weeks: p.weeks, openDays: p.openDays, seed: p.seed });
    const rows = withKept(before[p.id], liveReadings(room, p, plan, { seedNow, own }), plan).slice(0, MAX_WEEKS * 7);
    if (rows.length) out[p.id] = rows;
    const guests = guestReadings(room, p, plan, { seedNow, own, kept: before }).slice(0, MAX_WEEKS * 7);
    if (guests.length) out[guestKey(p.id)] = guests;
  }
  return JSON.stringify(out) === JSON.stringify(before) ? before : out;
}

/**
 * Every saved alternating-day plan for a room, with where it stands and, once
 * there are readings, what the days show.
 * @param {any} room an applied room (ds.rooms[id])
 * @param {any[]} saved the saved 'brain.switchback' list
 * @param {{ seedNow?: string, own?: boolean, kept?: Record<string, any[]> }} [opts] as in the readers: `own` reads only data the room itself supplied (a real group);
 *   `kept` the readings kept so far (keepReadings), so days the source no longer holds still count
 * @returns {{ id: string, lever: string, title: string, method: 'switchback', label: string, explain: string,
 *   metric: string, unit: string, direction: 'up'|'down', readable: boolean, ahead: boolean, need: string|null,
 *   status: 'planned'|'running'|'finished'|'stopped', plan: any, dataThrough: string|null, daysRead: number,
 *   result: any|null, carryover: any|null, guests: ReturnType<typeof guestCheck>, weekly: { point: number, low: number, high: number, floor: number }|null,
 *   verdict: 'better'|'worse'|'unclear'|null, claim: 'cau'|'none', unitCents: number|null, frozen: boolean, billable: boolean, bookableCents: number, say: string }[]}
 *   `weekly.low` and `.high` are the measured ends of the range, in dollars a week, and either may be below zero;
 *   `weekly.floor` is the cautious figure a headline may state, never below 0.
 */
export function switchbackTests(room, saved, { seedNow, own = false, kept = null } = {}) {
  const end = room ? dataEnd(room, seedNow) : null;
  return (Array.isArray(saved) ? saved : []).filter((p) => p && LEVER_METRIC[p.lever]).map((p) => {
    const spec = LEVER_METRIC[p.lever];
    const plan = planSwitchback({ start: p.start, weeks: p.weeks, openDays: p.openDays, seed: p.seed });
    const first = plan.days[0]?.date ?? null;
    const last = plan.days.at(-1)?.date ?? null;
    const stop = stopDay(p);
    const readable = SWITCHBACK_LEVERS.includes(p.lever);
    const ahead = plannedAhead(p);
    const through = [end, stop].filter(Boolean).sort()[0] ?? null;
    const readings = readable && ahead ? withKept(kept?.[p.id], liveReadings(room, p, plan, { seedNow, own }), plan) : [];
    const status = stop ? 'stopped' : !first || !end || end < first ? 'planned' : end >= last ? 'finished' : 'running';
    const unitCents = centsPerUnit(room, spec.metric, p, own);
    const frozen = frozenRules(p);
    const result = readings.length ? analyzeSwitchback({ plan, readings, direction: spec.direction, centsPerUnitWeek: unitCents }) : null;
    const guests = readable && ahead ? guestCheck(room, p, plan, { seedNow, own, kept }) : null;
    const net = result && frozen ? netBookable(result, guests) : 0;
    const claim = result && result.claim !== 'none' ? SWITCHBACK_CLAIM : 'none';
    const weekly = claim === 'none' ? null : { point: Math.round(result.pointCents / 100), low: Math.round(result.lowCents / 100), high: Math.round(result.highCents / 100), floor: Math.round(result.weeklyCents / 100) };
    const verdict = !weekly ? null : weekly.low > 0 ? 'better' : weekly.high < 0 ? 'worse' : 'unclear';
    const need = !plan.days.length ? 'This plan has no days: it needs a first day and the days you are open.'
      : !ahead ? 'This plan was saved after its first day, so its On and Off days were not picked ahead of time. It cannot be read. Plan a new test.'
        : !readable ? `${spec.label} is not kept by the day yet, so this test cannot be read. It can run on a lever that is.`
          : !result ? (status === 'planned' ? `Starts ${inWords(first)}. Nothing to read until then.` : 'No readings on the planned days yet.')
            : !result.enough ? `${plural(result.n, 'matched pair')} of days read so far. It takes ${MIN_PAIRS} before a result means anything.`
              : claim === 'none' ? 'The days show a difference, but I have no price for one unit, so there is no dollar figure.' : null;
    const guestWords = guests && verdict === 'better' && frozen
      ? guests.clearDrop ? ' But fewer guests came on those days, so nothing is booked.'
        : !guests.ready ? ' Guests on those days are checked before anything is booked.'
          : ' Guests held on those days.'
      : '';
    const say = need ?? (verdict === 'better'
      ? `On the days the change ran, the room did better by at least ${money(weekly.low)} a week. That is measured on your own days.${guestWords} ${!frozen ? 'This plan was saved before its rules were kept with it, so it is shown and not billed.' : status === 'finished' ? 'It is booked once its guardrails check out.' : 'It is booked when the test finishes and its guardrails check out.'}`
      : verdict === 'worse'
        ? `On the days the change ran, the room did worse by at least ${money(-weekly.high)} a week. That is measured on your own days. Stop the change.`
        : 'No clear change so far. The range includes zero, so nothing is counted.');
    return {
      id: p.id, lever: p.lever, title: p.title || spec.label, method: 'switchback', label: METHOD_LABEL.switchback, explain: SWITCHBACK_EXPLAIN,
      metric: spec.metric, unit: spec.unit, direction: spec.direction, readable, ahead, need, status, plan,
      dataThrough: through, daysRead: readings.length,
      result, carryover: result ? carryoverCheck(plan, readings) : null,
      weekly, verdict, claim,
      unitCents, frozen,
      guests,
      billable: SWITCHBACK_BILLABLE && frozen, bookableCents: net,
      say,
    };
  });
}

/**
 * How small a change a planned test could see, before it starts: the room's
 * own past days are paired the way the plan pairs them (the same weekday in
 * two weeks next to each other), the spread of those differences is taken, and
 * minCatchable() turns it into the smallest per-day change the planned number
 * of pairs would show. Dollars only when the room has a price for one unit,
 * and they are Modeled (worked out from history, before anything changed).
 * Null when the lever is not kept by the day or there are fewer than MIN_PAIRS
 * past pairs to learn the spread from.
 * @param {any} room an applied room (ds.rooms[id])
 * @param {{ lever: string, weeks: number, openDays: number[], seedNow?: string, own?: boolean }} opt
 * @returns {{ lever: string, unit: string, pairs: number, pastPairs: number, perDay: number, daysPerWeek: number, weekly: number|null, claim: 'mod'|'none' } | null}
 */
export function switchbackPower(room, { lever, weeks, openDays, seedNow, own = false } = {}) {
  const spec = LEVER_METRIC[lever];
  if (!room || !spec || !SWITCHBACK_LEVERS.includes(lever)) return null;
  const open = new Set((Array.isArray(openDays) ? openDays : []).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6));
  const days = dailySeries(room, spec.metric, { seedNow, own }).filter((r) => Number.isFinite(r.value) && r.services !== 0);
  const byWeekday = new Map();
  for (const r of days) {
    const wd = new Date(`${r.date}T12:00:00Z`).getUTCDay();
    if (!open.has(wd)) continue;
    if (!byWeekday.has(wd)) byWeekday.set(wd, []);
    byWeekday.get(wd).push(r);
  }
  const diffs = [];
  for (const rows of byWeekday.values()) {
    rows.sort((a, b) => (a.date < b.date ? -1 : 1));
    for (let i = 0; i + 1 < rows.length; i += 2) {
      // Only weeks next to each other count as a pair, as in the plan.
      if (Math.round((Date.parse(rows[i + 1].date) - Date.parse(rows[i].date)) / 864e5) === 7) diffs.push(rows[i + 1].value - rows[i].value);
    }
  }
  if (diffs.length < MIN_PAIRS || !open.size) return null;
  const mean = diffs.reduce((t, x) => t + x, 0) / diffs.length;
  const sdPair = Math.sqrt(diffs.reduce((t, x) => t + (x - mean) ** 2, 0) / (diffs.length - 1));
  const w = Math.max(2, Math.min(8, Math.round(Number(weeks) || 0)));
  const pairs = Math.floor(w / 2) * open.size;
  const perDay = minCatchable({ sdPair, pairs });
  if (perDay == null) return null;
  const cents = centsPerUnit(room, spec.metric, null, own);
  return {
    lever, unit: spec.unit, pairs, pastPairs: diffs.length, perDay: Math.round(perDay * 10) / 10, daysPerWeek: open.size, weeks: w, catches: CATCH_RATE,
    weekly: cents == null ? null : Math.round((perDay * open.size * cents) / 100), claim: cents == null ? 'none' : 'mod',
  };
}
