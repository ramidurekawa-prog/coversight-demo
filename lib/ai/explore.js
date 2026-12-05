/**
 * Try the second-best carefully: now and then, next to the move Sous leads
 * with, it offers a close, safe alternative, so the room's answers teach it
 * which of the two works better here (a ranking that only ever sees its own
 * first choice never learns about the second).
 *
 * Rules:
 *  - It never reorders and never acts. The array comes back in the same order;
 *    the lead move only gains an `explore` note naming the alternative, and the
 *    alternative an `exploreOf` mark. A person still picks, approves and makes
 *    every change.
 *  - It is deterministic and rare: a hash of the room and the day decides
 *    (EXPLORE_RATE of days), never Math.random, so the same day shows the same
 *    offer on every screen and the server.
 *  - Only once the room has answered EXPLORE_MIN_ANSWERED calls (the same floor
 *    the network ranking needs, ROOM_MIN), so a new room is never experimented on.
 *  - Never on anything urgent: the lead must be the first move and not urgent
 *    (an open loop, something noticed, today's decision); the alternative must
 *    not be urgent either.
 *  - Never a price: no price move, and nothing on a price-setting lever
 *    (PRIVATE_LEVERS: menu and delivery).
 *  - Never on a lever whose consultant broke a guardrail within BREACH_DAYS.
 *  - Inside the room's fences: a move whose act carries a number is offered
 *    only when the fences bound that number and it is inside them. When unsure,
 *    it is not offered.
 *  - The same pair is not offered again within a week (the log); the day it
 *    was offered it keeps showing, so a reload does not change the screen.
 *  - Every offer and answer is logged ('brain.explore') with the rate it was
 *    offered at, so later learning can weight each answer by how likely the
 *    offer was (the propensity).
 *
 * Pure.
 */
import { BREACH_DAYS, CONSULTANTS } from './casebook.js';
import { PRIVATE_LEVERS, moveKind } from './record.js';
import { URGENT_SOURCES } from './signals.js';
import { fnv1a32 } from './train/dataset.js';
import { ROOM_MIN } from './network-ranker.js';

export const EXPLORE_VERSION = 'explore-1';
/** The share of days a second choice is offered. */
export const EXPLORE_RATE = 0.1;
/** Answered calls a room needs before anything is offered. */
export const EXPLORE_MIN_ANSWERED = ROOM_MIN;
/** Log entries kept ('brain.explore'). */
export const EXPLORE_MAX = 200;
/** Moves from the top the alternative is looked for in, the lead included. */
export const EXPLORE_TOP = 4;
/** Days before the same pair may be offered again. */
export const EXPLORE_GAP_DAYS = 7;
/** Offers needed before Sous says anything about them. */
export const EXPLORE_FACT_MIN = 5;
export const EXPLORE_ACTS = ['offered', 'taken', 'passed'];
export const EXPLORE_SAY = 'You could also try this one. Trying it now and then is how I learn which works better here.';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
const msOf = (iso) => Date.parse(`${iso}T12:00:00Z`);
const validDay = (x) => typeof x === 'string' && ISO.test(x) && Number.isFinite(msOf(x)) && new Date(msOf(x)).toISOString().slice(0, 10) === x;
const daysBetween = (a, b) => Math.round((msOf(b) - msOf(a)) / DAY_MS);

const consultantOf = (topic) => CONSULTANTS.find((c) => c.topic === topic) || null;

/** Urgent: an open loop, something noticed, today's decision, or a move marked urgent. Never reordered, never explored. */
export const isUrgent = (m) => !m || !!m.urgent || !!m.loop || URGENT_SOURCES.includes(m.source);

const PRICE_WORDS = /\b(price|prices|priced|pricing|raise|charge|menu price)\b|\$\d/i;
/** A price move, or any move on a price-setting lever. */
function priceLike(m) {
  const c = consultantOf(m?.topic);
  if (c && PRIVATE_LEVERS.includes(c.lever)) return true;
  if ((m?.moveKind || moveKind(m?.title)) === 'price') return true;
  if (PRICE_WORDS.test(String(m?.title || ''))) return true;
  return typeof m?.act?.id === 'string' && /^price:/.test(m.act.id);
}

