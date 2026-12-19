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
//
// The network layer (docs/NETWORK_LAYER.md) adds two more pooled kinds here:
// 'network.patterns' (one PatternRecord per room, lib/ai/patterns.js) and
// 'network.models' (the training registries, one copy per pooling group, since
// a snapshot needs a group). server/network-layer.ts is the store interface
// over all of them; the SQL lives here, so the consent check, the sample check
// and both caches stay in one file.
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';

import { playbook } from '../lib/ai/network.js';
import { shareablePattern } from '../lib/ai/patterns.js';
import { decisionRecords, shareable, situationOf, RECORD_VERSION, SHARE_TERMS } from '../lib/ai/record.js';
import type { Db } from './db/client';
import { actions, memberships, orgs, posDays, snapshots } from './db/schema';

export const NETWORK_KIND = 'network.records';
export const PATTERNS_KIND = 'network.patterns';
export const MODELS_KIND = 'network.models';
/** Every kind that leaves the group. All are removed at once when the owner says no. */
export const POOLED_KINDS = [NETWORK_KIND, PATTERNS_KIND, MODELS_KIND] as const;
/** Public industry data kept per group. Never pooled, and kept when the owner says no. */
export const INDUSTRY_KIND = 'network.industry';
const KEY = 'network.share';

type Pooled = { group: string; location: string; situation: unknown; records: unknown[] };
type PooledPattern = { group: string; location: string; pattern: unknown };

/** Whether this group shares: a real (not sample) group whose owner's latest choice is yes. */
export async function sharing(db: Db, orgId: string): Promise<boolean> {
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
  if (!org || org.sample) return false;
  const [row] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, ''), eq(actions.key, KEY)))
    .orderBy(desc(actions.at), desc(actions.id)).limit(1);
  return saidYes(row?.value);
}

/**
 * Who may count toward the network (data plan, hole 2): fake sign-ups with typed
 * data must not shrink a cohort so one real member stands out, or poison a
 * benchmark. A group pools only when, beside the owner's yes, it
 *  - is a pilot or paying account, set by Coversight staff only
 *    (`orgs.meta.account`, scripts/network-account.mjs; never a route a customer can call), and
 *  - has a live POS feed: at least LIVE_MIN.days business days from a POS sync
 *    (Toast API or nightly export file, Square, Clover, Simphony) in the last LIVE_MIN.within days.
 *    Typed, pasted and uploaded days never count (a person can make those up); Square
 *    sandbox days never count.
 */
export const ACCOUNTS = ['pilot', 'paid'] as const;
export const LIVE_MIN = { days: 14, within: 45 } as const;
export const LIVE_SOURCES = ['toast-api', 'toast-sftp', 'square-api', 'clover-api', 'simphony-api'] as const;
export type Counts = { ok: boolean; account: string | null; liveDays: number; why: string | null };

export async function counts(db: Db, orgId: string, { now = new Date() }: { now?: Date } = {}): Promise<Counts> {
  const [org] = await db.select({ sample: orgs.sample, meta: orgs.meta }).from(orgs).where(eq(orgs.id, orgId));
  if (!org || org.sample) return { ok: false, account: null, liveDays: 0, why: 'A sample group never counts.' };
  const raw = (org.meta as { account?: unknown } | null)?.account;
  const account = typeof raw === 'string' && (ACCOUNTS as readonly string[]).includes(raw) ? raw : null;
  const since = new Date(now.getTime() - LIVE_MIN.within * 86_400_000).toISOString().slice(0, 10);
  const sources = LIVE_SOURCES.filter((s) => !(s === 'square-api' && process.env.SQUARE_ENV === 'sandbox'));
  const [row] = await db.select({ n: sql<number>`count(distinct ${posDays.day})` }).from(posDays)
    .where(and(eq(posDays.orgId, orgId), inArray(posDays.source, [...sources]), gte(posDays.day, since)));
  const liveDays = Number(row?.n ?? 0);
  const why = !account ? 'Counts once Coversight marks the group as a pilot or paying account.'
    : liveDays < LIVE_MIN.days ? `Counts once a POS feed has sent ${LIVE_MIN.days} days in the last ${LIVE_MIN.within} (${liveDays} so far).`
    : null;
  return { ok: !why, account, liveDays, why };
}

/** Whether this group's records and patterns may enter the pool: the owner's yes and counts(). */
export async function pools(db: Db, orgId: string, opts: { now?: Date } = {}): Promise<boolean> {
  if (!(await sharing(db, orgId))) return false;
  return (await counts(db, orgId, opts)).ok;
}

