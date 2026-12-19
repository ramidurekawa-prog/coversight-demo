// Orgs and their data: copy the sample group into the database, read an org's
// dataset back in the exact shape the model reads, and keep hand-entered
// inputs with their history.
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import { SEED } from '../lib/data/seed.js';
import { KIND_LABEL } from '../lib/data/apply.js';
import { INPUT_KINDS as KINDS } from '../lib/data/apply.js';
import { toastSummary } from './toast-schema';
import type { Db } from './db/client';
import { dataChanged } from './invalidate';
import { auditLog, inputHeads, inputs, memberships, orgs, roomData, rooms, toastConnections } from './db/schema';
import { emitEvent } from './events';
import { realNow } from '../lib/data/real-now.js';

type Json = Record<string, unknown>;
const ROOM_SKIP = new Set(['id']);

/** Create an org holding a copy of the sample group, owned by `ownerId`. */
export async function createSampleOrg(db: Db, { name, ownerId, inTx = false }: { name?: string; ownerId: string; inTx?: boolean }) {
  const seed = SEED as unknown as Json & { rooms: Record<string, Json>; locs: Json[] };
  const { rooms: seedRooms, locs, ...meta } = seed;
  const run = async (tx: Db) => {
    const [org] = await tx.insert(orgs).values({ name: name ?? 'Rosewood Restaurant Group (sample)', sample: true, meta }).returning();
    await tx.insert(memberships).values({ orgId: org!.id, userId: ownerId, role: 'owner', rooms: null });
    await tx.insert(rooms).values(locs.map((loc, i) => ({ orgId: org!.id, id: String(loc.id), position: i, loc })));
    const rows = Object.entries(seedRooms).flatMap(([roomId, room]) =>
      Object.entries(room)
        .filter(([k]) => !ROOM_SKIP.has(k))
        .map(([kind, data]) => ({ orgId: org!.id, roomId, kind, data: data as object })),
    );
    await tx.insert(roomData).values(rows);
    await tx.insert(auditLog).values({ orgId: org!.id, userId: ownerId, action: 'org.created', detail: { sample: true } });
    return org!;
  };
  // Inside a caller's transaction already, or its own.
  return inTx ? run(db) : db.transaction((tx) => run(tx as unknown as Db));
}

