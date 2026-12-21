import { safeCell } from './csv.js';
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

/**
 * When the subscription starts. 'first-data': no charge for a month that
 * ended before the group's first data arrived, and that first month charges
 * only the days from then on (Ramidu's decision, 2026-12-08). 'signup' would
 * charge every month in full.
 */
export const SUBSCRIPTION_FROM = 'first-data';

/**
 * The shadow month (Ramidu, 2026-12-10): the first SHADOW_DAYS days from the
 * group's first data cost nothing. Coversight predicts and scores itself in
 * that time (Covercast's calls kept and scored each night, what it would have
 * saved on past days), so its record is on file before anyone pays. No
 * subscription day and no fee day falls inside it.
 */
export const SHADOW_DAYS = 30;

/**
 * Where a group stands in its shadow month. `dataFrom` is the UTC day its first
 * data arrived (null: none yet), `today` a UTC day number.
 * @returns {{ status: 'waiting'|'active'|'over', day: number, of: number, daysLeft: number, endsDay: number|null }}
 */
export function shadowMonth(dataFrom, today) {
  if (dataFrom == null || !Number.isFinite(dataFrom)) return { status: 'waiting', day: 0, of: SHADOW_DAYS, daysLeft: SHADOW_DAYS, endsDay: null };
  const endsDay = dataFrom + SHADOW_DAYS;
  const day = Math.max(1, Math.min(SHADOW_DAYS, today - dataFrom + 1));
  return today >= endsDay ? { status: 'over', day: SHADOW_DAYS, of: SHADOW_DAYS, daysLeft: 0, endsDay } : { status: 'active', day, of: SHADOW_DAYS, daysLeft: endsDay - today, endsDay };
}

const DAY = 864e5;
const dayOf = (d) => Math.floor(new Date(d).getTime() / DAY); // UTC day number
const monthBounds = (period) => {
  const [y, m] = period.split('-').map(Number);
  const start = Date.UTC(y, m - 1, 1) / DAY;
  const end = Date.UTC(y, m, 1) / DAY; // exclusive
  return { start, end, days: end - start };
};

/**
 * One P&L year of credit (Ramidu, 2026-12-19: "everything should be for the
 * yearly P&L cycle"). A verified saving counts as new value, on the ledger,
 * the bill and the verified record, for CREDIT_DAYS from the day after it
 * verified. After that it is the restaurant's new normal: still re-checked
 * every week and shown as kept (keptBetween), never counted as new and never
 * billed again. So a year-1 fix is not year-3 value.
 */
export const CREDIT_DAYS = 365;
/** The first UTC day a window no longer counts as new value (exclusive end of its credit year), or null before it verified. */
export const creditEndDay = (w) => (w?.closedAt ? dayOf(w.closedAt) + 1 + CREDIT_DAYS : null);

/**
 * Booked cents a window accrued between two UTC days [fromDay, toDay): the
 * ledger's day/week/month/quarter/year are all this, over different spans.
 * Only inside the window's credit year.
 */
export function bookedBetween(w, fromDay, toDay) {
  if (!w.closedAt) return { days: 0, cents: 0 };
  const from = Math.max(fromDay, dayOf(w.closedAt) + 1);
  const to = Math.min(toDay, creditEndDay(w), w.reversedAt ? dayOf(w.reversedAt) : toDay);
  const days = Math.max(0, to - from - pausedDays(w, from, to));
  const weekly = w.status === 'reversed' ? (w.bookedCentsBeforeReversal ?? 0) : (w.bookedCents ?? 0);
  return { days, cents: Math.round((weekly / 7) * days) };
}

/**
 * Kept savings between two UTC days [fromDay, toDay): a result past its credit
 * year that is still verified and not paused, at its booked weekly rate. Shown
 * as what earlier fixes keep saving; never new value, never on a bill.
 */
export function keptBetween(w, fromDay, toDay) {
  if (!w?.closedAt || w.status !== 'verified') return { days: 0, cents: 0 };
  const from = Math.max(fromDay, creditEndDay(w));
  const to = toDay;
  const days = Math.max(0, to - from - pausedDays(w, from, to));
  return { days, cents: Math.round(((w.bookedCents ?? 0) / 7) * days) };
}

