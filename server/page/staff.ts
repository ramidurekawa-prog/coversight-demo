// Staff, on the server: the same staffPage() the screen draws, for a room the
// viewer can see, with names and rankings for owners, admins and GMs only
// (other roles get the team-level read without anyone's name). The coach
// (POST /api/page/staff/coach) asks Claude to talk the read through in plain
// words when ANTHROPIC_API_KEY is set; without it, it returns the same read in
// Coversight's own words. It goes through the one AI engine (server/ai/claude.ts). Either way the figures are the ones computed here,
// never the model's: it is given the evidence and told not to add numbers.
import { z } from 'zod';

import { anonymize, evidenceLines, staffPage } from '../../lib/data/page/staff.js';
import { citesOk, numbersOk, pairsOk, sourcedOk } from '../../lib/ai/sous.js';
import { aiAllowance, aiConfigured, askClaude } from '../ai/claude';
import type { Db } from '../db/client';
import { auditLog } from '../db/schema';
import { loadDataset } from '../dataset';
import { InputError } from '../org';
import { reduceFor } from '../people';
import { AuthError, can, type Viewer } from '../session';

type V = Pick<Viewer, 'orgId' | 'rooms' | 'role'>;
// The page model is plain JS; its shape is checked by tests/page-staff.test.*.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Page = any;
/** Who may see names and rankings. */
export const SEES_NAMES = (role: string) => can(role, 'staff.names');

async function pageFor(db: Db, v: V, roomId: unknown): Promise<Page> {
  if (typeof roomId !== 'string' || !roomId) throw new InputError('room is required');
  if (v.rooms && !v.rooms.includes(roomId)) throw new AuthError(403, 'That room is not one of yours.');
  // Read as stored, for every role, on purpose: the team-level read (how many people of each kind, the team's habits)
  // is counted from everyone's rows, and a role without names is handed only anonymize(page), which holds no
  // person's row (staffSummary). The coach is refused for those roles before this is called.
  const loaded = await loadDataset(db, v.orgId, v.rooms);
  if (!loaded?.ds.rooms[roomId]) throw new InputError(`no room '${roomId}' in this group`);
  return staffPage(loaded.ds, roomId);
}

export async function staffSummary(db: Db, v: V, roomId: unknown) {
  const page = await pageFor(db, v, roomId);
  return SEES_NAMES(v.role) ? { view: page, names: true } : { view: anonymize(page), names: false };
}

/** A dataset and its inputs as a role may hold them: for a role without names, no person's rows and the room's totals kept (server/people.ts). */
export const redactStaff = reduceFor;

const coachBody = z.object({ room: z.string().min(1).max(60), person: z.string().regex(/^[\w-]{1,60}$/).nullable().optional(), question: z.string().trim().max(300).optional() });
const COACH_SCHEMA = { type: 'object', properties: { text: { type: 'string' }, used: { type: 'array', items: { type: 'string' }, description: 'The ids of the facts the answer draws on, exactly as written in the square brackets. Every figure in the answer must be in one of these facts. Empty when the answer holds no figure. List only the facts the answer stands on, at most one for each sentence of it that holds a figure (one in all when none does): an answer that lists more is thrown away.' } }, required: ['text', 'used'], additionalProperties: false };

