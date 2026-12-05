/**
 * The brain side of the detailed rows (docs/STORAGE.md, the std_* tables in
 * server/db/schema.ts): checks, lines, shifts scheduled and worked, invoice
 * lines and count lines, read into what the brain learns and scores with.
 * server/brain-detail.ts loads a real room's latest revisions and calls these.
 *
 *   hourActuals        checks + shifts → covers, sales, hours worked and scheduled, servers on, by hour
 *   serviceActuals     those hours → lunch and dinner
 *   seriesFromStandard std days → the Covercast series (the shape seriesFromOrders gives)
 *   scheduledVsWorked  per service, the schedule beside the clock-ins, naming a missing side
 *   staffingExecuted   did a staffing change show up in the clock-ins (evidence.js words)
 *   priceMoves         each supplier item's price over time (twin of server/storage-reads.ts priceHistory)
 *   countGaps          count lines: expected beside on hand
 *   detailFact         a Sous fact that service-level detail is on file
 *   serviceScore       Covercast's day-before calls scored by lunch and dinner, and staffing priced by the hour
 *   staffingChecks     each approved staffing change read against the stored clock-ins (evidence only)
 *   detailChecks       data checks the stored rows add: covers the POS could not give, late corrections, totals that disagree
 *   scoreFact, staffingFact, checksFact  those three as Sous facts (say + todo)
 *
 * Nothing here changes a page figure: the browser has no detailed rows, so
 * the detail only adds evidence, scoring by service and hour, and checks.
 *
 * Every function returns null or [] when its rows are absent, so a caller
 * falls back to today's day summaries. A missing side is never read as zero:
 * unknown guests stay null, a day with no shift rows has null hours.
 *
 * Row shapes (lib/data/standard.js toStandard, stored as server/db/schema.ts
 * std_checks / std_lines / std_shifts / std_invoice_lines / std_count_lines;
 * times may come back as ISO strings or Date objects):
 *   check  { checkId, openedAt, closedAt, paidAt, channel, diningOption, guests|null, netCents, taxCents, tipsCents, discountCents, voidCents, compCents, voided, serverRef, tableRef }
 *   line   { checkId, lineNo, name, category, menuGroup, qty, netCents, grossCents, voided, orderedAt, sentAt, modifiers }
 *   shift  { kind: 'worked'|'scheduled', shiftNo, employeeRef, role, startAt, endAt, hours, regularHours, overtimeHours, rateCents, wageCents }
 *   invoice line { source, day|null, invoiceRef, vendor, item, unit, billedQty, receivedQty, unitCents, totalCents, fingerprint, current? }
 *   count line   { day|null, item, unit, onHand, opening|null, received|null, expected|null, unitCents|null, current? }
 *   std day      { date, source, revision, totals, gaps, builtAt } (std_days, one row per revision; `day` is accepted for `date`)
 * Times are UTC instants; local hours are read in the room's tz, and a stamp
 * before BUSINESS_DAY_STARTS (4 am) belongs to the business day before.
 *
 * Pure: no clock (asOf is passed in), no randomness, no server imports.
 */
import { DEFAULT_TZ } from './pos/canonical.js';
import { BUSINESS_DAY_STARTS } from './pos/generic.js';
import { localStamp } from './toast-api.js';
import { serviceOfHour } from './forecast/shift-pulse.js';
import { dayAheadRows } from './forecast/tune.js';
import { nightlyCalls, SCORE_MIN } from './forecast/scorecard.js';
import { staffingMissCost } from './forecast/miss-cost.js';
import { dayQuality } from './day-quality.js';

export const DETAIL_VERSION = 'detail-1';

/** A role that waits tables, for servers on the floor. */
export const SERVER_ROLE = /server|waiter|waitress|front/i;
/** Within this much a staffing change counts as made (half a server, one hour). */
export const EXECUTED_TOL = { servers: 0.5, hours: 1 };
/** A supplier price counts as risen at this share (server/storage-reads.ts PRICE_RISE). */
export const PRICE_RISE = 0.03;

