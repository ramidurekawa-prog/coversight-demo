/**
 * Toast export rows → the canonical POS day.
 *
 * Toast's data-export files (uploaded, or read from the nightly export folder)
 * arrive as the four row sets `../toast-api.js` writes: ItemSelectionDetails,
 * OrderDetails, TimeEntries and PaymentDetails, one business day at a time
 * (`pos_days`). This reads them back into the canonical day, so an uploaded or
 * nightly-file day is stored as standard rows like a synced one
 * (server/storage.ts storeDay). It is built so that
 *
 *   toExportRows(fromToastExport(rows))  carries every column the readers use, unchanged
 *
 * which `tests/toast-export-standard.test.js` proves on the sync's fixtures. So
 * keeping these days as standard rows changes no figure.
 *
 * Times: the files carry the restaurant's wall clock; they are turned into
 * UTC instants with the room's time zone. People: a server or employee name
 * becomes an opaque reference (`p-` and a short hash of the name), and the
 * name lives only in `day.people`, as every lane keeps it. What an export
 * does not say is listed in `gaps`, never written as 0: tax and tips when the
 * order file has no such column, comps always (Toast reports them as discounts),
 * guests when a live order's count is blank.
 *
 * Pure JS, no network.
 */

import { channelOf, money, parseToastDate } from '../toast.js';
import { DEFAULT_TZ, POS_VERSION } from './canonical.js';

const list = (x) => (Array.isArray(x) ? x : []);
const str = (v) => String(v ?? '').trim();
const yes = (s) => /^(true|yes|y|1)$/i.test(str(s));
const has = (r, k) => !!r && Object.prototype.hasOwnProperty.call(r, k);

/** The UTC offset of a zone at an instant, in ms (wall clock minus UTC). */
function offset(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - ms;
}

/** A wall-clock stamp in `tz` ("2026-10-24 18:03:00", "10/24/26 6:03 PM") → a UTC ISO instant, or null when blank. */
export function wallInstant(stamp, tz = DEFAULT_TZ) {
  const wall = parseToastDate(stamp);
  if (wall == null) return null;
  let t = wall - offset(wall, tz);
  t = wall - offset(t, tz);
  return new Date(t).toISOString().replace('.000Z', 'Z');
}

/** A short, stable reference for a name (FNV-1a), so rows never hold the name itself. */
export function personRef(name) {
  let h = 0x811c9dc5;
  for (const c of str(name).toLowerCase()) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return `p-${h.toString(36)}`;
}

const CHANNEL = { 'Dine-in': 'dine_in', Takeout: 'takeout', DoorDash: 'delivery', 'Uber Eats': 'delivery' };
const channel = (option) => (/deliver/i.test(str(option)) ? 'delivery' : CHANNEL[channelOf(option)] ?? 'dine_in');
/** Hours from "8.5" or "8:30"; blank → null. */
const hours = (s) => {
  const t = str(s);
  if (!t) return null;
  const m = t.match(/^(\d+):(\d{2})$/);
  return m ? +m[1] + +m[2] / 60 : Number.isFinite(+t) ? +t : null;
};

/**
 * @param {{ items?: Record<string,string>[], orders?: Record<string,string>[], time?: Record<string,string>[], payments?: Record<string,string>[] }} rows one business day of export rows
 * @param {{ date: string, tz?: string }} opts the business date ("2026-10-24") and the room's time zone
 * @returns the canonical day (see ./canonical.js), source 'toast'
 */
export function fromToastExport(rows, { date, tz = DEFAULT_TZ } = {}) {
  const at = (s) => wallInstant(s, tz);
  const people = {};
  const who = (name) => {
    const n = str(name);
    if (!n) return null;
    const r = personRef(n);
    people[r] = n;
    return r;
  };
  const orderRows = list(rows?.orders);
  const taxCol = orderRows.some((r) => has(r, 'Tax'));
  const tipCol = orderRows.some((r) => has(r, 'Tip'));
  const byOrder = new Map();
  for (const it of list(rows?.items)) {
    const id = str(it['Order Id']);
    if (!byOrder.has(id)) byOrder.set(id, []);
    byOrder.get(id).push(it);
  }
  const payBy = new Map();
  for (const p of list(rows?.payments)) {
    const id = str(p['Order Id']);
    if (!payBy.has(id)) payBy.set(id, []);
    payBy.get(id).push(p);
  }
  let blankGuests = false;
  const seen = new Set();
  const orders = [];
  for (const r of orderRows) {
    const id = str(r['Order Id']);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const voided = yes(r.Voided);
    const g = str(r['# of Guests']);
    if (!g && !voided) blankGuests = true;
    const items = list(byOrder.get(id)).map((it) => {
      const net = money(it['Net Price']);
      const gross = str(it['Gross Price']) ? money(it['Gross Price']) : net;
      return {
        name: str(it['Menu Item']), category: str(it['Sales Category']), group: str(it['Menu Group']),
        qty: Number.isFinite(+str(it.Qty)) && str(it.Qty) ? +str(it.Qty) : 1, net, gross,
        voided: yes(it['Void?']), orderedAt: at(it['Order Date']), sentAt: at(it['Sent Date']),
      };
    });
    const voids = items.filter((it) => it.voided).reduce((s, it) => s + (it.gross || 0), 0);
    orders.push({
      id, openedAt: at(r.Opened), closedAt: at(r.Closed), paidAt: at(r.Paid),
      channel: channel(r['Dining Options']), diningOption: str(r['Dining Options']),
      guests: g ? Math.max(0, Math.round(money(g))) : null,
      net: money(r.Amount), tax: taxCol ? Math.max(0, money(r.Tax)) : 0, tips: tipCol ? Math.max(0, money(r.Tip)) : 0,
      discounts: Math.max(0, money(r['Discount Amount'])), voids: Math.round(voids * 100) / 100, comps: 0,
      serverRef: who(r.Server), table: str(r.Table), voided, items,
      payments: list(payBy.get(id)).map((p) => ({ id: str(p['Payment Id']), paidAt: at(p['Paid Date']), refund: money(p['Refund Amount']), refundedAt: at(p['Refund Date']) })),
    });
  }
  const labor = list(rows?.time).map((t) => {
    const payable = hours(t['Payable Hours']) ?? hours(t['Total Hours']) ?? 0;
    const reg = hours(t['Regular Hours']);
    const ot = hours(t['Overtime Hours']);
    return {
      employeeRef: who(t.Employee) ?? personRef('unknown'), role: str(t['Job Title']),
      inAt: at(t['In Date']), outAt: at(t['Out Date']), hours: payable, wages: Math.max(0, money(t['Total Pay'])),
      ...(reg != null ? { regularHours: reg } : {}), ...(ot != null ? { overtimeHours: ot } : {}),
      rate: Math.max(0, money(t.Wage)),
    };
  });
  const gaps = ['comps'];
  if (!taxCol) gaps.push('tax');
  if (!tipCol) gaps.push('tips');
  if (blankGuests) gaps.push('guests');
  if (labor.length && labor.every((l) => l.overtimeHours == null)) gaps.push('overtime');
  return { version: POS_VERSION, date: String(date ?? '').slice(0, 10), source: 'toast', tz, orders, labor, people, gaps };
}
