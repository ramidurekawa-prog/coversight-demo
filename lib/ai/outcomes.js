/**
 * Learn from results, not taps. Taps (lib/ai/signals.js) say what a person
 * accepts; this says what *held up when it was measured*: each kind of move
 * on each lever, read from the group's own closed test windows.
 *
 *  - `outcomeStats()` per area and kind of move ("labor cuts"): clear reads,
 *    how many held up and how many broke a guardrail, and the mean measured
 *    result as a share of weekly sales, with overlapping tests' credit split
 *    (lib/ai/overlap.js) so nothing counts twice
 *  - `rankByOutcomes()` puts kinds that held up and moved money first and
 *    kinds that did not last, among suggestions only; anything urgent keeps
 *    its exact place, and with nothing learned the same array comes back
 *  - `outcomeFact()` says it in plain words for Sous
 *
 * Only a real group's test windows count (the caller passes [] for a sample,
 * so the sample's typed proof history never teaches it). Nothing moves until
 * a kind has OUTCOME_MIN clear reads. Learning here only changes the order
 * moves are offered in; it never books, bills, sends or changes anything, and
 * a share here is never called saved unless the test that measured it was
 * verified. Pure, no clock.
 */
import { CONSULTANTS, endingOf } from './casebook.js';
import { creditShares, creditedPoint } from './overlap.js';
import { moveKind } from './record.js';
import { URGENT_SOURCES, signalName } from './signals.js';

export const OUTCOMES_VERSION = 'outcomes-1';
/** Clear reads a kind of move needs before its results can move anything. */
export const OUTCOME_MIN = 3;
/** Held up at least this share of the time (with a positive mean) to come first; at most `low` to go last. */
export const OUTCOME_RATE = { high: 2 / 3, low: 1 / 3 };

const TOPIC_OF = Object.fromEntries(CONSULTANTS.map((c) => [c.lever, c.topic]));
const keyOf = (topic, kind) => `${topic}:${kind}`;
const r4 = (n) => Math.round(n * 1e4) / 1e4;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const pct = (share) => `${(Math.round(share * 1000) / 10).toFixed(1)}%`;
const VERIFIED = new Set(['verified', 'limited']);

/**
 * What the group's closed tests showed, per area and kind of move.
 *  - `reads` closed tests with a clear read (not "too small to tell")
 *  - `held` of those, verified or held up with a caveat; `reversed` broke a guardrail
 *  - `verified` reads whose test was verified (only these are ever called Observed)
 *  - `meanShare` mean credited result over clear reads with a measured point,
 *    as a share of weekly sales (4 places); null without a weekly base
 *  - `heldRate` held / reads; `score` heldRate × meanShare, null below OUTCOME_MIN
 * @param {any[]} cases casesFrom(d, { windows }) for a real group ([] for a sample)
 * Each case's result is read against its own room's weekly sales: `nets`
 * per room id when the caller knows them, else `net` for cases in `room`
 * (or every case when no `room` is named). A case from a room whose sales are
 * not known still counts as a read, but adds no share: another room's dollars
 * are never divided by this room's sales.
 * @param {{ net?: number, nets?: Record<string, number>, room?: string | null, asOf?: string }} [ctx] `net` the room's weekly net sales; `asOf` the day it is read on
 * @returns {Record<string, { topic: string, kind: string, reads: number, held: number, reversed: number, verified: number, measured: number, meanShare: number|null, heldRate: number|null, score: number|null }>}
 */
export function outcomeStats(cases, { net, nets = {}, room = null, asOf } = {}) {
  const list = Array.isArray(cases) ? cases : [];
  if (!list.length) return {};
  const shares = creditShares(list, asOf);
  const ok = (v) => (Number.isFinite(v) && v > 0 ? v : null);
  const baseOf = (c) => ok(nets?.[c?.room]) ?? (room == null || c?.room === room ? ok(net) : null);
  const out = {};
  const sums = {};
  for (const c of list) {
    const topic = TOPIC_OF[c?.lever];
    const e = endingOf(c?.outcome);
    if (!topic || !e.result || e.noRead) continue;
    const kind = moveKind(c.title);
    const k = keyOf(topic, kind);
    const r = (out[k] ??= { topic, kind, reads: 0, held: 0, reversed: 0, verified: 0, measured: 0, meanShare: null, heldRate: null, score: null });
    r.reads += 1;
    if (e.held) r.held += 1;
    if (c.outcome === 'reversed') r.reversed += 1;
    if (VERIFIED.has(c.outcome)) r.verified += 1;
    const p = creditedPoint(c, shares);
    const base = baseOf(c);
    if (p != null && base) { r.measured += 1; sums[k] = (sums[k] || 0) + p / base; }
  }
  for (const [k, r] of Object.entries(out)) {
    r.meanShare = r.measured ? r4(sums[k] / r.measured) : null;
    r.heldRate = r.reads ? r.held / r.reads : null;
    r.score = r.reads >= OUTCOME_MIN && r.meanShare != null ? r4(r.heldRate * r.meanShare) : null;
  }
  return out;
}

