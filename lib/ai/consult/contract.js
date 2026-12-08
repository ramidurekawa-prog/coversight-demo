/**
 * The consultant contract: what every area's consultant gives Sous so that a
 * conversation with it works like a good consultant's visit. Pure.
 *
 * A consultant works in six steps, and the engine (lib/ai/converse.js) walks
 * the person through them one turn at a time:
 *
 *   1. diagnose   read the room's own records first and lead with the one
 *                 finding that matters most, with what it is worth
 *   2. ask        ask only what the data cannot answer and would change the
 *                 advice, one question at a time, each with 2-4 quick answers
 *   3. scan       look for better options in the room's own records (and in
 *                 what the person added); never a feed that does not exist
 *   4. options    lay out the choices with the honest downside of each, what
 *                 each is worth and how sure that figure is (its claim)
 *   5. plan       do the legwork up to a draft the person sends, an approval
 *                 sheet or a screen; never send, approve or change anything
 *   6. follow up  read the data again later and say whether it worked
 *
 * THE SHAPE (every function is pure; `d` is a derived room from
 * lib/data/model.js deriveRoom, `ctx` is the conversation context below):
 *
 *   {
 *     area: 'purchasing',            // id, unique; usually the fact topic
 *     page: 'purchasing',            // the lever page it owns (lib/pages.js id)
 *     topics: ['purchasing'],        // fact topics it reads first
 *     name: 'supplier prices',       // plain area name, lower case
 *     matches(message) -> 0..1       // does this message belong to the area
 *     facts?(d, ctx) -> Fact[]       // extra records it reads (sousFacts shape);
 *                                    // every figure it will say must be in one
 *     diagnose(d, ctx) -> {
 *       findings: [{ id, title, say, detail, stake?, cites: [pageId], needs? }],
 *       lead: finding | null,        // the one that matters most
 *       clear: boolean,              // nothing found worth acting on
 *       needs: [string],             // data that would let it say more
 *     }
 *     questions(d, ctx, slots) -> [{ id, ask, why, answers: [{ id, label, words? }],
 *                                    free?, skipIf?, lasting?, note?(answerId, text) }]
 *                                    // ordered, only ones the data cannot answer
 *     options(d, ctx, slots) -> [{ id, title, say, tradeoff, stake?, effort,
 *                                  risk: { level, why }, act, proves, testable,
 *                                  handoff? }]
 *                                    // handoff: { area } hands the person to that
 *                                    // area's consultant when picked (triage);
 *                                    // its act is the screen used when none is registered
 *     recommend(options, slots, d?, ctx?) -> { id, why }
 *     followUp(d, ctx, slots, chosen) -> { say, detail?, stake?, act?,
 *                                          check: { status, proves } }
 *   }
 *
 *   stake   = { value: number, unit: 'a week' | ..., claim: CLAIMS key }
 *   act     = an act in the move-act shape of lib/ai/moves.js:
 *             { kind: 'email', to, subject, body } a draft the person sends
 *             { kind: 'approve', id }               an approval sheet
 *             { kind: 'go', page, goId? }           a screen
 *             { kind: 'check', page, id }           a line check
 *             or null when the option is a conversation, not a task.
 *             An email act may carry `private: true` (talking points about a
 *             person): the screen shows it to the person who asked only and
 *             never logs its body. converse() turns an approve act into a
 *             screen marked `forManager` for a role that cannot approve
 *             (can(role, 'staffing.approve') in lib/auth/roles.js).
 *   chosen  = { id, at, item?, vendor?, price?, unit?, ... } what the plan
 *             was built on, saved in the thread so the follow-up can compare
 *   ctx     = { facts, notes, quotes, role, room, now, heard, ... } (see converse.js).
 *             `role` is the viewer's real role (lib/auth/roles.js), `heard`
 *             the message that opened this turn. The server also passes the
 *             room's saved decisions an area reads: `fences`, `approvals`
 *             (labor, menu), `trials` (kitchen.trials), `floor` and `waits`
 *             (throughput.floor / throughput.waits). Each is optional.
 *   recommend(options, slots, d?, ctx?) gets the room and ctx too, so a
 *             cause the data implies can steer the pick.
 *
 * THE RULES (validateConsultant / validateTurn check them):
 *   - a figure in say/detail/title/tradeoff must be in ctx.facts or carried
 *     by a stake on the same finding or option; nothing is computed in text
 *   - every stake has a claim the repo uses (est, mod, cau, book, obs, sim)
 *   - say is one or two short spoken sentences, plain words, no em-dashes
 *   - a question has 2 to 4 quick answers; any figure in it is in the facts
 *   - an act is a draft, an approval sheet, a screen or a line check
 */