/** A yes that counts: on, and given to the wording in use now (SHARE_TERMS). A yes to older wording is read as not sharing. */
export function saidYes(value: unknown): boolean {
  const v = value as { on?: boolean; terms?: unknown } | null | undefined;
  return !!v?.on && v.terms === SHARE_TERMS;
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

/**
 * Take every room of a group out of the pool (the owner said no): records, patterns and model copies.
 * The model copies in every other group go too, since what a model learned may come from this group;
 * the next training pass starts again from the groups that still share. Industry data stays.
 */
export async function withdraw(db: Db, orgId: string) {
  await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), inArray(snapshots.kind, [...POOLED_KINDS])));
  await db.delete(snapshots).where(eq(snapshots.kind, MODELS_KIND));
  forgetPool();
}

/**
 * Whether a room holds its own data, so it may join the pool: a Toast pull or
 * export (`fromToast`) or a room that started blank and was filled by hand
 * (`ownBase`). A room made from the template still holds the sample's figures
 * until its own data lands, and the sample never joins restaurants like yours.
 */
export function ownsData(room: unknown): boolean {
  const r = (room ?? {}) as { fromToast?: unknown; ownBase?: unknown };
  return !!(r.fromToast || r.ownBase);
}

/** Keep one room's pattern in the pool, or take it out. Refused (and the old one removed) unless it passes shareablePattern(). */
export async function sharePattern(db: Db, orgId: string, roomId: string, pattern: unknown, { on, now = new Date() }: { on: boolean; now?: Date }) {
  const ok = on && pattern ? shareablePattern(pattern) : null;
  if (!ok || !ok.ok) {
    await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, PATTERNS_KIND)));
    return false;
  }
  const data = ok.pattern as Record<string, unknown>;
  await db.insert(snapshots).values({ orgId, roomId, kind: PATTERNS_KIND, data })
    .onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: now } });
  return true;
}

/** Take one room out of every pooled kind (a room's own data, never the group's model copy). */
export async function removeRoomRows(db: Db, orgId: string, roomId: string) {
  await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, roomId), inArray(snapshots.kind, [NETWORK_KIND, PATTERNS_KIND])));
}

/**
 * The pool's rows, re-read at most once a minute per server instance. The
 * owner's choice is re-checked on every read (one small query), so a no saved
 * on another instance takes effect there at once, not after the cache expires.
 */
let pool: { at: number; rows: Pooled[] } | null = null;
let patternPool: { at: number; rows: PooledPattern[] } | null = null;
let modelCopy: { at: number; rows: { group: string; at: number; data: Record<string, unknown> }[] } | null = null;
const POOL_MS = 60_000;
/** Only the rows whose group's latest choice is still yes. */
async function stillYes<T extends { group: string }>(db: Db, rows: T[]): Promise<T[]> {
  if (!rows.length) return rows;
  const yes = await yesGroups(db, [...new Set(rows.map((r) => r.group))]);
  return rows.filter((r) => yes.has(r.group));
}

/** The groups among `ids` whose owner's latest choice is yes. */
async function yesGroups(db: Db, ids: string[]): Promise<Set<string>> {
  const choices = ids.length ? await db.selectDistinctOn([actions.orgId], { orgId: actions.orgId, value: actions.value }).from(actions)
    .where(and(inArray(actions.orgId, ids), eq(actions.roomId, ''), eq(actions.key, KEY)))
    .orderBy(actions.orgId, desc(actions.at), desc(actions.id)) : [];
  return new Set(choices.filter((c) => saidYes(c.value)).map((c) => c.orgId));
}

/**
 * One group per owner account: among `ids`, the groups that count toward the
 * pool. A person who owns several groups counts once, through their oldest
 * group, so making many small groups never adds groups to the pool (the
 * floors count distinct groups). A group with no owner counts never.
 */
export async function onePerOwner(db: Db, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await db.select({ orgId: memberships.orgId, userId: memberships.userId, created: orgs.createdAt }).from(memberships)
    .innerJoin(orgs, eq(orgs.id, memberships.orgId))
    .where(and(inArray(memberships.orgId, ids), eq(memberships.role, 'owner')));
  const owners = new Map<string, { created: number; users: string[] }>();
  for (const r of rows) {
    const o = owners.get(r.orgId) ?? { created: r.created.getTime(), users: [] };
    o.users.push(r.userId);
    owners.set(r.orgId, o);
  }
  const order = [...owners.entries()].sort((a, b) => a[1].created - b[1].created || (a[0] < b[0] ? -1 : 1));
  const seen = new Set<string>();
  const keep = new Set<string>();
  for (const [orgId, o] of order) {
    if (o.users.some((u) => seen.has(u))) continue;
    for (const u of o.users) seen.add(u);
    keep.add(orgId);
  }
  return keep;
}

/** Rows of one pooled kind: real groups only, only while their owner's latest choice is yes, one group per owner account. */
async function pooledRows(db: Db, kind: string) {
  const rows = await db.select({ orgId: snapshots.orgId, roomId: snapshots.roomId, data: snapshots.data, at: snapshots.at }).from(snapshots)
    .innerJoin(orgs, eq(orgs.id, snapshots.orgId))
    .where(and(eq(snapshots.kind, kind), eq(orgs.sample, false)));
  const yes = await yesGroups(db, [...new Set(rows.map((r) => r.orgId))]);
  const counted = await onePerOwner(db, [...yes]);
  return rows.filter((r) => counted.has(r.orgId));
}