/**
 * Days in [from, to) a verified result accrued nothing because a guardrail it
 * needs had no reading, or the saving slipped back (server/proof.ts runReverify writes `accrualPauses` on
 * the window's guard: { from, to } UTC days, `to` null while still paused).
 * The result stands; new savings wait until the evidence is back.
 */
export function pausedDays(w, from, to) {
  const pauses = w?.accrualPauses ?? w?.guard?.accrualPauses ?? [];
  let n = 0;
  for (const p of Array.isArray(pauses) ? pauses : []) {
    const a = Math.max(from, Number(p?.from)), z = Math.min(to, p?.to == null ? to : Number(p.to));
    if (Number.isFinite(a) && Number.isFinite(z) && z > a) n += z - a;
  }
  return Math.min(n, Math.max(0, to - from));
}

/**
 * The three amounts a ledger shows for one span, never added into one
 * "savings" figure (the audit's fixture: $220 accrued, $60 billed):
 *  - operational: every verified result's daily accrual, before/after-only included;
 *  - excluded: the part that can never reach a fee (before/after only, decision D3);
 *  - billable: what is left, which a month's invoice then caps at the books (reconcileLine).
 * Pure, whole cents; the invoice is built from the same split (buildInvoice).
 */
export function ledgerSplit(windows, fromDay, toDay) {
  let operational = 0, excluded = 0;
  const rows = [];
  for (const w of windows || []) {
    const b = bookedBetween(w, fromDay, toDay);
    if (!b.cents) continue;
    operational += b.cents;
    const ok = billable(w);
    if (!ok) excluded += b.cents;
    rows.push({ id: w.id, title: w.title, days: b.days, cents: b.cents, billable: ok });
  }
  return { operationalCents: operational, excludedCents: excluded, billableCents: operational - excluded, rows };
}
export const utcDay = dayOf;

/** Days in [from, to) a window was verified within the month, and their booked cents. `untilDay` (exclusive) stops a month still under way at today; `paidFrom` is the first day after the shadow month. */
export function accrual(w, period, untilDay = Infinity, paidFrom = -Infinity) {
  const { start, end: monthEnd } = monthBounds(period);
  const end = Math.min(monthEnd, untilDay);
  if (!w.closedAt || w.bookedCents == null) return { days: 0, cents: 0, from: null, to: null };
  // Accrues from the day after it verified, and never inside the shadow month (paidFrom).
  const from = Math.max(start, dayOf(w.closedAt) + 1, paidFrom);
  // Never past its credit year (CREDIT_DAYS): after that it is kept, not new, and not billed.
  const to = Math.min(end, creditEndDay(w), w.reversedAt ? dayOf(w.reversedAt) : end);
  const days = Math.max(0, to - from - pausedDays(w, from, to));
  const weekly = w.status === 'reversed' ? (w.bookedCentsBeforeReversal ?? 0) : w.bookedCents;
  return { days, cents: Math.round((weekly / 7) * days), from: days ? from : null, to: days ? to : null };
}

/**
 * Whether a verified result may reach an invoice. Founder's decision D3
 * (2026-12-01): a result measured before/after only, with no comparison, is
 * shown and never billed. A result measured against a comparison accrues:
 * a matched one (difference-in-differences), the guests who came (guest-adjusted,
 * lib/data/readers.js guestFit) or the room's own Off days picked ahead of time
 * (the alternating-day test, lib/data/switchback.js). Ramidu, 2026-12-10: all
 * three bill, so labor, overtime, giveaways and turns can be proven and billed.
 */
/**
 * The weekly amount a reversed result had booked before it was reversed (its row now holds 0): its cautious end,
 * less what an earlier test in the same weeks already held of the same money (lib/data/count-once.js). One rule for
 * the ledger, the bill, Locations, This week and the brain.
 */
export function beforeReversal(w) {
  const low = Math.max(0, w?.lowCents ?? 0);
  const once = w?.guard?.countedOnce;
  return once ? Math.max(0, Math.min(low, once.measuredCents ?? low) - (once.heldCents ?? 0)) : low;
}

