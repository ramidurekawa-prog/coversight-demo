// Sous on the server: the brief, the answers and the nightly watch, for the
// group and rooms the viewer can see. The facts come from lib/ai/sous.js (the
// same pure code the browser preview runs); Claude, when the AI engine is on,
// writes from those facts and every figure it writes is checked against them.
// With the engine off, busy or over its daily allowance, the built-in brief
// and answers are returned instead, so Sous always answers.
import { and, desc, eq, inArray, like } from 'drizzle-orm';
import { z } from 'zod';

import { citesOk, claimsOk, numbersOk, pairsOk, roomNames, sourcedOk, sousBrief, sousCites, sousFacts, sousHash, sousNoticed, scopeFacts, sousRole, sousSheet, sousSuggest, sousToday } from '../../lib/ai/sous.js';
import { agentAnswer, agentBrief, agentFor, agentRead } from '../../lib/ai/agents.js';
import { agentRecord, sousMoves, sousRemember } from '../../lib/ai/moves.js';
import { addNote, rankMoves, sousLearned } from '../../lib/ai/learn.js';
import { CLASSIFY_RULES, REWORD_RULES, TALK_ROOMS, aiBrief, aiReword, classifySchema, converse, needsReading, openQuestion, readThread, talkFact, talkFollowUp, talkLog, talkOffered, validClass } from '../../lib/ai/converse.js';
import { consultantFor } from '../../lib/ai/consult/index.js';
import { turnCorpus, validateTurn } from '../../lib/ai/consult/contract.js';
import { addSignal, tapFor } from '../../lib/ai/signals.js';
import { QUOTE_KEEP, cleanQuoteRows, compareQuote, quoteRowsFrom } from '../../lib/data/purchasing-scan.js';
import { localDay } from '../../lib/data/page/today.js';
import { CALLS_MAX, recordCalls } from '../../lib/ai/casebook.js';
import { peopleView, type Call, type PeopleView } from '../people-view';
import { callAbout, givenOf, groupPeople, keepHeld, namesAnyone, noteAbout, talkSeen } from '../../lib/data/people.js';
import { orderMoves, roomMoves } from '../../lib/ai/room-moves.js';
import { learningFacts } from '../../lib/ai/learning.js';
import { detailFacts, keptScore } from '../brain-detail';
import { deriveGroup, deriveRoom } from '../../lib/data/model.js';
import { CV_PAGES } from '../../lib/pages.js';
import { changeAction, storedAction, writeAction } from '../action-lock';
import { ACTION_KEYS, ME, NOTES_FULL, addToAction, loadActions, permissionFor } from '../actions';
import { loadDataset } from '../dataset';
import { meetingReader, seenAction } from '../page/meeting';
import type { Db } from '../db/client';
import { actions, auditLog, meetingActions, memberships, orgs, snapshots, testWindows } from '../db/schema';
import { draftEmail, notify } from '../notify';
import { InputError } from '../org';
import { can, type Viewer } from '../session';
import { listTasks } from '../tasks';
import { loadSeries } from '../forecast';
import { covercastFor } from '../page/service';
import { networkContext, rankerFor, snapshotStore } from '../network-layer';
import { aiAllowance, aiConfigured, askClaude } from './claude';
import { modelFor } from './models';

type V = Pick<Viewer, 'orgId' | 'role' | 'rooms'> & { userId: string | null };
/** One room's entry in the person's 'sous.thread' (server/actions.ts). */
type TalkEntry = { /** What the person's role was given of the room's people when the thread was written (lib/data/people.js givenOf). */ given?: 'people' | 'schedule' | 'none'; thread: Record<string, unknown> | null; quotes?: { vendor: string; at: string; rows: { item: string; unit: string; price: number; vendor: string }[] }[]; at: string; reword?: { hash: string; reply: { say: string; detail: string; ask: string; /** The ids of the records the re-wording cited (B8.2). */ used?: string[] } } };
type Fact = { id: string; topic: string; text: string; claim?: string; go?: string; label: string };
type Line = { id: string; icon: string; label: string; text: string; claim: string | null; go?: string };
type Brief = { room: string; role: string; headline: string; lines: Line[]; action: { title: string; why: string; value: string | null; claim: string | null; go: string; cta: string } | null; noticed: { id: string; topic: string; tone: string; icon: string; title: string; text: string; claim: string; go: string }[] };

const ROLE_WORD: Record<string, string> = { owner: 'the owner', gm: 'the general manager', floor: 'a floor manager', accountant: 'the accountant' };

/** What Sous is, said once, for every call. Stable text, so it caches. */
const WHO = `You are Sous, the AI teammate inside Coversight, the platform a restaurant's owner and managers use to run it. You work alongside them: you have read every record for their restaurant and your job is to tell them what it means and what to do next.

Sous works as a team of specialists, one for each page of the platform (Price Watch on Purchasing, Roster Coach on Labor, and so on). They are all you, reading the same records. When a message says which specialist you are, answer from that job's point of view first, then connect it to the rest of the restaurant when the records show a link.

The people you talk to run restaurants. They are busy, often on a phone between tasks, and they do not want to read. Talk to them the way you would across the pass: say it out loud in your head first. Use everyday words a twelve-year-old knows, sentences under fifteen words, and "you" and "your". Say the answer first, then the one thing to do. Never use a business or data word when a kitchen word will do (say "used up too fast", not "variance"; "proven", not "validated"). No jargon, no lists, no markdown, US spelling (labor, modeled).

Records labeled "You told me" are things the people here asked you to remember. Treat them as true about how this restaurant runs and never suggest something that goes against one; if a note is why you are not suggesting something, say so in a few words. The "What works here" record says which kinds of change have been proven at this restaurant: lean toward those.

Everything you know about this restaurant is in the records in the user's message. Each line is one record with its id in square brackets. Work only from those records.

Figures matter more than anything else here, because people act on them. Every figure you write is checked against the records you say you used, and your whole reply is thrown away if one of them is not there. So whenever you write a figure, list the id of the record it comes from: a figure that is not in a record you list counts as made up, even if it is somewhere else in the records. Copy figures exactly as the records write them, and do not add, subtract, average, round or annualize them yourself. When you quote a dollar figure, keep the word that says how sure it is (estimated, modeled, verified, observed): an estimate must never read like money already saved, and "potential" is the right word for anything not yet verified.

If the records do not answer something, say so plainly. A confident guess can cost a restaurant real money; "I don't have that yet" never does.`;

const ANSWER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['answer', 'answered', 'used', 'follow_up'],
  properties: {
    answer: { type: 'string', description: 'The reply: one or two short sentences. The first sentence is the answer or the thing to do; the second, only if needed, is the reason with its figure. The person can open the records for more, so do not list them.' },
    answered: { type: 'boolean', description: 'False when the records do not answer the question.' },
    used: { type: 'array', items: { type: 'string' }, description: 'The ids of the records the answer draws on, exactly as written in the square brackets. Every figure in the answer must be in one of these records. List only the records the answer stands on, at most one for each sentence of it that holds a figure (one in all when none does): an answer that lists more is thrown away.' },
    follow_up: { type: 'string', description: 'One short question the person would naturally ask next that the records can answer, or an empty string.' },
  },
};

const BRIEF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'headline_used', 'lines'],
  properties: {
    headline: { type: 'string', description: 'One sentence, at most 22 words: the single most important thing about this restaurant right now.' },
    headline_used: { type: 'array', items: { type: 'string' }, description: 'The ids of the records any figure in the headline comes from, when it is not already in the headline as it reads now. Empty when there is none.' },
    lines: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['id', 'text', 'used'],
        properties: {
          id: { type: 'string', description: 'The id of the line being rewritten.' },
          text: { type: 'string', description: 'The line, at most 28 words, with the reason it matters when another record explains it.' },
          used: { type: 'array', items: { type: 'string' }, description: 'The ids of the other records any figure in the line comes from, exactly as written in the square brackets. Empty when every figure is already in the line as it reads now.' },
        },
      },
    },
  },
};

