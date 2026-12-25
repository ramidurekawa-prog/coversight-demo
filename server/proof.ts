// Test windows: start one on a lever, record checkpoints as weeks of data land,
// close at day 28 with the platform's estimator (lib/data/pilot.js), and
// reverse a verified result if a guardrail breaks afterwards.
import { dataRevisions } from './storage';
import { STD_VERSION } from '../lib/data/standard.js';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import { KIND_LABEL } from '../lib/data/apply.js';
import { SCHEMAS } from '../lib/data/ingest.js';
import { channelGap } from '../lib/data/channel-test.js';
import { stretchOf, stretchSay } from '../lib/data/hours-test.js';
import { ITEM_JOIN, itemsOf } from '../lib/data/supplier-test.js';
import { leverReport } from '../lib/data/levers.js';
import { billable } from '../lib/data/billing.js';
import { deriveRoom } from '../lib/data/model.js';
import { GUEST_CHECKED, GUEST_WATCH_WEEKS, SWITCHBACK_KEPT_KIND, SWITCHBACK_LEVERS, guestWatch, switchbackTests } from '../lib/data/switchback-room.js';
import { MIN_PAIRS, SWITCHBACK_VERSION } from '../lib/data/switchback.js';
import { avgCheckLimit, guardrailCheck, guardsFor, holdCheck, limitsFor, minServicesFor, windowState } from '../lib/data/pilot.js';
import { countOnce, COUNT_ONCE_VERSION } from '../lib/data/count-once.js';
import { BASKET_METRICS, COSTED_METRICS, plateCosts, LEVER_METRIC, baselineOf, controlDeltaAt, controlSeries, dataDay, dataEnd, dueCheckpoints, guestDeltaAt, guestFit, ownWage, servicePace, testBasket, weeklySeries } from '../lib/data/readers.js';
import type { Db } from './db/client';
import { actions, auditLog, checkpoints, orgs, snapshots, testWindows } from './db/schema';
import { loadDataset } from './dataset';
import { InputError } from './org';
import { notify } from './notify';
import { refuseInShadow } from './billing';
import { recordResult, replayVersions, resultVersions } from './results';
import { AuthError, can, ROOM_WRITE_REFUSAL } from './session';

const WINDOW_DAYS = 28;
const EVERY = 7;
const STALE_DAYS = 9; // no new week of data for this long → the window waits

type Win = typeof testWindows.$inferSelect;
type Cp = typeof checkpoints.$inferSelect;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Room = any;

/**
 * Cents a week for one unit of the metric. Overtime and server-hours are priced at the room's hourly pay: a real
 * group's own (its register's server pay for server-hours when the register gave pay rates, else ownWage), and null when it has none, so its test does not start on an assumed rate. The sample keeps its seed wage.
 */
function centsPerUnit(metric: string, room: Room, lever: { weekly?: number; expectedUnits?: number | null } | undefined, sample: boolean) {
  const wage: number | null = sample ? room.levers?.wage ?? 18 : ownWage(room);
  switch (metric) {
    case 'exceptionDollars': case 'dishMargin': case 'menuMargin': case 'supplierCost': case 'deliveryKept': case 'hoursKept': return 100;
    case 'otMinutes': return wage == null ? null : Math.round(((wage * 0.5) / 60) * 100);
    case 'idleServerHours': {
      // levers.serverWage is the room's own only when its register gave pay rates ('wage' in leversOwn); otherwise it is still the sample's.
      const servers = sample || (room.leversOwn || []).includes('wage') ? room.levers?.serverWage : null;
      const w = Number.isFinite(servers) && servers > 0 ? servers : wage;
      return w == null ? null : Math.round(w * 100);
    }
    default: {
      // A minute off a turn is worth money only through the guests it seats: with no price measured here, none is made up.
      const w = lever?.weekly, u = lever?.expectedUnits;
      return w && u ? Math.max(1, Math.round(Math.abs(w / u) * 100)) : sample ? 100 : null;
    }
  }
}

/** The register data (a key of room.leversOwn) each lever's report is sized and named from. */
const LEVER_DATA = { overtime: 'ot', labour: 'serviceHours', void_comp: 'voidWeeks', menu_margin: 'priceHistory', mix: 'priceHistory', turns: 'turns', delivery: 'channelWeeks', hours: 'seatings', supplier: 'invoices' } as const;

/**
 * What a real group's room is missing when a lever has too few weeks of its own: the figure, and where it goes. The
 * two Menu levers read each dish's price and plates sold by the week, which only the register's lane carries: no page takes them.
 */
const OWN_WEEKS_NEEDED = 'This lever needs at least 2 weeks of this room\u2019s own data before a test can start.';
function missingFigure(metric: string, room?: Room) {
  const column = (k: string) => (SCHEMAS.days.columns as { k: string; label: string }[]).find((c) => c.k === k)?.label ?? k;
  const byDay = (k: string) => `Enter \u201c${column(k)}\u201d for every day the room serves under ${KIND_LABEL.days} on the Data page.`;
  switch (metric) {
    case 'otMinutes': return byDay('overtime_minutes');
    case 'exceptionDollars': return byDay('voids_comps');
    case 'turnMinutes': return byDay('turn_minutes');
    case 'idleServerHours': return `Enter guests and servers for every hour of every day the room serves under ${KIND_LABEL.services} on the Data page, and those weeks\u2019 days under ${KIND_LABEL.days}.`;
    case 'dishMargin': case 'menuMargin': return 'It reads each dish\u2019s price and plates sold week by week, which today only a register connection supplies: nothing on the Data page takes them yet.';
    case 'supplierCost': return `Enter that item\u2019s invoices with their dates under ${KIND_LABEL.deliveries} or ${KIND_LABEL.invoices} on the Data page, at least two weeks of them.`;
    case 'deliveryKept': return channelGap(room, { own: true }) ?? 'It needs at least 10 delivery orders a week.';
    case 'hoursKept': return 'It reads when each table was seated, from Toast\u2019s order export with table names and guest counts, and a food cost for at least 90% of what the menu sells.';
    default: return 'Add it on the Data page.';
  }
}

const last = <T>(a: T[]) => a[a.length - 1];
const utcDayNum = (d: Date) => Math.floor(d.getTime() / 864e5);

