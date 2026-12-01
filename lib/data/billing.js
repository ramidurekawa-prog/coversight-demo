/**
 * Invoices from proof. A month's bill is the subscription (per room) plus a
 * performance fee on reconciled savings: what verified tests booked (the lower
 * bound, never an estimate), accrued day by day while each one stayed
 * verified that month. A result reversed after it was billed comes back as a
 * credit for the days billed after the reversal.
 *
 * Pure JS, in whole cents; the server stores the result, screens show it.
 */

export const DEFAULT_PRICING = { perRoomMonthlyCents: 34900, feePct: 15 };

const DAY = 864e5;
const dayOf = (d) => Math.floor(new Date(d).getTime() / DAY); // UTC day number
const monthBounds = (period) => {
  const [y, m] = period.split('-').map(Number);
  const start = Date.UTC(y, m - 1, 1) / DAY;
  const end = Date.UTC(y, m, 1) / DAY; // exclusive
  return { start, end, days: end - start };
};

/**
 * Booked cents a window accrued between two UTC days [fromDay, toDay): the
 * ledger's day/week/month/quarter/year are all this, over different spans.
 */
export function bookedBetween(w, fromDay, toDay) {
  if (!w.closedAt) return { days: 0, cents: 0 };
  const from = Math.max(fromDay, dayOf(w.closedAt) + 1);
  const to = Math.min(toDay, w.reversedAt ? dayOf(w.reversedAt) : toDay);
  const days = Math.max(0, to - from);
  const weekly = w.status === 'reversed' ? (w.bookedCentsBeforeReversal ?? 0) : (w.bookedCents ?? 0);
  return { days, cents: Math.round((weekly / 7) * days) };
}
export const utcDay = dayOf;

/** Days in [from, to) a window was verified within the month, and their booked cents. */
export function accrual(w, period) {
  const { start, end } = monthBounds(period);
  if (!w.closedAt || w.bookedCents == null) return { days: 0, cents: 0, from: null, to: null };
  const from = Math.max(start, dayOf(w.closedAt) + 1); // accrues from the day after it verified
  const to = Math.min(end, w.reversedAt ? dayOf(w.reversedAt) : end);
  const days = Math.max(0, to - from);
  const weekly = w.status === 'reversed' ? (w.bookedCentsBeforeReversal ?? 0) : w.bookedCents;
  return { days, cents: Math.round((weekly / 7) * days), from: days ? from : null, to: days ? to : null };
}

/**
 * Whether a verified result may reach an invoice. Founder's decision D3
 * (2026-12-01): a result measured before/after only, with no comparison, is
 * shown and never billed. Only difference-in-differences accrues.
 */
export const billable = (w) => w?.method === 'diff_in_diff';

/** @param {unknown} p @returns {p is string} */
export const isPeriod = (p) => typeof p === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(p);
export const periodOf = (d) => new Date(d).toISOString().slice(0, 7);
export const previousPeriod = (d = new Date()) => { const x = new Date(d); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() - 1); return periodOf(x); };

/** The period a credit line returns fee for: its own field, or (lines written before that field) the month named in its label. */
export function creditSource(line) {
  if (line?.sourcePeriod) return line.sourcePeriod;
  const m = /of (\d{4}-(?:0[1-9]|1[0-2])) returned/.exec(line?.label || '');
  return m ? m[1] : null;
}

/**
 * Fee owed back on one billed accrual after its result was reversed: the fee
 * on the days billed after the reversal date, at the rate that month was
 * actually charged (never today's rate). Whole cents.
 */
export function creditDue(billed, reversedAt, fallbackFeePct) {
  const rev = dayOf(reversedAt);
  if (billed.to <= rev) return { overDays: 0, cents: 0, feePct: billed.feePct ?? fallbackFeePct };
  const overDays = Math.min(billed.to - rev, billed.to - (billed.from ?? billed.to));
  const perDay = billed.days ? billed.cents / billed.days : 0;
  const feePct = billed.feePct ?? fallbackFeePct;
  return { overDays, cents: Math.round((perDay * overDays * feePct) / 100), feePct };
}

