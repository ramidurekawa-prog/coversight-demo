// Locked result versions (Ramidu, 2026-12-10: proof must hold up). Every time a test window's result changes,
// a new row goes into `test_results` with the window as it stands and the evidence it was read from. Rows are
// never changed (a database trigger refuses UPDATE, migration 0025), so a result an owner, an accountant or an
// invoice once saw can always be read back exactly, version by version.
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import type { Db } from './db/client';
import { checkpoints, testResults, testWindows } from './db/schema';
import { replayResult } from '../lib/data/replay.js';

export type ResultCause = 'closed' | 'booked' | 'reversed' | 'paused' | 'resumed';

/**
 * Write the next version of one window's result. Reads the window and its checkpoints after the change that
 * caused it, so call it once the change is written (in the same transaction where there is one). Two writers
 * for one window take turns on a lock, so versions never collide or skip.
 */
export async function recordResult(db: Db, orgId: string, windowId: string, cause: ResultCause) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`result:${windowId}`}))`);
    const [w] = await tx.select().from(testWindows).where(and(eq(testWindows.orgId, orgId), eq(testWindows.id, windowId)));
    if (!w) return null;
    const cps = await tx.select({ day: checkpoints.day, weekEnd: checkpoints.weekEnd, observed: checkpoints.observed, controlDelta: checkpoints.controlDelta, services: checkpoints.services })
      .from(checkpoints).where(eq(checkpoints.windowId, windowId)).orderBy(asc(checkpoints.day));
    const [{ next }] = (await tx.select({ next: sql<number>`coalesce(max(${testResults.version}), 0) + 1` }).from(testResults).where(eq(testResults.windowId, windowId))) as [{ next: number }];
    const [row] = await tx.insert(testResults).values({
      orgId, windowId, version: Number(next), cause, status: w.status, verdict: w.verdict, reason: w.verdictReason, method: w.method,
      bookedCents: w.bookedCents ?? 0, lowCents: w.lowCents, pointCents: w.pointCents, calcVersion: w.calcVersion, dataRevisions: w.dataRevisions,
      evidence: { lever: w.lever, metric: w.metric, dish: w.dish, direction: w.direction, baseline: w.baseline, centsPerUnitWeek: w.centsPerUnitWeek, startedAt: w.startedAt, closedAt: w.closedAt, reversedAt: w.reversedAt, guard: w.guard, checkpoints: cps },
    }).returning({ id: testResults.id, version: testResults.version });
    return row!;
  });
}

/** Every version of the given windows, oldest first, as a packet shows them (no evidence blob: the window carries it). */
export async function resultVersions(db: Db, orgId: string, windowIds: string[]) {
  if (!windowIds.length) return [];
  return db.select({ windowId: testResults.windowId, version: testResults.version, cause: testResults.cause, status: testResults.status, verdict: testResults.verdict, method: testResults.method, bookedCents: testResults.bookedCents, lowCents: testResults.lowCents, createdAt: testResults.createdAt })
    .from(testResults).where(and(eq(testResults.orgId, orgId), inArray(testResults.windowId, windowIds))).orderBy(asc(testResults.windowId), asc(testResults.version));
}

/**
 * Each version of the given windows replayed from its own locked inputs (lib/data/replay.js, release record B5.1):
 * 'matches' when the estimator lands on the stored figures to the cent. Keyed `${windowId}:${version}`.
 */
export async function replayVersions(db: Db, orgId: string, windowIds: string[]) {
  const out = new Map<string, ReturnType<typeof replayResult>>();
  if (!windowIds.length) return out;
  const rows = await db.select().from(testResults).where(and(eq(testResults.orgId, orgId), inArray(testResults.windowId, windowIds)));
  for (const r of rows) out.set(`${r.windowId}:${r.version}`, replayResult(r));
  return out;
}
