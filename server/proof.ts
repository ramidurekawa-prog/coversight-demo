// Test windows: start one on a lever, record checkpoints as weeks of data land,
// close at day 28 with the platform's estimator (lib/data/pilot.js), and
// reverse a verified result if a guardrail breaks afterwards.
import { and, asc, eq, inArray } from 'drizzle-orm';

import { leverReport } from '../lib/data/levers.js';
import { deriveRoom } from '../lib/data/model.js';
import { guardrailCheck, guardsFor, windowState } from '../lib/data/pilot.js';
import { LEVER_METRIC, baselineOf, controlDeltaAt, controlSeries, dataDay, dataEnd, dueCheckpoints, weeklySeries } from '../lib/data/readers.js';
import type { Db } from './db/client';
import { auditLog, checkpoints, testWindows } from './db/schema';
import { loadDataset } from './dataset';
import { InputError } from './org';
import { notify } from './notify';

const WINDOW_DAYS = 28;
const EVERY = 7;
const STALE_DAYS = 9; // no new week of data for this long → the window waits
const GUARD = { avgCheck: { label: 'Average check', maxDropPct: 5 }, turn: { label: 'Turn time', maxRisePct: 15 } };

type Win = typeof testWindows.$inferSelect;
type Cp = typeof checkpoints.$inferSelect;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Room = any;

function centsPerUnit(metric: string, room: Room, lever: { weekly?: number; expectedUnits?: number | null } | undefined) {
  const wage = room.levers?.wage ?? 18;
  switch (metric) {
    case 'exceptionDollars': case 'dishMargin': case 'menuMargin': return 100;
    case 'otMinutes': return Math.round(((wage * 0.5) / 60) * 100);
    case 'idleServerHours': return Math.round(wage * 100);
    default: {
      const w = lever?.weekly, u = lever?.expectedUnits;
      return w && u ? Math.max(1, Math.round(Math.abs(w / u) * 100)) : 100;
    }
  }
}

const last = <T>(a: T[]) => a[a.length - 1];

/** Frozen at the start of a test. controlBase: the comparison's own baseline (null when the lever has no measured comparison, so the result is before/after). */
/* required / watched: the lever's guardrail list (LEVER_GUARDS), frozen with the test. Absent on a test started before the list existed: every guardrail is then required. */
type Guard = { avgCheckBase: number | null; turnBase: number | null; controlBase?: number | null; required?: string[]; watched?: string[] };
/**
 * How a group's data is read for proof. A real group reads only weeks and
 * lever data it supplied itself, with the days behind each week counted from
 * the source. The sample group's weeks are whole by construction (seven
 * services each) and it never bills.
 */
const readOpts = (sample: boolean) => ({ own: !sample });
const servicesOf = (sample: boolean, counted: number | null | undefined) => (sample ? 7 : Number.isFinite(counted) ? (counted as number) : 0);

/** The pilot-shaped object windowState() reads, from a window and its checkpoints. A week with no guardrail reading stays missing: never the baseline standing in. */
function pilotOf(w: Win, cps: Cp[], room: Room, sample: boolean) {
  const g = w.guard as Guard;
  const check = weeklySeries(room, 'avgCheck', readOpts(sample));
  const turn = weeklySeries(room, 'turnMinutes', readOpts(sample));
  const weekly = [0, 7, 14, 21, 28, 35].map((d) => {
    const end = new Date(Date.parse(`${w.startedAt}T00:00:00Z`) + d * 864e5).toISOString().slice(0, 10);
    const c = check.find((p) => p.weekEnd === end)?.value;
    const t = turn.find((p) => p.weekEnd === end)?.value;
    return { avgCheck: c ?? null, turn: t ?? null };
  });
  return {
    baseline: w.baseline, direction: w.direction, sign: w.direction === 'up' ? 1 : -1, centsPerUnitWeek: w.centsPerUnitWeek,
    windowDays: WINDOW_DAYS, checkpointEvery: EVERY,
    checkpoints: cps.map((c) => ({ day: c.day, observed: c.observed, controlDelta: c.controlDelta, services: c.services })),
    guardrails: { ...GUARD, avgCheckBase: g.avgCheckBase || null, turnBase: g.turnBase || null, required: g.required, watched: g.watched, weekly },
  };
}