const HOUR_MS = 36e5;
const DAY_MS = 864e5;
const list = (x) => (Array.isArray(x) ? x : []);
const r2 = (n) => Math.round(n * 100) / 100;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
/** An instant from an ISO string or a Date (the database gives Dates); null when it is not one. */
const ms = (v) => {
  if (v == null || v === '') return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
};
const prevDate = (d) => new Date(Date.parse(`${d}T12:00:00Z`) - DAY_MS).toISOString().slice(0, 10);

/** An instant → its local parts in tz: business date, clock hour, minutes past midnight, start of the local hour. */
function localOf(t, tz) {
  const s = localStamp(new Date(t).toISOString(), tz);
  if (!s) return null;
  const date = s.slice(0, 10), hour = +s.slice(11, 13), min = +s.slice(14, 16), sec = +s.slice(17, 19);
  return {
    iso: hour >= BUSINESS_DAY_STARTS ? date : prevDate(date),
    hour, min: hour * 60 + min,
    hourStart: t - (min * 60 + sec) * 1000 - (t % 1000),
  };
}

/** The service an hour belongs to; the small hours after midnight belong to the night before's dinner. */
export const serviceOf = (hour) => serviceOfHour(hour < BUSINESS_DAY_STARTS ? hour + 24 : hour);

/**
 * Checks and shifts → one row per business day and local hour.
 * covers: guests of live checks opened that hour (null when any is unknown;
 * 0 only when the day has checks and none opened that hour). sales: net
 * dollars. workedHours / scheduledHours: each shift's overlap with the hour,
 * null on a day with no shift of that kind. serversOn: worked shifts in a
 * server role on at half past, null when no worked shift that day has a role.
 * @param {{ checks?: any[], shifts?: any[], tz?: string }} [opt]
 * @returns {{ iso: string, hour: number, covers: number|null, sales: number|null, workedHours: number|null, scheduledHours: number|null, serversOn: number|null }[]}
 */
export function hourActuals({ checks = [], shifts = [], tz = DEFAULT_TZ } = {}) {
  const slots = new Map();
  const slot = (iso, hour, hourStart) => {
    const k = `${iso}|${String(hour).padStart(2, '0')}`;
    let s = slots.get(k);
    if (!s) { s = { iso, hour, hourStart, guests: 0, unknown: false, cents: 0, worked: 0, scheduled: 0 }; slots.set(k, s); }
    return s;
  };
  const checkDays = new Set();
  for (const c of list(checks)) {
    if (!c || c.voided) continue;
    const t = ms(c.openedAt);
    if (t == null) continue;
    const L = localOf(t, tz);
    if (!L) continue;
    checkDays.add(L.iso);
    const s = slot(L.iso, L.hour, L.hourStart);
    if (c.guests == null || !finite(+c.guests)) s.unknown = true; else s.guests += Math.max(0, Math.round(+c.guests));
    s.cents += Math.round(+c.netCents || 0);
  }
  const days = { worked: new Set(), scheduled: new Set() };
  const roled = new Set();
  const worked = [];
  for (const sh of list(shifts)) {
    if (!sh || (sh.kind !== 'worked' && sh.kind !== 'scheduled')) continue;
    const a = ms(sh.startAt), b = ms(sh.endAt);
    if (a == null || b == null || b <= a) continue;
    const key = sh.kind === 'worked' ? 'worked' : 'scheduled';
    const startDay = localOf(a, tz)?.iso;
    if (startDay) days[key].add(startDay);
    if (key === 'worked') {
      worked.push({ a, b, server: SERVER_ROLE.test(String(sh.role ?? '')) });
      if (startDay && sh.role) roled.add(startDay);
    }
    for (let t = a; t < b;) {
      const L = localOf(t, tz);
      if (!L) break;
      const next = Math.min(b, L.hourStart + HOUR_MS);
      days[key].add(L.iso);
      if (key === 'worked' && sh.role) roled.add(L.iso);
      slot(L.iso, L.hour, L.hourStart)[key] += (next - t) / HOUR_MS;
      t = next;
    }
  }
  const out = [];
  for (const s of [...slots.values()].sort((x, y) => (x.iso < y.iso ? -1 : x.iso > y.iso ? 1 : x.hourStart - y.hourStart))) {
    const hasChecks = checkDays.has(s.iso);
    const mid = s.hourStart + HOUR_MS / 2;
    out.push({
      iso: s.iso, hour: s.hour,
      covers: !hasChecks || s.unknown ? null : s.guests,
      sales: hasChecks ? s.cents / 100 : null,
      workedHours: days.worked.has(s.iso) ? r2(s.worked) : null,
      scheduledHours: days.scheduled.has(s.iso) ? r2(s.scheduled) : null,
      serversOn: roled.has(s.iso) ? worked.filter((w) => w.server && w.a <= mid && mid < w.b).length : null,
    });
  }
  return out;
}