/**
 * FNV-1a with the final mix lib/data/switchback.js uses: plain FNV-1a of
 * strings that differ only in the last characters (consecutive days) bunches,
 * so one room drew 6.5% of days and another 12.4%; mixed, each room lands near
 * EXPLORE_RATE (measured over 1,000 days in tests/explore.test.js).
 */
const mixed = (s) => {
  let h = fnv1a32(s);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
};

/** The day falls in the room's exploration days: a hash of the room and the day, under EXPLORE_RATE. */
export const exploreDay = (roomId, day) => mixed(`${EXPLORE_VERSION}:${roomId}:${day}`) / 2 ** 32 < EXPLORE_RATE;

/**
 * Is a move's act inside the room's fences? A move whose act carries no number
 * is. One that carries a number is only when the fences bound that number and
 * it sits inside them; any other number, or no fences, is unsure: no.
 */
export function insideFences(m, fences) {
  const act = m?.act && typeof m.act === 'object' ? m.act : {};
  const nums = Object.entries(act).filter(([, v]) => typeof v === 'number');
  if (!nums.length) return true;
  const f = fences?.f;
  if (!f || typeof f !== 'object') return false;
  for (const [k, v] of nums) {
    if (!Number.isFinite(v)) return false;
    if (k === 'servers') {
      const floor = act.service === 'dinner' ? Math.max(f.minAny ?? NaN, f.minDinner ?? NaN) : f.minAny;
      if (!Number.isFinite(floor) || v < floor) return false;
    } else if (k === 'par') {
      if (!Number.isFinite(f.maxPar) || v > f.maxPar) return false;
    } else return false;
  }
  return true;
}

/** A guardrail broken on this lever within BREACH_DAYS of today, anywhere in the casebook. */
function breached(lever, book, today) {
  if (!lever) return false;
  const cases = Array.isArray(book?.cases) ? book.cases : Array.isArray(book) ? book : [];
  return cases.some((c) => c && c.lever === lever && c.outcome === 'reversed' && (!validDay(c.ended) || !validDay(today) || (daysBetween(c.ended, today) >= 0 && daysBetween(c.ended, today) < BREACH_DAYS)));
}

/** Offered for this pair on an earlier day within the gap. The same day keeps showing. */
function offeredLately(log, leadId, altId, day) {
  return (Array.isArray(log) ? log : []).some((e) => e && e.act === 'offered' && e.id === leadId && e.alt === altId && validDay(e.day)
    && daysBetween(e.day, day) > 0 && daysBetween(e.day, day) < EXPLORE_GAP_DAYS);
}

/** Can this move be offered (or lead an offer)? Not urgent, a known lever, no price, inside the fences. */
const safe = (m, fences) => !isUrgent(m) && !!consultantOf(m?.topic) && !priceLike(m) && insideFences(m, fences);

/**
 * The moves, with a second choice offered on the lead on an exploration day.
 * Returns the same array (identity) unless every rule holds; then a new array
 * in the same order, where only the lead and the alternative carry new marks.
 * @param {any[]} moves the ranked moves (roomMoves())
 * @param {{ roomId: string, day: string, answered: number, log?: any[], fences?: any, book?: any, today?: string }} ctx
 *   `answered` the room's answered calls; `log` the saved 'brain.explore'; `fences` the saved 'fences';
 *   `book` the room's casebook (for guardrail breaks); `today` defaults to `day`
 */