import { money } from '../../data/model.js';
import { numbersOk, sourcedOk, sousSheet } from '../sous.js';

/** Claim keys a stake may carry: Estimated, Modeled, Causal, Bookable, Observed, Calculated, Simulated. */
export const CLAIMS = ['est', 'mod', 'cau', 'book', 'obs', 'calc', 'sim'];
/** The plain word for each claim, as the person reads it. */
export const CLAIM_SAY = { est: 'estimated', mod: 'modeled', cau: 'measured in a test', book: 'verified', obs: 'from your records', calc: 'worked out from your records', sim: 'simulated on past days' };
/** Act kinds an option may end in: the same four a move may. */
export const ACT_KINDS = ['email', 'approve', 'go', 'check'];
/** How long an option takes, in words a person reads (never a figure). */
export const EFFORT = ['a few minutes', 'today', 'this week', 'a few weeks'];
/** Risk levels. Each comes with one reason. */
export const RISK = ['low', 'medium', 'high'];
/** Stages of a conversation. */
export const STAGES = ['diagnose', 'ask', 'options', 'plan', 'follow', 'done'];
/** At most this many questions in one conversation; fewer when the data already answers. */
export const QUESTIONS_MAX = 3;
/** The longest a spoken sentence may be, in words. */
export const SAY_WORDS = 24;

const numbersIn = (s) => (String(s ?? '').match(/\d[\d,]*(?:\.\d+)?/g) || []).map((x) => x.replace(/,/g, '').replace(/\.0+$/, ''));

/** Every figure in a piece of text, read exactly as numbersOk() in lib/ai/sous.js reads it. */
export const figuresIn = (text) => numbersIn(text);

/** A stake as the words a person reads: "$218 a week". */
export const stakeSay = (s) => (s && Number.isFinite(s.value) ? `${money(Math.round(s.value))} ${s.unit || ''}`.trim() : '');

/** The text a stake carries into the check: its rounded and exact figure. */
const stakeCorpus = (s) => (s && Number.isFinite(s.value) ? `${stakeSay(s)} ${Math.round(s.value)} ${s.value.toFixed(2)} ${Math.abs(Math.round(s.value))}` : '');

/** Everything a turn's figures may come from: the facts sheet plus every stake on the turn. */
export function turnCorpus(facts, turn = {}) {
  const stakes = [turn.stake, ...(turn.options || []).map((o) => o.stake), ...(turn.findings || []).map((f) => f.stake)].filter(Boolean);
  return `${sousSheet(facts || [])}\n${stakes.map(stakeCorpus).join('\n')}`;
}

/** True when every figure in `text` is in the facts or a stake. */
export function figuresOk(text, corpus) {
  return numbersOk(text, corpus);
}

/**
 * The source-linked check for AI re-wording, on top of figuresOk() (the floor): every figure in `text` is in the
 * built-in words being re-worded (`builtIn`: the turn's own text and stakes, already made from the records) or in a
 * record the reply cited by id (`sources`), as the same kind of figure. A figure that is somewhere in the records
 * but in no record the reply cited does not pass (sourcedOk in lib/ai/sous.js).
 * @param {string} text @param {unknown} cited ids the reply says it used @param {{ id: string, label?: string, text: string }[]} sources @param {string} [builtIn]
 */
