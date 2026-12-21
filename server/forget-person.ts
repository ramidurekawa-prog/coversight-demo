// A staff member asks the restaurant to delete what it holds about them (California's
// CCPA lets them). The owner types the name exactly as the POS shows it, and every
// place Coversight keeps it gets a stand-in instead ("Former staff 3f9a"): the POS days
// every figure is read from, the standard rows' name directory, the originals the
// sources sent, typed entries and the room's built data. Rows, hours, sales and every
// figure stay: only the name goes, so nothing a test or an invoice read changes.
//
// The originals are the one place Coversight otherwise never edits (docs/STORAGE.md):
// a person's deletion is the exception, so a payload that named them is rewritten
// with the stand-in and a new fingerprint, and the day replays the same figures.
//
// Owner only, after "confirm it's you" (the route). Free text people typed (notes, a
// conversation with Sous, the decision log) is not searched: the route says so, and the owner deletes
// those by hand. Never a sample group (there is no real person in it).
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

import { and, asc, eq, inArray, isNotNull, lt, or, sql } from 'drizzle-orm';

import type { Db } from './db/client';
import { fromToastExport, personRef } from '../lib/data/pos/toast-export.js';
import { KEEP } from '../lib/data/storage-policy.js';
import { stableJson, toStandard } from '../lib/data/standard.js';
import { inputs, orgs, posDays, rawPayloads, roomData, stdChecks, stdDays, stdShifts } from './db/schema';
import { readRaw } from './storage';
import { InputError } from './org';

const norm = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** The stand-in for a name: stable per group and name, so the same person stays one person in every count. */
export function standIn(orgId: string, name: string) {
  return `Former staff ${createHash('sha256').update(`${orgId}:${norm(name)}`).digest('hex').slice(0, 4)}`;
}

/**
 * Replace the name everywhere in a JSON value: a string that is the name, and a person record whose
 * first and last name (or chosen and last name) make the name. Returns the new value and how many it changed.
 */
export function scrub(value: unknown, name: string, alias: string): { value: unknown; changed: number } {
  const want = norm(name);
  let changed = 0;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') { if (norm(v) === want) { changed++; return alias; } return v; }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      const first = typeof o.chosenName === 'string' && o.chosenName ? o.chosenName : o.firstName;
      if (typeof first === 'string' && typeof o.lastName === 'string' && norm(`${first} ${o.lastName}`) === want) {
        changed++;
        const { chosenName: _c, email: _e, phoneNumber: _p, ...rest } = o;
        return Object.fromEntries(Object.entries({ ...rest, firstName: alias, lastName: '' }).map(([k, x]) => [k, k === 'firstName' || k === 'lastName' ? x : walk(x)]));
      }
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  return { value: walk(value), changed };
}

/** A CSV cell or a JSON string that is exactly the name, in text kept byte for byte. */
function scrubText(text: string, name: string, alias: string) {
  const esc = name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const re = new RegExp(`(^|[",\\n])(\\s*)${esc}(\\s*)(?=$|[",\\r\\n])`, 'gim');
  let changed = 0;
  const out = text.replace(re, (_m, a, b, c) => { changed++; return `${a}${b}${alias}${c}`; });
  return { text: out, changed };
}

/** A name and the stand-in that takes its place. */
type Pair = [name: string, alias: string];

/** Rewrite one original that names any of these people, with a new fingerprint. Says whether it did. */
async function renameRaw(tx: Db, id: string, pairs: Pair[]) {
  const [r] = await tx.select({ body: rawPayloads.body, contentType: rawPayloads.contentType }).from(rawPayloads).where(eq(rawPayloads.id, id));
  if (!r) return false;
  let text = gunzipSync(r.body as Buffer).toString('utf8'), hit = false;
  for (const [name, alias] of pairs) {
    let next: string | null = null;
    if (r.contentType === 'application/json') {
      try {
        const j = scrub(JSON.parse(text), name, alias);
        if (j.changed) next = JSON.stringify(j.value);
      } catch { /* not JSON after all: treated as text below */ }
    }
    if (next == null) {
      const s = scrubText(text, name, alias);
      if (s.changed) next = s.text;
    }
    if (next != null) { text = next; hit = true; }
  }
  if (!hit) return false;
  const bytes = Buffer.from(text, 'utf8');
  await tx.update(rawPayloads).set({ body: gzipSync(bytes), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }).where(eq(rawPayloads.id, id));
  return true;
}

