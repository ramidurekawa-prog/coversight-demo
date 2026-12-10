/**
 * Every tap teaches Sous. A signal is one thing a person did with one call
 * Sous made: it was shown, they opened it, they approved it, they changed it
 * first, or they set it aside. The log of those signals is the room's own
 * record of what this person wants to hear about.
 *
 * "Approved" means the person committed: they confirmed the approval sheet or
 * took the draft to send. Pressing a button that only opens the sheet, the
 * draft or a screen is 'opened', never an approval.
 *
 *  - the log: `addSignal()` keeps it newest first and capped (by count and by
 *    size); being shown or opened counts once per call per day, so a screen
 *    that redraws ten times teaches nothing extra. The day is the room's own
 *    day (`day`, passed by the caller), so a dinner service that crosses
 *    midnight UTC is still one day
 *  - the calls: `callsFrom()` folds the log into one row per call, with how
 *    it ended (approved, set aside, ignored, still open) and how long the
 *    answer took
 *  - what it adds up to: `signalStats()` per area and kind of move ("labor
 *    cuts"), with a trust score that starts in the middle and only moves as
 *    answers come in
 *  - what Sous does with it: `signalLessons()` says it in plain sentences,
 *    `signalFact()` makes it a record Sous answers from, and
 *    `rankBySignals()` puts the kinds this person approves first and the
 *    kinds they pass on last among suggestions; anything urgent, and anything
 *    the room's own record already ranked, keeps its exact place
 *
 * Pure. Nothing here invents a figure: every count is a count of rows in the
 * saved log, and no dollar is stated at all. Learning here is memory, never
 * retraining, and it never approves, starts or changes anything: a person's
 * tap does (it only changes the order Sous offers things in).
 */
import { moveKind } from './record.js';

export const SIGNALS_VERSION = 'signals-1';
/** How many signals the log keeps, newest first. */
export const SIGNALS_MAX = 400;
/** The most the log may weigh as JSON, so it fits the usual limit on a saved decision (server/actions.ts). Oldest entries go first. */
export const SIGNALS_BYTES = 18_000;
/** Where a call came from when that makes it urgent: these are never reordered, so they teach the ranking nothing. */
export const URGENT_SOURCES = ['noticed', 'today', 'loop'];
export const SIGNAL_ACTS = ['shown', 'opened', 'approved', 'edited', 'aside'];
/**
 * Why a person set a call aside, one tap (engine pass, 2026-12-10). "Not now"
 * and "Already doing it" are not a no, so they teach the ranking nothing and
 * the call stays open; "Can't do it here" and "Not for us" are a no; "The
 * numbers look off" is a no to the figure, counted apart so Sous can say so.
 */
export const ASIDE_WHY = ['later', 'doing', 'cant', 'numbers', 'not_us'];
/** Asides that are not a no. */
export const SOFT_ASIDE = ['later', 'doing'];
/** A call shown on this many different days with no answer counts as ignored. */
export const IGNORE_DAYS = 3;
/** Answers a kind of move needs before Sous says it has learned anything, or reorders on it. */
export const LEARN_MIN = 3;
/** Trust at or above `high` moves a kind earlier; at or below `low`, later. */
export const TRUST = { high: 0.7, low: 0.3, unknown: 0.5 };

const ONCE_A_DAY = new Set(['shown', 'opened']);
const ANSWERS = new Set(['approved', 'aside']);
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The day a signal belongs to: the room's own day when the caller gave one, else the date of its ISO time (UTC). The same log reads the same everywhere. */
const dayOf = (s) => (ISO_DAY.test(s?.day) ? s.day : String(s?.at).slice(0, 10));
const rows = (log) => (Array.isArray(log) ? log : []).filter((s) => s && s.id && s.topic && SIGNAL_ACTS.includes(s.act) && Number.isFinite(Date.parse(s.at)));
const keyOf = (topic, kind) => `${topic}:${kind}`;
const round1 = (n) => Math.round(n * 10) / 10;
const median = (list) => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/* ------------------------------------------------------------------ the log */

