// What the stored rows tell a restaurant (docs/STORAGE.md, "What the stored
// data is for"). Read-only, one room at a time, the group's own rows only.
// Nothing here is a page figure yet: each read is a plain record of what the
// sources sent (Observed), and a page that shows one later reads it from here.
//
//   priceHistory      each supplier item's price over time, and the ones that rose
//   scheduledVsWorked 7shifts' published hours beside the hours clocked in, by day
//   corrections       days a source changed after the fact, and by how much
//   health            what is stored, the last run of each lane, what was refused
import { and, desc, eq, getTableColumns, gte, inArray, lte, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import type { Db } from './db/client';
import { inGroup } from './db/tenant';
import { ingestRuns, rawPayloads, stdChecks, stdCountLines, stdDays, stdInvoiceLines, stdLines, stdPayments, stdShifts } from './db/schema';

/** A supplier price counts as risen when the latest is this share above the first one kept in the window. */
export const PRICE_RISE = 0.03;
/** How far back the reads look by default, in days. */
export const READ_WINDOW = { prices: 180, labor: 28, corrections: 90 } as const;

const dayBefore = (to: string, n: number) => new Date(Date.parse(`${to}T12:00:00Z`) - n * 864e5).toISOString().slice(0, 10);
const today = (now: Date) => now.toISOString().slice(0, 10);

/**
 * Each item's price per unit over time, from every invoice line entered (an
 * undone entry's lines included: a price paid is a price paid; the same line
 * entered twice counts once). Rises are latest against first in the window.
 */
export async function priceHistory(db: Db, orgId: string, roomId: string, { now = new Date(), days = READ_WINDOW.prices } = {}) {
  const to = today(now), from = dayBefore(to, days);
  const rows = await db.select({ day: stdInvoiceLines.day, vendor: stdInvoiceLines.vendor, item: stdInvoiceLines.item, unit: stdInvoiceLines.unit, unitCents: stdInvoiceLines.unitCents, fingerprint: stdInvoiceLines.fingerprint })
    .from(stdInvoiceLines)
    .where(and(eq(stdInvoiceLines.orgId, orgId), eq(stdInvoiceLines.roomId, roomId), gte(stdInvoiceLines.day, from), lte(stdInvoiceLines.day, to)));
  const seen = new Set<string>();
  const byItem = new Map<string, { vendor: string | null; item: string; unit: string | null; points: { day: string; unitCents: number }[] }>();
  for (const r of rows) {
    if (!r.day || seen.has(r.fingerprint)) continue;
    seen.add(r.fingerprint);
    const key = [r.vendor ?? '', r.item, r.unit ?? ''].map((s) => s.trim().toLowerCase()).join('|');
    const g = byItem.get(key) ?? { vendor: r.vendor, item: r.item, unit: r.unit, points: [] };
    g.points.push({ day: r.day, unitCents: r.unitCents });
    byItem.set(key, g);
  }
  const items = [...byItem.values()].map((g) => {
    // One price per day: the day's highest, so a rise is never hidden by a cheaper line the same day.
    const perDay = new Map<string, number>();
    for (const p of g.points) perDay.set(p.day, Math.max(perDay.get(p.day) ?? 0, p.unitCents));
    const points = [...perDay].map(([day, unitCents]) => ({ day, unitCents })).sort((a, b) => a.day.localeCompare(b.day));
    const first = points[0]!, last = points.at(-1)!;
    const changeCents = last.unitCents - first.unitCents;
    const share = first.unitCents > 0 ? changeCents / first.unitCents : null;
    return { vendor: g.vendor, item: g.item, unit: g.unit, points, first, last, changeCents, share: share == null ? null : Math.round(share * 1000) / 1000, rose: points.length > 1 && share != null && share >= PRICE_RISE, claim: 'Observed' as const };
  }).sort((a, b) => Number(b.rose) - Number(a.rose) || (b.share ?? 0) - (a.share ?? 0) || a.item.localeCompare(b.item));
  return { from, to, rule: { rise: PRICE_RISE }, items, rose: items.filter((i) => i.rose).length };
}

/**
 * Hours on the published schedule (7shifts) beside hours clocked in (the POS),
 * per business day, latest revision of each. Room totals only: no person, no
 * wage. A day with only one side says which side is missing.
 */
export async function scheduledVsWorked(db: Db, orgId: string, roomId: string, { now = new Date(), days = READ_WINDOW.labor } = {}) {
  const to = today(now), from = dayBefore(to, days);
  // The latest revision per source and day, then the hours of that revision's shifts of the right kind.
  const latest = await db.selectDistinctOn([stdDays.source, stdDays.day], { source: stdDays.source, day: stdDays.day, revision: stdDays.revision })
    .from(stdDays).where(and(eq(stdDays.orgId, orgId), eq(stdDays.roomId, roomId), gte(stdDays.day, from), lte(stdDays.day, to)))
    .orderBy(stdDays.source, stdDays.day, desc(stdDays.revision));
  const out = new Map<string, { day: string; scheduledHours: number | null; workedHours: number | null }>();
  for (const d of latest) {
    const scheduled = d.source.endsWith(':schedule');
    const [h] = await db.select({ hours: sql<number>`coalesce(sum(${stdShifts.hours}), 0)::float` }).from(stdShifts)
      .where(and(eq(stdShifts.orgId, orgId), eq(stdShifts.roomId, roomId), eq(stdShifts.source, d.source), eq(stdShifts.day, d.day), eq(stdShifts.revision, d.revision), eq(stdShifts.kind, scheduled ? 'scheduled' : 'worked')));
    const row = out.get(d.day) ?? { day: d.day, scheduledHours: null, workedHours: null };
    const hours = Math.round(Number(h?.hours ?? 0) * 100) / 100;
    if (scheduled) row.scheduledHours = (row.scheduledHours ?? 0) + hours;
    else row.workedHours = (row.workedHours ?? 0) + hours;
    out.set(d.day, row);
  }
  const rows = [...out.values()].sort((a, b) => a.day.localeCompare(b.day)).map((r) => ({
    ...r,
    overHours: r.scheduledHours != null && r.workedHours != null ? Math.round((r.workedHours - r.scheduledHours) * 100) / 100 : null,
    missing: r.scheduledHours == null ? 'schedule' : r.workedHours == null ? 'clock-ins' : null,
  }));
  const both = rows.filter((r) => r.overHours != null);
  return {
    from, to, days: rows, claim: 'Observed' as const,
    // Only days with both sides count; a day without the schedule is never read as zero hours planned.
    compared: both.length,
    overHours: Math.round(both.reduce((s, r) => s + r.overHours!, 0) * 100) / 100,
  };
}

/**
 * Days a source changed after it first sent them (a late void, an adjusted
 * tip, a moved shift): each with its first and latest totals and the change.
 */
export async function corrections(db: Db, orgId: string, roomId: string, { now = new Date(), days = READ_WINDOW.corrections } = {}) {
  const to = today(now), from = dayBefore(to, days);
  const revised = await db.select({ source: stdDays.source, day: stdDays.day }).from(stdDays)
    .where(and(eq(stdDays.orgId, orgId), eq(stdDays.roomId, roomId), gte(stdDays.day, from), lte(stdDays.day, to), sql`${stdDays.revision} > 1`))
    .groupBy(stdDays.source, stdDays.day);
  const list = [];
  for (const r of revised) {
    const revs = await db.select({ revision: stdDays.revision, totals: stdDays.totals, builtAt: stdDays.builtAt }).from(stdDays)
      .where(and(eq(stdDays.orgId, orgId), eq(stdDays.roomId, roomId), eq(stdDays.source, r.source), eq(stdDays.day, r.day)))
      .orderBy(stdDays.revision);
    const a = revs[0]!.totals as Record<string, number | null>, b = revs.at(-1)!.totals as Record<string, number | null>;
    const change: Record<string, number> = {};
    for (const k of Object.keys(b)) {
      if (typeof a[k] === 'number' && typeof b[k] === 'number' && a[k] !== b[k]) change[k] = Math.round(((b[k] as number) - (a[k] as number)) * 100) / 100;
    }
    list.push({ source: r.source, day: r.day, revisions: revs.length, change, lastChangedAt: revs.at(-1)!.builtAt.toISOString() });
  }
  list.sort((x, y) => y.day.localeCompare(x.day) || x.source.localeCompare(y.source));
  return { from, to, days: list, claim: 'Observed' as const };
}

/**
 * Whether the storage can be trusted right now: how many days each source
 * holds and its newest, the last run of each lane and how it ended, and the
 * runs that refused something (the reasons in plain words, never the rows).
 */
export async function health(db: Db, orgId: string, roomId: string, { now = new Date() } = {}) {
  const sources = await db.select({ source: stdDays.source, days: sql<number>`count(distinct ${stdDays.day})::int`, newest: sql<string>`max(${stdDays.day})`, oldest: sql<string>`min(${stdDays.day})` })
    .from(stdDays).where(and(eq(stdDays.orgId, orgId), eq(stdDays.roomId, roomId))).groupBy(stdDays.source);
  const [raw] = await db.select({ n: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${rawPayloads.bytes}), 0)::float` }).from(rawPayloads)
    .where(and(eq(rawPayloads.orgId, orgId), eq(rawPayloads.roomId, roomId)));
  const runs = await db.select({ lane: ingestRuns.lane, status: ingestRuns.status, counts: ingestRuns.counts, rejected: ingestRuns.rejected, startedAt: ingestRuns.startedAt, finishedAt: ingestRuns.finishedAt })
    .from(ingestRuns).where(and(eq(ingestRuns.orgId, orgId), eq(ingestRuns.roomId, roomId), gte(ingestRuns.startedAt, new Date(now.getTime() - 30 * 864e5))))
    .orderBy(desc(ingestRuns.startedAt)).limit(200);
  const lanes: Record<string, { status: string; at: string; counts: Record<string, number> }> = {};
  for (const r of runs) lanes[r.lane] ??= { status: r.status, at: (r.finishedAt ?? r.startedAt).toISOString(), counts: r.counts };
  const refused = runs.filter((r) => r.status !== 'done' || r.rejected.length).slice(0, 20)
    .map((r) => ({ lane: r.lane, status: r.status, at: r.startedAt.toISOString(), rejected: r.rejected.slice(0, 10) }));
  // A day is stale when its source's newest day is more than two days behind today.
  const stale = sources.filter((s) => s.newest < dayBefore(today(now), 2)).map((s) => s.source);
  return { sources: sources.map((s) => ({ ...s, days: Number(s.days) })), originals: { payloads: Number(raw?.n ?? 0), bytes: Number(raw?.bytes ?? 0) }, lanes, refused, stale };
}

/** The four reads together, for GET /api/storage. */
export async function storageReads(db: Db, orgId: string, roomId: string, opts: { now?: Date } = {}) {
  const [prices, labor, fixes, h] = [await priceHistory(db, orgId, roomId, opts), await scheduledVsWorked(db, orgId, roomId, opts), await corrections(db, orgId, roomId, opts), await health(db, orgId, roomId, opts)];
  return { room: roomId, prices, labor, corrections: fixes, health: h };
}

// ---- The per-table download (owner only) -----------------------------------

/** Tables an owner can download one at a time, and the columns each gives (never a name directory or a payload body). */
export const DOWNLOADS = {
  std_days: ['room_id', 'source', 'day', 'revision', 'version', 'sha256', 'totals', 'gaps', 'built_at'],
  std_checks: ['room_id', 'source', 'day', 'revision', 'check_id', 'opened_at', 'closed_at', 'paid_at', 'channel', 'dining_option', 'guests', 'net_cents', 'tax_cents', 'tips_cents', 'discount_cents', 'void_cents', 'comp_cents', 'voided', 'server_ref', 'table_ref'],
  std_lines: ['room_id', 'source', 'day', 'revision', 'check_id', 'line_no', 'name', 'category', 'menu_group', 'qty', 'net_cents', 'gross_cents', 'voided', 'ordered_at', 'sent_at', 'modifiers'],
  std_payments: ['room_id', 'source', 'day', 'revision', 'check_id', 'payment_id', 'paid_at', 'refund_cents', 'refunded_at'],
  std_shifts: ['room_id', 'source', 'day', 'revision', 'kind', 'shift_no', 'employee_ref', 'role', 'start_at', 'end_at', 'hours', 'regular_hours', 'overtime_hours', 'rate_cents', 'wage_cents'],
  std_invoice_lines: ['room_id', 'source', 'day', 'invoice_ref', 'vendor', 'item', 'unit', 'billed_qty', 'received_qty', 'unit_cents', 'total_cents', 'current', 'created_at'],
  std_count_lines: ['room_id', 'day', 'item', 'unit', 'on_hand', 'opening', 'received', 'expected', 'unit_cents', 'current', 'created_at'],
} as const;
export type DownloadTable = keyof typeof DOWNLOADS;
const TABLES = { std_days: stdDays, std_checks: stdChecks, std_lines: stdLines, std_payments: stdPayments, std_shifts: stdShifts, std_invoice_lines: stdInvoiceLines, std_count_lines: stdCountLines } as const;
/** Rows read per page while streaming, so a year of lines never sits in memory at once. */
export const DOWNLOAD_PAGE = 5000;

/**
 * One table as CSV pages, oldest day first, the group's rows only. Each page
 * is a batch of lines; cells go through `safeCell` (no spreadsheet formulas).
 */
export async function* downloadTable(db: Db, orgId: string, table: DownloadTable, { roomIds, from, to }: { roomIds?: string[] | null; from?: string; to?: string } = {}) {
  const { safeCell } = await import('../lib/data/csv.js');
  const t = TABLES[table];
  const byName = Object.fromEntries(Object.values(getTableColumns(t)).map((c) => [c.name, c])) as Record<string, AnyPgColumn>;
  const names = DOWNLOADS[table];
  const pick = Object.fromEntries(names.map((n) => [n, byName[n]!]));
  yield names.join(',') + '\n';
  const where = and(
    eq(t.orgId, orgId),
    roomIds ? (roomIds.length ? inArray(t.roomId, roomIds) : sql`false`) : undefined,
    from ? gte(t.day, from) : undefined,
    to ? lte(t.day, to) : undefined,
  );
  const order = [sql`${t.day} asc nulls first`, t.roomId, ...names.filter((n) => ['source', 'revision', 'check_id', 'line_no', 'payment_id', 'kind', 'shift_no', 'created_at'].includes(n)).map((n) => byName[n]!), ...('id' in t ? [(t as typeof stdInvoiceLines).id] : [])];
  for (let offset = 0; ; offset += DOWNLOAD_PAGE) {
    const rows = (await inGroup(db, orgId, (tx) => tx.select(pick).from(t as typeof stdDays).where(where).orderBy(...order).limit(DOWNLOAD_PAGE).offset(offset))) as Record<string, unknown>[];
    if (!rows.length) return;
    yield rows.map((r) => names.map((c) => {
      const v = r[c];
      return safeCell(v instanceof Date ? v.toISOString() : v != null && typeof v === 'object' ? JSON.stringify(v) : v);
    }).join(',')).join('\n') + '\n';
    if (rows.length < DOWNLOAD_PAGE) return;
  }
}