/** Frozen at the start of a test. controlBase: the comparison's own baseline (null when the lever has no measured comparison, so the result is before/after). */
/* required / watched: the lever's guardrail list (LEVER_GUARDS), frozen with the test. Absent on a test started before the list existed: every guardrail is then required. */
/* pace: for server-hours above need, the guests a server-hour the baseline was read at, frozen with it. Every later read of the test's weeks uses it (seriesOpts). */
/* guests: the guest comparison (lib/data/readers.js guestFit), frozen with the test when the lever has no matched comparison. */
/* switchback / closeDay: an alternating-day result booked as a window (bookSwitchbacks): its plan's id, and the day after its last planned day. */
type GuestFit = NonNullable<ReturnType<typeof guestFit>>;
/* basket: for BASKET_METRICS, the item and usual amount, or the apps' fees and food costs, frozen with the baseline (readers.js testBasket). */
/* costs: for the margin metrics, the plate costs the baseline was read at (readers.js plateCosts); absent on a test started before they were kept. */
type Guard = { basket?: unknown; costs?: Record<string, number>; accrualPauses?: { from: number; to: number | null; why?: 'slipped' | 'guests' }[]; avgCheckBase: number | null; avgDropPct?: number; turnBase: number | null; controlBase?: number | null; guests?: GuestFit | null; required?: string[]; watched?: string[]; minServices?: number; pace?: number | null; switchback?: string; closeDay?: string };

/**
 * The comparison's move at each checkpoint week of a window: the matched comparison's (a repriced dish against the rest
 * of the menu) when it has one, else the guests who came (guestFit, frozen at the start), else none (before/after).
 */
function comparisonFor(w: Pick<Win, 'metric' | 'guard' | 'dish' | 'baseline' | 'direction'>, room: Room, sample: boolean): (weekEnd: string) => number | null {
  const g = w.guard as Guard;
  if (g.controlBase) {
    const control = controlSeries(room, w.metric, seriesOpts(w, !sample));
    return (weekEnd) => controlDeltaAt(control, weekEnd, w.baseline, g.controlBase);
  }
  if (g.guests) {
    // Guests, or orders where the fit was made on orders (a counter that never counts guests).
    const covers = weeklySeries(room, g.guests.by ?? 'covers', readOpts(sample));
    return (weekEnd) => guestDeltaAt(g.guests!, covers, weekEnd, w.direction as 'up' | 'down');
  }
  return () => null;
}
/**
 * How a group's data is read for proof. A real group reads only weeks and
 * lever data it supplied itself, with the days behind each week counted from
 * the source. The sample group's weeks are whole by construction (seven
 * services each) and it never bills.
 */
const readOpts = (sample: boolean) => ({ own: !sample });
/** The metric whose weeks are worked out at a pace (servers the hour's guests needed), which moves as hours are added unless it is frozen. */
const PACED = 'idleServerHours';
/**
 * How a test's own weeks are read, at every checkpoint, at the close and beside the test: as its baseline was. For
 * server-hours above need that is the pace frozen at the start, so a week reads lower only when its server-hours or
 * guests changed, never because the pace was measured again on later hours. A test with no frozen pace (started
 * before the pace was kept) has no reading: it waits and books nothing.
 */
const frozenPace = (w: Pick<Win, 'metric' | 'guard'>) => { const p = (w.guard as Guard | null)?.pace; return typeof p === 'number' && Number.isFinite(p) && p > 0 ? p : null; };
const seriesOpts = (w: Pick<Win, 'metric' | 'guard' | 'dish'>, own: boolean) => ({ dish: w.dish ?? undefined, own, ...(w.metric === PACED ? { pace: frozenPace(w) } : {}), ...(BASKET_METRICS.includes(w.metric) ? { basket: (w.guard as Guard | null)?.basket ?? null } : {}), ...(COSTED_METRICS.includes(w.metric) && (w.guard as Guard | null)?.costs ? { costs: (w.guard as Guard).costs } : {}) });
const NO_PACE_WHY = 'This test was started before the pace its hours are read at was kept with its baseline, so its weeks cannot be read the way its baseline was.';
const NO_PACE = `${NO_PACE_WHY} Stop it and start it again.`;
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
    windowDays: WINDOW_DAYS, checkpointEvery: EVERY, minServices: g.minServices, comparison: g.controlBase ? 'matched' : g.guests ? 'guests' : undefined,
    checkpoints: cps.map((c) => ({ day: c.day, observed: c.observed, controlDelta: c.controlDelta, services: c.services })),
    guardrails: { ...limitsFor(g), avgCheckBase: g.avgCheckBase || null, turnBase: g.turnBase || null, required: g.required, watched: g.watched, weekly },
  };
}

/**
 * Who may start or stop a test: a role with `room.write`. `role` is the person's; it is left out only by
 * the system's own start (a verified price change opens its test, server/tasks.ts verifyTasks) and never by a route.
 */
type Actor = { orgId: string; rooms: string[] | null; role?: string | null };
const mayRunTests = (v: Actor) => { if (v.role !== undefined && !can(v.role, 'room.write')) throw new AuthError(403, ROOM_WRITE_REFUSAL); };


/** The version of the proof arithmetic a closed window records with its data revisions (lib/data/pilot.js over the standard rows). */
export const PROOF_CALC_VERSION = `pilot-1/${STD_VERSION}`;
/** How far before a test's start its baseline reads, for the revisions it records. */
const BASELINE_LOOKBACK_DAYS = 56;
const shiftDay = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

