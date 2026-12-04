/**
 * Revel → the canonical POS day. Ready, not connected.
 *
 * Written from the field names in Revel Systems' documented REST API
 * resources, not run against a live Revel establishment. The names below
 * were written from Revel's reference pages and have not been re-checked
 * against them in this round; confirm them on a sandbox before connecting.
 *   https://developer.revelsystems.com/revelsystems/reference  (resources/Order,
 *   resources/OrderItem, resources/Payment, resources/Employee,
 *   resources/TimeSheetEntry)
 *
 *   orders      id, created_date, closed_date (establishment wall clock, no
 *               offset), number_of_people, dining_option (0 For Here, 1 To Go,
 *               2 Delivery: NOT CONFIRMED, see below), dining_option_name
 *               (when the caller has it), subtotal (after discounts, before
 *               tax), discount_amount, tax, tip, table, created_by
 *               (resource uri of the employee), voided, items[] (optional,
 *               else the top-level items list)
 *   items       order (resource uri or id), product_name, quantity, price
 *               (per unit, before discount), discount_amount, pure_sales (the
 *               line's net), product_class_name (category), voided
 *   payments    order (uri or id), amount (negative = refund), tip,
 *               created_date, uuid
 *   employees   id, first_name, last_name
 *   timesheets  employee (uri or id), clock_in, clock_out, role_name,
 *               hourly_rate, regular_hours, overtime_hours
 *
 * The integer dining option codes are not confirmed against Revel's
 * documentation. Only a code with a known label is read; any other code
 * reads as dine-in through channelFromLabel(''), the canonical default.
 *
 * Money: Revel sends decimals (numbers or strings). Each field is parsed once
 * into whole cents; sums are done in cents and divided by 100 once. Times
 * with no offset are read in the restaurant's time zone `tz`.
 *
 * What is not said is listed in `gaps`, never guessed:
 *   guests    an order with no number_of_people: null.
 *   overtime  a timesheet with no regular/overtime split: both null.
 *   wages     a timesheet with no hourly rate: labor cost reads 0 and must
 *             not be used (./index.js adaptDay() says so).
 *   tables    no table on an order.
 *   voids     an item with no voided flag: post-send voids not recorded.
 *   comps     comps arrive as discounts.
 *
 * Pure JS: no network, no server imports, no credentials.
 */

import { localStamp } from '../toast-api.js';
import { CHANNEL_LABEL, DEFAULT_TZ, POS_VERSION, channelFromLabel } from './canonical.js';
import { centsOf, wallClock } from './generic.js';

const list = (x) => (Array.isArray(x) ? x : []);
const APPS = /door\s*dash|uber|grubhub|postmates|caviar/i;
const c0 = (v, at) => centsOf(v, at) ?? 0;
/** NOT CONFIRMED against Revel's docs: the codes for For Here, To Go and Delivery. */
const DINING_CODES = { 0: 'For Here', 1: 'To Go', 2: 'Delivery' };
/** "/resources/Order/501/" or 501 → "501". */
const idOf = (v) => {
  if (v == null || v === '') return '';
  if (typeof v === 'object') return idOf(v.id ?? v.resource_uri);
  const m = String(v).match(/(\d+)\/?$/);
  return m ? m[1] : String(v).trim();
};
const ref = (v) => { const i = idOf(v); return i ? `rv-${i.replace(/[\s@]/g, '')}` : ''; };

/**
 * @param {{ orders?: any[], items?: any[], payments?: any[], employees?: any[], timesheets?: any[], date?: string, tz?: string }} input
 * @returns the canonical day (./canonical.js), source 'revel'
 */
