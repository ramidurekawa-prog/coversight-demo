// Open work that names a person as its owner, when that person can no longer act on it (release record B4.4).
//
// A meeting action and an item of This Week's plan each carry an owner as a typed name (there is no owner
// column that points at an account yet: B4.1b). When someone is taken out of the group, or loses a room, the
// open ones in the rooms they lost that carry their account's name are not left with them and are not handed
// to anyone by guesswork: they stay where they are, read "no owner", say why, and the people who manage the
// group are told once per room so someone names a new owner. Nothing else about them changes: the date, the
// status and the plan's week and revision stand, and who the owner was is kept in the action's history.
//
// What this does not touch: a closed action (the record of who did it), a deferred one (it has no owner),
// tasks (a task belongs to the room, not to a person), and work whose owner is typed some other way (a first
// name, "Kitchen lead"). When another member of the group has the same name it cannot tell whose the work is,
// and leaves it.
import { and, eq, gte, inArray, ne, sql } from 'drizzle-orm';

import { PLAN_KEY } from '../lib/data/page/week.js';
import { lockAction, lockMeetingActions, storedAction, writeAction } from './action-lock';
import type { Db } from './db/client';
import { auditLog, meetingActions, memberships, rooms, securityEvents, users } from './db/schema';
import { notify } from './notify';
import { moveAction } from './task-events';
import { allRooms } from './session';

/** Shown where an action's reason is, and on the plan item (`unowned`), until a new owner is named. */
export const UNOWNED_WHY = 'Its owner no longer has access to this room. Name a new owner.';
const PLAN_OPEN = ['planned', 'doing'];
const same = (a: unknown, name: string) => typeof a === 'string' && a.trim().toLowerCase() === name;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

type PlanValue = { week: string; items: { id: string; owner: string; status: string; unowned?: string }[] } & Record<string, unknown>;

/**
 * Run inside the transaction that takes the access away (`tx`), after it is taken. `lost`: the rooms the person
 * can no longer act in, or null for every room of the group. `by`: who made the change (null: the group's
 * identity provider).
 */
export async function releaseOwned(tx: Db, by: { orgId: string; userId: string | null }, userId: string, lost: string[] | null, now = new Date()) {
  const [who] = await tx.select({ name: users.name, anonymous: users.isAnonymous }).from(users).where(eq(users.id, userId));
  const name = who && !who.anonymous ? who.name.trim() : '';
  if (!name || (lost && !lost.length)) return { rooms: {} };
  const key = name.toLowerCase();
  const others = await tx.select({ name: users.name }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.orgId, by.orgId), ne(memberships.userId, userId)));
  if (others.some((o) => same(o.name, key))) return { rooms: {} };
  const roomRows = await tx.select({ id: rooms.id, loc: rooms.loc }).from(rooms).where(eq(rooms.orgId, by.orgId));
  const roomIds = roomRows.map((r) => r.id).filter((id) => !lost || lost.includes(id)).sort();
  if (!roomIds.length) return { rooms: {} };
  const [actor] = by.userId ? await tx.select({ name: users.name }).from(users).where(eq(users.id, by.userId)) : [];
  const counts: Record<string, { actions: number; plan: number }> = {};
  const count = (roomId: string) => (counts[roomId] ??= { actions: 0, plan: 0 });

  // The room's meeting actions are read and changed under their lock (lockMeetingActions in server/action-lock.ts,
  // where the order of locks is written down): a meeting being finalized or a change from the list in the same
  // moment is wholly before this or wholly after it. All the rooms' locks first, in one order, then the rows.
  for (const roomId of roomIds) await lockMeetingActions(tx, by.orgId, roomId);
  const mine = await tx.select().from(meetingActions).where(and(eq(meetingActions.orgId, by.orgId), eq(meetingActions.status, 'open'), inArray(meetingActions.roomId, roomIds), sql`lower(trim(${meetingActions.owner})) = ${key}`)).orderBy(meetingActions.roomId, meetingActions.id);
  for (const a of mine) {
    const history = [...((a.history as object[] | null) ?? []), { at: now.toISOString(), by: actor?.name ?? 'Coversight', event: 'owner cleared: no longer has access', detail: a.owner.trim() }].slice(-50);
    // Only while it is still open: a closed action is the record of who did it, whatever was read a moment ago.
    // Through moveAction (server/task-events.ts): the version, the history table and the finding's tasks move with the row.
    const done = await moveAction(tx, a, { owner: '', reason: UNOWNED_WHY, history, updatedAt: now }, by.userId ? { userId: by.userId } : { userId: null, system: true }, eq(meetingActions.status, 'open'));
    if (done !== null) count(a.roomId).actions++;
  }

  // The plan is one saved value per room: read, changed and written under its key's lock (server/action-lock.ts),
  // held to the end of this transaction. Rooms in one order, after every room's meeting actions (the order in server/action-lock.ts).
  for (const roomId of roomIds) {
    await lockAction(tx, by.orgId, roomId, PLAN_KEY);
    const plan = (await storedAction(tx, by.orgId, roomId, PLAN_KEY))?.value as PlanValue | null | undefined;
    const hit = (plan?.items ?? []).filter((i) => PLAN_OPEN.includes(i.status) && same(i.owner, key));
    if (!plan || !hit.length) continue;
    const value = { ...plan, items: plan.items.map((i) => (hit.includes(i) ? { ...i, owner: '', unowned: UNOWNED_WHY } : i)) };
    const summary = `owner cleared on ${plural(hit.length, 'action', 'actions')}: their owner no longer has access`;
    await writeAction(tx, { orgId: by.orgId, roomId, key: PLAN_KEY, value, summary, userId: by.userId });
    await tx.insert(auditLog).values({ orgId: by.orgId, userId: by.userId, action: `action.${PLAN_KEY}`, detail: { roomId, summary } });
    count(roomId).plan += hit.length;
  }

  await tellUnowned(tx, by, { userId, name }, counts, now);
  return { rooms: counts };
}

