/* Dollars at risk a week, for ranking rooms the same way on every page
   (Scoreboard, Sous, Settings). Teardown P1-06: rank by money, not by how
   many issues a room has. Pure. Two parts, both the room's own figures:
   - below its line: how far last week's kept dollars fell under the week This
     week compares with (its green line: matched weeks, else the 4-week
     average, else the week before; 0 on a green week);
   - paused: verified savings a guardrail has paused (they stop counting until
     the room is back inside its limit). */

import { comparators, defaultComparator } from './page/week.js';

/**
 * @param {any} d a derived room
 * @param {{ matchedWeeks?: number[], real?: boolean }} [opts] the same options This week passes
 */
export function atRiskOf(d, { matchedWeeks = [], real = false } = {}) {
  const rows = d?.hist?.rows || [];
  const paused = Math.max(0, d?.banked?.paused || 0);
  const comp = rows.length ? defaultComparator(comparators(rows, { matchedWeeks, real })) : null;
  const last = rows.at(-1);
  const line = comp?.row?.earned ?? null;
  const below = line != null && last?.earned != null ? Math.max(0, line - last.earned) : 0;
  return { total: Math.round(below + paused), below: Math.round(below), paused: Math.round(paused), line, red: line != null && last?.earned != null && last.earned < line };
}

/** Rooms in order of money at risk, most first; ties keep their order. */
export function byAtRisk(rows, riskOf = (r) => r.atRisk?.total ?? 0) {
  return rows.map((r, i) => ({ r, i })).sort((a, b) => riskOf(b.r) - riskOf(a.r) || a.i - b.i).map((x) => x.r);
}