/**
 * Add one signal to the log, newest first, capped at SIGNALS_MAX entries and
 * SIGNALS_BYTES of JSON (the oldest are dropped). Returns the same array when
 * there is nothing new to keep: a signal with no call id, area or known act; a
 * call already shown (or opened) that day; or the same answer tapped twice in
 * a row.
 * @param {any[]} log the saved signals
 * @param {{ id: string, topic: string, title?: string, kind?: string, act: string, day?: string, src?: string }} signal
 *   `kind` defaults to moveKind(title); `day` is the room's own day (YYYY-MM-DD) when the tap happened, kept so
 *   "once a day" and "ignored" count the restaurant's days, not UTC dates; `src` is where the call came from
 *   (the move's source, or 'loop'), kept only when it makes the call urgent (URGENT_SOURCES)
 * @param {number} [now]
 * @returns {{ id: string, topic: string, kind: string, act: string, at: string, day?: string, src?: string }[]}
 */
export function addSignal(log, { id, topic, title, kind, act, day, src, why } = {}, now = Date.now()) {
  const list = Array.isArray(log) ? log : [];
  if (!id || !topic || !SIGNAL_ACTS.includes(act) || !Number.isFinite(now)) return list;
  const at = new Date(now).toISOString();
  const next = { id: String(id), topic: String(topic), kind: String(kind || moveKind(title)), act, at, ...(ISO_DAY.test(day) ? { day } : {}), ...(URGENT_SOURCES.includes(src) ? { src } : {}), ...(act === 'aside' && ASIDE_WHY.includes(why) ? { why } : {}) };
  const mine = list.filter((s) => s?.id === id);
  if (ONCE_A_DAY.has(act) && mine.some((s) => s.act === act && dayOf(s) === dayOf(next))) return list;
  const lastAnswer = mine.find((s) => ANSWERS.has(s.act));
  if (ANSWERS.has(act) && lastAnswer?.act === act && (lastAnswer.why ?? null) === (next.why ?? null)) return list;
  return trim([next, ...list]);
}

/**
 * The tap for a move, as every screen records it (components/sous.jsx useTap):
 * the call's id (at most 120 characters), its area, its title and kind, the
 * act, the room's own day and where it came from. The rule for `act` is the
 * same everywhere: 'opened' when the person opens the sheet, the draft or the
 * screen; 'approved' only where they commit (the approval sheet's confirm, or
 * taking the draft to send); 'aside' when they set it aside. A conversation's
 * chosen option is a move like any other (lib/ai/converse.js talkMove).
 * @param {{ id: string, topic: string, title?: string, moveKind?: string, loop?: boolean, source?: string }} m
 * @param {string} act
 * @param {string} [day] YYYY-MM-DD, the room's own day
 * @param {string} [why] on an aside, one of ASIDE_WHY
 */
export function tapFor(m, act, day, why) {
  if (!m?.id || !m.topic || !SIGNAL_ACTS.includes(act)) return null;
  return { id: String(m.id).slice(0, 120), topic: m.topic, title: m.title, ...(m.moveKind ? { kind: m.moveKind } : {}), act, ...(day ? { day } : {}), src: m.loop ? 'loop' : m.source, ...(act === 'aside' && ASIDE_WHY.includes(why) ? { why } : {}) };
}

/**
 * Hold the log to SIGNALS_MAX entries and SIGNALS_BYTES. What goes first is
 * what teaches least: the oldest "shown" or "opened" of a call that already
 * has its answer. Only when none is left does the oldest entry go, whatever
 * it is. So a full log is mostly answers, which is what Sous learns from.
 */
