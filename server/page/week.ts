// This week, on the server: the same weekView() the screen draws, for one
// room the viewer can see; who marked each week reviewed; and the committed
// improvement plan. The plan is stored append-only in `actions` under
// week.plan, but it is NOT an ACTION_KEYS entry: /api/actions can't write it,
// because committing has to be checked against the week computed here
// (a blocked recommendation can't be committed, titles and figures come from
// the server). The Monday digest (the `week` job) sends each real group's
// rooms their week in review.
import { and, asc, desc, eq, inArray } from 'drizzle-orm';

import { deriveRoom } from '../../lib/data/model.js';
import { awaitingData, buildCommit, DEFAULT_PRICE_FENCE, PLAN_KEY, PLAN_MAX, planState, REVIEW_KEY, setItemStatus, weekDigest, weekView } from '../../lib/data/page/week.js';
import type { Db } from '../db/client';
import { actions, auditLog, orgs, tasks as tasksTable, users } from '../db/schema';
import { changeAction, lockAction, lockMeetingActions, writeAction } from '../action-lock';
import { loadActions, seenSaved } from '../actions';
import { loadDataset } from '../dataset';
import { notify } from '../notify';
import { ConflictError, InputError } from '../org';
import { tasksForOutcomes } from '../outcome-task';
import { listWindows } from '../proof';
import { listTasks, moveTask } from '../tasks';
import { tasksOfFinding } from '../task-events';
import { meetingReader, OWNER_SAYS, type MeetingReader } from './meeting';
import { AuthError, type Viewer } from '../session';

/** The room's own limit on one price change, as Menu prices reads it (`fences.f.maxPrice`). */
function priceFence(acts: Record<string, unknown>): number {
  const n = (acts.fences as { f?: { maxPrice?: unknown } } | undefined)?.f?.maxPrice;
  return typeof n === 'number' && Number.isFinite(n) ? n : DEFAULT_PRICE_FENCE;
}

type Review = { week: string; at: string; note: string | null; by: string | null };
type Plan = { week: string; committedAt: string; revision: number; items: ReturnType<typeof buildCommit> };
type V = Pick<Viewer, 'orgId' | 'rooms'> & Partial<Pick<Viewer, 'userId' | 'role'>>;

/** Who marked each week reviewed: the person whose save first carried that week's current stamp. */
export async function reviewsFor(db: Db, orgId: string, roomId: string, role: string | null = null): Promise<Review[]> {
  const rows = await db.select({ value: actions.value, at: actions.at, name: users.name, anonymous: users.isAnonymous })
    .from(actions).leftJoin(users, eq(users.id, actions.userId))
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, REVIEW_KEY)))
    .orderBy(asc(actions.at), asc(actions.id));
  // A review's note is typed by hand: as the reader's role is given it (server/actions.ts seenSaved), the same as on /api/state.
  const current = ((await seenSaved(db, orgId, role, roomId, REVIEW_KEY, rows.at(-1)?.value ?? {})) ?? {}) as Record<string, { at: string; note?: string }>;
  return Object.entries(current).map(([week, r]) => {
    const first = rows.find((x) => (x.value as Record<string, { at?: string }> | null)?.[week]?.at === r.at);
    return { week, at: r.at, note: r.note ?? null, by: first ? (first.anonymous ? 'A guest' : first.name || null) : null };
  }).sort((a, b) => b.week.localeCompare(a.week));
}