/**
 * The one notice and log line for open work that now reads "no owner": one note per room to the people who manage
 * the group, and one `member.items_unowned` line. Used by the hand-over above and by a meeting that is finalized
 * with the person still named in it (server/page/meeting.ts), so both say the same thing.
 */
export async function tellUnowned(tx: Db, by: { orgId: string; userId: string | null }, who: { userId: string; name: string }, counts: Record<string, { actions: number; plan: number }>, now = new Date()) {
  if (!Object.keys(counts).length) return;
  const roomRows = await tx.select({ id: rooms.id, loc: rooms.loc }).from(rooms).where(eq(rooms.orgId, by.orgId));
  for (const [roomId, n] of Object.entries(counts)) {
    const loc = (roomRows.find((r) => r.id === roomId)?.loc ?? {}) as { name?: string; short?: string };
    const total = n.actions + n.plan;
    // `team.`: read by the roles that manage the group (server/notify.ts seesKind), who are given names.
    await notify(tx, {
      orgId: by.orgId, roomId, kind: 'team.unowned', severity: 'warn', link: n.actions ? '/meeting' : '/',
      title: `${who.name} no longer has access to ${loc.name || loc.short || roomId}: ${total} ${total === 1 ? 'action needs' : 'actions need'} a new owner`,
      body: `${[n.actions ? `${n.actions} from the weekly meeting` : '', n.plan ? `${n.plan} in this week’s plan` : ''].filter(Boolean).join(' and ')} now show${total === 1 ? 's' : ''} no owner. Nothing else about them changed.`,
      dedupe: `team.unowned:${who.userId}:${roomId}:${now.getTime()}`,
    });
  }
  await tx.insert(auditLog).values({ orgId: by.orgId, userId: by.userId, action: 'member.items_unowned', detail: { userId: who.userId, rooms: counts } });
}

/**
 * The people who lost their access to a room since `since` and still have none, by name as an owner is typed
 * (trimmed, lower case). For a meeting that was live when it happened: the hand-over above clears the actions that
 * are stored, and the meeting's own state still carries the name until it is finalized. Read from what the three
 * ways of taking access away write (`member.removed` and `member.updated` in the audit log, `scim.removed` in the
 * security log). A change to a membership counts only when the room was theirs before it (`was`, `had` on the
 * line): someone who never had the room is not written as having lost it. As in the hand-over, a name another
 * member of the group also has is left out: it cannot be told whose the work is.
 */
