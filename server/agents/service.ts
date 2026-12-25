// The crew from the outside: run a cycle, show what it did, let a person
// decide what it proposed, and ask the copilots. A person's decision is
// carried out by the same services as everywhere else (startWindow,
// createTask, saveAction), with that person as the actor, never an agent.
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';

import { numbersOk, sourcedOk } from '../../lib/ai/sous.js';
import { answer } from '../../lib/agents/copilot.js';
import { approvalFor, CREW, LEVER_ACCOUNT, rankingBody } from '../../lib/agents/crew.js';
import { runCycle } from '../../lib/agents/cycle.js';
import { LEVEL_LABEL, NEVER } from '../../lib/agents/policy.js';
import { findingTest } from '../../lib/data/findings.js';
import { deriveRoom } from '../../lib/data/model.js';
import type { Db } from '../db/client';
import { agentCycles, agentEvents, agentProposals, agentRuns, auditLog, orgs, users } from '../db/schema';
import { changeAction, storedAction } from '../action-lock';
import { GROUP, loadActions, saveAction } from '../actions';
import { loadDataset } from '../dataset';
import { InputError } from '../org';
import { startWindow } from '../proof';
import { AuthError, can, type Viewer } from '../session';
import { peopleView, type PeopleView } from '../people-view';
import { createTask, isStaffTask, listTasks } from '../tasks';
import { aiAllowance, aiConfigured, askClaude } from '../ai/claude';
import { dbStore } from './store';

type V = Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>;

/** One cycle for one group. Two at once for the same group would race, so a running one is waited out. */
export async function runAgents(db: Db, orgId: string, { trigger = 'schedule', now = new Date(), fetchImpl }: { trigger?: string; now?: Date; fetchImpl?: typeof fetch } = {}) {
  const [busy] = await db.select({ id: agentCycles.id }).from(agentCycles).where(and(eq(agentCycles.orgId, orgId), sql`${agentCycles.finishedAt} is null`, gt(agentCycles.startedAt, new Date(Date.now() - 5 * 60e3))));
  if (busy) return { ok: false as const, error: 'The crew is already running for this group. Give it a minute.' };
  const r = await runCycle({ store: dbStore(db, orgId, { now, ...(fetchImpl ? { fetchImpl } : {}) }), trigger });
  const { log: _log, ...summary } = r;
  return { ok: true as const, ...summary };
}

const crewMeta = () => CREW.map((a) => ({ id: a.id, name: a.name, does: a.does, permission: a.permission, level: LEVEL_LABEL[a.permission as keyof typeof LEVEL_LABEL], on: a.on, emits: a.emits }));

type Line = { roomId: string | null; payload?: unknown; title?: string | null; body?: string | null; note?: string | null; kind?: string };
const FINDING_LISTS = ['top', 'new', 'gone', 'changed', 'blocked', 'items'] as const;

/**
 * One line of the crew's work (a proposal or a hand-off) as a role without `staff.names` is given it, or
 * null when it is about one person (server/people-view.ts). A line that points at one finding or one task
 * goes when that finding is one only the full room builds, or that task is one this role is not handed.
 * A line that lists findings (the week's order of work, what was ranked, what changed) keeps the others,
 * and the order of work's sentence and hours are worked out again from what is left. Whatever remains is
 * dropped if it still says a person's name.
 */
function scrubLine<T extends Line>(line: T, view: PeopleView, tasksSeen: Set<string>): T | null {
  const p = line.payload && typeof line.payload === 'object' && !Array.isArray(line.payload) ? { ...(line.payload as Record<string, unknown>) } : null;
  let out = line;
  if (p) {
    if (view.finding(line.roomId, p.candidateId) || view.finding(line.roomId, p.id)) return null;
    if (typeof p.taskId === 'string' && !tasksSeen.has(p.taskId)) return null;
    for (const k of FINDING_LISTS) if (Array.isArray(p[k])) p[k] = (p[k] as unknown[]).filter((x) => !view.finding(line.roomId, typeof x === 'string' ? x : (x as { id?: unknown } | null)?.id));
    out = { ...line, payload: p };
    if (line.kind === 'ranking' && Array.isArray(p.items) && p.items.length !== ((line.payload as { items: unknown[] }).items).length) {
      const items = p.items as { chosen?: boolean; hours?: number }[];
      p.usedHours = +items.filter((x) => x.chosen).reduce((t, x) => t + (x.hours ?? 0.5), 0).toFixed(2);
      out = { ...out, body: rankingBody(items, p.budgetHours) };
    }
  }
  return view.says(line.roomId, [out.title, out.body, out.note, out.payload]) ? null : out;
}

