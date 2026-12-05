/**
 * The brain, wired together: the few joins the browser and the server must
 * make the same way, so a move is ranked, a room is typed and an accountant's
 * clients are read identically wherever it happens.
 *
 *  - `applyFormats()` puts the kind of place a person chose ('brain.format')
 *    on a room's profile, so every reader of `d.profile` sees it.
 *  - `rankerExamples()` / `moveExample()` turn the room's own taps
 *    ('brain.signals'), its call log and its casebook into the rows the learned
 *    ranking is fitted on and scores (lib/ai/ranker.js).
 *  - `brainRank()` is the order moves are put in after the room's own record
 *    (rankMoves): the kind of place, then what the person taps, then the learned
 *    ranking, only when it has earned its place.
 *  - `brainFor()` is the room's learning in one object, for GET /api/brain and
 *    the Consultants screen.
 *  - `clientBooks()` is one row per group a person keeps the books of.
 *
 * Nothing here states a dollar figure of its own: counts come from the saved
 * logs, and money comes from the verified record (lib/data/verified-record.js)
 * with its Bookable claim. The tap log never leaves the room: it is not part
 * of a shared record. Pure.
 */
import { can } from '../auth/roles.js';
import { verifiedRecord } from '../data/verified-record.js';
import { CONSULTANTS } from './casebook.js';
import { evidenceFor } from './evidence.js';
import { formatCalls, formatProfile, hiddenPagesFor, leversFor, rankByFormat } from './formats.js';
import { networkRank, pickNetworkRanker, toNetworkExample } from './network-ranker.js';
import { rankByOutcomes } from './outcomes.js';
import { evaluateRanker, learnedRank, pickRanker } from './ranker.js';
import { FORMATS, formatOf, moveKind, situationOf } from './record.js';
import { callsFrom, rankBySignals, signalLessons, signalStats, trustOf } from './signals.js';

export const BRAIN_VERSION = 'brain-1';

/* ------------------------------------------------------------------ the kind of place */

/**
 * The saved kinds of place, by room, from the saved actions as the client and
 * the server hold them ({ [roomId]: { 'brain.format': { format } } }).
 * @returns {Record<string, string>}
 */
export function savedFormats(actions) {
  const out = {};
  for (const [roomId, keys] of Object.entries(actions && typeof actions === 'object' ? actions : {})) {
    const f = keys?.['brain.format']?.format;
    if (typeof f === 'string' && FORMATS[f]) out[roomId] = f;
  }
  return out;
}

/**
 * The dataset with each room's chosen kind of place on its profile. A room
 * with no choice is left exactly as it was (and reads as full service), and
 * the same dataset object comes back when nothing changes, so nothing derived
 * from it is worked out twice. No figure depends on the kind of place.
 * @param {any} ds an applied dataset (applyInputs)
 * @param {Record<string, string | { format?: string }>} byRoom room id → format id
 */
export function applyFormats(ds, byRoom) {
  let out = ds;
  for (const [id, v] of Object.entries(byRoom && typeof byRoom === 'object' ? byRoom : {})) {
    const f = typeof v === 'string' ? v : v?.format;
    const room = ds?.rooms?.[id];
    if (!room || typeof f !== 'string' || !FORMATS[f] || room.profile?.format === f) continue;
    if (out === ds) out = { ...ds, rooms: { ...ds.rooms } };
    out.rooms[id] = { ...room, profile: { ...room.profile, format: f } };
  }
  return out;
}

/* ------------------------------------------------------------------ the learned ranking's rows */

const TOPICS = new Set(CONSULTANTS.map((c) => c.topic));
/** A logged value ("$1,240", "about $85 a week") as dollars a week; null when it holds no dollar figure. */
const dollars = (v) => {
  const m = /\$\s?([\d,]+(?:\.\d+)?)/.exec(String(v ?? ''));
  const n = m ? Number(m[1].replace(/,/g, '')) : NaN;
  return Number.isFinite(n) ? n : null;
};
const weekNet = (d) => (Number.isFinite(d?.week?.net) && d.week.net > 0 ? d.week.net : null);
/** Of this area's tests with a clear result, the share that held up. Null with none. */
const heldShare = (book, topic) => {
  const r = (book?.consultants || []).find((k) => k.topic === topic)?.record;
  return r && r.reads > 0 ? r.held / r.reads : null;
};

