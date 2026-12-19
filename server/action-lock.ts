// One footing for every writer of the `actions` table.
//
// A saved key is a list of rows and the newest row is the value. A writer that reads the value, changes
// part of it and writes it back must do the three as one step, or two writers that read the same value
// each write over the other's part (both succeed, one change is gone). And a row must be timed when it
// is written, not when its transaction began (the column's default, now()): a writer that waited for
// the lock would otherwise look older than the one it waited for, and "newest row" would name the other.
//
// So: take the key's lock inside a transaction (`changeAction`, or `lockAction` in a transaction already
// open), read the stored value after it (`storedAction`), and write with `writeAction`. saveAction in
// server/actions.ts does the same through these, so /api/actions and every direct writer take turns on
// one lock per group, room and key. Today's queue keeps the lock /api/page/today holds for the whole room.
// A whole value sent by a browser carries the version it read (the newest row's id) and is refused under the lock
// when that row is no longer the newest (saveAction, founder 2026-12-04), for a room's, the group's and a person's
// key alike; a writer that changes part of a value (the account map, a conversation's lines) takes the lock itself.
import { AsyncLocalStorage } from 'node:async_hooks';

import { and, desc, eq, sql } from 'drizzle-orm';

import type { Db } from './db/client';
import { actions } from './db/schema';

/** The lock's name for one key of one room (a room id, the group's row, or `user:<id>` for a person's key). */
export const actionLockName = (orgId: string, room: string, key: string) => (key === 'queue' ? `today:${orgId}:${room}` : `action:${orgId}:${room}:${key}`);

/** Take the key's lock in the transaction `tx` is in; it is held until that transaction ends. */
export async function lockAction(tx: Db, orgId: string, room: string, key: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${actionLockName(orgId, room, key)}))`);
}

/**
 * The lock every writer of a room's meeting actions takes before it reads the rows it will change: finalizing a
 * meeting, a change from the follow-through list (server/page/meeting.ts) and the hand-over when a person loses the
 * room (server/handover.ts). Held to the end of the transaction, so each builds on the rows the one before left
 * (status, owner, history), and no two of them ever hold rows the other is waiting for.
 *
 * The order locks are taken in, by everyone who takes more than one. Never take an earlier one while holding a later one:
 *   1. the group's members (`members:<org>`, server/team.ts): only a change to who is in the group
 *   2. a meeting's own row (finalize claims it)
 *   3. this lock; for several rooms, in ascending room id
 *   4. the rows of meeting_actions, then the rows of `tasks` for the same finding (server/task-events.ts tasksFollow:
 *      a new owner or date is copied to them). A step on a finding's task (updateTask, a drop on This week) takes 3
 *      before the task's row, so the task, its meeting action and the plan item move in one transaction.
 *   5. a saved key's lock (lockAction): `findings` when a meeting finalizes, `week.plan` in the hand-over, in a step on
 *      a finding's task and in a drop on This week (server/plan-follow.ts; several rooms: ascending room id). A writer
 *      under a key's lock takes none of 1 to 4.
 */
export async function lockMeetingActions(tx: Db, orgId: string, roomId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`meeting-actions:${orgId}:${roomId}`}))`);
}

/** Run `change` in one transaction, under the key's lock. What it reads through the `db` it is handed is the value every earlier writer left. */
export function changeAction<T>(outer: Db, orgId: string, room: string, key: string, change: (db: Db) => Promise<T>): Promise<T> {
  return outer.transaction(async (t) => {
    const db = t as unknown as Db;
    await lockAction(db, orgId, room, key);
    return change(db);
  });
}

/** The key's newest row, or undefined when nothing is saved under it. Read it after the lock is taken. */
export async function storedAction(db: Db, orgId: string, room: string, key: string): Promise<{ id: string; value: unknown } | undefined> {
  const [row] = await db.select({ id: actions.id, value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, room), eq(actions.key, key))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  return row;
}

/**
 * The keys a request wrote, while it runs inside `recording`. Every row of the table is written by writeAction
 * below, so this is the one place that knows: a route that writes saved keys as a side effect (a conversation, a
 * meeting, Today) hands their new versions back to the tab that asked (server/actions.ts `handing`), and that tab
 * is never refused as stale by its own request. Outside `recording` (a nightly job, the crew) nothing is kept.
 */
const written = new AsyncLocalStorage<Map<string, { orgId: string; roomId: string; key: string }>>();
export async function recording<T>(run: () => Promise<T>): Promise<{ out: T; wrote: { orgId: string; roomId: string; key: string }[] }> {
  const slots = new Map<string, { orgId: string; roomId: string; key: string }>();
  const out = await written.run(slots, run);
  return { out, wrote: [...slots.values()] };
}

/** Write the key's next row, timed at the moment it is written. */
export async function writeAction(db: Db, row: { orgId: string; roomId: string; key: string; value: unknown; summary?: string; userId: string | null }) {
  written.getStore()?.set(JSON.stringify([row.orgId, row.roomId, row.key]), { orgId: row.orgId, roomId: row.roomId, key: row.key });
  const [out] = await db.insert(actions)
    .values({ orgId: row.orgId, roomId: row.roomId, key: row.key, value: row.value ?? null, summary: row.summary ?? '', userId: row.userId, at: sql`clock_timestamp()` })
    .returning({ id: actions.id, at: actions.at });
  return out!;
}