/** Every shared room: real groups only, and only while their owner's latest choice is yes. */
export async function loadPool(db: Db, now = Date.now()): Promise<Pooled[]> {
  if (pool && now - pool.at < POOL_MS) return stillYes(db, pool.rows);
  const out = (await pooledRows(db, NETWORK_KIND)).map((r) => {
    const data = r.data as { situation?: unknown; records?: unknown[] };
    return { group: r.orgId, location: `${r.orgId}:${r.roomId}`, situation: data.situation ?? null, records: Array.isArray(data.records) ? data.records : [] };
  });
  pool = { at: now, rows: out };
  return out;
}

/** Every shared room's pattern, checked again on the way out (a row that no longer passes is not used). */
export async function loadPatternPool(db: Db, now = Date.now()): Promise<PooledPattern[]> {
  if (patternPool && now - patternPool.at < POOL_MS) return stillYes(db, patternPool.rows);
  const out: PooledPattern[] = [];
  for (const r of await pooledRows(db, PATTERNS_KIND)) {
    const ok = shareablePattern(r.data);
    if (ok.ok) out.push({ group: r.orgId, location: `${r.orgId}:${r.roomId}`, pattern: ok.pattern });
  }
  patternPool = { at: now, rows: out };
  return out;
}

/**
 * The newest model copy among groups that pool now (none when no group pools).
 * Read on every forecast, so the copies are kept a minute like the pools, and
 * only the groups' choices are re-checked on each read.
 */
export async function loadModelCopy(db: Db, now = Date.now()): Promise<Record<string, unknown> | null> {
  if (!modelCopy || now - modelCopy.at >= POOL_MS) {
    const rows = (await pooledRows(db, MODELS_KIND)).map((r) => ({ group: r.orgId, at: r.at.getTime(), data: r.data as Record<string, unknown> }));
    modelCopy = { at: now, rows: rows.sort((a, b) => b.at - a.at) };
    return modelCopy.rows[0]?.data ?? null;
  }
  return (await stillYes(db, modelCopy.rows))[0]?.data ?? null;
}

/**
 * Write the model copy to every group that pools now, and remove it from any that does not.
 * Only groups that said yes, or that still hold a copy, are touched (not every real group).
 */
export async function writeModelCopy(db: Db, data: Record<string, unknown>, now = new Date()) {
  const [said, held] = await Promise.all([
    db.selectDistinct({ id: actions.orgId }).from(actions).innerJoin(orgs, eq(orgs.id, actions.orgId)).where(and(eq(actions.roomId, ''), eq(actions.key, KEY), eq(orgs.sample, false))),
    db.selectDistinct({ id: snapshots.orgId }).from(snapshots).where(eq(snapshots.kind, MODELS_KIND)),
  ]);
  const yes = await yesGroups(db, said.map((o) => o.id));
  const stale = held.map((o) => o.id).filter((id) => !yes.has(id));
  if (stale.length) await db.delete(snapshots).where(and(eq(snapshots.kind, MODELS_KIND), inArray(snapshots.orgId, stale)));
  for (const orgId of yes) {
    await db.insert(snapshots).values({ orgId, roomId: '', kind: MODELS_KIND, data })
      .onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: now } });
  }
  modelCopy = null;
  return yes.size;
}

/** Forget the pools kept in memory (tests, and after a group's choice changes). */
export const forgetPool = () => { pool = null; patternPool = null; modelCopy = null; };

/**
 * The network for one room: whether its group shares, and what restaurants
 * like it in other groups learned. A sample group sees the network as empty.
 */
export async function networkFor(db: Db, orgId: string, d: unknown, { sample = false, now = new Date() }: { sample?: boolean; now?: Date } = {}) {
  if (sample) return { sharing: false, playbook: playbook([], situationOf(d), { group: orgId }) };
  const [on, rows, c] = await Promise.all([sharing(db, orgId), loadPool(db), counts(db, orgId, { now })]);
  // The network layer's parts Sous reads as facts (lib/ai/sous.js networkFacts): the forecast prior's
  // state, the room's benchmarks and its industry data. Each is left out if it cannot be read.
  const { layerFor } = await import('./network-layer');
  const layer = await layerFor(db, orgId, d, { now }).catch(() => ({}));
  // `sharing` is the owner's choice; `counted` says whether the group also counts (counts()), so its rows really pool.
  return { ...layer, sharing: on, counted: on && c.ok, countWhy: on ? c.why : null, playbook: playbook(rows, situationOf(d), { group: orgId }) };
}
