// What Covercast issued, kept and scored (release record B8.1; lib/data/forecast/issued.js holds every rule
// and every number). Two things happen here, both in the nightly pass and nowhere else:
//  1. each room's forecast, as made that night, is written once per forecast day and issue day;
//  2. each issue whose day is now in the room's data is scored against it.
// A page read never writes a row. A sample group, and a room still on the sample's days, never has one.
// On a database from before the table's migration (or rolled back onto), nothing is kept and nothing fails.
import { and, eq, gte, inArray, lt } from 'drizzle-orm';

import { addDays } from '../lib/data/forecast/calendar.js';
import { inputsPrint, issuableToday, ISSUED, issuedRecord, issuesOf, scoreIssue } from '../lib/data/forecast/issued.js';
import { withManualDays } from '../lib/data/forecast/series.js';
import type { Db } from './db/client';
import { forecastIssues, posDays } from './db/schema';
import { loadDataset } from './dataset';
import { forecastParts } from './forecast';
import { businessDayEnd } from './page/daily';
import type { Viewer } from './session';

type V = Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>;
/** Where a room's own days come from. The sample's days are never issued or scored. */
const OWN_SOURCES = new Set(['toast', 'manual']);

const ready = new WeakSet<object>();
const missing = (e: unknown): boolean => {
  for (let x = e as { code?: unknown; cause?: unknown } | null | undefined, i = 0; x && i < 4; x = x.cause as typeof x, i++) if (x.code === '42P01' || x.code === '42703') return true;
  return false;
};
/** Is the table in this database? False on a schema from before its migration: nothing is kept, as before. */
export async function issuedReady(db: Db): Promise<boolean> {
  if (ready.has(db)) return true;
  try {
    await db.select({ id: forecastIssues.id, at: forecastIssues.scoredAt }).from(forecastIssues).limit(1);
    ready.add(db);
    return true;
  } catch (e) {
    if (missing(e)) return false;
    throw e;
  }
}

export const SAID = {
  off: 'Issued forecasts are not kept in this database yet.',
  sample: 'Not kept for the sample group: a live record is a real restaurant’s own forecasts, scored against its own days.',
  none: 'No forecast has been issued for this room yet. One is kept each night once the room has days of its own.',
  ready: 'Forecasts as issued each night, scored against the days as they turned out.',
} as const;

const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

/**
 * The nightly pass for one group: score what can be scored, then keep tonight's forecast for each room.
 * Idempotent: a second run on the same local day writes nothing new (the unique key), and a score is only
 * rewritten when the room's data for that day says something else than it did.
 */