/** The org's dataset, seed-shaped: what lib/data/model.js derives every figure from. */
export async function loadBase(db: Db, orgId: string, roomScope: string[] | null = null) {
  const [org] = await db.select().from(orgs).where(eq(orgs.id, orgId));
  if (!org) return null;
  // A scoped reader's rooms are picked in SQL, so another room's data never leaves the database for them.
  const none = !!roomScope && !roomScope.length;
  const locRows = none ? [] : await db.select().from(rooms).where(and(eq(rooms.orgId, orgId), roomScope ? inArray(rooms.id, roomScope) : undefined)).orderBy(asc(rooms.position));
  // The group entry ('all') is a location row with no room data of its own.
  const dataRows = none ? [] : await db.select().from(roomData).where(and(eq(roomData.orgId, orgId), roomScope ? inArray(roomData.roomId, roomScope) : undefined));
  const byRoom: Record<string, Json> = {};
  for (const d of dataRows) {
    byRoom[d.roomId] ??= { id: d.roomId };
    byRoom[d.roomId]![d.kind] = d.data;
  }
  // Rooms in the group's own order (the first one is where a new viewer lands).
  const ordered: Record<string, Json> = {};
  // Each room's own clock: its Toast restaurant's time zone and business-day cutoff (closeoutHour), else its location's zone
  // (lib/data/business-day.js). Every page that reads room.tz / room.dayStartsAt then agrees with Toast's business dates.
  const [conn] = none ? [] : await db.select({ restaurants: toastConnections.restaurants, syncState: toastConnections.syncState, syncedAt: toastConnections.syncedAt, status: toastConnections.status }).from(toastConnections).where(eq(toastConnections.orgId, orgId));
  for (const r of locRows) {
    const data = byRoom[r.id];
    if (!data) continue;
    const toast = conn?.restaurants?.find((x) => x.roomId === r.id);
    const tz = toast?.tz || (r.loc as { tz?: string } | undefined)?.tz;
    // The live sync's last run for a connected room: a failing sync shows beside what the data is complete through (lib/data/freshness.js).
    const sync = toast && conn && conn.syncState !== 'off' ? { toastSync: { failing: conn.syncState === 'failing' || conn.status === 'failing', at: conn.syncedAt ? conn.syncedAt.toISOString() : null } } : {};
    ordered[r.id] = { ...data, ...(tz ? { tz } : {}), ...(toast?.tz ? { tzSource: 'toast' } : {}), ...(Number.isInteger(toast?.closeoutHour) ? { dayStartsAt: toast!.closeoutHour } : {}), ...sync };
  }
  // A sample group is a copy of the sample, taken when it was opened. Its stored copy goes out of date as the
  // sample is corrected (the teardown found copies from before wages, volume and test records were fixed), so a
  // sample group always reads the current sample's rooms, locations and settings. Its own inputs and decisions
  // are kept apart (inputs, actions) and still apply on top.
  if (org.sample) {
    const seed = SEED as unknown as Json & { rooms: Record<string, Json>; locs: Json[] };
    const { rooms: seedRooms, locs: seedLocs, ...seedMeta } = seed;
    for (const id of Object.keys(ordered)) {
      const fresh = seedRooms[id];
      if (fresh) ordered[id] = { ...fresh, ...Object.fromEntries(['tz', 'tzSource', 'dayStartsAt', 'toastSync'].filter((k) => k in (ordered[id] as Json)).map((k) => [k, (ordered[id] as Json)[k]])) };
    }
    const locs = locRows.map((r) => seedLocs.find((l) => l.id === r.id) ?? r.loc);
    return { org: { id: org.id, name: org.name, sample: org.sample }, base: { ...seedMeta, locs, rooms: ordered } };
  }
  const meta = org.meta as Json;
  // A real group on its own data runs on the real clock, in its first room's time zone and cutoff; only the sample keeps its pinned moment.
  const first = ordered[Object.keys(ordered)[0] ?? ''] as { tz?: string; dayStartsAt?: number } | undefined;
  const firstTz = (locRows.find((r) => r.id !== 'all')?.loc as { tz?: string } | undefined)?.tz;
  const now = !org.sample && (meta.ownBase || meta.own) ? realNow(new Date(), first?.tz || firstTz, first?.dayStartsAt) : meta.now;
  return { org: { id: org.id, name: org.name, sample: org.sample }, base: { ...meta, now, locs: locRows.map((r) => r.loc), rooms: ordered } };
}

/** Hand-entered inputs in the engine's shape: the latest live entry per room and kind (with its version), plus the log. */
const entryOf = (r: typeof inputs.$inferSelect, version: number | null): Json => ({ rows: r.rows, date: dateLabel(r.createdAt), at: r.createdAt.toISOString(), label: KIND_LABEL[r.kind as keyof typeof KIND_LABEL], n: (r.rows as unknown[]).length, id: r.id, version, ...(r.opts ? { opts: r.opts } : {}) });

/**
 * The entry each room holds now for each kind. Two rules, in this order:
 * the pointer (`input_heads`) wins when it names a live entry; otherwise it is
 * the newest live entry by time (a room saved to before pointers existed, or a
 * pointer left on an undone entry). Only the entries in use are read with
 * their rows: history and undone entries stay in the database.
 */
