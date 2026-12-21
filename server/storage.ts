// The storage layer for real restaurants (docs/STORAGE.md). Three things:
//
//   keepRaw()        what a source sent, gzip-compressed, fingerprinted, never edited
//   storeDay()       a canonical POS day as standard rows, by revision; the same
//                    content again is no new revision
//   loadDay()        a stored day back as the canonical day, at any revision
//
// plus the ingest log (startRun/finishRun), the invoice and count lines kept
// per entry (syncLines), and the revisions a result was built on
// (dataRevisions). Every figure is still computed by the same readers: this
// file stores and reads back, it computes nothing a page shows.
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

import { and, desc, eq, gte, isNull, lt, lte, max, or, sql } from 'drizzle-orm';

import { zoneOf } from '../lib/data/business-day.js';
import { withoutContacts } from '../lib/data/privacy.js';
import { countLines, duplicateLines, fromStandard, invoiceLines, stableJson, toStandard } from '../lib/data/standard.js';
import type { Db } from './db/client';
import { ingestRuns, inputHeads, inputs, rawPayloads, rooms, stdChecks, stdCountLines, stdDays, stdInvoiceLines, stdLines, stdPayments, stdShifts } from './db/schema';

/** A raw payload larger than this is refused (one business day from Toast is a few MB at most). */
export const RAW_MAX_BYTES = 25 * 1024 * 1024;
/** Rows per insert statement, under Postgres's parameter limit. */
const CHUNK = 500;

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

// ── The ingest log ──────────────────────────────────────────────────────────
export type Lane = 'toast-api' | 'toast-export' | 'toast-sftp' | 'square-api' | 'clover-api' | 'simphony-api' | 'pos-file' | '7shifts' | 'schedule' | 'link' | 'upload' | 'manual' | 'recompute';

export async function startRun(db: Db, r: { orgId: string; roomId?: string | null; lane: Lane; userId?: string | null }) {
  const [row] = await db.insert(ingestRuns).values({ orgId: r.orgId, roomId: r.roomId ?? null, lane: r.lane, userId: r.userId ?? null }).returning({ id: ingestRuns.id });
  return row!.id;
}

export async function finishRun(db: Db, id: string, r: { ok: boolean; days?: string[]; counts?: Record<string, number>; rejected?: { day?: string; reason: string }[] }) {
  await db.update(ingestRuns).set({
    status: r.ok ? 'done' : 'failed', days: [...new Set(r.days ?? [])].sort(), counts: r.counts ?? {}, rejected: (r.rejected ?? []).slice(0, 200), finishedAt: new Date(),
  }).where(eq(ingestRuns.id, id));
}

// ── Tier 0: what was sent ───────────────────────────────────────────────────
type Raw = { orgId: string; roomId: string; source: string; kind: string; day?: string | null; body: unknown; contentType?: string; runId?: string | null };

/**
 * Keep what a source sent. A string is kept byte for byte; anything else as
 * its JSON, without guest and staff contact details (lib/data/privacy.js:
 * no figure reads them, and Coversight does not keep them). The same bytes for the same room, source, kind and
 * business day are stored once and the existing id comes back.
 */
export async function keepRaw(db: Db, r: Raw) {
  const text = typeof r.body === 'string' ? r.body : JSON.stringify(withoutContacts(r.body ?? null));
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length > RAW_MAX_BYTES) throw new Error(`A ${r.source} ${r.kind} payload of ${bytes.length} bytes is over the ${RAW_MAX_BYTES}-byte limit.`);
  const digest = sha(bytes);
  const contentType = r.contentType ?? (typeof r.body === 'string' ? 'text/plain' : 'application/json');
  const [made] = await db.insert(rawPayloads).values({
    orgId: r.orgId, roomId: r.roomId, source: r.source, kind: r.kind, day: r.day ?? null, sha256: digest, contentType, bytes: bytes.length, body: gzipSync(bytes), runId: r.runId ?? null,
  }).onConflictDoNothing().returning({ id: rawPayloads.id });
  if (made) return { id: made.id, sha256: digest, isNew: true };
  // Sent again: the same row, marked as seen now (a reference list in use for years is kept 7 years from its last use).
  const [had] = await db.update(rawPayloads).set({ lastSeenAt: new Date() })
    .where(and(eq(rawPayloads.orgId, r.orgId), eq(rawPayloads.roomId, r.roomId), eq(rawPayloads.source, r.source), eq(rawPayloads.kind, r.kind), r.day ? eq(rawPayloads.day, r.day) : isNull(rawPayloads.day), eq(rawPayloads.sha256, digest)))
    .returning({ id: rawPayloads.id });
  return { id: had!.id, sha256: digest, isNew: false };
}

