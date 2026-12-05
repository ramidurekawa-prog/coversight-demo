// The version and the history of a task and of a meeting action (release record B4.1b, migration 0022).
//
// Version. `tasks.version` and `meeting_actions.version` count every change a person would see: status, owner,
// due date, what is to be done, and what the data showed. Every writer of either table bumps it in the statement
// that makes the change (`bump`) and writes what moved to `task_events` in the same transaction (`recordEvents`).
// A change sent by a person carries the version they were looking at; when the row has moved on it is refused with
// the 409 the saved decisions use (`refuseStaleVersion`; founder, 2026-12-04: refuse the later save and ask to
// reload, never merge, never last save wins). A request with no version is accepted, as a saved decision's is, and
// its event and audit line are marked `unversioned`.
//
// Owner and due date. Both tables carry them as typed columns (`owner_id`: an account; `due_on`: a date).
//  - A meeting action's typed name and text date stay where they were (`owner`, `due`); the typed columns are
//    written with them (`ownerIdFor`, `dueOnOf`) and a row from before reads its old columns.
//  - A task has neither of its own today: its owner and date are those of the meeting action agreed for the same
//    finding. They are copied when the task is made and whenever that action's owner or date changes
//    (`tasksFollow`), and read from the action while the task's columns are null (`ownerDue`).
//
// Nothing here is a figure. A task's events hold no words of the task (a title can name a person): only what moved.
// What the data showed, and a meeting action's earlier words, are stored and given only to a role with names.
// Reading history goes through the task's or the action's own hiding rule first (server/tasks.ts `taskHistory`,
// server/page/meeting.ts `actionHistory`).
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import type { Db } from './db/client';
import { meetingActions, memberships, taskEvents, tasks, users } from './db/schema';
import { ConflictError, InputError } from './org';

export const TASK_EVENTS = ['created', 'owner', 'due', 'status', 'steps', 'evidence'] as const;
export type TaskEvent = (typeof TASK_EVENTS)[number];
export type Change = { event: TaskEvent; from?: unknown; to?: unknown };
/** Who made the change. `system`: nobody pressed anything (the nightly check, a hand-over, a meeting moving a task's owner). */
export type Actor = { userId: string | null; system?: boolean; unversioned?: boolean };
type Subject = { orgId: string; roomId: string } & ({ taskId: string } | { meetingActionId: string });

/** The same words a stale saved decision is refused with (server/actions.ts STALE_SAYS; tests/task-history.test.ts holds them equal). */
export const STALE_TASK_SAYS = 'Someone else changed this since you opened it, so your change was not saved. Reload to see their change, then make yours again.';

/** How a person the group's data names is said to a role that is not given names (the weekly meeting's OWNER_SAYS). */
export const TEAM_MEMBER_SAYS = 'A team member';

/** `set` this beside the columns that change: the row's next version. */
export const bump = (column: typeof tasks.version | typeof meetingActions.version) => sql`${column} + 1`;

