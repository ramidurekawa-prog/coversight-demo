/**
 * The brain's learning, wired in one place so the browser and the server put
 * it together the same way (docs/BRAIN.md, "Learning from results"):
 *
 *  - `realCases()` a real group's closed and running tests as casebook cases;
 *    [] for a sample (its typed proof history never teaches anything)
 *  - `outcomesFor()` what those tests showed per kind of move (lib/ai/outcomes.js),
 *    the order brainRank() puts results in, before the learned ranking
 *  - `exploreFor()` a second choice offered now and then (lib/ai/explore.js):
 *    never reorders, never urgent, never a price, only after 15 answered calls
 *  - `designsFor()` the test each move on offer would get (lib/ai/test-plan.js):
 *    an alternating-day test by default where the change allows it; a person starts it
 *  - `effectsFor()` how big each kind of change has been (lib/ai/effects.js),
 *    with overlapping tests' credit split (lib/ai/overlap.js), learning only
 *  - `learningFacts()` all of it as Sous facts, each only past its own floor
 *
 * Nothing here books, bills, sends or changes anything, and nothing here
 * touches a verified figure: the overlap split and effect sizes are for
 * learning only. With no real test windows, no edits and no second-choice
 * log (every sample room), every function returns nothing new, so the move
 * order and every figure stay exactly as they were. Pure: the day comes in.
 */
import { casesFrom } from './casebook.js';
import { editFact, editLesson, editStats, editedStart } from './edits.js';
import { effectFact, effectFor, effectRecords, effectSizes } from './effects.js';
import { exploreFact, exploreOffer, exploreStats } from './explore.js';
import { outcomeFact, outcomeStats } from './outcomes.js';
import { overlapFact, overlaps } from './overlap.js';
import { moveKind } from './record.js';
import { callsFrom } from './signals.js';
import { testDesignFor, testPlanFact, testPlanSay } from './test-plan.js';

export const LEARNING_VERSION = 'learning-1';
/** Moves on offer a test is designed for (the Pass shows about this many). */
export const DESIGN_TOP = 6;

/** A real group's windows: a non-empty array. A sample passes none (or []), and learns nothing from tests. */
const realWins = (windows) => (Array.isArray(windows) && windows.length ? windows : null);

/**
 * A real group's tests as casebook cases. [] for a sample, or a group with no tests yet.
 * @param {any} d a derived room @param {any[] | null | undefined} windows the group's test windows
 * @param {{ rooms?: Record<string, string>, asOf?: string }} [ctx]
 */
export function realCases(d, windows, { rooms = {}, asOf } = {}) {
  const w = realWins(windows);
  return w ? casesFrom(d, { windows: w, rooms, today: asOf }) : [];
}

/**
 * What a real group's measured results say per kind of move, for brainRank().
 * Null with nothing to read, so brainRank leaves the order exactly as it was.
 * Each test is read against its own room's weekly sales: `nets` per room id
 * when the caller has them; otherwise only this room's tests add a share.
 * @param {any} d @param {any[] | null | undefined} windows @param {{ asOf?: string, rooms?: Record<string, string>, nets?: Record<string, number> }} [ctx]
 */
export function outcomesFor(d, windows, { asOf, rooms = {}, nets = {} } = {}) {
  const cases = realCases(d, windows, { rooms, asOf });
  return cases.length ? outcomeStats(cases, { net: d?.week?.net, nets, room: d?.id ?? null, asOf }) : null;
}

/** Calls the person answered (approved or set aside), as pickNetworkRanker's ROOM_MIN counts them. */
export function answeredCalls(signals, now) {
  return callsFrom(Array.isArray(signals) ? signals : [], now).filter((c) => c.state === 'approved' || c.state === 'aside').length;
}

/**
 * The moves with a second choice offered on the lead, on the room's
 * exploration days only (same order, the same array otherwise). Guardrail
 * breaks are read from the room's casebook when the caller has it, else from
 * the cases the room's own record holds.
 * @param {any[]} moves ranked moves @param {any} d @param {Record<string, any>} saved
 * @param {{ today?: string, book?: any, windows?: any[] | null, now?: number }} ctx
 */
export function exploreFor(moves, d, saved = {}, { today, book = null, windows, now } = {}) {
  if (!Array.isArray(moves) || moves.length < 2 || !today) return moves;
  const answered = answeredCalls(saved?.['brain.signals'], now);
  if (answered < 1) return moves;
  const cases = book?.cases ?? casesFrom(d, { windows: realWins(windows) ?? undefined, today });
  return exploreOffer(moves, { roomId: d?.id, day: today, answered, log: Array.isArray(saved?.['brain.explore']) ? saved['brain.explore'] : [], fences: saved?.fences ?? null, book: { cases }, today });
}

/**
 * The test each move on offer would get. Lever moves only; one per move, the
 * first DESIGN_TOP. `running` the saved 'brain.switchback' plans.
 * @param {any[]} moves @param {any} d
 * @param {{ today?: string, seedNow?: string, own?: boolean, running?: any }} ctx
 */
