/**
 * The optional GM bonus: a share of one room's proven savings for a month,
 * suggested to the owner. It reads the same thing the invoice reads: the
 * month's verified accruals (lib/data/billing.js `buildInvoice().accruals`,
 * booked cents accrued per day while each result stayed verified) less the
 * savings behind any credit the invoice returned after a reversal. So a
 * result that is reversed lowers the bonus the same way it lowers the bill.
 *
 * A month still in progress is cut at `asOf`: the invoice preview accrues to
 * the end of the month, and days that have not happened are not verified
 * savings. `accrualsSoFar()` cuts each accrual the way the verified record
 * does (lib/data/verified-record.js), so the two agree to the cent.
 *
 * It is only ever a suggestion. Coversight never pays anyone: the owner
 * decides and the owner pays.
 *
 * Pure JS, in whole cents.
 */
import { can, rolesWith } from '../auth/roles.js';
import { DEFAULT_PRICING, bookedBetween, utcDay } from './billing.js';

export const GM_BONUS = { maxPct: 25 };

/**
 * Who is told the suggested bonus, the share as much as the dollars (the share and the verified record give the
 * dollars). It is pay about one person, a room's GM, so the rule for a person's pay holds (founder, 2026-12-03:
 * nobody below GM, and no accountant, gets any person's pay): a role that reads the books and is given people.
 * Today that is the owner and an admin. A GM does not read it here either (it needs the books).
 */
export const BONUS_READERS = rolesWith('books.view').filter((r) => can(r, 'staff.names'));
export const seesBonus = (role) => BONUS_READERS.includes(role);

export const GM_BONUS_BASIS = 'A suggested bonus. You decide and you pay it.';

const usd = (cents) => `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The owner's saved setting: `{ pct: 0..25, at }` and nothing else. `at` is when they set it (ISO string or epoch ms). */
export function validBonus(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  if (Object.keys(v).some((k) => k !== 'pct' && k !== 'at')) return false;
  if (typeof v.pct !== 'number' || !Number.isFinite(v.pct) || v.pct < 0 || v.pct > GM_BONUS.maxPct) return false;
  if (typeof v.at === 'number') return Number.isFinite(v.at) && v.at > 0;
  return typeof v.at === 'string' && v.at.length <= 40 && Number.isFinite(Date.parse(v.at));
}

const DAY = 864e5;
const isDate = (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(`${x}T00:00:00Z`));

/**
 * A month's accruals as they stood at the end of `asOf`. An accrual for the
 * month `asOf` falls in is cut at that day (booked cents per day from the day
 * after the result verified, through `asOf`); a month already over is left
 * whole; a later month has nothing yet. An accrual whose test window is not
 * in `windows` cannot be placed in time, so it is left out, never guessed.
 * @param {{ windowId: string, roomId: string, cents: number, period?: string }[]} accruals
 * @param {any[]} windows test windows as buildInvoice reads them
 * @param {string} asOf YYYY-MM-DD @param {string} [period] the accruals' month when they do not carry one
 */
export function accrualsSoFar(accruals, windows, asOf, period) {
  const list = Array.isArray(accruals) ? accruals : [];
  if (!isDate(asOf)) return list;
  const month = asOf.slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const start = Date.UTC(y, m - 1, 1) / DAY;
  const asOfDay = utcDay(`${asOf}T00:00:00Z`);
  const byId = new Map((Array.isArray(windows) ? windows : []).filter(Boolean).map((w) => [String(w.id), w]));
  return list.flatMap((a) => {
    const p = a?.period ?? period;
    if (!p || p < month) return [a];
    if (p > month) return [];
    const w = byId.get(String(a.windowId));
    if (!w) return [];
    const cut = bookedBetween(w, start, asOfDay + 1);
    return cut.days > 0 && cut.cents > 0 ? [{ ...a, days: cut.days, cents: cut.cents }] : [];
  });
}

/**
 * @param {{ invoice?: { period?: string, accruals?: any[], lines?: any[] },
 *   accruals?: { windowId: string, roomId: string, cents: number }[],
 *   lines?: { kind: string, cents: number, windowId?: string, roomId?: string, feePct?: number }[],
 *   windows?: { id: string, roomId: string }[],
 *   billed?: { windowId: string, roomId?: string }[],
 *   pct?: number|null, roomId: string, feePct?: number, asOf?: string }} input
 *   Pass a month's `invoice` (what buildInvoice returned or the stored row), or its `accruals` and `lines`.
 *   `asOf` (YYYY-MM-DD) cuts a month still in progress at that day (accrualsSoFar; needs `windows`): pass it whenever the month may not be over.
 *   `windows` or `billed` tell which room an earlier month's credit belongs to; `feePct` is the fallback rate for a credit line that does not carry its own.
 */
export function gmBonus({ invoice, accruals = invoice?.accruals ?? [], lines = invoice?.lines ?? [], windows = [], billed = [], pct, roomId, feePct = DEFAULT_PRICING.feePct, asOf } = {}) {
  const soFar = isDate(asOf) && (invoice?.period ?? accruals[0]?.period ?? null) === asOf.slice(0, 7);
  if (isDate(asOf)) accruals = accrualsSoFar(accruals, windows, asOf, invoice?.period);
  const share = typeof pct === 'number' && Number.isFinite(pct) ? Math.min(GM_BONUS.maxPct, Math.max(0, pct)) : 0;
  const roomOf = new Map();
  for (const b of billed) if (b?.roomId) roomOf.set(String(b.windowId), b.roomId);
  for (const a of accruals) if (a?.roomId) roomOf.set(String(a.windowId), a.roomId);
  for (const w of windows) if (w?.roomId) roomOf.set(String(w.id), w.roomId);
  const accruedCents = accruals.filter((a) => a.roomId === roomId).reduce((s, a) => s + (a.cents || 0), 0);
  // A credit line is fee returned; the savings behind it are that fee at the rate it was charged.
  let creditCents = 0, unplacedCredits = 0;
  for (const l of lines) {
    if (l?.kind !== 'credit' || !(l.cents < 0)) continue;
    const room = l.roomId ?? roomOf.get(String(l.windowId));
    if (room == null) { unplacedCredits += 1; continue; }
    if (room !== roomId) continue;
    const rate = l.feePct ?? feePct;
    if (!(rate > 0)) { unplacedCredits += 1; continue; }
    creditCents += Math.round((-l.cents * 100) / rate);
  }
  const monthCents = accruedCents - creditCents;
  const bonusCents = share > 0 && monthCents > 0 ? Math.round((monthCents * share) / 100) : 0;
  const what = monthCents > 0
    ? `${share}% of ${usd(monthCents)} in verified savings this month${soFar ? ' so far' : ''}${creditCents ? `, after ${usd(creditCents)} came back out for a reversed result` : ''}.`
    : creditCents ? 'A reversed result took back more than this month verified, so there is nothing to share.' : 'Nothing is verified for this room this month, so there is nothing to share.';
  return {
    roomId, period: invoice?.period ?? null, pct: share,
    accruedCents, creditCents, monthCents, bonusCents,
    basis: `${GM_BONUS_BASIS} ${share > 0 ? what : 'No bonus share is set.'}`,
    unplacedCredits,
    /** True when the month was still in progress at `asOf` and the accruals were cut there. */
    soFar,
    claim: 'book', claimLabel: 'Bookable',
  };
}