/** A kept payload, as it was sent (JSON parsed when it was JSON). Scoped to the group. */
export async function readRaw(db: Db, orgId: string, id: string) {
  const [row] = await db.select().from(rawPayloads).where(and(eq(rawPayloads.orgId, orgId), eq(rawPayloads.id, id)));
  if (!row) return null;
  const text = gunzipSync(row.body).toString('utf8');
  if (sha(text) !== row.sha256) throw new Error(`Kept payload ${id} no longer matches its fingerprint.`);
  return { ...row, body: row.contentType === 'application/json' ? JSON.parse(text) : text };
}

// ── Tier 1: standard rows by revision ───────────────────────────────────────
type Canonical = Parameters<typeof toStandard>[0];

async function insertChunks(tx: Db, table: Parameters<Db['insert']>[0], rows: Record<string, unknown>[]) {
  for (let i = 0; i < rows.length; i += CHUNK) await tx.insert(table).values(rows.slice(i, i + CHUNK) as never);
}

const ts = (x: unknown) => (x == null ? null : new Date(String(x)));

/**
 * Store one canonical day as standard rows. The rows' fingerprint decides:
 * the same as the latest revision → nothing written; different → revision
 * n+1 under a lock on the day, earlier revisions kept.
 */
export async function storeDay(db: Db, r: { orgId: string; roomId: string; day: Canonical; rawIds?: string[]; runId?: string | null }) {
  const std = toStandard(r.day) as ReturnType<typeof toStandard> & { date: string; source: string };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(std.date)) throw new Error('A stored day needs its business date.');
  if (!std.source) throw new Error('A stored day needs its source.');
  const digest = sha(stableJson({ checks: std.checks, lines: std.lines, payments: std.payments, shifts: std.shifts, gaps: std.gaps }));
  const key = { orgId: r.orgId, roomId: r.roomId, source: std.source, day: std.date };
  return db.transaction(async (t) => {
    const tx = t as unknown as Db;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`std:${r.orgId}:${r.roomId}:${std.source}:${std.date}`}))`);
    const [last] = await tx.select({ revision: stdDays.revision, sha256: stdDays.sha256 }).from(stdDays)
      .where(and(eq(stdDays.orgId, r.orgId), eq(stdDays.roomId, r.roomId), eq(stdDays.source, std.source), eq(stdDays.day, std.date)))
      .orderBy(desc(stdDays.revision)).limit(1);
    if (last && last.sha256 === digest) return { day: std.date, source: std.source, revision: last.revision, changed: false, totals: std.totals };
    const revision = (last?.revision ?? 0) + 1;
    const k = { ...key, revision };
    await tx.insert(stdDays).values({ ...k, version: std.version, sha256: digest, rawIds: r.rawIds ?? [], totals: std.totals, gaps: std.gaps, people: (std.people as Record<string, string> | null) ?? null, runId: r.runId ?? null });
    await insertChunks(tx, stdChecks, std.checks.map((c) => ({ ...k, ...c, openedAt: ts(c.openedAt), closedAt: ts(c.closedAt), paidAt: ts(c.paidAt) })));
    await insertChunks(tx, stdLines, std.lines.map((l) => ({ ...k, ...l, orderedAt: ts(l.orderedAt), sentAt: ts(l.sentAt) })));
    await insertChunks(tx, stdPayments, std.payments.map((p) => ({ ...k, ...p, paidAt: ts(p.paidAt), refundedAt: ts(p.refundedAt) })));
    await insertChunks(tx, stdShifts, std.shifts.map((s) => ({ ...k, ...s, startAt: ts(s.startAt), endAt: ts(s.endAt) })));
    return { day: std.date, source: std.source, revision, changed: true, totals: std.totals };
  });
}

/**
 * Keep a day that arrived as Toast export rows (an uploaded export, or the nightly export
 * folder) the way a synced day is kept: the day's rows as sent (contact details dropped
 * by keepRaw) and its standard rows (lib/data/pos/toast-export.js). The room's time zone
 * comes from its location row. Never throws: a storage failure is returned, and the
 * caller's own save (pos_days) stands, as the Toast sync does.
 */
export async function storeExportDay(db: Db, r: { orgId: string; roomId: string; lane: 'toast-export' | 'toast-sftp'; day: string; rows: { items: object[]; orders: object[]; time: object[]; payments: object[] }; runId?: string | null }) {
  try {
    const [room] = await db.select({ loc: rooms.loc }).from(rooms).where(and(eq(rooms.orgId, r.orgId), eq(rooms.id, r.roomId)));
    const tz = zoneOf((room?.loc as { tz?: string } | undefined)?.tz);
    const raw = await keepRaw(db, { orgId: r.orgId, roomId: r.roomId, source: r.lane, kind: 'day', day: r.day, body: { tz, ...r.rows }, runId: r.runId ?? null });
    const { fromToastExport } = await import('../lib/data/pos/toast-export.js');
    return await storeDay(db, { orgId: r.orgId, roomId: r.roomId, day: fromToastExport(r.rows as never, { date: r.day, tz }) as never, rawIds: [raw.id], runId: r.runId ?? null });
  } catch (e) {
    return { failed: String((e as Error)?.message ?? e).slice(0, 200) };
  }
}

/** Store scheduled shifts (7shifts, or the schedule typed in) for one day, by revision like any other day. */
export async function storeSchedule(db: Db, r: { orgId: string; roomId: string; source: string; day: string; shifts: ReturnType<typeof import('../lib/data/standard.js').scheduledShifts>; rawIds?: string[]; runId?: string | null }) {
  const digest = sha(stableJson({ scheduled: r.shifts }));
  const src = `${r.source}:schedule`;
  return db.transaction(async (t) => {
    const tx = t as unknown as Db;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`std:${r.orgId}:${r.roomId}:${src}:${r.day}`}))`);
    const [last] = await tx.select({ revision: stdDays.revision, sha256: stdDays.sha256 }).from(stdDays)
      .where(and(eq(stdDays.orgId, r.orgId), eq(stdDays.roomId, r.roomId), eq(stdDays.source, src), eq(stdDays.day, r.day))).orderBy(desc(stdDays.revision)).limit(1);
    if (last && last.sha256 === digest) return { revision: last.revision, changed: false };
    const revision = (last?.revision ?? 0) + 1;
    const k = { orgId: r.orgId, roomId: r.roomId, source: src, day: r.day, revision };
    const hours = Math.round(r.shifts.reduce((s, x) => s + x.hours, 0) * 100) / 100;
    await tx.insert(stdDays).values({ ...k, version: 'std-1/schedule', sha256: digest, rawIds: r.rawIds ?? [], totals: { shifts: r.shifts.length, scheduledHours: hours }, runId: r.runId ?? null });
    await insertChunks(tx, stdShifts, r.shifts.map((s) => ({ ...k, ...s, startAt: ts(s.startAt), endAt: ts(s.endAt) })));
    return { revision, changed: true };
  });
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * A stored day back as the canonical day: the latest revision, or the one asked for. Null when there is none.
 * Names come back only with `people: true` (a reader allowed to see them); otherwise references only.
 */