/**
 * One move as the ranking sees it (no label): its area, the kind of move, how
 * often this person approves that kind, how this area's tests ended, and the
 * estimate as a share of weekly sales.
 * @param {any} m a move (sousMoves) @param {any} d a derived room
 * @param {{ stats?: any, book?: any }} [ctx] `stats` from signalStats(); `book` the room's casebook
 */
export function moveExample(m, d, { stats = {}, book = null } = {}) {
  if (!m?.topic || !TOPICS.has(m.topic)) return null;
  const kind = m.moveKind || moveKind(m.title);
  const net = weekNet(d);
  const est = dollars(m.value);
  return { topic: m.topic, kind, trust: trustOf(stats, m.topic, kind), netHeld: heldShare(book, m.topic), est: est != null && net ? est / net : null, claim: m.claim || 'none' };
}

/**
 * The room's answered calls as rows to learn from, oldest first: label 1 for a
 * call the person approved, label 0 for one they set aside or ignored (shown
 * on IGNORE_DAYS different days, never opened, never answered). Only calls the
 * ranking can actually reorder are rows: a call that came from something
 * urgent (noticed, today's decision, an open loop) keeps its place whatever
 * the model says, so it would only teach the model to tell urgent from not.
 * `trust` is how the person had answered that kind of call *before* this one,
 * so no row is explained by its own answer. The estimate and claim come from
 * the call log ('sous.calls') as they stood when the call was made.
 * @param {any} d a derived room
 * @param {{ signals?: any[], calls?: any[], book?: any }} [ctx] the saved 'brain.signals' and 'sous.calls', and the room's casebook
 */
export function rankerExamples(d, { signals = [], calls = [], book = null } = {}) {
  const net = weekNet(d);
  const logged = new Map((Array.isArray(calls) ? calls : []).map((c) => [c.id, c]));
  const answered = (c) => c.state === 'approved' || c.state === 'aside';
  const rows = callsFrom(Array.isArray(signals) ? signals : [])
    .filter((c) => !c.urgent && TOPICS.has(c.topic) && (answered(c) ? Number.isFinite(c.hours) : c.state === 'ignored' && !c.opened))
    .map((c) => ({ ...c, t: answered(c) ? Date.parse(c.first) + c.hours * 36e5 : Date.parse(c.ignoredAt) }))
    .filter((c) => Number.isFinite(c.t))
    .sort((a, b) => a.t - b.t);
  const seen = {};
  return rows.map((c) => {
    const key = `${c.topic}:${c.kind}`;
    const prior = (seen[key] ??= { approved: 0, answered: 0 });
    const trust = (prior.approved + 1) / (prior.answered + 2);
    const label = c.state === 'approved' ? 1 : 0;
    // Trust is built from answers only, as signalStats() builds it: an ignored call is a row, not an answer.
    if (answered(c)) { prior.answered += 1; prior.approved += label; }
    const call = logged.get(c.id);
    const est = dollars(call?.value);
    return { topic: c.topic, kind: c.kind, trust, netHeld: heldShare(book, c.topic), est: est != null && net ? est / net : null, claim: call?.claim || 'none', weekday: new Date(c.t).getUTCDay(), label, at: new Date(c.t).toISOString() };
  });
}

/**
 * Order moves by what the brain has learned, after the room's own record has
 * had its say (rankMoves in lib/ai/learn.js): the kind of place first, then
 * what this person approves and passes on, then what the group's measured
 * results showed made money (`outcomes`, lib/ai/outcomes.js: results before
 * taps' learned model, and only past OUTCOME_MIN clear reads per kind), then
 * the learned ranking, used only when it beat the rules on calls it had not
 * seen. Nothing urgent ever moves. With `outcomes` null or empty the order is
 * exactly as before.
 *
 * `network.ranker` (docs/NETWORK_LAYER.md 4.2): a network ranking trained on
 * other groups only, passed by the server for a real group's room, never a
 * sample. It is used instead of the room's own learned ranking, never with it,
 * and only when pickNetworkRanker() says it ordered this room's own answered
 * calls better. With no network ranking passed, the order is exactly as before.
 * @param {any[]} moves already through rankMoves @param {any} d a derived room
 * @param {{ signals?: any[], calls?: any[], book?: any, network?: { ranker?: any } | null, outcomes?: any }} [ctx] `outcomes` outcomeStats() of a real group's tests (lib/ai/learning.js outcomesFor)
 */
