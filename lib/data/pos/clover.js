/**
 * Clover → the canonical POS day. Ready, not connected.
 *
 * Written from the field names in Clover's documented REST API (v3), not run
 * against a live Clover account. The names below were written from Clover's
 * reference pages and have not been re-checked against them in this round;
 * confirm them on a sandbox merchant before connecting one.
 *   https://docs.clover.com/dev/reference/ordergetorders        (Orders)
 *   https://docs.clover.com/dev/reference/paygetpayments        (Payments)
 *   https://docs.clover.com/dev/reference/employeegetemployees  (Employees)
 *   https://docs.clover.com/dev/reference/employeegetallshifts  (Shifts)
 *
 *   orders     id, currency, createdTime (epoch ms), state, deleted,
 *              employee.id, orderType.label, total (cents, after discounts,
 *              with tax, without tip),
 *              lineItems.elements[]: name, price (cents, per unit), unitQty
 *              (thousandths, only for items priced by quantity), item.id,
 *              isRevenue, discounts.elements[] (amount: negative cents, or
 *              percentage), modifications.elements[].amount (cents),
 *              discounts.elements[] (order-level, same shape)
 *   payments   id, order.id, amount (cents, with tax, without tip),
 *              tipAmount, taxAmount, result ('SUCCESS' counts), createdTime,
 *              employee.id, refunds.elements[]: amount, createdTime
 *   employees  id, name
 *   shifts     employee.id, inTime, outTime, overrideInTime, overrideOutTime
 *   categories item id → category name (Inventory categories), from the caller
 *
 * Money: Clover sends integer cents. Every sum is done in cents and divided
 * by 100 once. A non-integer amount means the input is not Clover's cents
 * (for example dollars typed into a cents field) and is refused, not guessed.
 * Times are epoch milliseconds.
 *
 * Line items: Clover writes one line item per unit sold (two salmon are two
 * line items), so each becomes an item of quantity 1; an item priced by
 * quantity (unitQty) carries its quantity.
 *
 * What Clover's API does not say is listed in the day's `gaps`, never guessed:
 *   guests    an order has no cover count: guests null on every live order.
 *   overtime  a shift has no regular/overtime split: both null.
 *   wages     a shift and an employee carry no pay rate, so labor cost reads
 *             0 and must not be used (wages 0 is a placeholder the reader
 *             cannot tell from a real 0; ./index.js adaptDay() says so).
 *   tables    orders here carry no table.
 *   voids     an order carries no removed line items. They are read from
 *             Clover's voided line items list (`voidedItems`: lineItem with
 *             its price and orderRef, deletedTime, reason) when the caller
 *             passes it; each is put back on its order as a voided item
 *             (sent to the kitchen only when lineItem.printed is true). An
 *             item whose order is not in this day is left out. With no
 *             list, or one not in that shape, 'voids' stays a gap and only a
 *             deleted order is read as voided.
 *   comps     comps arrive as discounts.
 *   role      a shift carries no job title (employee.role is a permission
 *             level, not a job), so role is ''.
 *
 * Pure JS: no network, no server imports, no credentials.
 */

import { localStamp } from '../toast-api.js';
import { CHANNEL_LABEL, DEFAULT_TZ, POS_VERSION, channelFromLabel } from './canonical.js';
import { opaqueRef, wallClock } from './generic.js';

const list = (x) => (Array.isArray(x) ? x : []);
const els = (x) => (Array.isArray(x) ? x : Array.isArray(x?.elements) ? x.elements : []);
const APPS = /door\s*dash|uber|grubhub|postmates|caviar/i;

/** A Clover cents field → integer cents; missing is 0; a fraction is refused. */
function cents(v, at) {
  if (v == null || v === '') return 0;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) throw new Error(`${at}: '${String(v).slice(0, 20)}' is not an amount in cents`);
  if (!Number.isInteger(n)) throw new Error(`${at}: ${n} is not whole cents. Clover sends amounts in cents, so this input looks like dollars.`);
  return n;
}
const time = (v, tz) => wallClock(typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v, tz);

/**
 * @param {{ orders?: any[], payments?: any[], employees?: any[], shifts?: any[], categories?: Record<string,string>, voidedItems?: any[] | null, date?: string, tz?: string }} input
 * @returns the canonical day (./canonical.js), source 'clover'
 */