/** Sum of the known values; null when none is known. `strict`: null when any is unknown. */
const sumOf = (xs, strict = false) => {
  if (strict && xs.some((x) => x == null)) return null;
  const k = xs.filter(finite);
  return k.length ? r2(k.reduce((a, x) => a + x, 0)) : null;
};

/**
 * Hours → one row per business day and service (lunch before 16:00, dinner
 * from then, the small hours with dinner). Covers are null when any hour's
 * are unknown.
 * @returns {{ iso: string, service: 'lunch'|'dinner', covers: number|null, net: number|null, workedHours: number|null, scheduledHours: number|null, serversPeak: number|null }[]}
 */
export function serviceActuals(hours) {
  const by = new Map();
  for (const h of list(hours)) {
    const service = serviceOf(h.hour);
    const k = `${h.iso}|${service}`;
    const g = by.get(k) ?? { iso: h.iso, service, rows: [] };
    g.rows.push(h);
    by.set(k, g);
  }
  return [...by.values()].sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : a.service === 'lunch' ? -1 : 1)).map((g) => {
    const peaks = g.rows.map((r) => r.serversOn).filter(finite);
    const withChecks = g.rows.filter((r) => r.sales != null);
    return {
      iso: g.iso, service: g.service,
      covers: withChecks.length ? sumOf(withChecks.map((r) => r.covers), true) : null,
      net: withChecks.length ? sumOf(withChecks.map((r) => r.sales)) : null,
      workedHours: sumOf(g.rows.map((r) => r.workedHours)),
      scheduledHours: sumOf(g.rows.map((r) => r.scheduledHours)),
      serversPeak: peaks.length ? Math.max(...peaks) : null,
    };
  });
}

/**
 * Stored std days → the Covercast series, the shape seriesFromOrders() gives
 * for the same orders (days, hours, quarters, items), so it can replace it.
 * Pass the latest revision of each date only. Voided checks and voided lines
 * don't count; a date with no live check is left out (closed or not pulled),
 * never zero. Covers are null where any live check's guests are unknown
 * (seriesFromOrders reads a blank as 0; this never does).
 * @param {{ date?: string, day?: string, tz?: string, checks?: any[], lines?: any[], shifts?: any[] }[]} stdDays
 */
export function seriesFromStandard(stdDays) {
  const rows = list(stdDays).map((d) => (d && d.date == null && d.day != null ? { ...d, date: d.day } : d)).filter((d) => d && /^\d{4}-\d{2}-\d{2}$/.test(String(d.date || '')));
  if (!rows.length) return null;
  const days = [], hours = [], quarters = [], items = [];
  for (const d of [...rows].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    const tz = d.tz || DEFAULT_TZ;
    const live = list(d.checks).filter((c) => c && !c.voided);
    if (!live.length) continue;
    let guests = 0, unknown = false, cents = 0;
    const byH = new Map(), byQ = new Map();
    for (const c of live) {
      const g = c.guests == null || !finite(+c.guests) ? null : Math.max(0, Math.round(+c.guests));
      const n = Math.round(+c.netCents || 0);
      if (g == null) unknown = true; else guests += g;
      cents += n;
      const t = ms(c.openedAt);
      const L = t == null ? null : localOf(t, tz);
      if (!L) continue;
      const h = L.hour, q = Math.floor(L.min / 15) * 15;
      for (const [m, k] of [[byH, h], [byQ, q]]) {
        const b = m.get(k) ?? { covers: 0, unknown: false, cents: 0 };
        if (g == null) b.unknown = true; else b.covers += g;
        b.cents += n;
        m.set(k, b);
      }
    }
    days.push({ iso: d.date, covers: unknown ? null : guests, net: r2(cents / 100), source: 'pos' });
    for (const [hour, b] of [...byH].sort((a, b) => a[0] - b[0])) hours.push({ iso: d.date, hour, covers: b.unknown ? null : b.covers, sales: r2(b.cents / 100) });
    for (const [min, b] of [...byQ].sort((a, b) => a[0] - b[0])) quarters.push({ iso: d.date, min, covers: b.unknown ? null : b.covers, sales: r2(b.cents / 100) });
    const byI = new Map();
    for (const l of list(d.lines)) {
      if (!l || l.voided) continue;
      const name = String(l.name ?? '').trim();
      if (!name) continue;
      byI.set(name, (byI.get(name) ?? 0) + (+l.qty || 1));
    }
    for (const [item, qty] of byI) items.push({ iso: d.date, item, qty });
  }
  return { days, hours, quarters, items, itemWeeks: [], source: 'standard' };
}

