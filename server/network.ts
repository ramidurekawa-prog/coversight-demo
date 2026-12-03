// Restaurants like yours: the shared pool of decision records (lib/ai/record.js)
// and the playbook it gives each room (lib/ai/network.js).
//
// A group's rooms join the pool only while its owner's latest `network.share`
// says yes, and never when the group is a sample copy. What is kept per room is
// the `shareable()` form only: the kind of place, a wide size band, the state,
// and each call's lever, month, ending and result as a share of weekly sales.
// and whether the change was made, as one standard word (`exec`).
// No name, room, person, dish, title or dollar figure leaves the group. Saying
// no takes the group's rooms out of the pool at once.
//
// Stored in `snapshots` (kind 'network.records', one row per room), so there is
// no migration. Written by Mise's pass (server/ai/mise.ts thinkMise), read by
// Mise's build and GET /api/network.
import { and, desc, eq, inArray } from 'drizzle-orm';

import { playbook } from '../lib/ai/network.js';
import { decisionRecords, shareable, situationOf, RECORD_VERSION } from '../lib/ai/record.js';
import type { Db } from './db/client';
import { actions, orgs, snapshots } from './db/schema';

export const NETWORK_KIND = 'network.records';
const KEY = 'network.share';

type Pooled = { group: string; location: string; situation: unknown; records: unknown[] };

/** Whether this group shares: a real (not sample) group whose owner's latest choice is yes. */
export async function sharing(db: Db, orgId: string): Promise<boolean> {
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
  if (!org || org.sample) return false;
  const [row] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, ''), eq(actions.key, KEY)))
    .orderBy(desc(actions.at), desc(actions.id)).limit(1);
  return !!(row?.value as { on?: boolean } | null)?.on;
}

/**
 * Keep one room's shared records in the pool, or take them out when the group
 * doesn't share. `book` is the room's casebook; `tasks` the room's approved
 * changes, read only to say whether each one was made (`exec`).
 */
export async function shareRoom(db: Db, orgId: string, roomId: string, d: unknown, book: unknown, { on, now = new Date(), tasks = [] }: { on: boolean; now?: Date; tasks?: unknown[] }) {
  if (!on) {
    await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, NETWORK_KIND)));
    return false;
  }
  const data = { v: RECORD_VERSION, situation: situationOf(d), records: shareable(decisionRecords(d, book, { tasks })) };
  await db.insert(snapshots).values({ orgId, roomId, kind: NETWORK_KIND, data })
    .onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: now } });
  return true;
}

/** Take every room of a group out of the pool (the owner said no). */
export async function withdraw(db: Db, orgId: string) {
  await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, NETWORK_KIND)));
  pool = null;
}

/** The pool, re-read at most once a minute per server instance. */
let pool: { at: number; rows: Pooled[] } | null = null;
const POOL_MS = 60_000;

/** Every shared room: real groups only, and only while their owner's latest choice is yes. */
export async function loadPool(db: Db, now = Date.now()): Promise<Pooled[]> {
  if (pool && now - pool.at < POOL_MS) return pool.rows;
  const rows = await db.select({ orgId: snapshots.orgId, roomId: snapshots.roomId, data: snapshots.data }).from(snapshots)
    .innerJoin(orgs, eq(orgs.id, snapshots.orgId))
    .where(and(eq(snapshots.kind, NETWORK_KIND), eq(orgs.sample, false)));
  const ids = [...new Set(rows.map((r) => r.orgId))];
  const choices = ids.length ? await db.selectDistinctOn([actions.orgId], { orgId: actions.orgId, value: actions.value }).from(actions)
    .where(and(inArray(actions.orgId, ids), eq(actions.roomId, ''), eq(actions.key, KEY)))
    .orderBy(actions.orgId, desc(actions.at), desc(actions.id)) : [];
  const yes = new Set(choices.filter((c) => (c.value as { on?: boolean } | null)?.on).map((c) => c.orgId));
  const out = rows.filter((r) => yes.has(r.orgId)).map((r) => {
    const data = r.data as { situation?: unknown; records?: unknown[] };
    return { group: r.orgId, location: `${r.orgId}:${r.roomId}`, situation: data.situation ?? null, records: Array.isArray(data.records) ? data.records : [] };
  });
  pool = { at: now, rows: out };
  return out;
}

/** Forget the pool kept in memory (tests, and after a group's choice changes). */
export const forgetPool = () => { pool = null; };

/**
 * The network for one room: whether its group shares, and what restaurants
 * like it in other groups learned. A sample group sees the network as empty.
 */
export async function networkFor(db: Db, orgId: string, d: unknown, { sample = false }: { sample?: boolean } = {}) {
  if (sample) return { sharing: false, playbook: playbook([], situationOf(d), { group: orgId }) };
  const [on, rows] = await Promise.all([sharing(db, orgId), loadPool(db)]);
  return { sharing: on, playbook: playbook(rows, situationOf(d), { group: orgId }) };
}