function trim(log) {
  const out = [...log];
  let size = JSON.stringify(out).length;
  if (out.length <= SIGNALS_MAX && size <= SIGNALS_BYTES) return out;
  const answered = new Set(out.filter((s) => ANSWERS.has(s?.act)).map((s) => s.id));
  const drop = (i) => { size -= JSON.stringify(out[i]).length + 1; out.splice(i, 1); };
  for (let i = out.length - 1; i > 0 && (out.length > SIGNALS_MAX || size > SIGNALS_BYTES); i--) if (ONCE_A_DAY.has(out[i]?.act) && answered.has(out[i].id)) drop(i);
  while (out.length > 1 && (out.length > SIGNALS_MAX || size > SIGNALS_BYTES)) drop(out.length - 1);
  return out;
}

/**
 * What changes when a person answers: the newest answer's call and time, with
 * how many answers the log holds. A screen compares it to know when Sous has
 * something new to think about; being shown or opened never changes it, and
 * every new answer does, even when the log is full and an old answer falls off.
 * @param {any[]} log
 */
export function answerToken(log) {
  const list = (Array.isArray(log) ? log : []).filter((s) => s && s.act !== 'shown' && s.act !== 'opened');
  return list.length ? `${list.length}:${list[0].id}:${list[0].act}:${list[0].at}` : '';
}

/* ------------------------------------------------------------------ the calls */

/**
 * The log as one row per call, oldest call first.
 *  - `state`: the latest answer wins ('approved' or 'aside'); with no answer a
 *    call shown on IGNORE_DAYS or more different days is 'ignored', else 'open'
 *  - `hours`: from the call's first signal to that answer; null with no answer
 *  - `edited`: the person changed it at some point; `editedFirst`: they
 *    changed it and then approved it
 *  - `urgent`: the call came from something urgent (URGENT_SOURCES), so it is
 *    never reordered and is no example for the ranking
 *  - `ignoredAt`: when an unanswered call was shown for the IGNORE_DAYS-th day
 * `now` is accepted so callers pass one clock everywhere; a call's state
 * depends on the log alone (days it was shown), never on the time of reading.
 * @param {any[]} log
 * @param {number} [now]
 * @returns {{ id: string, topic: string, kind: string, first: string, shownDays: number, opened: boolean, edited: boolean, editedFirst: boolean, urgent: boolean, state: 'approved'|'aside'|'ignored'|'open', hours: number|null, ignoredAt: string|null }[]}
 */
export function callsFrom(log, now = Date.now()) {
  const by = new Map();
  for (const s of rows(log)) { if (!by.has(s.id)) by.set(s.id, []); by.get(s.id).push(s); }
  return [...by.values()].map((list) => {
    const sigs = [...list].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const first = sigs[0];
    // "Not now" and "Already doing it" are not an answer: the call stays open and teaches nothing.
    const answer = [...sigs].reverse().find((s) => ANSWERS.has(s.act) && !(s.act === 'aside' && SOFT_ASIDE.includes(s.why)));
    const days = new Map();
    for (const s of sigs) if (s.act === 'shown' && !days.has(dayOf(s))) days.set(dayOf(s), s.at);
    const shownDays = days.size;
    const state = answer ? answer.act : shownDays >= IGNORE_DAYS ? 'ignored' : 'open';
    const edits = sigs.filter((s) => s.act === 'edited');
    return {
      id: first.id, topic: first.topic, kind: first.kind || 'other', first: first.at, shownDays,
      opened: sigs.some((s) => s.act === 'opened'),
      edited: edits.length > 0,
      editedFirst: answer?.act === 'approved' && edits.some((s) => Date.parse(s.at) <= Date.parse(answer.at)),
      urgent: sigs.some((s) => URGENT_SOURCES.includes(s.src)),
      state,
      // Set aside because the figures looked wrong: a no to the number, not to the idea.
      doubted: state === 'aside' && answer?.why === 'numbers',
      hours: answer ? round1((Date.parse(answer.at) - Date.parse(first.at)) / 36e5) : null,
      ignoredAt: state === 'ignored' ? [...days.values()][IGNORE_DAYS - 1] : null,
    };
  }).sort((a, b) => Date.parse(a.first) - Date.parse(b.first));
}