export function figuresSourced(text, cited, sources, builtIn = '') {
  return sourcedOk(text, cited, sources, { also: builtIn }).ok;
}

const sentences = (s) => String(s || '').split(/(?<=[.!?])\s+(?=[A-Z0-9$])/).filter(Boolean);
const wordsIn = (s) => String(s || '').split(/\s+/).filter(Boolean).length;

function spoken(field, text, problems) {
  if (!text) return;
  if (/—/.test(text)) problems.push({ field, problem: 'em-dash' });
  if (/\b(undefined|NaN|null)\b|\{[a-zA-Z-]+\}/.test(text)) problems.push({ field, problem: 'unfilled' });
}

/**
 * The problems with one turn, or [] when it is fit to show.
 * @param {any} turn a turn from converse()
 * @param {string} corpus turnCorpus(facts, turn): where its figures may come from
 * @returns {{ field: string, problem: string }[]}
 */
export function validateTurn(turn, corpus = '') {
  const p = [];
  if (!turn || typeof turn !== 'object') return [{ field: 'turn', problem: 'missing' }];
  if (!turn.say) p.push({ field: 'say', problem: 'missing' });
  const ss = sentences(turn.say);
  if (ss.length > 2) p.push({ field: 'say', problem: 'long' });
  if (ss.some((s) => wordsIn(s) > SAY_WORDS)) p.push({ field: 'say', problem: 'long' });
  if (!STAGES.includes(turn.stage)) p.push({ field: 'stage', problem: 'unknown' });
  const texts = [['say', turn.say], ['detail', turn.detail], ['ask', turn.ask?.text], ['recommend', turn.recommend?.why]];
  (turn.options || []).forEach((o, i) => texts.push([`options.${i}.title`, o.title], [`options.${i}.say`, o.say], [`options.${i}.tradeoff`, o.tradeoff], [`options.${i}.proves`, o.proves]));
  texts.forEach(([field, t]) => {
    if (!t) return;
    spoken(field, t, p);
    if (!figuresOk(t, corpus)) p.push({ field, problem: 'figure' });
  });
  if (turn.ask) {
    const n = turn.ask.answers?.length || 0;
    if (n < 2 || n > 4) p.push({ field: 'ask.answers', problem: 'count' });
  }
  if (turn.stake && !CLAIMS.includes(turn.stake.claim)) p.push({ field: 'stake', problem: 'claim' });
  (turn.options || []).forEach((o, i) => p.push(...optionProblems(o).map((x) => ({ ...x, field: `options.${i}.${x.field}` }))));
  if (turn.act) p.push(...actProblems(turn.act).map((x) => ({ ...x, field: `act.${x.field}` })));
  if (turn.handoff != null && (typeof turn.handoff?.area !== 'string' || !turn.handoff.area)) p.push({ field: 'handoff', problem: 'no-area' });
  return p;
}

function actProblems(act) {
  if (act == null) return [];
  if (!ACT_KINDS.includes(act.kind)) return [{ field: 'kind', problem: 'unknown' }];
  if (act.kind === 'email' && !(act.to && act.subject && act.body)) return [{ field: 'email', problem: 'incomplete' }];
  if (act.kind === 'approve' && !act.id) return [{ field: 'approve', problem: 'no-id' }];
  if ((act.kind === 'go' || act.kind === 'check') && !act.page) return [{ field: 'page', problem: 'missing' }];
  return [];
}