/** The room in view and everything Sous reads about it, scoped to what this viewer may see. */
async function context(db: Db, v: V, roomRaw: unknown, now: Date) {
  const loaded = await loadDataset(db, v.orgId, v.rooms, v.role);
  if (!loaded) throw new InputError('Organization not found.');
  const ids = Object.keys(loaded.ds.rooms);
  const roomId = typeof roomRaw === 'string' && roomRaw ? roomRaw : ids[0];
  if (!roomId || !ids.includes(roomId)) throw new InputError('That room is not one of yours.');
  const d = deriveRoom(loaded.ds, roomId);
  const raw = loaded.ds.rooms[roomId] as { fromToast?: unknown; tz?: string };
  const sampleOrg = !!(loaded.org as { sample?: boolean }).sample;
  const [acts, wins, tasks, meetingRows, series, groupWins] = await Promise.all([
    // Saved decisions as this role reads them: the call log without its one-person calls, no people notes, no books.
    loadActions(db, v.orgId, v.rooms, v.userId, v.role),
    db.select({ roomId: testWindows.roomId, lever: testWindows.lever, title: testWindows.title, status: testWindows.status }).from(testWindows).where(and(eq(testWindows.orgId, v.orgId), eq(testWindows.roomId, roomId))),
    listTasks(db, v.orgId, v.rooms, v.role),
    db.select({ id: meetingActions.id, title: meetingActions.title, owner: meetingActions.owner, due: meetingActions.due, status: meetingActions.status, doneWhen: meetingActions.doneWhen, approval: meetingActions.approval, reason: meetingActions.reason, sourceKey: meetingActions.sourceKey, findingId: meetingActions.findingId }).from(meetingActions)
      .where(and(eq(meetingActions.orgId, v.orgId), eq(meetingActions.roomId, roomId), inArray(meetingActions.status, ['open', 'deferred']))).limit(50),
    raw?.fromToast ? loadSeries(db, v.orgId, roomId, raw, now).catch(() => null) : Promise.resolve(null),
    // What a real group's tests showed teaches the order of moves (lib/ai/learning.js); a sample group's never does.
    sampleOrg ? Promise.resolve(null) : db.select().from(testWindows).where(eq(testWindows.orgId, v.orgId)).then((ws) => ws.filter((w) => !v.rooms || v.rooms.includes(w.roomId))),
  ]);
  // Open meeting actions go into the day loop's facts, moves and answers as their own words ("Talk to … about comps"),
  // so they are read here the way the meeting page hands them over (server/page/meeting.ts seenAction): for a role
  // that is not given people, without the ones about one person, and with a team member who owns one not named.
  const reader = meetingRows.length ? await meetingReader(db, v, roomId, meetingRows.flatMap((a) => [a.findingId, a.sourceKey.startsWith('finding:') ? a.sourceKey.slice(8) : null]), { seen: d }) : null;
  const meeting = meetingRows.flatMap((a) => { const seen = seenAction(a, reader); return seen ? [{ id: seen.id, title: seen.title, owner: seen.owner, due: seen.due, status: seen.status }] : []; });
  const saved = (acts[roomId] ?? {}) as { queue?: unknown; findings?: unknown; fences?: unknown; 'receiving.credits'?: Record<string, { state: string; at?: string; cents?: number }>; sous?: Record<string, { at: string; how: 'handled' | 'dismissed'; sig: string; title?: string }>; 'sous.notes'?: { id: string; text: string; at: string }[]; 'sous.learn'?: { topic: string; id: string; at: string }[] };
  const role = sousRole(v.role);
  const today = sousToday(d, { stored: saved.queue ?? null, dismissed: saved.findings ?? {}, windows: wins, tasks, now: now.getTime() });
  // What the room already answered stays quiet until it is due again or its numbers change.
  const memory = sousRemember(sousNoticed(d), saved.sous ?? {}, now.getTime());
  const noticed = memory.active;
  // The day loop: last night against the forecast, today's plan, and every decision still open.
  // An own room reads its Toast days and the same cached Covercast as Service; a sample room computes both from its data.
  const cc = raw?.fromToast && series ? await covercastFor(db, { ...v, userId: v.userId ?? '' }, roomId, today.today, now, fetch).catch(() => null) : null;
  const day = { tasks: tasks.filter((t) => t.roomId === roomId), assigned: today.view?.assigned ?? {}, open: today.open, meeting, fences: saved.fences ?? null, credits: saved['receiving.credits'] ?? null, series, cc, scope: `org:${v.orgId}:room:${roomId}`, now: now.getTime(), ...(raw?.fromToast ? { today: today.today } : {}) };
  // The group is the viewer's own rooms only (the dataset is already scoped), so a manager never reads another room.
  // What the room has taught Sous: its notebook and which kinds of change have worked or been set aside.
  const learned = sousLearned(d, { mem: saved.sous ?? {}, acts: saved['sous.learn'] ?? [] });
  // The brain's own logs for this room: every tap on a call, and the calls as they were first made (docs/BRAIN.md).
  const taps = { signals: ((saved as Record<string, unknown>)['brain.signals'] ?? []) as unknown[], calls: ((saved as Record<string, unknown>)['sous.calls'] ?? []) as unknown[] };
  // The network (docs/NETWORK_LAYER.md): for a real group only, the promoted ranking (refitted on other groups, gate unchanged)
  // and the parts Sous reads as facts (benchmarks, the forecast head start, the ranking's gate, industry data). Each is
  // silent below its floor (lib/ai/sous.js networkFacts), so a sample group or an empty network reads exactly as before.
  const sample = sampleOrg;
  const net = sample ? { ranker: null, network: null } : await networkContext(db, v.orgId, d, saved as Record<string, unknown>, { now }).catch(() => ({ ranker: null, network: null }));
  // The network ranking (docs/NETWORK_LAYER.md 4.2): only for a real group, only a promoted model, and brainRank still
  // uses it only while it beats the rules and this room's own ranking on calls it has not seen. Null leaves the order as is.
  const ranker = net.ranker;
  // One order everywhere (lib/ai/room-moves.js orderMoves, as the browser runs it): the brain, what a real group's tests
  // showed, the room's notes, and a second choice on the room's exploration days.
  const moves = orderMoves(rankMoves(sousMoves(d, { noticed, card: today.card, role, quietIds: memory.quietIds, day }), learned), d, saved as Record<string, unknown>, { windows: groupWins, today: today.today, network: ranker ? { ranker } : null, now: now.getTime() });
  // What the room's learning says (results, edits, overlaps, effect sizes, tests that teach, second choices), each past its floor.
  const group = deriveGroup(loaded.ds);
  const seedNow = (loaded.ds as { now?: { iso?: string } }).now?.iso;
  const learning = learningFacts(d, saved as Record<string, unknown>, { windows: groupWins, asOf: sampleOrg ? seedNow ?? today.today : today.today, rooms: Object.fromEntries(group.rows.map((r: { id: string; name: string }) => [r.id, r.name])), tasks: day.tasks, moves, seedNow, own: !sampleOrg });
  // The detailed rows (server/brain-detail.ts): service-level detail, staffing changes read against the clock-ins and the
  // days the stored rows question, plus the by-service score Mise kept on its nightly pass. A sample group reads none of
  // it and a room with no stored rows gets nothing, so its facts (and the brief's hash) are exactly as before.
  const detail = sampleOrg ? { facts: [] as Fact[] } : await detailFacts(db, { orgId: v.orgId, roomId, sample: sampleOrg, room: raw, now, name: d.profile?.short ?? roomId, tasks: day.tasks, series, cc })
    .then(async (r) => ({ facts: r.detail ? [...(r.facts as Fact[]), ...[await keptScore(db, v.orgId, roomId)].filter(Boolean) as Fact[]] : [] }))
    .catch(() => ({ facts: [] as Fact[] }));
  // The detail facts are scoped to the role like every other fact (a floor lead never reads the staffing cost record).
  const facts = scopeFacts([...sousFacts(d, { role, windows: wins, card: today.card, open: today.open, noticed, group, notes: saved['sous.notes'] ?? [], learned, day, ...taps, ...(cc ? { forecast: cc } : {}), ...(net.network ? { network: net.network } : {}), learning }) as Fact[], ...detail.facts], role) as Fact[];
  const brief = sousBrief(d, { role, facts, noticed, card: today.card, open: today.open }) as Brief;
  // This person's open conversation in the room, as one record ("You and I are working on ..."). It is private to them:
  // it goes only into `personal`, the records for their own answers, never into `facts`, which the cached brief and
  // anything shared with others in the room are written from.
  const talk = (acts[ME]?.['sous.thread'] as Record<string, TalkEntry> | undefined)?.[roomId] ?? null;
  const open = talkFact(talk?.thread ?? null) as Fact | null;
  const personal = open ? [...facts, open] : facts;
  return { org: loaded.org as { sample?: boolean }, roomId, d, role, noticed, facts, personal, brief, moves, memory, saved: saved as Record<string, unknown>, talk, tz: raw?.tz };
}

