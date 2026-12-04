/**
 * Lightspeed Restaurant (K-Series) → the canonical POS day. Ready, not connected.
 *
 * Written from the field names in Lightspeed's documented K-Series Financial
 * API, not run against a live Lightspeed account. The names below were written
 * from Lightspeed's reference pages and have not been re-checked against them
 * in this round; confirm them on a demo business location before connecting.
 *   https://api-docs.lsk.lightspeed.app/  (Financial API: getFinancials, "sales")
 *   https://api-docs.lsk.lightspeed.app/  (Staff API, for staff names)
 *
 *   sales | receipts   one entry per account (check):
 *              accountReference (else accountId, receiptId), businessDate,
 *              timeOfOpening, timeOfCloseAndPaid (ISO with offset),
 *              nbCovers, tableNumber, staffId, staffName, dineIn (boolean),
 *              source (e.g. a delivery app), type ('SALE'; 'REFUND' and
 *              'TRANSFER' accounts are not sales), cancelled (boolean),
 *              salesLines[]: name, quantity, totalNetAmountWithoutTax
 *              (after discount, before tax), taxAmount, discountAmount,
 *              accountingGroup.name, voided (boolean),
 *              payments[]: netAmountWithTax (negative = refund), tip
 *              (else tipAmount), paymentDate (else time), uuid
 *   payments   optional top-level list with accountReference, same fields;
 *              a payment that is both embedded and top-level (same uuid,
 *              else id) is counted once
 *   staff      id, firstName, lastName (or name)
 *   shifts     staffId, clockIn, clockOut, role, hourlyRate,
 *              regularHours, overtimeHours. NOT CONFIRMED: no shift
 *              endpoint was confirmed in the K-Series docs; these names are
 *              a placeholder shape for a timesheet export.
 *
 * Money: Lightspeed sends decimal amounts (numbers or strings). Each field
 * is parsed once into whole cents ("$1,234.50" and "(12.00)" are read);
 * sums are done in cents and divided by 100 once. An unreadable amount is
 * refused, never read as 0.
 *
 * What is not said is listed in `gaps`, never guessed:
 *   guests    an account with no nbCovers: guests null.
 *   overtime  a shift with no regular/overtime split: both null.
 *   wages     a shift with no hourly rate: labor cost reads 0 and must not
 *             be used (./index.js adaptDay() says so).
 *   voids     lines voided after they were sent are kept only when a line
 *             says voided; otherwise not recorded.
 *   comps     comps arrive as discounts.
 *   refunds   an account of type REFUND (a refund booked as its own
 *             account) is not tied to the sale it reverses in the fields
 *             above, so it is not placed on any order: the day lists the
 *             gap 'refunds' instead of dropping it without a word.
 *
 * Pure JS: no network, no server imports, no credentials.
 */

import { localStamp } from '../toast-api.js';
import { CHANNEL_LABEL, DEFAULT_TZ, POS_VERSION, channelFromLabel } from './canonical.js';
import { centsOf, opaqueRef, parseDate, wallClock } from './generic.js';

const list = (x) => (Array.isArray(x) ? x : []);
const APPS = /door\s*dash|uber|grubhub|postmates|caviar|deliveroo|just\s*eat/i;
const c0 = (v, at) => centsOf(v, at) ?? 0;

function channelOf(a) {
  const src = String(a.source || '').trim();
  if (APPS.test(src)) return { channel: 'delivery', label: src };
  if (a.dineIn === false) {
    const ch = channelFromLabel(src);
    return { channel: ch === 'dine_in' ? 'takeout' : ch, label: '' };
  }
  return { channel: 'dine_in', label: '' };
}

/**
 * @param {{ sales?: any[], receipts?: any[], payments?: any[], staff?: any[], shifts?: any[], date?: string, tz?: string }} input
 * @returns the canonical day (./canonical.js), source 'lightspeed'
 */
