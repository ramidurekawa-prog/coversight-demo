/**
 * One standard POS record, so a second POS can plug in.
 *
 * Every point of sale ends up as the same *canonical day*: one business day
 * of orders and clock-ins in one shape, whichever system rang them up.
 * `./toast.js` builds it from Toast's Standard API and `./square.js` from
 * Square's Orders, Payments and Labor APIs. toExportRows() then writes the
 * day out as exactly the rows `../toast-api.js` produces today, so
 * summarizeToast() in `../toast.js` keeps computing every figure: every lane
 * ends in the same reader, and no figure is computed differently by POS.
 *
 *   {
 *     version: 'pos-1', date: '2026-10-24', source: 'toast' | 'square',
 *     tz: 'America/Los_Angeles',
 *     orders: [{
 *       id, openedAt, closedAt, channel: 'dine_in' | 'takeout' | 'delivery',
 *       guests, net, tax, tips, discounts, voids, comps,
 *       items: [{ name, category, qty, net }],
 *       // carried so the export rows lose nothing (all optional):
 *       paidAt, diningOption, serverRef, table, voided,
 *       items[]: group, gross, voided, orderedAt, sentAt,
 *       payments: [{ id, paidAt, refund, refundedAt }],
 *     }],
 *     labor: [{
 *       employeeRef, role, inAt, outAt, hours, wages,
 *       regularHours, overtimeHours, rate,          // optional
 *     }],
 *     people: { [ref]: 'display name' },            // optional, see below
 *     gaps: ['overtime', ...],                      // what this POS could not say
 *   }
 *
 * Times are UTC instants (ISO strings) or null; the export rows shift them to
 * the restaurant's wall clock with `tz`. Money is in dollars as plain numbers
 * (Square's integer cents are converted in `./square.js`). `net` is sales
 * after discounts and before tax and tips.
 *
 * People: an order or a clock-in only ever holds an opaque reference
 * (`serverRef`, `employeeRef`), never a name. The names the export rows need
 * live apart in `day.people`, the room's own directory; withoutPeople() drops
 * it for anything that leaves the room. A reference with no entry is written
 * out as the reference itself, so people still count as different people.
 *
 * Pure JS, no network, no server imports.
 */

import { localStamp } from '../toast-api.js';

export const POS_VERSION = 'pos-1';
export const POS_SOURCES = ['toast', 'square', 'clover', 'lightspeed', 'revel', 'spoton', 'simphony', 'generic'];
export const POS_CHANNELS = ['dine_in', 'takeout', 'delivery'];
export { DEFAULT_TZ } from '../business-day.js';
import { DEFAULT_TZ } from '../business-day.js';

/** The dining-option label written out when a POS gave a channel and no label of its own. */
export const CHANNEL_LABEL = { dine_in: 'Dine In', takeout: 'Take Out', delivery: 'Delivery' };