const records = (facts: Fact[]) => `Records for this restaurant:\n${sousSheet(facts)}`;

/** Ask Claude to write the brief from the facts. Returns null when the engine is off or the text fails the figure check. */
/**
 * True when each sentence of a re-worded brief line that names one of the room's things says the same figures of the same
 * things as the built-in line it re-words: the built-in line is made from the records, so its own pairing stands.
 */
function sameSays(text: string, builtIn: string, names: string[]) {
  const said = (t: string) => names.filter((n) => t.toLowerCase().includes(n.toLowerCase())).sort().join('|');
  return said(text) === said(builtIn) && numbersOk(text, builtIn);
}

async function writeBrief(c: Awaited<ReturnType<typeof context>>, fetchImpl?: typeof fetch): Promise<Pick<Brief, 'headline' | 'lines'> | null> {
  const r = await askClaude<{ headline: string; headline_used?: string[]; lines: { id: string; text: string; used?: string[] }[] }>({
    job: 'sous.brief',
    system: WHO,
    schema: BRIEF_SCHEMA,
    maxTokens: 3000,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: records(c.facts), cache_control: { type: 'ephemeral' } },
        { type: 'text', text: `Write this morning's brief for ${ROLE_WORD[c.role]} of ${c.brief.room}. Rewrite the headline and each line below so it reads as one colleague telling another what matters, connecting it to the reason when another record explains it. Keep each line about the same record it is about now, and return the same line ids. Keep what each one claims: do not call a figure verified, saved, proven, booked or certain when the line does not already say so, unless that figure comes from a record you list that says it.\n\nHeadline now: ${c.brief.headline}\n${c.brief.lines.map((l) => `Line ${l.id} (${l.label}): ${l.text}`).join('\n')}` },
      ],
    }],
  }, fetchImpl);
  if (!r.ok) return null;
  const sheet = sousSheet(c.facts);
  // Two checks, both needed. The floor: no figure the records don't hold at all. Then the source: each figure is in
  // the built-in words being rewritten (already made from the records) or in a record the reply cited for it.
  // Then the claim: the figure checks can't see a line keep its figure and change what it says about it ("kept" into
  // "verified savings"), so a re-wording may not add a claim word the built-in words don't have (claimsOk).
  const names = roomNames(c.d) as string[];
  const sourced = (text: string, cited: unknown, builtIn: string, claim: string | null = null) => {
    if (!numbersOk(text, sheet)) return false;
    const src = sourcedOk(text, cited, c.facts, { also: builtIn });
    // And a figure said of a dish, an item, a supplier or a person is in a cited record about that same one (pairsOk),
    // unless the built-in line being re-worded already says it so.
    return src.ok && claimsOk(text, builtIn, { claim, cited: src.used }).ok && (pairsOk(text, cited, c.facts, names).ok || sameSays(text, builtIn, names));
  };
  const lines = c.brief.lines.map((l) => {
    const mine = r.data.lines?.find((x) => x.id === l.id);
    const text = mine?.text?.trim();
    // A line that fails a check keeps its built-in wording; the rest still read as written.
    return text && text.length <= 400 && sourced(text, mine?.used, l.text, l.claim) ? { ...l, text } : l;
  });
  const headline = String(r.data.headline ?? '').trim();
  return { headline: headline && headline.length <= 300 && sourced(headline, r.data.headline_used, c.brief.headline) ? headline : c.brief.headline, lines };
}

/**
 * Sous for one room: the brief, what it noticed and what to ask. A brief
 * Claude wrote is kept per room and role and reused until the room's facts
 * change, so opening Sous doesn't spend a call each time.
 */
export async function loadSous(db: Db, v: V, roomRaw: unknown, { fetchImpl, now = new Date(), page }: { fetchImpl?: typeof fetch; now?: Date; page?: string | null } = {}) {
  const c = await context(db, v, roomRaw, now);
  const kind = `sous:${c.role}`;
  // 'sourced', 'claims': a brief kept from before the source-linked check or the claim-word check was written without them, so it is not reused.
  const hash = sousHash([...c.facts, { id: 'brief', topic: '', label: '', text: JSON.stringify([c.brief.headline, c.brief.lines.map((l) => l.id), 'sourced', 'claims']) }]);
  let brief: Brief = c.brief, engine: 'ai' | 'builtin' = 'builtin';
  if (aiConfigured('sous.brief')) {
    const [snap] = await db.select().from(snapshots).where(and(eq(snapshots.orgId, v.orgId), eq(snapshots.roomId, c.roomId), eq(snapshots.kind, kind)));
    const kept = snap?.data as { hash: string; headline: string; lines: Brief['lines'] } | undefined;
    if (kept?.hash === hash) {
      brief = { ...c.brief, headline: kept.headline, lines: kept.lines }; engine = 'ai';
    } else {
      const hold = await aiAllowance(db, v.orgId, 'brief');
      if (hold) {
        const written = await writeBrief(c, fetchImpl);
        if (written) {
          brief = { ...c.brief, ...written }; engine = 'ai';
          const data = { hash, headline: written.headline, lines: written.lines };
          await db.insert(snapshots).values({ orgId: v.orgId, roomId: c.roomId, kind, data }).onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: now } });
        }
        await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'sous.brief', detail: { roomId: c.roomId, role: c.role, engine: written ? 'ai' : 'builtin' } });
        await hold.done();
      }
    }
  }
  return { roomId: c.roomId, role: c.role, engine, ai: aiConfigured('sous.ask'), model: modelFor('sous.ask'), brief, suggest: sousSuggest(c.personal, c.role) as string[], agent: agentRead(pageId(page), c.personal, c.noticed, { role: c.role, moves: c.moves }), record: agentRecord(c.d), resolved: c.memory.resolved };
}

/** A page id the app really has; anything else is Sous with no specialty. */
const pageId = (page: unknown) => (typeof page === 'string' && Object.hasOwn(CV_PAGES, page) ? page : '');

const askBody = z.object({
  /** The page the person is on: its agent answers. */
  page: z.string().max(40).optional(),
  roomId: z.string().min(1).max(60).optional(),
  question: z.string().trim().min(1).max(500),
  /** The last few turns, so "and the week before?" makes sense. Never trusted for figures. */
  history: z.array(z.object({ q: z.string().max(500), a: z.string().max(2000) })).max(6).optional(),
});

