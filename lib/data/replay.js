/**
 * Replay a locked result (release record B5.1). Every change to a test's result is a locked version in
 * `test_results` (server/results.ts) carrying the inputs it was read from: the frozen baseline, direction and
 * unit price, the weekly checkpoints with their comparison readings, and the guard the test froze at its start.
 * `replayResult()` runs the same estimator on those inputs alone (lib/data/pilot.js measureEffect, then the
 * counted-once rule) and says whether it lands on the figures that version stored, to the cent.
 *
 * A 28-day test replays from its version. An alternating-day test is read from its days, which the version does
 * not carry, so it is `not_replayable` here (its days are kept in snapshots kind `switchback.kept`).
 *
 * Pure.
 */
import { measureEffect } from './pilot.js';

export const REPLAY_VERSION = 'replay-1';

/**
 * @param {{ status: string, method?: string|null, bookedCents: number, lowCents?: number|null, pointCents?: number|null, evidence: any }} v a test_results row
 * @returns {{ state: 'matches'|'differs'|'not_replayable', why?: string, stored: { lowCents: number|null, pointCents: number|null, bookedCents: number }, replayed?: { lowCents: number, pointCents: number, bookedCents: number, method: string } }}
 */
export function replayResult(v) {
  const stored = { lowCents: v?.lowCents ?? null, pointCents: v?.pointCents ?? null, bookedCents: v?.bookedCents ?? 0 };
  const e = v?.evidence;
  if (!e) return { state: 'not_replayable', why: 'This version carries no inputs.', stored };
  if (v.method === 'switchback') return { state: 'not_replayable', why: 'An alternating-day test is read from its days, not weekly checkpoints.', stored };
  const cps = Array.isArray(e.checkpoints) ? e.checkpoints : [];
  if (!cps.length) return { state: 'not_replayable', why: 'This version was locked before any weekly check was recorded.', stored };
  const g = e.guard || {};
  const effect = measureEffect({
    baselineValue: e.baseline,
    targetDirection: e.direction,
    centsPerUnitWeek: e.centsPerUnitWeek,
    checkpoints: cps.map((c) => ({ observedValue: c.observed, controlDelta: c.controlDelta })),
    comparison: g.controlBase ? 'matched' : g.guests ? 'guests' : undefined,
  });
  // Only a verified result books, at its cautious end, less what an earlier test already held (lib/data/count-once.js).
  const held = g.countedOnce?.heldCents ?? 0;
  const booked = v.status === 'verified' ? Math.max(0, effect.bookableWeeklyCents - held) : 0;
  const replayed = { lowCents: effect.lowCents, pointCents: effect.pointCents, bookedCents: booked, method: effect.method };
  // A version from before a field was stored is compared on what it has.
  const same = (a, b) => a == null || a === b;
  const ok = same(stored.lowCents, replayed.lowCents) && same(stored.pointCents, replayed.pointCents) && stored.bookedCents === replayed.bookedCents && (!v.method || v.method === replayed.method);
  return ok ? { state: 'matches', stored, replayed } : { state: 'differs', why: 'Run again on its own inputs, this version gives other figures.', stored, replayed };
}
