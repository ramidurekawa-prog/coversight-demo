// The brain reads the detailed rows (docs/STORAGE.md, docs/BRAIN.md "The
// detailed rows"). Per real room: the last DETAIL_DAYS business days of
// checks and shifts at their latest revision, the supplier invoice lines and
// the current count lines, the group's own rows only (org-filtered like
// storage-reads.ts), read through lib/data/detail.js.
//
// What it is for: Mise's nightly pass and Sous's facts. It never changes a
// page figure, a forecast or a task's status (the browser has no detailed
// rows, so the server may not compute a figure differently from it): it adds
// a score by service and hour, evidence that a staffing change was made, and
// data checks. A sample group never reads storage, and a room with no stored
// rows gets null, so its facts, hashes and moves stay byte-for-byte the same.
import { and, desc, eq, gte, lte, sql } from 'drizzle-orm';

import {
  checksFact, countGaps, detailChecks, detailFact, hourActuals, priceMoves, scheduledVsWorked, scoreFact, serviceActuals, serviceScore, staffingChecks, staffingFact,
} from '../lib/data/detail.js';
import { addDays } from '../lib/data/forecast/calendar.js';
import { DEFAULT_TZ, localDay } from '../lib/data/page/today.js';
import type { Db } from './db/client';
import { snapshots, stdChecks, stdCountLines, stdDays, stdInvoiceLines, stdShifts } from './db/schema';

/** Business days of checks and shifts read back: enough for lunch and dinner to be scored from SCORE_MIN nights each. */
export const DETAIL_DAYS = 91;
/** Days of supplier invoice lines read back (storage-reads.ts READ_WINDOW.prices). */
export const DETAIL_PRICE_DAYS = 180;

type Fact = { id: string; topic: string; label: string; text: string; say?: string; todo?: string; claim?: string };
const SCHEDULE = ':schedule';

/**
 * The detail for one room, or null when it has no stored rows at all. Per
 * business day one POS source is read (the one with the most checks at its
 * latest revision; ties by name), so a day sent by two lanes is never counted
 * twice, and one schedule source (`…:schedule`, first by name).
 */
export async function loadDetail(db: Db, orgId: string, roomId: string, { now = new Date(), tz = DEFAULT_TZ, days = DETAIL_DAYS }: { now?: Date; tz?: string; days?: number } = {}) {
  const to = localDay(now, tz);
  const from = addDays(to, -days);
  const revs = await db.select({ source: stdDays.source, day: stdDays.day, revision: stdDays.revision, totals: stdDays.totals, gaps: stdDays.gaps, builtAt: stdDays.builtAt })
    .from(stdDays).where(and(eq(stdDays.orgId, orgId), eq(stdDays.roomId, roomId), gte(stdDays.day, from), lte(stdDays.day, to)))
    .orderBy(stdDays.day, stdDays.source, desc(stdDays.revision));
  // The latest revision of each source and day (rows come newest revision first).
  const latest = new Map<string, (typeof revs)[number]>();
  for (const r of revs) if (!latest.has(`${r.source}|${r.day}`)) latest.set(`${r.source}|${r.day}`, r);
  const pos = new Map<string, (typeof revs)[number]>(), sched = new Map<string, (typeof revs)[number]>();
  const checksOf = (r: (typeof revs)[number]) => Number((r.totals as { checks?: number } | null)?.checks ?? 0);
  for (const r of latest.values()) {
    if (r.source.endsWith(SCHEDULE)) {
      const had = sched.get(r.day);
      if (!had || r.source < had.source) sched.set(r.day, r);
    } else {
      const had = pos.get(r.day);
      if (!had || checksOf(r) > checksOf(had) || (checksOf(r) === checksOf(had) && r.source < had.source)) pos.set(r.day, r);
    }
  }
  const keep = new Map<string, number>([...pos.values(), ...sched.values()].map((r) => [`${r.source}|${r.day}`, r.revision]));
  // Only the kept (source, day, revision) rows come back from the database: an earlier revision of a re-sent day is
  // never fetched, and only the columns hourActuals() reads are selected.
  const chosen = [...pos.values(), ...sched.values()];
  const keptRows = <T extends typeof stdChecks | typeof stdShifts>(t: T) => and(
    eq(t.orgId, orgId), eq(t.roomId, roomId), gte(t.day, from), lte(t.day, to),
    sql`(${t.source}, ${t.day}, ${t.revision}) in (${sql.join(chosen.map((r) => sql`(${r.source}, ${r.day}, ${r.revision}::integer)`), sql`, `)})`,
  );

  const [checks, shifts, invoice, counts] = await Promise.all([
    chosen.length ? db.select({ openedAt: stdChecks.openedAt, guests: stdChecks.guests, netCents: stdChecks.netCents, voided: stdChecks.voided }).from(stdChecks).where(keptRows(stdChecks)) : Promise.resolve([]),
    chosen.length ? db.select({ source: stdShifts.source, day: stdShifts.day, kind: stdShifts.kind, role: stdShifts.role, startAt: stdShifts.startAt, endAt: stdShifts.endAt }).from(stdShifts).where(keptRows(stdShifts)) : Promise.resolve([]),
    db.select({ source: stdInvoiceLines.source, day: stdInvoiceLines.day, vendor: stdInvoiceLines.vendor, item: stdInvoiceLines.item, unit: stdInvoiceLines.unit, unitCents: stdInvoiceLines.unitCents, fingerprint: stdInvoiceLines.fingerprint })
      .from(stdInvoiceLines).where(and(eq(stdInvoiceLines.orgId, orgId), eq(stdInvoiceLines.roomId, roomId), gte(stdInvoiceLines.day, addDays(to, -DETAIL_PRICE_DAYS)), lte(stdInvoiceLines.day, to))),
    db.select({ day: stdCountLines.day, item: stdCountLines.item, unit: stdCountLines.unit, onHand: stdCountLines.onHand, expected: stdCountLines.expected, unitCents: stdCountLines.unitCents, current: stdCountLines.current })
      .from(stdCountLines).where(and(eq(stdCountLines.orgId, orgId), eq(stdCountLines.roomId, roomId), eq(stdCountLines.current, true))),
  ]);
  if (!keep.size && !invoice.length && !counts.length) return null;
  // Worked shifts from the day's POS source, scheduled ones from its schedule source: never the same kind twice.
  const posKey = new Set([...pos.values()].map((r) => `${r.source}|${r.day}`));
  const liveShifts = shifts.filter((s) => (s.kind === 'scheduled') === !posKey.has(`${s.source}|${s.day}`));
  const hours = hourActuals({ checks, shifts: liveShifts, tz });
  const services = serviceActuals(hours);
  // Every revision of the POS source read each day, for the day checks (first against latest).
  const posSource = new Map([...pos.values()].map((r) => [r.day, r.source]));
  const std = revs.filter((r) => posSource.get(r.day) === r.source).map((r) => ({ date: r.day, source: r.source, revision: r.revision, totals: r.totals, gaps: r.gaps, builtAt: r.builtAt.toISOString() }));
  return {
    from, to, tz, days: pos.size, scheduleDays: sched.size, std, hours, services,
    labor: scheduledVsWorked(hours), prices: priceMoves(invoice, { asOf: to }), counts: countGaps(counts),
    claim: 'Observed' as const,
  };
}
export type Detail = NonNullable<Awaited<ReturnType<typeof loadDetail>>>;