/** Ask Sous. Answers from the room's facts; says so when they don't cover the question. */
export async function askSous(db: Db, v: V, raw: unknown, { fetchImpl, now = new Date() }: { fetchImpl?: typeof fetch; now?: Date } = {}) {
  const p = askBody.safeParse(raw);
  if (!p.success) throw new InputError('Ask Sous a question (up to 500 characters).');
  const c = await context(db, v, p.data.roomId, now);
  const page = pageId(p.data.page);
  const agent = agentFor(page) as { id: string; name: string };
  const move = agentRead(page, c.personal, c.noticed, { role: c.role, moves: c.moves }).move;
  const local = agentAnswer(page, p.data.question, c.personal, { room: c.brief.room, role: c.role, move }) as { text: string; short?: string; move?: unknown; used: string[]; cites: { label: string; go: string }[]; claim: string | null; grounded: boolean; suggest: string[] };
  let out = { ...local, engine: 'builtin' as 'ai' | 'builtin' };
  // Why a reply the model did write was not shown: a figure the records don't hold, or one not in a record it cited.
  let discarded: 'figures' | 'sources' | 'names' | null = null;
  const hold = aiConfigured('sous.ask') ? await aiAllowance(db, v.orgId, 'ask', v.userId) : null;
  if (hold) {
    const turns = (p.data.history ?? []).flatMap((t) => [{ role: 'user' as const, content: t.q }, { role: 'assistant' as const, content: t.a }]);
    const r = await askClaude<{ answer: string; answered: boolean; used: string[]; follow_up: string }>({
      job: 'sous.ask',
      system: WHO,
      schema: ANSWER_SCHEMA,
      messages: [
        { role: 'user', content: [{ type: 'text', text: `${records(c.personal)}\n\nYou are talking with ${ROLE_WORD[c.role]} of ${c.brief.room}.`, cache_control: { type: 'ephemeral' } }] },
        { role: 'assistant', content: 'I have read the records. What would you like to know?' },
        ...turns,
        // Which specialist is answering goes with the question, after the cached records, so every page shares one cache.
        { role: 'user', content: [agentBrief(page, (CV_PAGES as Record<string, { title: string }>)[page]?.title, c.role), p.data.question].filter(Boolean).join('\n\n') },
      ],
    }, fetchImpl);
    const sheet = sousSheet(c.personal);
    const text = r.ok ? String(r.data.answer ?? '').trim() : '';
    // The floor: no figure that is nowhere in the records, the earlier turns or the question.
    const floor = r.ok && !!text && text.length <= 2000 && numbersOk(text, `${sheet}\n${turns.map((t) => t.content).join('\n')}`, p.data.question);
    // The source: each figure is in a record the reply cited by id. The question's own figures may be said back only
    // by a reply that cites no record (sourcedOk), so a figure the person typed is never shown as checked. The earlier turns
    // come from the browser, so a figure repeated from one still needs its record cited.
    const src = r.ok && floor ? sourcedOk(text, r.data.used, c.personal, { question: p.data.question }) : null;
    // And how many: at most one cited record per sentence that holds a figure (citesOk), so a short reply cannot stand on every record.
    const within = !!src?.ok && citesOk(text, src.used).ok;
    // And names: a figure said of a dish, an item, a supplier or a person must be in a cited record about that same one (pairsOk).
    const paired = within && r.ok && pairsOk(text, r.data.used, c.personal, roomNames(c.d)).ok;
    if (r.ok && text && text.length <= 2000) discarded = !floor ? 'figures' : !within ? 'sources' : paired ? null : 'names';
    if (r.ok && floor && within && paired && src) {
      const used = src.used as Fact[];
      const grounded = r.data.answered !== false && used.length > 0;
      const follow = String(r.data.follow_up ?? '').trim().slice(0, 120);
      out = { text, short: text, move: local.move, used: used.map((f) => f.id), cites: grounded ? sousCites(used) : [], claim: grounded ? (used.find((f) => f.claim)?.claim ?? null) : null, grounded, suggest: grounded ? (follow ? [follow] : []) : (sousSuggest(c.personal, c.role) as string[]), engine: 'ai' };
    }
  }
  // The question itself is not kept: only that one was asked, how it was answered and what it drew on.
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'sous.ask', detail: { roomId: c.roomId, role: c.role, agent: agent.id, engine: out.engine, grounded: out.grounded, used: out.used.slice(0, 6), ...(discarded ? { discarded } : {}) } });
  await hold?.done();
  return { roomId: c.roomId, agent: agent.name, ...out };
}

/**
 * The nightly watch for one group: tell each room's people what Sous noticed
 * (once per finding per week of data), and write the morning briefs ahead of
 * time when the AI engine is on.
 */
export async function runSous(db: Db, orgId: string, { fetchImpl, now = new Date() }: { fetchImpl?: typeof fetch; now?: Date } = {}) {
  const loaded = await loadDataset(db, orgId);
  if (!loaded) return { rooms: 0 };
  const byRoom: Record<string, { noticed: number; told: number; briefs: number; calls: number; talked: number }> = {};
  const [acts, wins, tasks] = await Promise.all([
    loadActions(db, orgId),
    db.select().from(testWindows).where(eq(testWindows.orgId, orgId)),
    listTasks(db, orgId, null),
  ]);
  let views: PeopleView | null = null;
  // The promoted network ranking, the same one Sous's context passes (real groups only; brainRank's gate still decides per room).
  const ranker = (loaded.org as { sample?: boolean }).sample ? null : await rankerFor(snapshotStore(db), orgId).catch(() => null);
  for (const roomId of Object.keys(loaded.ds.rooms)) {
    const d = deriveRoom(loaded.ds, roomId);
    // The consultants' casebook: every move put forward tonight is a call, logged once with what it estimated then.
    const saved = (acts[roomId] ?? {}) as Record<string, unknown>;
    const log = (saved['sous.calls'] ?? []) as unknown[];
    const moves = roomMoves(d, saved, { windows: wins, tasks, now: now.getTime(), network: ranker ? { ranker } : null, learn: (loaded.org as { sample?: boolean }).sample ? null : wins });
    // Each call is marked here, where it is logged, with whether it is about one person (the room as stored offers it and the
    // room without its people does not, or its title names someone), so a role that is not given people reads the log by the
    // mark and the model is never run for a read. Calls logged before they were marked, or by a browser today, are marked too.
    const view = (views ??= await peopleView(db, orgId, '', { full: loaded }));
    const logged = async (from: unknown[]) => {
      const next = recordCalls(from, moves, now.getTime()) as unknown[];
      return { next, marked: (await view.mark(roomId, next as Call[], saved, { derived: d, ctx: { windows: wins, tasks, now: now.getTime() } })) as unknown[] };
    };
    // Worked out on the log this run read at its start, then written under the key's lock (server/action-lock.ts) on the
    // log as it stands then: a call someone logged since (a plan chosen with Sous, a save from the Pass) is kept, and
    // tonight's calls and marks are worked out again on that log. With the tasks and tests given, a mark reads nothing.
    const first = await logged(log);
    let added = first.next.length - log.length;
    if (first.marked !== log) await changeAction(db, orgId, roomId, 'sous.calls', async (tx) => {
      const cur = (await storedAction(tx, orgId, roomId, 'sous.calls'))?.value;
      const stored = (Array.isArray(cur) ? cur : []) as unknown[];
      const { next, marked } = JSON.stringify(stored) === JSON.stringify(log) ? first : await logged(stored);
      const base = next === first.next ? log : stored;
      added = next.length - base.length;
      if (marked !== base) await writeAction(tx, { orgId, roomId, key: 'sous.calls', value: marked, summary: next !== base ? `Logged ${next.length - base.length} consultant call${next.length - base.length === 1 ? '' : 's'}` : 'Marked which consultant calls are about one person', userId: null });
    });
    const week = d.hist?.rows?.at(-1)?.iso ?? 'now';
    const noticed = sousNoticed(d).filter((n: { tone: string }) => n.tone === 'warn');
    let told = 0;
    for (const n of noticed.slice(0, 2)) {
      const row = await notify(db, { orgId, roomId, kind: 'sous.noticed', severity: 'warn', title: `Sous noticed: ${n.title}`, body: n.text, link: `/${n.go}`, dedupe: `sous:${roomId}:${n.id}:${week}` });
      if (row) told += 1;
    }
    // Conversations whose plan is done: the data read again, and the person told when there is news. Never a sample group.
    const notes = (saved['sous.notes'] ?? []) as unknown[];
    const talked = (loaded.org as { sample?: boolean }).sample ? 0 : await followTalks(db, orgId, roomId, roomView(roomId, d, notes, (role) => loadDataset(db, orgId, null, role), groupPeople(loaded.ds) as string[]));
    let briefs = 0;
    if (aiConfigured('sous.brief')) {
      for (const role of ['owner', 'gm'] as const) {
        const r = await loadSous(db, { orgId, userId: null, role, rooms: null }, roomId, { ...(fetchImpl ? { fetchImpl } : {}), now });
        if (r.engine === 'ai') briefs += 1;
      }
    }
    byRoom[roomId] = { noticed: noticed.length, told, briefs, calls: added, talked };
  }
  return { rooms: Object.keys(byRoom).length, byRoom };
}