/** Enough clear reads to say anything. */
const enough = (r) => !!r && r.reads >= OUTCOME_MIN;
const good = (r) => enough(r) && r.score != null && r.score > 0 && r.heldRate >= OUTCOME_RATE.high;
const bad = (r) => enough(r) && (r.heldRate <= OUTCOME_RATE.low || (r.meanShare != null && r.meanShare <= 0));

/**
 * Order suggestions by what measured results showed, the way rankBySignals()
 * does it: anything urgent (a loop left open, something noticed, today's
 * decisions, `m.urgent`) and anything the room's own record already ranked
 * (lib/ai/learn.js rankMoves: proven here or set aside) keeps its exact index.
 * The rest are stable-sorted into the remaining places: kinds that held up
 * (heldRate ≥ 2/3 with a positive score) first, higher score first; kinds that
 * mostly did not (heldRate ≤ 1/3, or a mean result at or below zero) last;
 * the rest keep their order. A moved move is tagged `learnedResult`. With
 * nothing to go on, or nothing to move, the same array comes back.
 * @param {any[]} moves @param {ReturnType<typeof outcomeStats>} stats
 */
export function rankByOutcomes(moves, stats = {}) {
  const all = Array.isArray(moves) ? moves : [];
  if (!all.length || !Object.values(stats || {}).some(enough)) return moves;
  const fixed = (m) => !m || !!m.loop || !!m.urgent || URGENT_SOURCES.includes(m.source) || m.learned?.kind === 'worked' || m.learned?.kind === 'skipped';
  let touched = false;
  const tag = (m) => {
    if (fixed(m)) return m;
    const kind = m.moveKind || moveKind(m.title);
    const r = stats?.[keyOf(m.topic, kind)];
    const lean = good(r) ? 'held' : bad(r) ? 'sank' : null;
    if (!lean) return m;
    touched = true;
    const name = signalName(r.topic, r.kind);
    const text = lean === 'held'
      ? `${r.held} of ${r.reads} ${name} held up when tested here, so I put this earlier.`
      : `${r.held} of ${r.reads} ${name} held up when tested here, so I moved this down.`;
    return { ...m, learnedResult: { kind: lean, reads: r.reads, held: r.held, meanShare: r.meanShare, text } };
  };
  const tagged = all.map(tag);
  if (!touched) return moves;
  const rank = (m) => (m.learnedResult?.kind === 'held' ? -1 : m.learnedResult?.kind === 'sank' ? 1 : 0);
  const scoreOf = (m) => (m.learnedResult?.kind === 'held' ? stats[keyOf(m.topic, m.moveKind || moveKind(m.title))].score : 0);
  const free = tagged.map((m, i) => ({ m, i })).filter((x) => !fixed(x.m))
    .sort((a, b) => rank(a.m) - rank(b.m) || scoreOf(b.m) - scoreOf(a.m) || a.i - b.i);
  let n = 0;
  return tagged.map((m) => (fixed(m) ? m : free[n++].m));
}

/**
 * What the group's results have taught Sous, as a record it answers from.
 * Null until some kind of move has OUTCOME_MIN clear reads. A share is called
 * Observed only when every read behind it was a verified test.
 * @param {ReturnType<typeof outcomeStats>} stats
 */
export function outcomeFact(stats) {
  const rows = Object.values(stats || {}).filter(enough)
    .sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || b.reads - a.reads || keyOf(a.topic, a.kind).localeCompare(keyOf(b.topic, b.kind)));
  if (!rows.length) return null;
  const line = (r) => {
    const name = signalName(r.topic, r.kind);
    const held = `${r.held} of ${r.reads} ${name} held up when tested.`;
    if (r.meanShare == null) return held;
    const obs = r.verified === r.reads ? ' (Observed, from verified tests)' : ' (from measured tests, not all verified)';
    return `${held} On average they moved ${pct(r.meanShare)} of weekly sales${obs}.`;
  };
  const lead = rows[0];
  const leadGood = good(lead);
  const say = leadGood
    ? `${cap(signalName(lead.topic, lead.kind))} work here: ${lead.held} of ${lead.reads} held up. I offer them first.`
    : `${cap(signalName(lead.topic, lead.kind))}: ${lead.held} of ${lead.reads} held up when tested.`;
  return {
    id: 'learn:outcomes', topic: 'track', label: 'What made money here', go: 'consultants',
    text: `What your tests showed. ${rows.map(line).join(' ')} When two tests ran in the same weeks I split the credit between them. I only change the order I offer things in. Anything urgent stays first.`,
    say,
    todo: leadGood ? 'Test the next one of these when it comes up.' : 'Test a change before you count on it.',
  };
}
