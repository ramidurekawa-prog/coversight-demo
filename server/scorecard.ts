// The live half of the public scorecard (lib/data/scorecard.js holds the floor and every summary). Real groups
// only, never a sample. Read-only; worked out at most every few minutes and kept in memory, since anyone may ask.
import { and, eq, gte, inArray } from 'drizzle-orm';

import { BILLABLE_METHODS } from '../lib/data/billing.js';
import { addDays } from '../lib/data/forecast/calendar.js';
import { ISSUED, issuedRecord } from '../lib/data/forecast/issued.js';
import { liveSummary } from '../lib/data/scorecard.js';
import { signedStatements } from './attest';
import { hasDatabase, getDb, type Db } from './db/client';
import { forecastIssues, orgs, rooms, testWindows } from './db/schema';
import { issuedReady } from './forecast-issued';

const KEEP_MS = 5 * 60e3;
let kept: { at: number; value: ReturnType<typeof liveSummary> } | null = null;

export async function liveScorecard(db: Db, now = new Date()) {
  const real = await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.sample, false));
  const ids = real.map((o) => o.id);
  if (!ids.length) return liveSummary({ restaurants: 0, statements: await signedStatements(db, now) });
  const roomRows = await db.select({ orgId: rooms.orgId, id: rooms.id }).from(rooms).where(inArray(rooms.orgId, ids));

  // Forecasts as issued each night and scored against the day, a day ahead: one record per restaurant.
  const forecast: { wape: number; coverage: number | null }[] = [];
  if (await issuedReady(db)) {
    const today = now.toISOString().slice(0, 10);
    const t = forecastIssues;
    const rows = await db.select({ orgId: t.orgId, roomId: t.roomId, targetDay: t.targetDay, issueDay: t.issueDay, horizon: t.horizon, special: t.special, covers: t.covers, coversCalibrated: t.coversCalibrated, net: t.net, netCalibrated: t.netCalibrated, actualCovers: t.actualCovers, actualNet: t.actualNet, coversInside: t.coversInside, netInside: t.netInside, scoredAt: t.scoredAt })
      .from(t).where(and(inArray(t.orgId, ids), eq(t.horizon, 1), gte(t.targetDay, addDays(today, -371))));
    const by = new Map<string, typeof rows>();
    for (const r of rows) { const k = `${r.orgId}|${r.roomId}`; if (!by.has(k)) by.set(k, []); by.get(k)!.push(r); }
    for (const list of by.values()) {
      const rec = issuedRecord(list, { today, floor: ISSUED.floor });
      const c = rec.horizons[1]?.covers as { enough?: boolean; wape?: number; coverage?: number | null } | undefined;
      if (c?.enough && Number.isFinite(c.wape)) forecast.push({ wape: c.wape as number, coverage: c.coverage ?? null });
    }
  }

  // Tests at real groups: every closed one by outcome (failures shown too), and what stands verified now.
  const ws = await db.select({ orgId: testWindows.orgId, roomId: testWindows.roomId, status: testWindows.status, method: testWindows.method, bookedCents: testWindows.bookedCents })
    .from(testWindows).where(inArray(testWindows.orgId, ids));
  const count = (s: string) => ws.filter((w) => w.status === s).length;
  const standing = ws.filter((w) => w.status === 'verified' && BILLABLE_METHODS.includes(w.method as never) && (w.bookedCents ?? 0) > 0);
  return liveSummary({
    restaurants: roomRows.length,
    rooms: forecast,
    tests: {
      running: count('running') + count('waiting'), verified: count('verified'), rejected: count('rejected'), reversed: count('reversed'),
      verifiedRooms: new Set(standing.map((w) => `${w.orgId}|${w.roomId}`)).size,
      verifiedWeeklyCents: standing.reduce((t, w) => t + (w.bookedCents ?? 0), 0),
    },
    statements: await signedStatements(db, now),
  });
}

/** For the page: no database is the browser-only demo, which has no restaurants of its own to count. */
export async function publicScorecard(now = new Date()) {
  if (!hasDatabase()) return liveSummary({ database: false });
  if (kept && now.getTime() - kept.at < KEEP_MS) return kept.value;
  try {
    const value = await liveScorecard(getDb(), now);
    kept = { at: now.getTime(), value };
    return value;
  } catch {
    // The backtest half still shows; the live half says it could not be read, never a guess.
    return kept?.value ?? null;
  }
}