export function fromLightspeed({ sales, receipts, payments = [], staff = [], shifts = [], date, tz = DEFAULT_TZ } = {}) {
  const accounts = list(sales ?? receipts);
  const people = {};
  const ref = (id) => opaqueRef('ls', id);
  for (const s of list(staff)) {
    if (!s || s.id == null) continue;
    const name = String(s.name || [s.firstName, s.lastName].filter(Boolean).join(' ')).trim();
    if (name) people[ref(String(s.id))] = name;
  }
  const extra = new Map();
  for (const p of list(payments)) {
    if (!p || typeof p !== 'object' || p.accountReference == null) continue;
    const k = String(p.accountReference);
    if (!extra.has(k)) extra.set(k, []);
    extra.get(k).push(p);
  }
  const gaps = new Set(['comps', 'voids']);
  let lineVoids = false;
  let businessDate = null;
  const drafts = [];

  accounts.forEach((a, ai) => {
    if (!a || typeof a !== 'object') return;
    const type = String(a.type || 'SALE').toUpperCase();
    if (type === 'REFUND') { gaps.add('refunds'); return; } // a refund account names no sale to reverse
    if (type !== 'SALE') return; // transfers are not sales of the day
    const at = `sales[${ai}]`;
    const id = String(a.accountReference ?? a.accountId ?? a.receiptId ?? '');
    if (!businessDate && a.businessDate) businessDate = parseDate(a.businessDate);
    const voided = a.cancelled === true;
    const openedAt = wallClock(a.timeOfOpening, tz);
    const closedAt = wallClock(a.timeOfCloseAndPaid, tz);
    const { channel, label } = channelOf(a);
    if (a.staffId != null && a.staffName) people[ref(String(a.staffId))] ??= String(a.staffName).trim();

    const items = [];
    let net = 0, tax = 0, disc = 0, gross = 0, voids = 0;
    list(a.salesLines).forEach((l, j) => {
      if (!l || typeof l !== 'object') return;
      const lat = `${at}.salesLines[${j}]`;
      const ln = centsOf(l.totalNetAmountWithoutTax, `${lat}.totalNetAmountWithoutTax`);
      if (ln == null) throw new Error(`${lat}: no totalNetAmountWithoutTax`);
      const ld = Math.abs(c0(l.discountAmount, `${lat}.discountAmount`));
      const lt = c0(l.taxAmount, `${lat}.taxAmount`);
      const lineVoid = voided || l.voided === true;
      if (l.voided != null) lineVoids = true;
      const qn = Number(l.quantity);
      if (lineVoid) voids += Math.abs(ln + ld);
      else { net += ln; tax += lt; disc += ld; }
      gross += ln + ld;
      items.push({
        name: String(l.name || '').trim(), category: String(l.accountingGroup?.name ?? ''), group: '',
        qty: Number.isFinite(qn) && qn !== 0 ? qn : 1, net: ln, gross: ln + ld, voided: lineVoid,
        orderedAt: openedAt, sentAt: lineVoid ? null : openedAt,
      });
    });

    const pays = [];
    const payIds = new Set();
    for (const p of [...list(a.payments), ...(extra.get(id) || [])]) {
      const pid = p && typeof p === 'object' ? (p.uuid ?? p.id) : null;
      if (pid != null && pid !== '') {
        if (payIds.has(String(pid))) continue; // the same payment, embedded and top-level
        payIds.add(String(pid));
      }
      pays.push(p);
    }
    let tips = 0;
    const payRows = [];
    pays.forEach((p, k) => {
      if (!p || typeof p !== 'object') return;
      const pat = `${at}.payments[${k}]`;
      const amt = c0(p.netAmountWithTax, `${pat}.netAmountWithTax`);
      tips += c0(p.tip ?? p.tipAmount, `${pat}.tip`);
      const when = wallClock(p.paymentDate ?? p.time, tz);
      payRows.push({ id: String(p.uuid ?? p.id ?? `${id}-${k}`), paidAt: amt < 0 ? null : when, refund: amt < 0 ? -amt : 0, refundedAt: amt < 0 ? when : null });
    });
    const covers = a.nbCovers;
    const known = covers != null && covers !== '' && Number.isFinite(+covers) && +covers >= 0;
    if (!known && !voided) gaps.add('guests');

    drafts.push({
      id, openedAt, closedAt, paidAt: payRows.map((p) => p.paidAt).filter(Boolean).sort().at(-1) || closedAt,
      channel, diningOption: label || CHANNEL_LABEL[channel], guests: known ? Math.round(+covers) : null,
      serverRef: a.staffId == null ? '' : ref(String(a.staffId)), table: String(a.tableNumber ?? ''),
      net: voided ? 0 : net, tax: voided ? 0 : tax, tips: voided ? 0 : tips, discounts: voided ? 0 : disc,
      voids: voided ? Math.abs(gross) : voids, comps: 0, voided, items, payments: payRows,
    });
  });
  if (lineVoids) gaps.delete('voids');

  const labor = [];
  list(shifts).forEach((s, i) => {
    if (!s || typeof s !== 'object') return;
    const inAt = wallClock(s.clockIn, tz), outAt = wallClock(s.clockOut, tz);
    const worked = inAt && outAt ? Math.max(0, Date.parse(outAt) - Date.parse(inAt)) : 0;
    const hours = Math.round(worked / 36e3) / 100;
    const rate = centsOf(s.hourlyRate, `shifts[${i}].hourlyRate`);
    if (rate == null) gaps.add('wages');
    const rg = Number(s.regularHours), ot = Number(s.overtimeHours);
    const split = s.regularHours != null && s.overtimeHours != null && Number.isFinite(rg) && Number.isFinite(ot);
    if (!split) gaps.add('overtime');
    labor.push({
      employeeRef: ref(String(s.staffId ?? '')), role: String(s.role || ''), inAt, outAt, hours,
      wages: rate == null ? 0 : Math.round(rate * hours), regularHours: split ? rg : null, overtimeHours: split ? ot : null,
      ...(rate == null ? {} : { rate }),
    });
  });
  if (!labor.length) gaps.add('overtime');

  const $ = (n) => n / 100;
  const day = { version: POS_VERSION, date: '', source: 'lightspeed', tz, people, gaps: [...gaps] };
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