export async function loadDay(db: Db, orgId: string, roomId: string, source: string, day: string, revision?: number, { people = false }: { people?: boolean } = {}) {
  const where = and(eq(stdDays.orgId, orgId), eq(stdDays.roomId, roomId), eq(stdDays.source, source), eq(stdDays.day, day), revision ? eq(stdDays.revision, revision) : undefined);
  const [head] = await db.select().from(stdDays).where(where).orderBy(desc(stdDays.revision)).limit(1);
  if (!head) return null;
  const k = (tbl: typeof stdChecks | typeof stdLines | typeof stdPayments | typeof stdShifts) =>
    and(eq(tbl.orgId, orgId), eq(tbl.roomId, roomId), eq(tbl.source, source), eq(tbl.day, day), eq(tbl.revision, head.revision));
  const [checks, lines, payments, shifts] = await Promise.all([
    db.select().from(stdChecks).where(k(stdChecks)),
    db.select().from(stdLines).where(k(stdLines)),
    db.select().from(stdPayments).where(k(stdPayments)),
    db.select().from(stdShifts).where(k(stdShifts)),
  ]);
  const canonical = (fromStandard as (rows: unknown, meta: unknown) => ReturnType<typeof fromStandard>)({
    checks: checks.map((c) => ({ ...c, openedAt: iso(c.openedAt), closedAt: iso(c.closedAt), paidAt: iso(c.paidAt) })),
    lines: lines.map((l) => ({ ...l, orderedAt: iso(l.orderedAt), sentAt: iso(l.sentAt) })),
    payments: payments.map((p) => ({ ...p, paidAt: iso(p.paidAt), refundedAt: iso(p.refundedAt) })),
    shifts: shifts.map((s) => ({ ...s, startAt: iso(s.startAt), endAt: iso(s.endAt) })),
  }, { date: day, source, gaps: head.gaps, people: people ? head.people : null });
  return { revision: head.revision, version: head.version, rawIds: head.rawIds, totals: head.totals, day: canonical };
}

