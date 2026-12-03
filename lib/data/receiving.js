/* ================================================================ receiving
 * The delivery check: what each invoice billed against what actually came
 * through the door. Pure, in cents, so the page, Sous and the tests read the
 * same figures.
 *
 * A line is short when less arrived than was billed (cases missing, or a
 * catch-weight item that weighed light). What is owed back is the short
 * quantity × the invoice's own unit price, to the cent. Nothing here is a
 * guess: every figure is on record from the invoice and the count at the
 * door, so it is Observed and never added to savings or exposure.
 *
 * A credit's progress (asked, credited, not owed) is a person's decision,
 * saved under the `receiving.credits` action key and applied by creditBook().
 */

const r3 = (n) => Math.round(n * 1000) / 1000;
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const slug = (s, n) => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, n) || 'x';

/** Cents to "$1,234.56". */
export const dollars = (c) => `${c < 0 ? '-' : ''}$${(Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** One invoice as delivered: its supplier, number and delivery date. Fits the action key's 120-character ids. */
export const creditKey = (vendor, invoice, date) => `${slug(vendor, 40)}|${slug(invoice, 30)}|${date}`;
/** The same invoice number from the same supplier on two dates. */
export const dupKey = (vendor, invoice) => `dup|${slug(vendor, 40)}|${slug(invoice, 30)}`;

/** States a person can set on a short invoice, and on a repeated invoice number. */
export const CREDIT_STATES = ['asked', 'received', 'dropped'];

/**
 * @param {{ date: string, invoice: string, vendor: string, item: string, unit?: string, billed: number, received: number, price: number }[]} deliveries
 */
export function receivingStats(deliveries = []) {
  const lines = deliveries
    .filter((r) => r && r.date && r.invoice && r.vendor && r.item && Number.isFinite(+r.billed) && Number.isFinite(+r.received) && Number.isFinite(+r.price))
    .map((r) => {
      const billed = +r.billed, received = +r.received, price = +r.price;
      const short = r3(Math.max(0, billed - received));
      return {
        ...r, billed, received, price, unit: r.unit || 'each',
        short,
        extra: r3(Math.max(0, received - billed)),
        billedCents: Math.round(billed * price * 100),
        owedCents: Math.round(short * price * 100),
      };
    });

  const byInvoice = new Map();
  for (const l of lines) {
    const key = creditKey(l.vendor, l.invoice, l.date);
    if (!byInvoice.has(key)) byInvoice.set(key, { key, vendor: l.vendor, invoice: String(l.invoice), date: l.date, lines: [] });
    byInvoice.get(key).lines.push(l);
  }
  const invoices = [...byInvoice.values()].map((inv) => {
    const short = inv.lines.filter((l) => l.owedCents > 0);
    return {
      ...inv,
      billedCents: inv.lines.reduce((s, l) => s + l.billedCents, 0),
      owedCents: short.reduce((s, l) => s + l.owedCents, 0),
      shortLines: short,
      extraLines: inv.lines.filter((l) => l.extra > 0),
    };
  }).sort((a, b) => b.date.localeCompare(a.date) || a.vendor.localeCompare(b.vendor));

  /* The same invoice number from the same supplier on more than one date. */
  const byNumber = new Map();
  for (const inv of invoices) {
    const k = dupKey(inv.vendor, inv.invoice);
    if (!byNumber.has(k)) byNumber.set(k, []);
    byNumber.get(k).push(inv);
  }
  const duplicates = [...byNumber.entries()]
    .filter(([, list]) => new Set(list.map((i) => i.date)).size > 1)
    .map(([key, list]) => {
      const dated = [...list].sort((a, b) => a.date.localeCompare(b.date));
      return { key, vendor: dated[0].vendor, invoice: dated[0].invoice, dates: dated.map((i) => i.date), billedCents: dated.slice(1).reduce((s, i) => s + i.billedCents, 0) };
    });

  const short = invoices.filter((i) => i.owedCents > 0);
  const dates = lines.map((l) => l.date).sort();
  return {
    lines, invoices, short, duplicates,
    owedCents: short.reduce((s, i) => s + i.owedCents, 0),
    billedCents: invoices.reduce((s, i) => s + i.billedCents, 0),
    shortLineCount: lines.filter((l) => l.owedCents > 0).length,
    matched: invoices.filter((i) => !i.shortLines.length).length,
    from: dates[0] || null,
    to: dates[dates.length - 1] || null,
  };
}

/**
 * Where each credit stands, from what people marked. A credit marked received
 * counts what the supplier actually gave (the amount typed, or the full amount
 * owed when none was typed). Every short invoice is in exactly one state.
 * @param {ReturnType<typeof receivingStats>} recv
 * @param {Record<string, { state: string, at?: string, cents?: number }> | null | undefined} credits
 */
export function creditBook(recv, credits) {
  const marks = credits || {};
  const items = recv.short.map((inv) => {
    const m = marks[inv.key];
    const state = m && CREDIT_STATES.includes(m.state) ? m.state : 'open';
    const creditedCents = state === 'received' ? Math.max(0, Math.round(m.cents ?? inv.owedCents)) : 0;
    return { ...inv, state, at: m?.at || null, creditedCents };
  });
  const sum = (st, f = (i) => i.owedCents) => items.filter((i) => i.state === st).reduce((s, i) => s + f(i), 0);
  const dups = recv.duplicates.map((d) => ({ ...d, state: marks[d.key]?.state === 'dropped' ? 'checked' : 'open' }));
  return {
    items,
    dups,
    openCents: sum('open'),
    askedCents: sum('asked'),
    creditedCents: sum('received', (i) => i.creditedCents),
    droppedCents: sum('dropped'),
    /* Asked for and not yet credited, or not yet asked. */
    outstandingCents: sum('open') + sum('asked'),
    open: items.filter((i) => i.state === 'open').length,
    asked: items.filter((i) => i.state === 'asked').length,
    credited: items.filter((i) => i.state === 'received').length,
    dupsOpen: dups.filter((d) => d.state === 'open').length,
  };
}

const qty = (n) => String(r3(n));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Oct 20" from 2026-10-20; with the year for anything sent to a supplier. */
export const deliveryDay = (iso, { year = false } = {}) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}${year ? `, ${y}` : ''}`;
};
const dayText = (iso) => deliveryDay(iso, { year: true });

/** The credit request for one short invoice, written from its own lines. The person sends it. */
export function creditRequest(inv, { room = 'our restaurant', from = 'Purchasing' } = {}) {
  const lines = inv.shortLines.map((l) => `- ${l.item}: billed ${qty(l.billed)} ${l.unit}, received ${qty(l.received)} ${l.unit}. Short ${qty(l.short)} ${l.unit} at ${dollars(Math.round(l.price * 100))} = ${dollars(l.owedCents)}`);
  return {
    vendor: inv.vendor,
    subject: `Credit for short delivery: invoice ${inv.invoice} (${dayText(inv.date)})`,
    body: `Hi ${inv.vendor} team,\n\nOur delivery to ${room} on ${dayText(inv.date)}, invoice ${inv.invoice}, came in short. We checked it in at the door:\n\n${lines.join('\n')}\n\nTotal credit due: ${dollars(inv.owedCents)}.\n\nPlease send a credit memo for this amount or take it off our next invoice.\n\nThanks,\n${from}, ${room}`,
  };
}
