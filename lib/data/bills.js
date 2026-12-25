/* ================================================================ supplier invoices
 * Every supplier invoice, however it came in (a photo, a forwarded email, a
 * file, said or typed), in one shape, and what Coversight checks on it before
 * a person says it is right. Pure: the server (server/bills.ts), the screen
 * (components/screens/bills.jsx) and the tests run the same code.
 *
 * A saved invoice is nothing but lines of the `invoices` input that carry an
 * invoice number (`invoice`), its printed total (`invoice_total`) and its tax
 * and fees (`fees`), so there is one place the figures live: undo, export and
 * every price check work on them as on any other line. An invoice waiting to
 * be checked is a *draft* and moves no figure.
 *
 * Money is worked in cents. Nothing here fills a gap: a blank stays blank and
 * becomes a question.
 */
import { parseDay } from './ingest.js';
import { DAY, NO_NUMBER, PERIOD, back, billKey, isBillRow, key, ms, norm } from './bill-rows.js';

export { BILL_LINES_MAX, NO_NUMBER, billKey, isBillRow, mergeBillRows, rollBills } from './bill-rows.js';

const cents = (n) => Math.round(n * 100);

/** A price this much away from the last one paid is more likely a different pack than a new price. */
export const ODD_PCT = 40;
/** A smaller move than this is not worth a word. */
export const MOVE_PCT = 1;

/** Money or a quantity as printed: "$1,204.50", "(12.00)", "12.00-". Null for blank or unreadable, never 0. */
export function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let t = String(v ?? '').trim().replace(/[$,\s]/g, '');
  if (!t) return null;
  if (/^\(.*\)$/.test(t)) t = `-${t.slice(1, -1)}`;
  else if (/^[\d.]+-$/.test(t)) t = `-${t.slice(0, -1)}`;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/* ------------------------------------------------------------------ the book: every saved invoice */
const lineCents = (r) => cents(r.qty * r.unit_price);

/**
 * Every invoice in a room, newest first, each line with what it cost the time
 * before, and what each supplier was paid over the last 28 days.
 * @param {any[]} rows lines that carry an invoice number (saved ones, or sampleBills)
 */
export function billBook(rows) {
  const by = new Map();
  for (const r of rows.filter((x) => isBillRow(x) && x.date)) {
    const k = billKey(r);
    if (!by.has(k)) by.set(k, { key: k, vendor: r.vendor || 'Unknown supplier', invoice: String(r.invoice), date: r.date, sample: !!r.sample, printed: r.invoice_total ?? null, feesCents: r.fees != null ? cents(r.fees) : 0, lines: [] });
    by.get(k).lines.push({ item: r.item, unit: r.unit || null, qty: r.qty, price: r.unit_price, cents: lineCents(r) });
  }
  const oldest = [...by.values()].sort((a, b) => a.date.localeCompare(b.date) || a.invoice.localeCompare(b.invoice));
  const paid = new Map();
  for (const b of oldest) {
    for (const l of b.lines) {
      const k = `${norm(b.vendor)}|${norm(l.item)}|${norm(l.unit)}`;
      const was = paid.get(k);
      if (was && was.date < b.date) { l.was = was.price; l.wasDate = was.date; l.pct = was.price > 0 ? (l.price / was.price - 1) * 100 : null; l.moreCents = lineCents({ qty: l.qty, unit_price: l.price }) - lineCents({ qty: l.qty, unit_price: was.price }); }
    }
    b.lines.forEach((l) => paid.set(`${norm(b.vendor)}|${norm(l.item)}|${norm(l.unit)}`, { price: l.price, date: b.date }));
    b.linesCents = b.lines.reduce((s, l) => s + l.cents, 0);
    b.totalCents = b.printed != null ? cents(b.printed) : b.linesCents + b.feesCents;
    b.apartCents = b.printed != null ? b.totalCents - b.linesCents - b.feesCents : 0;
    b.ups = b.lines.filter((l) => l.pct != null && l.pct >= MOVE_PCT).length;
  }
  const list = oldest.reverse();
  const end = list[0]?.date ?? null, from = end ? back(end, PERIOD - 1) : null;
  const recent = list.filter((b) => b.date >= from);
  const spend = new Map();
  for (const b of recent) {
    const s = spend.get(norm(b.vendor)) || { vendor: b.vendor, cents: 0, n: 0 };
    s.cents += b.totalCents; s.n += 1;
    spend.set(norm(b.vendor), s);
  }
  return { list, from, to: end, vendors: [...spend.values()].sort((a, b) => b.cents - a.cents), cents: recent.reduce((s, b) => s + b.totalCents, 0), recent: recent.length };
}

