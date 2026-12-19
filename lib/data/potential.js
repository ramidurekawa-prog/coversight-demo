// The full weekly potential: every change found for a room, added up once
// (Ramidu, 2026-12-18: "we should always highlight the FULL total number that
// can be saved for week with all the changes").
//
// One number, read from d.potential on every page, so it is the same wherever
// it shows. Rules:
//   - every finding worth something counts, whichever lever it sits on, also one
//     held on a stale input (it is still on the table, and says what it waits on);
//   - prevented cost (overtime that has not happened) is never counted: nothing was
//     going to be spent, so nothing is saved;
//   - no dollar is counted twice: of two findings that clash (lib/data/clash.js:
//     same dollars, same dish, same server hours) only the bigger one counts;
//   - it is potential, never saved: the claim is the weakest of its parts
//     (Estimated when any part is), and nothing here is ever booked or billed.
//
// Pure.

import { clashOf } from './clash.js';

const RANK = { est: 0, mod: 1, causal: 2, obs: 3, calc: 3, book: 4 };

/**
 * @param {any[]} candidates  d.candidates (valued by model.js valueCandidates, held ones stamped with `blocked`)
 * @returns {{ value: number, lo: number, hi: number, count: number, claim: string,
 *   ready: { value: number, count: number }, held: { value: number, count: number },
 *   ids: string[], left: { id: string, with: string }[] }}
 */
export function fullPotential(candidates) {
  const worth = (candidates || []).filter((c) => !c.prevent && c.value > 0.5).sort((a, b) => b.value - a.value);
  const counted = [];
  const left = [];
  worth.forEach((c) => {
    const x = counted.find((y) => clashOf(c, y));
    if (x) left.push({ id: c.id, with: x.id });
    else counted.push(c);
  });
  const sum = (xs, f) => xs.reduce((s, c) => s + f(c), 0);
  const ready = counted.filter((c) => !c.blocked);
  const held = counted.filter((c) => c.blocked);
  const claim = counted.reduce((k, c) => ((RANK[c.claim] ?? 0) < (RANK[k] ?? 0) ? c.claim : k), counted.length ? 'mod' : 'est');
  return {
    value: sum(counted, (c) => c.value),
    lo: sum(counted, (c) => (Number.isFinite(c.lo) ? c.lo : c.value)),
    hi: sum(counted, (c) => (Number.isFinite(c.hi) ? c.hi : c.value)),
    count: counted.length,
    claim: RANK[claim] > RANK.mod ? 'mod' : claim,
    ready: { value: sum(ready, (c) => c.value), count: ready.length },
    held: { value: sum(held, (c) => c.value), count: held.length },
    ids: counted.map((c) => c.id),
    left,
  };
}