export async function startWindow(db: Db, v: { orgId: string; userId: string | null; rooms: string[] | null }, { roomId, lever, dish }: { roomId: unknown; lever: unknown; dish?: unknown }) {
  if (typeof roomId !== 'string' || typeof lever !== 'string' || !(lever in LEVER_METRIC)) throw new InputError('roomId and a known lever are required');
  if (v.rooms && !v.rooms.includes(roomId)) throw new InputError('That room is not one of yours.');
  const loaded = await loadDataset(db, v.orgId);
  const room = loaded?.ds.rooms[roomId];
  if (!room) throw new InputError(`no room '${roomId}' in this org`);
  const spec = LEVER_METRIC[lever as keyof typeof LEVER_METRIC];
  const open = await db.select({ id: testWindows.id }).from(testWindows)
    .where(and(eq(testWindows.orgId, v.orgId), eq(testWindows.roomId, roomId), eq(testWindows.lever, lever), inArray(testWindows.status, ['running', 'waiting'])));
  if (open.length) throw new InputError('A test on this lever is already running in this room.');
  let dishKey: string | null = null;
  if (spec.metric === 'dishMargin') {
    dishKey = typeof dish === 'string' ? dish : null;
    if (!dishKey || !room.menu.some((m: { key: string }) => m.key === dishKey) || !room.levers?.priceHistory?.[dishKey]) throw new InputError('Pick a dish with price history to test.');
  }
  const sample = !!loaded!.org.sample;
  const series = weeklySeries(room, spec.metric, { dish: dishKey ?? undefined, ...readOpts(sample) });
  const startedAt = dataEnd(room);
  const baseline = baselineOf(series, startedAt);
  if (baseline == null || series.filter((p) => p.weekEnd <= startedAt).length < 2) {
    throw new InputError(sample ? 'Not enough weeks of data on this lever to set a baseline (needs 2+).' : 'This lever needs at least 2 weeks of this room\u2019s own data before a test can start. Add it on the Data page.');
  }
  // A zero baseline can't carry a percentage move: nothing to measure against.
  if (baseline === 0) throw new InputError('This lever reads zero here, so there is nothing for a test to measure against.');
  const d = deriveRoom(loaded!.ds, roomId);
  const l = leverReport(room, d).find((x: { key: string }) => x.key === lever);
  // A guardrail with no baseline stays unknown (null): the window then waits for readings rather than passing unchecked.
  const check = baselineOf(weeklySeries(room, 'avgCheck', readOpts(sample)), startedAt) || null;
  const turn = baselineOf(weeklySeries(room, 'turnMinutes', readOpts(sample)), startedAt) || null;
  // The comparison's baseline, frozen with the test's own (same weeks, same rule: 2 or more). None, and the result will be before/after.
  const control = controlSeries(room, spec.metric, { dish: dishKey ?? undefined, ...readOpts(sample) });
  const controlBase = control.filter((p: { weekEnd: string }) => p.weekEnd <= startedAt).length >= 2 ? baselineOf(control, startedAt) || null : null;
  const title = `${l?.name ?? lever}: ${spec.metric === 'dishMargin' ? room.menu.find((m: { key: string }) => m.key === dishKey).name : l?.scope ?? room.profile.short}`;
  const [row] = await db.insert(testWindows).values({
    orgId: v.orgId, roomId, lever, metric: spec.metric, dish: dishKey, title, direction: spec.direction, baseline,
    centsPerUnitWeek: centsPerUnit(spec.metric, room, l), startedAt, guard: { avgCheckBase: check, turnBase: turn, controlBase, ...guardsFor(lever) }, userId: v.userId,
  }).returning();
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'window.started', detail: { id: row!.id, roomId, lever, baseline, startedAt } });
  return row!;
}

export async function stopWindow(db: Db, v: { orgId: string; userId: string; rooms: string[] | null }, id: string) {
  const [w] = await db.select().from(testWindows).where(and(eq(testWindows.orgId, v.orgId), eq(testWindows.id, id)));
  if (!w) throw new InputError('no such test');
  if (v.rooms && !v.rooms.includes(w.roomId)) throw new InputError('That room is not one of yours.');
  if (!['running', 'waiting'].includes(w.status)) throw new InputError('Only a running test can be stopped.');
  // Only a window still open stops, so a stop racing the proof loop's close can't overwrite a verdict.
  const [stopped] = await db.update(testWindows).set({ status: 'stopped', bookedCents: 0, closedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(testWindows.orgId, v.orgId), eq(testWindows.id, id), inArray(testWindows.status, ['running', 'waiting']))).returning({ id: testWindows.id });
  if (!stopped) throw new InputError('This test already closed.');
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'window.stopped', detail: { id } });
}