async function currentEntries(db: Db, orgId: string, { rooms: scope = null, kind = null }: { rooms?: string[] | null; kind?: string | null } = {}) {
  const current: Record<string, Record<string, Json>> = {};
  if (scope && !scope.length) return current;
  // Pointers, with whether the entry each names is live. No rows payload.
  const heads = await db.select({ roomId: inputHeads.roomId, kind: inputHeads.kind, version: inputHeads.version, id: inputs.id, entryRoom: inputs.roomId, entryKind: inputs.kind, undone: inputs.undone })
    .from(inputHeads).leftJoin(inputs, and(eq(inputs.id, inputHeads.inputId), eq(inputs.orgId, orgId)))
    .where(and(eq(inputHeads.orgId, orgId), scope ? inArray(inputHeads.roomId, scope) : undefined, kind ? eq(inputHeads.kind, kind) : undefined));
  // The newest live entry per room and kind, ids only.
  const newest = await db.selectDistinctOn([inputs.roomId, inputs.kind], { id: inputs.id, roomId: inputs.roomId, kind: inputs.kind }).from(inputs)
    .where(and(eq(inputs.orgId, orgId), eq(inputs.undone, false), scope ? inArray(inputs.roomId, scope) : undefined, kind ? eq(inputs.kind, kind) : undefined))
    .orderBy(asc(inputs.roomId), asc(inputs.kind), desc(inputs.createdAt));
  const versions = new Map(heads.map((h) => [`${h.roomId}|${h.kind}`, h.version]));
  const pick = new Map<string, { id: string; version: number | null }>();
  for (const n of newest) pick.set(`${n.roomId}|${n.kind}`, { id: n.id, version: versions.get(`${n.roomId}|${n.kind}`) ?? null });
  for (const h of heads) {
    if (!h.id || h.undone || !h.entryRoom || !h.entryKind) continue;
    if (scope && !scope.includes(h.entryRoom)) continue;
    if (kind && h.entryKind !== kind) continue;
    pick.set(`${h.entryRoom}|${h.entryKind}`, { id: h.id, version: h.version });
  }
  if (!pick.size) return current;
  const versionOf = new Map([...pick.values()].map((p) => [p.id, p.version]));
  const rows = await db.select().from(inputs).where(and(eq(inputs.orgId, orgId), inArray(inputs.id, [...versionOf.keys()])));
  for (const r of rows) {
    current[r.roomId] ??= {};
    current[r.roomId]![r.kind] = entryOf(r, versionOf.get(r.id) ?? null);
  }
  return current;
}

/** How many log lines a read returns: the newest entries, undone ones included. */
export const INPUT_LOG_LIMIT = 50;

/**
 * `roomScope` keeps both the entries and the log to those rooms, in SQL.
 * The log is read without each entry's rows (only their count).
 */
export async function loadInputs(db: Db, orgId: string, roomScope: string[] | null = null) {
  if (roomScope && !roomScope.length) return { inputs: {} as Record<string, Record<string, Json>>, log: [] };
  const current = await currentEntries(db, orgId, { rooms: roomScope });
  const recent = await db.select({ id: inputs.id, kind: inputs.kind, roomId: inputs.roomId, createdAt: inputs.createdAt, n: rowCount, summary: inputs.summary, undone: inputs.undone })
    .from(inputs).where(and(eq(inputs.orgId, orgId), roomScope ? inArray(inputs.roomId, roomScope) : undefined)).orderBy(desc(inputs.createdAt)).limit(INPUT_LOG_LIMIT);
  const log = recent.map((r) => ({ id: r.id, kind: r.kind, room: r.roomId, at: stampLabel(r.createdAt), rows: r.n, summary: r.summary, undone: r.undone }));
  return { inputs: current, log };
}

/** One room's current entry for one kind (same two rules as loadInputs), or null. */
export async function currentInput(db: Db, orgId: string, roomId: string, kind: string): Promise<Json | null> {
  return (await currentEntries(db, orgId, { rooms: [roomId], kind }))[roomId]?.[kind] ?? null;
}

/** An entry's row count, counted in the database so a list of entries never carries their rows. */
export const rowCount = sql<number>`case when jsonb_typeof(${inputs.rows}) = 'array' then jsonb_array_length(${inputs.rows}) else 0 end`.mapWith(Number);

export class InputError extends Error {
  override name = 'InputError';
}

/** A save made against a version that is no longer current, or an attempt id reused for different content. The browser shows what changed and lets the person decide. */
export class ConflictError extends Error {
  override name = 'ConflictError';
  constructor(message: string, readonly detail: { reason: 'stale_version' | 'key_reused' | 'stale_status' | 'group_switched'; currentVersion?: number; expectedVersion?: number; roomId?: string; kind?: string; status?: string; was?: string; /** A saved decision (server/actions.ts): the key, and its newest row as the sender's role reads it. */ key?: string; current?: { id: string | null; value: unknown } } = { reason: 'stale_version' }) { super(message); }
}

