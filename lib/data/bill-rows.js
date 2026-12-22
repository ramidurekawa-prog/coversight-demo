/* The part of supplier invoices (lib/data/bills.js) the model itself needs:
 * which lines belong to one invoice, how new ones join the ones already in,
 * and how they become the two periods a price move is read over. No imports,
 * so lib/data/apply.js can use it. */
export const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
export const key = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const DAY = 864e5;
export const ms = (iso) => Date.parse(`${iso}T12:00:00Z`);
export const back = (iso, n) => new Date(ms(iso) - n * DAY).toISOString().slice(0, 10);

/** An invoice that has no number printed on it is known by its supplier and date. */
export const NO_NUMBER = 'No number';
/** Lines kept in use per room: about 20 weeks at 100 a week. Older ones stay in the stored invoice lines (std_invoice_lines). */
export const BILL_LINES_MAX = 2000;
/** The two periods a price move is read over: 28 days, like every supplier figure. */
export const PERIOD = 28;
/* ------------------------------------------------------------------ identity */
/** One invoice: its supplier and number, and its date when it has no number. */
export const billKey = (r) => {
  const n = key(r.invoice);
  return `${key(r.vendor)}|${n && n !== key(NO_NUMBER) ? n : `none|${r.date ?? ''}`}`;
};
export const isBillRow = (r) => !!r && r.invoice != null && String(r.invoice).trim() !== '';

/**
 * New `invoices` rows on top of what the room holds. An invoice adds to the
 * invoices already in, and one entered again takes the place of its earlier
 * copy. A plain price list (no invoice numbers) replaces the earlier list, as
 * it always has, and never touches a saved invoice.
 */
export function mergeBillRows(prior, rows) {
  const old = prior || [];
  const fresh = new Set(rows.filter(isBillRow).map(billKey));
  const loose = rows.some((r) => !isBillRow(r));
  const kept = old.filter((r) => (isBillRow(r) ? !fresh.has(billKey(r)) : !loose));
  const all = [...kept, ...rows];
  if (all.length <= BILL_LINES_MAX || !kept.some(isBillRow)) return all;
  // Over the limit: the oldest invoices leave whole, never half of one.
  const dates = new Map();
  kept.filter(isBillRow).forEach((r) => dates.set(billKey(r), String(r.date ?? '')));
  let over = all.length - BILL_LINES_MAX;
  const gone = new Set();
  for (const [k] of [...dates].sort((a, b) => a[1].localeCompare(b[1]))) {
    if (over <= 0) break;
    gone.add(k);
    over -= kept.filter((r) => isBillRow(r) && billKey(r) === k).length;
  }
  return all.filter((r) => !isBillRow(r) || !gone.has(billKey(r)));
}

/* ------------------------------------------------------------------ what the model reads */
/**
 * A room's dated lines as the two periods every supplier figure compares: per
 * item, what it cost before the last 28 days and what it costs now, with the
 * quantity bought in each. When the invoices do not go back far enough to know
 * the earlier quantity, both periods use the same one, so nothing claims "you
 * bought more". The same item from another supplier or in another unit is kept
 * apart: a case is never compared with a pound.
 * @param {any[]} rows dated lines @param {any[]} [on] the room's items already on file
 */
export function rollBills(rows, on = []) {
  if (!rows.length) return [];
  const dates = rows.map((r) => r.date).sort();
  const first = dates[0], end = dates[dates.length - 1];
  const from = back(end, PERIOD - 1), before = back(end, PERIOD * 2 - 1);
  const reaches = first <= before;
  const items = new Map();
  rows.forEach((r, i) => {
    const k = norm(r.item), v = `${norm(r.unit)}|${norm(r.vendor)}`;
    if (!items.has(k)) items.set(k, new Map());
    const vs = items.get(k);
    if (!vs.has(v)) vs.set(v, []);
    vs.get(v).push({ ...r, i });
  });
  const out = [];
  const sum = (list) => Math.round(list.reduce((s, r) => s + r.qty, 0) * 1000) / 1000;
  for (const [k, vs] of items) {
    const file = on.find((s) => norm(s.item) === k);
    const variants = [...vs.values()].map((list) => list.sort((a, b) => a.date.localeCompare(b.date) || a.i - b.i))
      .sort((a, b) => b[b.length - 1].date.localeCompare(a[a.length - 1].date) || b.length - a.length);
    // The plain name belongs to the unit already on file, else to the one bought last.
    const fits = (l) => !file?.unit || !l[0].unit || norm(file.unit) === norm(l[0].unit);
    const main = variants.find(fits) || (file ? null : variants[0]);
    for (const list of variants) {
      const last = list[list.length - 1];
      const ref = main?.[main.length - 1];
      const name = list === main ? last.item : `${last.item} (${norm(last.unit) !== norm(ref?.unit ?? file?.unit) && last.unit ? last.unit : last.vendor || last.unit || 'other'})`;
      const row = (r, qty, date = r.date) => ({ item: name, unit: last.unit, vendor: last.vendor, unit_price: r.unit_price, qty, date, bill: true, partial: end < back(first, -(PERIOD - 1)) });
      const now = list.filter((r) => r.date >= from), older = list.filter((r) => r.date < from);
      if (!now.length) { out.push(row(last, sum(older.filter((r) => r.date >= back(last.date, PERIOD - 1))))); continue; }
      const qty = sum(now);
      if (older.length) out.push(row(older[older.length - 1], reaches ? sum(older.filter((r) => r.date >= before)) : qty));
      else if (now[0].date !== last.date) out.push(row(now[0], qty));
      out.push(row(last, qty));
    }
  }
  return out;
}