/**
 * System screen: the crew, its last cycle's handoffs, and what waits on a person. `role` is the reader's:
 * a role without `staff.names` gets no line about one person (scrubLine). Leave it out only for the
 * system's own reads and tests of the crew itself.
 */
export async function agentStatus(db: Db, orgId: string, roomScope: string[] | null = null, role?: string | null) {
  // A person with a room list sees what the crew did in those rooms. Lines with no room are about the
  // whole group (billing, account mappings, every room's sync), so they stay with people who see every room.
  const inScope = (roomId: string | null) => !roomScope || (!!roomId && roomScope.includes(roomId));
  const reduced = role !== undefined && !can(role, 'staff.names');
  const view = reduced ? await peopleView(db, orgId, role) : null;
  const tasksSeen = reduced ? new Set((await listTasks(db, orgId, roomScope, role)).map((t) => t.id)) : new Set<string>();
  const told = <T extends Line>(lines: T[]): T[] => (view ? lines.flatMap((l) => { const x = scrubLine(l, view, tasksSeen); return x ? [x] : []; }) : lines);
  const cycles = await db.select().from(agentCycles).where(eq(agentCycles.orgId, orgId)).orderBy(desc(agentCycles.startedAt)).limit(10);
  const last = cycles.find((c) => c.finishedAt) ?? null;
  const events = told(last ? (await db.select().from(agentEvents).where(eq(agentEvents.cycleId, last.id)).orderBy(agentEvents.seq)).filter((e) => inScope(e.roomId)) : []);
  const runs = (last ? (await db.select().from(agentRuns).where(eq(agentRuns.cycleId, last.id))).filter((r) => inScope(r.roomId)) : [])
    // A run's notes and errors are sentences an agent wrote: one that names a person is not for this role.
    .map((r) => (view ? { ...r, notes: (r.notes as string[]).filter((n) => !view.says(r.roomId, n)), error: r.error && view.says(r.roomId, r.error) ? 'An error that names a person. Ask a GM or the owner.' : r.error } : r));
  const recent = await db.select({ agent: agentRuns.agent, n: sql<number>`count(*)::int`, errors: sql<number>`sum(case when ${agentRuns.ok} then 0 else 1 end)::int`, at: sql<Date>`max(${agentRuns.at})` }).from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), gt(agentRuns.at, new Date(Date.now() - 30 * 864e5)))).groupBy(agentRuns.agent);
  const proposals = told((await db.select().from(agentProposals).where(eq(agentProposals.orgId, orgId)).orderBy(desc(agentProposals.updatedAt)).limit(200)).filter((p) => inScope(p.roomId)));
  const refused = told((await db.select().from(agentEvents).where(and(eq(agentEvents.orgId, orgId), eq(agentEvents.type, 'policy.refused'))).orderBy(desc(agentEvents.at)).limit(20)).filter((e) => inScope(e.roomId)));
  return {
    crew: crewMeta().map((a) => {
      const mine = runs.filter((r) => r.agent === a.id);
      const s = recent.find((x) => x.agent === a.id);
      return { ...a, lastCycle: { runs: mine.length, ok: mine.every((r) => r.ok), notes: mine.flatMap((r) => r.notes as string[]).slice(0, 6), applied: mine.reduce((acc, r) => { for (const [k, v] of Object.entries(r.applied as Record<string, number>)) acc[k] = (acc[k] || 0) + v; return acc; }, {} as Record<string, number>), errors: mine.filter((r) => !r.ok).map((r) => r.error) }, month: s ? { runs: s.n, errors: s.errors, at: s.at } : null };
    }),
    cycles: cycles.map((c) => ({ id: c.id, trigger: c.trigger, startedAt: c.startedAt, finishedAt: c.finishedAt, summary: c.summary })),
    last: last ? { id: last.id, trigger: last.trigger, startedAt: last.startedAt, summary: last.summary, events: events.map((e) => ({ seq: e.seq, type: e.type, from: e.from, to: e.to, roomId: e.roomId, payload: e.payload })) } : null,
    proposals: proposals.map((p) => ({ id: p.id, key: p.key, agent: p.agent, kind: p.kind, roomId: p.roomId, title: p.title, body: p.body, needs: p.needs, payload: p.payload, status: p.status, decidedBy: p.decidedBy, decidedAt: p.decidedAt, note: p.note, updatedAt: p.updatedAt })),
    refused: refused.map((e) => ({ from: e.from, at: e.at, ...(e.payload as object) })),
    never: NEVER.map((n) => ({ id: n.id, text: n.text })),
  };
}

