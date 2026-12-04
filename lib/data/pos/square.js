/**
 * Square → the canonical POS day. Ready, not connected.
 *
 * Maps what Square's public APIs return for one business day into the
 * canonical day of `./canonical.js`, so toExportRows() and summarizeToast()
 * read a Square restaurant exactly as they read a Toast one. There is no
 * network code, no server code and no credential here: this is the mapping a
 * Square sync would call once someone connects one.
 *
 *   Orders API    order.line_items, total_money, total_tax_money,
 *                 total_discount_money, fulfillments[].type (PICKUP, DELIVERY),
 *                 source.name, state (CANCELED = voided), created_at, closed_at
 *   Payments API  payment.order_id, tip_money, refunded_money, created_at,
 *                 team_member_id (who took the payment: the order's server)
 *   Labor API     shift.team_member_id, start_at, end_at, wage.title,
 *                 wage.hourly_rate, breaks[] (unpaid breaks are taken off)
 *
 * Square money is an integer in the currency's smallest unit ({ amount: 1850,
 * currency: 'USD' } is $18.50). Every sum here is done in those whole units
 * and divided once at the end, so no cent is lost to floating point.
 *
 * What Square's APIs do not say is listed in the day's `gaps`, never guessed:
 *   guests    there is no cover count on an order. It is read from the
 *             order's metadata (guests, covers or party_size) or the `guests`
 *             argument; an order with neither has guests null (unknown),
 *             never 0.
 *   overtime  a shift carries one hourly rate and no overtime split, so
 *             regularHours and overtimeHours are null (unknown), never 0.
 * The export rows leave an unknown empty, and a lane must check
 * figuresAllowed(day) (./canonical.js) before rebuilding covers or overtime
 * figures from them.
 *   tables    orders carry no table.
 *   voids     an item voided after it was sent is not recorded; only a whole
 *             canceled order is.
 *   comps     comps arrive as discounts.
 *
 * Pure JS.
 */

import { localStamp } from '../toast-api.js';
import { CHANNEL_LABEL, DEFAULT_TZ, instant, POS_VERSION } from './canonical.js';

/** Currencies whose smallest unit is the whole unit; everything else is hundredths. */
const WHOLE_UNIT = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK', 'HUF']);
/** A Square Money object → whole minor units (0 when missing). */
const minor = (m) => (m && Number.isFinite(+m.amount) ? Math.round(+m.amount) : 0);
const list = (x) => (Array.isArray(x) ? x : []);
const DELIVERY_APPS = /door\s*dash|uber|grubhub|postmates|caviar/i;
const DEAD_PAYMENT = new Set(['FAILED', 'CANCELED']);

/** Square's fulfillment type → the canonical channel. No fulfillment is a dine-in order. */
function channelOf(order) {
  const types = list(order.fulfillments).map((f) => String(f?.type || '').toUpperCase());
  if (types.includes('DELIVERY') || types.includes('SHIPMENT')) return 'delivery';
  if (types.includes('PICKUP')) return 'takeout';
  return DELIVERY_APPS.test(order.source?.name || '') ? 'delivery' : 'dine_in';
}

/**
 * @param {{
 *   orders?: any[], payments?: any[], shifts?: any[],
 *   teamMembers?: { id: string, given_name?: string, family_name?: string }[],
 *   categories?: Record<string, string>,
 *   guests?: Record<string, number>,
 *   date?: string, tz?: string,
 * }} squareDay one business day from Square. `teamMembers` (Team API) fills the
 *   room's name directory; `categories` maps a line item's catalog_object_id to
 *   its category name (Catalog API); `guests` gives covers by order id. All
 *   three are optional.
 * @returns the canonical day (see ./canonical.js), source 'square'
 */