export const BILLABLE_METHODS = Object.freeze(['diff_in_diff', 'guest_adjusted', 'switchback']);
export const billable = (w) => BILLABLE_METHODS.includes(w?.method);

/** Is a verified result accruing nothing right now (an open pause: a check with no reading, a slip, fewer guests)? */
export const pausedNow = (w) => (w?.guard?.accrualPauses ?? w?.accrualPauses ?? []).some?.((p) => p.to == null) === true;
/**
 * Cents a week a result is proven to be saving now: Proof's own rule, read by every page that says "saved every
 * week" (Home, Last week, Lever Check, Scoreboard). Nothing while it is paused, and nothing for a result measured
 * with no comparison: that one moved, it is not proven.
 */
export const provenNow = (w) => (w?.status === 'verified' && !pausedNow(w) && (w.method == null || billable(w)) ? w.bookedCents || 0 : 0);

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
 * Days of a month the subscription covers. `dataFrom` is the UTC day the
 * group's first data arrived (null: none yet; undefined: not asked, the full
 * month). Under 'first-data' a month before it is not charged, and charging
 * starts once the shadow month (SHADOW_DAYS from the first data) is over.
 * `shadow` counts this month's days inside the shadow month.
 */
export function subscriptionDays(period, dataFrom, from = SUBSCRIPTION_FROM) {
  const { start, end, days } = monthBounds(period);
  if (from !== 'first-data' || dataFrom === undefined) return { days, of: days };
  if (dataFrom === null) return { days: 0, of: days, shadow: 0 };
  // The shadow month is free: charged days start SHADOW_DAYS after the first data.
  const paidFrom = dataFrom + SHADOW_DAYS;
  const shadow = Math.max(0, Math.min(end, paidFrom) - Math.max(start, dataFrom));
  return { days: Math.max(0, end - Math.max(start, paidFrom)), of: days, shadow };
}

/**
 * What the accountant's books show for one test in one month caps what that
 * test contributes: reconciled is the lesser of our lower bound and the books,
 * never more. No figure entered: it stays at the lower bound, marked as not
 * yet reconciled (the package can't be approved until every line has one).
 */
export function reconcileLine(cents, books) {
  if (books == null || !Number.isFinite(books)) return { cents, opCents: cents, booksCents: null, capped: false };
  const b = Math.max(0, Math.round(books));
  return { cents: Math.min(cents, b), opCents: cents, booksCents: b, capped: b < cents };
}

/**
 * What the books support, line by line, from the invoice's own lines (a draft's, or a final invoice's frozen ones).
 * A line with no books figure (null) is Awaiting books: its amount is provisional and is never called reconciled.
 * A line with a books figure, $0 included, was checked: the books support `cents` of it and not the rest.
 *   eligibleCents            every line's own lower bound (what could reach a fee)
 *   pendingBooksCents        the lower bound of the lines still awaiting books; pendingLines counts them
 *   confirmedReconciledCents what the books support on the lines checked; checkedLines counts them
 *   unsupportedByBooksCents  on the lines checked, the part the books do not support
 * The three last ones add up to eligibleCents. Approval is a separate state, never read from these.
 * @param {{ opCents?: number, booksCents?: number|null, cents: number }[]} [accruals]
 */
export function booksSplit(accruals = []) {
  let pending = 0, pendingLines = 0, confirmed = 0, unsupported = 0, checkedLines = 0;
  for (const a of accruals || []) {
    const op = a.opCents ?? a.cents;
    if (a.booksCents == null) { pending += op; pendingLines += 1; continue; }
    confirmed += a.cents; unsupported += op - a.cents; checkedLines += 1;
  }
  return { eligibleCents: pending + confirmed + unsupported, pendingBooksCents: pending, pendingLines, confirmedReconciledCents: confirmed, unsupportedByBooksCents: unsupported, checkedLines };
}

