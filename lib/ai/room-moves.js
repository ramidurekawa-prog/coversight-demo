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
import { brainRank } from './brain.js';
import { rankMoves, respectNotes, sousLearned } from './learn.js';
import { sousMoves, sousRemember } from './moves.js';
import { sousNoticed, sousToday } from './sous.js';

/**
 * @param {any} d a derived room
 * @param {Record<string, any>} saved the room's saved decisions (queue, findings, fences, sous, sous.notes, sous.learn, sous.calls, brain.signals)
 * @param {{ windows?: any[], tasks?: any[], role?: string, now?: number, book?: any }} [ctx] `book` the room's casebook, when the caller has it (the learned ranking reads how each area's tests ended)
 */
export function roomMoves(d, saved = {}, { windows = [], tasks = [], role = 'owner', now = Date.now(), book = null } = {}) {
  const today = sousToday(d, { stored: saved.queue || null, dismissed: saved.findings || {}, windows, tasks, now });
  const memory = sousRemember(sousNoticed(d), saved.sous || {}, now);
  const learned = sousLearned(d, { mem: saved.sous || {}, acts: saved['sous.learn'] || [] });
  const day = { tasks: tasks.filter((t) => t.roomId === d.id), assigned: today.view?.assigned || {}, open: today.open, fences: saved.fences ?? null, credits: saved['receiving.credits'] ?? null, now };
  const ranked = rankMoves(sousMoves(d, { noticed: memory.active, card: today.card, role, quietIds: memory.quietIds, day }), learned);
  return respectNotes(brainRank(ranked, d, { signals: saved['brain.signals'] || [], calls: saved['sous.calls'] || [], book }), saved['sous.notes'] || []);
}