/** Every window in the org with its live state; `now` decides whether data is stale. */
export async function listWindows(db: Db, orgId: string, roomScope: string[] | null = null, now = new Date()) {
  const loaded = await loadDataset(db, orgId);
  if (!loaded) return [];
  const ws = await db.select().from(testWindows).where(eq(testWindows.orgId, orgId)).orderBy(asc(testWindows.createdAt));
  const ids = ws.map((w) => w.id);
  const cps = ids.length ? await db.select().from(checkpoints).where(inArray(checkpoints.windowId, ids)).orderBy(asc(checkpoints.day)) : [];
  return ws.filter((w) => !roomScope || roomScope.includes(w.roomId)).map((w) => {
    const room = loaded.ds.rooms[w.roomId];
    const mine = cps.filter((c) => c.windowId === w.id);
    const series = room ? weeklySeries(room, w.metric, { dish: w.dish ?? undefined, ...readOpts(!!loaded.org.sample) }) : [];
    return { ...w, checkpoints: mine, series: series.slice(-12), staleDays: room ? Math.round((now.getTime() - Date.parse(`${dataEnd(room)}T23:59:59Z`)) / 864e5) : null, unit: LEVER_METRIC[w.lever as keyof typeof LEVER_METRIC]?.unit };
  });
}

/** Daily proof loop for one org: record due checkpoints, update every open window. */
export async function runProofLoop(db: Db, orgId: string, now = new Date()) {
  const loaded = await loadDataset(db, orgId);
  if (!loaded) return { windows: 0 };
  const sample = !!loaded.org.sample;
  const ws = await db.select().from(testWindows).where(and(eq(testWindows.orgId, orgId), inArray(testWindows.status, ['running', 'waiting'])));
  let recorded = 0;
  const closed: string[] = [];
  for (const w of ws) {
    const room = loaded.ds.rooms[w.roomId];
    if (!room) continue;
    const series = weeklySeries(room, w.metric, { dish: w.dish ?? undefined, ...readOpts(sample) });
    const controlBase = (w.guard as Guard).controlBase ?? null;
    const control = controlBase ? controlSeries(room, w.metric, { dish: w.dish ?? undefined, ...readOpts(sample) }) : [];
    for (const c of dueCheckpoints(series, w.startedAt, WINDOW_DAYS, EVERY)) {
      // Services are the days with data the source counted for that week; a week nobody counted is 0, never assumed full.
      // The comparison's move by this week, against the baseline frozen when the test started. Null when the lever has none: the result is then before/after.
      const controlDelta = controlBase ? controlDeltaAt(control, c.weekEnd, w.baseline, controlBase) : null;
      const res = await db.insert(checkpoints).values({ windowId: w.id, day: c.day, weekEnd: c.weekEnd, observed: c.observed, controlDelta, services: servicesOf(sample, c.services) }).onConflictDoNothing().returning({ id: checkpoints.id });
      recorded += res.length;
    }
    const cps = await db.select().from(checkpoints).where(eq(checkpoints.windowId, w.id)).orderBy(asc(checkpoints.day));
    const day = Math.min(WINDOW_DAYS, dataDay(room, w.startedAt));
    const stale = (now.getTime() - Date.parse(`${dataEnd(room)}T23:59:59Z`)) / 864e5 > STALE_DAYS;
    // With a comparison reading at every checkpoint the result is difference-in-differences; one missing and it is before/after (lib/data/pilot.js).
    const st = windowState(pilotOf(w, cps, room, sample), { day, controls: true, feedFailing: stale && day < WINDOW_DAYS });
    const isClosed = st.status === 'verified' || st.status === 'rejected';
    // Compare-and-set on the status this run read: two runs (or a run and a Stop) can't both close it, and only the one that did tells anyone.
    const [moved] = await db.update(testWindows).set({
      status: st.status as Win['status'], day, bookedCents: st.bookedCents, lowCents: st.effect.lowCents, pointCents: st.effect.pointCents, method: st.effect.method,
      verdict: st.verdict, verdictReason: st.reason,
      updatedAt: new Date(), ...(isClosed ? { closedAt: new Date() } : {}),
    }).where(and(eq(testWindows.orgId, orgId), eq(testWindows.id, w.id), eq(testWindows.status, w.status))).returning({ id: testWindows.id });
    if (!moved) continue;
    if (isClosed) {
      closed.push(w.id);
      await db.insert(auditLog).values({ orgId, userId: null, action: `window.${st.status}`, detail: { id: w.id, verdict: st.verdict, bookedCents: st.bookedCents, lowCents: st.effect.lowCents, pointCents: st.effect.pointCents, method: st.effect.method, n: st.effect.n, baseline: w.baseline, checkpoints: cps.map((c) => ({ day: c.day, weekEnd: c.weekEnd, observed: c.observed, services: c.services })), gates: st.gates.map((g: { key: string; ok: boolean }) => ({ key: g.key, ok: g.ok })) } });
      const dollars = `$${Math.round(st.bookedCents / 100).toLocaleString('en-US')}`;
      const notProven = st.verdict === 'inconclusive'
        ? 'The 28-day test closed, but the measured range includes zero, so the result is inconclusive. Nothing is booked. You can keep the change or undo it.'
        : st.verdict === 'guardrail_failed'
          ? 'The 28-day test closed with a guardrail outside its limit. Nothing is booked. Consider undoing the change.'
          : 'The 28-day test closed without a move big and steady enough to count. Nothing is booked. You can keep the change or undo it.';
      await notify(db, {
        orgId, roomId: w.roomId, kind: `window.${st.status}`, severity: st.status === 'verified' ? 'good' : 'warn', link: '/windows/', dedupe: `window.${st.status}:${w.id}`,
        title: st.status === 'verified' ? `Verified: ${w.title}, ${dollars} a week` : st.verdict === 'inconclusive' ? `Inconclusive: ${w.title}` : `Not proven: ${w.title}`,
        body: st.status === 'verified'
          ? `The 28-day test closed. Coversight books ${dollars} a week, the cautious end of what the data shows, and keeps checking the guardrails every week.`
          : notProven,
      });
    } else if (st.status === 'waiting' && w.status !== 'waiting') {
      const noData = stale && day < WINDOW_DAYS;
      await notify(db, {
        orgId, roomId: w.roomId, kind: 'window.waiting', severity: 'warn', link: '/inputs/', dedupe: `window.waiting:${w.id}:${dataEnd(room)}`,
        title: noData ? `Test paused: no new data since ${dataEnd(room)}` : `Test waiting: ${w.title}`,
        body: noData
          ? `${w.title} needs the next week of data to keep measuring. Add it on the Data page; the test picks up where it left off.`
          : `${st.reason ?? 'A reading the test needs is missing.'} Nothing is booked until it is in. Add it on the Data page.`,
      });
    }
  }
  return { windows: ws.length, recorded, closed };
}

