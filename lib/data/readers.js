/**
 * Weekly metric readers: what the daily proof loop records at each
 * checkpoint. Every lever has one metric, read as a weekly series from the
 * room's own data (the Toast export summary when loaded, else the sample), so
 * a test started on a lever can be measured week by week as new data lands.
 *
 * A series is [{ weekEnd: 'YYYY-MM-DD', value }], oldest first. weekEnd is the
 * last day of that week in the room's data, not the wall clock: a window is
 * measured in weeks of data, so a late upload never shortens it.
 *
 * Pure JS: the jobs on the server and the screens both call it.
 */

import { typedIdle, typedPace } from './apply.js';
import { channelBasket, channelControl, channelSeries } from './channel-test.js';
import { hoursBasket, hoursControl, hoursSeries } from './hours-test.js';
import { supplierBasket, supplierControl, supplierSeries } from './supplier-test.js';
import { controlDeltaFrom, measuredServiceRate } from './levers.js';

const MS_DAY = 864e5;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const at = (d) => Date.parse(`${d}T00:00:00Z`);
const sum = (a) => a.reduce((s, x) => s + x, 0);
const r2 = (n) => Math.round(n * 100) / 100;

/** The last day of the room's data. */
export function dataEnd(room, seedNow = '2026-10-27') {
  if (room.fromToast?.end) return room.fromToast.end;
  /* A room on its own data (lib/data/empty.js): the last day it entered, or the end of its last week. Null while it has none. */
  if (room.ownBase) {
    const days = (room.days || []).map((r) => String(r.date)).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)).sort();
    const last = (room.history || []).at(-1);
    return [days.at(-1), last?.iso ? iso(at(last.iso) + 6 * MS_DAY) : null].filter(Boolean).sort().at(-1) ?? null;
  }
  // Sample: the last full week ends the Sunday before "now".
  const now = at(seedNow);
  const dow = new Date(now).getUTCDay();
  return iso(now - (dow === 0 ? 7 : dow) * MS_DAY);
}

/**
 * The room's own hourly pay: the register's time entries when the room
 * supplied them (levers.wage listed in leversOwn, as the other readers check
 * with mine()), else labor cost over labor hours on the days typed in that
 * carry both. Null when the room has neither: never a default rate, and
 * never the sample's wage a real group's room was copied with.
 */
export function ownWage(room) {
  const w = (room?.leversOwn || []).includes('wage') ? room?.levers?.wage : null;
  if (Number.isFinite(w) && w > 0) return w;
  const rows = (room?.days || []).filter((r) => Number(r.labor_cost) > 0 && Number(r.labor_hours) > 0);
  const hours = sum(rows.map((r) => Number(r.labor_hours)));
  return hours > 0 ? r2(sum(rows.map((r) => Number(r.labor_cost))) / hours) : null;
}

/** weekEnd for the i-th of n weekly values ending at `end` (oldest first). */
const weekEndOf = (end, i, n) => iso(at(end) - 7 * (n - 1 - i) * MS_DAY);

/**
 * The week number of the newest week in levers.serviceHours and levers.voidWeeks: weeks are numbered 0 (oldest) to
 * 3 and to 11 (the seven days ending on the last day of the data), by the seed and by lib/data/toast.js alike
 * (`week: 3 - weeksBack`, `week: 11 - weeksBack`).
 */
export const SERVICE_LAST_WEEK = 3;
export const VOID_LAST_WEEK = 11;
/** The week numbers that have rows, oldest first; a number outside 0..last has no date and is not read. */
const numberedWeeks = (rows, last) => [...new Set(rows.map((r) => r.week))].filter((w) => Number.isInteger(w) && w >= 0 && w <= last).sort((a, b) => a - b);

