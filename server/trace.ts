// Follow a proven dollar back to the file it came from (docs/GOVERNANCE.md, "Traceability").
//
// A result already names everything it stood on: its locked versions, the method, and the revision of every day it
// read. This walks those names: result → days → what the source sent for each day → the pull or upload that brought
// it in → the invoice lines it was billed on. Each original is opened and checked against its fingerprint as it is
// listed, and each version is worked out again from its own inputs. Read-only, one group, one test at a time.
import { and, asc, desc, eq, inArray, lte } from 'drizzle-orm';

import type { Db } from './db/client';
import { auditSeals, ingestRuns, inputs, invoices, ledgerEntries, rawPayloads, stdDays, testResults, testWindows } from './db/schema';
import { replayResult } from '../lib/data/replay.js';
import { readRaw } from './storage';

/** Originals opened and checked in one look; the rest are listed and say so. The weekly replay opens them all in turn. */
export const OPENED = 40;

export async function traceWindow(db: Db, orgId: string, windowId: string, roomScope: string[] | null = null) {
  const [w] = await db.select({ id: testWindows.id, roomId: testWindows.roomId, title: testWindows.title }).from(testWindows).where(and(eq(testWindows.orgId, orgId), eq(testWindows.id, windowId)));
  if (!w || (roomScope && !roomScope.includes(w.roomId))) return null;
  const locked = await db.select().from(testResults).where(and(eq(testResults.orgId, orgId), eq(testResults.windowId, windowId))).orderBy(asc(testResults.version));
  const versions = locked.map((v) => ({ version: v.version, cause: v.cause, status: v.status, at: v.createdAt, bookedCents: v.bookedCents, method: v.method, calcVersion: v.calcVersion, replay: replayResult(v as never).state }));

  // The days the newest version that names any was read from, at the revision it read.
  const base = [...locked].reverse().find((v) => v.dataRevisions && Object.keys(v.dataRevisions).length) ?? null;
  const named = Object.entries(base?.dataRevisions ?? {}).map(([k, revision]) => { const i = k.lastIndexOf(':'); return { source: k.slice(0, i), day: k.slice(i + 1), revision }; });
  const rows = named.length ? await db.select({ source: stdDays.source, day: stdDays.day, revision: stdDays.revision, sha256: stdDays.sha256, rawIds: stdDays.rawIds, builtAt: stdDays.builtAt, checkedAt: stdDays.checkedAt }).from(stdDays)
    .where(and(eq(stdDays.orgId, orgId), eq(stdDays.roomId, w.roomId), inArray(stdDays.day, [...new Set(named.map((n) => n.day))]))) : [];
  const ids = [...new Set(rows.flatMap((r) => r.rawIds))];
  const raws = ids.length ? await db.select({ id: rawPayloads.id, source: rawPayloads.source, kind: rawPayloads.kind, sha256: rawPayloads.sha256, bytes: rawPayloads.bytes, receivedAt: rawPayloads.receivedAt, lane: ingestRuns.lane })
    .from(rawPayloads).leftJoin(ingestRuns, eq(ingestRuns.id, rawPayloads.runId)).where(and(eq(rawPayloads.orgId, orgId), inArray(rawPayloads.id, ids))) : [];
  const intact = new Map<string, boolean>();
  for (const r of raws.slice(0, OPENED)) intact.set(r.id, await readRaw(db, orgId, r.id).then((x) => !!x, () => false));
  const days = named.map((n) => {
    const d = rows.find((r) => r.source === n.source && r.day === n.day && r.revision === n.revision);
    return {
      ...n, kept: !!d, fingerprint: d?.sha256 ?? null, builtAt: d?.builtAt ?? null, checkedAt: d?.checkedAt ?? null,
      originals: (d?.rawIds ?? []).map((id) => raws.find((r) => r.id === id)).filter((r) => !!r).map((r) => ({ id: r.id, source: r.source, kind: r.kind, bytes: r.bytes, receivedAt: r.receivedAt, lane: r.lane, fingerprint: r.sha256, intact: intact.get(r.id) ?? null })),
    };
  }).sort((a, b) => a.day.localeCompare(b.day));

  // What people typed or uploaded for the room that was in force when the result was locked.
  const lockedAt = base?.createdAt ?? locked.at(-1)?.createdAt ?? null;
  const entries = lockedAt ? await db.select({ id: inputs.id, kind: inputs.kind, summary: inputs.summary, at: inputs.createdAt, undone: inputs.undone }).from(inputs)
    .where(and(eq(inputs.orgId, orgId), eq(inputs.roomId, w.roomId), lte(inputs.createdAt, lockedAt))).orderBy(desc(inputs.createdAt)).limit(200) : [];
  const newest = entries.filter((e, i) => !e.undone && entries.findIndex((x) => x.kind === e.kind && !x.undone) === i).map(({ undone: _u, ...e }) => e);

  const billed = await db.select({ period: ledgerEntries.period, kind: ledgerEntries.kind, cents: ledgerEntries.cents, label: ledgerEntries.label, status: invoices.status }).from(ledgerEntries)
    .innerJoin(invoices, eq(invoices.id, ledgerEntries.invoiceId)).where(and(eq(ledgerEntries.orgId, orgId), eq(ledgerEntries.windowId, windowId))).orderBy(asc(ledgerEntries.period), asc(ledgerEntries.line));
  const last = locked.at(-1);
  const seals = last ? await db.select({ seq: auditSeals.seq, fromAt: auditSeals.fromAt, upTo: auditSeals.upTo }).from(auditSeals).where(eq(auditSeals.orgId, orgId)) : [];
  const seal = last ? seals.find((s) => s.fromAt <= last.createdAt && last.createdAt < s.upTo)?.seq ?? null : null;
  const originals = days.flatMap((d) => d.originals);
  return {
    window: w, versions, days, entries: newest, billed, seal,
    totals: { days: days.length, daysKept: days.filter((d) => d.kept).length, originals: new Set(originals.map((o) => o.id)).size, opened: intact.size, changed: [...intact.values()].filter((x) => !x).length },
  };
}