export async function startWindow(db: Db, v: Actor & { userId: string | null }, { roomId, lever, dish }: { roomId: unknown; lever: unknown; dish?: unknown }) {
  mayRunTests(v);
  if (typeof roomId !== 'string' || typeof lever !== 'string' || !(lever in LEVER_METRIC)) throw new InputError('roomId and a known lever are required');
  if (v.rooms && !v.rooms.includes(roomId)) throw new InputError('That room is not one of yours.');
  const loaded = await loadDataset(db, v.orgId);
  const room = loaded?.ds.rooms[roomId];
  if (!room) throw new InputError(`no room '${roomId}' in this org`);
  const spec = LEVER_METRIC[lever as keyof typeof LEVER_METRIC];
  const open = await db.select({ id: testWindows.id }).from(testWindows)
    .where(and(eq(testWindows.orgId, v.orgId), eq(testWindows.roomId, roomId), eq(testWindows.lever, lever), inArray(testWindows.status, ['running', 'waiting'])));
  if (open.length) throw new InputError('A test on this lever is already running in this room.');
  // The free shadow month only predicts: no test starts in it (lib/data/billing.js SHADOW_DAYS).
  await refuseInShadow(db, v.orgId);
  const sample = !!loaded!.org.sample;
  // A real group with no price history of its own cannot be measured on a Menu lever: say so before asking for a dish.
  if (!sample && (spec.metric === 'dishMargin' || spec.metric === 'menuMargin') && !(room.leversOwn || []).includes('priceHistory')) throw new InputError(`${OWN_WEEKS_NEEDED} ${missingFigure(spec.metric)}`);
  let dishKey: string | null = null;
  if (spec.metric === 'dishMargin') {
    dishKey = typeof dish === 'string' ? dish : null;
    if (!dishKey || !room.menu.some((m: { key: string }) => m.key === dishKey) || !room.levers?.priceHistory?.[dishKey]) throw new InputError('Pick a dish with price history to test.');
  }
  // A supplier price is one item's; what it usually costs, and delivery's fees and food costs, are frozen with the baseline.
  if (spec.metric === 'supplierCost') {
    dishKey = typeof dish === 'string' && dish.trim() ? itemsOf(dish).join(ITEM_JOIN).slice(0, 320) : null;
    if (!dishKey) throw new InputError('Pick the item whose price changed.');
  }
  if (spec.metric === 'hoursKept') {
    dishKey = stretchOf(dish) ? String(dish) : null;
    if (!dishKey) throw new InputError('Start this test from the hours it is about, on Tests running or the plan.');
  }
  const basket = BASKET_METRICS.includes(spec.metric) ? testBasket(room, spec.metric, { dish: dishKey ?? undefined, ...readOpts(sample) }) : undefined;
  const costs = COSTED_METRICS.includes(spec.metric) ? plateCosts(room) : undefined;
  if (costs && dishKey && costs[dishKey] == null) throw new InputError('This dish has no plate cost yet, so there is no margin to test. Add what it costs to make on Data first.');
  const held = { ...(basket === undefined ? {} : { basket }), ...(costs ? { costs } : {}) };
  // Server-hours above need: the pace the baseline is read at, kept with it in the guard. Null (too few busy hours) is no reading, refused below.
  const pace = spec.metric === PACED ? servicePace(room, readOpts(sample)) : undefined;
  const series = weeklySeries(room, spec.metric, { dish: dishKey ?? undefined, ...readOpts(sample), ...held, ...(pace === undefined ? {} : { pace }) });
  const startedAt = dataEnd(room);
  const baseline = baselineOf(series, startedAt);
  if (baseline == null || series.filter((p) => p.weekEnd <= startedAt).length < 2) {
    throw new InputError(sample ? 'Not enough weeks of data on this lever to set a baseline (needs 2+).' : `${OWN_WEEKS_NEEDED} ${missingFigure(spec.metric, room)}`);
  }
  // A zero baseline can't carry a percentage move: nothing to measure against.
  if (baseline === 0) throw new InputError('This lever reads zero here, so there is nothing for a test to measure against.');
  const d = deriveRoom(loaded!.ds, roomId);
  const l = leverReport(room, d).find((x: { key: string }) => x.key === lever);
  // A guardrail with no baseline stays unknown (null): the window then waits for readings rather than passing unchecked.
  const checks = weeklySeries(room, 'avgCheck', readOpts(sample));
  const check = baselineOf(checks, startedAt) || null;
  const turn = baselineOf(weeklySeries(room, 'turnMinutes', readOpts(sample)), startedAt) || null;
  // The comparison's baseline, frozen with the test's own (same weeks, same rule: 2 or more). None, and the result will be before/after.
  const control = controlSeries(room, spec.metric, { dish: dishKey ?? undefined, ...readOpts(sample), ...held });
  const controlBase = control.filter((p: { weekEnd: string }) => p.weekEnd <= startedAt).length >= 2 ? baselineOf(control, startedAt) || null : null;
  // No matched comparison: the guests who came are the comparison, fitted on the room's own weeks before today and frozen here.
  // Too few weeks to fit (fewer than 8 with guests), and the result is before/after: shown, never billed.
  const guests = controlBase ? null : guestFit(room, spec.metric, startedAt, { ...readOpts(sample), ...(pace === undefined ? {} : { pace }) });
  const cents = centsPerUnit(spec.metric, room, l, sample);
  if (cents == null && spec.metric === 'turnMinutes') throw new InputError('A faster table earns money only when it seats more guests, so test the sales of those hours instead: pick Table sales on Tests running.');
  if (cents == null) throw new InputError('This test is put in dollars with this room\u2019s hourly pay, and the room has none yet. Enter labor cost and labor hours for its days on the Data page, then start the test.');
  // The lever report names a lever from levers.* (a role, a weekday). In a real group that is the room's own only when its
  // register supplied it; otherwise it is what the sample's report found, and the test is named for what it measures and the room.
  const named = sample || (room.leversOwn || []).includes(LEVER_DATA[lever as keyof typeof LEVER_DATA]) ? l : undefined;
  const title = spec.metric === 'supplierCost' ? `Supplier price: ${dishKey}` : spec.metric === 'hoursKept' ? `Table sales: ${stretchSay(dishKey)}` : spec.metric === 'deliveryKept' ? 'Delivery prices: what the apps\u2019 orders leave you' : `${named?.name ?? (sample ? lever : spec.label)}: ${spec.metric === 'dishMargin' ? room.menu.find((m: { key: string }) => m.key === dishKey).name : named?.scope ?? room.profile.short}`;
  const [row] = await db.insert(testWindows).values({
    orgId: v.orgId, roomId, lever, metric: spec.metric, dish: dishKey, title, direction: spec.direction, baseline,
    centsPerUnitWeek: cents, startedAt, guard: { avgCheckBase: check, turnBase: turn, ...(sample ? {} : { avgDropPct: avgCheckLimit(checks, startedAt) }), controlBase, guests, ...guardsFor(lever), minServices: spec.metric === 'supplierCost' ? 1 : minServicesFor(room.profile?.openDays), ...held, ...(pace == null ? {} : { pace }) }, userId: v.userId,
  }).returning();
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'window.started', detail: { id: row!.id, roomId, lever, baseline, startedAt, comparison: controlBase ? 'matched' : guests ? 'guests' : 'none' } });
  return row!;
}