const DAY = { roomId: stdDays.roomId, source: stdDays.source, day: stdDays.day, revision: stdDays.revision, people: stdDays.people, rawIds: stdDays.rawIds };
type Day = { roomId: string; source: string; day: string; revision: number; people: Record<string, string> | null; rawIds: string[] };

/**
 * One stored day's name directory, and, for days read from export files, the reference made from each name
 * (personRef), so the rows can't be matched back to it by hashing a guess. The day's fingerprint is taken again,
 * so the weekly replay of the rewritten original still reads as the same. Its originals must be rewritten first.
 */
async function renameDay(tx: Db, orgId: string, s: Day, pairs: Pair[]) {
  const key = and(eq(stdDays.orgId, orgId), eq(stdDays.roomId, s.roomId), eq(stdDays.source, s.source), eq(stdDays.day, s.day), eq(stdDays.revision, s.revision));
  let people = s.people, hit = false, anyMoved = false;
  for (const [name, alias] of pairs) {
    const oldRef = personRef(name), newRef = personRef(alias);
    const p = scrub(people, name, alias);
    const dir = (p.value ?? null) as Record<string, string> | null;
    const moved = !!dir && Object.prototype.hasOwnProperty.call(dir, oldRef);
    if (!p.changed && !moved) continue;
    hit = true;
    people = moved ? Object.fromEntries(Object.entries(dir!).map(([k, x]) => [k === oldRef ? newRef : k, x])) : dir;
    if (moved) {
      anyMoved = true;
      const at = (tbl: typeof stdChecks | typeof stdShifts) => and(eq(tbl.orgId, orgId), eq(tbl.roomId, s.roomId), eq(tbl.source, s.source), eq(tbl.day, s.day), eq(tbl.revision, s.revision));
      await tx.update(stdChecks).set({ serverRef: newRef }).where(and(at(stdChecks), eq(stdChecks.serverRef, oldRef)));
      await tx.update(stdShifts).set({ employeeRef: newRef }).where(and(at(stdShifts), eq(stdShifts.employeeRef, oldRef)));
    }
  }
  if (!hit) return false;
  await tx.update(stdDays).set({ people: people as never }).where(key);
  if (anyMoved) {
    // Read again from the original as it now stands, the way the replay reads it.
    const raws = (await Promise.all(s.rawIds.map((id) => readRaw(tx, orgId, id)))).filter((x) => !!x);
    const file = raws.find((x) => x!.kind === 'day')?.body as { tz?: string; orders?: unknown[] } | undefined;
    if (file && Array.isArray(file.orders)) {
      const std = toStandard(fromToastExport(file as never, { date: s.day, ...(file.tz ? { tz: file.tz } : {}) }));
      const sha256 = createHash('sha256').update(stableJson({ checks: std.checks, lines: std.lines, payments: std.payments, shifts: std.shifts, gaps: std.gaps })).digest('hex');
      await tx.update(stdDays).set({ sha256 }).where(key);
    }
  }
  return true;
}

/** Days aged in one run, oldest first: the rest wait for the next night. */
const AGE_BATCH = 200;

/**
 * Three years on (KEEP.staffNames), nobody needs to know which person worked a shift, only that the same one did:
 * on stored days older than that, every name becomes its stand-in, in the day, in what the source sent for it and in
 * entries typed that long ago. Sales, hours and every figure stay. Run by the nightly clean-up for real groups.
 * A name list a source still sends (no day of its own) keeps its names until it too has not been sent for as long.
 */