export function designsFor(moves, d, { today, seedNow, own = false, running = [] } = {}) {
  if (!today) return [];
  running = Array.isArray(running) ? running : [];
  return (Array.isArray(moves) ? moves : []).slice(0, DESIGN_TOP).map((m) => testDesignFor(m, d, { today, seedNow, own, running })).filter((x) => x.design !== 'none');
}

/**
 * How big each kind of change has been, from the room's own measured results
 * (credit split where tests overlapped) and, on the server for a real group,
 * other groups' shared records (`pool`, never Simulated, never the viewer's own).
 * @param {any} d @param {{ cases?: any[], asOf?: string, tasks?: any[], pool?: any[], viewerGroup?: string | null }} ctx
 */
export function effectsFor(d, { cases = [], asOf, tasks = [], pool = [], viewerGroup = null } = {}) {
  const own = cases.length ? effectRecords(d, { cases }, { asOf, tasks }) : [];
  return effectSizes({ own, pool: Array.isArray(pool) ? pool : [], viewerGroup });
}

/**
 * Effect sizes for a room's briefs and facts, the same way in the browser and
 * on the server: from a real group's tests (and, on the server, other groups'
 * shared records). Null with neither, so a sample's briefs are as before.
 * @param {any} d @param {any[] | null | undefined} windows
 * @param {{ rooms?: Record<string, string>, asOf?: string, tasks?: any[], pool?: any[], viewerGroup?: string | null }} [ctx]
 */
export function sizesFor(d, windows, { rooms = {}, asOf, tasks = [], pool = [], viewerGroup = null } = {}) {
  const cases = realCases(d, windows, { rooms, asOf });
  return cases.length || (Array.isArray(pool) && pool.length) ? effectsFor(d, { cases, asOf, tasks, pool, viewerGroup }) : null;
}

/** The number a move proposes and the field it is about, when it carries one in its act (servers, hours, prep, par). */
export function proposalOf(move) {
  const act = move?.act && typeof move.act === 'object' ? move.act : {};
  for (const field of ['servers', 'hours', 'prep', 'par']) if (Number.isFinite(act[field])) return { field, value: act[field] };
  return null;
}

/**
 * What the brain adds to one move's brief: the person's usual edit to calls
 * like it (and where it would start from), how big this kind of change has
 * been, and the test that would measure it. Each only when it has something.
 * @param {any} move @param {any} d
 * @param {{ edits?: any, sizes?: any, today?: string, seedNow?: string, own?: boolean, running?: any }} ctx `edits` editStats()
 */
export function briefLearning(move, d, { edits = null, sizes = null, today, seedNow, own = false, running = [] } = {}) {
  const out = {};
  running = Array.isArray(running) ? running : [];
  const p = proposalOf(move);
  if (edits && p) {
    const lesson = editLesson(edits, { topic: move.topic, kind: move.moveKind || moveKind(move.title), field: p.field });
    if (lesson) {
      const start = editedStart(p.value, lesson);
      // A move that carries the number does start from the edit, so it says so; otherwise the lesson's own words.
      out.edits = { text: lesson.text, then: start != null ? 'I start from what you change it to.' : lesson.then, ...(start != null ? { start, field: p.field, proposed: p.value } : {}) };
    }
  }
  const eff = sizes ? effectFor(move, d, sizes) : null;
  if (eff) out.effect = eff;
  if (today) {
    const design = testDesignFor(move, d, { today, seedNow, own, running });
    if (design.design !== 'none') out.test = { ...design, ...testPlanSay(design) };
  }
  return out;
}

/**
 * Everything the room's learning says, as Sous facts (say + todo each), only
 * past each one's floor: what made money here, the person's usual edits,
 * tests whose credit was split, how big each change has been, the tests that
 * could teach this week, and the second choices offered.
 * @param {any} d a derived room @param {Record<string, any>} saved the room's saved decisions
 * @param {{ windows?: any[] | null, asOf?: string, rooms?: Record<string, string>, nets?: Record<string, number>, tasks?: any[], moves?: any[] | null, seedNow?: string, own?: boolean, pool?: any[], viewerGroup?: string | null }} [ctx]
 */
export function learningFacts(d, saved = {}, { windows, asOf, rooms = {}, nets = {}, tasks = [], moves = null, seedNow, own = false, pool = [], viewerGroup = null } = {}) {
  const name = d?.profile?.short || d?.profile?.name || 'this room';
  const cases = realCases(d, windows, { rooms, asOf });
  const facts = [];
  if (cases.length) {
    facts.push(outcomeFact(outcomeStats(cases, { net: d?.week?.net, nets, room: d?.id ?? null, asOf })));
    facts.push(overlapFact(overlaps(cases.filter((c) => c.room === d?.id), asOf), name));
  }
  const sizes = cases.length || (Array.isArray(pool) && pool.length) ? effectsFor(d, { cases, asOf, tasks, pool, viewerGroup }) : null;
  if (sizes) facts.push(effectFact(sizes, d));
  facts.push(editFact(editStats(saved?.['brain.edits'])));
  facts.push(exploreFact(exploreStats(saved?.['brain.explore'])));
  if (Array.isArray(moves) && asOf) facts.push(testPlanFact(designsFor(moves, d, { today: asOf, seedNow, own, running: saved?.['brain.switchback'] })));
  return facts.filter(Boolean);
}