/* ------------------------------------------------------------------ what it adds up to */

/**
 * What the answers add up to, per area and kind of move, keyed "topic:kind".
 *  - `answered` = approved + aside (an ignored call is not an answer)
 *  - `trust` = (approved + 1) / (answered + 2): one half with nothing to go
 *    on, and one answer never swings it to all or nothing
 *  - `edited`: approved calls the person changed first; `opened`: calls opened
 *  - `decideHours`: the median hours approved calls took; null with none
 * @param {any[]} log
 * @param {number} [now]
 * @returns {Record<string, { topic: string, kind: string, calls: number, approved: number, aside: number, ignored: number, open: number, edited: number, opened: number, answered: number, trust: number, decideHours: number|null }>}
 */
export function signalStats(log, now = Date.now()) {
  const out = {};
  const took = {};
  for (const c of callsFrom(log, now)) {
    const k = keyOf(c.topic, c.kind);
    const r = (out[k] ??= { topic: c.topic, kind: c.kind, calls: 0, approved: 0, aside: 0, ignored: 0, open: 0, edited: 0, opened: 0, answered: 0, doubted: 0, trust: TRUST.unknown, decideHours: null });
    r.calls += 1;
    if (c.doubted) r.doubted += 1;
    r[c.state] += 1;
    if (c.editedFirst) r.edited += 1;
    if (c.opened) r.opened += 1;
    if (c.state === 'approved') (took[k] ??= []).push(c.hours);
  }
  for (const [k, r] of Object.entries(out)) {
    r.answered = r.approved + r.aside;
    r.trust = (r.approved + 1) / (r.answered + 2);
    const m = median(took[k] || []);
    r.decideHours = m === null ? null : round1(m);
  }
  return out;
}

/** How far this person goes along with a kind of move in an area, 0 to 1. One half when Sous has nothing to go on. */
export function trustOf(stats, topic, kind) {
  const t = stats?.[keyOf(topic, kind)]?.trust;
  return Number.isFinite(t) ? t : TRUST.unknown;
}

/* ------------------------------------------------------------------ in plain words */

const AREA = { labor: 'labor', menu: 'menu', purchasing: 'purchasing', stock: 'inventory', comps: 'register', seats: 'table', kitchen: 'kitchen', delivery: 'delivery', today: 'daily', data: 'data', plan: 'plan' };
const NOUN = { add: 'additions', cut: 'cuts', move: 'timing changes', par: 'par and order changes', price: 'price changes', policy: 'rule changes', other: 'calls' };
/** "labor cuts", "menu price changes": the area and the kind of move, the way a person would say it. */
export const signalName = (topic, kind) => `${AREA[topic] || String(topic).replace(/[_:]/g, ' ')} ${NOUN[kind] || NOUN.other}`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const learnedEnough = (r) => !!r && r.answered >= LEARN_MIN;

/**
 * What the answers have taught Sous, one plain sentence each, only for kinds
 * with LEARN_MIN answers or more. Kinds the person approves first, then the
 * ones they pass on, then the ones they change before approving.
 * @param {ReturnType<typeof signalStats>} stats
 * @returns {{ key: string, tone: 'good'|'quiet'|'info', text: string, then: string }[]}
 */
export function signalLessons(stats) {
  const list = Object.entries(stats || {}).filter(([, r]) => learnedEnough(r)).sort((a, b) => b[1].answered - a[1].answered || a[0].localeCompare(b[0]));
  const out = [];
  for (const [key, r] of list) if (r.trust >= TRUST.high) out.push({ key, tone: 'good', text: `You approve ${signalName(r.topic, r.kind)} (${r.approved} of ${r.answered}).`, then: 'They come earlier now.' });
  for (const [key, r] of list) if (r.trust <= TRUST.low) out.push({ key, tone: 'quiet', text: `You pass on ${signalName(r.topic, r.kind)} (${r.aside} of ${r.answered}).`, then: 'I offer them less.' });
  // Doubted twice: said apart from passing, because the fix is the data, not the idea.
  for (const [key, r] of Object.entries(stats || {}).sort((a, b) => a[0].localeCompare(b[0]))) if (r.doubted >= 2) out.push({ key: `${key}:doubted`, tone: 'info', text: `You set aside ${r.doubted} ${signalName(r.topic, r.kind)} because the numbers looked off.`, then: 'Tell me what looked wrong, or check the data behind them on the Data page.' });
  for (const [key, r] of list) if (r.approved >= LEARN_MIN && r.edited * 2 > r.approved) out.push({ key: `${key}:edited`, tone: 'info', text: `${cap(signalName(r.topic, r.kind))} usually get changed before you approve (${r.edited} of ${r.approved}).`, then: 'I start from what you changed.' });
  return out;
}

/**
 * What Sous has learned from this person's answers, as a record it can answer
 * from. Null until some kind of move has LEARN_MIN answers and a clear lean.
 * @param {ReturnType<typeof signalStats>} stats
 */
export function signalFact(stats) {
  const lessons = signalLessons(stats);
  if (!lessons.length) return null;
  const lead = lessons[0];
  return {
    // Filed with the track record: it is never the answer to "what have we saved".
    id: 'learn:signals', topic: 'track', label: 'Learning from you', go: 'consultants',
    text: `What your answers have taught me. ${lessons.map((l) => `${l.text} ${l.then}`).join(' ')} I only change the order I offer things in. Anything urgent stays first.`,
    say: `${lead.text} ${lead.then}`,
    todo: 'Keep approving or setting aside what I offer. Every answer teaches me.',
  };
}

/* ------------------------------------------------------------------ the order */

/**
 * Order suggestions by what this person's answers have shown, after
 * rankMoves() (lib/ai/learn.js) has ordered by what the room has proven.
 * Nothing urgent moves: a loop left open, something Sous noticed and today's
 * decisions keep their exact places, and so does anything the room's own
 * record already ranked (proven here, or set aside more than once). The rest
 * are sorted into the places the rest held: a kind this person approves
 * (trust at or above TRUST.high with LEARN_MIN answers) earlier, a kind they
 * pass on (trust at or below TRUST.low with LEARN_MIN answers) later, the
 * order otherwise kept. Each moved kind is tagged `learnedTap` so the screen
 * can say why. A move's kind is `m.moveKind` when set, else moveKind(m.title).
 * @param {any[]} moves
 * @param {ReturnType<typeof signalStats>} stats
 */
export function rankBySignals(moves, stats = {}) {
  const all = Array.isArray(moves) ? moves : [];
  const fixed = (m) => !m || !!m.loop || URGENT_SOURCES.includes(m.source) || m.learned?.kind === 'worked' || m.learned?.kind === 'skipped';
  const tag = (m) => {
    if (fixed(m)) return m;
    const kind = m.moveKind || moveKind(m.title);
    const r = stats?.[keyOf(m.topic, kind)];
    if (!learnedEnough(r)) return m;
    const name = signalName(r.topic, r.kind);
    if (r.trust >= TRUST.high) return { ...m, learnedTap: { kind: 'trusted', text: `You approved ${r.approved} of ${r.answered} ${name}, so I put this earlier.` } };
    if (r.trust <= TRUST.low) return { ...m, learnedTap: { kind: 'passed', text: `You set aside ${r.aside} of ${r.answered} ${name}, so I moved this down.` } };
    return m;
  };
  const score = (m) => (m.learnedTap?.kind === 'trusted' ? -1 : m.learnedTap?.kind === 'passed' ? 1 : 0);
  const tagged = all.map(tag);
  const free = tagged.map((m, i) => ({ m, i })).filter((x) => !fixed(x.m)).sort((a, b) => score(a.m) - score(b.m) || a.i - b.i);
  let n = 0;
  return tagged.map((m) => (fixed(m) ? m : free[n++].m));
}
