// Recompute and replay (docs/STORAGE.md, "Recompute"). For each stored POS
// day, rebuild its standard rows from what the source sent and compare them
// with what is stored. The same → the day replays exactly. Different → the
// reader changed or the stored rows did: reported per day, and only written
// (as a new revision, the old one kept) when asked to apply. A booked result
// is never touched here: it names the revisions it was built on.
//
// Also re-keeps every room's invoice and count lines from its current entries.
import { and, desc, eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';

import { fromToast } from '../lib/data/pos/toast.js';
import { stableJson, toStandard } from '../lib/data/standard.js';
import type { Db } from './db/client';
import { ingestRuns, rawPayloads, rooms, stdChecks, stdCountLines, stdDays, stdInvoiceLines, stdLines, stdPayments, stdShifts } from './db/schema';
import { fromToastExport } from '../lib/data/pos/toast-export.js';
import { finishRun, readRaw, startRun, storeDay, syncLines } from './storage';

/** Days replayed per room per run, newest first, so a run stays inside the serverless limit. */
export const RECOMPUTE = { maxDaysPerRoom: 120 } as const;

const fingerprint = (std: ReturnType<typeof toStandard>) =>
  createHash('sha256').update(stableJson({ checks: std.checks, lines: std.lines, payments: std.payments, shifts: std.shifts, gaps: std.gaps })).digest('hex');

type Raw = NonNullable<Awaited<ReturnType<typeof readRaw>>>;

/** Rebuild one Toast day from its kept payloads, or say why it can't be. */
function rebuildToast(day: string, raws: Raw[]) {
  const pick = (kind: string) => raws.find((r) => r.kind === kind)?.body;
  // A day that arrived as Toast export rows (uploaded, or the nightly export folder): rebuilt the same way it was stored.
  const fromFile = pick('day') as { tz?: string; items?: unknown[]; orders?: unknown[]; time?: unknown[]; payments?: unknown[] } | undefined;
  if (fromFile && Array.isArray(fromFile.orders)) return { ok: true as const, day: fromToastExport(fromFile as never, { date: day, ...(fromFile.tz ? { tz: fromFile.tz } : {}) }) };
  const orders = pick('orders'), timeEntries = pick('time-entries'), refs = pick('refs');
  if (!Array.isArray(orders) || !Array.isArray(timeEntries) || !refs) return { ok: false as const, why: 'what Toast sent for this day is not all kept' };
  const tz = (refs as { tz?: string }).tz;
  return { ok: true as const, day: fromToast({ orders: orders as never[], timeEntries: timeEntries as never[], refs: refs as never, ...(tz ? { tz } : {}), date: day } as never) };
}

/**
 * Replay a group's stored days. Dry run by default: reports what replays the
 * same, what differs and what can't be rebuilt. `apply` stores a differing
 * day as a new revision.
 */
export async function runRecompute(db: Db, orgId: string, { apply = false, roomId }: { apply?: boolean; roomId?: string } = {}) {
  const roomIds = roomId ? [roomId] : (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, orgId))).map((r) => r.id);
  const out: Record<string, { checked: number; same: number; differ: string[]; cannot: { day: string; why: string }[]; written: number; lines: unknown }> = {};
  for (const room of roomIds) {
    const runId = await startRun(db, { orgId, roomId: room, lane: 'recompute' });
    const r = { checked: 0, same: 0, differ: [] as string[], cannot: [] as { day: string; why: string }[], written: 0, lines: null as unknown };
    // The latest revision of each Toast day; the days checked longest ago (or never) first, so over a few
    // weeks every stored day is re-checked, not only the newest.
    const all = await db.selectDistinctOn([stdDays.day], { day: stdDays.day, revision: stdDays.revision, sha256: stdDays.sha256, rawIds: stdDays.rawIds, source: stdDays.source, checkedAt: stdDays.checkedAt })
      .from(stdDays).where(and(eq(stdDays.orgId, orgId), eq(stdDays.roomId, room), eq(stdDays.source, 'toast')))
      .orderBy(stdDays.day, desc(stdDays.revision));
    const latest = all.sort((a, b) => (a.checkedAt?.getTime() ?? 0) - (b.checkedAt?.getTime() ?? 0) || b.day.localeCompare(a.day)).slice(0, RECOMPUTE.maxDaysPerRoom);
    for (const d of latest) {
      r.checked++;
      await db.update(stdDays).set({ checkedAt: new Date() }).where(and(eq(stdDays.orgId, orgId), eq(stdDays.roomId, room), eq(stdDays.source, d.source), eq(stdDays.day, d.day), eq(stdDays.revision, d.revision)));
      const raws = (await Promise.all(d.rawIds.map((id) => readRaw(db, orgId, id)))).filter((x): x is Raw => !!x);
      const rebuilt = rebuildToast(d.day, raws);
      if (!rebuilt.ok) { r.cannot.push({ day: d.day, why: rebuilt.why }); continue; }
      if (fingerprint(toStandard(rebuilt.day)) === d.sha256) { r.same++; continue; }
      r.differ.push(d.day);
      if (apply) {
        const s = await storeDay(db, { orgId, roomId: room, day: rebuilt.day as never, rawIds: d.rawIds, runId });
        if (s.changed) r.written++;
      }
    }
    r.lines = await syncLines(db, orgId, room);
    await finishRun(db, runId, { ok: true, days: latest.map((d) => d.day), counts: { checked: r.checked, same: r.same, differ: r.differ.length, cannot: r.cannot.length, written: r.written }, rejected: r.cannot.map((c) => ({ day: c.day, reason: c.why })) });
    out[room] = r;
  }
  const totals = Object.values(out).reduce((a, x) => ({ checked: a.checked + x.checked, same: a.same + x.same, differ: a.differ + x.differ.length, cannot: a.cannot + x.cannot.length }), { checked: 0, same: 0, differ: 0, cannot: 0 });
  return { apply, ...totals, rooms: out };
}

/** How much a group holds in each storage layer (the System screen). */
export async function storageCounts(db: Db, orgId: string) {
  const tables = { raw_payloads: rawPayloads, std_days: stdDays, std_checks: stdChecks, std_lines: stdLines, std_payments: stdPayments, std_shifts: stdShifts, std_invoice_lines: stdInvoiceLines, std_count_lines: stdCountLines, ingest_runs: ingestRuns };
  const out: Record<string, number> = {};
  for (const [name, t] of Object.entries(tables)) {
    const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(t).where(eq(t.orgId, orgId));
    out[name] = Number(row?.n ?? 0);
  }
  return out;
}