/**
 * @param {{ period: string, rooms: number, pricing?: { perRoomMonthlyCents: number, feePct: number },
 *   windows: { id: string, title: string, roomId: string, status: string, method?: string|null, bookedCents: number, bookedCentsBeforeReversal?: number, closedAt?: string|Date, reversedAt?: string|Date|null }[],
 *   billed?: { windowId: string, period: string, from?: number, to: number, days?: number, cents: number, feePct?: number }[],
 *   credited?: { windowId: string, sourcePeriod: string|null, cents: number }[],
 *   books?: Record<string, number>, dataFrom?: number|null, untilDay?: number }} input
 *   untilDay: the first UTC day not counted (a month still under way is shown so far, never ahead of today);
 *   books: what the accountant entered from the books for this month, by test id (reconcileLine);
 *   dataFrom: the UTC day the group's first data arrived, null for none yet (subscriptionDays);
 *   billed: accruals on earlier finalized invoices, each with the fee rate that invoice charged;
 *   credited: credits earlier finalized invoices already returned (positive cents), by test and source month.
 *   A credit is what is owed back less what was already returned for the same test and month, so
 *   replaying a reversal returns nothing more, and a reversal date moved earlier returns only the difference.
 */
export function buildInvoice({ period, rooms, pricing = DEFAULT_PRICING, windows, billed = [], credited = [], books = {}, dataFrom = undefined, untilDay = Infinity }) {
  if (!isPeriod(period)) throw new Error(`bad period ${period}`);
  const lines = [];
  const span = subscriptionDays(period, dataFrom);
  const full = rooms * pricing.perRoomMonthlyCents;
  const sub = span.days === span.of ? full : Math.round((full * span.days) / span.of);
  const base = `Subscription, ${rooms} room${rooms === 1 ? '' : 's'} × $${(pricing.perRoomMonthlyCents / 100).toFixed(2)}`;
  const label = span.days === span.of ? base
    : dataFrom === null ? `${base}, starts after your free shadow month`
      : span.days === 0 ? `${base}, free: shadow month (${span.shadow} day${span.shadow === 1 ? '' : 's'} this month)`
        : span.shadow ? `${base}, ${span.days} of ${span.of} days (after your free shadow month)` : `${base}, ${span.days} of ${span.of} days`;
  lines.push({ kind: 'subscription', label, cents: sub });
  const paidFrom = Number.isFinite(dataFrom) ? dataFrom + SHADOW_DAYS : -Infinity;
  const accruals = [];
  const shownOnly = []; // verified this month, measured before/after only: on Proof, not on the bill
  for (const w of windows) {
    const a = accrual(w, period, untilDay, paidFrom);
    if (a.days > 0 && a.cents > 0 && !billable(w)) { shownOnly.push({ windowId: w.id, title: w.title, roomId: w.roomId, days: a.days, cents: a.cents }); continue; }
    if (a.days > 0 && a.cents > 0) {
      const r = reconcileLine(a.cents, books?.[w.id]);
      accruals.push({ windowId: w.id, title: w.title, roomId: w.roomId, period, days: a.days, from: a.from, to: a.to, cents: r.cents, opCents: r.opCents, booksCents: r.booksCents, feePct: pricing.feePct });
    }
  }
  // `reconciled` is what the fee is worked out on. While a line awaits books it carries that line's lower bound,
  // provisionally (the approval gate refuses the package until every line has a books figure), and the fee line says so.
  const reconciled = accruals.reduce((s, a) => s + a.cents, 0);
  const split = booksSplit(accruals);
  const fee = Math.round((reconciled * pricing.feePct) / 100);
  const usd = (c) => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  lines.push({ kind: 'fee', label: split.pendingLines
    ? `Performance fee, ${pricing.feePct}% × $${usd(reconciled)}, provisional: $${usd(split.pendingBooksCents)} awaiting books`
    : `Performance fee, ${pricing.feePct}% × $${usd(reconciled)} reconciled`, cents: fee });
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
  const operational = accruals.reduce((s, a) => s + (a.opCents ?? a.cents), 0) + shownOnly.reduce((s, a) => s + a.cents, 0);
  const ledger = { operationalCents: operational, excludedCents: shownOnly.reduce((s, a) => s + a.cents, 0), overBooksCents: split.unsupportedByBooksCents, reconciledCents: reconciled, ...split };
  return { period, lines, accruals, shownOnly, ledger, subscriptionDays: span, unreconciled: split.pendingLines, pendingLines: split.pendingLines, pendingBooksCents: split.pendingBooksCents, confirmedReconciledCents: split.confirmedReconciledCents, unsupportedByBooksCents: split.unsupportedByBooksCents, reconciledCents: reconciled, feeCents: fee, creditCents: credits.reduce((s, c) => s - c.cents, 0), totalCents: total, keptCents: reconciled - total };
}