/**
 * Per business day and service: hours on the schedule beside hours clocked
 * in. A side with no rows is named in `missing` and never read as zero; a
 * service with neither side is left out.
 * @returns {{ iso: string, service: string, scheduledHours: number|null, workedHours: number|null, overHours: number|null, missing: 'schedule'|'clock-ins'|null }[]}
 */
export function scheduledVsWorked(hours) {
  return serviceActuals(hours)
    .filter((s) => s.scheduledHours != null || s.workedHours != null)
    .map((s) => ({
      iso: s.iso, service: s.service, scheduledHours: s.scheduledHours, workedHours: s.workedHours,
      overHours: s.scheduledHours != null && s.workedHours != null ? r2(s.workedHours - s.scheduledHours) : null,
      missing: s.scheduledHours == null ? 'schedule' : s.workedHours == null ? 'clock-ins' : null,
    }));
}

/** One measure against its baseline: 'confirmed' | 'contradicted' | 'not_seen', or null when it can't be read. */
function judge(want, base, got, tol) {
  if (!finite(want) || want === 0 || !finite(base) || !finite(got)) return null;
  const delta = got - base;
  if (Math.abs(delta) <= tol) return 'not_seen';
  if (Math.sign(delta) !== Math.sign(want)) return 'contradicted';
  return Math.abs(delta) >= Math.abs(want) - tol ? 'confirmed' : 'not_seen';
}

/**
 * Did a staffing change show up in the clock-ins? `change` is the move
 * against `baseline` (servers: -1 is one server fewer; hours: -4 is four
 * hours fewer), read on that date's service. In evidence.js's words:
 *   confirmed     worked hours or peak servers moved the way the change says (within half a server or 1 hour)
 *   contradicted  they moved the other way
 *   not_seen      the clock-ins are there and show no such change
 *   unknown       no clock-ins for that day, or nothing to compare them with
 */
export function staffingExecuted({ date, service, change = {}, baseline = {} } = {}, hours) {
  const rows = list(hours).filter((h) => h.iso === date && (!service || serviceOf(h.hour) === service));
  if (!rows.some((h) => h.workedHours != null)) return 'unknown';
  const peaks = rows.map((r) => r.serversOn).filter(finite);
  const worked = sumOf(rows.map((r) => r.workedHours)) ?? 0;
  const reads = [
    judge(change.servers, baseline?.serversOn, peaks.length ? Math.max(...peaks) : null, EXECUTED_TOL.servers),
    judge(change.hours, baseline?.workedHours, worked, EXECUTED_TOL.hours),
  ].filter(Boolean);
  if (!reads.length) return 'unknown';
  if (reads.includes('contradicted')) return 'contradicted';
  if (reads.includes('confirmed')) return 'confirmed';
  return 'not_seen';
}

/**
 * Each supplier item's price over time, from invoice lines: one point a day
 * (the day's highest, so a cheaper line never hides a rise), the same line
 * entered twice (same fingerprint) counted once, rises latest against first
 * in the window. The pure twin of server/storage-reads.ts priceHistory.
 * Null when no line falls in the window.
 * @param {any[]} invoiceLines @param {{ asOf: string, days?: number, rise?: number }} opt
 */