const who = async (db: Db, userId: string) => {
  const [u] = await db.select({ name: users.name, email: users.email, anon: users.isAnonymous }).from(users).where(eq(users.id, userId));
  return u ? (u.anon ? 'Sample guest' : u.name || u.email) : 'someone';
};

/** A person accepts or rejects what the crew proposed. */
export async function decide(db: Db, v: V, id: string, raw: unknown) {
  const { decision, note } = (raw ?? {}) as { decision?: string; note?: string };
  if (decision !== 'accept' && decision !== 'reject') throw new InputError('decision must be accept or reject');
  const [p] = await db.select().from(agentProposals).where(and(eq(agentProposals.orgId, v.orgId), eq(agentProposals.id, id)));
  if (!p) throw new InputError('no such proposal');
  if (p.roomId && v.rooms && !v.rooms.includes(p.roomId)) throw new AuthError(403, 'That room is not one of yours.');
  if (p.status !== 'open') throw new InputError(`Already ${p.status}.`);
  if (p.needs !== 'human') throw new InputError('Nothing to decide: this one is for information.');
  if (p.kind === 'mapping' && !can(v.role, 'books.write')) throw new AuthError(403, 'Account mappings are confirmed by an owner, admin or accountant.');
  const name = await who(db, v.userId);
  let outcome = '';
  if (decision === 'accept') {
    const payload = p.payload as Record<string, unknown>;
    if (p.kind === 'plan' || p.kind === 'replicate') {
      const loaded = await loadDataset(db, v.orgId);
      const roomId = p.roomId!;
      const c = deriveRoom(loaded!.ds, roomId).candidates.find((x: { id: string }) => x.id === payload.candidateId);
      if (!c) throw new InputError('That finding is no longer in this room’s data. Run the crew again for a fresh plan.');
      const appr = (payload.approval as { approvalId: string; system: string; diff: [string, string, string][] } | undefined) ?? approvalFor(c, loaded!.ds.rooms[roomId]);
      const task = await createTask(db, v, { roomId, approvalId: appr.approvalId, title: c.title, system: appr.system, diff: appr.diff });
      const test = findingTest(c);
      let started = '';
      if (test) {
        try { await startWindow(db, v, { roomId, lever: test.lever, dish: test.dish }); started = ' A 28-day test started.'; } catch (e) { started = ` No test started: ${e instanceof Error ? e.message : String(e)}`; }
      }
      outcome = `Task “${task.title ?? c.title}” created for the change.${started}`;
    } else if (p.kind === 'mapping') {
      const lever = String(payload.lever);
      // The map is one saved value for the group: read it and write it back under the key's lock, so two mappings
      // confirmed at the same moment both stay in it.
      await changeAction(db, v.orgId, GROUP, 'glmap', async (tx) => {
        const cur = ((await storedAction(tx, v.orgId, GROUP, 'glmap'))?.value ?? {}) as Record<string, { account: string; by: string; at: string }>;
        await saveAction(tx, v, { key: 'glmap', value: { ...cur, [lever]: { account: String(payload.account ?? LEVER_ACCOUNT[lever as keyof typeof LEVER_ACCOUNT]?.account), by: name, at: new Date().toISOString() } }, summary: `${lever} savings → ${payload.account}` });
      });
      outcome = `${lever} savings now map to ${payload.account}, confirmed by ${name}.`;
    } else {
      outcome = 'Marked done.';
    }
  }
  await db.update(agentProposals).set({ status: decision === 'accept' ? (p.kind === 'todo' ? 'done' : 'accepted') : 'rejected', decidedBy: name, decidedAt: new Date(), note: (decision === 'reject' ? String(note ?? '').slice(0, 400) : outcome) || null, updatedAt: new Date() }).where(eq(agentProposals.id, p.id));
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: `agents.${decision}`, detail: { key: p.key, kind: p.kind, roomId: p.roomId, outcome } });
  return { ok: true, outcome: outcome || 'Rejected. The crew won’t propose it again for 14 days.' };
}