/** One string for a value whatever order its fields are in. */
const canon = (x: unknown): string => (Array.isArray(x) ? `[${x.map(canon).join(',')}]` : x && typeof x === 'object' ? `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canon((x as Record<string, unknown>)[k])}`).join(',')}}` : JSON.stringify(x ?? null));
export const sameValue = (a: unknown, b: unknown) => canon(a) === canon(b);

/** The version a request sent: a whole number from 1, or null when it sent none. Anything else is a bad request. */
export function sentVersion(sent: unknown): number | null {
  if (sent === undefined || sent === null) return null;
  if (typeof sent !== 'number' || !Number.isInteger(sent) || sent < 1) throw new InputError('version must be the version you read');
  return sent;
}

/**
 * Refuse a change made from a version that is no longer the row's. Call it with the row locked, before anything is
 * written. `current` is the row as the sender's role is given it, never as stored.
 */
export function refuseStaleVersion(key: string, expected: number | null, version: number, current: unknown): void {
  if (expected === null || expected === version) return;
  throw new ConflictError(STALE_TASK_SAYS, { reason: 'stale_version', key, currentVersion: version, expectedVersion: expected, current: { id: String(version), value: current } });
}

/** Write what changed, in the transaction that changed it. `version` is the row's version after the change. Nothing changed: nothing written. */
export async function recordEvents(tx: Db, subject: Subject, version: number, changes: Change[], actor: Actor) {
  if (!changes.length) return;
  await tx.insert(taskEvents).values(changes.map((c) => ({
    orgId: subject.orgId, roomId: subject.roomId,
    taskId: 'taskId' in subject ? subject.taskId : null, meetingActionId: 'meetingActionId' in subject ? subject.meetingActionId : null,
    version, event: c.event, from: c.from ?? null, to: c.to ?? null,
    userId: actor.system ? null : actor.userId, actor: actor.system ? 'system' : 'person', unversioned: !!actor.unversioned,
    // Timed when written, not when the transaction began: a writer that waited for the row is after the one it waited for.
    at: sql`clock_timestamp()`,
  })));
}

/** `2026-12-09` when the text is a calendar day, else null (an old row can hold anything). */
export const dueOnOf = (due: unknown): string | null => (typeof due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(due) && !Number.isNaN(Date.parse(`${due}T00:00:00Z`)) ? due : null);

/**
 * The account behind a typed owner: the one member of the group whose name is exactly this (capitals and outer
 * spaces aside) and who has the room. Two members of that name, a guest, or nobody: null, and only the typed name
 * is known. The rule a hand-over uses to say whose work an action is (server/handover.ts).
 */
export async function ownerIdFor(db: Db, orgId: string, roomId: string, name: unknown): Promise<string | null> {
  const key = typeof name === 'string' ? name.trim().toLowerCase() : '';
  if (!key) return null;
  const rows = await db.select({ userId: memberships.userId, rooms: memberships.rooms, name: users.name, anonymous: users.isAnonymous })
    .from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.orgId, orgId));
  const hits = rows.filter((r) => !r.anonymous && r.name.trim().toLowerCase() === key);
  const one = hits.length === 1 ? hits[0]! : null;
  return one && (one.rooms == null || one.rooms.includes(roomId)) ? one.userId : null;
}

/** The finding a task's approval names (`agent:`, `lever:`, `menu:`), which is how a meeting action for the same work is found. */
const findingOfApproval = (approvalId: string) => /^(?:agent|lever|menu):([\w.-]+)$/.exec(approvalId)?.[1] ?? null;
const idsOfFinding = (findingId: string) => ['agent', 'lever', 'menu'].map((f) => `${f}:${findingId}`);

type ActionOwner = { owner: string; ownerId: string | null; due: string; dueOn: string | null };
/** The meeting action agreed for a finding in a room: the live one, else the newest. Null when there is none. */
export async function actionForFinding(db: Db, orgId: string, roomId: string, findingId: string): Promise<ActionOwner | null> {
  const rows = await db.select({ owner: meetingActions.owner, ownerId: meetingActions.ownerId, due: meetingActions.due, dueOn: meetingActions.dueOn, status: meetingActions.status, updatedAt: meetingActions.updatedAt })
    .from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.roomId, roomId), eq(meetingActions.sourceKey, `finding:${findingId}`)));
  const live = (s: string) => (s === 'open' || s === 'deferred' ? 1 : 0);
  const [a] = rows.sort((x, y) => live(y.status) - live(x.status) || y.updatedAt.getTime() - x.updatedAt.getTime());
  return a ? { owner: a.owner, ownerId: a.ownerId, due: a.due, dueOn: a.dueOn ?? dueOnOf(a.due) } : null;
}

/** What a new task for this approval starts with: the owner and date of the meeting action for the same finding, when there is one. */
export async function ownerDueAtStart(db: Db, orgId: string, roomId: string, approvalId: string): Promise<{ ownerId: string | null; dueOn: string | null; owner: string }> {
  const f = findingOfApproval(approvalId);
  const a = f ? await actionForFinding(db, orgId, roomId, f) : null;
  return { ownerId: a?.ownerId ?? (a ? await ownerIdFor(db, orgId, roomId, a.owner) : null), dueOn: a?.dueOn ?? null, owner: a?.owner ?? '' };
}

/**
 * A task's owner and due date as they are read: its own columns, and where one is null the meeting action for the
 * same finding (the place that held them before the columns, and still holds a typed name with no account).
 */
export async function ownerDue(db: Db, t: { orgId: string; roomId: string; approvalId: string; ownerId: string | null; dueOn: string | null }): Promise<{ ownerId: string | null; owner: string | null; due: string | null }> {
  const f = t.ownerId && t.dueOn ? null : findingOfApproval(t.approvalId);
  const a = f ? await actionForFinding(db, t.orgId, t.roomId, f) : null;
  const ownerId = t.ownerId ?? a?.ownerId ?? null;
  const [u] = ownerId ? await db.select({ name: users.name, anonymous: users.isAnonymous }).from(users).where(eq(users.id, ownerId)) : [];
  return { ownerId, owner: (u && !u.anonymous ? u.name : null) ?? (t.ownerId ? null : a?.owner.trim() || null), due: t.dueOn ?? a?.dueOn ?? a?.due ?? null };
}

/**
 * A meeting action's owner or date was written: the tasks still under way for the same finding follow it. Call it
 * in the transaction that wrote the action, after the action's row (locks: server/action-lock.ts, the task rows
 * come after the meeting action's and before any saved key's). A task that already says the same is left alone, so
 * its version does not move. Only an action made for a finding has a task to find.
 */
export async function tasksFollow(tx: Db, a: { orgId: string; roomId: string; sourceKey: string; owner: string; ownerId: string | null; due: string }, actor: Actor) {
  const findingId = a.sourceKey.startsWith('finding:') ? a.sourceKey.slice(8) : null;
  if (!findingId) return 0;
  const rows = await tx.select({ id: tasks.id, ownerId: tasks.ownerId, dueOn: tasks.dueOn, version: tasks.version }).from(tasks)
    .where(and(eq(tasks.orgId, a.orgId), eq(tasks.roomId, a.roomId), inArray(tasks.approvalId, idsOfFinding(findingId)), inArray(tasks.status, ['open', 'done', 'mismatch']))).orderBy(asc(tasks.id)).for('update');
  const dueOn = dueOnOf(a.due);
  let moved = 0;
  for (const t of rows) {
    const changes: Change[] = [];
    if (t.ownerId !== a.ownerId) changes.push({ event: 'owner', from: { ownerId: t.ownerId }, to: { ownerId: a.ownerId, ...(a.owner.trim() ? { owner: a.owner.trim() } : {}) } });
    if (dueOn && t.dueOn !== dueOn) changes.push({ event: 'due', from: t.dueOn, to: dueOn });
    if (!changes.length) continue;
    await tx.update(tasks).set({ ownerId: a.ownerId, ...(dueOn ? { dueOn } : {}), version: bump(tasks.version) }).where(eq(tasks.id, t.id));
    await recordEvents(tx, { orgId: a.orgId, roomId: a.roomId, taskId: t.id }, t.version + 1, changes, { ...actor, unversioned: false });
    moved++;
  }
  return moved;
}

type ActionRow = typeof meetingActions.$inferSelect;
type ActionSet = Partial<Omit<typeof meetingActions.$inferInsert, 'id' | 'orgId' | 'roomId' | 'version' | 'ownerId' | 'dueOn'>>;
/** What is to be done, in the action's own words. Words can name a person, so a role without names is told only that they changed. */
const wordsOf = (a: Pick<ActionRow, 'title' | 'doneWhen' | 'approval' | 'priority' | 'reason'>) => ({ title: a.title, doneWhen: a.doneWhen, approval: a.approval, priority: a.priority, reason: a.reason ?? null });
const ownerOf = (a: Pick<ActionRow, 'owner' | 'ownerId'>) => ({ ownerId: a.ownerId ?? null, ...(a.owner.trim() ? { owner: a.owner.trim() } : {}) });

/**
 * Every writer of a meeting action's row changes it here (finalizing a meeting, the follow-through list, a
 * hand-over), under the room's meeting-actions lock: the typed owner and date are written with the old columns, the
 * version moves when something a person would see moved, the history says what, and the finding's tasks follow a
 * new owner or date. `only`: a further condition on the row (a hand-over changes it only while it is still open).
 * Returns the new version, or null when the row was not changed.
 */
export async function moveAction(tx: Db, cur: ActionRow, set: ActionSet, actor: Actor, only?: ReturnType<typeof eq>): Promise<number | null> {
  const ownerId = set.owner !== undefined ? await ownerIdFor(tx, cur.orgId, cur.roomId, set.owner) : cur.ownerId;
  const next = { ...cur, ...set, ownerId } as ActionRow;
  const changes: Change[] = [];
  if (!sameValue(ownerOf(cur), ownerOf(next))) changes.push({ event: 'owner', from: ownerOf(cur), to: ownerOf(next) });
  if (next.due !== cur.due) changes.push({ event: 'due', from: cur.due, to: next.due });
  if (next.status !== cur.status) changes.push({ event: 'status', from: cur.status, to: next.status });
  if (!sameValue(wordsOf(cur), wordsOf(next))) changes.push({ event: 'steps', from: wordsOf(cur), to: wordsOf(next) });
  const [now] = await tx.update(meetingActions)
    .set({ ...set, ...(set.owner !== undefined ? { ownerId } : {}), ...(set.due !== undefined ? { dueOn: dueOnOf(set.due) } : {}), ...(changes.length ? { version: bump(meetingActions.version) } : {}) })
    .where(only ? and(eq(meetingActions.id, cur.id), only) : eq(meetingActions.id, cur.id)).returning({ version: meetingActions.version });
  if (!now) return null;
  await recordEvents(tx, { orgId: cur.orgId, roomId: cur.roomId, meetingActionId: cur.id }, now.version, changes, actor);
  if (changes.some((c) => c.event === 'owner' || c.event === 'due')) await tasksFollow(tx, next, actor);
  return now.version;
}

/** A new meeting action, with its typed owner and date, its first history lines, and the finding's tasks following it. */
export async function addAction(tx: Db, values: Omit<typeof meetingActions.$inferInsert, 'id' | 'version' | 'ownerId' | 'dueOn'>, actor: Actor) {
  const ownerId = await ownerIdFor(tx, values.orgId, values.roomId, values.owner);
  const [row] = await tx.insert(meetingActions).values({ ...values, ownerId, dueOn: dueOnOf(values.due) }).returning();
  await recordEvents(tx, { orgId: row!.orgId, roomId: row!.roomId, meetingActionId: row!.id }, row!.version, [
    { event: 'created', to: { status: row!.status } },
    ...(row!.owner.trim() ? [{ event: 'owner' as const, from: { ownerId: null }, to: ownerOf(row!) }] : []),
    { event: 'due', from: null, to: row!.due },
  ], actor);
  await tasksFollow(tx, row!, actor);
  return row!;
}

export type HistoryLine = { at: string; event: string; from: unknown; to: unknown; version: number; by: string; unversioned?: true };
type Shape = { /** A person's name as this reader is given it. */ name: (name: string) => string; /** Whether what the data showed (a note can name a person, an outcome can hold pay) and an action's earlier words are given to this reader. */ evidence: boolean };

/**
 * The history of one task or one meeting action, oldest first, in the order it was written. The caller has
 * already decided the reader may see the row itself. `by` is the account's name, as the activity feed gives it to
 * every role; an owner is given by name, never by account id.
 */
export async function historyOf(db: Db, orgId: string, subject: { taskId: string } | { meetingActionId: string }, shape: Shape): Promise<HistoryLine[]> {
  const rows = await db.select({ at: taskEvents.at, event: taskEvents.event, from: taskEvents.from, to: taskEvents.to, version: taskEvents.version, actor: taskEvents.actor, unversioned: taskEvents.unversioned, userId: taskEvents.userId, who: users.name, guest: users.isAnonymous })
    .from(taskEvents).leftJoin(users, eq(users.id, taskEvents.userId))
    .where(and(eq(taskEvents.orgId, orgId), 'taskId' in subject ? eq(taskEvents.taskId, subject.taskId) : eq(taskEvents.meetingActionId, subject.meetingActionId)))
    .orderBy(asc(taskEvents.version), asc(taskEvents.at), asc(taskEvents.id)).limit(500);
  // One change writes its lines together under one version: within it they read in the order of TASK_EVENTS.
  const rank = (e: string) => TASK_EVENTS.indexOf(e as TaskEvent);
  rows.sort((a, b) => a.version - b.version || rank(a.event) - rank(b.event));
  const ids = [...new Set(rows.flatMap((r) => (r.event === 'owner' ? [r.from, r.to] : [])).map((x) => (x as { ownerId?: unknown } | null)?.ownerId).filter((x): x is string => typeof x === 'string'))];
  const names = new Map((ids.length ? await db.select({ id: users.id, name: users.name, anonymous: users.isAnonymous }).from(users).where(inArray(users.id, ids)) : []).map((u) => [u.id, u.anonymous ? '' : u.name]));
  const owner = (x: unknown) => {
    const o = (x ?? {}) as { ownerId?: string | null; owner?: string };
    const said = (typeof o.owner === 'string' && o.owner.trim()) || (o.ownerId ? names.get(o.ownerId) : '') || '';
    return { owner: said ? shape.name(said) : null };
  };
  return rows.map((r) => {
    const held = (r.event === 'evidence' || r.event === 'steps') && !shape.evidence;
    const [from, to] = r.event === 'owner' ? [owner(r.from), owner(r.to)] : held ? [null, null] : [r.from, r.to];
    return {
      at: r.at.toISOString(), event: r.event, from, to, version: r.version,
      by: r.actor === 'system' ? 'Coversight' : r.userId ? (r.guest ? 'A guest' : r.who ?? 'Someone') : 'Someone no longer here',
      ...(r.unversioned ? { unversioned: true as const } : {}),
    };
  });
}