/**
 * The latest revision of every stored day in a range, as `source:day` → revision.
 * What a test window records when it is booked, so its result can be rebuilt exactly.
 */
export async function dataRevisions(db: Db, orgId: string, roomId: string, from: string, to: string) {
  const rows = await db.select({ source: stdDays.source, day: stdDays.day, revision: max(stdDays.revision) }).from(stdDays)
    .where(and(eq(stdDays.orgId, orgId), eq(stdDays.roomId, roomId), gte(stdDays.day, from), lte(stdDays.day, to)))
    .groupBy(stdDays.source, stdDays.day);
  return Object.fromEntries(rows.map((r) => [`${r.source}:${r.day}`, Number(r.revision)]).sort(([a], [b]) => String(a).localeCompare(String(b))));
}

// ── Invoice and count lines, per entry ──────────────────────────────────────
const LINE_KINDS = ['deliveries', 'invoices', 'counts'] as const;

/**
 * Keep a room's current deliveries, invoice and count entries as lines. Runs
 * after every save, undo or reset (the outbox) and from a recompute; the same
 * entry twice is a no-op. Lines from an entry that is no longer current are
 * kept and marked not current, so price history survives an undo.
 */
export async function syncLines(db: Db, orgId: string, roomId: string) {
  const out: Record<string, { lines: number; skipped: number; duplicates: number } | 'unchanged' | 'none'> = {};
  for (const kind of LINE_KINDS) {
    const [head] = await db.select({ inputId: inputHeads.inputId }).from(inputHeads).where(and(eq(inputHeads.orgId, orgId), eq(inputHeads.roomId, roomId), eq(inputHeads.kind, kind)));
    const current = head?.inputId ?? null;
    const isCount = kind === 'counts';
    const table = isCount ? stdCountLines : stdInvoiceLines;
    const scope = and(eq(table.orgId, orgId), eq(table.roomId, roomId), isCount ? undefined : eq(stdInvoiceLines.source, kind));
    if (current) {
      const [has] = await db.select({ n: sql<number>`count(*)::int` }).from(table).where(and(scope, eq(table.inputId, current)));
      if ((has?.n ?? 0) > 0) {
        await db.update(table).set({ current: false }).where(and(scope, eq(table.current, true), sql`${table.inputId} is distinct from ${current}`));
        await db.update(table).set({ current: true }).where(and(scope, eq(table.inputId, current)));
        out[kind] = 'unchanged';
        continue;
      }
    }
    await db.update(table).set({ current: false }).where(and(scope, eq(table.current, true)));
    if (!current) { out[kind] = 'none'; continue; }
    const [entry] = await db.select({ rows: inputs.rows, createdAt: inputs.createdAt }).from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.id, current)));
    const rows = (entry?.rows ?? []) as Record<string, unknown>[];
    if (isCount) {
      const { lines, skipped } = (countLines as (r: unknown, d: string | null) => ReturnType<typeof countLines>)(rows, entry?.createdAt.toISOString().slice(0, 10) ?? null);
      if (lines.length) await insertChunks(db, stdCountLines, lines.map((l) => ({ orgId, roomId, inputId: current, ...l })));
      out[kind] = { lines: lines.length, skipped, duplicates: 0 };
    } else {
      const { lines, skipped } = invoiceLines(kind, rows);
      if (lines.length) await insertChunks(db, stdInvoiceLines, lines.map((l) => ({ orgId, roomId, inputId: current, ...l })));
      // The same delivery line twice in one set (one invoice entered twice) is counted, never dropped: a person decides.
      out[kind] = { lines: lines.length, skipped, duplicates: kind === 'deliveries' ? duplicateLines(lines).length : 0 };
    }
  }
  return out;
}