/* ------------------------------------------------------------------ conversations (docs/CONVERSATIONS.md) */

type Loaded = NonNullable<Awaited<ReturnType<typeof loadDataset>>>;
/**
 * One room and its records as a role is given them, for a note that goes to one person (followTalks). A role
 * that is given people reads the room the job already derived; any other reads the dataset without people
 * (`reduced(role)`: loadDataset with the role), derived once per kind of role and only when such a person
 * has a conversation to follow up.
 */
export function roomView(roomId: string, d: unknown, notes: unknown[], reduced: (role: string) => Promise<Loaded | null>, people: string[] | null = null) {
  const facts = (room: unknown, told: unknown[] = notes) => sousFacts(room, { noticed: sousNoticed(room), notes: told }) as Fact[];
  // The notebook as a role without people is given it (server/actions.ts loadActions): no note that names someone
  // in `people` (everyone the group names, groupPeople), and none at all when the caller cannot say who that is.
  const seenNotes = (notes as { text?: string }[]).filter((n) => !noteAbout(n, people));
  const by = new Map<string, Promise<{ d: unknown; facts: Fact[]; notes: unknown[] } | null>>();
  return (role: string) => {
    const kind = givenOf(role) as string;
    if (!by.has(kind)) {
      by.set(kind, kind === 'people' ? Promise.resolve({ d, facts: facts(d), notes }) : reduced(role).then((seen) => {
        if (!seen?.ds.rooms[roomId]) return null;
        const mine = deriveRoom(seen.ds, roomId);
        return { d: mine, facts: facts(mine, seenNotes), notes: seenNotes };
      }));
    }
    return by.get(kind)!;
  };
}

const talkBody = z.object({
  page: z.string().max(40).optional(),
  roomId: z.string().min(1).max(60).optional(),
  /** What the person typed. */
  text: z.string().trim().max(500).optional(),
  /** A quick answer tapped (its id), or an option picked (its id). Checked against what the thread offers. */
  answer: z.string().max(40).regex(/^[\w:-]+$/).optional(),
  pick: z.string().max(80).regex(/^[\w:.-]+$/).optional(),
  /** A supplier quote or price sheet: pasted text (CSV or a spreadsheet paste) or rows a screen read from a dropped file. */
  quote: z.object({
    vendor: z.string().trim().max(40).optional(),
    text: z.string().max(20_000).optional(),
    rows: z.array(z.object({ item: z.string().max(60), unit: z.string().max(20).optional(), price: z.union([z.number(), z.string().max(20)]), vendor: z.string().max(40).optional() })).max(200).optional(),
  }).optional(),
  /** Start over: the saved thread is cleared. */
  reset: z.boolean().optional(),
  /** Pick up the saved conversation: its open step again, worked out here with everything saved (quotes included). Nothing moves or is logged. */
  resume: z.boolean().optional(),
}).refine((b) => !!(b.text || b.answer || b.pick || b.quote || b.reset || b.resume), 'empty');

/** The person's saved conversations, by room ('sous.thread'), newest value. */
async function loadTalk(db: Db, orgId: string, userId: string): Promise<Record<string, TalkEntry>> {
  const [row] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, `user:${userId}`), eq(actions.key, 'sous.thread'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  const v = row?.value;
  return v && typeof v === 'object' ? (v as Record<string, TalkEntry>) : {};
}

/**
 * One room's saved conversation as this person may read it now (lib/data/people.js talkHeld): a thread written
 * when their role was given more of the room's people than it is now is held back, with its re-wording. The
 * room's names are read (the dataset as stored, no figure worked out) only for an entry saved before `given`.
 */
async function talkEntry(db: Db, v: Pick<V, 'orgId' | 'role'>, roomId: string, entry: TalkEntry | undefined): Promise<TalkEntry | undefined> {
  if (!entry || can(v.role, 'staff.names')) return entry;
  const full = entry.given || !(entry.thread || entry.reword) ? null : await loadDataset(db, v.orgId);
  return talkSeen(entry, v.role, full?.ds.rooms[roomId] ? (groupPeople(full.ds) as string[]) : null) as TalkEntry;
}

/**
 * Save the person's conversations: the schema's bounds and size, the most
 * recent rooms kept. Only this path writes the key. A conversation is a
 * working copy, not a decision log, so it is kept as one row per person,
 * updated in place: talking more never adds rows.
 */
async function saveTalk(outer: Db, v: V & { userId: string }, talkRoom: string, entry: TalkEntry, now = new Date()) {
  const spec = ACTION_KEYS['sous.thread'];
  const roomId = `user:${v.userId}`;
  // One room's conversation is set into the person's saved ones as they stand now, under the key's lock
  // (server/action-lock.ts): a turn taken in another room in the same moment (a second tab) is kept.
  return changeAction(outer, v.orgId, roomId, 'sous.thread', async (db) => {
    const row = await storedAction(db, v.orgId, roomId, 'sous.thread');
    const all = { ...(row?.value && typeof row.value === 'object' ? (row.value as Record<string, TalkEntry>) : {}), [talkRoom]: entry };
    const keep = Object.fromEntries(Object.entries(all).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, TALK_ROOMS));
    const parsed = spec.schema.safeParse(keep);
    if (!parsed.success || JSON.stringify(parsed.data).length > spec.maxBytes) return false;
    if (row) await db.update(actions).set({ value: parsed.data, at: now }).where(eq(actions.id, row.id));
    else await writeAction(db, { orgId: v.orgId, roomId, key: 'sous.thread', value: parsed.data, userId: v.userId });
    return true;
  });
}

/** The quote the person added, as quote rows, or why it could not be read. Never written into the invoices. */
function readQuote(q: NonNullable<z.infer<typeof talkBody>['quote']>) {
  if (q.rows?.length) {
    const rows = cleanQuoteRows(q.rows.map((r) => ({ ...r, price: Number(String(r.price).replace(/[$,\s]/g, '')) }))).filter((r) => r.price > 0).slice(0, QUOTE_KEEP);
    return rows.length ? { rows, vendor: q.vendor || rows.find((r) => r.vendor)?.vendor || '', problem: null } : { rows: [], vendor: '', problem: 'I could not find an item and a price in those rows.' };
  }
  return quoteRowsFrom({ text: q.text || '' }) as { rows: { item: string; unit: string; price: number; vendor: string }[]; vendor: string; problem: string | null };
}

type Turn = Record<string, any> & { say: string; area: string; stage: string };

/**
 * The model re-words a turn like a warm, sharp consultant, from aiBrief() only:
 * the structured turn, the records it may use, what the person told Sous here
 * and the notebook. Its text is kept field by field only where it passes the
 * figure check against those records and the turn's stakes (a figure from outside
 * the turn only from a record the reply cited by id), names nothing the
 * records do not, and leaves the options and acts exactly as they were.
 * Cached by hash in the person's own saved conversation ('sous.thread', person
 * scope), never in the group's snapshots: what they said is theirs alone.
 */
