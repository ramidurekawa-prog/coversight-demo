// What Coversight is doing for this restaurant, said as an owner feels it: which money problems are going away and
// what that is worth a month and a year (Ramidu, 2026-12-21: "selling the outcome"). Pure.
//
// The dollars are the ones other pages show a week: proven savings (bankedByLever, Lever Check and Proof) and the full
// potential (d.potential, every money page). Here they are only said over a longer time and grouped by problem.
//   - A month is 52/12 weeks and a year is 52, at this week's pace. That is a pace, so the page says "if it holds".
//   - Proven and potential are never added together, and an estimate is rounded so it never looks exact.
//   - A problem is only "gone" when a saving is proven and nothing is left to test or fix on it.

import { bankedByLever } from './summary.js';
import { LEVER_PAGE } from '../../ai/handled.js';

export const WEEKS_A_YEAR = 52;
export const monthOf = (week) => (week * WEEKS_A_YEAR) / 12;
export const yearOf = (week) => week * WEEKS_A_YEAR;
/** An estimate to three figures: 10,598 reads as 10,600. */
export function about(n) {
  if (!n) return 0;
  const step = 10 ** Math.max(0, Math.floor(Math.log10(Math.abs(n))) - 2);
  return Math.round(n / step) * step;
}

/**
 * What a real group's bill brought back: its latest finalized invoice, exactly as Billing holds it. `fee` is
 * everything that month's invoice came to (subscription, fee and credits) and the savings are the ones the books
 * confirmed. A draft never counts, nor a month that cost nothing (the free first month) or proved nothing. The bill
 * is the whole group's, so `rooms` says how many restaurants it covers.
 * @param {{ period: string, status: string, reconciledCents: number, totalCents: number }[] | null | undefined} invoices
 * @param {number} rooms
 */
export function billPayback(invoices, rooms = 1) {
  const last = (invoices || []).filter((i) => i.status === 'final').sort((a, b) => (a.period < b.period ? 1 : -1))[0];
  if (!last || !(last.totalCents > 0) || !(last.reconciledCents > 0)) return null;
  const month = new Date(`${last.period}-15T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' });
  return { times: last.reconciledCents / last.totalCents, fee: last.totalCents / 100, month, rooms };
}

/** Each lever's trouble in an owner's words. */
export const PROBLEM = Object.freeze({
  Labour: 'Wasted staff hours',
  Menu: 'Dishes that earn too little',
  Purchasing: 'Suppliers charging more',
  Inventory: 'Food bought but never sold',
  Controls: 'Too much given away',
  Channels: 'Delivery that barely pays',
  Throughput: 'Seats that sit empty',
  Kitchen: 'A slow kitchen',
});
export const STAGE = Object.freeze({ gone: 'Gone', shrinking: 'Shrinking', fixing: 'Being fixed', ready: 'Fix is ready', data: 'Waiting on data' });
const ORDER = Object.keys(STAGE);

/**
 * One row per problem with something proven, being tested or found. `back` is proven a week, `left` is potential a
 * week; the rows' `back` add up to the proven total and their `left` to d.potential.
 * @param {any} d @param {{ windows?: any[] | null, timeline?: any[] }} [o]
 */
export function problemsOf(d, { windows = null, timeline = [] } = {}) {
  const banked = bankedByLever(d, windows);
  const counted = d.candidates.filter((c) => d.potential?.ids.includes(c.id));
  const rows = Object.keys(PROBLEM).map((lever) => {
    const fixes = counted.filter((c) => c.lever === lever);
    const back = banked[lever] || 0;
    const left = fixes.reduce((s, c) => s + c.value, 0);
    const testing = timeline.filter((t) => t.lever === lever && t.kind === 'testing').length;
    const stage = back > 0 ? (left > 0 || testing ? 'shrinking' : 'gone') : testing ? 'fixing' : fixes.some((c) => !c.blocked) ? 'ready' : 'data';
    return { id: lever, name: PROBLEM[lever], to: LEVER_PAGE[lever], back, left, testing, stage };
  });
  return rows.filter((r) => r.back > 0 || r.left > 0 || r.testing).sort((a, b) => ORDER.indexOf(a.stage) - ORDER.indexOf(b.stage) || b.back + b.left - a.back - a.left);
}

/** The page's promise in one line, never more than the records hold. */
export function outcomeLine(problems) {
  if (problems.some((p) => p.back > 0)) return 'Coversight is making your money problems go away.';
  if (problems.some((p) => p.testing)) return 'Coversight is fixing your money problems.';
  if (problems.length) return `Coversight found ${problems.length === 1 ? 'a money problem' : `${problems.length} money problems`} it can help fix.`;
  return 'No money problems found right now.';
}