function optionProblems(o) {
  const p = [];
  ['id', 'title', 'say', 'tradeoff', 'proves'].forEach((k) => { if (!o?.[k]) p.push({ field: k, problem: 'missing' }); });
  if (!EFFORT.includes(o?.effort)) p.push({ field: 'effort', problem: 'unknown' });
  if (!RISK.includes(o?.risk?.level) || !o?.risk?.why) p.push({ field: 'risk', problem: 'incomplete' });
  if (typeof o?.testable !== 'boolean') p.push({ field: 'testable', problem: 'missing' });
  if (o?.stake && (!CLAIMS.includes(o.stake.claim) || !Number.isFinite(o.stake.value))) p.push({ field: 'stake', problem: 'claim' });
  if (o?.handoff != null && (typeof o.handoff !== 'object' || typeof o.handoff.area !== 'string' || !o.handoff.area)) p.push({ field: 'handoff', problem: 'no-area' });
  p.push(...actProblems(o?.act).map((x) => ({ ...x, field: `act.${x.field}` })));
  return p;
}

/**
 * The problems with a consultant, or [] when it keeps the contract. With a
 * room (`d`, `ctx.facts`), it is also run: every finding, question and option
 * is checked against the facts and its own stakes.
 * @returns {string[]}
 */
export function validateConsultant(c, d = null, ctx = {}) {
  const p = [];
  if (!c || typeof c !== 'object') return ['not a consultant'];
  ['area', 'page', 'name'].forEach((k) => { if (typeof c[k] !== 'string' || !c[k]) p.push(`${k} missing`); });
  if (!Array.isArray(c.topics) || !c.topics.length) p.push('topics missing');
  ['matches', 'diagnose', 'questions', 'options', 'recommend', 'followUp'].forEach((k) => { if (typeof c[k] !== 'function') p.push(`${k}() missing`); });
  if (c.facts && typeof c.facts !== 'function') p.push('facts must be a function');
  if (p.length || !d) return p;
  const facts = [...(ctx.facts || []), ...(c.facts ? c.facts(d, ctx) : [])];
  const dx = c.diagnose(d, { ...ctx, facts });
  if (!dx || !Array.isArray(dx.findings) || typeof dx.clear !== 'boolean' || !Array.isArray(dx.needs)) return [...p, 'diagnose() shape'];
  dx.findings.forEach((f) => {
    const corpus = turnCorpus(facts, { stake: f.stake });
    ['id', 'title', 'say'].forEach((k) => { if (!f[k]) p.push(`finding ${f.id}: ${k} missing`); });
    [f.title, f.say, f.detail].forEach((t) => { if (t && !figuresOk(t, corpus)) p.push(`finding ${f.id}: a figure not in the facts or its stake`); });
    if (f.stake && !CLAIMS.includes(f.stake.claim)) p.push(`finding ${f.id}: stake claim`);
    if (!Array.isArray(f.cites)) p.push(`finding ${f.id}: cites missing`);
  });
  const qs = c.questions(d, { ...ctx, facts }, {});
  qs.forEach((q) => {
    if (!q.id || !q.ask || !q.why) p.push(`question ${q.id}: id, ask and why are required`);
    if (!(q.answers?.length >= 2 && q.answers.length <= 4)) p.push(`question ${q.id}: 2 to 4 quick answers`);
    if (!figuresOk(q.ask, sousSheet(facts))) p.push(`question ${q.id}: a figure not in the facts`);
  });
  const opts = c.options(d, { ...ctx, facts }, {});
  opts.forEach((o) => {
    optionProblems(o).forEach((x) => p.push(`option ${o.id}: ${x.field} ${x.problem}`));
    const corpus = turnCorpus(facts, { stake: o.stake });
    [o.title, o.say, o.tradeoff, o.proves].forEach((t) => { if (t && !figuresOk(t, corpus)) p.push(`option ${o.id}: a figure not in the facts or its stake`); });
  });
  if (opts.length) {
    const r = c.recommend(opts, {});
    if (!r || !opts.some((o) => o.id === r.id) || !r.why) p.push('recommend() must pick one of the options and say why');
  }
  return p;
}