export function fromSquare({ orders = [], payments = [], shifts = [], teamMembers = [], categories = {}, guests = {}, date, tz = DEFAULT_TZ } = {}) {
  const people = {};
  for (const m of list(teamMembers)) {
    if (!m || !m.id) continue;
    const name = [m.given_name, m.family_name].filter(Boolean).join(' ').trim();
    if (name) people[String(m.id)] = name;
  }
  const paidBy = new Map();
  for (const p of list(payments)) {
    if (!p || typeof p !== 'object' || !p.order_id || DEAD_PAYMENT.has(String(p.status || '').toUpperCase())) continue;
    if (!paidBy.has(p.order_id)) paidBy.set(p.order_id, []);
    paidBy.get(p.order_id).push(p);
  }
  const gaps = new Set(['overtime', 'tables', 'voids', 'comps']);
  let currency = null;
  const seeCurrency = (m) => { if (!currency && m && m.currency) currency = String(m.currency).toUpperCase(); };
  const day = { version: POS_VERSION, date: '', source: 'square', tz, orders: [], labor: [], people, gaps: [] };
  const drafts = [];

  for (const o of list(orders)) {
    if (!o || typeof o !== 'object') continue;
    seeCurrency(o.total_money);
    const id = String(o.id || '');
    const pays = paidBy.get(o.id) || [];
    const voided = String(o.state || '').toUpperCase() === 'CANCELED';
    const openedAt = instant(o.created_at);
    const channel = channelOf(o);
    const app = (o.source?.name || '').match(DELIVERY_APPS)?.[0];
    const diningOption = channel === 'delivery' && app ? `${o.source.name} Delivery` : CHANNEL_LABEL[channel];

    const items = [];
    let itemNet = 0, voids = 0;
    for (const li of list(o.line_items)) {
      if (!li || typeof li !== 'object') continue;
      const qty = +li.quantity || 1;
      const base = Math.round(minor(li.base_price_money) * qty);
      const gross = li.gross_sales_money ? minor(li.gross_sales_money) : li.total_money ? minor(li.total_money) - minor(li.total_tax_money) + minor(li.total_discount_money) : base;
      const net = li.gross_sales_money || !li.total_money ? gross - minor(li.total_discount_money) : minor(li.total_money) - minor(li.total_tax_money);
      itemNet += net;
      if (voided) voids += Math.abs(gross);
      items.push({
        name: String(li.name || '').trim(), category: String(categories?.[li.catalog_object_id] ?? ''), group: '',
        qty, net, gross, voided,
        orderedAt: openedAt, sentAt: voided ? null : openedAt,
      });
    }
    // A canceled order sold nothing: its value is counted once, under voids.
    const net = voided ? 0 : o.total_money
      ? minor(o.total_money) - minor(o.total_tax_money) - minor(o.total_tip_money) - minor(o.total_service_charge_money)
      : itemNet;
    const tips = pays.length ? pays.reduce((s, p) => s + minor(p.tip_money), 0) : minor(o.total_tip_money);
    const lastPaid = pays.map((p) => instant(p.created_at)).filter(Boolean).sort().at(-1) || null;
    const meta = o.metadata || {};
    const stated = guests?.[id] ?? meta.guests ?? meta.covers ?? meta.party_size;
    const known = stated != null && stated !== '' && Number.isFinite(+stated);
    const covers = known ? Math.max(0, Math.round(+stated)) : null;
    if (!known && !voided) gaps.add('guests');

    drafts.push({
      id, openedAt, closedAt: instant(o.closed_at),
      paidAt: lastPaid || (String(o.state || '').toUpperCase() === 'COMPLETED' ? instant(o.closed_at) : null),
      channel, diningOption, guests: covers,
      serverRef: String(pays.find((p) => p.team_member_id)?.team_member_id || ''), table: '',
      net, tax: voided ? 0 : minor(o.total_tax_money), tips: voided ? 0 : tips, discounts: voided ? 0 : minor(o.total_discount_money), voids, comps: 0,
      voided, items,
      payments: pays.map((p) => {
        const refund = minor(p.refunded_money);
        return { id: String(p.id || ''), paidAt: instant(p.created_at), refund, refundedAt: refund > 0 ? instant(p.updated_at || p.created_at) : null };
      }),
    });
  }

  const shiftDrafts = [];
  for (const s of list(shifts)) {
    if (!s || typeof s !== 'object') continue;
    seeCurrency(s.wage?.hourly_rate);
    const inAt = instant(s.start_at), outAt = instant(s.end_at);
    const unpaid = list(s.breaks).filter((b) => b && !b.is_paid && b.start_at && b.end_at)
      .reduce((ms, b) => ms + Math.max(0, Date.parse(b.end_at) - Date.parse(b.start_at) || 0), 0);
    const worked = inAt && outAt ? Math.max(0, Date.parse(outAt) - Date.parse(inAt) - unpaid) : 0;
    const hours = Math.round(worked / 36e3) / 100; // hundredths of an hour, as payroll counts them
    const rate = minor(s.wage?.hourly_rate);
    shiftDrafts.push({
      employeeRef: String(s.team_member_id || s.employee_id || ''), role: String(s.wage?.title || ''),
      inAt, outAt, hours, wages: Math.round(rate * hours),
      regularHours: null, overtimeHours: null, rate,
    });
  }

  // One division, at the end: whole minor units → the currency's main unit.
  const unit = WHOLE_UNIT.has(currency || 'USD') ? 1 : 100;
  const $ = (n) => n / unit;
  day.currency = currency || 'USD';
  day.orders = drafts.map((o) => ({
    ...o, net: $(o.net), tax: $(o.tax), tips: $(o.tips), discounts: $(o.discounts), voids: $(o.voids),
    items: o.items.map((it) => ({ ...it, net: $(it.net), gross: $(it.gross) })),
    payments: o.payments.map((p) => ({ ...p, refund: $(p.refund) })),
  }));
  day.labor = shiftDrafts.map((l) => ({ ...l, wages: $(l.wages), rate: $(l.rate) }));
  day.gaps = [...gaps];

  const first = [...day.orders.map((o) => o.openedAt), ...day.labor.map((l) => l.inAt)].filter(Boolean).sort()[0];
  day.date = date ? String(date).slice(0, 10) : first ? localStamp(first, tz).slice(0, 10) : '';
  return day;
}