export async function keepForecasts(db: Db, orgId: string, { now = new Date(), fetchImpl }: { now?: Date; fetchImpl?: typeof fetch } = {}) {
  if (!(await issuedReady(db))) return { kept: false, why: SAID.off };
  const loaded = await loadDataset(db, orgId, null);
  if (!loaded) return { kept: false, why: 'No such group.' };
  if (loaded.org.sample) return { kept: false, why: SAID.sample };
  const v: V = { orgId, userId: '', role: 'owner', rooms: null };
  const out = { kept: true, rooms: 0, issued: 0, scored: 0, skipped: 0, failed: 0 };
  for (const roomId of Object.keys(loaded.ds.rooms)) {
    try {
      const parts = await forecastParts(db, v, roomId, { now, days: ISSUED.ahead, ...(fetchImpl ? { fetchImpl } : {}) });
      // The sample's days never stand in for a restaurant's own, and a room with no days has nothing to issue.
      if (parts.reply.sample || !OWN_SOURCES.has(parts.reply.source) || !parts.series) { out.skipped++; continue; }
      out.rooms++;
      const today = parts.local;
      const series = withManualDays(parts.series, parts.signals.days || []);
      const days = new Map<string, { covers?: number | null; net?: number | null }>(series.days.map((d: { iso: string; covers?: number | null; net?: number | null }) => [d.iso, d]));

      // A pulled day is whole only when it was pulled after it closed (4 am the next morning in the room's zone,
      // as on Daily): the sync pulls today too, so a row can hold part of a day. A typed day has no pull to read
      // and is taken as entered.
      const tz = parts.reply.tz;
      const pulls = await db.select({ day: posDays.day, fetchedAt: posDays.fetchedAt }).from(posDays)
        .where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, roomId), gte(posDays.day, addDays(today, -ISSUED.rescoreDays)), lt(posDays.day, today)));
      const part = new Set(pulls.filter((p) => p.fetchedAt < businessDayEnd(p.day, tz)).map((p) => p.day));

      // 1. Score: every issue for a day that is over and whole in the data, as far back as ISSUED.rescoreDays,
      // against the data as it stands. A day not whole yet waits: it is not scored, and a score it has stands.
      const due = await db.select().from(forecastIssues)
        .where(and(eq(forecastIssues.orgId, orgId), eq(forecastIssues.roomId, roomId), gte(forecastIssues.targetDay, addDays(today, -ISSUED.rescoreDays)), lt(forecastIssues.targetDay, today)));
      for (const row of due) {
        if (part.has(row.targetDay)) continue;
        const s = scoreIssue(row, days.get(row.targetDay));
        if (!s) continue;
        if (row.scoredAt && same(row.actualCovers, s.actualCovers) && same(row.actualNet, s.actualNet) && same(row.coversError, s.coversError) && same(row.netError, s.netError) && same(row.coversInside, s.coversInside) && same(row.netInside, s.netInside)) continue;
        await db.update(forecastIssues).set({ ...s, scoredAt: now }).where(eq(forecastIssues.id, row.id));
        out.scored++;
      }

      // 2. Issue: tonight's forecast for each day from today on, once; from tomorrow on when the room's day has
      // already started (a pass run late, or a room far east of the schedule). The forecast columns are never updated.
      const f = parts.made;
      if (!f.ready) continue;
      const inputsHash = inputsPrint({ series, signals: parts.signals, model: f.covers?.model ?? 'v1', days: ISSUED.ahead, prior: parts.prior, notes: parts.notes, cases: parts.cases });
      const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(now));
      const from = issuableToday(hour, series, today) ? today : addDays(today, 1);
      const rows = issuesOf(f).filter((r: { targetDay: string }) => r.targetDay >= from)
        .map((r: ReturnType<typeof issuesOf>[number]) => ({ ...r, orgId, roomId, issueDay: today, issuedAt: now, source: parts.reply.source, inputsHash }));
      if (!rows.length) continue;
      const made = await db.insert(forecastIssues).values(rows).onConflictDoNothing().returning({ id: forecastIssues.id });
      out.issued += made.length;
    } catch {
      // One room that cannot be read does not stop the others; the run is recorded as failed (never the error's text).
      out.failed++;
    }
  }
  return { ...out, ...(out.failed ? { ok: false } : {}) };
}

/**
 * The live record for the room a forecast was just read for (GET /api/forecast): counts, and accuracy only
 * from scored issues, beside the backtest and never mixed with it. The caller has already checked the room
 * is the viewer's (loadForecast refuses otherwise); the group is the viewer's own.
 */
export async function issuedFor(db: Db, v: Pick<Viewer, 'orgId' | 'rooms'>, reply: { roomId: string; today: string; sample: boolean; source: string }) {
  const none = { claim: null, floor: ISSUED.floor, horizons: null };
  if (reply.sample) return { status: 'sample' as const, ...none, say: SAID.sample };
  if (v.rooms && !v.rooms.includes(reply.roomId)) return { status: 'none' as const, ...none, say: SAID.none };
  if (!(await issuedReady(db))) return { status: 'off' as const, ...none, say: SAID.off };
  const t = forecastIssues;
  // The horizons the record reports, over the same year of days the forecast itself reads.
  const rows = await db.select({ targetDay: t.targetDay, issueDay: t.issueDay, horizon: t.horizon, special: t.special, covers: t.covers, coversCalibrated: t.coversCalibrated, net: t.net, netCalibrated: t.netCalibrated, actualCovers: t.actualCovers, actualNet: t.actualNet, coversInside: t.coversInside, netInside: t.netInside, scoredAt: t.scoredAt })
    .from(t).where(and(eq(t.orgId, v.orgId), eq(t.roomId, reply.roomId), inArray(t.horizon, [...ISSUED.horizons]), gte(t.targetDay, addDays(reply.today, -371))));
  const record = issuedRecord(rows, { today: reply.today });
  const dayAhead = record.horizons[1]?.covers;
  const say = record.status === 'ready' ? SAID.ready : record.status === 'none' ? SAID.none
    : `${dayAhead?.n ?? 0} of ${record.floor} scored days so far, a day ahead. No accuracy figure until then.`;
  return { ...record, say };
}