/** The score-by-service fact Mise kept on its last nightly pass (mise.state.detail), for Sous to read without re-running it. */
export async function keptScore(db: Db, orgId: string, roomId: string): Promise<Fact | null> {
  const [st] = await db.select({ data: snapshots.data }).from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, 'mise.state')));
  const f = (st?.data as { detail?: { score?: Fact | null } } | undefined)?.detail?.score;
  return f && typeof f === 'object' && f.id === 'forecast:services' && f.say ? f : null;
}

/**
 * What the brain reads from a room's detail, as facts. Empty for a sample
 * group and for a room with no stored rows (and no query is made for a
 * sample). `score`: run the by-service score (Mise's nightly pass; it re-runs
 * Covercast's day-before calls, so a page-open path passes false and reads
 * the kept one with keptScore()).
 */
export async function detailFacts(db: Db, o: {
  orgId: string; roomId: string; sample: boolean; room: { tz?: string } | undefined; now: Date; name?: string;
  tasks?: unknown[]; series?: unknown | (() => Promise<unknown>); cc?: any; signals?: unknown; score?: boolean;
}): Promise<{ detail: Detail | null; facts: Fact[]; score: Fact | null }> {
  const none = { detail: null, facts: [], score: null };
  if (o.sample) return none;
  const tz = o.room?.tz || DEFAULT_TZ;
  const detail = await loadDetail(db, o.orgId, o.roomId, { now: o.now, tz });
  if (!detail) return none;
  const blocked = Array.isArray(o.cc?.quality?.blocked) ? o.cc.quality.blocked as string[] : [];
  // The room's Covercast series, read only now that there is detail (a function is called once).
  const series = (typeof o.series === 'function' ? await (o.series as () => Promise<unknown>)().catch(() => null) : o.series) as { days?: unknown[]; source?: string } | null | undefined;
  // The sample's days never stand in for a restaurant's own.
  const own = series?.days?.length && series.source !== 'sample' ? series : null;
  const score = o.score && own
    ? scoreFact(serviceScore(own, { services: detail.services, hours: detail.hours, blocked, rate: o.cc?.rate ?? null, costs: o.cc?.costs?.shortHour > 0 ? o.cc.costs : null, signals: (o.signals && typeof o.signals === 'object' ? o.signals : {}) }), o.name ?? '') as Fact | null
    : null;
  const facts = [
    detailFact(detail.hours, detail.services),
    staffingFact(staffingChecks(o.tasks ?? [], detail.hours)),
    own ? checksFact(detailChecks(own, { std: detail.std, asOf: localDay(o.now, tz), blocked })) : null,
    score,
  ].filter(Boolean) as Fact[];
  return { detail, facts, score };
}