/** The room's latest committed plan, with who committed it and its history of revisions. */
export async function loadWeekPlan(db: Db, orgId: string, roomId: string) {
  const rows = await db.select({ value: actions.value, at: actions.at, summary: actions.summary, name: users.name, anonymous: users.isAnonymous })
    .from(actions).leftJoin(users, eq(users.id, actions.userId))
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, PLAN_KEY)))
    .orderBy(desc(actions.at), desc(actions.id)).limit(40);
  const latest = rows[0];
  const plan = (latest?.value ?? null) as Plan | null;
  const commit = plan ? rows.find((r) => (r.value as Plan | null)?.week === plan.week && (r.value as Plan | null)?.revision === plan.revision && r.summary.startsWith('commit')) : null;
  return {
    plan,
    committedBy: commit ? (commit.anonymous ? 'A guest' : commit.name || null) : null,
    history: rows.map((r) => ({ at: r.at.toISOString(), summary: r.summary, by: r.anonymous ? 'A guest' : r.name || null })).slice(0, 20),
  };
}

async function roomContext(db: Db, v: V, roomId: unknown, now: Date) {
  if (typeof roomId !== 'string' || !roomId) throw new InputError('room is required');
  if (v.rooms && !v.rooms.includes(roomId)) throw new AuthError(403, 'That room is not one of yours.');
  const loaded = await loadDataset(db, v.orgId, v.rooms, v.role);
  if (!loaded?.ds.rooms[roomId]) throw new InputError(`no room '${roomId}' in this group`);
  const sample = !!loaded.org.sample;
  const windows = sample ? null : await withOwners(db, await listWindows(db, v.orgId, v.rooms, now));
  const tasks = (await listTasks(db, v.orgId, [roomId], v.role ?? null)).map((t) => ({ ...t, createdAt: t.createdAt.toISOString() }));
  const acts = (await loadActions(db, v.orgId, [roomId]))[roomId] ?? {};
  const d = deriveRoom(loaded.ds, roomId);
  const view = weekView(d, {
    windows: windows as never,
    hours: (acts.plan as { hours?: number } | undefined)?.hours,
    dismissed: (acts.findings as Record<string, string> | undefined) ?? {},
    matchedWeeks: loaded.ds.matchedWeeks ?? [],
    tasks,
    now,
    fence: priceFence(acts),
  });
  return { view, tasks, sample, d };
}

/* ------------------------------------------------------------------ the committed plan, per reader
 * The plan is stored once, as whoever committed it was given the room. A role without 'staff.names' (floor manager,
 * accountant) reads it shaped, on This Week and in the reply to a commit or a status change (founder, 2026-12-03):
 *  - an item is held back when its finding is one the room as stored builds and the role's reduced room does not
 *    (the overtime move for one person's week, with its dollars), or when its title names anyone the group names;
 *  - an owner the group names reads "A team member" (the weekly meeting's rule for an action's owner);
 *  - a history line is the save's summary, which carries titles and owners: one that names someone, or that is
 *    about a held item, is said in plain words ("commit r2", "status changed").
 * A save by such a role keeps the held items (commitWeekPlan) and cannot move one along (updateWeekPlanItem); an
 * owner sent back as "A team member" keeps the name it stands for (a status change never touches an owner).
 */
type Item = Plan['items'][number];
type Stored = Awaited<ReturnType<typeof loadWeekPlan>>;
const heldItem = (i: Item, r: MeetingReader) => r.one(i.id) || r.says([i.title]);
const reader = (db: Db, v: V, roomId: string, plan: Plan | null, d: unknown) => (v.role ? meetingReader(db, { orgId: v.orgId, role: v.role }, roomId, (plan?.items ?? []).map((i) => i.id), { seen: d }) : Promise.resolve(null));

function seenPlan(stored: Stored, r: MeetingReader | null): Stored {
  if (!r) return stored;
  const held = (stored.plan?.items ?? []).filter((i) => heldItem(i, r));
  const plan = stored.plan && { ...stored.plan, items: stored.plan.items.filter((i) => !held.includes(i)).map((i) => (r.says([i.owner]) ? { ...i, owner: OWNER_SAYS } : i)) };
  const history = stored.history.map((h) => (r.says([h.summary]) || held.some((i) => h.summary.includes(i.title)) ? { ...h, summary: /^commit r\d+/.exec(h.summary)?.[0] ?? 'status changed' } : h));
  return { ...stored, plan, history };
}

