/**
 * SpotOn Restaurant → the canonical POS day. Ready, not connected.
 *
 * SpotOn publishes its API reference to integration partners, not openly.
 * These field names were written from SpotOn's partner developer portal
 * (https://developers.spoton.com/) as described there and have NOT been
 * checked against a live SpotOn account or the current partner reference in
 * this round. Treat every name below as unconfirmed until a partner sandbox
 * export is read through tests/pos-adapters.test.js.
 *
 *   orders | checks  id (else checkId), openedAt, closedAt (ISO), businessDate,
 *                    guestCount, orderType (label, e.g. 'Dine In', 'Takeout',
 *                    'DoorDash'), employeeId, tableName, voided,
 *                    subtotal (after discounts, before tax), discountTotal,
 *                    taxTotal, tipTotal,
 *                    items[]: name, category, quantity, netAmount, grossAmount, voided
 *   payments         checkId, amount, tipAmount, paidAt, refundAmount,
 *                    refundedAt, status ('DECLINED'/'FAILED'/'VOIDED' not counted), id
 *   employees        id, firstName, lastName
 *   timecards        employeeId, jobName, clockIn, clockOut, regularHours,
 *                    overtimeHours, hourlyRate
 *
 * Money: decimals (numbers or strings), each parsed once into whole cents,
 * summed in cents and divided by 100 once. An unreadable amount is refused.
 *
 * What is not said is listed in `gaps`, never guessed:
 *   guests    a check with no guestCount: null.
 *   overtime  a timecard with no regular/overtime split: both null.
 *   wages     a timecard with no hourly rate: labor cost reads 0 and must
 *             not be used (./index.js adaptDay() says so).
 *   tables    no table on a check.
 *   voids     an item with no voided flag: post-send voids not recorded.
 *   comps     comps arrive as discounts.
 *
 * Pure JS: no network, no server imports, no credentials.
 */

import { localStamp } from '../toast-api.js';
import { CHANNEL_LABEL, DEFAULT_TZ, POS_VERSION, channelFromLabel } from './canonical.js';
import { centsOf, opaqueRef, parseDate, wallClock } from './generic.js';

const list = (x) => (Array.isArray(x) ? x : []);
const APPS = /door\s*dash|uber|grubhub|postmates|caviar/i;
const DEAD = /^(declined|failed|voided|canceled|cancelled)$/i;
const c0 = (v, at) => centsOf(v, at) ?? 0;
const ref = (id) => opaqueRef('so', id == null ? '' : String(id));

/**
 * @param {{ orders?: any[], checks?: any[], payments?: any[], employees?: any[], timecards?: any[], date?: string, tz?: string }} input
 * @returns the canonical day (./canonical.js), source 'spoton'
 */