/** The lever each test measures, and the metric that reads it. */
export const LEVER_METRIC = {
  overtime: { metric: 'otMinutes', direction: 'down', unit: 'overtime min/wk', label: 'Overtime minutes a week' },
  labour: { metric: 'idleServerHours', direction: 'down', unit: 'server-h/wk', label: 'Server-hours above what covers needed' },
  void_comp: { metric: 'exceptionDollars', direction: 'down', unit: '$/wk', label: 'Voids, comps and discounts a week' },
  menu_margin: { metric: 'dishMargin', direction: 'up', unit: '$/wk', label: 'Weekly margin on the repriced dish' },
  mix: { metric: 'menuMargin', direction: 'up', unit: '$/wk', label: 'Weekly menu margin' },
  turns: { metric: 'turnMinutes', direction: 'down', unit: 'min/turn', label: 'Average dine-in turn' },
  /* Read against a basket frozen with the test (testBasket): the item and what the room usually buys, each app's fees and food costs, or a stretch of hours and its usual. */
  supplier: { metric: 'supplierCost', direction: 'down', unit: '$/wk', label: 'What an item costs a week at the amount you usually buy' },
  delivery: { metric: 'deliveryKept', direction: 'up', unit: '$/wk', label: 'What delivery leaves a week after fees and food' },
  hours: { metric: 'hoursKept', direction: 'up', unit: '$/wk', label: 'What chosen hours leave a week after food' },
};

/** The metrics read against a frozen basket. */
export const BASKET_METRICS = ['supplierCost', 'deliveryKept', 'hoursKept'];
const BASKET_READ = {
  supplierCost: { series: supplierSeries, control: supplierControl },
  deliveryKept: { series: channelSeries, control: channelControl },
  hoursKept: { series: hoursSeries, control: hoursControl },
};
/**
 * What a test on one of BASKET_METRICS freezes with its baseline, so later weeks are read the same way
 * whatever is entered since. Null when the room cannot be read for it (the caller says what is missing).
 * @param {any} room @param {string} metric @param {{ dish?: string, start?: string|null, own?: boolean, seedNow?: string }} [opts] dish: the item, for a supplier price; the stretch, for chosen hours
 */
export function testBasket(room, metric, { dish, start, own = false, seedNow } = {}) {
  const from = start ?? dataEnd(room, seedNow);
  if (!from) return null;
  if (metric === 'supplierCost') return supplierBasket(room, dish ?? '', from, { own });
  if (metric === 'deliveryKept') return channelBasket(room, from, { own });
  if (metric === 'hoursKept') return hoursBasket(room, dish ?? '', from, { own });
  return null;
}

/** The metrics worked out from plate costs: their tests freeze the costs their baseline was read at. */
export const COSTED_METRICS = ['dishMargin', 'menuMargin'];
/**
 * The plate costs a price test is read at, frozen with it, so correcting a recipe cost while it runs can never
 * read as money the change made. Dishes with no cost are left out: a dish nobody costed has no margin, and its
 * whole price is never counted as one.
 * @returns {Record<string, number>} by dish key
 */
export const plateCosts = (room) => Object.fromEntries((room?.menu || []).filter((m) => m.cost != null && room.levers?.priceHistory?.[m.key]).map((m) => [m.key, m.cost]));

/** The share of a week's sales that must carry a guest count for the week's few blank checks not to cost it its reading. */
export const GUESTS_COUNTED = 0.95;
const nearlyCounted = (h) => h.covers > 0 && h.guestNet > 0 && h.net > 0 && h.guestNet / h.net >= GUESTS_COUNTED && h.guestNet <= h.net * 1.0001;

/**
 * @param {object} room an applied room (applyInputs(...).rooms[id])
 * @param {string} metric one of LEVER_METRIC's metrics, or net | covers | orders | labour | avgCheck
 * @param {{ dish?: string, seedNow?: string, own?: boolean, pace?: number|null, basket?: any, costs?: Record<string, number> }} [opts] dish key for dishMargin, the item for supplierCost;
 *   basket (BASKET_METRICS only): what the test froze (testBasket).
 *   costs (COSTED_METRICS only): the plate costs a test froze (plateCosts). Left out, today's are read.
 *   own: read only weeks and lever data the room itself supplied (never a sample week
 *   standing in). A real group's tests and guardrails always read with own: true.
 *   pace (idleServerHours only): the guests a server-hour every week is read at. Left out, it is
 *   the pace measured on the room's hours today (servicePace), which moves as hours are added. A
 *   test passes the pace frozen with its baseline, so a week reads lower only when its server-hours
 *   or guests changed; null (a test with no frozen pace) is no reading at all.
 * @returns {{ weekEnd: string, value: number, services?: number|null }[]} services: days with data that week, when the source counted them
 */