/** Who started each window, for "responsible manager" on tests in flight. */
async function withOwners<T extends { userId: string | null }>(db: Db, ws: T[]) {
  const ids = [...new Set(ws.map((w) => w.userId).filter((x): x is string => !!x))];
  const names = ids.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : [];
  return ws.map((w) => ({ ...w, ownerName: names.find((n) => n.id === w.userId)?.name ?? null }));
}

/** The week for one room, scoped to the viewer. */
export async function weekSummary(db: Db, v: V, roomId: unknown, now = new Date()) {
  const { view, tasks, d } = await roomContext(db, v, roomId, now);
  const full = await loadWeekPlan(db, v.orgId, roomId as string);
  const stored = seenPlan(full, await reader(db, v, roomId as string, full.plan, d));
  return {
    view: toJson(view),
    digest: weekDigest(view),
    reviews: await reviewsFor(db, v.orgId, roomId as string, v.role ?? null),
    plan: { ...planState(view, stored.plan, tasks), committedBy: stored.committedBy, history: stored.history },
  };
}

/**
 * Commit (or re-commit, after reviewing revisions) this week's plan.
 * The stored plan is read, changed and written as one step under the key's lock (server/action-lock.ts), so a
 * commit or a move made in the same moment by someone else is in the plan this one builds on. The week itself
 * (roomContext) is worked out before the lock is taken: it reads no part of the plan.
 */
export async function commitWeekPlan(outer: Db, v: V & { userId: string }, body: { roomId?: unknown; week?: unknown; items?: unknown; basedOn?: unknown }, now = new Date()) {
  const { view, tasks, d } = await roomContext(outer, v, body.roomId, now);
  let sent: ReturnType<typeof buildCommit>;
  try { sent = buildCommit(view, body); } catch (err) { throw new InputError((err as Error).message); }
  await changeAction(outer, v.orgId, body.roomId as string, PLAN_KEY, async (db) => {
    let items = sent;
    const full = await loadWeekPlan(db, v.orgId, body.roomId as string);
    const prev = full.plan;
    const same = prev && prev.week === view.period!.start ? prev : null;
    // The revision the person was looking at (0: none yet). Someone committed a newer one since: this commit was
    // built on a plan that no longer stands, so it is refused rather than written over theirs (page audit #5).
    // The plan's one stale check: here, under the key's lock, where the plan it is compared with is the one this
    // commit would replace. The refusal is the one /api/actions gives a stale save (server/actions.ts refuseStale:
    // 409, `stale_version`, the key, and `current`: the newest row's id and the plan as this person's role reads it);
    // nothing is written, so the reply hands no version back. A sender that names no revision (a tab from before
    // this, the hand-over) is not checked, as a save with no version is not.
    if (body.basedOn !== undefined && (same?.revision ?? 0) !== body.basedOn) {
      const [row] = await db.select({ id: actions.id }).from(actions).where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, body.roomId as string), eq(actions.key, PLAN_KEY))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
      const seen = seenPlan(full, await reader(db, v, body.roomId as string, full.plan, d)).plan;
      throw new ConflictError('Someone committed a newer plan for this week after you opened it. Nothing was saved. Reload to see their plan, then commit again.', { reason: 'stale_version', key: PLAN_KEY, current: { id: row?.id ?? null, value: seen } });
    }
    // A commit replaces the plan. The items held back from the person committing are not theirs to replace: they stay, first.
    const r = await reader(db, v, body.roomId as string, same, d);
    const kept = r && same ? same.items.filter((i) => heldItem(i, r)) : [];
    // An owner the group names was handed to this person as "A team member", and the page sends every item back with
    // the owner it was given. That stand-in is not a new owner: the stored one stands. Any other owner is their own choice.
    if (r && same) items = items.map((i) => { const was = same.items.find((x) => x.id === i.id); return i.owner === OWNER_SAYS && was && was.owner !== OWNER_SAYS && r.says([was.owner]) ? { ...i, owner: was.owner } : i; });
    if (kept.length + items.length > PLAN_MAX) throw new InputError(`This week’s plan already holds ${kept.length === 1 ? 'an action' : `${kept.length} actions`} your role is not shown, so there is room for ${PLAN_MAX - kept.length} more.`);
    const plan: Plan = { week: view.period!.start, committedAt: now.toISOString(), revision: same ? same.revision + 1 : 1, items: [...kept, ...items.filter((i) => !kept.some((k) => k.id === i.id))] };
    await save(db, v, body.roomId as string, plan, `commit r${plan.revision}: ${items.map((i) => `${i.title} (${i.owner}, due ${i.due})`).join('; ')}`.slice(0, 400));
  });
  // One action per outcome (server/outcome-task.ts): each committed finding is its task on Today, the same one a
  // decision in the weekly meeting makes. After the plan is saved; committing again finds the tasks already there.
  const made = await tasksForOutcomes(outer, v, body.roomId as string, sent.map((i) => ({ findingId: i.id })), 'week');
  const now2 = made.some((m) => m.taskId) ? (await listTasks(outer, v.orgId, [body.roomId as string], v.role ?? null)).map((t) => ({ ...t, createdAt: t.createdAt.toISOString() })) : tasks;
  return weekSummaryFrom(outer, v, body.roomId as string, view, now2, d);
}