/**
 * @param {{ period: string, rooms: number, pricing?: { perRoomMonthlyCents: number, feePct: number },
 *   windows: { id: string, title: string, roomId: string, status: string, method?: string|null, bookedCents: number, bookedCentsBeforeReversal?: number, closedAt?: string|Date, reversedAt?: string|Date|null }[],
 *   billed?: { windowId: string, period: string, from?: number, to: number, days?: number, cents: number, feePct?: number }[],
 *   credited?: { windowId: string, sourcePeriod: string|null, cents: number }[] }} input
 *   billed: accruals on earlier finalized invoices, each with the fee rate that invoice charged;
 *   credited: credits earlier finalized invoices already returned (positive cents), by test and source month.
 *   A credit is what is owed back less what was already returned for the same test and month, so
 *   replaying a reversal returns nothing more, and a reversal date moved earlier returns only the difference.
 */
export function buildInvoice({ period, rooms, pricing = DEFAULT_PRICING, windows, billed = [], credited = [] }) {
  if (!isPeriod(period)) throw new Error(`bad period ${period}`);
  const lines = [];
  const sub = rooms * pricing.perRoomMonthlyCents;
  lines.push({ kind: 'subscription', label: `Subscription, ${rooms} room${rooms === 1 ? '' : 's'} × $${(pricing.perRoomMonthlyCents / 100).toFixed(2)}`, cents: sub });
  const accruals = [];
  const shownOnly = []; // verified this month, measured before/after only: on Proof, not on the bill
  for (const w of windows) {
    const a = accrual(w, period);
    if (a.days > 0 && a.cents > 0 && !billable(w)) { shownOnly.push({ windowId: w.id, title: w.title, roomId: w.roomId, days: a.days, cents: a.cents }); continue; }
    if (a.days > 0 && a.cents > 0) accruals.push({ windowId: w.id, title: w.title, roomId: w.roomId, period, days: a.days, from: a.from, to: a.to, cents: a.cents, feePct: pricing.feePct });
  }
  const reconciled = accruals.reduce((s, a) => s + a.cents, 0);
  const fee = Math.round((reconciled * pricing.feePct) / 100);
  lines.push({ kind: 'fee', label: `Performance fee, ${pricing.feePct}% × $${(reconciled / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} reconciled`, cents: fee });
  // Credits: fee on days already billed after a result's reversal date, once per test and billed month.
  const returned = new Map();
  for (const c of credited) { const k = `${c.windowId}|${c.sourcePeriod ?? ''}`; returned.set(k, (returned.get(k) ?? 0) + Math.abs(c.cents)); }
  const credits = [];
  for (const b of billed) {
    if (b.period === period) continue; // this month's own accrual is recalculated above, never credited against itself
    const w = windows.find((x) => x.id === b.windowId);
    if (!w?.reversedAt) continue;
    const due = creditDue(b, w.reversedAt, pricing.feePct);
    const k = `${b.windowId}|${b.period}`;
    const already = returned.get(k) ?? 0;
    const cents = due.cents - already;
    returned.set(k, already + Math.max(0, cents));
    if (cents > 0) credits.push({ kind: 'credit', label: `Credit: ${w.title} reversed; fee on ${due.overDays} day${due.overDays === 1 ? '' : 's'} of ${b.period} returned`, cents: -cents, windowId: w.id, sourcePeriod: b.period, feePct: due.feePct, overDays: due.overDays });
  }
  lines.push(...credits);
  const total = lines.reduce((s, l) => s + l.cents, 0);
  return { period, lines, accruals, shownOnly, reconciledCents: reconciled, feeCents: fee, creditCents: credits.reduce((s, c) => s - c.cents, 0), totalCents: total, keptCents: reconciled - total };
}