type Reword = NonNullable<TalkEntry['reword']>;
/** The most record ids kept with a cached re-wording (server/actions.ts bounds the same list). */
const REWORD_USED = 12;
async function rewordTurn(db: Db, v: V & { userId: string }, roomId: string, thread: unknown, turn: Turn, facts: Fact[], cache: Reword | null, names: string[], fetchImpl?: typeof fetch): Promise<{ turn: Turn; cache: Reword | null }> {
  const brief = { ...(aiBrief(thread, turn, facts) as { records: string; told: string[]; turn: unknown; corpus: string; sources: Fact[]; built: string; schema: Record<string, unknown>; rules: string[] }), names };
  // 'sourced': a re-wording kept from before the source-linked check carries no ids, so it is asked for again.
  const hash = sousHash([{ id: 'talk', topic: '', label: '', text: JSON.stringify([brief.records, brief.told, brief.turn, 'sourced']) }]) as string;
  let reply = cache?.hash === hash ? cache.reply : null;
  let kept: Reword | null = cache;
  if (!reply) {
    const hold = await aiAllowance(db, v.orgId, 'ask', v.userId);
    if (!hold) return { turn, cache };
    const r = await askClaude<{ say: string; detail: string; ask: string; used?: string[] }>({
      job: 'sous.talk',
      system: WHO,
      schema: brief.schema,
      maxTokens: 1500,
      messages: [{
        role: 'user',
        content: [
          // The records first and cached, so the next turn of the same conversation reads them at the cached price.
          { type: 'text', text: `Records you may use:\n${brief.records}`, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: `${brief.rules.join('\n')}\n\nWhat this person told you in this conversation:\n${brief.told.join('\n') || 'Nothing yet.'}\n\nThe turn to re-word, as JSON:\n${JSON.stringify(brief.turn)}` },
        ],
      }],
    }, fetchImpl);
    await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'sous.talk', detail: { roomId, step: 'reword', area: turn.area, stage: turn.stage, engine: r.ok ? 'ai' : 'builtin' } });
    await hold.done();
    if (!r.ok) return { turn, cache };
    // Only ids of records the model was handed are kept, so what is saved with the person is bounded by the records themselves.
    const known = new Set(brief.sources.map((f) => f.id));
    const used = (Array.isArray(r.data.used) ? r.data.used : []).filter((x): x is string => typeof x === 'string' && known.has(x)).slice(0, REWORD_USED);
    reply = { say: String(r.data.say ?? '').slice(0, 600), detail: String(r.data.detail ?? '').slice(0, 2400), ask: String(r.data.ask ?? '').slice(0, 400), used };
    kept = { hash, reply };
  }
  const out = aiReword(turn, reply, brief) as Turn;
  // The whole turn still passes every check the built-in one did, with the same choices and acts; otherwise the built-in words stand.
  const corpus = turnCorpus(facts, turn);
  const before = validateTurn(turn, corpus).length;
  const same = JSON.stringify([out.options, out.act, out.recommend?.id, out.ask?.answers]) === JSON.stringify([turn.options, turn.act, turn.recommend?.id, turn.ask?.answers]);
  return { turn: same && validateTurn(out, corpus).length <= before ? out : turn, cache: kept };
}

/** The model reads a typed reply as one of the open question's quick answers, checked against the ids offered. */
async function readReply(db: Db, v: V & { userId: string }, roomId: string, question: { id: string; text: string; answers: { id: string; label: string }[] }, text: string, fetchImpl?: typeof fetch): Promise<string | null> {
  const hold = await aiAllowance(db, v.orgId, 'ask', v.userId);
  if (!hold) return null;
  const r = await askClaude<{ answer: string }>({
    job: 'sous.reply',
    system: WHO,
    schema: classifySchema(question.answers.map((a) => a.id)),
    maxTokens: 200,
    messages: [{ role: 'user', content: `${CLASSIFY_RULES.join('\n')}\n\nQuestion: ${question.text}\nQuick answers:\n${question.answers.map((a) => `${a.id}: ${a.label}`).join('\n')}\n\nTheir reply: ${text}` }],
  }, fetchImpl);
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'sous.talk', detail: { roomId, step: 'read', engine: r.ok ? 'ai' : 'builtin' } });
  await hold.done();
  return r.ok ? (validClass(r.data, question) as string | null) : null;
}

/**
 * One turn of a conversation with Sous (lib/ai/converse.js), for the person
 * signed in. The thread comes from their saved 'sous.thread', never from the
 * request. The built-in turn is always computed first and is a complete
 * answer; with the AI engine on and allowance left, the model may only read a
 * typed reply as one of the offered answers and re-word the turn. What the
 * conversation decides is logged like an acted move; lasting things the
 * person said go to the room's notebook.
 */