/**
 * Move one committed action along: planned, doing, done, dropped. One step under the key's lock, as a commit is.
 * Dropping an item also ends its task on Today (declined), and the task's step closes the meeting action for the
 * finding: all of it in one transaction, so a failure anywhere leaves every page as it was and reaches the caller.
 */
export async function updateWeekPlanItem(outer: Db, v: V & { userId: string }, body: { roomId?: unknown; week?: unknown; id?: unknown; status?: unknown }, now = new Date()) {
  const ctx = await roomContext(outer, v, body.roomId, now);
  const { view, d } = ctx;
  let tasks: unknown[] = ctx.tasks;
  const roomId = body.roomId as string;
  const dropping = body.status === 'dropped';
  const moved = await outer.transaction(async (t) => {
    const db = t as unknown as Db;
    // Lock order (server/action-lock.ts): the room's meeting-actions lock, the task rows, then the plan's key lock.
    // A drop takes all three; any other move only the key's.
    let ended = 0;
    if (dropping) {
      await lockMeetingActions(db, v.orgId, roomId);
      const live = await db.select({ id: tasksTable.id, status: tasksTable.status }).from(tasksTable).where(and(eq(tasksTable.orgId, v.orgId), eq(tasksTable.roomId, roomId), tasksOfFinding(String(body.id ?? '')), inArray(tasksTable.status, ['open', 'done', 'mismatch']))).orderBy(asc(tasksTable.id));
      // Work already marked done on Today (and so in the meeting) is not dropped from here: the three pages would
      // disagree. Reopen it on Today first. Under the meeting-actions lock, so a Done in the same moment is seen.
      if (live.some((x) => x.status === 'done' || x.status === 'mismatch')) throw new ConflictError('This was marked done on Today. Reopen it there before dropping it from the plan.', { reason: 'stale_status', status: 'done', was: 'open' });
      // The plan is written below, by this step itself: the task's own step leaves it alone.
      for (const x of live) await moveTask(db, v as Parameters<typeof moveTask>[1], x.id, 'decline', { plan: false });
      ended = live.length;
    }
    await lockAction(db, v.orgId, roomId, PLAN_KEY);
    const prev = (await loadWeekPlan(db, v.orgId, roomId)).plan;
    if (!prev || prev.week !== body.week) throw new InputError('There is no committed plan for that week.');
    // An item held back from the person is not in the plan they read, so it is not theirs to move along.
    const r = await reader(db, v, roomId, prev, d);
    if (r && prev.items.some((i) => i.id === body.id && heldItem(i, r))) throw new InputError('That action isn’t in the plan.');
    let next;
    try { next = setItemStatus(prev, String(body.id ?? ''), String(body.status ?? '')); } catch (err) { throw new InputError((err as Error).message); }
    const item = next.items.find((i: { id: string; title: string; status: string }) => i.id === body.id)!;
    await save(db, v, roomId, next, `status: ${item.title} → ${item.status}`);
    return ended;
  });
  if (moved) tasks = (await listTasks(outer, v.orgId, [roomId], v.role ?? null)).map((t) => ({ ...t, createdAt: t.createdAt.toISOString() }));
  return weekSummaryFrom(outer, v, roomId, view, tasks, d);
}