export async function stopWindow(db: Db, v: Actor & { userId: string }, id: string) {
  mayRunTests(v);
  const [w] = await db.select().from(testWindows).where(and(eq(testWindows.orgId, v.orgId), eq(testWindows.id, id)));
  if (!w) throw new InputError('no such test');
  if (v.rooms && !v.rooms.includes(w.roomId)) throw new InputError('That room is not one of yours.');
  if (!['running', 'waiting'].includes(w.status)) throw new InputError('Only a running test can be stopped.');
  // Only a window still open stops, so a stop racing the proof loop's close can't overwrite a verdict.
  const [stopped] = await db.update(testWindows).set({ status: 'stopped', bookedCents: 0, closedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(testWindows.orgId, v.orgId), eq(testWindows.id, id), inArray(testWindows.status, ['running', 'waiting']))).returning({ id: testWindows.id });
  if (!stopped) throw new InputError('This test already closed.');
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'window.stopped', detail: { id, roomId: w.roomId } });
}

/** What a browser is given of a test's guard: all but the frozen basket and plate costs (supplier prices, food costs and app fees), which no page reads. */
const shownGuard = (guard: unknown) => { const { basket: _basket, costs: _costs, ...rest } = (guard ?? {}) as Guard; return rest; };

/**
 * Every window in the org with its live state; `now` decides whether data is stale. The frozen basket is left
 * out unless asked for (`basket`: the agents' store, which reads the later weeks against it).
 */
