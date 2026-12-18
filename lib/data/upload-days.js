/**
 * Toast export files → business days, so an upload is kept day by day on the
 * server (pos_days, source 'toast-export') beside what the Toast sync pulls.
 * Kept days are what makes the next upload fast: a restaurant drops only this
 * week's files, and the room's summary is rebuilt from every day it holds, so
 * the 13 weeks before stay in. It is also what gives a room on exports alone
 * its Covercast forecast (server/forecast.ts reads pos_days).
 *
 * Each day keeps only the columns lib/data/toast.js summarizeToast() reads, so
 * summarizeToast(daysToFiles(days)) equals summarizeToast(files) for the same
 * rows (tests/upload-days.test.js holds it to that). Kitchen timings have no
 * place in pos_days: they ride with the summary instead (server/uploads.ts).
 *
 * Pure JS, browser and server.
 */
import { BUSINESS_DAY_HOURS, latestRows, parseToastDate } from './toast.js';

/** The columns summarizeToast() and the Staff page read, per export. */
export const KEEP_COLUMNS = {
  items: ['Order Id', 'Item Selection Id', 'Order Date', 'Sent Date', 'Menu Item', 'Menu Group', 'Sales Category', 'Qty', 'Net Price', 'Gross Price', 'Void?', 'Server', 'Dining Option'],
  orders: ['Order Id', 'Opened', 'Closed', 'Paid', '# of Guests', 'Server', 'Table', 'Dining Options', 'Amount', 'Discount Amount', 'Tip', 'Voided', 'Duration (Opened to Paid)'],
  time: ['GUID', 'Id', 'Employee', 'Job Title', 'In Date', 'Out Date', 'Wage', 'Regular Hours', 'Overtime Hours', 'Payable Hours', 'Total Hours', 'Total Pay'],
  payments: ['Payment Id', 'Order Id', 'Dining Option', 'Paid Date', 'Order Date', 'Refund Amount', 'Refund Date'],
};
/** The stamp that puts a row on its business day. */
const STAMP = { items: ['Order Date', 'Sent Date'], orders: ['Opened'], time: ['In Date'], payments: ['Order Date', 'Paid Date'] };
export const DAY_KINDS = /** @type {const} */ (['items', 'orders', 'time', 'payments']);

/** A batch's JSON stays under this, inside the 4.5 MB a request may carry (server/http.ts BODY.large). */
export const BATCH_BYTES = 3_000_000;
/** Days per request, at most (server/uploads.ts refuses more). */
export const BATCH_DAYS = 31;

const businessDay = (ms) => new Date(ms - BUSINESS_DAY_HOURS * 36e5).toISOString().slice(0, 10);
const keep = (row, cols) => {
  const out = {};
  for (const c of cols) { const v = row[c]; if (v != null && v !== '') out[c] = String(v); }
  return out;
};

/**
 * @param {{ kind: string, rows: Record<string, string>[] }[]} files Toast exports as lib/data/sniff.js hands them over
 * @returns {{ day: string, items: object[], orders: object[], time: object[], payments: object[] }[]} oldest first
 */
export function exportDays(files) {
  const days = new Map();
  for (const kind of DAY_KINDS) {
    for (const r of latestRows(files, kind)) {
      let t = null;
      for (const c of STAMP[kind]) { t = parseToastDate(r[c]); if (t != null) break; }
      if (t == null) continue;
      const day = businessDay(t);
      let d = days.get(day);
      if (!d) { d = { day, items: [], orders: [], time: [], payments: [] }; days.set(day, d); }
      d[kind].push(keep(r, KEEP_COLUMNS[kind]));
    }
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/** Days into requests: at most `max` days and about `bytes` of JSON each. */
export function batches(days, { bytes = BATCH_BYTES, max = BATCH_DAYS } = {}) {
  const out = [];
  let cur = [], size = 0;
  for (const d of days) {
    const n = JSON.stringify(d).length;
    if (cur.length && (size + n > bytes || cur.length >= max)) { out.push(cur); cur = []; size = 0; }
    cur.push(d); size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}