/* ------------------------------------------------------------------ names */
/** Shorthand suppliers print. Only used to *offer* a match; a person says yes. */
const SHORT = { chix: 'chicken', chkn: 'chicken', brst: 'breast', bnls: 'boneless', sknls: 'skinless', evoo: 'olive', avo: 'avocados', tom: 'tomato', pot: 'potato', veg: 'vegetable', grnd: 'ground', bf: 'beef', whl: 'whole', frsh: 'fresh', unslt: 'unsalted', mozz: 'mozzarella', parm: 'parmesan' };
const STOP = new Set(['the', 'and', 'of', 'with', 'case', 'each', 'lb', 'oz', 'ct', 'pk', 'bag', 'box']);
const words = (s) => String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !/\d/.test(w) && !STOP.has(w)).map((w) => SHORT[w] || w);
/** A word without its vowels and doubled letters: "fillet" and "FLT" are both "flt". */
const bones = (w) => (w[0] + w.slice(1).replace(/[aeiou]/g, '')).replace(/(.)\1+/g, '$1');
const sameWord = (a, b) => a === b || (Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a))) || (bones(a).length >= 3 && bones(a) === bones(b));

/** The item on file a printed name probably is, or null. Every word of the item on file must be there. */
export function likelyItem(printed, known) {
  const p = words(printed);
  if (!p.length) return null;
  let best = null;
  for (const k of known) {
    if (key(k) === key(printed)) return null; // already the same name
    const w = words(k);
    if (!w.length || !w.every((x) => p.some((y) => sameWord(x, y)))) continue;
    if (w.length === 1 && w[0].length < 4) continue;
    if (!best || w.length > best.n) best = { k, n: w.length };
  }
  return best?.k ?? null;
}

const FIRM = /\b(inc|llc|ltd|co|corp|corporation|company|the)\b\.?/g;
const firm = (s) => norm(s).replace(/[.,]/g, ' ').replace(FIRM, ' ').replace(/[^a-z0-9& ]/g, ' ').replace(/\s+/g, ' ').trim();
/** "SYSCO SAN FRANCISCO, INC." is the Sysco already on file: one name starts with the whole of the other. */
export function knownVendor(printed, vendors) {
  const p = firm(printed);
  if (!p) return null;
  return vendors.find((v) => firm(v) === p) ?? vendors.find((v) => { const k = firm(v); return k.length >= 3 && (`${p} `.startsWith(`${k} `) || `${k} `.startsWith(`${p} `)); }) ?? null;
}