export async function listWindows(db: Db, orgId: string, roomScope: string[] | null = null, now = new Date(), { basket = false }: { basket?: boolean } = {}) {
  const loaded = await loadDataset(db, orgId);
  if (!loaded) return [];
  const ws = await db.select().from(testWindows).where(eq(testWindows.orgId, orgId)).orderBy(asc(testWindows.createdAt));
  const ids = ws.map((w) => w.id);
  const cps = ids.length ? await db.select().from(checkpoints).where(inArray(checkpoints.windowId, ids)).orderBy(asc(checkpoints.day)) : [];
  const versions = await resultVersions(db, orgId, ids);
  // Each locked version run again on its own inputs: does it land on what it stored (B5.1)?
  const replays = await replayVersions(db, orgId, ids);
  return ws.filter((w) => !roomScope || roomScope.includes(w.roomId)).map((w) => {
    const room = loaded.ds.rooms[w.roomId];
    const mine = cps.filter((c) => c.windowId === w.id);
    const series = room ? weeklySeries(room, w.metric, seriesOpts(w, !loaded.org.sample)) : [];
    return { ...w, ...(basket ? {} : { guard: shownGuard(w.guard) }), checkpoints: mine, versions: versions.filter((x) => x.windowId === w.id).map((x) => ({ ...x, replay: replays.get(`${x.windowId}:${x.version}`)?.state ?? null })), series: series.slice(-12), staleDays: room ? Math.round((now.getTime() - Date.parse(`${dataEnd(room)}T23:59:59Z`)) / 864e5) : null, unit: LEVER_METRIC[w.lever as keyof typeof LEVER_METRIC]?.unit };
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
    const series = weeklySeries(room, w.metric, seriesOpts(w, !sample));
    const unread = w.metric === PACED && frozenPace(w) == null;
    const compare = comparisonFor(w, room, sample);
    for (const c of dueCheckpoints(series, w.startedAt, WINDOW_DAYS, EVERY)) {
      // Services are the days with data the source counted for that week; a week nobody counted is 0, never assumed full.
      // The comparison's move by this week, against what was frozen when the test started. Null when the lever has none: the result is then before/after.
      const controlDelta = compare(c.weekEnd);
      const res = await db.insert(checkpoints).values({ windowId: w.id, day: c.day, weekEnd: c.weekEnd, observed: c.observed, controlDelta, services: servicesOf(sample, c.services) }).onConflictDoNothing().returning({ id: checkpoints.id });
      recorded += res.length;
    }
    const cps = await db.select().from(checkpoints).where(eq(checkpoints.windowId, w.id)).orderBy(asc(checkpoints.day));
    const day = Math.min(WINDOW_DAYS, dataDay(room, w.startedAt));
    const stale = (now.getTime() - Date.parse(`${dataEnd(room)}T23:59:59Z`)) / 864e5 > STALE_DAYS;
    // With a comparison reading at every checkpoint the result is difference-in-differences; one missing and it is before/after (lib/data/pilot.js).
    const read = windowState(pilotOf(w, cps, room, sample), { day, controls: true, feedFailing: stale && day < WINDOW_DAYS });
    // No frozen pace, no reading: the test waits whatever checkpoints an earlier run recorded at a pace measured that day, and books nothing.
    const st = unread ? { ...read, status: 'waiting', verdict: null, reason: NO_PACE, bookedCents: 0 } : read;
    const isClosed = st.status === 'verified' || st.status === 'rejected';
    // Counted once (lib/data/count-once.js): a verified test books only what it measured above an earlier verified test
    // that held the same money over the same days. The earlier result never changes.
    const once = st.status === 'verified' ? countOnce(w, st.bookedCents, await db.select().from(testWindows).where(and(eq(testWindows.orgId, orgId), eq(testWindows.roomId, w.roomId), eq(testWindows.status, 'verified')))) : null;
    if (once) st.bookedCents = once.bookedCents;
    // Compare-and-set on the status this run read: two runs (or a run and a Stop) can't both close it, and only the one that did tells anyone.
    const [moved] = await db.update(testWindows).set({
      status: st.status as Win['status'], day, bookedCents: st.bookedCents, lowCents: st.effect.lowCents, pointCents: st.effect.pointCents, method: st.effect.method,
      verdict: st.verdict, verdictReason: st.reason, ...(once?.with.length ? { guard: { ...(w.guard as Guard), countedOnce: { with: once.with, measuredCents: once.measuredCents, heldCents: once.heldCents, v: COUNT_ONCE_VERSION } } } : {}),
      // A closed result says what it was built on, so it can be rebuilt exactly later (docs/STORAGE.md).
      updatedAt: new Date(), ...(isClosed ? { closedAt: new Date(), calcVersion: PROOF_CALC_VERSION, dataRevisions: await dataRevisions(db, orgId, w.roomId, shiftDay(w.startedAt, -BASELINE_LOOKBACK_DAYS), dataEnd(room)) } : {}),
    }).where(and(eq(testWindows.orgId, orgId), eq(testWindows.id, w.id), eq(testWindows.status, w.status))).returning({ id: testWindows.id });
    if (!moved) continue;
    if (isClosed) {
      closed.push(w.id);
      // The closed result, locked as a version (server/results.ts).
      await recordResult(db, orgId, w.id, 'closed');
      await db.insert(auditLog).values({ orgId, userId: null, action: `window.${st.status}`, detail: { id: w.id, roomId: w.roomId, verdict: st.verdict, bookedCents: st.bookedCents, lowCents: st.effect.lowCents, pointCents: st.effect.pointCents, method: st.effect.method, n: st.effect.n, baseline: w.baseline, checkpoints: cps.map((c) => ({ day: c.day, weekEnd: c.weekEnd, observed: c.observed, services: c.services })), gates: st.gates.map((g: { key: string; ok: boolean }) => ({ key: g.key, ok: g.ok })) } });
      const dollars = `$${Math.round(st.bookedCents / 100).toLocaleString('en-US')}`;
      const notProven = st.verdict === 'inconclusive'
        ? 'The 28-day test closed, but the measured range includes zero, so the result is inconclusive. Nothing is booked. You can keep the change or undo it.'
        : st.verdict === 'no_comparison'
          ? 'The 28-day test closed and the number moved, but with nothing to compare it against a busy or quiet stretch looks the same, so it is not proven and nothing is booked.' + (SWITCHBACK_LEVERS.includes(w.lever) ? ' To prove it, run it as an alternating-day test.' : '')
        : st.verdict === 'guardrail_failed'
          ? 'The 28-day test closed with a guardrail outside its limit. Nothing is booked. Consider undoing the change.'
          : 'The 28-day test closed without a move big and steady enough to count. Nothing is booked. You can keep the change or undo it.';
      await notify(db, {
        orgId, roomId: w.roomId, kind: `window.${st.status}`, severity: st.status === 'verified' ? 'good' : 'warn', link: '/windows/', dedupe: `window.${st.status}:${w.id}`,
        title: st.status === 'verified' ? `Verified: ${w.title}, ${dollars} a week` : st.verdict === 'inconclusive' ? `Inconclusive: ${w.title}` : st.verdict === 'no_comparison' ? `Moved, not proven: ${w.title}` : `Not proven: ${w.title}`,
        body: st.status === 'verified'
          ? `The 28-day test closed. Coversight books ${dollars} a week, the cautious end of what the data shows${once?.with.length ? `, after taking out $${Math.round(once.heldCents / 100).toLocaleString('en-US')} a week another test in the same weeks already counted` : ''}, and keeps checking the guardrails every week.`
          : notProven,
      });
    } else if (st.status === 'waiting' && w.status !== 'waiting') {
      const noData = stale && day < WINDOW_DAYS;
      await notify(db, {
        orgId, roomId: w.roomId, kind: 'window.waiting', severity: 'warn', link: '/inputs/', dedupe: `window.waiting:${w.id}:${dataEnd(room)}`,
        title: noData ? `Test paused: no new data since ${dataEnd(room)}` : `Test waiting: ${w.title}`,
        body: noData
          ? `${w.title} needs the next week of data to keep measuring. Add it on the Data page; the test picks up where it left off.`
          : unread ? `${NO_PACE} Nothing is booked.`
            : `${st.reason ?? 'A reading the test needs is missing.'} Nothing is booked until it is in. Add it on the Data page.`,
      });
    }
  }
  // Alternating-day tests that finished since the last run are recorded as closed windows, booked only when verified.
  const switchbacks = await bookSwitchbacks(db, orgId, loaded, now);
  return { windows: ws.length, recorded, closed, switchbacks };
}

/** The version of the alternating-day arithmetic a booked result records (lib/data/switchback.js over the standard rows). */
export const SWITCHBACK_CALC_VERSION = `${SWITCHBACK_VERSION}/${STD_VERSION}`;

/**
 * Book the group's finished alternating-day tests (Ramidu, 2026-12-10: they bill). Each plan a person saved
 * ('brain.switchback') that has reached its last planned day is closed once, as a test window with method
 * 'switchback', under the same rules a 28-day test closes under:
 *  - only a plan saved before its first day, with its pace and unit price frozen on it (frozenRules), is read;
 *    any other is left as shown-only and never booked;
 *  - enough matched pairs (MIN_PAIRS) and a cautious end above zero, else rejected (inconclusive) and nothing booked;
 *  - a carryover the off days show (the change lingering into the next day) makes the comparison unclean: rejected;
 *  - the lever's guardrails (average check, turn time over the plan's weeks against the four weeks before it):
 *    a breach rejects it, a required one with no reading waits for the next run, never passed unchecked;
 *  - booked at the cautious end only (bookable()), re-checked weekly by runReverify like every verified window.
 * One window per plan, under a lock, so two runs can never book a plan twice.
 */
export async function bookSwitchbacks(db: Db, orgId: string, loaded: NonNullable<Awaited<ReturnType<typeof loadDataset>>>, now = new Date()) {
  const sample = !!loaded.org.sample;
  const plans = await db.selectDistinctOn([actions.roomId], { roomId: actions.roomId, value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.key, 'brain.switchback'))).orderBy(actions.roomId, desc(actions.at), desc(actions.id));
  const out: { id: string; status: string }[] = [];
  for (const r of plans) {
    const room = loaded.ds.rooms[r.roomId];
    if (!room || !Array.isArray(r.value) || !r.value.length) continue;
    const [keptRow] = await db.select({ data: snapshots.data }).from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, r.roomId), eq(snapshots.kind, SWITCHBACK_KEPT_KIND)));
    const tests = switchbackTests(room, r.value as unknown[], { own: !sample, seedNow: loaded.ds.now?.iso, kept: (keptRow?.data ?? undefined) as Record<string, unknown[]> | undefined });
    for (const t of tests) {
      if (t.status !== 'finished' || !t.readable || !t.ahead || !t.frozen || !t.result) continue;
      const plan = (r.value as { id: string; pace?: number }[]).find((p) => p.id === t.id);
      const first = t.plan.days[0]?.date as string;
      const lastDay = t.plan.days.at(-1)?.date as string;
      const closeDay = shiftDay(lastDay, 1);
      const before = shiftDay(first, -1);
      // Guardrails: the plan's weeks against the four weeks before its first day, as a 28-day test reads them.
      const check = weeklySeries(room, 'avgCheck', readOpts(sample));
      const turn = weeklySeries(room, 'turnMinutes', readOpts(sample));
      const during = (s: { weekEnd: string; value: number }[]) => { const xs = s.filter((p) => p.weekEnd >= first && p.weekEnd <= closeDay).map((p) => p.value); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
      const listed = guardsFor(t.lever);
      const g = { avgCheckBase: baselineOf(check, before) || null, turnBase: baselineOf(turn, before) || null, ...(sample ? {} : { avgDropPct: avgCheckLimit(check, before) }) };
      const guard = guardrailCheck({ guardrails: { ...limitsFor(g), ...g, ...listed, weekly: [{ avgCheck: during(check), turn: during(turn) }] } }, 0, false);
      const res = t.result;
      let status: 'verified' | 'rejected';
      let verdict: string;
      if (guard.breached) { status = 'rejected'; verdict = 'guardrail_failed'; }
      else if (guard.missing) continue; // a required guardrail has no reading yet: wait for it, never book unchecked
      else if (!res.enough) { status = 'rejected'; verdict = 'inconclusive'; }
      else if (t.carryover?.suspected) { status = 'rejected'; verdict = 'inconclusive'; }
      else if (res.claim === 'none') continue; // no price for one unit: shown in units, nothing to book
      // A labor test's guest check (switchback-room.js guestCheck): a clear drop in guests on the leaner days is a guardrail breach;
      // guests not yet readable or priced wait for the next run, never booked unchecked.
      else if (t.guests && t.guests.clearDrop) { status = 'rejected'; verdict = 'guardrail_failed'; }
      else if (t.guests && !t.guests.ready && res.lowCents > 0) continue;
      else if (res.lowCents > 0 && t.bookableCents > 0) { status = 'verified'; verdict = 'verified'; }
      else { status = 'rejected'; verdict = res.pointCents > 0 ? 'inconclusive' : 'no_effect'; }
      const reason = !res.enough ? `Only ${res.n} matched pairs of days had readings, and it takes ${MIN_PAIRS}, so the test could not tell.`
        : t.carryover?.suspected ? t.carryover.note : t.guests?.clearDrop ? t.guests.note : VERDICT_WORDS[verdict];
      // What books: the cautious end (netBookable: zero for a labor test whose guests dropped or can't be read).
      // Counted once: what an earlier verified test in the same weeks already holds of this money is taken out (lib/data/count-once.js).
      const once = status === 'verified' ? countOnce({ roomId: r.roomId, metric: t.metric, dish: null, startedAt: first, guard: { closeDay } }, t.bookableCents, await db.select().from(testWindows).where(and(eq(testWindows.orgId, orgId), eq(testWindows.roomId, r.roomId), eq(testWindows.status, 'verified')))) : null;
      const bookedCents = status === 'verified' ? once!.bookedCents : 0;
      const base = baselineOf(weeklySeries(room, t.metric, { ...readOpts(sample), ...(plan?.pace ? { pace: plan.pace } : {}) }), before);
      const done = await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`switchback:${orgId}`}))`);
        const [had] = await tx.select({ id: testWindows.id }).from(testWindows).where(and(eq(testWindows.orgId, orgId), eq(testWindows.roomId, r.roomId), sql`${testWindows.guard}->>'switchback' = ${t.id}`));
        if (had) return null;
        const [row] = await tx.insert(testWindows).values({
          orgId, roomId: r.roomId, lever: t.lever, metric: t.metric, dish: null, title: t.title, direction: t.direction,
          baseline: Number.isFinite(base) ? (base as number) : 0, centsPerUnitWeek: t.unitCents as number, startedAt: first,
          guard: { ...g, controlBase: null, guests: null, ...listed, minServices: minServicesFor(room.profile?.openDays), ...(plan?.pace ? { pace: plan.pace } : {}), switchback: t.id, closeDay, pairs: res.n, pairsPlanned: res.pairsPlanned, ...(once?.with.length ? { countedOnce: { with: once.with, measuredCents: once.measuredCents, heldCents: once.heldCents, v: COUNT_ONCE_VERSION } } : {}), ...(t.guests ? { guestCheck: { n: t.guests.n, point: t.guests.point, low: t.guests.low, high: t.guests.high, catches: t.guests.catches, clearDrop: t.guests.clearDrop } } : {}) },
          status, bookedCents, lowCents: res.lowCents, pointCents: res.pointCents, method: 'switchback', verdict, verdictReason: reason,
          day: t.plan.days.length ? Math.round((Date.parse(`${lastDay}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 864e5) + 1 : 0,
          closedAt: now, calcVersion: SWITCHBACK_CALC_VERSION, dataRevisions: await dataRevisions(tx as unknown as Db, orgId, r.roomId, shiftDay(first, -BASELINE_LOOKBACK_DAYS), lastDay),
        }).returning({ id: testWindows.id });
        await tx.insert(auditLog).values({ orgId, userId: null, action: `window.${status}`, detail: { id: row!.id, roomId: r.roomId, plan: t.id, method: 'switchback', verdict, bookedCents, lowCents: res.lowCents, pointCents: res.pointCents, pairs: res.pairs, carryover: t.carryover?.suspected ?? false, guests: t.guests ? { n: t.guests.n, point: t.guests.point, clearDrop: t.guests.clearDrop } : null } });
        return row!.id;
      });
      if (!done) continue;
      await recordResult(db, orgId, done, 'booked');
      out.push({ id: done, status });
      const dollars = `$${Math.round(bookedCents / 100).toLocaleString('en-US')}`;
      await notify(db, {
        orgId, roomId: r.roomId, kind: `window.${status}`, severity: status === 'verified' ? 'good' : 'warn', link: '/windows/', dedupe: `window.${status}:${done}`,
        title: status === 'verified' ? `Verified: ${t.title}, ${dollars} a week` : `Not proven: ${t.title}`,
        body: status === 'verified'
          ? `The alternating-day test finished. On the days the change ran the room did better than on the matching days it didn’t. Coversight books ${dollars} a week, the cautious end, and keeps checking the guardrails every week.`
          : `The alternating-day test finished. ${reason} Nothing is booked.`,
      });
    }
  }
  return out;
}
const VERDICT_WORDS: Record<string, string> = {
  verified: 'Verified: the cautious end of the measured effect is above zero and every check passed.',
  inconclusive: 'Inconclusive: the measured range includes zero, so nothing is booked.',
  no_effect: 'No measurable effect: the On days did no better than the Off days.',
  guardrail_failed: 'A guardrail was outside its limit during the test.',
};

