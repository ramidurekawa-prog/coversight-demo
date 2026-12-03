/**
 * Toast → the canonical POS day.
 *
 * Takes the same business day `mapToastDay()` in `../toast-api.js` takes
 * (orders and time entries from Toast's Standard API, plus the reference
 * lists that turn GUIDs into names) and returns the canonical day of
 * `./canonical.js`. It is built so that
 *
 *   toExportRows(fromToast(day))  deep-equals  mapToastDay(day)
 *
 * for any day, which `tests/pos-canonical.test.js` proves on the fixtures the
 * sync's own tests use. So moving the Toast lane onto the canonical record
 * changes no figure.
 *
 * Toast notes: a check's `amount` is sales after discounts and before tax, so
 * it is the order's `net`. Toast reports comps as discounts, so `comps` is 0
 * and 'comps' is listed in `gaps`. Deleted checks and selections are dropped,
 * as the exports drop them.
 *
 * Pure JS, no network.
 */

import { businessDay, localStamp } from '../toast-api.js';
import { channelFromLabel, DEFAULT_TZ, instant, POS_VERSION } from './canonical.js';

const ref = (o) => (o && typeof o === 'object' ? o.guid : null);
const index = (list) => new Map((Array.isArray(list) ? list : []).map((x) => [x.guid, x]));
const personName = (e) => (e ? [e.chosenName || e.firstName, e.lastName].filter(Boolean).join(' ').trim() || e.email || e.guid : '');
/** Selections that were sent to the kitchen before they were voided. */
const SENT = new Set(['SENT', 'READY', 'HOLD']);
const sum = (a) => a.reduce((s, x) => s + x, 0);

/**
 * @param {{
 *   orders?: any[], timeEntries?: any[],
 *   refs?: { employees?: any[], jobs?: any[], diningOptions?: any[], salesCategories?: any[], tables?: any[], menuGroups?: any[] },
 *   tz?: string, date?: string | number,
 * }} apiDay one business day from Toast (`date` is optional: "2026-10-24" or 20261024)
 * @returns the canonical day (see ./canonical.js), source 'toast'
 */
export function fromToast({ orders = [], timeEntries = [], refs = {}, tz = DEFAULT_TZ, date } = {}) {
  const emp = index(refs.employees), job = index(refs.jobs), dine = index(refs.diningOptions), cat = index(refs.salesCategories), table = index(refs.tables), group = index(refs.menuGroups);
  const people = {};
  const person = (r) => {
    if (r == null || r === '') return '';
    const key = String(r);
    people[key] = personName(emp.get(r));
    return key;
  };
  const day = { version: POS_VERSION, date: '', source: 'toast', tz, orders: [], labor: [], people, gaps: ['comps'] };

  for (const o of orders) {
    if (!o || typeof o !== 'object') continue;
    const checks = Array.isArray(o.checks) ? o.checks : [];
    const live = checks.filter((c) => !c.voided && !c.deleted);
    const option = dine.get(ref(o.diningOption))?.name || '';
    const paid = checks.map((c) => c.paidDate).filter(Boolean).sort().at(-1) || o.paidDate || '';
    const items = [], payments = [];
    let voids = 0;
    for (const c of checks) {
      if (c.deleted) continue;
      for (const s of c.selections || []) {
        if (s.deleted) continue;
        const voided = !!(s.voided || c.voided || o.voided);
        const sent = SENT.has(String(s.fulfillmentStatus || '').toUpperCase()) || !!s.sentDate;
        const net = +s.price || 0; // Toast: price after discounts, for the whole quantity
        const gross = Number.isFinite(+s.preDiscountPrice) ? +s.preDiscountPrice : net;
        if (voided) voids += Math.abs(gross);
        items.push({
          name: String(s.displayName || '').trim(), category: cat.get(ref(s.salesCategory))?.name || '', group: group.get(ref(s.itemGroup))?.name || '',
          qty: +s.quantity || 1, net, gross, voided,
          orderedAt: instant(o.openedDate || s.createdDate), sentAt: voided && !sent ? null : instant(s.sentDate || s.createdDate || o.openedDate),
        });
      }
      for (const p of c.payments || []) {
        const refund = p.refund || null;
        payments.push({
          id: String(p.guid || ''), paidAt: instant(p.paidDate),
          refund: refund && Number.isFinite(+refund.refundAmount) ? +refund.refundAmount : 0, refundedAt: refund ? instant(refund.refundDate) : null,
        });
      }
    }
    day.orders.push({
      id: String(o.guid || o.displayNumber || ''),
      openedAt: instant(o.openedDate || o.createdDate), closedAt: instant(o.closedDate), paidAt: instant(paid),
      channel: channelFromLabel(option), diningOption: option,
      guests: Math.max(0, +o.numberOfGuests || 0),
      serverRef: person(ref(o.server)), table: table.get(ref(o.table))?.name || '',
      net: sum(live.map((c) => +c.amount || 0)),
      tax: sum(live.map((c) => Math.abs(+c.taxAmount || 0))),
      tips: sum(live.flatMap((c) => c.payments || []).map((p) => Math.abs(+p.tipAmount || 0))),
      discounts: sum(live.flatMap((c) => c.appliedDiscounts || []).map((d) => Math.abs(+d.discountAmount || 0)))
        + sum(live.flatMap((c) => c.selections || []).flatMap((s) => s.appliedDiscounts || []).map((d) => Math.abs(+d.discountAmount || 0))),
      voids, comps: 0,
      voided: !!(o.voided || o.deleted),
      items, payments,
    });
  }

  for (const t of timeEntries) {
    if (!t || typeof t !== 'object' || t.deleted) continue;
    const reg = +t.regularHours || 0, ot = +t.overtimeHours || 0;
    const wage = +t.hourlyWage || 0;
    day.labor.push({
      employeeRef: person(ref(t.employeeReference)), role: job.get(ref(t.jobReference))?.title || '',
      inAt: instant(t.inDate), outAt: instant(t.outDate),
      hours: reg + ot, wages: wage * reg + wage * 1.5 * ot,
      regularHours: reg, overtimeHours: ot, rate: wage,
    });
  }

  // The business day: what the caller says, else Toast's own businessDate, else the first local stamp.
  const stated = date ?? orders.find((o) => o && o.businessDate)?.businessDate ?? timeEntries.find((t) => t && t.businessDate)?.businessDate;
  const first = [...day.orders.map((o) => o.openedAt), ...day.labor.map((l) => l.inAt)].filter(Boolean).sort()[0];
  day.date = stated != null ? businessDay(stated) : first ? localStamp(first, tz).slice(0, 10) : '';
  return day;
}