export function fromClover({ orders = [], payments = [], employees = [], shifts = [], categories = {}, voidedItems = null, date, tz = DEFAULT_TZ } = {}) {
  const people = {};
  for (const e of list(employees)) {
    if (!e || !e.id) continue;
    const name = String(e.name || e.nickname || '').trim();
    if (name) people[opaqueRef('clv', e.id)] = name;
  }
  // Payments: the top-level list, else each order's own expanded payments.
  const paidBy = new Map();
  const addPay = (p) => {
    if (!p || typeof p !== 'object') return;
    const oid = p.order?.id;
    if (!oid) return;
    const result = String(p.result || 'SUCCESS').toUpperCase();
    if (result !== 'SUCCESS') return; // FAIL, VOIDED, INITIATED... never counted
    if (!paidBy.has(oid)) paidBy.set(oid, new Map());
    paidBy.get(oid).set(p.id || `${oid}:${paidBy.get(oid).size}`, p);
  };
  list(payments).forEach(addPay);
  for (const o of list(orders)) els(o?.payments).forEach((p) => addPay({ ...p, order: p?.order || { id: o?.id } }));

  const gaps = new Set(['guests', 'overtime', 'wages', 'tables', 'voids', 'comps']);
  let currency = null;
  const day = { version: POS_VERSION, date: '', source: 'clover', tz, orders: [], labor: [], people, gaps: [] };
  const drafts = [];

  list(orders).forEach((o, oi) => {
    if (!o || typeof o !== 'object') return;
    const at = `orders[${oi}]`;
    if (!currency && o.currency) currency = String(o.currency).toUpperCase();
    const id = String(o.id || '');
    const voided = o.deleted === true || /^(deleted|voided)$/i.test(String(o.state || ''));
    const openedAt = time(o.createdTime ?? o.clientCreatedTime, tz);
    const label = String(o.orderType?.label || '').trim();
    const channel = channelFromLabel(label);
    const diningOption = APPS.test(label) ? label : CHANNEL_LABEL[channel];

    const items = [];
    let itemNet = 0, gross = 0;
    els(o.lineItems).forEach((li, j) => {
      if (!li || typeof li !== 'object') return;
      const lat = `${at}.lineItems[${j}]`;
      const unit = cents(li.price, `${lat}.price`);
      const mods = els(li.modifications).reduce((s, m, k) => s + cents(m?.amount, `${lat}.modifications[${k}].amount`), 0);
      const byQty = li.unitQty != null && li.unitQty !== '';
      const qty = byQty ? cents(li.unitQty, `${lat}.unitQty`) / 1000 : 1;
      const g = byQty ? Math.round(((unit + mods) * cents(li.unitQty, `${lat}.unitQty`)) / 1000) : unit + mods;
      let off = 0;
      for (const [k, d] of els(li.discounts).entries()) {
        if (!d) continue;
        if (d.amount != null) off += Math.abs(cents(d.amount, `${lat}.discounts[${k}].amount`));
        else if (Number.isFinite(+d.percentage)) off += Math.round((g * +d.percentage) / 100);
      }
      const revenue = li.isRevenue !== false;
      const net = g - off;
      if (revenue) { itemNet += net; gross += g; }
      items.push({
        name: String(li.name || '').trim(), category: String(categories?.[li.item?.id] ?? ''), group: '',
        qty, net, gross: g, voided, orderedAt: openedAt, sentAt: voided ? null : openedAt,
      });
    });
    // Order-level discounts come off the items' net.
    let orderOff = 0;
    for (const [k, d] of els(o.discounts).entries()) {
      if (!d) continue;
      if (d.amount != null) orderOff += Math.abs(cents(d.amount, `${at}.discounts[${k}].amount`));
      else if (Number.isFinite(+d.percentage)) orderOff += Math.round((itemNet * +d.percentage) / 100);
    }
    const itemOff = gross - itemNet;
    const net = itemNet - orderOff;
    const pays = [...(paidBy.get(o.id)?.values() || [])];
    const tipC = pays.reduce((s, p, k) => s + cents(p.tipAmount, `${at}.payments[${k}].tipAmount`), 0);
    const payTax = pays.reduce((s, p, k) => s + cents(p.taxAmount, `${at}.payments[${k}].taxAmount`), 0);
    const total = o.total == null ? null : cents(o.total, `${at}.total`);
    const tax = pays.length ? payTax : total != null ? Math.max(0, total - net) : 0;
    const stamps = pays.map((p) => time(p.createdTime, tz)).filter(Boolean).sort();
    const lastPaid = stamps.at(-1) || null;
    const serverId = o.employee?.id || pays.find((p) => p.employee?.id)?.employee?.id || '';

    drafts.push({
      id, openedAt, closedAt: lastPaid, paidAt: lastPaid,
      channel, diningOption, guests: null,
      serverRef: opaqueRef('clv', serverId), table: '',
      net: voided ? 0 : net, tax: voided ? 0 : tax, tips: voided ? 0 : tipC, discounts: voided ? 0 : itemOff + orderOff,
      voids: voided ? Math.abs(gross) : 0, comps: 0, voided, items,
      payments: pays.map((p, k) => {
        const refund = els(p.refunds).reduce((s, r, m) => s + Math.abs(cents(r?.amount, `${at}.payments[${k}].refunds[${m}].amount`)), 0);
        const rAt = els(p.refunds).map((r) => time(r?.createdTime, tz)).filter(Boolean).sort().at(-1) || null;
        return { id: String(p.id || ''), paidAt: time(p.createdTime, tz), refund, refundedAt: refund > 0 ? rAt : null };
      }),
    });
  });

  // Items removed from a check: Clover keeps them in their own list. Read only when every row is in the documented shape.
  const removed = Array.isArray(voidedItems) ? voidedItems : Array.isArray(voidedItems?.elements) ? voidedItems.elements : null;
  const shaped = (v) => v && typeof v === 'object' && v.lineItem && typeof v.lineItem === 'object' && Number.isInteger(Number(v.lineItem.price)) && Number.isFinite(Number(v.deletedTime));
  if (removed && removed.every(shaped)) {
    gaps.delete('voids');
    const byId = new Map(drafts.map((d) => [d.id, d]));
    removed.forEach((v, i) => {
      const li = v.lineItem;
      const d = byId.get(String(li.orderRef?.id ?? v.orderRef?.id ?? ''));
      if (!d || d.voided) return; // not this day's check, or the whole check is already counted as voided
      const price = Math.abs(cents(li.price, `voidedItems[${i}].lineItem.price`));
      d.voids += price;
      d.items.push({ name: String(li.name || '').trim(), category: String(categories?.[li.item?.id] ?? ''), group: '', qty: 1, net: price, gross: price, voided: true, orderedAt: d.openedAt, sentAt: li.printed === true ? d.openedAt : null });
    });
  }

  const labor = [];
  for (const s of list(shifts)) {
    if (!s || typeof s !== 'object') continue;
    const inAt = time(s.overrideInTime ?? s.inTime, tz);
    const outAt = time(s.overrideOutTime ?? s.outTime, tz);
    const worked = inAt && outAt ? Math.max(0, Date.parse(outAt) - Date.parse(inAt)) : 0;
    labor.push({
      employeeRef: opaqueRef('clv', s.employee?.id || ''), role: '', inAt, outAt,
      hours: Math.round(worked / 36e3) / 100, wages: 0, regularHours: null, overtimeHours: null,
    });
  }

  const $ = (n) => n / 100;
  day.currency = currency || 'USD';
  day.orders = drafts.map((o) => ({
    ...o, net: $(o.net), tax: $(o.tax), tips: $(o.tips), discounts: $(o.discounts), voids: $(o.voids),
    items: o.items.map((it) => ({ ...it, net: $(it.net), gross: $(it.gross) })),
    payments: o.payments.map((p) => ({ ...p, refund: $(p.refund) })),
  }));
  day.labor = labor;
  day.gaps = [...gaps];
  const first = [...day.orders.map((o) => o.openedAt), ...day.labor.map((l) => l.inAt)].filter(Boolean).sort()[0];
  day.date = date ? String(date).slice(0, 10) : first ? localStamp(first, tz).slice(0, 10) : '';
  return day;
}