/**
 * Whether a verified saving still shows in the latest week after its close, read as its test read its weeks
 * (seriesOpts, its comparison when it had one). lib/data/pilot.js holdCheck decides.
 */
function holdingOf(w: Win, room: Room, sample: boolean, closeDay: string) {
  const g = w.guard as Guard;
  const comparison = !!(g.controlBase || g.guests);
  const base = { baseline: w.baseline, direction: w.direction, centsPerUnitWeek: w.centsPerUnitWeek, bookedCents: w.bookedCents ?? 0, comparison };
  if (w.metric === PACED && frozenPace(w) == null) return holdCheck({ ...base, observed: null });
  const p = last(weeklySeries(room, w.metric, seriesOpts(w, !sample)) as { weekEnd: string; value: number }[]);
  if (!p || p.weekEnd < closeDay) return holdCheck({ ...base, observed: null });
  return holdCheck({ ...base, observed: p.value, controlDelta: comparison ? comparisonFor(w, room, sample)(p.weekEnd) : null });
}

/**
 * Weekly reverification. A verified result whose guardrail has since broken is reversed. A guardrail with no
 * reading is flagged, never passed and never called a breach. A saving that has slipped back (holdCheck) stays
 * verified but accrues nothing until a later week holds again: both pause accrual the same way. So does a labor
 * result whose guests have since fallen (guestWatch, Ramidu 2026-12-19: stop billing until guests return).
 */