export async function talkSous(db: Db, v: V, raw: unknown, { fetchImpl, now = new Date() }: { fetchImpl?: typeof fetch; now?: Date } = {}) {
  const p = talkBody.safeParse(raw);
  if (!p.success) throw new InputError('Say something to Sous (up to 500 characters).');
  if (!v.userId) throw new InputError('A conversation needs a signed-in person.');
  const me = { ...v, userId: v.userId };
  const c = await context(db, v, p.data.roomId, now);
  const page = pageId(p.data.page);
  const all = await loadTalk(db, v.orgId, me.userId);
  const entry: TalkEntry = (await talkEntry(db, v, c.roomId, all[c.roomId])) ?? { thread: null, at: now.toISOString() };
  let thread = p.data.reset ? null : (readThread(entry.thread) as Record<string, unknown> | null);
  let quotes = entry.quotes ?? [];
  const notes = (c.saved['sous.notes'] ?? []) as { id: string; text: string; at: string }[];
  const move = agentRead(page, c.personal, c.noticed, { role: c.role, moves: c.moves }).move;
  let input: string | Record<string, unknown> = p.data.reset ? 'start over' : { ...(p.data.text ? { text: p.data.text } : {}), ...(p.data.answer ? { answer: p.data.answer } : {}), ...(p.data.pick ? { pick: p.data.pick } : {}) };
  let quoteProblem: string | null = null;
  if (p.data.quote) {
    const q = readQuote(p.data.quote);
    if (q.rows.length) {
      const vendor = (p.data.quote.vendor || q.vendor || 'The quote').slice(0, 40);
      quotes = [{ vendor, at: now.toISOString(), rows: q.rows }, ...quotes.filter((x) => x.vendor !== vendor)].slice(0, 2);
      input = { quote: true };
    } else quoteProblem = q.problem;
  }
  const ctx = {
    facts: c.personal, notes, quotes: quotes.map((q) => ({ vendor: q.vendor, rows: q.rows })), role: v.role, voice: c.role, room: c.brief.room, page, now: now.getTime(), move,
    fences: c.saved.fences ?? null, approvals: c.saved.approvals ?? null, trials: c.saved['kitchen.trials'] ?? [], floor: c.saved['throughput.floor'] ?? [], waits: c.saved['throughput.waits'] ?? [],
  };
  const ai = aiConfigured('sous.talk');
  // Picking the conversation up: its open step, worked out with everything saved (the quotes too), exactly as the next turn would be. Nothing is saved or logged.
  if (p.data.resume) {
    const r = converse(c.d, thread, { resume: true }, ctx) as { thread: Record<string, unknown> | null; turn: Turn };
    const chosen = (thread?.chosen ?? null) as { draft?: string } | null;
    const { answer: _r, ...shown } = r.turn;
    return { roomId: c.roomId, turn: <Turn>{ ...shown, ...(chosen?.draft && r.turn.stage === 'plan' ? { draftSaved: true } : {}) }, thread, quotes: quoteSummary(c.d, quotes), engine: 'builtin' as const, saved: null };
  }
  if (quoteProblem) {
    const turn: Turn = { say: 'I could not read that quote. Paste it with an item column and a price column.', detail: quoteProblem, stage: (thread?.stage as string) || 'done', area: 'purchasing', cites: ['purchasing'], suggest: [] };
    return { roomId: c.roomId, turn, thread, quotes: quoteSummary(c.d, quotes), engine: 'builtin' as const, saved: null };
  }
  // A typed reply the built-in matcher cannot place: the model may read it as one of the offered answers (checked against their ids).
  if (ai && typeof input === 'object' && typeof input.text === 'string' && !input.answer && thread) {
    const q = openQuestion(c.d, thread, ctx) as { id: string; text: string; answers: { id: string; label: string }[] } | null;
    if (q && needsReading(input.text, q)) {
      const id = await readReply(db, me, c.roomId, q, input.text, fetchImpl);
      // Marked as the model's reading: it moves the conversation on, but never becomes a note in the shared notebook.
      if (id) input = { ...input, answer: id, read: 'ai' };
    }
  }
  const before = thread;
  const out = converse(c.d, thread, input, ctx) as { thread: Record<string, unknown> | null; turn: Turn };
  thread = out.thread;
  let turn: Turn = out.turn;
  let engine: 'ai' | 'builtin' = 'builtin';
  let reword: Reword | null = entry.reword ?? null;
  if (ai && turn.area !== 'general') {
    const cons = consultantFor(turn.area) as { facts?: (d: unknown, ctx: unknown) => Fact[] } | null;
    const facts = [...c.personal, ...(cons?.facts ? cons.facts(c.d, { ...ctx, notes }) : [])];
    const r = await rewordTurn(db, me, c.roomId, thread, turn, facts, reword, roomNames(c.d) as string[], fetchImpl);
    turn = r.turn; reword = r.cache;
    if (turn.engine === 'ai') engine = 'ai';
  }
  // Lasting things the person said go to the room's notebook, through the same saved key the Pass uses.
  const keep = [turn.note, turn.remember].filter((x): x is string => typeof x === 'string' && x.trim().length >= 3);
  let saved: { note: string } | null = null;
  if (keep.length) {
    // Added to the notebook as it is stored when the note is written (addToAction: under the key's lock, as this role
    // reads it), not to the copy this turn read when it began: a note someone else's turn wrote since is kept. A note
    // already there adds nothing, and nothing is written.
    const add = (cur: unknown) => {
      const from = (Array.isArray(cur) ? cur : []) as unknown[];
      let list = from;
      for (const n of keep) list = addNote(list, n, { by: v.role, now: now.getTime() });
      return list === from ? cur : list;
    };
    // A notebook with no room left for this role's note (server/actions.ts settleNotes) refuses it: the conversation
    // goes on, and the reply does not say the note was saved.
    const kept = await addToAction(db, v as Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>, { roomId: c.roomId, key: 'sous.notes', summary: `Sous will remember: ${keep[keep.length - 1]!.slice(0, 120)}` }, add)
      .then((row) => !!row, (err) => { if (err instanceof InputError && err.message === NOTES_FULL) return false; throw err; });
    if (kept) saved = { note: keep[keep.length - 1]! };
  }
  // A choice is logged the way an acted move is: 'sous.learn', a tap and a call in the casebook.
  const log = talkLog(before, thread, turn) as { learn: { topic: string; id: string } | null; tap: 'opened' | 'approved' | null; move: { id: string; topic: string; title: string; value: string | null; claim: string | null; act: unknown; source: string } | null };
  if (log.move && log.tap) {
    // The room's own day, as the Pass's taps are (lib/ai/signals.js), so the once-a-day count lines up whichever path wrote it.
    const day = localDay(now, c.tz) as string;
    const sig = tapFor(log.move, log.tap, day);
    // Which call these lines are about, and whether it is about one person: decided now, by the call's id, and kept
    // with each line (server/actions.ts About), so the activity feed never reads a title to tell (the same choice
    // picked again has the same id and other words). The stored call under this id answers when it says the same
    // words and stake; otherwise it is worked out for this move (talkAbout).
    const [row] = await db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, c.roomId), eq(actions.key, 'sous.calls'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
    const calls = (Array.isArray(row?.value) ? row!.value : []) as Call[];
    // The call as the log would hold it now (lib/ai/casebook.js recordCalls), or null when the move is no consultant's.
    const mine = (recordCalls([], [log.move], now.getTime()) as Call[])[0] ?? null;
    const was = calls.find((x) => x.id === log.move!.id) ?? null;
    const same = !!was && !!mine && was.title === mine.title && (was.value ?? null) === (mine.value ?? null) && typeof was.person === 'boolean';
    const person = same ? was!.person === true : await talkAbout(db, v, c, thread, log.move, ctx, notes);
    const about = { call: log.move.id, person };
    // The tap log is the room's work: a role that may not write it on /api/actions (the accountant) taps nothing by talking.
    const taps = permissionFor('brain.signals');
    // The tap and the "what works here" line are each one line added to the room's list as it is stored when the line
    // is written (addToAction: under the key's lock), not to the list this turn read when it began: a line another
    // person's choice added since is kept. A tap the log already counts today adds nothing, and nothing is written.
    if (sig && (!taps || can(v.role, taps))) await addToAction(db, v as Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>, { roomId: c.roomId, key: 'brain.signals', summary: log.tap === 'approved' ? `Sous: approved: ${log.move.title}` : '' }, (cur) => {
      const signals = (Array.isArray(cur) ? cur : []) as unknown[];
      const next = addSignal(signals, sig, now.getTime()) as unknown[];
      return next === signals ? cur : next;
    }, about);
    if (log.learn) {
      const line = { ...log.learn, at: now.toISOString() };
      await addToAction(db, v as Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>, { roomId: c.roomId, key: 'sous.learn', summary: `Sous: chose ${log.move.title}` }, (cur) => [line, ...(Array.isArray(cur) ? cur : [])].slice(0, 100), about);
      // The casebook's call log is written here directly, so the rule for the key is asked here: a role that may not
      // write it on /api/actions (the accountant, who writes the books and nothing else in a room) logs no call by
      // talking. The log added to is the stored one, read above, never a copy a role was given without its one-person
      // calls (the conversation reads that copy), so a choice made by a floor manager never drops a call held back from them.
      const needs = permissionFor('sous.calls');
      if (mine && (!needs || can(v.role, needs))) {
        // The call is marked here, where it is logged, with whether it is about one person: the nightly job builds
        // no conversation's call, so it can only keep this mark (lib/data/people.js markCalls).
        // A choice picked again under other words or another stake (the private word, now with the bartender) is
        // the same call id: its title, stake, date and mark are brought up to this pick, so the mark never
        // outlives the words it was decided on. A role that is not given people does not replace a call held
        // back from it: the stored call stands.
        // On a full log a new call pushes the oldest out. For a role that is not given people the oldest it loses is
        // one it was given: the calls held back from it stay, all of them (lib/data/people.js keepHeld, as
        // server/actions.ts settleCalls does; a call with no mark is kept too, since nothing here reads the names).
        // Read, changed and written as one step under the key's lock (server/action-lock.ts), on the log as it stands
        // then: the log read above answered who the call is about, and may be a moment old by now (the nightly job,
        // someone else's choice). The stored call under this id is looked at again, by the same rules.
        const moveId = log.move.id;
        await changeAction(db, v.orgId, c.roomId, 'sous.calls', async (tx) => {
          const cur = (await storedAction(tx, v.orgId, c.roomId, 'sous.calls'))?.value;
          const calls = (Array.isArray(cur) ? cur : []) as Call[];
          const was = calls.find((x) => x.id === moveId) ?? null;
          const same = !!was && was.title === mine.title && (was.value ?? null) === (mine.value ?? null) && typeof was.person === 'boolean';
          const held = can(v.role, 'staff.names') ? [] : calls.filter((x) => callAbout(x, null));
          const next = !was ? (held.length ? (keepHeld([{ ...mine, person }, ...calls.filter((x) => !held.includes(x))], held, CALLS_MAX) as Call[]) : [{ ...mine, person }, ...calls].slice(0, CALLS_MAX))
            : same || (!can(v.role, 'staff.names') && callAbout(was, null)) ? calls
            : calls.map((x) => (x.id === mine.id ? { ...mine, person } : x));
          if (next !== calls) await writeAction(tx, { orgId: v.orgId, roomId: c.roomId, key: 'sous.calls', value: next, summary: 'Logged a conversation call', userId: null });
        });
      }
    }
  }
  // A picked plan's email is saved to the person's drafts once, here, when it is picked: never again on a re-show or a resume.
  const act = turn.act as { kind?: string; private?: boolean; subject?: string; body?: string } | null | undefined;
  if (log.tap === 'opened' && turn.stage === 'plan' && act?.kind === 'email' && !act.private && act.subject && act.body && thread?.chosen) {
    const row = await draftEmail(db, me, { kind: turn.area === 'purchasing' ? 'vendor' : 'gm-note', subject: String(act.subject).slice(0, 200), body: String(act.body).slice(0, 5000) }, now).catch(() => null);
    if (row) { thread = { ...thread, chosen: { ...(thread.chosen as Record<string, unknown>), draft: 'saved' } }; turn = { ...turn, draftSaved: true }; }
  } else if (turn.stage === 'plan' && (thread?.chosen as { draft?: string } | undefined)?.draft) turn = { ...turn, draftSaved: true };
  // Saved with what this role is given of the room's people now, so a role given less later does not read it back.
  await saveTalk(db, me, c.roomId, { thread, ...(quotes.length ? { quotes } : {}), ...(reword ? { reword } : {}), given: givenOf(v.role) as TalkEntry['given'], at: now.toISOString() }, now);
  // Only that a turn happened, in which area and stage: never what was typed.
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'sous.turn', detail: { roomId: c.roomId, role: c.role, area: turn.area, stage: turn.stage, engine } });
  const { answer: _a, ...shown } = turn;
  return { roomId: c.roomId, turn: <Turn>{ ...shown, ...(turn.answer ? { answer: { text: turn.answer.text, short: turn.answer.short, used: turn.answer.used, cites: turn.answer.cites, claim: turn.answer.claim, grounded: turn.answer.grounded } } : {}) }, thread, quotes: quoteSummary(c.d, quotes), engine, saved };
}