/**
 * One month's package, line by line, as a comparable string: every invoice line
 * (kind, label, cents) and every saving behind the fee (test, days, our lower
 * bound, the books, reconciled). An approval stores the package it saw; the
 * invoice finalizes only when today's package reads the same, so a correction
 * that moves two lines by equal and opposite amounts (same total) still needs
 * a fresh approval.
 * @param {{ lines?: { label: string, cents: number }[], accruals?: { windowId: string, days: number, opCents?: number, booksCents?: number|null, cents: number }[] }} [pkg]
 */
export function packageKey({ lines = [], accruals = [] } = {}) {
  const ls = lines.map((l) => [l.label, l.cents]);
  const as = accruals.map((a) => [a.windowId, a.days, a.opCents ?? a.cents, a.booksCents ?? null, a.cents]).sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  return JSON.stringify({ ls, as });
}

/** The number printed on a hand-sent invoice: the month and the start of the group id. Stable, so a reprint carries the same number. */
export const invoiceNumber = (orgId, period) => `CV-${String(period).replace('-', '')}-${String(orgId).replace(/-/g, '').slice(0, 8).toUpperCase()}`;

/** One invoice as CSV (header first), to attach to a hand-sent invoice. Cents become dollars with two places. */
export function invoiceCsv(inv, { group = '', number = '' } = {}) {
  const rows = [['Invoice', 'Group', 'Month', 'Status', 'Line', 'Amount (USD)'],
    ...inv.lines.map((l) => [number, group, inv.period, inv.status, l.label, (l.cents / 100).toFixed(2)]),
    [number, group, inv.period, inv.status, 'Total', (inv.totalCents / 100).toFixed(2)]];
  return rows.map((r) => r.map(safeCell).join(',')).join('\n');
}

/**
 * The month's package as CSV: one line per accrual, the invoice lines, then who approved it.
 * Every cell goes through safeCell, so a test title or a name typed as a formula opens as text.
 * @param {{ period: string, accruals: any[], lines?: any[], approvedBy: string, accountOf: (a: any) => string }} p
 */
export function packageCsv({ period, accruals, lines = [], approvedBy, accountOf }) {
  // A line awaiting books has no reconciled figure: its cell says so, and its lower bound is in the Awaiting books column.
  const t = booksSplit(accruals);
  const d = (c) => (c / 100).toFixed(2);
  const rows = [['Period', 'Test', 'Room', 'Account', 'Days', 'Our lower bound', 'Your books', 'Books status', 'Awaiting books', 'Reconciled', 'Not supported by books'],
    ...accruals.map((a) => {
      const op = a.opCents ?? a.cents;
      return a.booksCents == null
        ? [period, a.title, a.roomId, accountOf(a) ?? '', a.days, d(op), '', 'Awaiting books', d(op), '', '']
        : [period, a.title, a.roomId, accountOf(a) ?? '', a.days, d(op), d(a.booksCents), 'Checked', '', d(a.cents), d(op - a.cents)];
    }),
    [period, 'Totals', '', '', '', d(t.eligibleCents), '', `${t.checkedLines} checked, ${t.pendingLines} awaiting`, d(t.pendingBooksCents), d(t.confirmedReconciledCents), d(t.unsupportedByBooksCents)],
    ...lines.map((l) => [period, l.label, '', '', '', '', '', '', '', d(l.cents), '']),
    [period, approvedBy, '', '', '', '', '', '', '', '', '']];
  return rows.map((r) => r.map(safeCell).join(',')).join('\n');
}