export async function runReverify(db: Db, orgId: string, now = new Date()) {
  const loaded = await loadDataset(db, orgId);
  if (!loaded) return { checked: 0, reversed: [], unchecked: [], slipped: [], guestsDown: [] as string[] };
  const sample = !!loaded.org.sample;
  const ws = await db.select().from(testWindows).where(and(eq(testWindows.orgId, orgId), eq(testWindows.status, 'verified')));
  const reversed: string[] = [];
  const unchecked: string[] = [];
  const slipped: string[] = [];
  const guestsDown: string[] = [];
  for (const w of ws) {
    const room = loaded.ds.rooms[w.roomId];
    if (!room) continue;
    const g = w.guard as Guard;
    // Only readings from after the window closed count as a re-check.
    const closeDay = g.closeDay ?? new Date(Date.parse(`${w.startedAt}T00:00:00Z`) + WINDOW_DAYS * 864e5).toISOString().slice(0, 10);
    const latest = (metric: string) => { const p = last(weeklySeries(room, metric, readOpts(sample))); return p && p.weekEnd >= closeDay ? p.value : null; };
    const pilot = { guardrails: { ...limitsFor(g), avgCheckBase: g.avgCheckBase || null, turnBase: g.turnBase || null, required: g.required, watched: g.watched, weekly: [{ avgCheck: latest('avgCheck'), turn: latest('turnMinutes') }] } };
    const res = guardrailCheck(pilot, 0, false);
    if (res.breached) {
      const bad = res.rows.filter((r) => !r.ok && !r.missing).map((r) => ({ label: String(r.label), pct: r.pct ?? 0 }));
      const [moved] = await db.update(testWindows).set({ status: 'reversed', bookedCents: 0, reversedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(testWindows.orgId, orgId), eq(testWindows.id, w.id), eq(testWindows.status, 'verified'))).returning({ id: testWindows.id });
      if (!moved) continue;
      reversed.push(w.id);
      await recordResult(db, orgId, w.id, 'reversed');
      await notify(db, {
        orgId, roomId: w.roomId, kind: 'window.reversed', severity: 'warn', link: '/windows/', dedupe: `window.reversed:${w.id}`,
        title: `Reversed: ${w.title}`,
        body: `A guardrail broke after this result was verified (${bad.map((r: { label: string; pct: number }) => `${r.label} ${r.pct.toFixed(1)}%`).join(', ')}). It no longer books savings. Consider undoing the change.`,
      });
      await db.insert(auditLog).values({ orgId, userId: null, action: 'window.reversed', detail: { id: w.id, roomId: w.roomId, rows: bad } });
      continue;
    }
    const hold = holdingOf(w, room, sample, closeDay);
    const slips = hold.status === 'slipped';
    // A labor change: guests down since the test (guestWatch) also holds new savings back while the result stands.
    const watch = GUEST_CHECKED.includes(w.lever) ? guestWatch(weeklySeries(room, 'covers', readOpts(sample)), { startedAt: w.startedAt, closeDay }) : null;
    const fewer = !!watch?.slipped;
    // A supplier price nobody has invoiced in a month is not being paid: nothing accrues until the item is bought again.
    const lastPrice = w.metric === 'supplierCost' ? (last(weeklySeries(room, w.metric, seriesOpts(w, !sample))) as { weekEnd: string } | undefined)?.weekEnd : null;
    const unbought = lastPrice !== null && (!lastPrice || Date.parse(`${dataEnd(room)}T00:00:00Z`) - Date.parse(`${lastPrice}T00:00:00Z`) >= 28 * 864e5);
    if (res.missing || slips || fewer || unbought) {
      if (res.missing || unbought) unchecked.push(w.id);
      if (slips) slipped.push(w.id);
      if (fewer) guestsDown.push(w.id);
      // The result stands, but no new savings accrue while a required check has no reading, the saving has slipped,
      // or guests are down (lib/data/billing.js pausedDays).
      const open = (g.accrualPauses ?? []).some((p) => p.to == null);
      if (!open) {
        const pause = res.missing || unbought ? { from: utcDayNum(now), to: null } : { from: utcDayNum(now), to: null, why: slips ? 'slipped' : 'guests' };
        const [paused] = await db.update(testWindows).set({ guard: { ...g, accrualPauses: [...(g.accrualPauses ?? []), pause] }, updatedAt: new Date() })
          .where(and(eq(testWindows.orgId, orgId), eq(testWindows.id, w.id), eq(testWindows.status, 'verified'))).returning({ id: testWindows.id });
        if (paused) await recordResult(db, orgId, w.id, 'paused');
      }
      if (slips) {
        await notify(db, {
          orgId, roomId: w.roomId, kind: 'window.slipped', severity: 'warn', link: '/windows/', dedupe: `window.slipped:${w.id}:${dataEnd(room)}`,
          title: `Slipping: ${w.title}`,
          body: 'This week kept less than half of the saving the test verified. The result stands, but no new savings count until a week holds again. Check the change is still being made.',
        });
      }
      if (fewer) {
        const pct = Math.round(Math.abs(watch!.change!) * 100);
        await notify(db, {
          orgId, roomId: w.roomId, kind: 'window.guests', severity: 'warn', link: '/windows/', dedupe: `window.guests:${w.id}:${dataEnd(room)}`,
          title: `Guests down since: ${w.title}`,
          body: `Over the last ${GUEST_WATCH_WEEKS} weeks the room had about ${pct}% fewer guests than in the weeks before this labor change${watch!.seasonal ? ', after allowing for the time of year' : ''}. The result stands, but no new savings count until guests are back. Check whether service has felt thin.`,
        });
      }
      if (unbought) {
        await notify(db, {
          orgId, roomId: w.roomId, kind: 'window.unchecked', severity: 'warn', link: '/inputs/', dedupe: `window.unchecked:${w.id}:${dataEnd(room)}`,
          title: `Couldn\u2019t re-check: ${w.title}`,
          body: `No invoice in the last four weeks shows what ${w.dish} costs now. The result stands, but no new savings accrue until one does. Add it on the Data page.`,
        });
      }
      if (!res.missing) continue;
      const what = res.rows.filter((r) => r.required && r.missing).map((r) => String(r.label).toLowerCase()).join(' and ');
      await notify(db, {
        orgId, roomId: w.roomId, kind: 'window.unchecked', severity: 'warn', link: '/inputs/', dedupe: `window.unchecked:${w.id}:${dataEnd(room)}`,
        title: `Couldn\u2019t re-check: ${w.title}`,
        body: `This week\u2019s guardrail check has no reading for ${what}. The result stands, but no new savings accrue until that reading is back. Add it on the Data page.`,
      });
    } else if ((g.accrualPauses ?? []).some((p) => p.to == null)) {
      // The evidence is back: the open pause closes today and accrual picks up again.
      const closedPauses = (g.accrualPauses ?? []).map((p) => (p.to == null ? { ...p, to: Math.max(p.from, utcDayNum(now)) } : p));
      const [resumed] = await db.update(testWindows).set({ guard: { ...g, accrualPauses: closedPauses }, updatedAt: new Date() })
        .where(and(eq(testWindows.orgId, orgId), eq(testWindows.id, w.id), eq(testWindows.status, 'verified'))).returning({ id: testWindows.id });
      if (resumed) await recordResult(db, orgId, w.id, 'resumed');
    }
  }
  return { checked: ws.length, reversed, unchecked, slipped, guestsDown };
}