export function brainRank(moves, d, { signals = [], calls = [], book = null, network = null, outcomes = null } = {}) {
  const stats = signalStats(Array.isArray(signals) ? signals : []);
  const tapped = rankBySignals(rankByFormat(moves, d?.profile), stats);
  const byTaps = outcomes ? rankByOutcomes(tapped, outcomes) : tapped;
  const examples = rankerExamples(d, { signals, calls, book });
  const pick = pickRanker(examples);
  if (network?.ranker) {
    const situation = situationOf(d);
    const net = pickNetworkRanker(examples, network.ranker, situation, { roomReport: pick.report });
    if (net.use) return networkRank(byTaps, (m) => { const ex = moveExample(m, d, { stats, book }); return ex ? toNetworkExample(ex, situation) : null; }, net);
  }
  return learnedRank(byTaps, (m) => moveExample(m, d, { stats, book }), pick);
}

/* ------------------------------------------------------------------ the room's learning, in one object */

/**
 * What the brain holds for one room: the kind of place and the calls it can
 * make there, what the person's taps have taught it, whether approved changes
 * show in the data, and which ranking is in use. Counts only.
 * @param {any} d a derived room
 * @param {Record<string, any>} saved the room's saved decisions
 * @param {{ tasks?: any[], book?: any }} [ctx]
 */
export function brainFor(d, saved = {}, { tasks = [], book = null } = {}) {
  const signals = Array.isArray(saved?.['brain.signals']) ? saved['brain.signals'] : [];
  const stats = signalStats(signals);
  const ev = evidenceFor(tasks, d?.id, { room: d?.room });
  const f = formatProfile(d?.profile);
  return {
    version: BRAIN_VERSION,
    format: { id: formatOf(d?.profile), label: f.label, blurb: f.blurb, grain: f.grain, chosen: !!(d?.profile?.format && FORMATS[d.profile.format]), levers: leversFor(d?.profile), lead: f.lead, hiddenPages: hiddenPagesFor(d?.profile) },
    formatCalls: formatCalls(d),
    signals: { count: signals.length, calls: callsFrom(signals).length, stats, lessons: signalLessons(stats) },
    evidence: { counts: ev.counts, checked: ev.checked, rate: ev.rate, rows: ev.rows },
    ranker: evaluateRanker(rankerExamples(d, { signals, calls: saved?.['sous.calls'], book })),
  };
}

/* ------------------------------------------------------------------ an accountant's clients */

/**
 * One row per group a person belongs to *and* whose books their role there may
 * read (`books.view`), with that group's verified weekly total and what has
 * accrued this month so far, from the verified record. A group the person is
 * not a member of is never in `groups`, so it can never be in the answer.
 * @param {{ id: string, name: string, role: string, sample?: boolean, rooms?: { id: string, name: string }[], windows?: any[] }[]} groups
 *   the person's own memberships, each with that group's rooms and test windows
 * @param {string} asOf YYYY-MM-DD
 */
export function clientBooks(groups, asOf) {
  return (Array.isArray(groups) ? groups : []).filter((g) => g && g.id && can(g.role, 'books.view')).map((g) => {
    const rec = verifiedRecord({ group: { name: g.name }, rooms: g.rooms || [], windows: g.windows || [], asOf, sample: !!g.sample });
    const month = rec.totals.months.find((m) => m.period === asOf.slice(0, 7));
    return {
      id: g.id, name: g.name, role: g.role, sample: !!g.sample, stamp: rec.stamp, asOf: rec.asOf,
      weeklyCents: rec.totals.weeklyCents, monthCents: month ? month.cents : 0, month: asOf.slice(0, 7), toDateCents: rec.totals.toDateCents,
      holding: rec.totals.holdingCount, reversed: rec.totals.reversedCount, claim: rec.claim, claimLabel: rec.claimLabel,
    };
  });
}
