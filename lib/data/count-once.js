/**
 * Overlapping tests counted once.
 *
 * Two tests in one room that measured the same money over the same days each
 * read the other's change in their own number: a price on one dish lifts the
 * whole menu's margin, and fewer overtime minutes are fewer server-hours too.
 * Adding both results would count that money twice, on Proof, on the ledger
 * and on the bill.
 *
 * The rule, applied once when a test closes and stored on it (so every page,
 * the bill and a replay read the same figure): a test that closes while an
 * earlier verified test shared its money and its days books only what it
 * measured above that earlier test's booked amount, never below zero. The
 * earlier result is never changed. What it measured stays on the window
 * (`lowCents`, `pointCents`) and in `guard.countedOnce`, beside which tests
 * already held the rest.
 *
 * Learning splits credit between overlapping tests another way
 * (lib/ai/overlap.js), for learning only; this rule is for money.
 *
 * Pure.
 */

export const COUNT_ONCE_VERSION = 'count-once-1';
/** A test with no end of its own runs this many days (server/proof.ts WINDOW_DAYS). */
export const SPAN_DAYS = 28;

/** Metrics that hold the same dollars: a dish's margin is part of the menu's, overtime minutes are server-hours. */
export const SHARED_MONEY = [
  ['dishMargin', 'menuMargin'],
  ['otMinutes', 'idleServerHours'],
];

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const at = (d) => Date.parse(`${String(d).slice(0, 10)}T00:00:00Z`);

/** The days a test measured: its start to its close day (switchback) or SPAN_DAYS later. */
export function spanOf(w) {
  if (!w?.startedAt || !Number.isFinite(at(w.startedAt))) return null;
  const from = String(w.startedAt).slice(0, 10);
  const close = w.guard?.closeDay && Number.isFinite(at(w.guard.closeDay)) ? String(w.guard.closeDay).slice(0, 10) : iso(at(from) + SPAN_DAYS * 864e5);
  return { from, to: close < from ? from : close };
}

/** Do two tests in one room measure the same dollars? */
export function sharesMoney(a, b) {
  if (!a || !b || a.roomId !== b.roomId) return false;
  if (a.metric === b.metric) return a.metric !== 'dishMargin' || (!!a.dish && a.dish === b.dish);
  return SHARED_MONEY.some(([x, y]) => (a.metric === x && b.metric === y) || (a.metric === y && b.metric === x));
}

/** Did two tests measure on any of the same days? */
export function sameDays(a, b) {
  const x = spanOf(a), y = spanOf(b);
  return !!x && !!y && x.from <= y.to && y.from <= x.to;
}

/**
 * What a closing test books once the tests that already hold part of its money are taken out.
 * @param {{ id?: string, roomId: string, metric: string, dish?: string|null, startedAt: string, guard?: any }} w the test closing
 * @param {number} measuredCents what it would book alone (its cautious end, a week)
 * @param {any[]} others the room's other tests, as stored
 * @returns {{ bookedCents: number, measuredCents: number, with: string[], heldCents: number }}
 */
export function countOnce(w, measuredCents, others) {
  const held = (Array.isArray(others) ? others : []).filter((o) => o && o.id !== w.id && o.status === 'verified' && (o.bookedCents ?? 0) > 0 && sharesMoney(w, o) && sameDays(w, o));
  const heldCents = held.reduce((s, o) => s + o.bookedCents, 0);
  const measured = Math.max(0, Math.round(measuredCents || 0));
  return { bookedCents: Math.max(0, measured - heldCents), measuredCents: measured, with: held.map((o) => String(o.id)), heldCents };
}