/**
 * The dry run for results verified under earlier rules (founder's decision
 * D5, 2026-12-02; release record B5.2). It reads, and writes nothing.
 *
 * Every verified result of every real group is measured again from the data
 * stored today, by the same estimator and gates a new test meets
 * (windowState): only the group's own weeks, the days behind each week
 * counted, the lever's guardrail list, a comparison reading at every
 * checkpoint for difference-in-differences. It says which results would
 * still verify, which would not and why, and which are shown but not billed
 * (before/after only, decision D3). Nothing is marked: that is a second step,
 * after the founder has read this.
 */
export async function verifiedReview(db: Db) {
  const all = await db.select({ id: orgs.id, name: orgs.name, sample: orgs.sample }).from(orgs);
  const results: {
    orgId: string; group: string; roomId: string; windowId: string; title: string; lever: string; startedAt: string;
    stored: { bookedCents: number; method: string | null; checkpoints: number };
    today: { status: string; verdict: string | null; reason: string | null; bookedCents: number; method: string | null; checkpoints: number; failing: string[] } | null;
    outcome: 'holds' | 'holds_shown_not_billed' | 'would_be_pending_review' | 'cannot_be_read';
    why: string;
  }[] = [];
  for (const o of all) {
    if (o.sample) continue; // the sample never bills, and its results are part of the demo
    const ws = await db.select().from(testWindows).where(and(eq(testWindows.orgId, o.id), eq(testWindows.status, 'verified')));
    if (!ws.length) continue;
    const loaded = await loadDataset(db, o.id);
    for (const w of ws) {
      const stored = await db.select().from(checkpoints).where(eq(checkpoints.windowId, w.id)).orderBy(asc(checkpoints.day));
      const head = { orgId: o.id, group: o.name, roomId: w.roomId, windowId: w.id, title: w.title, lever: w.lever, startedAt: w.startedAt, stored: { bookedCents: w.bookedCents ?? 0, method: w.method ?? null, checkpoints: stored.length } };
      const room = loaded?.ds.rooms[w.roomId];
      if (!room) { results.push({ ...head, today: null, outcome: 'cannot_be_read', why: 'The room this result belongs to is no longer in the group.' }); continue; }
      const g = w.guard as Guard;
      // Measured again from the data as stored now, read as a real group's always is: its own weeks only.
      const series = weeklySeries(room, w.metric, seriesOpts(w, true));
      const compare = comparisonFor(w, room, false);
      const cps = dueCheckpoints(series, w.startedAt, WINDOW_DAYS, EVERY).map((c: { day: number; weekEnd: string; observed: number; services: number | null }) => ({
        id: '', windowId: w.id, day: c.day, weekEnd: c.weekEnd, observed: c.observed, services: servicesOf(false, c.services),
        controlDelta: compare(c.weekEnd),
      })) as unknown as Cp[];
      // A result from before the per-lever list has none stored: it is read with its lever's list, as a new test would be.
      // The same for the services a week needs: none stored, so the room's days open today decide.
      const listed = { ...w, guard: { ...g, ...(Array.isArray(g.required) ? {} : guardsFor(w.lever)), minServices: g.minServices ?? minServicesFor(room.profile?.openDays) } } as Win;
      const st = windowState(pilotOf(listed, cps, room, false), { day: WINDOW_DAYS, controls: true });
      const failing = st.gates.filter((x: { ok: boolean }) => !x.ok).map((x: { label: string; detail: string }) => `${x.label}: ${x.detail}`);
      const today = { status: st.status as string, verdict: st.verdict as string | null, reason: st.reason as string | null, bookedCents: st.bookedCents as number, method: (st.effect.method ?? null) as string | null, checkpoints: cps.length, failing };
      const holds = st.status === 'verified';
      const billed = billable({ method: today.method });
      results.push({
        ...head, today,
        outcome: !holds ? 'would_be_pending_review' : billed ? 'holds' : 'holds_shown_not_billed',
        why: !holds ? (w.metric === PACED && frozenPace(w) == null ? NO_PACE_WHY : st.reason ?? failing[0] ?? 'It does not pass every check a new test must pass.')
          : billed ? 'Measured again from today\u2019s data, it passes every check a new test must pass.'
            : 'It passes every check, but it was measured before/after only (no comparison group), so it is shown and not billed.',
      });
    }
  }
  const count = (k: string) => results.filter((r) => r.outcome === k).length;
  return {
    dryRun: true, wrote: 0, verified: results.length,
    holds: count('holds'), shownNotBilled: count('holds_shown_not_billed'), wouldBePendingReview: count('would_be_pending_review'), cannotBeRead: count('cannot_be_read'),
    results,
  };
}