/** Weekly reverification: a verified result whose guardrail has since broken is reversed. A guardrail with no reading is flagged, never passed and never called a breach. */
export async function runReverify(db: Db, orgId: string) {
  const loaded = await loadDataset(db, orgId);
  if (!loaded) return { checked: 0, reversed: [], unchecked: [] };
  const sample = !!loaded.org.sample;
  const ws = await db.select().from(testWindows).where(and(eq(testWindows.orgId, orgId), eq(testWindows.status, 'verified')));
  const reversed: string[] = [];
  const unchecked: string[] = [];
  for (const w of ws) {
    const room = loaded.ds.rooms[w.roomId];
    if (!room) continue;
    const g = w.guard as Guard;
    // Only readings from after the window closed count as a re-check.
    const closeDay = new Date(Date.parse(`${w.startedAt}T00:00:00Z`) + WINDOW_DAYS * 864e5).toISOString().slice(0, 10);
    const latest = (metric: string) => { const p = last(weeklySeries(room, metric, readOpts(sample))); return p && p.weekEnd >= closeDay ? p.value : null; };
    const pilot = { guardrails: { ...GUARD, avgCheckBase: g.avgCheckBase || null, turnBase: g.turnBase || null, required: g.required, watched: g.watched, weekly: [{ avgCheck: latest('avgCheck'), turn: latest('turnMinutes') }] } };
    const res = guardrailCheck(pilot, 0, false);
    if (res.breached) {
      const bad = res.rows.filter((r) => !r.ok && !r.missing).map((r) => ({ label: String(r.label), pct: r.pct ?? 0 }));
      const [moved] = await db.update(testWindows).set({ status: 'reversed', bookedCents: 0, reversedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(testWindows.orgId, orgId), eq(testWindows.id, w.id), eq(testWindows.status, 'verified'))).returning({ id: testWindows.id });
      if (!moved) continue;
      reversed.push(w.id);
      await notify(db, {
        orgId, roomId: w.roomId, kind: 'window.reversed', severity: 'warn', link: '/windows/', dedupe: `window.reversed:${w.id}`,
        title: `Reversed: ${w.title}`,
        body: `A guardrail broke after this result was verified (${bad.map((r: { label: string; pct: number }) => `${r.label} ${r.pct.toFixed(1)}%`).join(', ')}). It no longer books savings. Consider undoing the change.`,
      });
      await db.insert(auditLog).values({ orgId, userId: null, action: 'window.reversed', detail: { id: w.id, rows: bad } });
    } else if (res.missing) {
      unchecked.push(w.id);
      const what = res.rows.filter((r) => r.required && r.missing).map((r) => String(r.label).toLowerCase()).join(' and ');
      await notify(db, {
        orgId, roomId: w.roomId, kind: 'window.unchecked', severity: 'warn', link: '/inputs/', dedupe: `window.unchecked:${w.id}:${dataEnd(room)}`,
        title: `Couldn\u2019t re-check: ${w.title}`,
        body: `This week\u2019s guardrail check has no reading for ${what}. The result stands for now, and it needs that data to stay verified. Add it on the Data page.`,
      });
    }
  }
  return { checked: ws.length, reversed, unchecked };
}