/** "ROMAINE HEARTS 48CT" as "Romaine hearts 48CT". A name not all in capitals is left as it is. */
export function tidyName(s) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (!/[A-Z]{3}/.test(t) || /[a-z]/.test(t)) return t;
  const low = t.split(' ').map((w) => (/\d/.test(w) || w.length < 3 ? w : w.toLowerCase())).join(' ');
  return low.charAt(0).toUpperCase() + low.slice(1);
}
/** A supplier printed all in capitals, as a name: "BAY FISH CO, INC." → "Bay Fish Co, Inc.". Words of one or two letters keep theirs (US). */
export const tidyVendor = (v) => { const t = String(v ?? '').replace(/\s+/g, ' ').trim(); return !/[A-Z]{3}/.test(t) || /[a-z]/.test(t) ? t : t.replace(/[A-Z]+(?:'[A-Z]+)?/g, (w) => (w.length < 3 && w !== 'CO' ? w : w[0] + w.slice(1).toLowerCase())); };
/** Where a learned name is kept: one supplier's wording for one item. */
export const nameKey = (vendor, printed) => `${key(vendor)}|${key(printed)}`.slice(0, 120);

/* ------------------------------------------------------------------ drafts */
const text = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * One invoice as read or typed → a draft: numbers as numbers, the date as a
 * day, the supplier and items under the names already on file where those are
 * known for sure (the same name, or one a person matched before).
 * @param {any} raw @param {{ vendors?: string[], items?: string[], names?: Record<string, string>, now?: Date }} [o]
 */
export function toDraft(raw, { vendors = [], items = [], names = {}, now = new Date() } = {}) {
  const vendorPrinted = text(raw?.vendorPrinted ?? raw?.vendor, 80);
  const vendor = (raw?.vendorPrinted ? text(raw.vendor, 40) : knownVendor(vendorPrinted, vendors)) || text(tidyVendor(raw?.vendor), 40);
  const day = raw?.date ? parseDay(String(raw.date), now) : null;
  const lines = (Array.isArray(raw?.lines) ? raw.lines : []).slice(0, 300).map((l) => {
    const printed = text(l?.printed ?? l?.item, 120);
    const learned = names[nameKey(vendor, printed)];
    const same = items.find((k) => key(k) === key(printed));
    const given = l?.printed != null && l?.item != null ? text(l.item, 60) : null;
    return {
      printed, item: given ?? learned ?? same ?? text(tidyName(printed), 60),
      unit: text(l?.unit, 20), qty: num(l?.qty), price: num(l?.price), amount: num(l?.amount),
      ...(l?.settled || learned || same ? { settled: true } : {}),
      ...(l?.unsure ? { unsure: text(l.unsure, 160) } : {}),
    };
  }).filter((l) => l.printed || l.item || l.qty != null || l.price != null || l.amount != null);
  // A line printed with its amount and quantity but no unit price: worked out only when it comes out to a whole cent.
  for (const l of lines) {
    if (l.price == null && l.qty > 0 && l.amount != null) { const p = l.amount / l.qty; if (Math.abs(p * 100 - Math.round(p * 100)) < 1e-6) l.price = Math.round(p * 100) / 100; }
  }
  return {
    vendor, vendorPrinted, invoice: text(raw?.invoice, 30), date: day ? day.toISOString().slice(0, 10) : '',
    credit: raw?.credit === true || raw?.credit === 'yes', lines,
    extras: (Array.isArray(raw?.extras) ? raw.extras : []).slice(0, 12).map((x) => ({ name: text(x?.name, 40) || 'Fee', amount: num(x?.amount) })).filter((x) => x.amount != null && x.amount !== 0),
    total: num(raw?.total), notes: text(raw?.notes, 300),
  };
}

const usd = (c) => `$${(Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayWord = (iso) => { const [y, m, d] = String(iso).split('-').map(Number); return y ? `${MON[m - 1]} ${d}` : ''; };

/** What a draft is checked against, from the room's saved invoices and its items on file. */
export function billContext(room, today) {
  const file = (room?.seedInvoices || room?.invoices || []);
  const rows = room?.bills || [];
  const last = {};
  file.forEach((r) => { const p = r.p1 ?? r.p0; if (p > 0) last[norm(r.item)] = { price: p, unit: r.unit || null, date: r.d1 || null, vendor: r.vendor || null }; });
  [...rows].sort((a, b) => String(a.date).localeCompare(String(b.date))).forEach((r) => { last[norm(r.item)] = { price: r.unit_price, unit: r.unit || null, date: r.date, vendor: r.vendor || null, key: billKey(r) }; });
  return {
    today, last, rows,
    items: [...new Set([...file.map((r) => r.item), ...rows.map((r) => r.item)].filter(Boolean))],
    vendors: [...new Set([...file.map((r) => r.vendor), ...rows.map((r) => r.vendor)].filter((v) => v && v !== 'Unknown vendor'))],
    saved: new Map(rows.map((r) => [billKey(r), r.date])),
  };
}

/**
 * Everything worth a person's eye on one draft, and nothing else.
 *   stop  it cannot be saved until this is filled in
 *   look  it can, but something does not add up or is not certain
 *   note  good to know (a price that moved)
 * `clean` means one tap is enough: it reads whole, adds up to the printed
 * total, and every item is one already known or plainly new.
 * @param {any} d a draft @param {ReturnType<typeof billContext>} ctx
 */
export function checkBill(d, ctx) {
  const flags = [];
  const add = (level, say, at = {}) => flags.push({ level, say, ...at });
  if (d.credit) add('stop', 'This is a credit, not a bill. Mark it as credited under Short deliveries instead, so it never counts as something you bought.');
  if (!d.vendor) add('stop', 'Who is it from?', { field: 'vendor' });
  if (!d.date) add('stop', 'What date is on it?', { field: 'date' });
  else if (ctx.today && ms(d.date) > ms(ctx.today) + 7 * DAY) add('look', 'This date is more than a week ahead.', { field: 'date' });
  else if (ctx.today && ms(d.date) < ms(ctx.today) - 180 * DAY) add('look', 'This date is over six months ago.', { field: 'date' });
  if (!d.lines.length) add('stop', 'Add at least one item.', { field: 'lines' });
  let linesCents = 0, moreCents = 0;
  d.lines.forEach((l, line) => {
    const miss = [!l.item && 'the item', !(l.qty > 0) && 'how many', !(l.price > 0) && 'the price'].filter(Boolean);
    if (miss.length) {
      add('stop', l.qty < 0 || l.price < 0 ? 'A return or credit line can’t be saved as something you bought. Remove it.' : `Missing ${miss.join(' and ')}.`, { line });
      if (l.amount != null) linesCents += cents(l.amount);
      return;
    }
    const own = cents(l.qty * l.price);
    // The printed amount is what was billed; a cent or two apart is rounding.
    if (l.amount != null && Math.abs(cents(l.amount) - own) > Math.max(2, Math.round(l.qty / 2))) add('look', `${l.qty} × ${usd(cents(l.price))} is ${usd(own)}, but the invoice says ${usd(cents(l.amount))}.`, { line, math: true });
    linesCents += own;
    if (l.unsure) add('look', l.unsure, { line });
    const like = l.settled ? null : likelyItem(l.printed || l.item, ctx.items);
    if (like && key(like) !== key(l.item)) add('look', `Is this your ${like}?`, { line, like });
    const was = ctx.last[norm(l.item)];
    if (was && was.key !== billKey({ vendor: d.vendor, invoice: d.invoice || NO_NUMBER, date: d.date }) && was.price > 0 && (!was.vendor || firm(was.vendor) === firm(d.vendor))) {
      const when = was.date && was.date !== d.date ? ` since ${dayWord(was.date)}` : '';
      if (was.unit && l.unit && norm(was.unit) !== norm(l.unit)) add('note', `Billed by the ${l.unit} here and by the ${was.unit} before, so the two prices are kept apart.`, { line });
      else {
        const pct = (l.price / was.price - 1) * 100;
        const word = `${pct > 0 ? 'Up' : 'Down'} ${Math.abs(pct) < 10 ? Math.abs(pct).toFixed(1) : Math.round(Math.abs(pct))}%${when}, from ${usd(cents(was.price))}`;
        if (Math.abs(pct) >= ODD_PCT) add('look', `${word}. Is it the same pack size?`, { line, pct });
        else if (Math.abs(pct) >= MOVE_PCT) { const diff = own - cents(l.qty * was.price); moreCents += diff; add('note', `${word}. That is ${usd(diff)} ${diff > 0 ? 'more' : 'less'} on this invoice.`, { line, pct, diffCents: diff }); }
      }
    }
  });
  const extrasCents = d.extras.reduce((s, x) => s + cents(x.amount), 0);
  const sumCents = linesCents + extrasCents;
  const apart = d.total == null ? null : cents(d.total) - sumCents;
  if (d.lines.length && d.total == null) add('look', 'No total to check against. Type the total printed on the invoice.', { field: 'total' });
  else if (apart != null && Math.abs(apart) > Math.max(2, d.lines.length)) add('look', `The items and fees come to ${usd(sumCents)}, but the invoice says ${usd(cents(d.total))}: ${usd(apart)} ${apart > 0 ? 'missing' : 'too much'}. Check for a missed line, tax or fee.`, { field: 'total' });
  const k = billKey({ vendor: d.vendor, invoice: d.invoice || NO_NUMBER, date: d.date });
  const twin = d.vendor && d.date && ctx.saved.has(k);
  if (twin && k !== d.editing) add('look', 'You already have this invoice. Saving it again replaces the first copy, so it is never counted twice.', { field: 'invoice', twin: true });
  else if (!d.invoice && d.vendor && d.date) add('note', 'No invoice number on it, so it is filed under its date.', { field: 'invoice' });
  const n = (level) => flags.filter((f) => f.level === level).length;
  return { flags, linesCents, extrasCents, sumCents, apartCents: apart, moreCents, addsUp: apart != null && Math.abs(apart) <= Math.max(2, d.lines.length), stops: n('stop'), looks: n('look'), clean: !n('stop') && !n('look') };
}

/** A checked draft as `invoices` rows. The same item at the same price twice on one invoice is one line. */
export function billRows(d) {
  const by = new Map();
  const fees = d.extras.length ? Math.round(d.extras.reduce((s, x) => s + x.amount, 0) * 100) / 100 : null;
  for (const l of d.lines) {
    const k = `${norm(l.item)}|${norm(l.unit)}|${l.price}`;
    const had = by.get(k);
    if (had) { had.qty = Math.round((had.qty + l.qty) * 1000) / 1000; continue; }
    by.set(k, { item: l.item.slice(0, 60), vendor: d.vendor, ...(l.unit ? { unit: l.unit } : {}), unit_price: l.price, qty: l.qty, date: d.date, invoice: d.invoice || NO_NUMBER, ...(d.total != null && d.total >= 0 ? { invoice_total: d.total } : {}), ...(fees != null && fees > 0 ? { fees } : {}) });
  }
  return [...by.values()];
}

/** A saved invoice back as a draft, to fix it. */
export function billToDraft(b, extras = null) {
  return {
    vendor: b.vendor, vendorPrinted: b.vendor, invoice: b.invoice === NO_NUMBER ? '' : b.invoice, date: b.date, credit: false, editing: b.key,
    lines: b.lines.map((l) => ({ printed: l.item, item: l.item, unit: l.unit || '', qty: l.qty, price: l.price, amount: null, settled: true })),
    extras: extras?.length ? extras : b.feesCents ? [{ name: 'Tax and fees', amount: b.feesCents / 100 }] : [], total: b.printed, notes: '',
  };
}

/** Rows of a supplier's own export (already under our column names) as one raw invoice each. Lines with no invoice number are handed back. */
export function rowsToBills(rows) {
  const by = new Map(), loose = [];
  for (const r of rows) {
    if (!isBillRow(r) || !r.vendor) { loose.push(r); continue; }
    const k = billKey(r);
    if (!by.has(k)) by.set(k, { vendor: r.vendor, invoice: r.invoice, date: r.date, lines: [], extras: num(r.fees) ? [{ name: 'Tax and fees', amount: r.fees }] : [], total: r.invoice_total ?? null });
    by.get(k).lines.push({ item: r.item, unit: r.unit, qty: r.qty, price: r.unit_price });
  }
  return { bills: [...by.values()], loose };
}

/* ------------------------------------------------------------------ the sample */
const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; };

/**
 * The sample restaurant's supplier lines as the eight weekly invoices they
 * stand for: four at the earlier price, four at today's, and the quantities
 * add up to the line's own, so the book and Supplier prices show the same
 * money (tests/bills.test.js). Never for a room on its own data.
 */
export function sampleBills(room, end) {
  if (!room || room.ownBase || !end) return [];
  const out = [];
  const vendors = [...new Set((room.seedInvoices || room.invoices || []).filter((r) => !r.added).map((r) => r.vendor))];
  for (const vendor of vendors) {
    const h = hash(vendor), off = h % 6, tag = vendor.split(/\s+/).map((w) => w[0]).join('').replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 3), start = 2000 + (h % 6000);
    for (const r of (room.seedInvoices || room.invoices).filter((x) => x.vendor === vendor && !x.added)) {
      [[r.q1, r.p1, 0], [r.q0, r.p0, 4]].forEach(([q, p, shift]) => {
        const step = Number.isInteger(q) ? 1 : 0.1;
        const part = Math.floor(q / 4 / step) * step;
        let rest = q;
        for (let w = 0; w < 4; w++) {
          const take = Math.round((w === 0 ? rest - part * 3 : part) * 1000) / 1000;
          if (!(take > 0)) continue;
          if (w === 0) rest = part * 3;
          const wk = w + shift;
          out.push({ item: r.item, vendor, unit: r.unit, unit_price: p, qty: take, date: back(end, wk * 7 + off), invoice: `${tag}-${start + (7 - wk) * 13}`, sample: true });
        }
      });
    }
  }
  return out;
}

/** An invoice to try the check with, made from the sample's own supplier lines: one name shortened the way suppliers print it, one price up. */
export function tryDraft(room, today) {
  const file = (room?.seedInvoices || room?.invoices || []).filter((r) => !r.added && r.p1 > 0);
  const count = {};
  file.forEach((r) => { count[r.vendor] = (count[r.vendor] || 0) + 1; });
  const vendor = Object.keys(count).sort((a, b) => count[b] - count[a] || a.localeCompare(b))[0];
  if (!vendor) return null;
  const pick = file.filter((r) => r.vendor === vendor).slice(0, 5);
  const lines = pick.map((r, i) => {
    const price = i === 0 ? Math.round(r.p1 * 1.06 * 100) / 100 : r.p1;
    const qty = Math.max(1, Math.round(r.q1 / 8));
    const printed = (i === 1 ? r.item.split(/[\s,]+/).map((w, j) => (j ? bones(w.toLowerCase()) : w)).join(' ') : r.item).toUpperCase();
    return { printed, item: undefined, unit: r.unit, qty, price, amount: Math.round(qty * price * 100) / 100 };
  });
  const fee = 9.5;
  const total = Math.round((lines.reduce((s, l) => s + l.amount, 0) + fee) * 100) / 100;
  return { vendor: `${vendor}`.toUpperCase(), invoice: `T-${1000 + (hash(vendor) % 9000)}`, date: today, lines, extras: [{ name: 'Fuel surcharge', amount: fee }], total };
}

/** The code Gmail emails to a new forwarding address, or null when this is not that email. */
export function gmailCode({ from, subject, text: body }) {
  if (!/(^|<|\s)forwarding-noreply@google\.com>?$/i.test(String(from || '').trim())) return null;
  return (`${subject || ''}\n${body || ''}`.match(/\b\d{8,10}\b/) || [])[0] ?? null;
}