export function weeklySeries(room, metric, opts = {}) {
  const series = readSeries(room, metric, opts);
  if (!opts.own || !series.some((p) => p.services == null)) return series;
  /* A register's lever weeks come with no day count of their own: they were read from that week's days, which the week's own row counts. */
  const days = new Map((room.history || []).filter((h) => h.own && Number.isFinite(h.days)).map((h) => [iso(at(h.iso) + 6 * MS_DAY), h.days]));
  return series.map((p) => (p.services == null && days.has(p.weekEnd) ? { ...p, services: days.get(p.weekEnd) } : p));
}
function readSeries(room, metric, { dish, seedNow, own = false, pace, basket, costs = plateCosts(room) } = {}) {
  const end = dataEnd(room, seedNow);
  const L = room.levers || {};
  const fromHistory = (pick) => {
    const rows = room.history.filter((h) => (!own || h.own) && pick(h) != null && Number.isFinite(pick(h)));
    return rows.map((h) => ({ weekEnd: iso(at(h.iso) + 6 * MS_DAY), value: r2(pick(h)), services: Number.isFinite(h.days) ? h.days : null }));
  };
  /*
   * Lever figures typed in by the day (history rows' `hand`, lib/data/apply.js) fill a week only where
   * the series has no reading for it: merged week by week, never in place of a register figure or a series.
   * Only into the room's own readings (own, or a room on its own data): a series read off the sample
   * (the sample group, or a screen showing a real room's sample figures) is never mixed with typed weeks.
   */
  const withHand = (series, key, pick = (h) => h.hand?.[key]) => {
    if (!own && !room.ownBase) return series;
    const have = new Set(series.map((p) => p.weekEnd));
    const typed = fromHistory((h) => (h.own ? pick(h) : null)).filter((p) => !have.has(p.weekEnd));
    return typed.length ? [...series, ...typed].sort((a, b) => a.weekEnd.localeCompare(b.weekEnd)) : series;
  };
  /* Lever data the room supplied itself (room.leversOwn); with own, anything else is not read. */
  const mine = (k) => !own || (room.leversOwn || []).includes(k);
  switch (metric) {
    case 'net': return fromHistory((h) => h.net);
    // A week whose register left guest counts blank (coversMissing) has no guest reading: never a short week, never a high check.
    // Unless nearly every dollar that week was rung with a guest count: then the few blank checks are filled at that week's own spend a guest.
    case 'covers': return fromHistory((h) => (!h.coversMissing ? h.covers : nearlyCounted(h) ? Math.round((h.covers * h.net) / h.guestNet) : null));
    // Orders rung up, for a room that never counts guests (a counter): how busy its weeks were.
    case 'orders': return fromHistory((h) => (h.checks > 0 ? h.checks : null));
    case 'labour': return fromHistory((h) => h.labour);
    // The same few blanks are left out of both sides. A room that never counts guests (a counter) reads dollars an order, every week alike.
    case 'avgCheck': {
      if (own && !room.history.some((h) => h.own && h.covers > 0)) return fromHistory((h) => (h.checks > 0 ? h.net / h.checks : null));
      return fromHistory((h) => (!h.covers ? null : !h.coversMissing ? h.net / h.covers : nearlyCounted(h) ? h.guestNet / h.covers : null));
    }
    case 'turnMinutes': {
      const own = fromHistory((h) => h.turn);
      if (own.length) return withHand(own, 'turn');
      // Sample: the four weeks of turns, as one reading per week.
      const t = mine('turns') ? L.turns || [] : [];
      const per = Math.ceil(t.length / 4);
      return withHand([0, 1, 2, 3].map((w) => t.slice(w * per, (w + 1) * per)).filter((c) => c.length).map((c, i, all) => ({ weekEnd: weekEndOf(end, i, all.length), value: r2(sum(c.map((x) => x.min)) / c.length) })), 'turn');
    }
    case 'otMinutes': {
      const own = fromHistory((h) => h.otMin);
      if (own.length) return withHand(own, 'otMin');
      const g = Object.values((mine('ot') && L.ot) || {});
      return withHand(g.length ? g[0].map((_, i) => ({ weekEnd: weekEndOf(end, i, g[0].length), value: sum(g.map((arr) => arr[i] || 0)) })) : [], 'otMin');
    }
    case 'idleServerHours': {
      // A test with no frozen pace has no reading: never the pace measured today standing in for the one its baseline was read at.
      if (pace === null) return [];
      const frozen = pace !== undefined;
      if (frozen && !(Number.isFinite(pace) && pace > 0)) return [];
      const hours = mine('serviceHours') ? L.serviceHours || [] : [];
      const rate = frozen ? pace : measuredServiceRate(hours)?.coversPerServerHour;
      // Dated from the week's own number, as dailySeries does: a week with no rows in the middle must not pull the earlier weeks seven days forward.
      const weeks = rate ? numberedWeeks(hours, SERVICE_LAST_WEEK) : [];
      // Weeks of guests and servers by hour typed in whole (apply.js handIdle) fill the weeks the register has no reading for.
      // At a frozen pace they are worked out again from the hours themselves (typedIdle), not taken from the row, which holds today's pace.
      const typed = frozen ? typedIdle(room, room.serviceOwn?.hours || [], pace) : null;
      return withHand(weeks.map((w) => ({
        weekEnd: weekEndOf(end, w, SERVICE_LAST_WEEK + 1),
        value: r2(sum(hours.filter((h) => h.week === w && h.servers != null).map((h) => Math.max(0, h.servers - Math.max(1, Math.ceil(h.covers / rate)))))),
      })), 'idleHours', typed ? (h) => typed.get(h.iso) : undefined);
    }
    case 'exceptionDollars': {
      const v = mine('voidWeeks') ? L.voidWeeks || [] : [];
      // Dated from the week's own number, never its place among the weeks that have rows: with a register week missing in the
      // middle, the earlier weeks keep their dates, so a typed week fills the missing one and never sits beside one the register read.
      const weeks = numberedWeeks(v, VOID_LAST_WEEK);
      return withHand(weeks.map((w) => ({ weekEnd: weekEndOf(end, w, VOID_LAST_WEEK + 1), value: r2(sum(v.filter((r) => r.week === w).map((r) => r.exceptions))) })), 'excDollars');
    }
    case 'dishMargin': {
      const m = room.menu.find((x) => x.key === dish);
      const ph = m && mine('priceHistory') && L.priceHistory?.[dish];
      if (!ph || costs[dish] == null) return [];
      return ph.map((p, i) => ({ weekEnd: weekEndOf(end, i, ph.length), value: r2((p.price - costs[dish]) * p.units) }));
    }
    case 'menuMargin': {
      const items = mine('priceHistory') ? room.menu.filter((m) => L.priceHistory?.[m.key] && costs[m.key] != null) : [];
      if (!items.length) return [];
      const n = Math.min(...items.map((m) => L.priceHistory[m.key].length));
      return Array.from({ length: n }, (_, i) => ({
        weekEnd: weekEndOf(end, i, n),
        value: r2(sum(items.map((m) => { const p = L.priceHistory[m.key][L.priceHistory[m.key].length - n + i]; return (p.price - costs[m.key]) * p.units; }))),
      }));
    }
    // Left out, the basket is worked out from the room today (a screen's preview); a test passes the one frozen with it, and null is no reading.
    case 'supplierCost': case 'deliveryKept': case 'hoursKept': {
      const b = basket === undefined ? testBasket(room, metric, { dish, own, seedNow }) : basket;
      return BASKET_READ[metric].series(room, b, end, { own });
    }
    default: return [];
  }
}