export async function lostAccess(tx: Db, orgId: string, roomId: string, since: Date): Promise<Map<string, { userId: string; name: string }>> {
  const out = new Map<string, { userId: string; name: string }>();
  const logged = await tx.select({ action: auditLog.action, detail: auditLog.detail }).from(auditLog).where(and(eq(auditLog.orgId, orgId), inArray(auditLog.action, ['member.removed', 'member.updated']), gte(auditLog.at, since)));
  const provider = await tx.select({ userId: securityEvents.userId }).from(securityEvents).where(and(eq(securityEvents.orgId, orgId), eq(securityEvents.action, 'scim.removed'), gte(securityEvents.createdAt, since)));
  const ids = [...new Set([...logged.map((l) => (l.detail as { userId?: unknown } | null)?.userId), ...provider.map((e) => e.userId)].filter((id): id is string => typeof id === 'string' && !!id))];
  if (!ids.length) return out;
  const members = await tx.select({ userId: memberships.userId, role: memberships.role, rooms: memberships.rooms, name: users.name }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.orgId, orgId));
  const people = await tx.select({ id: users.id, name: users.name, anonymous: users.isAnonymous }).from(users).where(inArray(users.id, ids));
  for (const p of people) {
    const m = members.find((x) => x.userId === p.id);
    if (m && (allRooms(m.role) || !m.rooms || m.rooms.includes(roomId))) continue;
    // Still a member, without this room: a loss only when a change since then took the room from them. A change to a
    // membership that never held the room (another room added, a role changed) is not one. A change written before
    // the record said what the person had (`was`) cannot be told apart and is read as it was: as a loss.
    if (m && !provider.some((e) => e.userId === p.id) && !logged.some((l) => {
      const d = (l.detail ?? {}) as { userId?: unknown; was?: unknown; had?: unknown };
      if (d.userId !== p.id) return false;
      if (l.action !== 'member.updated' || typeof d.was !== 'string') return true;
      return allRooms(d.was) || !Array.isArray(d.had) || d.had.includes(roomId);
    })) continue;
    const name = p.anonymous ? '' : p.name.trim();
    if (!name || members.some((x) => x.userId !== p.id && same(x.name, name.toLowerCase()))) continue;
    out.set(name.toLowerCase(), { userId: p.id, name });
  }
  return out;
}

/**
 * releaseOwned in a transaction of its own inside the caller's (a savepoint), or alone. Taking someone's access
 * away must never fail because of this, and it must never be dropped without a word either: if it cannot be done,
 * nothing of it is kept (the savepoint), the removal stands, the record says so (`member.items_unowned_failed`) and
 * the people who manage the group are told to name new owners by hand. Those two lines are written in the caller's
 * transaction: if even they cannot be written, the removal fails and its caller is told.
 */
export async function handOver(db: Db, by: { orgId: string; userId: string | null }, userId: string, lost: string[] | null, now = new Date()) {
  try {
    return { ...(await db.transaction((tx) => releaseOwned(tx as unknown as Db, by, userId, lost, now))), failed: false };
  } catch (err) {
    console.error('open work not released from a person who lost access', (err as Error)?.message);
    const [who] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
    const name = who?.name.trim() || 'Someone';
    await db.insert(auditLog).values({ orgId: by.orgId, userId: by.userId, action: 'member.items_unowned_failed', detail: { userId, rooms: lost } });
    await notify(db, {
      orgId: by.orgId, kind: 'team.unowned', severity: 'warn', link: '/meeting',
      title: `${name} no longer has access, and their open actions still carry their name`,
      body: 'Coversight could not take their name off the open actions from the weekly meeting and this week’s plan. Look through both and name a new owner where theirs is still shown.',
      dedupe: `team.unowned:${userId}:failed:${now.getTime()}`,
    });
    return { rooms: {}, failed: true };
  }
}