export function exploreOffer(moves, { roomId, day, answered, log = [], fences = null, book = null, today } = {}) {
  if (!Array.isArray(moves) || moves.length < 2) return moves;
  if (!roomId || !validDay(day)) return moves;
  if (!(Number.isFinite(answered) && answered >= EXPLORE_MIN_ANSWERED)) return moves;
  if (!exploreDay(roomId, day)) return moves;
  const lead = moves[0];
  if (!lead?.id || !safe(lead, fences)) return moves;
  const t = validDay(today) ? today : day;
  const leadKind = lead.moveKind || moveKind(lead.title);
  const alt = moves.slice(1, EXPLORE_TOP).find((m) => m?.id && m.id !== lead.id && safe(m, fences)
    && (m.topic === lead.topic || (m.moveKind || moveKind(m.title)) === leadKind)
    && !breached(consultantOf(m.topic)?.lever, book, t)
    && !offeredLately(log, lead.id, m.id, day));
  if (!alt) return moves;
  return moves.map((m) => (m === lead ? { ...m, explore: { alt: alt.id, rate: EXPLORE_RATE, day, say: EXPLORE_SAY } } : m === alt ? { ...m, exploreOf: lead.id } : m));
}

/**
 * Log an offer or an answer ('brain.explore'): newest first, at most
 * EXPLORE_MAX, one entry per id, alternative, day and act. Ids and dates only.
 * @param {any[]} log @param {{ id: string, alt: string, day: string, act: 'offered'|'taken'|'passed' }} e @param {number} now
 */
export function addExplore(log, { id, alt, day, act } = {}, now) {
  const list = Array.isArray(log) ? log : [];
  const ok = (s) => typeof s === 'string' && s.length > 0 && s.length <= 120;
  if (!ok(id) || !ok(alt) || !validDay(day) || !EXPLORE_ACTS.includes(act) || !Number.isFinite(now)) return list;
  if (list.some((e) => e && e.id === id && e.alt === alt && e.day === day && e.act === act)) return list;
  return [{ id, alt, day, act, at: new Date(now).toISOString() }, ...list].slice(0, EXPLORE_MAX);
}

/**
 * Log an offer as soon as it is shown ('brain.explore' 'offered'), answered or
 * not: every offer made has to be in the log, or the 1 / propensity weighting
 * leans toward offers people engaged with, and an ignored pair could be offered
 * again inside EXPLORE_GAP_DAYS. Only the lead carries the offer, so only the
 * lead logs it; once per id, alternative and day. The same log back otherwise.
 * @param {any[]} log the saved 'brain.explore' @param {any} move a move as shown @param {number} now
 */
export function offerShown(log, move, now) {
  const e = move?.explore;
  if (!move?.id || !e?.alt || !validDay(e.day)) return Array.isArray(log) ? log : [];
  return addExplore(log, { id: String(move.id), alt: String(e.alt), day: e.day, act: 'offered' }, now);
}

/**
 * Counts from the log, with the rate each offer was made at kept as its
 * propensity: a later learner weights each answer by 1 / propensity.
 * `byKind` is keyed by the alternative's id (ids name a check or a plan, never a title).
 * @param {any[]} log
 */
export function exploreStats(log) {
  const out = { offered: 0, taken: 0, passed: 0, byKind: {}, propensity: EXPLORE_RATE, weight: 1 / EXPLORE_RATE };
  for (const e of Array.isArray(log) ? log : []) {
    if (!e || !EXPLORE_ACTS.includes(e.act) || typeof e.alt !== 'string') continue;
    out[e.act] += 1;
    const k = (out.byKind[e.alt] ??= { offered: 0, taken: 0, passed: 0 });
    k[e.act] += 1;
  }
  return out;
}

/** What Sous says about its second choices. Null below EXPLORE_FACT_MIN offers. */
export function exploreFact(stats) {
  if (!stats || !(stats.offered >= EXPLORE_FACT_MIN)) return null;
  const { offered, taken, passed } = stats;
  return {
    id: 'learn:explore', topic: 'track', label: 'Trying a second choice', go: 'consultants',
    text: `Now and then I offer a second choice next to my first, so I learn which works better here. I offered one ${offered} times. You tried it ${taken} times and passed ${passed} times. I only offer it on things that are not urgent, never on prices, and I never change anything myself.`,
    say: `Sometimes I offer a second choice, to learn what works here. You tried ${taken} of ${offered}.`,
    todo: 'If a second choice looks good, try it. Either answer teaches me.',
  };
}