/**
 * The pace (guests a server-hour) `weeklySeries` reads server-hours above need at today, for the same
 * `own`: the register's hours when they are read and can measure one, else the hours typed in. A test
 * freezes it with its baseline (server/proof.ts) and reads every later week at that. Null: no reading.
 * @param {object} room an applied room @param {{ own?: boolean }} [opts] @returns {number|null}
 */
export function servicePace(room, { own = false } = {}) {
  const hours = !own || (room.leversOwn || []).includes('serviceHours') ? room.levers?.serviceHours || [] : [];
  const rate = measuredServiceRate(hours)?.coversPerServerHour;
  if (rate) return rate;
  return own || room.ownBase ? typedPace(room) : null;
}

/** Days of readings the source of a daily metric keeps; null when it keeps every day entered. */
export const DAILY_KEPT_DAYS = { idleServerHours: (SERVICE_LAST_WEEK + 1) * 7, serviceGuests: (SERVICE_LAST_WEEK + 1) * 7, net: null, covers: null, labour: null };

/** The metrics `dailySeries` can read by the day. Every other metric is weekly only. */
export const DAILY_METRICS = ['idleServerHours', 'net', 'covers', 'labour'];

/**
 * One reading per day of a metric, for a test that compares days with days
 * (lib/data/switchback.js). A day's value is that day's share of the weekly
 * figure `weeklySeries` reads, worked out the same way, so a week of days adds
 * up to the week. Only where the room's data is kept by the day: server-hours
 * above what covers needed (from covers and servers by hour), the guests
 * those same hours seated (`serviceGuests`, the alternating-day labor test's
 * guest check) and the days a
 * room entered itself (sales, covers, labor). Anything else returns [], and
 * the screen says the lever cannot be read by the day yet.
 * @param {object} room an applied room @param {string} metric
 * @param {{ seedNow?: string, own?: boolean }} [opts] as in weeklySeries
 * @returns {{ date: string, value: number, services: number }[]} oldest first
 */