/** The coach's answer: { text, by: 'claude' | 'coversight' }. Goes through the one AI engine (askClaude) and its daily allowance. */
export async function staffCoach(db: Db, v: V & { userId?: string }, raw: unknown, fetchImpl?: typeof fetch) {
  if (!SEES_NAMES(v.role)) throw new AuthError(403, 'Only an owner, admin, regional manager or GM can ask about people.');
  const b = coachBody.safeParse(raw);
  if (!b.success) throw new InputError('Send a room, and optionally a person and a question.');
  const page = await pageFor(db, v, b.data.room);
  if (!page) throw new InputError('no such room');
  const person = b.data.person ? page.people.find((p: { id: string }) => p.id === b.data.person) : null;
  if (b.data.person && !person) throw new InputError('That person isn’t on this room’s team.');
  const fallback = { text: fallbackText(page, person), by: 'coversight' as const };
  const hold = aiConfigured('staff.coach') ? await aiAllowance(db, v.orgId, 'ask', v.userId) : null;
  if (!hold) return fallback;
  const facts = (person
    ? [...evidenceLines(person, page.period), `Coversight's read: ${person.read.title}. ${person.read.line}`, ...person.read.why, ...person.read.alt.map((a: string) => `Could also explain it: ${a}`)]
    : [`Team of ${page.sellers.length} who sell, ${page.period.label}.`, ...Object.entries(page.team.counts).map(([k, n]) => `${k}: ${n}`), ...page.team.missing.map((m: { line: string }) => `Might be missing: ${m.line}`), ...page.team.overCorrect.map((m: { line: string }) => `Might be over-correcting: ${m.line}`), page.team.action ? `Top action: ${page.team.action.title}. ${page.team.action.line}` : '']).filter(Boolean);
  // Each fact is a record with an id, so the answer can say which one a figure comes from. The floor reads the facts
  // without their ids (an id's digits are not a figure).
  const records = facts.map((text: string, i: number) => ({ id: `f${i + 1}`, text }));
  const sheet = records.map((f: { id: string; text: string }) => `[${f.id}] ${f.text}`).join('\n');
  const plain = facts.join('\n');
  const question = b.data.question || (person ? `What should I do about ${person.name}?` : 'What should I focus on with my team this week?');
  const res = await askClaude<{ text: string; used?: string[] }>({
    job: 'staff.coach',
    system: COACH_SYSTEM,
    schema: COACH_SCHEMA,
    maxTokens: 800,
    timeoutMs: 30_000,
    messages: [{ role: 'user', content: `Facts from the restaurant's POS (use only these numbers):\n${sheet}\n\nManager's question: ${question}` }],
  }, fetchImpl);
  const text = res.ok ? String(res.data.text || '').trim().slice(0, 1500) : '';
  // Discard anything that adds a figure the facts don't hold (the floor), puts a figure on a fact it did not cite
  // (the source: sourcedOk), or talks about firing. A figure the manager typed in the question is not a fact: an
  // answer that says it back is discarded, since there is no "unchecked" answer here to show it as.
  // And it may cite at most one fact per sentence that holds a figure (citesOk), so a short answer cannot stand on every fact.
  const src = text ? sourcedOk(text, res.ok ? res.data.used : null, records) : null;
  // A figure said of a person must be in a cited fact about that person (pairsOk): one server's number is never said of another.
  // Asked about one person, every fact is about them (their lines do not repeat their name), so their own name is not checked.
  const people = (page.people as { name?: string }[]).map((p) => p.name).filter((n): n is string => typeof n === 'string' && n.length >= 3 && n !== person?.name);
  const ok = !!text && numbersOk(text, plain) && !!src?.ok && citesOk(text, src.used).ok && pairsOk(text, res.ok ? res.data.used : null, records, people).ok && !/\b(fire|fired|firing|terminate|let (him|her|them) go|dismiss)\b/i.test(text);
  if (v.userId) await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'agents.ask', detail: { roomId: b.data.room, agent: 'staff', engine: ok ? 'ai' : 'builtin' } });
  await hold.done();
  return ok && res.ok ? { text, by: 'claude' as const, model: res.model } : fallback;
}

export const COACH_SYSTEM = [
  'You are Team Coach, part of Coversight, talking to a restaurant owner or GM about their team.',
  'Talk like a calm, experienced restaurant consultant: short, plain, warm, three to five sentences, no lists, no jargon.',
  'Use only the numbers in the facts. Never invent a figure, a reason or a detail about the person.',
  'Each fact has its id in square brackets. Every figure you write is checked against the facts you say you used: list the id of the fact each figure comes from, because a figure that is not in a fact you list counts as made up and your answer is thrown away.',
  'Never say or suggest to fire, terminate or discipline anyone. The strongest you go is "worth a private conversation", and you say what else could explain the number.',
  'Judge only job performance in the POS. Never mention or guess age, gender, health, family or anything personal.',
  'If the facts say too few shifts, say it is too early to tell.',
  'End with one concrete next step the manager can do this week.',
].join(' ');

function fallbackText(page: Page, person: Page) {
  if (person) {
    const r = person.read;
    const parts = [`${r.title}. ${r.line}`, ...r.why.slice(0, 2), ...(r.alt[0] ? [`Before acting: ${r.alt[0]}`] : [])];
    if (r.kind === 'early') parts.push('Look again after a few more weeks of shifts.');
    return parts.join(' ');
  }
  const a = page.team.action;
  const m = page.team.missing[0], o = page.team.overCorrect[0];
  return [a ? `This week: ${a.title.replace(/\.$/, "")}. ${a.line}` : 'Nothing urgent this week.', m ? `You might be missing: ${m.line}` : '', o ? `Don’t over-correct: ${o.line}` : ''].filter(Boolean).join(' ');
}