export function fromSpotOn({ orders, checks, payments = [], employees = [], timecards = [], date, tz = DEFAULT_TZ } = {}) {
  const people = {};
  for (const e of list(employees)) {
    if (!e || e.id == null) continue;
    const name = [e.firstName, e.lastName].filter(Boolean).join(' ').trim();
    if (name) people[ref(e.id)] = name;
  }
  const paysOf = new Map();
  for (const p of list(payments)) {
    if (!p || typeof p !== 'object' || p.checkId == null || DEAD.test(String(p.status || ''))) continue;
    const k = String(p.checkId);
    if (!paysOf.has(k)) paysOf.set(k, []);
    paysOf.get(k).push(p);
  }
  const gaps = new Set(['comps']);
  let flags = 0, lines = 0, businessDate = null;
  const drafts = [];

  list(orders ?? checks).forEach((o, oi) => {
    if (!o || typeof o !== 'object') return;
    const at = `checks[${oi}]`;
    const id = String(o.id ?? o.checkId ?? '');
    if (!businessDate && o.businessDate) businessDate = parseDate(o.businessDate);
    const voided = o.voided === true;
    const openedAt = wallClock(o.openedAt, tz), closedAt = wallClock(o.closedAt, tz);
    const label = String(o.orderType ?? '').trim();
    const channel = channelFromLabel(label);
    const diningOption = APPS.test(label) ? label : CHANNEL_LABEL[channel];

    const items = [];
    let lineNet = 0, gross = 0, voids = 0;
    list(o.items).forEach((l, j) => {
      if (!l || typeof l !== 'object') return;
      lines++;
      if (l.voided != null) flags++;
      const lat = `${at}.items[${j}]`;
      const n = centsOf(l.netAmount, `${lat}.netAmount`);
      if (n == null) throw new Error(`${lat}: no netAmount`);
      const g = centsOf(l.grossAmount, `${lat}.grossAmount`) ?? n;
      const qn = Number(l.quantity);
      const lv = voided || l.voided === true;
      if (lv) voids += Math.abs(g); else lineNet += n;
      gross += g;
      items.push({
        name: String(l.name ?? '').trim(), category: String(l.category ?? ''), group: '',
        qty: Number.isFinite(qn) && qn > 0 ? qn : 1, net: n, gross: g, voided: lv, orderedAt: openedAt, sentAt: lv ? null : openedAt,
      });
    });
    const net = centsOf(o.subtotal, `${at}.subtotal`) ?? lineNet;
    const pays = paysOf.get(id) || [];
    let tips = 0;
    const payRows = pays.map((p, k) => {
      const pat = `${at}.payments[${k}]`;
      tips += c0(p.tipAmount, `${pat}.tipAmount`);
      const refund = Math.abs(c0(p.refundAmount, `${pat}.refundAmount`));
      return { id: String(p.id ?? `${id}-${k}`), paidAt: wallClock(p.paidAt, tz), refund, refundedAt: refund > 0 ? wallClock(p.refundedAt, tz) : null };
    });
    if (!pays.length) tips = c0(o.tipTotal, `${at}.tipTotal`);
    const gc = o.guestCount;
    const known = gc != null && gc !== '' && Number.isFinite(+gc) && +gc >= 0;
    if (!known && !voided) gaps.add('guests');
    if (o.tableName == null || o.tableName === '') gaps.add('tables');

    drafts.push({
      id, openedAt, closedAt, paidAt: payRows.map((p) => p.paidAt).filter(Boolean).sort().at(-1) || closedAt,
      channel, diningOption, guests: known ? Math.round(+gc) : null,
      serverRef: ref(o.employeeId), table: String(o.tableName ?? ''),
      net: voided ? 0 : net, tax: voided ? 0 : c0(o.taxTotal, `${at}.taxTotal`), tips: voided ? 0 : tips,
      discounts: voided ? 0 : Math.abs(c0(o.discountTotal, `${at}.discountTotal`)),
      voids, comps: 0, voided, items, payments: payRows,
    });
  });
  if (!lines || flags < lines) gaps.add('voids');

  const labor = [];
  list(timecards).forEach((s, i) => {
    if (!s || typeof s !== 'object') return;
    const inAt = wallClock(s.clockIn, tz), outAt = wallClock(s.clockOut, tz);
    const worked = inAt && outAt ? Math.max(0, Date.parse(outAt) - Date.parse(inAt)) : 0;
    const hours = Math.round(worked / 36e3) / 100;
    const rate = centsOf(s.hourlyRate, `timecards[${i}].hourlyRate`);
    if (rate == null) gaps.add('wages');
    const rg = Number(s.regularHours), ot = Number(s.overtimeHours);
    const split = s.regularHours != null && s.overtimeHours != null && Number.isFinite(rg) && Number.isFinite(ot);
    if (!split) gaps.add('overtime');
    labor.push({
      employeeRef: ref(s.employeeId), role: String(s.jobName ?? ''), inAt, outAt, hours,
      wages: rate == null ? 0 : Math.round(rate * hours), regularHours: split ? rg : null, overtimeHours: split ? ot : null,
      ...(rate == null ? {} : { rate }),
    });
  });
  if (!labor.length) gaps.add('overtime');

  const $ = (n) => n / 100;
  const day = { version: POS_VERSION, date: '', source: 'spoton', tz, people, gaps: [...gaps] };
  day.orders = drafts.map((o) => ({
    ...o, net: $(o.net), tax: $(o.tax), tips: $(o.tips), discounts: $(o.discounts), voids: $(o.voids),
    items: o.items.map((it) => ({ ...it, net: $(it.net), gross: $(it.gross) })),
    payments: o.payments.map((p) => ({ ...p, refund: $(p.refund) })),
  }));
  day.labor = labor.map((l) => ({ ...l, wages: $(l.wages), ...(l.rate != null ? { rate: $(l.rate) } : {}) }));
  const first = [...day.orders.map((o) => o.openedAt), ...day.labor.map((l) => l.inAt)].filter(Boolean).sort()[0];
  day.date = date ? String(date).slice(0, 10) : businessDate || (first ? localStamp(first, tz).slice(0, 10) : '');
  return day;
}