export function priceMoves(invoiceLines, { asOf, days = 180, rise = PRICE_RISE } = {}) {
  const to = String(asOf ?? '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) return null;
  const from = new Date(Date.parse(`${to}T12:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);
  const seen = new Set();
  const byItem = new Map();
  for (const r of list(invoiceLines)) {
    if (!r?.day || r.day < from || r.day > to || !finite(+r.unitCents) || !String(r.item ?? '').trim()) continue;
    const fp = r.fingerprint ?? null; // the same line entered twice (an undone entry's lines included: a price paid is a price paid)
    if (fp != null) { if (seen.has(fp)) continue; seen.add(fp); }
    const key = [r.vendor ?? '', r.item, r.unit ?? ''].map((s) => String(s).trim().toLowerCase()).join('|');
    const g = byItem.get(key) ?? { vendor: r.vendor ?? null, item: r.item, unit: r.unit ?? null, lines: 0, perDay: new Map() };
    g.lines++;
    g.perDay.set(r.day, Math.max(g.perDay.get(r.day) ?? 0, Math.round(+r.unitCents)));
    byItem.set(key, g);
  }
  if (!byItem.size) return null;
  const items = [...byItem.values()].map((g) => {
    const points = [...g.perDay].map(([day, unitCents]) => ({ day, unitCents })).sort((a, b) => a.day.localeCompare(b.day));
    const first = points[0], last = points.at(-1);
    const changeCents = last.unitCents - first.unitCents;
    const share = first.unitCents > 0 ? changeCents / first.unitCents : null;
    return { vendor: g.vendor, item: g.item, unit: g.unit, lines: g.lines, points, first, last, changeCents, share: share == null ? null : Math.round(share * 1000) / 1000, rose: points.length > 1 && share != null && share >= rise, claim: 'Observed' };
  }).sort((a, b) => Number(b.rose) - Number(a.rose) || (b.share ?? 0) - (a.share ?? 0) || a.item.localeCompare(b.item));
  return { from, to, rule: { rise }, items, rose: items.filter((i) => i.rose).length };
}

/**
 * Count lines → per item, what was on hand against what was expected, where
 * both were counted. Null with no count lines; [] when none has both.
 * @returns {{ day: string|null, item: string, unit: string|null, expected: number, onHand: number, variance: number, share: number|null, valueCents: number|null, claim: 'Observed' }[] | null}
 */
export function countGaps(countLines) {
  const rows = list(countLines);
  if (!rows.length) return null;
  return rows.filter((r) => r && r.current !== false && finite(r.onHand) && finite(r.expected)).map((r) => {
    const variance = r2(r.onHand - r.expected);
    return {
      day: r.day ?? null, item: r.item, unit: r.unit ?? null, expected: r.expected, onHand: r.onHand, variance,
      share: r.expected !== 0 ? Math.round((variance / r.expected) * 1000) / 1000 : null,
      valueCents: finite(r.unitCents) ? Math.round(variance * r.unitCents) : null,
      claim: 'Observed',
    };
  });
}

const dateLabel = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * A Sous fact: service-level detail is on file, so lunch and dinner are read
 * apart and a staffing change can be checked against the clock-ins. Null with
 * no hours. Every figure in `say` is in `text`.
 */
export function detailFact(hours, services) {
  const h = list(hours);
  if (!h.length) return null;
  const svc = list(services).length ? list(services) : serviceActuals(h);
  const dates = [...new Set(h.map((x) => x.iso))].sort();
  const n = dates.length;
  const clocked = new Set(h.filter((x) => x.workedHours != null).map((x) => x.iso)).size;
  const planned = new Set(h.filter((x) => x.scheduledHours != null).map((x) => x.iso)).size;
  const read = svc.filter((s) => s.covers != null || s.workedHours != null).length;
  const text = `Checks by hour are on file for ${n} ${n === 1 ? 'day' : 'days'}, ${dateLabel(dates[0])} to ${dateLabel(dates.at(-1))}: ${read} ${read === 1 ? 'service' : 'services'} read on their own. Clock-ins on ${clocked} ${clocked === 1 ? 'day' : 'days'}, the schedule on ${planned}.`;
  const say = clocked
    ? `I can see each lunch and dinner on its own now, with who clocked in, on ${n} ${n === 1 ? 'day' : 'days'}.`
    : `I can see each lunch and dinner on its own now, on ${n} ${n === 1 ? 'day' : 'days'}. I can't see clock-ins yet.`;
  const todo = clocked ? 'Nothing to do. Keep the POS connected so every service is read.' : 'Connect clock-ins so I can check staffing changes were made.';
  return { id: 'data:detail', topic: 'data', label: 'Service-level detail', go: 'inputs', text, say, todo };
}

// ── What the brain does with the detail (server/brain-detail.ts) ────────────
// Each of these only adds a read beside the room's figures: a score by
// service, evidence on a staffing change, a data check. None feeds back into
// a forecast, a task's status or a page figure.

const usd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const pct = (n) => `${Math.abs(n)}%`;
const r1 = (n) => Math.round(n * 10) / 10;
const SERVICES = /** @type {const} */ (['lunch', 'dinner']);

/**
 * Covercast's day-before calls (the backtest's re-run of past days, so
 * Simulated) scored on lunch and dinner apart, from the services the stored
 * checks give, and the staffing on those services priced hour by hour from
 * the clock-ins (Observed; only with the room's costs and rate). A service is
 * scored only from SCORE_MIN nights. Null when neither part has anything.
 * @param {any} series the room's Covercast series (its own days)
 * @param {{ services?: any[], hours?: any[], blocked?: Set<string> | string[], rate?: number | null, costs?: any, signals?: any }} [opt]
 */
export function serviceScore(series, { services = [], hours = [], blocked = new Set(), rate = null, costs = null, signals = {} } = {}) {
  const svc = list(services).filter((s) => finite(s?.covers));
  const skip = blocked instanceof Set ? blocked : new Set(list(blocked));
  const by = {};
  if (svc.length && series?.days?.length) {
    const rows = dayAheadRows(series, { signals });
    const nights = rows ? nightlyCalls(rows, { blocked: skip, services: svc }) : [];
    for (const sv of SERVICES) {
      const ns = nights.filter((x) => x.service === sv);
      if (ns.length < SCORE_MIN) continue;
      const A = ns.reduce((a, x) => a + x.actual, 0);
      const bias = r1((Math.exp(ns.reduce((a, x) => a + x.logRatio, 0) / ns.length) - 1) * 100);
      by[sv] = { n: ns.length, from: ns[0].iso, through: ns.at(-1).iso, wape: A > 0 ? r1((ns.reduce((a, x) => a + Math.abs(x.actual - x.call), 0) / A) * 100) : null, bias };
    }
  }
  // Hours after midnight are the night before's dinner here, as everywhere in this file.
  const shifted = list(hours).filter((h) => !skip.has(h.iso)).map((h) => (h.hour < BUSINESS_DAY_STARTS ? { ...h, hour: h.hour + 24 } : h));
  const staffing = costs ? staffingMissCost([], { costs, hours: shifted, rate }) : null;
  if (!Object.keys(by).length && !staffing) return null;
  return { version: DETAIL_VERSION, claim: 'Simulated', services: by, staffing };
}

/** serviceScore as a Sous fact (topic forecast). Null with nothing scored. Every figure in `say` is in `text`. */
export function scoreFact(score, name = '') {
  if (!score) return null;
  const parts = SERVICES.filter((s) => score.services?.[s]?.wape != null).map((s) => ({ s, ...score.services[s] }));
  const st = score.staffing && score.staffing.n > 0 ? score.staffing : null;
  if (!parts.length && !st) return null;
  const where = name ? ` at ${name}` : '';
  const scored = parts.map((p) => `${p.s} missed by ${p.wape}% over ${p.n} nights, calls ran ${pct(p.bias)} ${p.bias >= 0 ? 'high' : 'low'}`).join('; ');
  const staffed = st ? `Staffing against covers hour by hour, from the clock-ins on ${st.n} ${st.n === 1 ? 'service' : 'services'}: ${st.shortHours} server-hours short and ${st.idleHours} idle, about ${usd(st.cost)} (Observed).` : '';
  const text = [parts.length ? `Covercast's day-before calls by service${where}, re-run on past days (Simulated): ${scored}.` : '', staffed].filter(Boolean).join(' ');
  const worst = [...parts].sort((a, b) => Math.abs(b.bias) - Math.abs(a.bias))[0];
  const leans = worst && Math.abs(worst.bias) >= 5;
  const say = parts.length
    ? `I now score lunch and dinner apart. ${parts.map((p) => `${p.s[0].toUpperCase()}${p.s.slice(1)} misses by ${p.wape}%`).join(', ')}.`
    : `I can price staffing hour by hour now: about ${usd(st.cost)} of short and idle hours (Observed).`;
  const todo = leans
    ? (worst.bias < 0 ? `Staff a little above my call at ${worst.s}; it tends to run busier than I say.` : `Staff a little below my call at ${worst.s}; it tends to run quieter than I say.`)
    : st && st.short > st.idle ? 'Add a little cover in the busiest hours; short hours cost more than idle ones here.' : 'Nothing to do. I score each service every night.';
  return { id: 'forecast:services', topic: 'forecast', also: ['service'], label: 'Forecast by service', go: 'service', claim: parts.length ? 'Simulated' : 'Observed', text, say, todo };
}

/** Task statuses whose change may be in the clock-ins (cancelled ones never are). */
const LIVE_TASK = new Set(['open', 'done', 'verified', 'mismatch']);
const SHIFT_ID = /^shift:(\d{4}-\d{2}-\d{2}):(lunch|dinner):(start|end|add):/;

/**
 * Each approved staffing change (a shift:… task) read against the stored
 * clock-ins with staffingExecuted. Evidence only: a task's status is moved by
 * server/tasks.ts verifyTasks alone, from the clock-ins entered on Data.
 *   add         one more server than the schedule had (task.evidence.schedule.servers)
 *   start / end the service's worked hours down by the minutes moved, against
 *               its scheduled hours (unknown with no schedule, or a change
 *               smaller than the hour the clock-ins can tell apart)
 * @param {any[]} tasks task rows (listTasks) @param {any[]} hours hourActuals
 * @returns {{ id: string, title: string, date: string, service: string, kind: string, status: string, state: 'confirmed'|'contradicted'|'not_seen'|'unknown' }[]}
 */
export function staffingChecks(tasks, hours) {
  const h = list(hours);
  if (!h.length) return [];
  const out = [];
  for (const t of list(tasks)) {
    const m = SHIFT_ID.exec(String(t?.approvalId ?? ''));
    if (!m || !LIVE_TASK.has(t.status)) continue;
    const [, date, service, kind] = m;
    const ev = t.evidence && typeof t.evidence === 'object' ? t.evidence : {};
    let state = 'unknown';
    if (kind === 'add') {
      state = staffingExecuted({ date, service, change: { servers: 1 }, baseline: { serversOn: ev.schedule?.servers } }, h);
    } else {
      const minutes = +ev.change?.minutes;
      const planned = sumOf(h.filter((x) => x.iso === date && serviceOf(x.hour) === service).map((x) => x.scheduledHours));
      if (finite(minutes) && minutes / 60 > EXECUTED_TOL.hours && planned != null) {
        state = staffingExecuted({ date, service, change: { hours: -minutes / 60 }, baseline: { workedHours: planned } }, h);
      }
    }
    out.push({ id: String(t.id ?? ''), title: String(t.title ?? ''), date, service, kind, status: t.status, state });
  }
  return out;
}

/** staffingChecks as a Sous fact (topic labor). Null when no change could be read either way. Counts only. */
export function staffingFact(checks) {
  const read = list(checks).filter((c) => c.state !== 'unknown');
  if (!read.length) return null;
  const n = (s) => read.filter((c) => c.state === s).length;
  const yes = n('confirmed'), no = n('contradicted'), not = n('not_seen');
  const text = `The clock-ins on file read ${read.length} approved staffing ${read.length === 1 ? 'change' : 'changes'}: ${yes} made as planned, ${not} not seen, ${no} the other way. ${read.map((c) => `${c.title} (${dateLabel(c.date)} ${c.service}): ${c.state === 'confirmed' ? 'made' : c.state === 'contradicted' ? 'the other way' : 'not seen'}`).join('; ')}. Evidence only: a change is marked checked from the clock-ins entered on Data.`;
  const say = no || not
    ? `The clock-ins show ${yes} of ${read.length} staffing ${read.length === 1 ? 'change' : 'changes'} made as planned.`
    : `The clock-ins show ${read.length === 1 ? 'the staffing change was' : `all ${read.length} staffing changes were`} made as planned.`;
  const todo = no || not ? 'Ask the manager on those shifts what happened, before the next schedule goes out.' : 'Nothing to do. Keep the clock-ins coming in.';
  return { id: 'labor:executed', topic: 'labor', also: ['service'], label: 'Staffing changes in the clock-ins', go: 'service', text, say, todo };
}

/** A stored total and the day's sales on file differ past this share (and a dollar) before it is called out. */
export const DISAGREE_SHARE = 0.01;
const CHECK_WORDS = { partial: 'the POS could not give the covers', corrected: 'changed after it was sent and may still move', disagrees: 'the stored checks and the sales on file disagree' };

/**
 * Data checks the stored rows add to what the forecast already left out
 * (`blocked`): a day the POS could not give covers for, a day changed after
 * it was sent and still settling (lib/data/day-quality.js on the std days),
 * and a day whose stored checks add to a different total than the sales on
 * file. Reported only: nothing here leaves a day out of a forecast.
 * @param {any} series @param {{ std?: any[], asOf?: string, blocked?: Set<string> | string[] }} [opt]
 * @returns {{ iso: string, reasons: string[] }[]}
 */
export function detailChecks(series, { std = [], asOf, blocked = new Set() } = {}) {
  const rows = list(std).map((r) => (r && r.date == null && r.day != null ? { ...r, date: r.day } : r)).filter((r) => r?.date);
  if (!rows.length || !series?.days?.length) return [];
  const skip = blocked instanceof Set ? blocked : new Set(list(blocked));
  const q = dayQuality(series, { asOf, std: rows });
  const by = new Map();
  for (const d of q.days) {
    const r = d.reasons.filter((x) => x === 'partial' || x === 'corrected');
    if (r.length) by.set(d.iso, r);
  }
  const latest = new Map();
  for (const r of rows) if (!latest.has(r.date) || (+r.revision || 1) > (+latest.get(r.date).revision || 1)) latest.set(r.date, r);
  for (const d of series.days) {
    const cents = latest.get(d.iso)?.totals?.netCents;
    if (!finite(cents) || !finite(d.net)) continue;
    const stored = cents / 100;
    const gap = Math.abs(stored - d.net);
    if (gap > 1 && gap > DISAGREE_SHARE * Math.max(Math.abs(d.net), Math.abs(stored))) by.set(d.iso, [...(by.get(d.iso) ?? []), 'disagrees']);
  }
  return [...by].filter(([iso]) => !skip.has(iso)).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([iso, reasons]) => ({ iso, reasons }));
}

/** detailChecks as a Sous fact (topic data). Null when nothing was flagged. */
export function checksFact(flags) {
  const f = list(flags);
  if (!f.length) return null;
  const n = f.length;
  const text = `The stored POS rows flag ${n} ${n === 1 ? 'day' : 'days'} the forecast still learns from: ${f.map((x) => `${dateLabel(x.iso)} (${x.reasons.map((r) => CHECK_WORDS[r]).join('; ')})`).join(', ')}.`;
  const shown = f.slice(0, 3).map((x) => dateLabel(x.iso));
  return {
    id: 'data:detail-checks', topic: 'data', label: 'Days the stored rows question', go: 'inputs', text,
    say: `The POS detail questions ${n} ${n === 1 ? 'day' : 'days'}: ${shown.join(', ')}${n > 3 ? ' and others' : ''}.`,
    todo: n === 1 ? 'Check that day on Add & Manage Data against the POS report.' : 'Check those days on Add & Manage Data against the POS reports.',
  };
}