/** Serialise every writer of one room's one kind for the rest of the transaction. Lock order: an attempt's key first (page/inputs.ts), then this. */
export const lockInput = (tx: Db, orgId: string, roomId: string, kind: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`input:${orgId}:${roomId}:${kind}`}))`);

/**
 * The room's current pointer for a kind, read under lockInput. A room saved
 * to before pointers existed gets one made from its history here (the newest
 * live entry; the number of entries so far as its version), so no backfill
 * has to run first and an interrupted one can't leave a gap.
 */
export async function headOf(tx: Db, orgId: string, roomId: string, kind: string) {
  const [h] = await tx.select().from(inputHeads).where(and(eq(inputHeads.orgId, orgId), eq(inputHeads.roomId, roomId), eq(inputHeads.kind, kind)));
  if (h) return h;
  const past = await tx.select({ id: inputs.id, undone: inputs.undone }).from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.roomId, roomId), eq(inputs.kind, kind))).orderBy(desc(inputs.createdAt));
  const [made] = await tx.insert(inputHeads).values({ orgId, roomId, kind, version: past.length, inputId: past.find((r) => !r.undone)?.id ?? null }).returning();
  return made!;
}

/**
 * The one way an input is stored. In a single transaction: lock the room's
 * kind, check the version the caller saw (when given), write the entry with
 * its lineage, move the pointer, write the audit row and record the outbox
 * event. Nothing outside the database is called here.
 */
export async function commitInput(
  db: Db,
  { orgId, userId, roomId, kind, rows, opts, summary, expectedVersion }: { orgId: string; userId: string | null; roomId: string; kind: string; rows: unknown; opts?: unknown; summary?: string; expectedVersion?: number | null },
) {
  if (!(KINDS as string[]).includes(kind)) throw new InputError(`unknown kind '${kind}'`);
  if (!Array.isArray(rows) || rows.length > 5_000 || !rows.every((r) => r && typeof r === 'object' && !Array.isArray(r))) throw new InputError('rows must be a list of records (at most 5,000)');
  if (kind === 'toast') {
    const parsed = toastSummary.safeParse(rows[0]);
    if (rows.length !== 1 || !parsed.success) throw new InputError(`invalid Toast summary: ${parsed.success ? 'send exactly one' : `${parsed.error.issues[0]?.path.join('.')}: ${parsed.error.issues[0]?.message}`}`);
    rows = [parsed.data];
  }
  const cleanOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : null;
  const saved = await db.transaction(async (t) => {
    const tx = t as unknown as Db;
    const [room] = await tx.select({ id: rooms.id }).from(rooms).where(and(eq(rooms.orgId, orgId), eq(rooms.id, roomId)));
    if (!room) throw new InputError(`no room '${roomId}' in this org`);
    await lockInput(tx, orgId, roomId, kind);
    const head = await headOf(tx, orgId, roomId, kind);
    if (expectedVersion != null && expectedVersion !== head.version) {
      throw new ConflictError('Someone else saved this list since you opened it. Check their change, then save yours again.', { reason: 'stale_version', currentVersion: head.version, expectedVersion, roomId, kind });
    }
    const version = head.version + 1;
    const [row] = await tx.insert(inputs)
      // Stamped with the wall clock at the insert, under the room's lock. The column default is now(), which is the
      // moment the transaction began: a save that waited for the lock would then look older than the one it waited
      // for, and "the newest entry" would be the wrong one (found on real PostgreSQL, tests/postgres-race.test.ts).
      .values({ orgId, roomId, kind, rows, opts: cleanOpts, summary: String(summary ?? '').slice(0, 400), userId, version, replacesId: head.inputId, createdAt: sql`clock_timestamp()` })
      .returning({ id: inputs.id });
    await tx.update(inputHeads).set({ version, inputId: row!.id, updatedAt: new Date() }).where(and(eq(inputHeads.orgId, orgId), eq(inputHeads.roomId, roomId), eq(inputHeads.kind, kind)));
    await tx.insert(auditLog).values({ orgId, userId, action: 'input.committed', detail: { inputId: row!.id, roomId, kind, rows: (rows as unknown[]).length, version, replaces: head.inputId } });
    await emitEvent(tx, { orgId, roomId, kind: 'input.saved', key: `input:${row!.id}:saved`, payload: { inputId: row!.id, kind, version } });
    return { id: row!.id, version };
  });
  dataChanged(orgId, roomId);
  return saved;
}

/**
 * Undo is a new revision, not an erasure: under the same lock the entry is
 * marked undone, the pointer moves back to the entry before it with a new
 * version, and the audit row records what was undone and what is in use again.
 */
export async function undoInput(db: Db, { orgId, userId, id, onlyCurrent = false }: { orgId: string; userId: string; id: string; onlyCurrent?: boolean }) {
  const [seen] = await db.select({ roomId: inputs.roomId, kind: inputs.kind }).from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.id, id)));
  if (!seen) throw new InputError('no such entry');
  const out = await db.transaction(async (t) => {
    const tx = t as unknown as Db;
    await lockInput(tx, orgId, seen.roomId, seen.kind);
    const head = await headOf(tx, orgId, seen.roomId, seen.kind);
    const live = await tx.select({ id: inputs.id }).from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.roomId, seen.roomId), eq(inputs.kind, seen.kind), eq(inputs.undone, false))).orderBy(desc(inputs.createdAt)).limit(2);
    // Re-checked under the lock: a save that landed while this undo was on its way wins.
    if (onlyCurrent && live[0]?.id !== id) throw new ConflictError('A later entry already replaced this one. Undo that one first.', { reason: 'stale_version', currentVersion: head.version, roomId: seen.roomId, kind: seen.kind });
    const [row] = await tx.update(inputs).set({ undone: true, updatedAt: new Date() }).where(and(eq(inputs.orgId, orgId), eq(inputs.id, id), eq(inputs.undone, false))).returning({ id: inputs.id, kind: inputs.kind, roomId: inputs.roomId });
    if (!row) throw new InputError('Already undone.');
    const restored = live.find((r) => r.id !== id)?.id ?? null;
    const version = head.version + 1;
    await tx.update(inputHeads).set({ version, inputId: live[0]?.id === id ? restored : head.inputId, updatedAt: new Date() }).where(and(eq(inputHeads.orgId, orgId), eq(inputHeads.roomId, seen.roomId), eq(inputHeads.kind, seen.kind)));
    await tx.insert(auditLog).values({ orgId, userId, action: 'input.undone', detail: { ...row, version, restored } });
    await emitEvent(tx, { orgId, roomId: row.roomId, kind: 'input.undone', key: `input:${id}:undone`, payload: { inputId: id, kind: row.kind, version, restored } });
    return { ...row, version };
  });
  dataChanged(orgId, out.roomId);
  return out;
}

export async function resetInputs(db: Db, { orgId, userId }: { orgId: string; userId: string }) {
  await db.transaction(async (t) => {
    const tx = t as unknown as Db;
    // Every room and kind with entries, locked in one fixed order so a reset and a save can't wait on each other.
    const pairs = await tx.selectDistinct({ roomId: inputs.roomId, kind: inputs.kind }).from(inputs).where(eq(inputs.orgId, orgId)).orderBy(asc(inputs.roomId), asc(inputs.kind));
    for (const p of pairs) { await lockInput(tx, orgId, p.roomId, p.kind); await headOf(tx, orgId, p.roomId, p.kind); }
    await tx.update(inputs).set({ undone: true, updatedAt: new Date() }).where(and(eq(inputs.orgId, orgId), eq(inputs.undone, false)));
    await tx.update(inputHeads).set({ version: sql`${inputHeads.version} + 1`, inputId: null, updatedAt: new Date() }).where(eq(inputHeads.orgId, orgId));
    const [audit] = await tx.insert(auditLog).values({ orgId, userId, action: 'input.reset', detail: { pairs: pairs.length } }).returning({ id: auditLog.id });
    await emitEvent(tx, { orgId, kind: 'input.reset', key: `input:reset:${audit!.id}` });
  });
  dataChanged(orgId);
}

const dateLabel = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' });
const stampLabel = (d: Date) => d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });
