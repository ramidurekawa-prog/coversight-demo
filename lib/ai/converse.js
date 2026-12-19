/**
 * Sous's conversations: talking a decision through with an area's consultant,
 * the way a good consultant would. Pure, and complete with no AI at all: the
 * AI may only re-word a turn (aiBrief / aiReword), never add a figure.
 *
 * A conversation is a *thread*: one area, one stage, what the person told it
 * (slots), what was chosen. Each message moves it on one turn:
 *
 *   diagnose  the first message in an area: the finding that matters most and
 *             what it is worth, then the first question
 *   ask       one question at a time, each with quick answers to tap; typing
 *             works too. At most QUESTIONS_MAX, fewer when the data or the
 *             notebook already answers
 *   options   the choices with their downside, what each is worth (with its
 *             claim) and the one Sous would pick
 *   plan      the act ready to go: a draft to send, an approval sheet or a
 *             screen, and how we will know it worked
 *   follow    later: the data read again, and whether it worked
 *   done      it worked; a new message in the area starts again
 *
 * Any time: "why?" explains the last turn, "what else?" gives the next
 * finding, "start over" resets, "remember that ..." goes to the notebook, and
 * a question the conversation cannot take is answered the old way
 * (agentAnswer) so nothing regresses, with the open question kept on screen.
 * A message that clearly belongs to another area moves the conversation
 * there; the area it leaves is paused (`parked`, up to PARKED_MAX), and "back
 * to <area>" or "where were we?" picks it up at its open step with what the
 * person told it. A leading "ok" or "so" never pins a change of subject.
 *
 * Like a consultant across the table: each answer is heard back ("Got it: no
 * contract"), a shrug is read as "not sure" and said so, "what should I do?"
 * skips to the pick, pushback on a choice ("that won't work, the line is
 * slammed") sets that choice aside with the reason and offers the next one
 * (the reason is offered for the notebook, `suggestNote`, never written),
 * "none of those" asks which was tried, "which is worth the most?" compares
 * the choices on their own stakes and claims, and no sentence is said twice
 * in a row. Only a plain "I sent it" (or the tap) marks a plan done; "not yet"
 * never does. Another restaurant's prices are never guessed.
 *
 * Handoff: an option may carry `handoff: { area }` (a triage consultant such
 * as the whole-restaurant one). Picking it, when that area has a consultant,
 * starts that consultant in the same conversation: a new thread in its area
 * that keeps the log and what the person said (`from` names the area it came
 * from), and the turn says so in `turn.handoff`. With no consultant for the
 * area, the option is planned like any other (its act is a screen).
 *
 * Every turn is checked (validateTurn): a figure that is not in the facts or
 * a stake is dropped before the person sees it.
 *
 * Saving: a thread is plain JSON, bounded by THREAD_MAX. Keep it on the
 * server (a saved key), never trust one sent by a browser for figures:
 * readThread() cleans one read back from storage.
 */
import { agentAnswer } from './agents.js';
import { can } from '../auth/roles.js';
import { CLAIM_SAY, QUESTIONS_MAX, SAY_WORDS, figuresOk, figuresSourced, stakeSay, turnCorpus, validateTurn } from './consult/contract.js';
import { CONSULTANTS, consultantFor } from './consult/index.js';
import { asNote, noteFacts, respectNotes } from './learn.js';
import { PROMISE, firstSentence, pairsOk, sousFacts, sousNoticed, sousRole, sousSheet } from './sous.js';
import { money } from '../data/model.js';

export const THREAD_V = 1;
/** The longest a saved thread may be, as JSON characters. */
export const THREAD_MAX = 6000;
/** Rooms a person's saved conversations cover at once ('sous.thread'): the most recent are kept. */
export const TALK_ROOMS = 4;
/** Turns kept in a thread's log (each side counts). */
export const TURNS_KEEP = 12;
/** The longest a logged detail or a typed answer is kept. */
const KEEP_CHARS = { detail: 500, text: 240 };

const STAGES = ['diagnose', 'ask', 'options', 'plan', 'follow', 'done'];
const lowerFirst = (s) => String(s || '').charAt(0).toLowerCase() + String(s || '').slice(1);
const iso = (now) => new Date(now).toISOString();
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/* ------------------------------------------------------------------ what a message means */

const INTENT = {
  reset: /^(start (over|again)|reset|new topic|never ?mind|forget (it|that))\b/,
  why: /^(why|how come|show me why|explain( that| this)?|why (is that|that|this|do you ask|ask that|that one))\s*\??$/,
  more: /^(what else|anything else|more|next( one)?|other (findings|things)|keep going|what else (is there|do you see))\s*\??$/,
  follow: /\b(did it work|follow ?up|check (back|again|it)|any (news|change)|worked|did they|how did it go|what happened)\b/,
  other: /\b(other (choices|options)|something else|different (one|option)|go back|see the (other )?choices)\b/,
  agree: /^(yes|yeah|yep|sure|ok(ay)?|sounds good|do (that|it|this)|go( for it)?|let'?s do (it|that)|your pick|you pick|the (first|top|recommended) one|that one|the one you (said|picked)|whatever you think|up to you|you (decide|choose)|your call)\b/,
};
/**
 * "I sent it", said as a fact. Anchored, so "I'm not done yet" or "haven't
 * sent it" never counts, and refused when it says it has not happened.
 */
const SENT = /^((i|we|ok|okay|yes|yep|yeah|just|already|it'?s|its|all|so)\s+)*(sent( it| them)?|emailed( them| it)?|did it(?! work)|done|asked (them|him|her)|called (them|him|her)|finished|approved( it)?)\b/;
const NOT_YET = /\b(not|n'?t|haven'?t|hasn'?t|didn'?t|yet|will|tomorrow|later|going to|gonna|soon|tonight)\b/;
/** Words that lead a reply without meaning anything ("ok, back to delivery"). */
const FILLER_LEAD = /^((ok(ay)?|so|well|alright|right|wait|actually|hmm+|um+|uh+|and|oh|eh|cool|thanks|thank you)\b[\s,.!]*)+/;
/** A way back to an area left earlier. */
const BACK = /\b((go|get|come) back to|back to|return to|where were we|where we left off|as i was saying)\b/;
/** Words that say the person is changing the subject, not answering. */
const SWITCH_CUE = /\b(what about|how about|let'?s (talk|look) (about|at)|switch to|change (the )?subject|instead|actually)\b/;
const WHERE_WERE_WE = /\b(where were we|where we left off|as i was saying|back to (it|that|before|where we were))\b/;
/** Pushback on a choice: "that won't work", "the line is slammed", "we tried that". */
const OBJECT = /\b(won'?t work|will not work|doesn'?t work|does not work|not going to work|can'?t (do|spare|afford|have|get|move|change)|no way|not (going to|gonna) happen|(we )?tried (that|those|it|this)|already tried|too (busy|slammed)|slammed|buried|they never|never (give|gives|do|does|will)|(will|would|they'?ll|he'?ll|she'?ll|they will) quit|hates?|not here|not that( one)?|don'?t have (a|an|any|the|enough)|we only have|short ?staffed)\b/;
/** Every choice turned down. */
const NONE = /\b(none of (those|these|them)|neither|not those|nothing (here|there)|tried (all|both|those|them all))\b/;
/** "What should I do?": the consultant's own pick, now. */
const ADVISE = /^(what (should|would|do) (i|we|you) (do|suggest|recommend)|what do you (suggest|recommend|think i should do)|what would you do|what'?s your (advice|recommendation|pick)|your advice|what do i do( now)?)\b/;
/** The person did not follow the question. */
const CLARIFY = /^(what do you mean|what does that mean|i don'?t (understand|get it|follow)|huh|meaning|come again|what)\s*\??$/;
/** A shrug: read as "not sure" when the question offers that, and said so. */
const VAGUE = /^(idk|i dunno|dunno|i don'?t know|kinda|kind of|sort of|sorta|somewhat|whatever|meh|not really sure|i guess)\b/;
/** Leave a question unanswered and move on. */
const SKIP = /\b(skip( (this|that|it))?|next question|what else|(see|show)( me)? (the )?(other )?(choices|options)|go back|move on)\b/;
/** A refusal inside an answer: never written to the notebook as a lasting fact. */
const REFUSE = /\b(don'?t want|do not want|won'?t|not doing|rather not|no thanks)\b/;
/** A question about the records ("how much did we spend on labor?"): answered, and the open question waits. */
const FACTUAL = /^(how (much|many)|what (was|were|did)|when (did|was)|did we|do we have|who (worked|was))\b/;
const WH = /^(what|whats|how|hows|which|who|whos|when|where|wheres|why)\b/;
const ASKS = /\b(how (much|many|long)|what (does|would|will|is|are)|will it|would it|is it)\b/;
/** Other restaurants' prices: Sous reads this room's records only. */
const OTHERS = /\b(other restaurants?|competitors?|competition|everyone else|other places|places (near|around)|down the street|nearby)\b/;
/** "Which one makes me the most money?": the choices compared on what they carry. */
const BEST = [
  [/\b(most money|biggest|worth (the )?most|saves? (me )?(the )?most|most savings?|cheaper one|cheapest|best value|make (me )?the most|makes? me the most)\b/, 'value'],
  [/\b(quickest|fastest|easiest|least work|simplest)\b/, 'effort'],
  [/\b(safest|least risk|lowest risk|least risky)\b/, 'risk'],
];
/** Words a whole-message "yes, your pick" is made of; anything else and it is not plain agreement. */
const AGREE_WORDS = new Set(['yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'sounds', 'good', 'great', 'do', 'that', 'it', 'this', 'go', 'for', "let's", 'lets', 'your', 'you', 'pick', 'the', 'first', 'top', 'recommended', 'one', 'said', 'picked', 'please', 'then', 'fine', 'eh', 'whatever', 'think', 'up', 'to', 'decide', 'choose', 'call', 'with', 'yours', 'alright', 'perfect', 'go', 'ahead', 'lets']);
const AGREE_HEAD = /\b(yes|yeah|yep|yup|sure|ok|okay|good|great|do|go|pick|recommended|said|picked|whatever|decide|choose|call|yours|fine|alright|perfect|ahead)\b/;
/** A message that is plain agreement and nothing else: "yes", "sure, do that", "eh whatever you think". */
export function agrees(text) {
  const t = meaning(text);
  if (!t || !AGREE_HEAD.test(t)) return false;
  return t.split(' ').every((w) => AGREE_WORDS.has(w));
}
const ORD_INDEX = { first: 0, '1st': 0, one: 0, 1: 0, second: 1, '2nd': 1, two: 1, 2: 1, third: 2, '3rd': 2, three: 2, 3: 2, fourth: 3, '4th': 3, four: 3, 4: 3, fifth: 4, '5th': 4, five: 4, 5: 4 };
/** A message that is only a pick by position: "2", "the second one", "option 3", "no, the second". Never "a second cook". */
const ORD_PICK = /^(?:(?:no|nah|ok|okay|yes|yeah|sure|then|so|i'?ll take|i want|go with|let'?s (?:do|go with))\s+)*(?:the\s+|option\s+|choice\s+|number\s+)?(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|one|two|three|four|five|[1-5])(?:\s+(?:one|option|choice))?(?:\s+(?:please|then|i guess))?$/;
export function ordinalPick(text) {
  const m = meaning(text).match(ORD_PICK);
  return m ? ORD_INDEX[m[1]] : -1;
}
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
const isQuestion = (s) => /\?\s*$/.test(s) || /^(what|how|which|who|when|where|is|are|do|does|can|could|should|will|would)\b/.test(norm(s));
const meaning = (s) => norm(s).replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
/** The message without the words that only lead it ("ok, so ..."). */
const unlead = (s) => meaning(s).replace(FILLER_LEAD, '').trim();
/** Is a typed message a question, by its mark, its first word or a question inside it ("sure, but how much will it cost")? */
const asking = (s) => /\?\s*$/.test(s) || WH.test(unlead(s)) || ASKS.test(meaning(s));
/** A quick answer's word never counts when a negation comes just before it ("we don't have a contract"); a number does ("never below 4"). */
const NEG_BEFORE = /\b(not|don'?t|doesn'?t|never|without|isn'?t|aren'?t|haven'?t|didn'?t)\b(\s+[\w']+){0,2}\s*$/;
const NUMERIC = /^(\d|one\b|two\b|three\b|four\b|five\b|six\b|seven\b|eight\b|nine\b|ten\b)/;

/**
 * Which quick answer a typed message means, with how much of the message it
 * covers (0..1), or null. The answer whose words cover the most of the
 * message wins (all its matches added up), then the one that starts first,
 * so "no idea" is "not sure", not "no", and "no, we're free until June" is
 * "no contract", not "until". A match just after a negation ("we don't have
 * a contract") does not count. A label typed back is its answer, and so is a
 * pick by position ("the second one").
 */
export function answerHit(text, question) {
  const t = meaning(text);
  if (!t || !question?.answers) return null;
  let best = null;
  for (const a of question.answers) {
    if (t === meaning(a.label) || t === a.id) return { id: a.id, cover: 1 };
    let len = 0;
    let at = Infinity;
    for (const w of a.words || []) {
      for (const m of t.matchAll(new RegExp(w.source, w.flags.includes('g') ? w.flags : `${w.flags}g`))) {
        if (!m[0]) break;
        if (m.index > 0 && !NUMERIC.test(m[0]) && NEG_BEFORE.test(t.slice(0, m.index))) continue;
        len += m[0].length;
        at = Math.min(at, m.index);
      }
    }
    if (len && (!best || len > best.len || (len === best.len && at < best.at))) best = { id: a.id, at, len };
  }
  if (best) return { id: best.id, cover: Math.min(1, best.len / t.length) };
  const ord = ordinalPick(t);
  if (ord >= 0 && question.answers[ord]) return { id: question.answers[ord].id, cover: 1 };
  return null;
}

/** Which quick answer a typed message means, or null (answerHit without the cover). */
export function matchAnswer(text, question) {
  return answerHit(text, question)?.id ?? null;
}

/** What a typed answer says beyond the quick answer it matched: "yes, Pacific Seafood" → "Pacific Seafood". */
export function extraWords(text, question, answerId) {
  const a = question?.answers?.find((x) => x.id === answerId);
  let t = norm(text);
  if (!a || t === meaning(a.label)) return '';
  for (const w of a.words || []) { const m = t.match(w); if (m && m.index === 0) { t = t.slice(m[0].length); break; } }
  t = t.replace(/^[\s,.;:!-]+|[\s.!]+$/g, '');
  // A number alone ("two") is never a name: it is not kept as extra words.
  if (!t || /^(\d+|one|two|three|four|five|six|seven|eight|nine|ten)$/.test(meaning(t))) return '';
  // Keep the person's own capitals: find the same words in what they typed.
  const at = String(text).toLowerCase().lastIndexOf(t);
  return clean(at >= 0 ? String(text).slice(at, at + t.length) : t, KEEP_CHARS.text);
}

/** A word cut to its stem, so "weighing" meets "Weigh" and "cases" meets "case". */
const stem = (w) => w.replace(/(ing|ed|es|s)$/, '');
/** Words that never tell one choice from another. */
const STOP = new Set(['your', 'yours', 'with', 'from', 'that', 'this', 'them', 'they', 'their', 'what', 'have', 'will', 'then', 'into', 'more', 'less', 'about', 'over', 'back', 'just', 'pick', 'want', 'would', 'should', 'could', 'like', 'some', 'here', 'there', 'when', 'which', 'were', 'only', 'also', 'make', 'sure', 'okay', 'yeah', 'think', 'thing', 'things', 'whatever', 'please', 'guess', 'maybe', 'really', 'every', 'each', 'other', 'than', 'been', 'being', 'does', 'doing', 'done', 'work', 'works', 'won\'t', 'wont', 'can\'t', 'cant', 'don\'t', 'dont']);
const wordsOf = (s) => meaning(s).split(' ').filter((w) => w.length >= 4 && !STOP.has(w)).map(stem);
/** A title's own words, without the names in it (a supplier or app named mid-title): "pause Uber Eats" must not pick "Ask Uber Eats about a smaller plan". */
const titleWords = (title) => wordsOf(String(title || '').split(/\s+/).filter((w, i) => i === 0 || !/^[A-Z]/.test(w)).join(' '));

/**
 * Which option a typed message picks, or null: a pick by position ("2", "the
 * second one"), plain agreement ("yes", "your pick": the recommended), or
 * words of a title. Words every option shares (an app's name on each) do not
 * pick anything; a message with "but" or pushback in it is never agreement.
 */
export function matchOption(text, options, recommended = null) {
  const t = meaning(text);
  if (!t || !options?.length) return null;
  const byId = options.find((o) => o.id === t);
  if (byId) return byId.id;
  const ord = ordinalPick(t);
  if (ord >= 0) return options[ord]?.id ?? null;
  const shared = sharedWords(options);
  const mine = new Set(wordsOf(t));
  const scored = options.map((o) => ({ id: o.id, n: [...new Set(titleWords(o.title))].filter((w) => !shared.has(w) && mine.has(w)).length })).sort((a, b) => b.n - a.n);
  const short = t.split(' ').length <= 5;
  if (scored[0]?.n >= (short ? 1 : 2) && scored[0].n > (scored[1]?.n || 0) && !OBJECT.test(t)) return scored[0].id;
  if (agrees(t) && recommended) return recommended;
  return null;
}

/** Title words more than one option has: they tell no option apart. */
function sharedWords(options) {
  const seen = new Map();
  options.forEach((o) => new Set(titleWords(o.title)).forEach((w) => seen.set(w, (seen.get(w) || 0) + 1)));
  return new Set([...seen].filter(([, n]) => n > 1).map(([w]) => w));
}

/** The option a piece of pushback is about, by the words it shares with one option only (title, catch, what it is, its own objection words). */
function objectedOption(text, options) {
  const mine = new Set(wordsOf(text));
  const by = (textOf) => {
    const seen = new Map();
    options.forEach((o) => new Set(wordsOf(textOf(o))).forEach((w) => seen.set(w, (seen.get(w) || 0) + 1)));
    const scored = options.map((o) => ({ id: o.id, n: [...new Set(wordsOf(textOf(o)))].filter((w) => seen.get(w) === 1 && mine.has(w)).length })).sort((a, b) => b.n - a.n);
    return scored[0]?.n >= 1 && scored[0].n > (scored[1]?.n || 0) ? scored[0].id : null;
  };
  // Its title and own objection words first; then everything said about it.
  return by((o) => `${o.title} ${(o.objects || []).join(' ')}`) || by((o) => `${o.title} ${o.tradeoff || ''} ${o.say || ''} ${(o.objects || []).join(' ')}`);
}

/* ------------------------------------------------------------------ the thread */

/** Areas a conversation keeps paused at once, to come back to ("back to suppliers"). */
export const PARKED_MAX = 3;

/** A new conversation in an area. */
export function newThread(area, now = Date.now()) {
  return { v: THREAD_V, id: `t${Number(now).toString(36)}`, area, stage: 'diagnose', slots: {}, told: [], asked: [], open: null, chosen: null, shown: 0, turns: [], startedAt: iso(now) };
}

/** The parts of a thread kept while it is paused: where it was and what was said, not the log. */
function core(raw) {
  return {
    v: THREAD_V, id: clean(raw.id, 40) || 't0', area: clean(raw.area, 40), stage: STAGES.includes(raw.stage) ? raw.stage : 'diagnose',
    slots: Object.fromEntries(Object.entries(raw.slots && typeof raw.slots === 'object' ? raw.slots : {}).slice(0, 12).map(([k, v]) => [clean(k, 40), clean(v, KEEP_CHARS.text)])),
    told: (Array.isArray(raw.told) ? raw.told : []).slice(0, 8).map((x) => ({ id: clean(x?.id, 40), ask: clean(x?.ask, 200), answer: clean(x?.answer, KEEP_CHARS.text), ...(x?.note ? { note: clean(x.note, 240) } : {}) })),
    asked: (Array.isArray(raw.asked) ? raw.asked : []).slice(0, 8).map((x) => clean(x, 40)),
    open: raw.open ? clean(raw.open, 40) : null,
    chosen: raw.chosen && typeof raw.chosen === 'object' ? Object.fromEntries(Object.entries(raw.chosen).slice(0, 12).map(([k, v]) => [clean(k, 20), typeof v === 'number' ? v : clean(v, 200)])) : null,
    shown: Number.isInteger(raw.shown) ? Math.max(0, Math.min(raw.shown, 20)) : 0,
    ...(Array.isArray(raw.aside) && raw.aside.length ? { aside: raw.aside.slice(0, 8).map((x) => clean(x, 80)) } : {}),
    ...(raw.lean ? { lean: clean(raw.lean, 80) } : {}),
    startedAt: clean(raw.startedAt, 30),
    ...(raw.from ? { from: clean(raw.from, 40) } : {}),
  };
}

/** A thread read back from storage, cleaned and bounded, or null. */
export function readThread(raw) {
  if (!raw || typeof raw !== 'object' || raw.v !== THREAD_V || typeof raw.area !== 'string') return null;
  const parked = raw.parked && typeof raw.parked === 'object'
    ? Object.entries(raw.parked).filter(([, p]) => p && typeof p === 'object' && typeof p.area === 'string').slice(-PARKED_MAX).map(([k, p]) => [clean(k, 40), core(p)])
    : [];
  const t = {
    ...core(raw),
    turns: (Array.isArray(raw.turns) ? raw.turns : []).slice(-TURNS_KEEP).map((x) => (x?.by === 'you' ? { by: 'you', at: clean(x.at, 30), text: clean(x.text, KEEP_CHARS.text) } : { by: 'sous', at: clean(x?.at, 30), say: clean(x?.say, 400), ...(x?.detail ? { detail: clean(x.detail, KEEP_CHARS.detail) } : {}), ...(x?.why ? { why: clean(x.why, 300) } : {}), stage: STAGES.includes(x?.stage) ? x.stage : 'done', ...(x?.ask ? { ask: clean(x.ask, 40) } : {}) })),
    ...(parked.length ? { parked: Object.fromEntries(parked) } : {}),
  };
  return capThread(t);
}

/** Keep a thread under THREAD_MAX: oldest turns go first, then paused areas, then old answers' wording. */
export function capThread(t) {
  const out = { ...t, turns: t.turns.slice(-TURNS_KEEP) };
  while (JSON.stringify(out).length > THREAD_MAX && out.turns.length) out.turns = out.turns.slice(1);
  while (JSON.stringify(out).length > THREAD_MAX && out.parked && Object.keys(out.parked).length) {
    const rest = Object.entries(out.parked).slice(1);
    if (rest.length) out.parked = Object.fromEntries(rest); else delete out.parked;
  }
  while (JSON.stringify(out).length > THREAD_MAX && out.told.length) out.told = out.told.slice(1);
  return out;
}

/** Stages worth coming back to. */
const PAUSABLE = ['ask', 'options', 'plan', 'follow'];

/**
 * Move the conversation to another area: the one it leaves is paused (its
 * answers, its open question, its choice), and an area paused earlier is
 * picked up where it was. `resumed` says which.
 */
function moveTo(t, area, now) {
  const parked = { ...(t?.parked || {}) };
  if (t && t.area !== area && PAUSABLE.includes(t.stage)) { delete parked[t.area]; parked[t.area] = core(t); }
  const back = parked[area] || null;
  delete parked[area];
  const keep = Object.entries(parked).slice(-PARKED_MAX);
  const extra = keep.length ? { parked: Object.fromEntries(keep) } : {};
  if (back) return { thread: { ...back, turns: [], ...extra }, resumed: true };
  return { thread: { ...newThread(area, now), ...extra }, resumed: false };
}

/**
 * What the person told Sous in this conversation, and what was chosen, as
 * records (the noteFacts shape), so answers and the AI can use them.
 */
export function threadFacts(thread) {
  if (!thread) return [];
  const out = (thread.told || []).map((x) => ({ id: `told:${x.id}`, topic: 'notes', label: 'You told me', go: '', text: `${x.ask} You said: ${x.answer}.`, say: `You told me: ${x.answer.replace(/[.!?]$/, '')}.` }));
  const c = thread.chosen;
  if (c?.title) {
    const price = Number.isFinite(c.price) ? ` ${c.item} was ${money(c.price, { cents: true })} a ${c.unit || 'unit'} then.` : '';
    out.push({ id: 'told:chosen', topic: 'notes', label: 'What we chose', go: '', text: `On ${String(c.at || '').slice(0, 10)} we chose: ${c.title}.${price}`, say: `We chose: ${lowerFirst(c.title)}.` });
  }
  return out;
}

/**
 * A lasting thing the person said in this conversation, worded for the room's
 * notebook ("We have a price deal with Bay Fish Co.: until June"), or null.
 * The caller saves it with addNote() under 'sous.notes'; Sous never does.
 */
export function promoteNote(thread, questionId) {
  return thread?.told?.find((x) => x.id === questionId)?.note || null;
}

/* ------------------------------------------------------------------ routing */

/**
 * Which consultant a message is for. An ongoing thread keeps the message
 * unless it clearly belongs to another area; a question nothing matches goes
 * to the general answer, and the thread waits.
 *
 * In order: a tap stays; "back to <area>" goes there (and "where were we?" to
 * the area paused last); a reply that is mostly one of the open question's
 * quick answers stays; a shrug ("idk, ...") to an open question stays;
 * pushback while the choices or the plan are up stays (it is about them); a
 * question about the records mid-question gets the general answer and the
 * question waits; another area that clearly owns the message takes it (a
 * leading "ok" or "so" does not pin it); "why?", "yes", "what should I do?"
 * stay; any other question nothing owns gets the general answer.
 * @returns {{ area: string, consultant: any | null, switched: boolean }}
 */
export function route(message, consultants = CONSULTANTS, thread = null, question = null) {
  const text = typeof message === 'string' ? message : message?.text || '';
  const live = thread && thread.stage !== 'done' ? consultantFor(thread.area, consultants) : null;
  const stay = live ? { area: live.area, consultant: live, switched: false } : null;
  if (live && typeof message === 'object' && message && (message.answer || message.pick)) return stay;
  const t = meaning(text);
  const bare = unlead(text);
  const scoreOf = (c) => Math.max(c.matches(text) || 0, bare && bare !== t ? c.matches(bare) || 0 : 0);
  const scored = consultants.map((c) => ({ c, s: scoreOf(c) })).sort((a, b) => b.s - a.s);
  const others = scored.filter((x) => !thread || x.c.area !== thread.area || !live);
  const best = others[0];
  const go = (c) => ({ area: c.area, consultant: c, switched: !!thread && thread.area !== c.area });
  // "Back to suppliers": the area named, wherever the conversation is now.
  if (BACK.test(t)) {
    const named = scored.find((x) => x.s >= 0.5 && (!live || x.c.area !== live.area));
    if (named) return go(named.c);
    const last = WHERE_WERE_WE.test(t) ? Object.keys(thread?.parked || {}).at(-1) : null;
    const lc = last ? consultantFor(last, consultants) : null;
    if (lc) return go(lc);
  }
  if (!live) {
    if (best && best.s >= 0.5) return go(best.c);
    return { area: 'general', consultant: null, switched: false };
  }
  const mine = scoreOf(live);
  const hit = question ? answerHit(text, question) : null;
  if (hit && (hit.cover >= 0.5 || !(best?.s >= 0.5) || (answersOpen(text, thread) && !SWITCH_CUE.test(t)))) return stay;
  if (question && VAGUE.test(bare)) return stay;
  if (['options', 'plan'].includes(thread.stage) && (OBJECT.test(t) || NONE.test(t))) return stay;
  if (thread.stage === 'ask' && FACTUAL.test(bare) && isQuestion(text)) return { area: 'general', consultant: null, switched: false };
  // With the choices or the plan on the table, a question about them ("how much will a second cook cost?") stays: only a clear change of subject leaves.
  const onTable = ['options', 'plan'].includes(thread.stage);
  if (onTable && BEST.some(([re]) => re.test(t))) return stay;
  // "What should I do?" and "what do other places charge?" are asked of the consultant in the room.
  if (ADVISE.test(bare) || OTHERS.test(t)) return stay;
  if (best && best.s >= (onTable && !SWITCH_CUE.test(t) ? 0.75 : 0.5) && best.s > mine) return go(best.c);
  if (Object.values(INTENT).some((r) => r.test(t) || r.test(bare)) || ADVISE.test(bare) || CLARIFY.test(t)) return stay;
  if (onTable && asking(text)) return stay;
  if (mine === 0 && isQuestion(text) && !answersOpen(text, thread)) return { area: 'general', consultant: null, switched: false };
  return stay;
}

/** A typed message that is plainly a short reply ("yes, until June"), not a new question. */
function answersOpen(text, thread) {
  return !!thread?.open && !/\?\s*$/.test(text) && meaning(text).split(' ').length <= 8;
}

/* ------------------------------------------------------------------ the engine */

const SAFE = {
  say: 'I found something in your records, but I will only say a number I can back up. Tap "Show me why" for the records.',
  detail: '',
};

const SUGGEST = { diagnose: ['Why?', 'What else?'], ask: ['Why?', 'What else?'], options: ['Why?', 'Which is worth the most?'], plan: ['Did it work?', 'See the other choices'], follow: ['Did it work?', 'See the other choices'], waiting: ['See the other choices', 'Start over'], done: ['Start over'] };

const askOf = (q) => (q ? { id: q.id, text: q.ask, why: q.why, answers: q.answers.map((a) => ({ id: a.id, label: a.label })), free: !!q.free } : null);
const PLAN_ASK = { id: '_sent', text: 'Tell me once it is done.', why: 'Then I know to watch the data for it.', answers: [{ id: 'sent', label: 'I did it' }, { id: 'other', label: 'See the other choices' }] };
/** Said when the person asks for something Sous cannot know: another restaurant's prices. */
const OTHERS_SAY = 'I only read your own records, so I will not guess what other places charge.';

function stripOption(o) {
  const { chosen, objects, planSay, ...rest } = o;
  return rest;
}

/** The question already answered in the room's notebook, by its own note wording. */
function fromNotes(q, notes) {
  if (!q?.note || !notes?.length) return null;
  for (const a of q.answers) {
    const n = q.note(a.id, '');
    if (n && notes.some((x) => norm(x.text).startsWith(norm(n)))) return a.id;
  }
  return null;
}

/** The quick answer that means "not sure", when the question has one. */
const unsureOf = (q) => q?.answers?.find((a) => a.id === 'unsure' || /^not sure\b/i.test(a.label))?.id || null;

/** How the reply was heard, in a few words: the consultant's own echo, or the answer said back. */
function ackFor(q, id, text, label, shrug, note = null) {
  const own = typeof q?.ack === 'function' ? q.ack(id, text) : null;
  if (own) return own;
  if (shrug) return 'OK, I will take that as not sure.';
  const said = note && note.split(/\s+/).length <= 14 ? note : label;
  if (id) return `Got it: ${lowerFirst(String(said).replace(/[.!?]$/, ''))}.`;
  return 'Got it. I will keep that in mind.';
}

/**
 * One turn of a conversation.
 * @param {any} d a derived room
 * @param {any | null} thread the saved thread, or null to start
 * @param {string | { text?: string, answer?: string, pick?: string, quote?: boolean, resume?: boolean, read?: 'ai' }} input what the person typed, or tapped (`answer`: a quick answer id; `pick`: an option id). `resume` re-shows where the thread is without moving it; `read: 'ai'` marks an answer the model read from typed words (never written to the notebook).
 * @param {{ facts?: any[], consultants?: any[], page?: string, role?: string, room?: string, now?: number, notes?: any[], quotes?: any[], move?: any }} [ctx]
 * @returns {{ thread: any | null, turn: any }}
 */
export function converse(d, thread, input, ctx = {}) {
  const now = ctx.now ?? Date.now();
  const consultants = ctx.consultants || CONSULTANTS;
  const notes = Array.isArray(ctx.notes) ? ctx.notes : [];
  const base = ctx.facts || sousFacts(d, { noticed: sousNoticed(d), notes, role: ctx.role });
  const room = ctx.room || d?.profile?.short || d?.profile?.name || 'this restaurant';
  const text = clean(typeof input === 'string' ? input : input?.text || '', 500);
  const tap = input && typeof input === 'object' ? input : {};
  let t = thread ? readThread(thread) : null;

  const finish = (th, turn, facts, heard = text || tap.answer || tap.pick || '') => {
    const checked = guard(turn, facts);
    if (!th) return { thread: null, turn: checked };
    const log = [...th.turns];
    if (heard) log.push({ by: 'you', at: iso(now), text: clean(heard, KEEP_CHARS.text) });
    log.push({ by: 'sous', at: iso(now), say: checked.say, ...(checked.detail ? { detail: clean(checked.detail, KEEP_CHARS.detail) } : {}), ...(checked.why ? { why: clean(checked.why, 300) } : {}), stage: checked.stage, ...(checked.ask ? { ask: checked.ask.id } : {}) });
    return { thread: capThread({ ...th, turns: log }), turn: checked };
  };
  const lastSay = (th) => [...(th?.turns || [])].reverse().find((x) => x.by === 'sous')?.say || '';

  // Picking up a saved conversation: where it is, said again. Nothing moves and nothing is logged.
  if (tap.resume) {
    const c = t ? consultantFor(t.area, consultants) : null;
    if (!c || !PAUSABLE.includes(t.stage)) return { thread: t, turn: guard({ say: 'There is nothing open to pick up. What do you want to work on?', stage: 'done', area: 'general', cites: [], suggest: consultants.map((x) => `How can I save money on ${x.name}?`).slice(0, 4) }, base) };
    const { facts, options, fctx } = setup(c, t);
    const last = [...t.turns].reverse().find((x) => x.by === 'sous');
    return { thread: t, turn: guard(pickUp(t, c, d, fctx, options, t.stage === 'ask' && last?.say ? last.say : 'Here is where we left off.'), facts) };
  }

  // "Remember that ..." goes to the notebook, wherever the conversation is.
  const noted = text ? asNote(text) : null;
  if (noted) return finish(t, { say: 'Got it. I will remember that.', note: noted, stage: t?.stage || 'done', area: t?.area || 'general', cites: [], suggest: [] }, base);

  if (text && INTENT.reset.test(norm(text))) {
    return { thread: null, turn: guard({ say: 'Fresh start. What do you want to work on?', stage: 'done', area: 'general', cites: [], suggest: consultants.map((c) => `How can I save money on ${c.name}?`).slice(0, 4) }, base) };
  }

  const quoteTo = tap.quote ? consultantFor('purchasing', consultants) : null;
  let openQ = null;
  if (t?.open && t.stage === 'ask' && text && !tap.answer) {
    const lc = consultantFor(t.area, consultants);
    if (lc) openQ = lc.questions(d, { ...ctx, notes, room, facts: base }, t.slots).find((x) => x.id === t.open) || null;
  }
  const r = quoteTo ? { area: quoteTo.area, consultant: quoteTo, switched: !!t && t.area !== quoteTo.area } : route(tap.answer || tap.pick ? { ...tap, text } : text, consultants, t, openQ);
  if (!r.consultant) {
    // A question nothing owns: answered from the records, and the question that was open stays on screen.
    const lc = t && PAUSABLE.includes(t.stage) ? consultantFor(t.area, consultants) : null;
    const waiting = t?.stage === 'ask' && lc ? openQ || lc.questions(d, { ...ctx, notes, room, facts: base }, t.slots).find((x) => x.id === t.open) || null : null;
    return finish(t, { ...general(d, text, base, ctx, room, t, consultants), ...(waiting ? { ask: askOf(waiting) } : {}) }, base);
  }
  const c = r.consultant;
  let resumed = false;
  if (!t || r.switched || t.area !== c.area) ({ thread: t, resumed } = moveTo(t, c.area, now));
  else if (t.stage === 'done' && !INTENT.follow.test(norm(text))) t = { ...newThread(c.area, now), ...(t.parked ? { parked: t.parked } : {}) };

  function setup(cn, th) {
    const cctx0 = { ...ctx, notes, room, heard: text };
    const extra0 = cn.facts ? cn.facts(d, cctx0) : [];
    const facts0 = [...base, ...extra0, ...threadFacts(th)];
    const fctx0 = { ...cctx0, facts: facts0 };
    const all = () => forRole(respectNotes(cn.options(d, fctx0, th.slots).map((o) => ({ ...o, go: cn.page })), notes).map(({ go, ...o }) => o), ctx.role, cn.page);
    // Choices the person set aside ("that won't work") are not offered again in this thread.
    const options = () => all().filter((o) => !(th.aside || []).includes(o.id));
    return { cctx: cctx0, extra: extra0, facts: facts0, fctx: fctx0, options, all };
  }
  const { cctx, extra, facts, fctx, options, all } = setup(c, t);
  const q = norm(text);
  const ql = unlead(text);

  // Back in an area paused earlier: say so, with what the person told it, and carry on from its open step.
  if (resumed) return finish(t, pickUp(t, c, d, fctx, options, `Back to ${c.name}.`), facts);

  // A supplier quote the person just added: back to the choices with it in them, or into the conversation it belongs to.
  if (tap.quote) {
    if (['options', 'plan', 'follow', 'done'].includes(t.stage) && t.turns.length) {
      const opts = options();
      if (opts.length) {
        const back = { ...t, stage: 'options', chosen: null, open: null };
        return finish(back, offer(back, c, opts, c.recommend(opts, back.slots, d, fctx), 'Your quote is in. Here are the choices with it.'), facts, 'Added a quote');
      }
    }
    if (t.stage === 'ask' && t.open) {
      const qn = c.questions(d, fctx, t.slots).find((x) => x.id === t.open);
      if (qn) return finish(t, { say: 'Your quote is in. I will use it in the choices.', ask: askOf(qn), stage: 'ask', area: c.area, cites: [c.page], suggest: SUGGEST.ask }, facts, 'Added a quote');
    }
  }

  // Any time: why, what else, and another restaurant's prices (never guessed).
  if (text && INTENT.why.test(q) && t.turns.length) return finish(t, explain(t, c, d, fctx), facts);
  if (text && INTENT.more.test(q) && t.turns.length) return finish(t, more(t, c, d, fctx), facts);
  if (text && CLARIFY.test(q) && t.turns.length && t.stage !== 'ask') return finish(t, explain(t, c, d, fctx), facts);
  if (text && OTHERS.test(q) && isQuestion(text)) {
    const qn = t.open ? c.questions(d, fctx, t.slots).find((x) => x.id === t.open) : null;
    const shown = t.stage === 'options' ? options() : [];
    return finish(t, { say: OTHERS_SAY, detail: `My advice on ${c.name} comes from ${room}'s own records only.`, stage: t.stage === 'diagnose' ? 'ask' : t.stage, area: c.area, cites: [c.page], ...(qn ? { ask: askOf(qn) } : {}), ...(shown.length ? { options: shown.map(stripOption), recommend: recFor(t, c, shown, d, fctx) } : {}), suggest: SUGGEST[t.stage] || [] }, facts);
  }

  switch (t.stage) {
    case 'diagnose': return finish(...open(t, c, d, fctx, notes, options), facts);
    case 'ask': {
      const qs = c.questions(d, fctx, t.slots);
      const qn = qs.find((x) => x.id === t.open);
      if (!qn) return finish(...next(t, c, d, fctx, notes, options, null), facts);
      if (text && !tap.answer) {
        // "What should I do?": the questions can wait; here is the pick now.
        if (ADVISE.test(ql)) {
          const th = { ...t, open: null, asked: [...new Set([...t.asked, ...qs.map((x) => x.id)])].slice(0, 8) };
          const [nt, turn] = next(th, c, d, fctx, notes, options, null, null, 'Then let me skip the questions.');
          return finish(nt, turn, facts);
        }
        if (CLARIFY.test(q)) return finish(t, clarify(c, qn), facts);
        // "Skip", "what else, show me the choices": the question is left unanswered.
        if (SKIP.test(q) && !INTENT.more.test(q)) {
          const [nt, turn] = next({ ...t, open: null }, c, d, fctx, notes, options, null, null, 'OK, we can skip that one.');
          return finish(nt, turn, facts);
        }
      }
      let id = tap.answer && qn.answers.some((a) => a.id === tap.answer) ? tap.answer : null;
      let shrug = false;
      if (!id && text) {
        const h = answerHit(text, qn);
        // A question that only brushes an answer's word ("how many covers did we do last night?") is a question, not that answer.
        if (h && (!asking(text) || h.cover >= 0.5)) id = h.id;
        if (!id && VAGUE.test(ql) && unsureOf(qn)) { id = unsureOf(qn); shrug = true; }
      }
      if (!id && text && asking(text) && !(answersOpen(text, t) && !WH.test(ql))) {
        const g = general(d, text, facts, { ...ctx, page: ctx.page || c.page }, room, t, consultants);
        return finish(t, { ...g, ask: askOf(qn), stage: 'ask', area: c.area }, facts);
      }
      if (!id && !(qn.free && text)) return finish(t, { say: qn.reask || 'Tap one of the answers, or tell me in your own words.', ask: askOf(qn), stage: 'ask', area: c.area, cites: [], suggest: SUGGEST.ask }, facts);
      const label = id ? qn.answers.find((a) => a.id === id).label : text;
      const said = text && meaning(text) !== meaning(label) ? `${label} (${clean(text, 160)})` : label;
      // A lasting answer goes to the notebook only when the person tapped it or said it plainly: never one the model read, a shrug or a refusal.
      const note = qn.lasting && qn.note && tap.read !== 'ai' && !shrug && !REFUSE.test(q) ? qn.note(id, text) : null;
      const rest = id && text && !shrug && ordinalPick(text) < 0 ? extraWords(text, qn, id) : '';
      t = { ...t, slots: { ...t.slots, [qn.id]: id || clean(text, KEEP_CHARS.text), ...(rest ? { [`${qn.id}:text`]: rest } : {}) }, told: [...t.told.filter((x) => x.id !== qn.id), { id: qn.id, ask: qn.ask, answer: said, ...(note ? { note } : {}) }], open: null };
      // The choices are worked out from the answers as they are now, this one included.
      const now2 = setup(c, t);
      const [th, turn] = next(t, c, d, now2.fctx, notes, now2.options, note, null, ackFor(qn, id, text, label, shrug, note));
      return finish(th, turn, [...base, ...extra, ...threadFacts(t)]);
    }
    case 'options': {
      const opts = options();
      if (!opts.length) {
        // Everything was set aside: start the choices again rather than leave the person stuck.
        const th = { ...t, aside: [], lean: undefined };
        const again = all();
        if (!again.length) return finish({ ...th, stage: 'done' }, { say: `There is nothing to change in your ${c.name} right now.`, stage: 'done', area: c.area, cites: [c.page], suggest: SUGGEST.done }, facts);
        return finish(th, offer(th, c, again, c.recommend(again, th.slots, d, fctx), 'Those were all the choices I have. Here they are again.'), facts);
      }
      const rec = recFor(t, c, opts, d, fctx);
      if (t.open === '_tried') return finish(...tried(t, c, d, fctx, opts, tap, text), facts);
      if (tap.answer === 'other' || INTENT.other.test(q)) return finish(t, offer(t, c, opts, rec, 'Here are all the choices again.'), facts);
      let pick = tap.pick && opts.some((o) => o.id === tap.pick) ? tap.pick : null;
      if (!pick && text) {
        if (NONE.test(q)) return finish(...askTried(t, c, opts), facts);
        if (OBJECT.test(q)) return finish(...objection(t, c, d, fctx, opts, text, rec?.id), facts);
        if (ADVISE.test(ql)) return finish(t, { ...offer(t, c, opts, rec, ''), say: `I would ${lowerFirst(opts.find((o) => o.id === rec?.id)?.title || opts[0].title)}. Tap "Show me why" for my reasons.` }, facts);
        const kind = BEST.find(([re]) => re.test(q))?.[1];
        if (kind) return finish(...compare(t, c, opts, rec, kind), facts);
        if (asking(text) && ordinalPick(text) < 0) {
          const g = general(d, text, facts, { ...ctx, page: c.page }, room, t, consultants);
          return finish(t, { ...g, options: opts.map(stripOption), recommend: rec, stage: 'options', area: c.area }, facts);
        }
        pick = matchOption(text, opts, rec?.id);
      }
      if (!pick) {
        // Never the same sentence twice: the second time, the pick in plain words.
        const turn = offer(t, c, opts, rec, 'Which one would you like?');
        if (lastSay(t) === turn.say) {
          const r0 = opts.find((o) => o.id === rec?.id) || opts[0];
          const plain = firstOf(r0.say || '');
          turn.say = plain && plain.split(/\s+/).length <= 20 ? `${plain} Say "your pick" and I will get it ready, or tap another.` : 'Say "your pick" and I will get mine ready, or tap the one you want.';
        }
        return finish(t, turn, facts);
      }
      const picked = opts.find((o) => o.id === pick);
      const target = picked.handoff?.area ? consultantFor(picked.handoff.area, consultants) : null;
      if (target && target.area !== c.area) {
        // Hand the person to that area's consultant, in the same conversation.
        // The questions already asked count toward QUESTIONS_MAX in the new area too. They carry over
        // under the area that asked them, so a question id the new consultant shares is still its own to ask.
        const carried = t.asked.map((id) => (id.includes(':') ? id : `${c.area}:${id}`));
        const nt = { ...newThread(target.area, now), from: c.area, told: t.told, asked: carried, turns: t.turns, ...(t.parked ? { parked: t.parked } : {}) };
        const tctx = { ...cctx, facts: base };
        const textra = target.facts ? target.facts(d, tctx) : [];
        const tfacts = [...base, ...textra, ...threadFacts(nt)];
        const topts = () => forRole(respectNotes(target.options(d, { ...cctx, facts: tfacts }, nt.slots).map((o) => ({ ...o, go: target.page })), notes).map(({ go, ...o }) => o), ctx.role, target.page);
        const [th, turn] = open(nt, target, d, { ...cctx, facts: tfacts }, notes, topts);
        return finish(th, { ...turn, handoff: { from: c.area, area: target.area, name: target.name, option: picked.id } }, tfacts);
      }
      return finish(...plan({ ...t, lean: undefined }, c, picked, now, facts), threadFactsAfter(base, extra, t, picked, now));
    }
    case 'plan': {
      const opts = options();
      const chosen = all().find((o) => o.id === t.chosen?.id) || null;
      const act = chosen?.act || null;
      if (tap.answer === 'other' || INTENT.other.test(q)) {
        const back = { ...t, stage: 'options', chosen: null };
        return finish(back, offer(back, c, opts, c.recommend(opts, t.slots, d, fctx), 'Here are the other choices.'), [...base, ...extra]);
      }
      if (tap.answer === 'sent' || (text && SENT.test(meaning(text)) && !NOT_YET.test(q))) {
        const th = { ...t, stage: 'follow', chosen: { ...t.chosen, doneAt: iso(now) } };
        return finish(th, { say: 'Good. I will read the data again and tell you if it worked.', detail: t.chosen?.proves || '', stage: 'follow', area: c.area, cites: [c.page], suggest: SUGGEST.waiting }, facts);
      }
      if (!tap.answer && INTENT.follow.test(q)) return finish(...follow(t, c, d, fctx), facts);
      if (text && NOT_YET.test(q) && !OBJECT.test(q)) {
        // "Not yet", "I'll send it tomorrow": nothing changes, and nothing is logged as done.
        return finish(t, { say: 'No rush. Tell me once it is done.', ask: PLAN_ASK, stage: 'plan', area: c.area, act, cites: [c.page], suggest: SUGGEST.plan, ...(t.chosen?.draft ? { draftSaved: true } : {}) }, facts);
      }
      if (text) {
        // "That won't work", "no": the plan is set aside and the other choices come back without it.
        if (OBJECT.test(q) || NONE.test(q) || /^(no|nope|nah)\b/.test(ql)) return finish(...objection(t, c, d, fctx, [...(chosen ? [chosen] : []), ...opts.filter((o) => o.id !== chosen?.id)], text, chosen?.id, true), facts);
        // "The second one": a different choice, planned instead.
        const ord = ordinalPick(text);
        const other = ord >= 0 ? opts[ord] : opts.find((o) => o.id === matchOption(text, opts.filter((x) => x.id !== chosen?.id)));
        if (other && other.id !== chosen?.id && !agrees(text)) return finish(...plan({ ...t, lean: undefined }, c, other, now, facts), threadFactsAfter(base, extra, t, other, now));
        if (asking(text)) {
          const g = general(d, text, facts, { ...ctx, page: c.page }, room, t, consultants);
          return finish(t, { ...g, ask: PLAN_ASK, act, stage: 'plan', area: c.area }, facts);
        }
        if (act?.kind === 'email' && /\b(only|instead|change|but|except)\b/.test(q)) {
          return finish(t, { say: 'Got it. Change the email to fit before you send it, or see the other choices.', ask: PLAN_ASK, stage: 'plan', area: c.area, act, cites: [c.page], suggest: SUGGEST.plan }, facts);
        }
      }
      const ready = 'It is ready when you are. Tell me once it is done.';
      const say = lastSay(t) === ready ? 'Want to change it, or see the other choices?' : ready;
      return finish(t, { say, ask: PLAN_ASK, stage: 'plan', area: c.area, act, cites: [c.page], suggest: SUGGEST.plan, ...(t.chosen?.draft ? { draftSaved: true } : {}) }, facts);
    }
    case 'follow':
    default: {
      if (tap.answer === 'other' || INTENT.other.test(q)) {
        const opts = options();
        if (opts.length) {
          const back = { ...t, stage: 'options', chosen: null };
          return finish(back, offer(back, c, opts, c.recommend(opts, t.slots, d, fctx), 'Here are the other choices.'), [...base, ...extra]);
        }
      }
      if (tap.answer === 'later') {
        const fu = c.followUp(d, fctx, t.slots, t.chosen) || {};
        return finish(t, { say: `Fine. ${fu.later || 'Ask me again in a few days.'}`, stage: 'follow', area: c.area, cites: [], suggest: SUGGEST.waiting }, facts);
      }
      if (text && !tap.answer && !INTENT.follow.test(q) && asking(text)) {
        const g = general(d, text, facts, { ...ctx, page: c.page }, room, t, consultants);
        return finish(t, { ...g, stage: t.stage, area: c.area }, facts);
      }
      return finish(...follow(t, c, d, fctx), facts);
    }
  }
}

/* ------------------------------------------------------------------ the steps */

function general(d, text, facts, ctx, room, t, consultants) {
  const a = agentAnswer(ctx.page || '', text, facts, { room, role: ctx.voice || sousRole(ctx.role || 'owner'), move: ctx.move || null });
  return {
    say: a.short || firstSentence(a.text), detail: a.text, todo: a.todo || null, cites: (a.cites || []).map((x) => x.go), claim: a.claim ?? null,
    stage: t?.stage || 'done', area: 'general', answer: a,
    suggest: a.grounded ? (t ? SUGGEST[t.stage] : []) : [...(a.suggest || []).slice(0, 2), ...consultants.map((c) => `How can I save money on ${c.name}?`)].slice(0, 4),
  };
}

/** The recommendation: the one the person leaned to ("the cheaper one"), else the consultant's. */
function recFor(t, c, opts, d, fctx) {
  const lean = t.lean && opts.find((o) => o.id === t.lean);
  if (lean) return { id: lean.id, why: 'It is the one you asked about.' };
  return c.recommend(opts, t.slots, d, fctx);
}

/** First turn in an area: the lead finding, then the first question (or straight to the choices). */
function open(t, c, d, fctx, notes, options) {
  const dx = c.diagnose(d, fctx);
  const lead = dx.lead;
  const first = lead
    ? { say: lead.say, detail: [lead.detail, ...dx.findings.filter((f) => f !== lead && f.stake).slice(0, 2).map((f) => f.say)].filter(Boolean).join(' '), stake: lead.stake || null, cites: lead.cites || [c.page], needs: dx.needs, finding: lead.id }
    : { say: `Nothing in your ${c.name} needs you right now.`, detail: dx.needs.length ? `To look deeper I need: ${dx.needs.map(lowerFirst).join('; ')}.` : '', cites: [c.page], needs: dx.needs };
  const th = { ...t, shown: 1 };
  if (dx.clear && !options().length) return [{ ...th, stage: 'done' }, { ...first, stage: 'done', area: c.area, suggest: SUGGEST.done }];
  return next(th, c, d, fctx, notes, options, null, first);
}

/**
 * Back to a thread: what the person told it (in a few words), then its open
 * step again: the question, the choices, the plan or the follow-up.
 */
function pickUp(t, c, d, fctx, options, head) {
  // What they told it, newest last, in their words or the note it made, kept short enough to say in one breath.
  const told = [];
  let words = 0;
  for (const x of [...(t.told || [])].filter((y) => !String(y.id).startsWith('_') && !String(y.id).startsWith('aside:')).reverse()) {
    const one = lowerFirst(String(x.note || x.answer).replace(/\s*\(.*\)$/, '').replace(/[.!?]$/, ''));
    const n = one.split(/\s+/).length;
    if (words + n > 15) break;
    told.unshift(one); words += n;
  }
  const recap = told.length && head.startsWith('Back to') ? `${head} You told me: ${told.join('; ')}.` : head;
  if (t.stage === 'ask') {
    const qn = c.questions(d, fctx, t.slots).find((x) => x.id === t.open);
    if (qn) return { say: recap, ask: askOf(qn), why: qn.why, stage: 'ask', area: c.area, cites: [c.page], suggest: SUGGEST.ask };
    return next(t, c, d, fctx, fctx.notes || [], options, null, { say: recap, cites: [c.page] })[1];
  }
  if (t.stage === 'options') {
    const opts = options();
    if (opts.length) return offer(t, c, opts, recFor(t, c, opts, d, fctx), head.startsWith('Back to') ? head : 'Here is where we left off.');
  }
  if (t.stage === 'plan') {
    const o = options().find((x) => x.id === t.chosen?.id);
    if (o) {
      const [, turn] = plan(t, c, o, Date.now());
      return { ...turn, say: `${head.startsWith('Back to') ? head : 'Here is the plan we made.'} ${firstOf(turn.say)}`.trim(), ...(t.chosen?.draft ? { draftSaved: true } : {}) };
    }
  }
  if (t.stage === 'follow') return follow(t, c, d, fctx)[1];
  return { say: recap, stage: t.stage, area: c.area, cites: [c.page], suggest: SUGGEST[t.stage] || [] };
}

/** The next question, or the choices when none is left. `ack` is how the last answer was heard. */
function next(t, c, d, fctx, notes, options, note, lead = null, ack0 = null) {
  let th = t;
  const known = [];
  let qn = null;
  while (th.asked.length < QUESTIONS_MAX) {
    const qs = c.questions(d, fctx, th.slots).filter((x) => !(x.id in th.slots) && !th.asked.includes(x.id));
    if (!qs.length) break;
    const pre = fromNotes(qs[0], notes);
    if (pre) {
      // The notebook already answers it: use that, and say so once.
      const label = qs[0].answers.find((a) => a.id === pre).label;
      known.push(label);
      th = { ...th, slots: { ...th.slots, [qs[0].id]: pre }, told: [...th.told, { id: qs[0].id, ask: qs[0].ask, answer: `${label} (from your notebook)` }] };
      continue;
    }
    qn = qs[0];
    break;
  }
  const heard = ack0 || 'Got it.';
  const ack = lead ? null : known.length && sentencesOf(heard).length < 2 ? `${heard} Your notebook answered the next one.` : heard;
  if (qn) {
    th = { ...th, stage: 'ask', open: qn.id, asked: [...th.asked, qn.id] };
    return [th, { ...(lead || { say: ack, cites: [c.page] }), ask: askOf(qn), why: qn.why, stage: 'ask', area: c.area, ...(note ? { remember: note } : {}), suggest: SUGGEST.ask }];
  }
  const opts = options();
  const rec = opts.length ? recFor(th, c, opts, d, fctx) : null;
  th = { ...th, stage: opts.length ? 'options' : 'done', open: null };
  if (!opts.length) return [th, { ...(lead || { say: `${firstOf(heard)} There is nothing to change right now.`, cites: [c.page] }), stage: 'done', area: c.area, suggest: SUGGEST.done }];
  const spoken = lead ? spokenLead(lead) : null;
  const turn = offer(th, c, opts, rec, lead ? spoken.say : ack);
  return [th, { ...turn, ...(lead ? { detail: [spoken.rest, lead.detail].filter(Boolean).join(' '), stake: lead.stake, needs: lead.needs } : {}), ...(note ? { remember: note } : {}) }];
}

/**
 * The one sentence of a lead said before the choices (offer() keeps one). When
 * the lead carries a stake and its first sentence names no dollar figure, the
 * sentence that does is said instead, so the figure on the stake is also
 * spoken, and the sentences it passed over open the detail: nothing the lead
 * said is lost.
 * @returns {{ say: string, rest: string }}
 */
function spokenLead(lead) {
  const ss = sentencesOf(lead.say || '');
  if (ss.length < 2 || !lead.stake || /\$\d/.test(ss[0])) return { say: lead.say, rest: '' };
  const i = ss.findIndex((x) => /\$\d/.test(x));
  if (i <= 0) return { say: lead.say, rest: '' };
  return { say: ss[i], rest: ss.filter((_, k) => k !== i).join(' ') };
}

/** The choices, with the one Sous would pick. `lead` is said first, in one sentence; `then` makes it "Then I would ...". */
function offer(t, c, opts, rec, lead, then = false) {
  const r = opts.find((o) => o.id === rec?.id) || opts[0];
  // A plain "Got it: ..." echo gives way to "Here are your choices." when the choices come up; a consultant's own echo stays.
  const head = lead && !/^Got it\b/.test(lead) ? lead : 'Here are your choices.';
  const would = `${then ? 'Then I' : 'I'} would ${lowerFirst(r.title)}.`;
  const say = sentencesOf(head).length >= 2 ? `${firstOf(head)} ${would}` : `${head} ${would}`;
  return {
    say, detail: `${r.say} ${r.tradeoff} ${rec?.why || ''}`.trim(), why: rec?.why || '',
    options: opts.map(stripOption), recommend: rec ? { id: rec.id, why: rec.why } : null, stake: r.stake || null, claim: r.stake?.claim || null,
    stage: 'options', area: c.area, cites: [c.page], suggest: SUGGEST.options,
  };
}

/**
 * Pushback on a choice ("weighing won't work, the line is slammed"): the
 * choice it is about (by its words, else the one on the table) is set aside
 * for this thread, the reason kept as something the person told Sous, and the
 * rest offered with a new pick. The reason is offered for the notebook
 * (`suggestNote`), never written there by Sous.
 */
function objection(t, c, d, fctx, opts, text, fallbackId, fromPlan = false, force = false) {
  // At the plan, "that won't work" points at the plan on the table, whatever other words it shares with another choice.
  const pointsAtPlan = fromPlan && fallbackId && /^\W*(that|this|it|nope|no)\b/i.test(String(text || ''));
  const targetId = (force || pointsAtPlan ? fallbackId : objectedOption(text, opts) || fallbackId) || opts[0]?.id;
  const o = opts.find((x) => x.id === targetId) || null;
  if (!o) return [t, offer(t, c, opts, recFor(t, c, opts, d, fctx), 'Which one would you like?')];
  const aside = [...new Set([...(t.aside || []), o.id])].slice(-8);
  const reason = clean(text, 160);
  const told = [...t.told.filter((x) => x.id !== `aside:${o.id}`.slice(0, 40)), { id: `aside:${o.id}`.slice(0, 40), ask: `Why not ${lowerFirst(o.title).replace(/[.!?]$/, '')}?`, answer: reason }].slice(-8);
  const th = { ...t, stage: 'options', open: null, chosen: null, aside, told, lean: undefined };
  const rest = opts.filter((x) => !aside.includes(x.id));
  const suggestNote = `Not for us: ${lowerFirst(o.title).replace(/[.!?]$/, '')}. ${reason.charAt(0).toUpperCase()}${reason.slice(1).replace(/[.!?]?$/, '.')}`.slice(0, 240);
  if (!rest.length) {
    return [th, { say: 'Fair, I set that one aside. I have nothing else here, so tell me what would work, or start over.', detail: `You told me: ${reason}`, stage: 'options', area: c.area, options: [], cites: [c.page], suggest: ['Start over'], suggestNote }];
  }
  const rec = c.recommend(rest, th.slots, d, fctx);
  return [th, { ...offer(th, c, rest, rec, fromPlan ? 'Fair, I dropped that plan.' : 'Fair, I set that one aside.', true), suggestNote }];
}

/** "None of those, we tried that": which one, so it is not offered again. */
function askTried(t, c, opts) {
  const answers = [...opts.slice(0, 3).map((o) => ({ id: o.id, label: shortTitle(o.title) })), { id: '_none', label: 'None of them' }];
  const th = { ...t, open: '_tried' };
  return [th, { say: 'Fair. Which one did you try, so I do not suggest it again?', ask: { id: '_tried', text: 'Which one did you try?', why: 'Then I set it aside and look at what is left.', answers, free: true }, options: opts.map(stripOption), stage: 'options', area: c.area, cites: [c.page], suggest: ['Start over'] }];
}

function tried(t, c, d, fctx, opts, tap, text) {
  const id = tap.answer || matchOption(text, opts) || null;
  const th = { ...t, open: null };
  if (id && id !== '_none' && opts.some((o) => o.id === id)) return objection(th, c, d, fctx, opts, `We tried it${text ? `: ${text}` : '.'}`, id, false, true);
  const rec = recFor(th, c, opts, d, fctx);
  return [th, offer(th, c, opts, rec, text && !id ? 'Thanks, I will keep that in mind.' : 'OK, they are all still open.')];
}

/** "Which is worth the most?": the choices compared on what each carries (its stake and claim, its effort, its risk), never a new figure. */
function compare(t, c, opts, rec, kind) {
  const EFF = ['a few minutes', 'today', 'this week', 'a few weeks'];
  const RISKS = ['low', 'medium', 'high'];
  const ranked = kind === 'value' ? opts.filter((o) => Number.isFinite(o.stake?.value)).sort((a, b) => b.stake.value - a.stake.value)
    : kind === 'effort' ? [...opts].sort((a, b) => EFF.indexOf(a.effort) - EFF.indexOf(b.effort))
      : [...opts].sort((a, b) => RISKS.indexOf(a.risk?.level) - RISKS.indexOf(b.risk?.level));
  if (!ranked.length) return [t, { ...offer(t, c, opts, rec, ''), say: 'None of these has a dollar figure I can back up, so I will not rank them by money.' }];
  const top = ranked[0];
  const n = opts.indexOf(top) + 1;
  const name = shortTitle(top.title);
  const what = kind === 'value' ? `is worth the most, about ${stakeSay(top.stake)}, ${CLAIM_SAY[top.stake.claim] || 'estimated'}`
    : kind === 'effort' ? `takes the least work: ${top.effort}` : `is the safest: ${top.risk?.level || 'low'} risk`;
  let say = `"${name}" ${what}.`;
  if (say.split(/\s+/).length > SAY_WORDS) say = `Choice ${n} ${what}.`;
  const sure = kind === 'value' ? ranked.find((o) => o !== top && ['obs', 'book', 'cau'].includes(o.stake?.claim) && !['obs', 'book', 'cau'].includes(top.stake.claim)) : null;
  if (sure) say += ` A smaller one is surer: ${stakeSay(sure.stake)}, ${CLAIM_SAY[sure.stake.claim]}.`;
  const detail = kind === 'value' ? ranked.map((o) => `${o.title}: ${stakeSay(o.stake)} (${CLAIM_SAY[o.stake.claim] || ''})`).join('. ') + '. Each figure keeps its own certainty, and they are never added up.' : '';
  const th = { ...t, lean: top.id };
  return [th, { ...offer(th, c, opts, { id: top.id, why: rec?.id === top.id ? rec.why : 'It is the one you asked about.' }, ''), say, detail, stake: top.stake || null, claim: top.stake?.claim || null }];
}

/** "What do you mean?": the question again, with the answers to pick from named. */
function clarify(c, qn) {
  const labels = qn.answers.slice(0, 2).map((a) => `"${a.label}"`);
  const say = qn.example || `Just tell me the closest one, like ${labels.join(' or ')}.`;
  return { say, detail: qn.why, ask: askOf(qn), stage: 'ask', area: c.area, cites: [c.page], suggest: SUGGEST.ask };
}

const shortTitle = (s) => { const w = String(s || '').replace(/[.!?]$/, '').split(/\s+/); return w.length > 7 ? `${w.slice(0, 7).join(' ')}…` : w.join(' '); };

/** The plan: the chosen option's act, ready for the person, and how we will know. */
function plan(t, c, o, now) {
  const act = o.act || null;
  const to = /^(a|an|the) /i.test(act?.to || '') ? lowerFirst(act.to) : act?.to;
  const say = o.planSay ? o.planSay
    : act?.kind === 'email' ? `Here is the email to ${to}, ready for you to send. Then I will watch for the result.`
      : act?.kind === 'approve' ? 'Here is the approval sheet. Nothing changes until you approve it.'
        : act?.forManager ? 'This one needs a manager to approve it. Open the screen and show them.'
          : act ? 'Open the screen to do it. Then I will watch for the result.'
            : 'This one is a conversation, not a task. Tell me how it goes.';
  const th = { ...t, stage: 'plan', open: null, chosen: { id: o.id, title: o.title, at: iso(now), proves: o.proves, ...(act?.kind ? { actKind: act.kind } : {}), ...(o.chosen || {}) } };
  return [th, { say, detail: `${o.say} ${o.tradeoff} How we will know: ${o.proves}`, act, chosen: o.id, stake: o.stake || null, claim: o.stake?.claim || null, ask: PLAN_ASK, stage: 'plan', area: c.area, cites: [c.page], suggest: SUGGEST.plan }];
}

const threadFactsAfter = (base, extra, t, o, now) => [...base, ...extra, ...threadFacts({ ...t, chosen: { title: o?.title, at: iso(now), ...(o?.chosen || {}) } })];

/**
 * The follow-up: the data read again. When there is nothing new, it says so
 * once and what happens next (the consultant's `next`, else when Sous looks
 * again), never "want me to check now?" right after a check.
 */
function follow(t, c, d, fctx) {
  const fu = c.followUp(d, fctx, t.slots, t.chosen);
  if (fu.reopen) {
    // Something new came in (a quote): back to the choices, with it in them.
    const opts = forRole(respectNotes(c.options(d, fctx, t.slots).map((o) => ({ ...o, go: c.page })), fctx.notes || []).map(({ go, ...o }) => o), fctx.role, c.page).filter((o) => !(t.aside || []).includes(o.id));
    if (opts.length) {
      const th = { ...t, stage: 'options', chosen: null };
      return [th, { ...offer(th, c, opts, c.recommend(opts, t.slots, d, fctx), firstOf(fu.say)), check: fu.check }];
    }
  }
  const status = fu.check?.status;
  const worked = status === 'worked';
  const th = { ...t, stage: worked ? 'done' : 'follow' };
  const prev = [...t.turns].reverse().find((x) => x.by === 'sous');
  const same = !worked && prev?.stage === 'follow' && (prev.say === fu.say || /^Still nothing new/.test(prev.say || ''));
  const say = same ? `Still nothing new since I last looked. ${fu.next || 'I will look again when new data comes in.'}` : fu.say;
  const quiet = ['waiting', 'unknown'].includes(status);
  return [th, { say, detail: fu.detail || '', stake: fu.stake || null, claim: fu.stake?.claim || null, act: actForRole(fu.act || null, fctx.role, c.page), check: fu.check, stage: th.stage, area: c.area, cites: [c.page], suggest: worked ? SUGGEST.done : quiet ? SUGGEST.waiting : SUGGEST.follow }];
}

/** "Why?": the reason behind the last turn, with the open question kept open. */
function explain(t, c, d, fctx) {
  const last = [...t.turns].reverse().find((x) => x.by === 'sous');
  const qn = t.open ? c.questions(d, fctx, t.slots).find((x) => x.id === t.open) : null;
  const why = last?.why || qn?.why || '';
  if (!why && t.chosen?.title && ['plan', 'follow', 'done'].includes(t.stage)) {
    // After a choice, "why?" is about the choice: what we did and how we will know.
    return { say: `We chose to ${lowerFirst(t.chosen.title).replace(/[.!?]$/, '')}.`, detail: t.chosen.proves ? `How we will know: ${t.chosen.proves}` : '', stage: t.stage, area: c.area, cites: [c.page], suggest: SUGGEST[t.stage] };
  }
  const say = why ? firstTwo(why) : last?.detail ? firstSentence(last.detail) : 'That is what your records show.';
  // Never the same sentence as both the answer and the reason: the detail behind it goes under "Show me why".
  const detail = last?.detail && last.detail !== say ? last.detail : '';
  return { say, detail, why: why && why !== say ? why : '', stage: t.stage, area: c.area, cites: [c.page], ...(qn ? { ask: askOf(qn) } : {}), suggest: SUGGEST[t.stage] };
}

/** "What else?": the next finding not yet shown. */
function more(t, c, d, fctx) {
  const dx = c.diagnose(d, fctx);
  const f = dx.findings[t.shown];
  const qn = t.open ? c.questions(d, fctx, t.slots).find((x) => x.id === t.open) : null;
  if (!f) return { say: `That is everything I see in your ${c.name} right now.`, detail: dx.needs.length ? `To see more I need: ${dx.needs.map(lowerFirst).join('; ')}.` : '', needs: dx.needs, stage: t.stage, area: c.area, cites: [c.page], ...(qn ? { ask: askOf(qn) } : {}), suggest: SUGGEST[t.stage] };
  t.shown += 1;
  return { say: f.say, detail: f.detail || '', stake: f.stake || null, claim: f.stake?.claim || null, needs: f.needs ? [f.needs] : [], stage: t.stage, area: c.area, cites: f.cites || [c.page], ...(qn ? { ask: askOf(qn) } : {}), suggest: SUGGEST[t.stage] };
}

/** Sentences as validateTurn counts them: a new one may start with a capital, a digit or a dollar sign. */
const sentencesOf = (s) => String(s || '').split(/(?<=[.!?])\s+(?=[A-Z0-9$])/).filter(Boolean);
const firstOf = (s) => sentencesOf(s)[0] || firstSentence(s);

const firstTwo = (s) => String(s).split(/(?<=[.!?])\s+(?=[A-Z])/).slice(0, 2).join(' ');

/**
 * Who may be led to an approval. A role that cannot approve (lib/auth/roles.js
 * can(role, 'staffing.approve'), the managers' permission) gets the screen
 * instead, marked forManager, so the conversation never walks them into an
 * approval sheet. With no role given (the pure tests) nothing changes.
 */
export function actForRole(act, role, page) {
  if (!act || act.kind !== 'approve' || !role || can(role, 'staffing.approve')) return act;
  return { kind: 'go', page: page || 'today', forManager: true };
}
const forRole = (opts, role, page) => (role ? opts.map((o) => (o.act?.kind === 'approve' ? { ...o, act: actForRole(o.act, role, page) } : o)) : opts);

/** Drop any text whose figures are not in the facts or a stake; the turn keeps its shape. */
function guard(turn, facts) {
  const corpus = turnCorpus(facts, turn);
  const bad = new Set(validateTurn(turn, corpus).filter((p) => p.problem === 'figure').map((p) => p.field));
  if (!bad.size) return turn;
  const out = { ...turn, dropped: [...bad] };
  if (bad.has('say')) out.say = SAFE.say;
  if (bad.has('detail')) out.detail = SAFE.detail;
  if (bad.has('recommend') && out.recommend) out.recommend = { ...out.recommend, why: '' };
  if (bad.has('ask')) delete out.ask;
  if (out.options) {
    const badOpt = new Set([...bad].filter((f) => f.startsWith('options.')).map((f) => Number(f.split('.')[1])));
    out.options = out.options.filter((_, i) => !badOpt.has(i));
  }
  return out;
}

/* ------------------------------------------------------------------ the AI's part: re-wording only */

/** The JSON the model returns when it re-words a turn. */
export const REWORD_SCHEMA = {
  type: 'object',
  properties: {
    say: { type: 'string', description: 'One or two short spoken sentences.' },
    detail: { type: 'string', description: 'The detail behind "Show me why", in plain words.' },
    ask: { type: 'string', description: 'The question re-worded as one short sentence, or an empty string when the turn asks nothing.' },
    used: { type: 'array', items: { type: 'string' }, description: 'The ids of the records any figure comes from, exactly as written in the square brackets, when the figure is not already in the turn as it reads now. Empty when every figure is already in the turn.' },
  },
  required: ['say', 'detail', 'ask', 'used'],
  additionalProperties: false,
};

/** What the model is told to do with a turn. No figures: they are in the records and the turn. */
export const REWORD_RULES = [
  'Re-word this turn of a conversation with a restaurant owner. Keep its meaning, its question and its choices.',
  'Say it in one or two short spoken sentences a child could follow, then the detail in plain words.',
  'Use only figures that appear in the records or in the turn, copied exactly. Keep each figure’s certainty word.',
  'Every figure is checked. One that is not already in the turn must come from a record you list: give the id of the record it comes from, or it counts as made up and your words are thrown away.',
  'Never add advice, a choice or a promise the turn does not hold. No dashes between clauses.',
  'Never name a supplier, person, dish or price the records do not name. Never say a saving is certain.',
];

/** The JSON the model returns when it reads a typed reply as one of the quick answers. */
export const CLASSIFY_RULES = [
  'A restaurant owner typed a reply to a question. Say which quick answer it means, by its id.',
  'Answer other when it means none of them, or when you are not sure.',
];
export const classifySchema = (ids) => ({
  type: 'object',
  properties: { answer: { type: 'string', enum: [...ids, 'other'] } },
  required: ['answer'],
  additionalProperties: false,
});

/**
 * The question a thread is waiting on, as the person sees it (id, text,
 * answers), or null. The server uses it to let the model read a typed reply
 * the built-in matcher could not place; the reply is then checked against
 * these ids (validClass) and fed back to converse() as a tap.
 */
export function openQuestion(d, thread, ctx = {}) {
  const t = thread ? readThread(thread) : null;
  // The plan's "I did it" is never the model's to read: only the person's own tap or plain words say it is done.
  if (!t?.open || String(t.open).startsWith('_')) return null;
  const c = consultantFor(t.area, ctx.consultants || CONSULTANTS);
  if (!c) return null;
  const base = ctx.facts || [];
  const fctx = { ...ctx, notes: ctx.notes || [], facts: [...base, ...(c.facts ? c.facts(d, ctx) : []), ...threadFacts(t)] };
  const qn = c.questions(d, fctx, t.slots).find((x) => x.id === t.open);
  return qn ? askOf(qn) : null;
}

/** A typed reply the built-in matcher cannot place and that is not a new question: worth asking the model to read. */
export function needsReading(text, question) {
  const t = clean(text, 500);
  return !!question && !!t && !isQuestion(t) && !matchAnswer(t, question) && meaning(t).split(' ').length <= 30;
}

/** The model's reading of a reply, kept only when it is one of the offered answers. */
export function validClass(reply, question) {
  const id = String(reply?.answer || '');
  return question?.answers?.some((a) => a.id === id) ? id : null;
}

/** Words that would make a re-wording promise more than the records do. */
/* PROMISE (lib/ai/sous.js): the words that promise an outcome, one list for every AI-written text. */
const PLAIN_CAPS = new Set(['I', 'I\'ll', 'I\'d', 'I\'m', 'Sous', 'OK', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'Show', 'Why']);
/** Every name in the text (a capitalised word not starting a sentence) is in the records: the model may not bring a supplier or a dish of its own. */
export function namesOk(text, corpus) {
  const words = String(text || '').split(/\s+/);
  for (let i = 1; i < words.length; i++) {
    if (/[.!?:]$/.test(words[i - 1])) continue;
    const w = words[i].replace(/^[^A-Za-z]+|[^A-Za-z'.&]+$/g, '').replace(/[.]$/, '');
    if (!/^[A-Z]/.test(w) || PLAIN_CAPS.has(w)) continue;
    if (!String(corpus).includes(w)) return false;
  }
  return true;
}

/**
 * The compact, figure-safe material the server hands the model to re-word a
 * turn: the records it may use (the facts sheet, the scan, what the person
 * told Sous), the turn as structure, and the corpus every figure is checked
 * against. Never a prompt with numbers typed in.
 */
export function aiBrief(thread, turn, facts, consultants = CONSULTANTS) {
  const c = consultantFor(turn?.area, consultants);
  const told = threadFacts(thread);
  const topics = new Set([...(c?.topics || []), 'notes']);
  const used = [...(facts || []).filter((f) => topics.has(f.topic) || String(f.id).startsWith('scan:')).slice(0, 30), ...told];
  // What the person typed or pasted (their answers, a supplier's quote) is read, but never a source of a figure or a name the
  // model may add: the check corpus is the room's own records plus what the built-in turn itself says.
  const own = used.filter((f) => !String(f.id).startsWith('scan:quote') && !String(f.id).startsWith('told:'));
  const said = [turn?.say, turn?.detail, turn?.ask?.text, ...(turn?.options || []).flatMap((o) => [o.title, o.say, o.tradeoff])].filter(Boolean).join('\n');
  const structured = {
    stage: turn?.stage, area: turn?.area, say: turn?.say || '', detail: turn?.detail || '',
    ...(turn?.stake ? { stake: `${stakeSay(turn.stake)} (${CLAIM_SAY[turn.stake.claim] || ''})` } : {}),
    ...(turn?.ask ? { ask: { text: turn.ask.text, why: turn.ask.why, answers: turn.ask.answers.map((a) => a.label) } } : {}),
    ...(turn?.options ? { options: turn.options.map((o) => ({ title: o.title, say: o.say, tradeoff: o.tradeoff, ...(o.stake ? { stake: `${stakeSay(o.stake)} (${CLAIM_SAY[o.stake.claim] || ''})` } : {}) })) } : {}),
    ...(turn?.recommend ? { recommend: turn.recommend.why } : {}),
  };
  // The built-in turn as the model is handed it (its words, its question and why, its choices, its stakes): figures in it
  // need no citation. Any other figure must be in one of `sources`, the room's own records, cited by id.
  const built = [said, turn?.ask?.why, ...(turn?.ask?.answers || []).map((a) => a.label), turn?.recommend?.why, turnCorpus([], turn || {})].filter(Boolean).join('\n');
  return { records: sousSheet(used), told: told.map((f) => f.text), turn: structured, corpus: `${turnCorpus(own, turn || {})}\n${said}`, sources: own, built, schema: REWORD_SCHEMA, rules: REWORD_RULES };
}

/**
 * The model's re-wording applied to a turn, field by field, only where it
 * passes the same checks as the built-in text (figures in the corpus, at most
 * two short sentences, no dashes) and the source-linked one: a figure that is
 * not in the built-in turn must be in a record the reply cited (`reply.used`).
 * Otherwise the built-in text stays.
 */
export function aiReword(turn, reply, brief) {
  const out = { ...turn };
  // A figure said of a dish, an item, a supplier or a person (brief.names, from roomNames()) must be in a cited record about
  // that same one, or in the built-in turn's own words, which say it of the right one already (pairsOk).
  const paired = (x) => !brief.names?.length || pairsOk(x, [...(reply?.used || []), 'turn:built'], [...(brief.sources || []), { id: 'turn:built', text: `${brief.built || ''}\n${turn.say || ''}\n${turn.detail || ''}` }], brief.names).ok;
  const fits = (x) => !/—/.test(x) && !PROMISE.test(x) && figuresOk(x, brief.corpus) && figuresSourced(x, reply?.used, brief.sources || [], brief.built || '') && namesOk(x, `${brief.corpus}\n${turn.say || ''}\n${turn.detail || ''}`) && paired(x);
  const say = clean(reply?.say, 300);
  const sents = sentencesOf(say);
  if (say && sents.length <= 2 && sents.every((s) => s.split(/\s+/).length <= SAY_WORDS) && fits(say) && keepsPick(say, turn)) { out.say = say; out.engine = 'ai'; }
  const detail = clean(reply?.detail, 1200);
  if (detail && fits(detail)) { out.detail = detail; out.engine = 'ai'; }
  const ask = clean(reply?.ask, 200);
  if (turn.ask && ask && sentencesOf(ask).length === 1 && ask.split(/\s+/).length <= SAY_WORDS && fits(ask)) { out.ask = { ...turn.ask, text: ask }; out.engine = 'ai'; }
  return out;
}

/**
 * A re-worded say that came with a recommendation must still name it (most of
 * its title's words), so the spoken advice never drifts from the choice Sous
 * actually holds.
 */
function keepsPick(say, turn) {
  const r = turn?.recommend?.id && turn.options?.find((o) => o.id === turn.recommend.id);
  if (!r || !/\bwould\b/i.test(turn.say || '')) return true;
  const want = [...new Set(wordsOf(r.title))];
  if (!want.length) return true;
  const have = new Set(wordsOf(say));
  return want.filter((w) => have.has(w)).length >= Math.ceil(want.length / 2);
}

/* ------------------------------------------------------------------ the conversation in the rest of the brain */

const NEXT = {
  ask: ['answer the question I asked', 'Answer the question I asked.'],
  options: ['pick one of the choices', 'Pick one of the choices.'],
  plan: {
    email: ['send the email, then tell me', 'Send the email, then tell me.'],
    approve: ['look at the approval sheet', 'Look at the approval sheet.'],
    go: ['do it on the screen, then tell me', 'Do it on the screen, then tell me.'],
    none: ['tell me how it went', 'Tell me how it went.'],
  },
  follow: ['I read the data again to see if it worked', 'Ask me if it worked.'],
};

/**
 * The open conversation as a move (lib/ai/moves.js shape), so a chosen option
 * is logged exactly like an acted move: 'sous.learn', a 'brain.signals' tap
 * (lib/ai/signals.js tapFor) and a call in the casebook ('sous.calls').
 * `turn` is the plan turn when there is one: its stake and act are the call's.
 * @returns {{ id: string, topic: string, title: string, go: string, value: string | null, claim: string | null, act: any, source: 'talk' } | null}
 */
export function talkMove(thread, turn = null, consultants = CONSULTANTS) {
  const t = thread ? readThread(thread) : null;
  const c = t ? consultantFor(t.area, consultants) : null;
  if (!c || !t.chosen?.id) return null;
  const stake = turn?.stake && Number.isFinite(turn.stake.value) ? turn.stake : null;
  return {
    id: `talk:${c.area}:${t.chosen.id}`.slice(0, 120), topic: c.topics[0], title: String(t.chosen.title || '').slice(0, 200), go: c.page,
    value: stake ? money(Math.round(stake.value)) : null, claim: stake?.claim || null, act: turn?.act || null, source: 'talk',
  };
}

/**
 * Does this room's consultant offer the choice a conversation made, with the same words and the same stake?
 * Asked of the room without its people where the choice is logged as a call (server/ai/sous.ts talkAbout): a
 * choice that room does not offer the same way was made from one person's rows ("Have a private word with the
 * server", worth that server's excess comps), whether or not it says a name. `move` is talkMove() of the plan turn.
 * False when it cannot be told.
 */
export function talkOffered(d, thread, move, ctx = {}, consultants = CONSULTANTS) {
  const t = thread ? readThread(thread) : null;
  const c = t ? consultantFor(t.area, consultants) : null;
  if (!c || !t.chosen?.id || !move) return false;
  try {
    const facts = [...(ctx.facts || []), ...(c.facts ? c.facts(d, ctx) : [])];
    const worth = (o) => (o.stake && Number.isFinite(o.stake.value) ? money(Math.round(o.stake.value)) : null);
    return c.options(d, { ...ctx, facts }, t.slots || {}).some((o) => o.id === t.chosen.id && String(o.title || '').slice(0, 200) === move.title && worth(o) === (move.value ?? null));
  } catch { return false; }
}

/**
 * What the brain logs for a step of a conversation, by the same rule as the
 * Pass: picking an option is 'opened' (and a 'sous.learn' entry, the move
 * acted on); saying it is done is 'approved' only when the act was a draft to
 * send. An approval sheet's 'approved' comes from the sheet's own confirm
 * (the screen taps it), never from words in the conversation. Anything else
 * logs nothing. `before` is the thread before the turn, `after` after it.
 * @returns {{ learn: { topic: string, id: string } | null, tap: 'opened' | 'approved' | null, move: any }}
 */
export function talkLog(before, after, turn, consultants = CONSULTANTS) {
  const a = after ? readThread(after) : null;
  const b = before ? readThread(before) : null;
  const none = { learn: null, tap: null, move: null };
  if (!a?.chosen?.id) return none;
  const move = talkMove(a, turn, consultants);
  if (!move) return none;
  const picked = a.stage === 'plan' && turn?.chosen === a.chosen.id && !(b?.stage === 'plan' && b?.chosen?.id === a.chosen.id);
  if (picked) return { learn: { topic: move.topic, id: move.id }, tap: 'opened', move };
  // Only a draft taken to send commits here; an approval is 'approved' from the sheet's own confirm, never from chat.
  const committed = !!a.chosen.doneAt && !b?.chosen?.doneAt && a.chosen.actKind === 'email';
  return committed ? { learn: null, tap: 'approved', move } : none;
}

/**
 * One record per open conversation: "You and I are working on supplier
 * prices. Next step: send the email, then tell me." With say and todo, so the
 * Pass and the nightly job can pick it up. Null when nothing is open.
 */
export function talkFact(thread, consultants = CONSULTANTS) {
  const t = thread ? readThread(thread) : null;
  const c = t ? consultantFor(t.area, consultants) : null;
  if (!c || !['ask', 'options', 'plan', 'follow'].includes(t.stage)) return null;
  const n = t.stage === 'plan' ? NEXT.plan[t.chosen?.actKind] || NEXT.plan.none : NEXT[t.stage];
  const chose = t.chosen?.title ? ` We chose: ${lowerFirst(t.chosen.title).replace(/[.!?]$/, '')}.` : '';
  return {
    id: `talk:${c.area}`, topic: c.topics[0], label: 'Our conversation', go: c.page,
    text: `You and I are working on ${c.name}.${chose} Next step: ${n[0]}.`,
    say: `We are working on ${c.name}. Next, ${n[0]}.`, todo: n[1],
  };
}

/**
 * The follow-up for a conversation whose plan the person said is done, read
 * from the data now, for the nightly job. Only news is returned: it worked,
 * it got worse, or something came in that reopens the choices. The text is
 * the consultant's own, checked like any turn; a figure not in the records
 * drops the news (nothing is said rather than something unbacked).
 * @returns {{ area: string, name: string, status: string, say: string, stake: any } | null}
 */
export function talkFollowUp(d, thread, ctx = {}) {
  const t = thread ? readThread(thread) : null;
  const consultants = ctx.consultants || CONSULTANTS;
  const c = t ? consultantFor(t.area, consultants) : null;
  if (!c || t.stage !== 'follow' || !t.chosen?.doneAt) return null;
  const notes = Array.isArray(ctx.notes) ? ctx.notes : [];
  const base = ctx.facts || sousFacts(d, { noticed: sousNoticed(d), notes, role: ctx.voice || sousRole(ctx.role || 'owner') });
  const cctx = { ...ctx, notes };
  const facts = [...base, ...(c.facts ? c.facts(d, cctx) : []), ...threadFacts(t)];
  const fu = c.followUp(d, { ...cctx, facts }, t.slots, t.chosen);
  const status = fu?.check?.status;
  if (!fu?.say || !(['worked', 'worse', 'quote-in'].includes(status) || fu.reopen)) return null;
  const corpus = turnCorpus(facts, { stake: fu.stake });
  if (!figuresOk(fu.say, corpus) || /—/.test(fu.say)) return null;
  return { area: c.area, name: c.name, status: status || 'reopen', say: fu.say, stake: fu.stake || null };
}