/* ------------------------------------------------------------------ values */
const ms = (s) => Date.parse(String(s || '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
/** Any timestamp a POS sends → a UTC ISO instant, or null when blank or unreadable. */
export function instant(s) {
  if (!s) return null;
  const t = ms(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
const cents = (n) => Math.round((+n || 0) * 100) / 100;
const money = (n) => (Number.isFinite(+n) ? (Math.round(+n * 100) / 100).toFixed(2) : '0.00');
/** "1:05:30" between two instants, as the exports write a duration; '' when either is missing. */
const duration = (a, b) => {
  const x = ms(a), y = ms(b);
  if (!Number.isFinite(x) || !Number.isFinite(y) || y < x) return '';
  const m = (y - x) / 6e4;
  return `${Math.floor(m / 60)}:${String(Math.floor(m % 60)).padStart(2, '0')}:${String(Math.round((m * 60) % 60) % 60).padStart(2, '0')}`;
};
const list = (x) => (Array.isArray(x) ? x : []);
const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);

/* ---------------------------------------------------------------- validate */
/**
 * Is this a canonical day every reader can trust? Checks shape, not business
 * sense: the review panel and summarizeToast() still read the rows.
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateDay(day) {
  const errors = [];
  const bad = (m) => { if (errors.length < 50) errors.push(m); };
  if (!day || typeof day !== 'object') return { ok: false, errors: ['The day is missing.'] };
  if (day.version != null && day.version !== POS_VERSION) bad(`version is ${day.version}, expected ${POS_VERSION}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day.date ?? ''))) bad('date must be YYYY-MM-DD');
  if (!POS_SOURCES.includes(day.source)) bad(`source must be one of ${POS_SOURCES.join(', ')}`);
  if (!Array.isArray(day.orders)) bad('orders must be a list');
  if (!Array.isArray(day.labor)) bad('labor must be a list');

  const num = (v, at, { min = -Infinity, int = false } = {}) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return bad(`${at} must be a number`);
    if (v < min) bad(`${at} must be at least ${min}`);
    if (int && !Number.isInteger(v)) bad(`${at} must be a whole number`);
  };
  const time = (v, at) => { if (v != null && (typeof v !== 'string' || !Number.isFinite(Date.parse(v)))) bad(`${at} must be a time or empty`); };
  const order = (a, b, at) => { if (a && b && Date.parse(b) < Date.parse(a)) bad(`${at} ends before it starts`); };
  const opaque = (v, at) => {
    if (typeof v !== 'string') return bad(`${at} must be text`);
    if (/[\s@]/.test(v)) bad(`${at} looks like a name or an email; it must be an opaque reference`);
  };

  const seen = new Set();
  list(day.orders).forEach((o, i) => {
    const at = `orders[${i}]`;
    if (!o || typeof o !== 'object') return bad(`${at} is not an order`);
    if (typeof o.id !== 'string' || !o.id) bad(`${at}.id is missing`);
    else if (seen.has(o.id)) bad(`${at}.id ${o.id} appears twice`);
    else seen.add(o.id);
    time(o.openedAt, `${at}.openedAt`); time(o.closedAt, `${at}.closedAt`); time(o.paidAt, `${at}.paidAt`);
    order(o.openedAt, o.closedAt, at);
    if (!POS_CHANNELS.includes(o.channel)) bad(`${at}.channel must be one of ${POS_CHANNELS.join(', ')}`);
    // Unknown is null, never 0: a POS that gave no cover count must say so in `gaps`.
    if (o.guests != null) num(o.guests, `${at}.guests`, { min: 0, int: true });
    else if (!o.voided && !list(day.gaps).includes('guests')) bad(`${at}.guests is unknown, so gaps must list 'guests'`);
    num(o.net, `${at}.net`);
    for (const k of ['tax', 'tips', 'discounts', 'voids', 'comps']) num(o[k], `${at}.${k}`, { min: 0 });
    if (o.serverRef != null) opaque(o.serverRef, `${at}.serverRef`);
    if (!Array.isArray(o.items)) return bad(`${at}.items must be a list`);
    o.items.forEach((it, j) => {
      const iat = `${at}.items[${j}]`;
      if (!it || typeof it !== 'object') return bad(`${iat} is not an item`);
      if (typeof it.name !== 'string') bad(`${iat}.name must be text`);
      if (typeof it.category !== 'string') bad(`${iat}.category must be text`);
      num(it.qty, `${iat}.qty`);
      num(it.net, `${iat}.net`);
      if (it.gross != null) num(it.gross, `${iat}.gross`);
      time(it.orderedAt, `${iat}.orderedAt`); time(it.sentAt, `${iat}.sentAt`);
    });
    list(o.payments).forEach((p, j) => {
      const pat = `${at}.payments[${j}]`;
      if (!p || typeof p !== 'object') return bad(`${pat} is not a payment`);
      time(p.paidAt, `${pat}.paidAt`); time(p.refundedAt, `${pat}.refundedAt`);
      if (p.refund != null) num(p.refund, `${pat}.refund`);
    });
  });
  list(day.labor).forEach((l, i) => {
    const at = `labor[${i}]`;
    if (!l || typeof l !== 'object') return bad(`${at} is not a clock-in`);
    opaque(l.employeeRef, `${at}.employeeRef`);
    if (typeof l.role !== 'string') bad(`${at}.role must be text`);
    time(l.inAt, `${at}.inAt`); time(l.outAt, `${at}.outAt`);
    order(l.inAt, l.outAt, at);
    num(l.hours, `${at}.hours`, { min: 0 });
    num(l.wages, `${at}.wages`, { min: 0 });
    for (const k of ['regularHours', 'overtimeHours', 'rate']) if (l[k] != null) num(l[k], `${at}.${k}`, { min: 0 });
  });
  if (day.people != null && (typeof day.people !== 'object' || Array.isArray(day.people))) bad('people must be a directory of reference to name');
  return { ok: errors.length === 0, errors };
}

/* ------------------------------------------------------------- export rows */
/**
 * The canonical day as the rows `mapToastDay()` in `../toast-api.js` writes:
 * ItemSelectionDetails, OrderDetails, TimeEntries and PaymentDetails, with
 * the same headers and value formats, ready for daysToFiles() and
 * summarizeToast().
 * @returns {{ items: Record<string,string>[], orders: Record<string,string>[], time: Record<string,string>[], payments: Record<string,string>[] }}
 */
export function toExportRows(day) {
  const tz = day?.tz || DEFAULT_TZ;
  const L = (iso) => localStamp(iso, tz);
  const people = day?.people || {};
  const who = (ref) => (ref == null || ref === '' ? '' : has(people, ref) ? String(people[ref] ?? '') : String(ref));
  const out = { items: [], orders: [], time: [], payments: [] };

  for (const o of list(day?.orders)) {
    if (!o || typeof o !== 'object') continue;
    const id = String(o.id ?? '');
    const server = who(o.serverRef);
    const option = o.diningOption != null ? String(o.diningOption) : CHANNEL_LABEL[o.channel] || '';
    out.orders.push({
      'Order Id': id, Opened: L(o.openedAt), Closed: L(o.closedAt), Paid: L(o.paidAt),
      '# of Guests': o.guests == null ? '' : String(Math.max(0, +o.guests || 0)), Server: server, Table: String(o.table ?? ''),
      'Dining Options': option, Amount: money(o.net), 'Discount Amount': money(o.discounts), Voided: o.voided ? 'true' : 'false',
      'Duration (Opened to Paid)': duration(o.openedAt, o.paidAt),
    });
    for (const it of list(o.items)) {
      if (!it || typeof it !== 'object') continue;
      const net = +it.net || 0;
      out.items.push({
        'Order Id': id, 'Order Date': L(it.orderedAt === undefined ? o.openedAt : it.orderedAt), 'Sent Date': L(it.sentAt === undefined ? (it.voided ? null : o.openedAt) : it.sentAt),
        'Menu Item': String(it.name ?? '').trim(), 'Menu Group': String(it.group ?? ''), 'Sales Category': String(it.category ?? ''),
        Qty: String(+it.qty || 1), 'Net Price': money(net), 'Gross Price': money(Number.isFinite(+it.gross) && it.gross != null ? +it.gross : net), 'Void?': it.voided ? 'true' : 'false', Server: server, 'Dining Option': option,
      });
    }
    for (const p of list(o.payments)) {
      if (!p || typeof p !== 'object') continue;
      out.payments.push({
        'Payment Id': String(p.id ?? ''), 'Order Id': id, 'Dining Option': option, 'Paid Date': L(p.paidAt),
        'Refund Amount': money(p.refund), 'Refund Date': L(p.refundedAt),
      });
    }
  }

  for (const l of list(day?.labor)) {
    if (!l || typeof l !== 'object') continue;
    const hours = +l.hours || 0;
    // A POS that gives no overtime split leaves both columns empty: unknown is never written as 0.
    const split = l.overtimeHours != null;
    const ot = +l.overtimeHours || 0;
    const reg = l.regularHours != null ? +l.regularHours || 0 : Math.max(0, hours - ot);
    const rate = l.rate != null ? +l.rate || 0 : hours > 0 ? (+l.wages || 0) / hours : 0;
    out.time.push({
      Employee: who(l.employeeRef), 'Job Title': String(l.role ?? ''),
      'In Date': L(l.inAt), 'Out Date': L(l.outAt), Wage: money(rate),
      'Regular Hours': split || l.regularHours != null ? String(reg) : '', 'Overtime Hours': split ? String(ot) : '', 'Payable Hours': String(hours), 'Total Hours': String(hours),
      'Total Pay': money(l.wages),
    });
  }
  return out;
}

/* ------------------------------------------------------------------ totals */
/**
 * The handful of totals two lanes must agree on for the same day. Voided
 * orders are left out of everything but voids; money is rounded to the cent. Nothing
 * here names the POS, so the same day from two systems compares equal.
 * `guests` is null when any live order's cover count is unknown.
 * @returns {{ date: string, orders: number, guests: number|null, net: number, tax: number, tips: number, discounts: number, voids: number, comps: number, laborHours: number, laborCost: number }}
 */
export function summarizeDay(day) {
  const live = list(day?.orders).filter((o) => o && !o.voided);
  const all = list(day?.orders).filter(Boolean);
  const labor = list(day?.labor).filter(Boolean);
  const total = (rows, k) => cents(rows.reduce((s, r) => s + cents(r[k]), 0)); // each row to the cent first, as the export rows write it
  return {
    date: String(day?.date ?? ''),
    orders: live.length,
    guests: live.some((o) => o.guests == null) ? null : live.reduce((s, o) => s + (+o.guests || 0), 0),
    net: total(live, 'net'), tax: total(live, 'tax'), tips: total(live, 'tips'), discounts: total(live, 'discounts'),
    voids: total(all, 'voids'), comps: total(live, 'comps'),
    laborHours: cents(labor.reduce((s, l) => s + (+l.hours || 0), 0)),
    laborCost: total(labor, 'wages'),
  };
}

/**
 * What a day cannot support, from its `gaps`: the gate every lane applies
 * before it rebuilds a room's figures from this day's export rows. The export
 * rows leave an unknown empty, and the Toast reader cannot tell empty from
 * zero, so a lane must not rebuild the figures named here while the gap
 * stands. It says what is missing instead.
 *  - 'guests' missing: covers, everything per cover, and server-hours against covers
 *  - 'overtime' missing: overtime minutes and the overtime lever
 * @returns {{ covers: boolean, overtime: boolean, say: string[] }} true = may be computed
 */
export function figuresAllowed(day) {
  const gaps = list(day?.gaps);
  const covers = !gaps.includes('guests');
  const overtime = !gaps.includes('overtime');
  return {
    covers, overtime,
    say: [
      covers ? '' : 'This POS gave no guest count on some orders, so covers and anything worked out per cover cannot be read from this day.',
      overtime ? '' : 'This POS does not split overtime from regular hours, so overtime cannot be read from this day.',
    ].filter(Boolean),
  };
}

/** The same day with the name directory dropped: references only, for anything that leaves the room. */
export function withoutPeople(day) {
  const { people: _people, ...rest } = day || {};
  return rest;
}

/** The dining-option label a POS shows → the canonical channel. */
export function channelFromLabel(label) {
  const o = String(label || '').trim().toLowerCase();
  if (/door\s*dash|uber|grubhub|postmates|caviar|deliver/.test(o)) return 'delivery';
  if (/take|pick|to ?go|online|curbside/.test(o)) return 'takeout';
  return 'dine_in';
}