type Scopable = { rooms: { id: string }[]; windows: { roomId: string }[]; proposals: { roomId?: string | null }[]; tasks: { roomId: string; approvalId: string }[]; invoices: unknown[]; glmap: object };

/**
 * The crew's facts cover the whole group. A copilot's answer is built only from the viewer's part of
 * them: their rooms, group-wide proposals only for people who run the group, no task about a person
 * for a role that may not see names, and no invoices or accounts without the books.
 */
export function factsFor<F extends Scopable>(v: Pick<Viewer, 'role' | 'rooms'>, facts: F): F {
  const mine = (roomId: string | null | undefined) => (roomId ? !v.rooms || v.rooms.includes(roomId) : can(v.role, 'group.manage'));
  return {
    ...facts,
    rooms: facts.rooms.filter((r) => mine(r.id)),
    windows: facts.windows.filter((w) => mine(w.roomId)),
    proposals: facts.proposals.filter((p) => mine(p.roomId)),
    tasks: facts.tasks.filter((t) => mine(t.roomId) && (can(v.role, 'staff.names') || !isStaffTask(t.approvalId))),
    ...(can(v.role, 'books.view') ? {} : { invoices: [], glmap: {} }),
  };
}

/** Ask a copilot. The answer is built from facts; Claude (when configured) only rephrases them. */
export async function ask(db: Db, v: V, raw: unknown, fetchImpl?: typeof fetch) {
  const { who: role, question, roomId } = (raw ?? {}) as { who?: string; question?: string; roomId?: string };
  const q = String(question ?? '').trim().slice(0, 500);
  if (!q) throw new InputError('Ask a question.');
  // The accountant copilot is for the roles that may see the books; anyone else gets the operator.
  const copilot = role === 'accountant' && can(v.role, 'books.view') ? 'accountant' : 'operator';
  const facts = await dbStore(db, v.orgId).facts();
  const scoped = factsFor(v, facts);
  const base = answer(copilot, q, scoped, { roomId: roomId && (!v.rooms || v.rooms.includes(roomId)) ? roomId : undefined });
  let text = base.text, phrased = false;
  const hold = base.topic !== 'help' && aiConfigured('agents.ask') ? await aiAllowance(db, v.orgId, 'ask', v.userId) : null;
  if (hold) {
    // The built-in answer is one fact per line; each gets an id so the re-phrasing can say which line a figure comes from.
    const records = base.text.split('\n').filter((l) => l.trim()).map((line, i) => ({ id: `f${i + 1}`, text: line }));
    const r = await askClaude<{ text: string; used?: string[] }>({
      job: 'agents.ask',
      system: `You are Coversight's ${copilot} copilot for a restaurant group. Answer the question using only the facts given. Each fact has its id in square brackets. Keep every number exactly as given and list the id of the fact each number comes from: every number in your reply is checked against the facts you say you used, and your reply is discarded if one is not there, because a number that is not in a fact you list counts as made up. Add no new numbers, estimates or advice beyond the facts. Plain words, at most 120 words. If the facts don't answer it, say so.`,
      schema: { type: 'object', additionalProperties: false, required: ['text', 'used'], properties: { text: { type: 'string' }, used: { type: 'array', items: { type: 'string' }, description: 'The ids of the facts the reply draws on, exactly as written in the square brackets. Every number in the reply must be in one of these facts. Empty when the reply holds no number.' } } },
      maxTokens: 2000,
      messages: [{ role: 'user', content: `Question: ${q}\n\nFacts:\n${records.map((f) => `[${f.id}] ${f.text}`).join('\n')}` }],
    }, fetchImpl);
    const t = r.ok ? String(r.data.text ?? '').trim() : '';
    // Keep the phrasing only if it introduced no number the facts don't contain (the floor) and each number is in a
    // fact the reply cited, as the same kind of figure (the source), so one room's dollars are never said of another.
    // A figure typed in the question is not a fact, so it does not count.
    if (t && numbersOk(t, base.text) && sourcedOk(t, r.ok ? r.data.used : null, records).ok) { text = t; phrased = true; }
  }
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'agents.ask', detail: { copilot, topic: base.topic, phrased, engine: phrased ? 'ai' : 'builtin' } });
  await hold?.done();
  return { copilot, topic: base.topic, text, facts: base.text, phrased, cites: base.cites };
}
