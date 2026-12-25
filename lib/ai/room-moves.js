/**
 * The moves on offer in one room, worked out the way Sous works them out
 * (components/sous.jsx in the browser, server/ai/sous.ts on the server): what
 * was noticed, what the room already answered, today's first card, each
 * specialist's line check and the plan, ranked by what the room has taught it.
 *
 * The casebook logs these as the consultants' calls (lib/ai/casebook.js
 * recordCalls), so the Consultants page and the nightly job read the same
 * moves a person sees. After the room's own record has ranked them, the brain
 * (lib/ai/brain.js brainRank) puts the kind of place, the person's own taps
 * ('brain.signals') and, once it has earned it, the learned ranking on top;
 * nothing urgent moves, and the room's notes still have the last word. Pure.
 */
import { brainRank, rankerExamples } from './brain.js';
import { exploreFor, outcomesFor } from './learning.js';
import { rankMoves, respectNotes, sousLearned } from './learn.js';
import { pickNetworkRanker } from './network-ranker.js';
import { pickRanker } from './ranker.js';
import { situationOf } from './record.js';
import { sousMoves, sousRemember } from './moves.js';
import { sousNoticed, sousToday } from './sous.js';

/**
 * @param {any} d a derived room
 * @param {Record<string, any>} saved the room's saved decisions (queue, findings, fences, sous, sous.notes, sous.learn, sous.calls, brain.signals)
 * @param {{ windows?: any[], tasks?: any[], role?: string, now?: number, book?: any, network?: { ranker?: any } | null, learn?: any[] | null, noTests?: boolean }} [ctx] `noTests` true in a group's free first month, when no test can start, so none is offered; `learn` the windows the order learns from: a real group's test windows, passed on purpose by the caller; left out (or null) the order learns from no test, so a sample group can never teach it by accident; `book` the room's casebook, when the caller has it (the learned ranking reads how each area's tests ended); `network` the promoted network ranking (server/network-layer.ts rankerFor()), passed by the server for a real group only, exactly as brainRank() takes it. With none the order is what it was.
 */
export function roomMoves(d, saved = {}, { windows = [], tasks = [], role = 'owner', now = Date.now(), book = null, network = null, learn = null, noTests = false } = {}) {
  const today = sousToday(d, { stored: saved.queue || null, dismissed: saved.findings || {}, windows, tasks, now, noTests });
  const memory = sousRemember(sousNoticed(d), saved.sous || {}, now);
  const learned = sousLearned(d, { mem: saved.sous || {}, acts: saved['sous.learn'] || [] });
  const day = { tasks: tasks.filter((t) => t.roomId === d.id), assigned: today.view?.assigned || {}, open: today.open, fences: saved.fences ?? null, credits: saved['receiving.credits'] ?? null, now };
  const ranked = rankMoves(sousMoves(d, { noticed: memory.active, card: today.card, role, quietIds: memory.quietIds, day }), learned);
  return orderMoves(ranked, d, saved, { windows: learn, today: today.today, book, network, now });
}

/**
 * The one order every caller puts moves in once the room's own record has
 * ranked them (rankMoves): the brain (kind of place, taps, what a real
 * group's measured results showed, the learned ranking), the room's notes,
 * then, on the room's exploration days only, a second choice offered beside
 * the lead (same order; lib/ai/explore.js). Components/sous.jsx, the server's
 * Sous and roomMoves() all call this, so the order is the same everywhere.
 * `windows` here are a real group's test windows only: a sample passes none
 * and learns nothing from its typed proof history.
 * @param {any[]} ranked moves through rankMoves @param {any} d a derived room @param {Record<string, any>} saved
 * @param {{ windows?: any[] | null, today?: string, book?: any, network?: { ranker?: any } | null, now?: number }} [ctx]
 */
export function orderMoves(ranked, d, saved = {}, { windows = null, today, book = null, network = null, now } = {}) {
  const outcomes = outcomesFor(d, windows, { asOf: today });
  const ordered = respectNotes(brainRank(ranked, d, { signals: saved['brain.signals'] || [], calls: saved['sous.calls'] || [], book, network, outcomes }), saved['sous.notes'] || []);
  return exploreFor(ordered, d, saved, { today, book, windows, now });
}

/**
 * Whether brainRank() uses the network ranking for this room, and why: the
 * same gate it runs (pickNetworkRanker() on the room's own answered calls,
 * against the rules and the room's own learned ranking), so the fact Sous
 * says (networkRankerFact) matches the order a person sees. Null with no
 * ranking passed. Counts and reasons only.
 * @param {any} d a derived room @param {Record<string, any>} saved the room's saved decisions
 * @param {any} ranker server/network-layer.ts rankerFor(), or null @param {{ book?: any }} [ctx]
 */
export function networkPick(d, saved = {}, ranker = null, { book = null } = {}) {
  if (!ranker) return null;
  const examples = rankerExamples(d, { signals: saved?.['brain.signals'] || [], calls: saved?.['sous.calls'] || [], book });
  return pickNetworkRanker(examples, ranker, situationOf(d), { roomReport: pickRanker(examples).report }).report;
}