export async function ageNames(db: Db, now = new Date()) {
  const cutoff = new Date(now.getTime() - KEEP.staffNames * 864e5);
  const day = cutoff.toISOString().slice(0, 10);
  const named = sql`exists (select 1 from jsonb_each_text(${stdDays.people}) p where p.value not like 'Former staff %')`;
  const due = await db.select({ orgId: stdDays.orgId, ...DAY }).from(stdDays).innerJoin(orgs, eq(orgs.id, stdDays.orgId))
    .where(and(eq(orgs.sample, false), lt(stdDays.day, day), isNotNull(stdDays.people), named)).orderBy(asc(stdDays.day)).limit(AGE_BATCH);
  let days = 0;
  for (const s of due) {
    const pairs = [...new Set(Object.values(s.people ?? {}))].filter((n) => n && !n.startsWith('Former staff ')).map((n): Pair => [n, standIn(s.orgId, n)]);
    await db.transaction(async (t) => {
      const tx = t as unknown as Db;
      const own = s.rawIds.length ? await tx.select({ id: rawPayloads.id }).from(rawPayloads)
        .where(and(eq(rawPayloads.orgId, s.orgId), inArray(rawPayloads.id, s.rawIds), or(isNotNull(rawPayloads.day), lt(rawPayloads.lastSeenAt, cutoff)))) : [];
      for (const { id } of own) await renameRaw(tx, id, pairs);
      await renameDay(tx, s.orgId, s, pairs);
      for (const i of await tx.select({ id: inputs.id, rows: inputs.rows }).from(inputs).where(and(eq(inputs.orgId, s.orgId), eq(inputs.roomId, s.roomId), lt(inputs.createdAt, cutoff)))) {
        let rows: unknown = i.rows, changed = 0;
        for (const [name, alias] of pairs) { const r = scrub(rows, name, alias); rows = r.value; changed += r.changed; }
        if (changed) await tx.update(inputs).set({ rows: rows as never }).where(eq(inputs.id, i.id));
      }
    });
    days++;
  }
  return { days };
}

export type Forgotten = { alias: string; posDays: number; standard: number; originals: number; entries: number; builtData: number; notSearched: string };

export async function forgetPerson(db: Db, orgId: string, rawName: unknown): Promise<Forgotten> {
  const name = String(rawName ?? '').trim().replace(/\s+/g, ' ');
  if (name.length < 3 || name.length > 80) throw new InputError('Type the person’s full name as your POS shows it.');
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
  if (!org) throw new InputError('No such group.');
  if (org.sample) throw new InputError('The sample has no real people in it.');
  const alias = standIn(orgId, name);
  const out: Forgotten = { alias, posDays: 0, standard: 0, originals: 0, entries: 0, builtData: 0, notSearched: 'Notes, conversations and the log of past decisions are not searched: they are kept as written. Backups drop the old name within ' + KEEP.backups + ' days.' };

  await db.transaction(async (t) => {
    const tx = t as unknown as Db;
    for (const d of await tx.select().from(posDays).where(eq(posDays.orgId, orgId))) {
      const parts = { items: scrub(d.items, name, alias), orders: scrub(d.orders, name, alias), time: scrub(d.time, name, alias), payments: scrub(d.payments, name, alias) };
      if (Object.values(parts).some((p) => p.changed)) {
        await tx.update(posDays).set({ items: parts.items.value as never, orders: parts.orders.value as never, time: parts.time.value as never, payments: parts.payments.value as never })
          .where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, d.roomId), eq(posDays.day, d.day)));
        out.posDays++;
      }
    }
    for (const { id } of await tx.select({ id: rawPayloads.id }).from(rawPayloads).where(eq(rawPayloads.orgId, orgId))) if (await renameRaw(tx, id, [[name, alias]])) out.originals++;
    for (const s of await tx.select(DAY).from(stdDays).where(eq(stdDays.orgId, orgId))) if (await renameDay(tx, orgId, s, [[name, alias]])) out.standard++;
    for (const i of await tx.select({ id: inputs.id, rows: inputs.rows }).from(inputs).where(eq(inputs.orgId, orgId))) {
      const s = scrub(i.rows, name, alias);
      if (!s.changed) continue;
      await tx.update(inputs).set({ rows: s.value as never }).where(eq(inputs.id, i.id));
      out.entries++;
    }
    for (const r of await tx.select({ roomId: roomData.roomId, kind: roomData.kind, data: roomData.data }).from(roomData).where(eq(roomData.orgId, orgId))) {
      const s = scrub(r.data, name, alias);
      if (!s.changed) continue;
      await tx.update(roomData).set({ data: s.value as never, updatedAt: new Date() }).where(and(eq(roomData.orgId, orgId), eq(roomData.roomId, r.roomId), eq(roomData.kind, r.kind)));
      out.builtData++;
    }
  });
  return out;
}