/**
 * Is the call a conversation is logging about one person? Decided here, where it is logged:
 *  - its title says the name of someone the group names, in any room (the overtime choice: "Move 4 hours off Iris’s week"), or
 *  - the same consultant, on the room without its people, does not offer that choice with the same words and
 *    stake (lib/ai/converse.js talkOffered): "Have a private word with the server", worth one server's excess
 *    comps, names nobody and is still one person's.
 * A role that is given nobody talks from that room already, so only the title is read. When it cannot be told
 * (the room cannot be read without its people), the call is held back.
 */
async function talkAbout(db: Db, v: V, c: Awaited<ReturnType<typeof context>>, thread: unknown, move: { title: string; value: string | null }, ctx: Record<string, unknown>, notes: unknown[]): Promise<boolean> {
  const full = await loadDataset(db, v.orgId);
  const room = full?.ds.rooms[c.roomId];
  if (!room) return true;
  const everyone = groupPeople(full!.ds) as string[];
  if (namesAnyone([move.title], everyone)) return true;
  if (givenOf(v.role) === 'none') return false;
  const seen = await roomView(c.roomId, c.d, notes, (role) => loadDataset(db, v.orgId, null, role), everyone)('');
  if (!seen) return true;
  return !talkOffered(seen.d, thread, move, { ...ctx, facts: seen.facts, notes: seen.notes });
}

/** What each saved quote matched, for the screen: counts and the vendor, never the rows. */
function quoteSummary(d: unknown, quotes: TalkEntry['quotes'] = []) {
  return (quotes ?? []).map((q) => {
    const cmp = compareQuote(d, q.rows, { vendor: q.vendor }) as { lines: unknown[]; cheaper: unknown[]; unmatched: unknown[] };
    return { vendor: q.vendor, at: q.at, rows: q.rows.length, matched: cmp.lines.length, cheaper: cmp.cheaper.length, unmatched: cmp.unmatched.length };
  });
}

/**
 * The person's conversation in one room, to resume it when the Pass opens:
 * the saved thread, the open-conversation record and the quotes they added.
 */
export async function loadTalkFor(db: Db, v: V, roomRaw: unknown) {
  if (!v.userId) throw new InputError('A conversation needs a signed-in person.');
  // The room as this person's role is given it, as the conversation itself reads it (context): the quotes are
  // matched against the room's invoices, never against a dataset that holds people a role is not given.
  const loaded = await loadDataset(db, v.orgId, v.rooms, v.role);
  if (!loaded) throw new InputError('Organization not found.');
  const ids = Object.keys(loaded.ds.rooms);
  const roomId = typeof roomRaw === 'string' && roomRaw ? roomRaw : ids[0];
  if (!roomId || !ids.includes(roomId)) throw new InputError('That room is not one of yours.');
  const entry = await talkEntry(db, v, roomId, (await loadTalk(db, v.orgId, v.userId))[roomId]);
  const thread = readThread(entry?.thread ?? null);
  const d = deriveRoom(loaded.ds, roomId);
  const last = thread ? [...(thread.turns as { by: string }[])].reverse().find((t) => t.by === 'sous') ?? null : null;
  return { roomId, thread, last, open: talkFact(thread), quotes: quoteSummary(d, entry?.quotes ?? []) };
}

/**
 * The nightly follow-up on conversations: for each person whose plan is done
 * (they said so), read the data again and tell them when there is news (it
 * worked, it got worse, a quote reopened the choices). Once per thread and
 * result. Never for a sample group, so a sample guest is never emailed.
 * `view(role)`: the room and its records as that role is given them (runSous roomView).
 */
export async function followTalks(db: Db, orgId: string, roomId: string, view: (role: string) => Promise<{ d: unknown; facts: Fact[]; notes: unknown[] } | null>) {
  const rows = await db.selectDistinctOn([actions.roomId], { roomId: actions.roomId, value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.key, 'sous.thread'), like(actions.roomId, 'user:%'))).orderBy(actions.roomId, desc(actions.at), desc(actions.id));
  let told = 0;
  for (const r of rows) {
    const userId = r.roomId.slice(5);
    const stored = (r.value as Record<string, TalkEntry> | null)?.[roomId];
    if (!stored?.thread) continue;
    const [m] = await db.select({ role: memberships.role, rooms: memberships.rooms }).from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
    if (!m || (m.rooms && !m.rooms.includes(roomId))) continue;
    // The note goes to one person, so it is written as that person's role reads the room: from the dataset
    // without people for a role that is not given them, and never from a thread written when they were given more.
    const entry = await talkEntry(db, { orgId, role: m.role }, roomId, stored);
    const ctx = entry?.thread ? await view(m.role) : null;
    if (!entry?.thread || !ctx) continue;
    const news = talkFollowUp(ctx.d, entry.thread, { facts: ctx.facts, notes: ctx.notes, quotes: (entry.quotes ?? []).map((q) => ({ vendor: q.vendor, rows: q.rows })), role: m.role }) as { area: string; name: string; status: string; say: string } | null;
    if (!news) continue;
    const t = entry.thread as { id?: string };
    const row = await notify(db, { orgId, roomId, userId, kind: 'sous.talk', severity: news.status === 'worse' ? 'warn' : 'info', title: `Sous on ${news.name}: ${news.status === 'worked' ? 'it worked' : news.status === 'worse' ? 'it got worse' : 'something new'}`, body: news.say, link: `/${(consultantFor(news.area) as { page: string } | null)?.page ?? 'today'}`, dedupe: `talk:${userId}:${roomId}:${t.id ?? ''}:${news.status}` });
    if (row) told += 1;
  }
  return told;
}