/** Only called under the key's lock (changeAction). */
async function save(db: Db, v: V & { userId: string }, roomId: string, plan: Plan, summary: string) {
  await writeAction(db, { orgId: v.orgId, roomId, key: PLAN_KEY, value: plan, summary, userId: v.userId });
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: `action.${PLAN_KEY}`, detail: { roomId, summary } });
}

async function weekSummaryFrom(db: Db, v: V, roomId: string, view: ReturnType<typeof weekView>, tasks: unknown[], d: unknown) {
  const full = await loadWeekPlan(db, v.orgId, roomId);
  const stored = seenPlan(full, await reader(db, v, roomId, full.plan, d));
  return { plan: { ...planState(view, stored.plan, tasks as never[]), committedBy: stored.committedBy, history: stored.history } };
}

/** Plain JSON (the plan's chosen candidates carry nested objects we don't need over the wire). */
function toJson(view: ReturnType<typeof weekView>) {
  const slim = (c: { id: string; title: string; lever: string; hours: number; p: number; value: number; claim: string; prevent?: boolean } | null) =>
    c && { id: c.id, title: c.title, lever: c.lever, hours: c.hours, p: c.p, value: c.value, claim: c.claim, prevent: !!c.prevent };
  return { ...view, plan: { ...view.plan, chosen: view.plan.chosen.map(slim), next: slim(view.plan.next) } };
}

/** Monday digest for one group: each room's week in the bell (and email, where the room asks for it). Once per room per data week. */
export async function runWeekDigest(db: Db, orgId: string, now = new Date()) {
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
  if (!org || org.sample) return { skipped: 'sample group' };
  const loaded = await loadDataset(db, orgId);
  if (!loaded) return { rooms: 0 };
  const windows = await listWindows(db, orgId, null, now);
  const tasks = (await listTasks(db, orgId)).map((t) => ({ ...t, createdAt: t.createdAt.toISOString() }));
  const acts = await loadActions(db, orgId);
  const sent: string[] = [];
  const waiting: string[] = [];
  for (const id of Object.keys(loaded.ds.rooms)) {
    const room = loaded.ds.rooms[id];
    if (awaitingData(room)) { waiting.push(id); continue; }
    const d = deriveRoom(loaded.ds, id);
    const mine = acts[id] ?? {};
    const view = weekView(d, { windows: windows as never, hours: (mine.plan as { hours?: number } | undefined)?.hours, dismissed: (mine.findings as Record<string, string> | undefined) ?? {}, matchedWeeks: loaded.ds.matchedWeeks ?? [], tasks, now, fence: priceFence(mine) });
    if (!view.period) continue;
    const g = weekDigest(view);
    const row = await notify(db, { orgId, roomId: id, kind: 'week', severity: g.severity as 'info' | 'warn', title: g.title, body: g.body, link: '/week', dedupe: `week:${id}:${view.period.start}` });
    if (row) sent.push(id);
  }
  return { rooms: Object.keys(loaded.ds.rooms).length, sent, waiting };
}