/** Rooms of a group that hold any invoice or count lines (a reset re-checks each). */
export async function roomsWithLines(db: Db, orgId: string) {
  const a = await db.selectDistinct({ roomId: stdInvoiceLines.roomId }).from(stdInvoiceLines).where(eq(stdInvoiceLines.orgId, orgId));
  const b = await db.selectDistinct({ roomId: stdCountLines.roomId }).from(stdCountLines).where(eq(stdCountLines.orgId, orgId));
  return [...new Set([...a, ...b].map((r) => r.roomId))];
}

/**
 * The 7-year limit (lib/data/storage-policy.js KEEP.originalYears): business
 * days older than that go, from every standard table and the payloads they
 * came from, and so do ingest runs and lines entered before it. Run by the
 * nightly cleanup.
 */
export async function pruneOriginals(db: Db, now = new Date()) {
  const { KEEP } = await import('../lib/data/storage-policy.js');
  const cutoff = new Date(now.getTime() - KEEP.originalYears * 365 * 864e5);
  const day = cutoff.toISOString().slice(0, 10);
  const n: Record<string, number> = {};
  for (const [name, t] of Object.entries({ std_checks: stdChecks, std_lines: stdLines, std_payments: stdPayments, std_shifts: stdShifts, std_days: stdDays })) {
    n[name] = (await db.delete(t).where(lt(t.day, day)).returning({ d: t.day })).length;
  }
  n.raw_payloads = (await db.delete(rawPayloads).where(or(lt(rawPayloads.day, day), and(isNull(rawPayloads.day), lt(rawPayloads.lastSeenAt, cutoff)))).returning({ id: rawPayloads.id })).length;
  n.std_invoice_lines = (await db.delete(stdInvoiceLines).where(lt(stdInvoiceLines.createdAt, cutoff)).returning({ id: stdInvoiceLines.id })).length;
  n.std_count_lines = (await db.delete(stdCountLines).where(lt(stdCountLines.createdAt, cutoff)).returning({ id: stdCountLines.id })).length;
  n.ingest_runs = (await db.delete(ingestRuns).where(lt(ingestRuns.startedAt, cutoff)).returning({ id: ingestRuns.id })).length;
  return n;
}