export function dailySeries(room, metric, { seedNow, own = false, pace } = {}) {
  const L = room?.levers || {};
  const mine = (k) => !own || (room.leversOwn || []).includes(k);
  if (metric === 'idleServerHours' || metric === 'serviceGuests') {
    const hours = mine('serviceHours') ? L.serviceHours || [] : [];
    const guests = metric === 'serviceGuests';
    // A plan that froze the pace when it was saved reads every day at it (as a test window does), never at today's.
    const frozen = Number.isFinite(pace) && pace > 0;
    // Guests need no pace: they are the hours' own covers.
    const rate = guests ? 1 : frozen ? pace : measuredServiceRate(hours)?.coversPerServerHour;
    const end = dataEnd(room, seedNow);
    if (!rate || !end) return [];
    // A day is dated from its own week number, never its place among the weeks that have rows:
    // a closed week in the middle must not pull the earlier weeks seven days forward.
    const weeks = numberedWeeks(hours, SERVICE_LAST_WEEK);
    const out = [];
    weeks.forEach((w) => {
      const weekEnd = at(end) - 7 * (SERVICE_LAST_WEEK - w) * MS_DAY;
      for (let k = 6; k >= 0; k--) {
        const ms = weekEnd - k * MS_DAY;
        const name = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(ms).getUTCDay()];
        const rows = hours.filter((h) => h.week === w && h.day === name && h.servers != null);
        if (!rows.length) continue;
        const value = guests ? sum(rows.map((h) => Number(h.covers) || 0)) : sum(rows.map((h) => Math.max(0, h.servers - Math.max(1, Math.ceil(h.covers / rate)))));
        out.push({ date: iso(ms), value: r2(value), services: rows.length });
      }
    });
    return out;
  }
  const pick = { net: (r) => r.sales, covers: (r) => r.covers, labour: (r) => r.labor_cost }[metric];
  if (!pick) return [];
  return (room?.days || []).filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(String(r.date)) && pick(r) !== '' && pick(r) != null && Number.isFinite(Number(pick(r))))
    .map((r) => ({ date: String(r.date), value: r2(Number(pick(r))), services: 1 })).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * The comparison a test is read against: the same weeks for something the
 * change did not touch, so what the season did can be taken out of the result.
 *
 * Only where the room's own data holds an honest one: a repriced dish, compared
 * with the rest of the menu that has weekly price history; a supplier price,
 * compared with what other suppliers' prices did (supplier-test.js); delivery,
 * compared with what the room's other orders spend each (channel-test.js); a
 * stretch of hours, compared with the same hours on other days (hours-test.js).
 * Every other lever returns [] and is read against its guests (guestFit) or
 * stays before/after: shown, and (by the founder's decision D3) never billed.
 * A new comparison is added here, with a test, never assumed.
 *
 * Note on the dish comparison: guests who trade to another dish raise the
 * comparison, which lowers the measured effect. It errs against the claim.
 *
 * @param {object} room @param {string} metric
 * @param {{ dish?: string, seedNow?: string, own?: boolean, basket?: any, costs?: Record<string, number> }} [opts]
 * @returns {{ weekEnd: string, value: number }[]}
 */
export function controlSeries(room, metric, { dish, seedNow, own = false, basket, costs = plateCosts(room) } = {}) {
  if (BASKET_METRICS.includes(metric)) {
    const b = basket === undefined ? testBasket(room, metric, { dish, own, seedNow }) : basket;
    return BASKET_READ[metric].control(room, b, dataEnd(room, seedNow), { own });
  }
  if (metric !== 'dishMargin' || !dish) return [];
  if (own && !(room.leversOwn || []).includes('priceHistory')) return [];
  const ph = room.levers?.priceHistory || {};
  const treated = ph[dish];
  const others = (room.menu || []).filter((m) => m.key !== dish && costs[m.key] != null && Array.isArray(ph[m.key]) && ph[m.key].length);
  if (!treated?.length || !others.length) return [];
  const end = dataEnd(room, seedNow);
  const n = Math.min(treated.length, ...others.map((m) => ph[m.key].length));
  return Array.from({ length: n }, (_, i) => ({
    weekEnd: weekEndOf(end, i, n),
    value: r2(sum(others.map((m) => { const p = ph[m.key][ph[m.key].length - n + i]; return (p.price - costs[m.key]) * p.units; }))),
  }));
}

/**
 * What the season did by one checkpoint, on the treated metric's scale: the
 * comparison's move from its frozen baseline, as a share, times the treated
 * baseline. Null when there is no reading or no baseline: never zero standing in.
 */
export function controlDeltaAt(control, weekEnd, treatedBaseline, controlBaseline) {
  const now = control.find((p) => p.weekEnd === weekEnd)?.value;
  if (now == null || !(controlBaseline > 0)) return null;
  return controlDeltaFrom(treatedBaseline, controlBaseline, now);
}

/**
 * The guest comparison: for a lever with no matched comparison in the room's
 * own data, what the guests who came would have predicted, so a busy week or
 * a holiday is never counted as the change's win.
 *
 * From the room's own weeks before the test starts, a straight line is fitted
 * between the lever's weekly figure and that week's guests (least squares).
 * At a checkpoint the expected figure is that line read at the week's guests;
 * the comparison's move (what controlDelta carries) is the expected figure
 * minus the test's frozen baseline, so the change is read as observed minus
 * expected. Rules:
 *  - Only the room's own weeks (pass `own` as the proof loop does), at least
 *    GUEST_FIT_MIN_WEEKS of them with both readings, else no comparison.
 *  - The expected figure comes from every fitted week, not just the four the
 *    baseline is read over: a test started right after a bad stretch (which is
 *    when a detector flags one) is not credited with the bounce back to normal.
 *  - Frozen when the test starts (the line, its spread, the guests it saw);
 *    never refitted.
 *  - Cautious by construction: the line is read one standard error of its
 *    prediction toward the claim's side (guestDeltaAt), so an uncertain fit
 *    errs against the claim.
 *  - A week whose guests are outside what the fit saw (by more than
 *    GUEST_RANGE_PCT either side) has no comparison: a line is not trusted
 *    where it was never measured. Then that checkpoint is before/after and,
 *    like every before/after result, the test is shown and never billed.
 *  - A room that never counts guests (a counter) is read against its orders
 *    instead, week for week; which one was used is frozen with the fit (`by`).
 *  - Not for turn time: a faster turn seats more guests, so adjusting for
 *    guests would take out part of the change itself.
 * Pure. Returns null when there is no honest fit.
 */
export const GUEST_FIT_MIN_WEEKS = 8;
export const GUEST_FIT_MAX_WEEKS = 26;
export const GUEST_RANGE_PCT = 15;
/** The metrics a guest comparison is read for: test metrics with no matched comparison whose guests the change does not move. */
export const GUEST_COMPARED = ['otMinutes', 'idleServerHours', 'exceptionDollars', 'menuMargin'];
/** How a room's own weeks say how busy they were: guests, or orders where no week ever counted a guest. */
export const countedBy = (room, own = false) => (own && !(room.history || []).some((h) => h.own && h.covers > 0) ? 'orders' : 'covers');

/**
 * @param {object} room an applied room @param {string} metric @param {string} startedAt YYYY-MM-DD
 * @param {{ seedNow?: string, own?: boolean, pace?: number|null }} [opts] as in weeklySeries (pace for server-hours)
 * @returns {{ slope: number, se: number, mean: number, coversMean: number, sxx: number, resid: number, n: number,
 *   baseline: number, coversBase: number, lo: number, hi: number, weeks: number, by?: 'orders' } | null}
 */
export function guestFit(room, metric, startedAt, { seedNow, own = false, pace } = {}) {
  if (!GUEST_COMPARED.includes(metric) || !room) return null;
  const series = weeklySeries(room, metric, { seedNow, own, ...(metric === 'idleServerHours' ? { pace } : {}) });
  const by = countedBy(room, own);
  const covers = weeklySeries(room, by, { seedNow, own });
  const byWeek = new Map(covers.filter((p) => Number.isFinite(p.value) && p.value > 0).map((p) => [p.weekEnd, p.value]));
  const pts = series.filter((p) => p.weekEnd <= startedAt && Number.isFinite(p.value) && byWeek.has(p.weekEnd))
    .slice(-GUEST_FIT_MAX_WEEKS).map((p) => ({ x: byWeek.get(p.weekEnd), y: p.value, weekEnd: p.weekEnd }));
  const n = pts.length;
  if (n < GUEST_FIT_MIN_WEEKS) return null;
  const mx = sum(pts.map((p) => p.x)) / n, my = sum(pts.map((p) => p.y)) / n;
  const sxx = sum(pts.map((p) => (p.x - mx) ** 2));
  if (!(sxx > 0)) return null;
  const slope = sum(pts.map((p) => (p.x - mx) * (p.y - my))) / sxx;
  const resid = Math.sqrt(sum(pts.map((p) => (p.y - my - slope * (p.x - mx)) ** 2)) / (n - 2));
  const se = resid / Math.sqrt(sxx);
  // The test's own baseline (the same weeks and rule startWindow freezes) and those weeks' guests.
  const baseline = baselineOf(series, startedAt);
  const base = pts.slice(-4);
  const xs = pts.map((p) => p.x);
  return {
    slope, se: Number.isFinite(se) ? se : 0, mean: my, coversMean: mx, sxx, resid: Number.isFinite(resid) ? resid : 0, n,
    baseline, coversBase: sum(base.map((p) => p.x)) / base.length, lo: Math.min(...xs), hi: Math.max(...xs), weeks: n, ...(by === 'orders' ? { by } : {}),
  };
}

/**
 * The guest comparison's move by one checkpoint, in the lever's units: the
 * line's expected figure at that week's guests, read one standard error of
 * its prediction toward the claim's side, minus the frozen baseline. Null when
 * that week has no guest reading or its guests are outside what the fit saw:
 * never zero standing in.
 * @param {ReturnType<typeof guestFit>} fit @param {{ weekEnd: string, value: number }[]} covers
 * @param {string} weekEnd @param {'up'|'down'} direction
 */
export function guestDeltaAt(fit, covers, weekEnd, direction) {
  if (!fit || !Number.isFinite(fit.slope) || !Number.isFinite(fit.baseline) || !Number.isFinite(fit.mean)) return null;
  const now = covers.find((p) => p.weekEnd === weekEnd)?.value;
  if (!Number.isFinite(now) || now <= 0) return null;
  const pad = GUEST_RANGE_PCT / 100;
  if (now < fit.lo * (1 - pad) || now > fit.hi * (1 + pad)) return null;
  const expected = fit.mean + fit.slope * (now - fit.coversMean);
  const sePred = fit.resid * Math.sqrt(1 / fit.n + (now - fit.coversMean) ** 2 / fit.sxx);
  // Up is better: a higher expected figure leaves the change less gain. Down is better: a lower one does.
  const cautious = direction === 'up' ? expected + sePred : expected - sePred;
  return r2(cautious - fit.baseline);
}

/** Mean of the `n` weeks ending on or before `weekEnd`: a test's frozen baseline.
 * @param {{ weekEnd: string, value: number }[]} series @param {string} weekEnd @param {number} [n] */
export function baselineOf(series, weekEnd, n = 4) {
  const prior = series.filter((p) => p.weekEnd <= weekEnd).slice(-n);
  return prior.length ? r2(sum(prior.map((p) => p.value)) / prior.length) : null;
}

/**
 * Checkpoints due for a test started at `startedAt` (a weekEnd): day 7k reads
 * the week ending startedAt + 7k days, when the data has it.
 */
export function dueCheckpoints(series, startedAt, windowDays = 28, every = 7) {
  const out = [];
  for (let day = every; day <= windowDays; day += every) {
    const want = iso(at(startedAt) + day * MS_DAY);
    const p = series.find((x) => x.weekEnd === want);
    if (p) out.push({ day, weekEnd: want, observed: p.value, services: p.services ?? null });
  }
  return out;
}

/** Days of data since a test started (what the window has watched). */
export function dataDay(room, startedAt, seedNow) {
  const end = dataEnd(room, seedNow);
  return end ? Math.max(0, Math.round((at(end) - at(startedAt)) / MS_DAY)) : 0;
}