export function fromRevel({ orders = [], items = [], payments = [], employees = [], timesheets = [], date, tz = DEFAULT_TZ } = {}) {
  const people = {};
  for (const e of list(employees)) {
    if (!e || e.id == null) continue;
    const name = [e.first_name, e.last_name].filter(Boolean).join(' ').trim();
    if (name) people[ref(e.id)] = name;
  }
  const itemsOf = new Map();
  for (const it of list(items)) {
    if (!it || typeof it !== 'object') continue;
    const k = idOf(it.order);
    if (!itemsOf.has(k)) itemsOf.set(k, []);
    itemsOf.get(k).push(it);
  }
  const paysOf = new Map();
  for (const p of list(payments)) {
    if (!p || typeof p !== 'object') continue;
    const k = idOf(p.order);
    if (!paysOf.has(k)) paysOf.set(k, []);
    paysOf.get(k).push(p);
  }
  const gaps = new Set(['comps']);
  let flags = 0, lines = 0;
  const drafts = [];

  list(orders).forEach((o, oi) => {
    if (!o || typeof o !== 'object') return;
    const at = `orders[${oi}]`;
    const id = idOf(o.id);
    const lineList = [...list(o.items), ...(itemsOf.get(id) || [])];
    const voided = o.voided === true || (lineList.length > 0 && lineList.every((l) => l?.voided === true));
    const openedAt = wallClock(o.created_date, tz);
    const closedAt = wallClock(o.closed_date, tz);
    const name = String(o.dining_option_name ?? DINING_CODES[o.dining_option] ?? '').trim();
    const channel = channelFromLabel(name);
    const diningOption = APPS.test(name) ? name : CHANNEL_LABEL[channel];

    const out = [];
    let lineNet = 0, gross = 0, voids = 0, lineDisc = 0;
    lineList.forEach((l, j) => {
      if (!l || typeof l !== 'object') return;
      lines++;
      if (l.voided != null) flags++;
      const lat = `${at}.items[${j}]`;
      const qn = Number(l.quantity);
      const qty = Number.isFinite(qn) && qn > 0 ? qn : 1;
      const unit = centsOf(l.price, `${lat}.price`);
      const d = Math.abs(c0(l.discount_amount, `${lat}.discount_amount`));
      const ps = centsOf(l.pure_sales, `${lat}.pure_sales`);
      const g = unit != null ? Math.round(unit * qty) : (ps ?? 0) + d;
      const n = ps ?? g - d;
      const lv = voided || l.voided === true;
      if (lv) voids += Math.abs(g);
      else { lineNet += n; lineDisc += d; }
      gross += g;
      out.push({
        name: String(l.product_name ?? '').trim(), category: String(l.product_class_name ?? ''), group: '',
        qty, net: n, gross: g, voided: lv, orderedAt: openedAt, sentAt: lv ? null : openedAt,
      });
    });
    const sub = centsOf(o.subtotal, `${at}.subtotal`);
    const net = sub ?? lineNet;
    const disc = o.discount_amount != null ? Math.abs(c0(o.discount_amount, `${at}.discount_amount`)) : lineDisc;

    const pays = paysOf.get(id) || [];
    let tips = 0;
    const payRows = pays.map((p, k) => {
      const pat = `${at}.payments[${k}]`;
      const amt = c0(p.amount, `${pat}.amount`);
      tips += c0(p.tip, `${pat}.tip`);
      const when = wallClock(p.created_date, tz);
      return { id: String(p.uuid ?? p.id ?? `${id}-${k}`), paidAt: amt < 0 ? null : when, refund: amt < 0 ? -amt : 0, refundedAt: amt < 0 ? when : null };
    });
    if (!pays.length) tips = c0(o.tip, `${at}.tip`);
    const np = o.number_of_people;
    const known = np != null && np !== '' && Number.isFinite(+np) && +np >= 0;
    if (!known && !voided) gaps.add('guests');
    if (o.table == null || o.table === '') gaps.add('tables');

    drafts.push({
      id, openedAt, closedAt, paidAt: payRows.map((p) => p.paidAt).filter(Boolean).sort().at(-1) || closedAt,
      channel, diningOption, guests: known ? Math.round(+np) : null,
      serverRef: ref(o.created_by), table: o.table == null ? '' : idOf(o.table),
      net: voided ? 0 : net, tax: voided ? 0 : c0(o.tax, `${at}.tax`), tips: voided ? 0 : tips, discounts: voided ? 0 : disc,
      voids, comps: 0, voided, items: out, payments: payRows,
    });
  });
  if (!lines || flags < lines) gaps.add('voids');

  const labor = [];
  list(timesheets).forEach((s, i) => {
    if (!s || typeof s !== 'object') return;
    const inAt = wallClock(s.clock_in, tz), outAt = wallClock(s.clock_out, tz);
    const worked = inAt && outAt ? Math.max(0, Date.parse(outAt) - Date.parse(inAt)) : 0;
    const hours = Math.round(worked / 36e3) / 100;
    const rate = centsOf(s.hourly_rate, `timesheets[${i}].hourly_rate`);
    if (rate == null) gaps.add('wages');
    const rg = Number(s.regular_hours), ot = Number(s.overtime_hours);
    const split = s.regular_hours != null && s.overtime_hours != null && Number.isFinite(rg) && Number.isFinite(ot);
    if (!split) gaps.add('overtime');
    labor.push({
      employeeRef: ref(s.employee), role: String(s.role_name ?? ''), inAt, outAt, hours,
      wages: rate == null ? 0 : Math.round(rate * hours), regularHours: split ? rg : null, overtimeHours: split ? ot : null,
      ...(rate == null ? {} : { rate }),
    });
  });
  if (!labor.length) gaps.add('overtime');

  const $ = (n) => n / 100;
  const day = { version: POS_VERSION, date: '', source: 'revel', tz, people, gaps: [...gaps] };
  day.orders = drafts.map((o) => ({
    ...o, net: $(o.net), tax: $(o.tax), tips: $(o.tips), discounts: $(o.discounts), voids: $(o.voids),
    items: o.items.map((it) => ({ ...it, net: $(it.net), gross: $(it.gross) })),
    payments: o.payments.map((p) => ({ ...p, refund: $(p.refund) })),
  }));
  day.labor = labor.map((l) => ({ ...l, wages: $(l.wages), ...(l.rate != null ? { rate: $(l.rate) } : {}) }));
  const first = [...day.orders.map((o) => o.openedAt), ...day.labor.map((l) => l.inAt)].filter(Boolean).sort()[0];
  day.date = date ? String(date).slice(0, 10) : first ? localStamp(first, tz).slice(0, 10) : '';
  return day;
}
