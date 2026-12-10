// The Service page's backend: tonight live from Toast, and the one cut a
// manager can approve. Every number comes from lib/data/page/service.js, the
// same functions the browser runs; this file only fetches and refuses.
//
// Live pacing pulls today's orders and clock-ins so far from Toast's Standard
// API (the connection server/toast-conn.ts holds), maps them into export rows
// with mapToastDay (the same mapping the nightly sync stores), and paces them
// against the same weekday on recent weeks from pos_days.
//
// The call it works out is kept as one decision snapshot per room and service
// (`snapshots`, kind `service:<meal>`): every server instance serves that same
// row inside its lifetime, and Today's tonight tile (server/live.ts) answers
// with the same row through `serviceDecision`, so the two pages cannot give a
// different call. A snapshot that is old, or was never taken, is said to be
// so; it is never worked out a second way.
//
// The call also carries a print of everything it was worked out from besides
// Toast's live pull (`callInputs`): the floor rules, tonight's release and its
// state, and whatever makes Covercast forget its forecast (a signal, a
// staffing change, an entry, a synced day). A kept call whose print is not
// the one read now is said to be stale on both routes and Service works a new
// one out. The print is checked by the reader, so a new writer of one of these
// cannot forget to drop the call; a new *input* to the call must be added to
// `callInputs`.
import { createHash } from 'node:crypto';

import { onDataChange } from '../invalidate';
import { dropForecastCache } from '../../lib/data/forecast/index.js';
import { and, desc, eq, gt, gte, inArray, like, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { LIVE } from '../../lib/data/live.js';
import { businessNow } from '../../lib/data/business-day.js';
import { cutApprovalId, clockLabel, DAYS, DEFAULT_TZ, hhmm, isCutFor, LIVE_CADENCE_MIN, liveNight, localNow, MEALS, mealOf, servicePlan, SLOT_MIN } from '../../lib/data/page/service.js';
import { liveTuning, shiftPulseDay } from '../../lib/data/forecast/index.js';
import { mapToastDay } from '../../lib/data/toast-api.js';
import { loadForecast } from '../forecast';
import { loadDataset } from '../dataset';
import type { Db } from '../db/client';
import { actions, inputHeads, posDays, rooms, snapshots, tasks, toastConnections } from '../db/schema';
import { notify } from '../notify';
import { InputError } from '../org';
import { SyncError, toastClient, toastLogin } from '../pos-sync';
import { AuthError, can, type Viewer } from '../session';
import { createTask, STAFFING_APPROVAL_REFUSAL } from '../tasks';
import { callOver } from '../../lib/data/page/service-call.js';
import { rulesFor } from '../../lib/data/pay-rules.js';
import { unseal } from '../toast-conn';

type V = Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>;
type Fetch = typeof fetch;
type Rows = Record<string, string>[];
type Night = NonNullable<ReturnType<typeof liveNight>>;
export type Meal = 'lunch' | 'dinner';
const asMeal = (m: unknown): Meal => (m === 'lunch' ? 'lunch' : 'dinner');
type LiveValue =
  | { live: true; tz: string; date: string; day: string; nowMin: number; meal: Meal; night: Night; fetchedAt: string; cadenceMin: number }
  | { live: false; tz: string; date: string; day: string; nowMin: number; meal: Meal; why: 'not-connected' | 'no-history' | 'error'; message?: string };
/** What the Service route answers: the service as worked out, and the one decision snapshot both pages read. */
export type Live = LiveValue & { decision?: ServiceDecision };

/**
 * The one staffing call for a room and service today, as both Service and
 * Today answer it. `state` says whether it can be read as now: `fresh`, `stale`
 * (kept, but old or Toast has failed since: shown with its time) or `missing`
 * (none for today: no figure at all). Counts only, never a person's name.
 */
export type ServiceDecision = {
  state: 'fresh' | 'stale' | 'missing';
  /** Why it is not fresh: Toast is not connected, nobody has asked yet today, what it was worked out from has changed since (a floor rule, tonight's release, the forecast's data), the last pull failed, or it is old. */
  why: 'not-connected' | 'not-taken' | 'changed' | 'error' | 'old' | null;
  meal: Meal;
  date: string;
  /** When the call was worked out (ISO), and that moment on the room's clock (HH:MM). */
  at: string | null;
  time: string | null;
  source: 'toast' | null;
  /** Covers so far in this service when it was taken. */
  covers: number | null;
  pace: number | null;
  /** `over`: covers so far are above the top of the likely range (Service then says keep everyone on, before any "looks quiet"). */
  call: { mode: string; at: number | null; serversNow: number | null; checkAt: number | null; why: string | null; over: boolean } | null;
  /** When Toast last failed after this call was taken, if it did. */
  failedAt: string | null;
};

/** How long one call is served as it stands (to every instance), and one Toast pull reused, for a room. */
export const LIVE_TTL_MS = 120_000;
/** Same weekdays read for the comparable night. */
const COMPARABLE_WEEKS = 4;
const pulls = new Map<string, { at: number; date: string; m: { orders: Rows; time: Rows } }>();
export function clearServiceCache() { pulls.clear(); casts.clear(); castGen.clear(); }

/** Covercast per room, kept 10 minutes: it's the slow part, and it only moves with the nightly sync or a new signal. */
const CAST_TTL_MS = 600_000;
const casts = new Map<string, { at: number; date: string; f: any }>();
/** Today's Covercast for a room, or null (not enough history, or it failed: the old rules then run, never a made-up number). */
export async function covercastFor(db: Db, v: V, roomId: string, date: string, now: Date, fetchImpl: Fetch) {
  // The room check comes before the cache, so a kept forecast is never handed to someone the room isn't open to.
  if (v.rooms && !v.rooms.includes(roomId)) return null;
  // A forecast is kept per room and per what the reader is given: for a role without people's names an event named
  // after someone reads "An event" (server/forecast.ts), so that copy is never the one handed to a manager, or the reverse.
  const base = `${v.orgId}:${roomId}`;
  const k = can(v.role, 'staff.names') ? base : `${base}${REDUCED_CAST}`;
  const c = casts.get(k);
  if (c && now.getTime() - c.at < CAST_TTL_MS && c.date === date) return c.f;
  // A save that lands while this is being worked out must win: only publish if nothing was dropped meanwhile.
  const gen = castGen.get(base) ?? 0;
  let f = null;
  try { const r = await loadForecast(db, v, roomId, { now, fetchImpl, days: 2 }); f = r.forecast?.ready ? r.forecast : null; } catch { f = null; }
  if ((castGen.get(base) ?? 0) === gen) {
    casts.set(k, { at: now.getTime(), date, f });
    if (casts.size > 200) casts.delete(casts.keys().next().value!);
  }
  return f;
}
/** The save counter is per room (`org:room`); the kept forecasts are per room and reader. */
const castGen = new Map<string, number>();
const REDUCED_CAST = ':reduced';
const castRoom = (k: string) => (k.endsWith(REDUCED_CAST) ? k.slice(0, -REDUCED_CAST.length) : k);
onDataChange((orgId, roomId) => { dropCasts(orgId, roomId); dropForecastCache(roomId ? `org:${orgId}:room:${roomId}` : undefined); });
/**
 * Forget the kept forecast for a room (or every room of a group) after its
 * data changes: an input saved or undone, a signal, a correction. The next
 * read works it out again from what is stored now.
 */
export function dropCasts(orgId: string, roomId?: string) {
  for (const k of [...casts.keys()]) if (roomId ? castRoom(k) === `${orgId}:${roomId}` : k.startsWith(`${orgId}:`)) { casts.delete(k); if (!roomId) castGen.set(castRoom(k), (castGen.get(castRoom(k)) ?? 0) + 1); }
  if (roomId) castGen.set(`${orgId}:${roomId}`, (castGen.get(`${orgId}:${roomId}`) ?? 0) + 1);
  if (castGen.size > 2000) castGen.clear();
}

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

async function roomFor(db: Db, v: V, roomId: unknown) {
  if (typeof roomId !== 'string' || !roomId || roomId.length > 60) throw new InputError('roomId is required');
  if (v.rooms && !v.rooms.includes(roomId)) throw new AuthError(403, 'That room is not one of yours.');
  const [r] = await db.select({ id: rooms.id }).from(rooms).where(and(eq(rooms.orgId, v.orgId), eq(rooms.id, roomId)));
  if (!r) throw new InputError(`no room '${roomId}' in this org`);
  return roomId;
}

type Fences = { f?: unknown } | null;
type Cut = { at: number; before: number; status: string } | null;
/** The statuses in which a cut task still counts as tonight's release. */
const CUT_LIVE = ['open', 'done', 'verified', 'mismatch'] as const;

/**
 * Everything a call is worked out from besides Toast's live pull, read once: the room's floor rules, tonight's
 * release, and a print of both together with what Covercast's forecast is dropped for (`dataChanged`: a forecast
 * signal, the host's counts, a staffing change, the kind of place, a data entry saved or undone, a synced day).
 * The fences and the cut handed back are the very rows that were printed, so a call cannot be kept under a print
 * that is not what it used. Ids, versions, counts and times only: no value, no name.
 */
async function callInputs(db: Db, orgId: string, roomId: string, date: string): Promise<{ fences: Fences; cut: Cut; print: string }> {
  const [rule] = await db.select({ id: actions.id, value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, 'fences'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  const cuts = (await db.select({ id: tasks.id, approvalId: tasks.approvalId, steps: tasks.steps, status: tasks.status }).from(tasks)
    .where(and(eq(tasks.orgId, orgId), eq(tasks.roomId, roomId), inArray(tasks.status, [...CUT_LIVE])))).filter((x) => isCutFor(x.approvalId, date));
  // The newest saved decision of the kinds a forecast is dropped for, for this room or the whole group.
  const [signal] = await db.select({ id: actions.id }).from(actions)
    .where(and(eq(actions.orgId, orgId), inArray(actions.roomId, [roomId, '']), or(like(actions.key, 'forecast.%'), like(actions.key, 'staffing.%'), eq(actions.key, 'brain.format'))))
    .orderBy(desc(actions.at), desc(actions.id)).limit(1);
  // Each list of entries that has ever been saved, at its version (a save and an undo both raise it).
  const heads = await db.select({ kind: inputHeads.kind, version: inputHeads.version }).from(inputHeads)
    .where(and(eq(inputHeads.orgId, orgId), eq(inputHeads.roomId, roomId), gt(inputHeads.version, 0)));
  // The synced days: each day and when it was written, as one digest (a day added, revised or removed moves it).
  const [days] = await db.select({ print: sql<string | null>`md5(string_agg(${posDays.day} || '@' || extract(epoch from ${posDays.fetchedAt})::text, ',' order by ${posDays.day}))` })
    .from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, roomId)));

  const t = cuts[0] ?? null;
  const m = t ? /:(\d{2}):(\d{2})$/.exec(t.approvalId) : null;
  const before = t ? (t.steps || []).map((x) => /“(\d+) servers” to “\d+ servers”/.exec(x)).find(Boolean) : null;
  const cut: Cut = t && m && before ? { at: +m[1]! * 60 + +m[2]!, before: +before[1]!, status: t.status } : null;
  const print = createHash('sha256').update(JSON.stringify({
    fences: rule?.id ?? null,
    cuts: cuts.map((c) => [c.id, c.approvalId, c.status, c.steps ?? []]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    signal: signal?.id ?? null,
    heads: heads.map((h) => `${h.kind}:${h.version}`).sort(),
    days: days?.print ?? null,
  })).digest('hex').slice(0, 32);
  return { fences: (rule?.value as Fences | undefined) ?? null, cut, print };
}

/** The plan's inputs for a room: its covers per server-hour and blended wage, from the same dataset the browser reads. */
async function planFor(db: Db, orgId: string, roomId: string, day: string, fences: unknown, meal: Meal, cc: any = null, date: string | null = null) {
  const loaded = await loadDataset(db, orgId);
  const room = loaded?.ds.rooms[roomId];
  const sp = cc && date ? shiftPulseDay(cc, date) : null;
  return room ? servicePlan(room, day, fences, meal, sp?.[meal] ?? null) : null;
}

/* ------------------------------------------------------------------ the decision snapshot */

/** One row per room and service in `snapshots`. */
const decisionKind = (meal: Meal) => `service:${meal}`;
/** `print`: what the call was worked out from (`callInputs`). A row kept before the print existed has none and is read as changed. */
type Kept = { v: 1; date: string; meal: Meal; at: string; source: 'toast'; print?: string; value: Extract<LiveValue, { live: true }>; failed?: { at: string; message: string } | null };

async function keptCall(db: Db, orgId: string, roomId: string, meal: Meal): Promise<Kept | null> {
  const [row] = await db.select({ data: snapshots.data }).from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, decisionKind(meal))));
  const k = row?.data as Kept | undefined;
  return k && k.v === 1 && k.meal === meal && k.value?.live === true && typeof k.at === 'string' ? k : null;
}

/**
 * Keep a call, unless a newer one is already kept: a pull that began earlier and ended later must not put its older
 * call over the newer one. The check is in the write itself (one statement), so two instances cannot both pass it.
 * Answers with the call that stands afterwards: this one, or the newer one that was already there.
 */
async function keepCall(db: Db, orgId: string, roomId: string, k: Kept, now: Date): Promise<Kept> {
  const wrote = await db.insert(snapshots).values({ orgId, roomId, kind: decisionKind(k.meal), data: k, at: now })
    .onConflictDoUpdate({
      target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data: k, at: now },
      // ISO moments in UTC sort as text. A row with no moment in it is not a call and is replaced.
      setWhere: sql`coalesce(${snapshots.data}->>'at', '') <= ${k.at}`,
    })
    .returning({ kind: snapshots.kind });
  return wrote.length ? k : (await keptCall(db, orgId, roomId, k.meal)) ?? k;
}

/**
 * Mark the call a reader saw as failed since (its pull did not get through), only while that call is still the one
 * kept: a newer call taken meanwhile is left as it is. Answers with the call that stands afterwards.
 */
async function markFailed(db: Db, orgId: string, roomId: string, seen: Kept, failed: { at: string; message: string }): Promise<Kept | null> {
  const next: Kept = { ...seen, failed };
  await db.update(snapshots).set({ data: next })
    .where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, decisionKind(seen.meal)), sql`${snapshots.data}->>'at' = ${seen.at}`))
    .catch(() => null);
  return keptCall(db, orgId, roomId, seen.meal).catch(() => next);
}

/**
 * Forget a room's kept calls (a release was approved: the next read works it out with the release in it). The
 * print already makes a call taken before the release stale; this only spares Today showing it meanwhile.
 */
async function dropCalls(db: Db, orgId: string, roomId: string) {
  await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, roomId), inArray(snapshots.kind, Object.keys(MEALS).map((m) => decisionKind(m as Meal)))));
}

/* The wall clock of a stamp (12:30 am stays 00:30), not minutes into the business day. */
const clockOf = (iso: string, tz: string) => hhmm(businessNow(new Date(iso), tz).clock);

/** The kept call as the pages are told it. The one place that says fresh, stale or missing. */
function decisionOf(k: Kept | null, p: { connected: boolean; meal: Meal; date: string; tz: string; now: Date; print: string | null }): ServiceDecision {
  const none = { meal: p.meal, date: p.date, at: null, time: null, source: null, covers: null, pace: null, call: null, failedAt: null };
  if (!p.connected) return { state: 'missing', why: 'not-connected', ...none };
  // Yesterday's call is not today's.
  if (!k || k.date !== p.date) return { state: 'missing', why: 'not-taken', ...none };
  const call = k.value.night.call;
  const failed = k.failed && Date.parse(k.failed.at) >= Date.parse(k.at) ? k.failed.at : null;
  // Old by the rule Today already uses for Toast data it should not read as now.
  const old = p.now.getTime() - Date.parse(k.at) > LIVE.staleMs;
  // Worked out from a floor rule, a release or forecast data that is not what is stored now: not a call for now.
  const changed = !k.print || k.print !== p.print;
  return {
    state: changed || failed || old ? 'stale' : 'fresh', why: changed ? 'changed' : failed ? 'error' : old ? 'old' : null,
    meal: p.meal, date: p.date, at: k.at, time: clockOf(k.at, p.tz), source: k.source,
    covers: call.so ?? null, pace: call.pace ?? null,
    call: { mode: call.mode, at: call.at ?? null, serversNow: call.serversNow ?? null, checkAt: call.checkAt ?? null, why: call.why ?? null, over: callOver(call) },
    failedAt: failed,
  };
}

/**
 * The staffing call Service last worked out for this room and service today,
 * read from the snapshot and nothing else: Today's tonight tile uses this, so
 * it shows Service's call or says there is none. It never pulls Toast and
 * never works a call out. The caller has already checked the room is the viewer's.
 */
export async function serviceDecision(db: Db, orgId: string, roomId: string, { now = new Date(), meal: mealRaw = 'dinner' as unknown } = {}): Promise<ServiceDecision> {
  const meal = asMeal(mealRaw);
  const [c] = await db.select({ restaurants: toastConnections.restaurants, status: toastConnections.status }).from(toastConnections).where(eq(toastConnections.orgId, orgId));
  const r = c?.restaurants.find((x) => x.roomId === roomId);
  const tz = r?.tz || DEFAULT_TZ;
  const connected = !!c && !!r && c.status !== 'disconnected';
  const date = localNow(now, tz, r?.closeoutHour).date;
  const k = connected ? await keptCall(db, orgId, roomId, meal) : null;
  // Read after the call, so a change that landed in between is seen.
  const print = k && k.date === date ? (await callInputs(db, orgId, roomId, date)).print : null;
  return decisionOf(k, { connected, meal, date, tz, now, print });
}

/** One service today (lunch or dinner) for one room, live from Toast when it's connected for that room. */
export async function liveService(db: Db, v: V, roomIdRaw: unknown, { now = new Date(), fetchImpl = fetch as Fetch, fresh = false, meal: mealRaw = 'dinner' as unknown } = {}): Promise<Live> {
  const roomId = await roomFor(db, v, roomIdRaw);
  const meal = asMeal(mealRaw);
  const [c] = await db.select().from(toastConnections).where(eq(toastConnections.orgId, v.orgId));
  const r = c?.restaurants.find((x) => x.roomId === roomId);
  const tz = r?.tz || DEFAULT_TZ;
  // Toast's own cutoff (closeoutHour), so tonight is the same business date Toast files the orders under.
  const { date, day, minutes: nowMin } = localNow(now, tz, r?.closeoutHour);
  const head = { tz, date, day, nowMin, meal };
  if (!c || !r || c.status === 'disconnected') return { live: false, ...head, why: 'not-connected', decision: decisionOf(null, { connected: false, meal, date, tz, now, print: null }) };

  // The call already taken, whichever instance took it: served as it stands inside its lifetime.
  // ...unless what it was worked out from has changed since: then it is worked out again now.
  const hit = await keptCall(db, v.orgId, roomId, meal);
  // What this call is worked out from, read once, after the kept call: these fences and this cut are the ones used below.
  const inputs = await callInputs(db, v.orgId, roomId, date);
  const told = (k: Kept | null) => decisionOf(k, { connected: true, meal, date, tz, now, print: inputs.print });
  const age = hit ? now.getTime() - Date.parse(hit.at) : NaN;
  if (!fresh && hit && !hit.failed && hit.print === inputs.print && hit.date === date && age >= 0 && age < LIVE_TTL_MS) return { ...hit.value, nowMin, decision: told(hit) };

  // The same weekday on recent weeks, from the days the nightly sync keeps.
  const since = addDays(date, -7 * COMPARABLE_WEEKS);
  const past = await db.select({ day: posDays.day, orders: posDays.orders }).from(posDays)
    .where(and(eq(posDays.orgId, v.orgId), eq(posDays.roomId, roomId), gte(posDays.day, since), lt(posDays.day, date)));
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  const comparable = past.filter((d) => new Date(`${d.day}T12:00:00Z`).getUTCDay() === dow).map((d) => ({ day: d.day, orders: d.orders as Rows }));

  let value: LiveValue;
  try {
    // One Toast pull serves both lunch and dinner for the cache's life.
    const pk = `${v.orgId}:${roomId}`;
    const got = pulls.get(pk);
    let m: { orders: Rows; time: Rows };
    if (!fresh && got && now.getTime() - got.at < LIVE_TTL_MS && got.date === date) m = got.m;
    else {
      const token = await toastLogin(c.host, c.clientId, unseal(c.secretSealed), fetchImpl);
      const api = toastClient(c.host, token, fetchImpl);
      const [orders, timeEntries, employees, jobs] = await Promise.all([
        api.orders(r.guid, date), api.list(`/labor/v1/timeEntries?businessDate=${date.replace(/-/g, '')}`, r.guid),
        api.list('/labor/v1/employees', r.guid), api.list('/labor/v1/jobs', r.guid),
      ]);
      const mapped = mapToastDay({ orders: orders as never[], timeEntries: timeEntries as never[], refs: { employees, jobs } as never, tz });
      m = { orders: mapped.orders as Rows, time: mapped.time as Rows };
      // A pull that began earlier and ended later does not replace a newer one in this instance either.
      const cur = pulls.get(pk);
      if (!cur || cur.at <= now.getTime()) pulls.set(pk, { at: now.getTime(), date, m });
    }
    const { fences, cut } = inputs;
    const cc = await covercastFor(db, v, roomId, date, now, fetchImpl);
    const plan = await planFor(db, v.orgId, roomId, day, fences, meal, cc, date);
    const ccDay = cc?.covers?.days?.find((d: { iso: string }) => d.iso === date) ?? null;
    const covercast = ccDay ? { day: ccDay, tuned: liveTuning(cc.shiftPulse, meal, nowMin) } : null;
    // The room's wage rules (its state and city, as the group entered them): a send-home call says what pay it could owe.
    const [where] = await db.select({ loc: rooms.loc }).from(rooms).where(and(eq(rooms.orgId, v.orgId), eq(rooms.id, roomId)));
    const law = rulesFor((where?.loc ?? {}) as { state?: string; city?: string });
    const night = liveNight({ today: { day: date, orders: m.orders, time: m.time }, comparable, nowMin, rate: plan?.rate ?? null, wage: plan?.wage ?? null, fences, cut: cut && mealOf(Math.floor(cut.at / 60)) === meal ? cut : null, meal, covercast, law });
    value = night ? { live: true, ...head, night, fetchedAt: now.toISOString(), cadenceMin: LIVE_CADENCE_MIN } : { live: false, ...head, why: 'no-history' };
  } catch (e) {
    const message = e instanceof SyncError ? e.message : 'Couldn’t reach Toast just now. The plan from your recent weeks still holds.';
    // The last call stays, marked as failed since: both pages then say it is stale, with its time. A newer call
    // another reader kept while this pull was out is not touched, and is the one this reader is told.
    const last = hit && hit.date === date ? await markFailed(db, v.orgId, roomId, hit, { at: now.toISOString(), message }) : await keptCall(db, v.orgId, roomId, meal).catch(() => null);
    return { live: false, ...head, why: 'error', message, decision: told(last) };
  }
  // Kept for every instance and for Today. A night with no history is not a call: nothing is kept for it.
  const mine: Kept | null = value.live ? { v: 1, date, meal, at: value.fetchedAt, source: 'toast', print: inputs.print, value, failed: null } : null;
  const kept = mine ? await keepCall(db, v.orgId, roomId, mine, now) : null;
  // A newer call was kept while this one was being taken: that one stands, and it is what this reader is told too.
  if (kept && kept !== mine) return { ...kept.value, nowMin, decision: told(kept) };

  // The one message per service: when the call turns into a cut nobody has answered yet.
  if (value.live && value.night.call.mode === 'cut' && !value.night.execution) {
    const call = value.night.call;
    await notify(db, {
      orgId: v.orgId, roomId, kind: 'service.cut', severity: 'info',
      title: `${MEALS[meal].label}: one fewer server from ${clockLabel(call.at!)} looks safe`,
      body: `Covers are ${Math.abs(call.pace)}% ${call.pace < 0 ? 'under' : 'over'} ${value.night.engine ? 'Covercast’s forecast' : `a comparable ${DAYS[dow]}`}. ${call.serversNow! - 1} servers can handle up to ${call.so + call.range[1]} guests, the top of the likely range.`,
      link: '/service', dedupe: `service-cut:${roomId}:${date}${meal === 'lunch' ? ':lunch' : ''}`,
    }).catch(() => null);
  }
  // After a release: confirmed from clock-ins once, and a guardrail warning once if covers need the server back.
  const ex = value.live ? value.night.execution : null;
  if (ex?.state === 'confirmed') {
    await notify(db, { orgId: v.orgId, roomId, kind: 'service.cut', severity: 'good', title: 'Tonight’s release is confirmed in Toast', body: ex.text, link: '/service', dedupe: `service-cut-confirmed:${roomId}:${date}${meal === 'lunch' ? ':lunch' : ''}` }).catch(() => null);
  } else if (ex?.state === 'breach') {
    await notify(db, { orgId: v.orgId, roomId, kind: 'service.guardrail', severity: 'warn', title: 'Covers are running above the band since the release', body: ex.text, link: '/service', dedupe: `service-breach:${roomId}:${date}${meal === 'lunch' ? ':lunch' : ''}` }).catch(() => null);
  }
  // A night with no history yet: an earlier call from today, if there is one, is still what Today is told.
  return { ...value, decision: told(kept ?? (hit && hit.date === date ? hit : null)) };
}

const cutBody = z.object({
  roomId: z.string().min(1).max(60),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  /** Which call the manager was shown: tonight's live read, or the plan from recent weeks. A screen from before this sends none. */
  kind: z.enum(['live', 'plan']).optional(),
});

/**
 * A live call is approved only on a fresh read (loop audit, stage 3). When the re-check cannot reach Toast, the
 * approval is held with the reason, never quietly checked against the plan instead; the plan is its own decision.
 */
export const HELD_LIVE = 'Held: Toast could not be reached to re-check tonight’s numbers, so this live call can’t be approved right now. Try again in a minute, or approve the plan from your recent weeks instead.';
export const LIVE_NOW = 'Tonight’s live numbers are in now, so the plan from recent weeks is no longer the call. Look at the live call before approving.';

/**
 * Throws unless a cut task for this approval id is one the rules allow tonight:
 * tonight's date in the room's zone, one cut per night, and the same cut the
 * page shows (live call, or the plan when Toast isn't live), inside the fences.
 * Exported so any other path that creates a `cut:<date>:` task can call it.
 */
export async function refuseCut(db: Db, v: V, input: { roomId: string; date: string; at: string; kind?: 'live' | 'plan' }, opts: { now?: Date; fetchImpl?: Fetch } = {}) {
  // Revalidate on fresh data: the page may be up to two minutes old. The time says which service.
  const [hh, mi] = input.at.split(':').map(Number) as [number, number];
  const meal = mealOf(hh) as Meal;
  const live = await liveService(db, v, input.roomId, { ...opts, fresh: true, meal });
  if (input.date !== live.date) throw new InputError(`A same-night cut can only be approved for tonight (${live.date}).`);
  const done = await db.select({ approvalId: tasks.approvalId }).from(tasks)
    .where(and(eq(tasks.orgId, v.orgId), eq(tasks.roomId, input.roomId), inArray(tasks.status, ['open', 'done', 'verified', 'mismatch'])));
  const tonight = done.find((t) => isCutFor(t.approvalId, live.date));
  if (tonight && tonight.approvalId !== `cut:${input.date}:${input.at}`) throw new InputError('Today already has an approved send-home. One change a day.');
  if (input.kind === 'live' && !live.live) throw new InputError(HELD_LIVE);
  if (input.kind === 'plan' && live.live) throw new InputError(LIVE_NOW);
  const evidence = (kind: 'live' | 'plan', servers: number, extra: Record<string, unknown> = {}) => ({ version: 'cut-1', kind, at: (opts.now ?? new Date()).toISOString(), by: v.userId, date: input.date, cutAt: input.at, servers, ...extra });

  if (live.live) {
    const call = live.night.call;
    const want = hh * 60 + mi;
    // A later release than the call's is at least as safe (fewer hours short); an earlier one isn't checked.
    if (call.mode !== 'cut' || want < call.at! || want % SLOT_MIN !== 0 || want > call.fences.cutBy) throw new InputError('Tonight’s numbers moved since this was shown. Look again before approving.');
    return { live, kind: 'live' as const, title: `${live.day} ${live.date}: release one server from ${clockLabel(want)} to close`, servers: call.serversNow!, evidence: evidence('live', call.serversNow!, { pace: call.pace, range: call.range, so: call.so, floor: input.at >= '15:00' ? call.fences?.minDinner ?? null : call.fences?.minAny ?? null, fetchedAt: live.fetchedAt }) };
  }
  const { fences } = await callInputs(db, v.orgId, input.roomId, live.date);
  const cc = await covercastFor(db, v, input.roomId, live.date, opts.now ?? new Date(), opts.fetchImpl ?? (fetch as Fetch));
  const plan = await planFor(db, v.orgId, input.roomId, live.day, fences, meal, cc, live.date);
  if (!plan) throw new InputError(`Not enough ${live.day} ${meal === 'lunch' ? 'lunches' : `${MEALS[meal].label.toLowerCase()}s`} with servers on the floor to plan it.`);
  if (plan.cutFrom == null) throw new InputError(plan.blocked?.text ?? `Every hour to close has used its servers on recent ${live.day}s.`);
  if (hhmm(plan.cutFrom * 60) !== input.at) throw new InputError('Tonight’s plan moved since this was shown. Look again before approving.');
  const top = Math.round(plan.hours.find((h) => h.hour === plan.cutFrom)!.servers);
  return { live, kind: 'plan' as const, title: `${live.day} ${live.date}: one fewer server from ${clockLabel(plan.cutFrom * 60)} to close`, servers: top, evidence: evidence('plan', top, { weeks: plan.weeks ?? null, liveWhy: live.why ?? null }) };
}

/** Both services today for one room: lunch and dinner from one Toast pull. */
export async function liveDay(db: Db, v: V, roomId: unknown, opts: { now?: Date; fetchImpl?: Fetch; fresh?: boolean } = {}) {
  const dinner = await liveService(db, v, roomId, { ...opts, meal: 'dinner' });
  const lunch = await liveService(db, v, roomId, { ...opts, meal: 'lunch', fresh: false });
  return { lunch, dinner };
}

/** Approve tonight's cut: checked on the server, then a guided task on Today (7shifts steps). */
export async function approveCut(db: Db, v: V, raw: unknown, opts: { now?: Date; fetchImpl?: Fetch } = {}) {
  const p = cutBody.safeParse(raw);
  if (!p.success) throw new InputError(`invalid cut: ${p.error.issues[0]?.path.join('.')} ${p.error.issues[0]?.message}`);
  const { roomId, date, at, kind } = p.data;
  // A send-home changes who works tonight: a GM or above approves it (createTask asks again), before Toast is asked anything.
  if (!can(v.role, 'staffing.approve')) throw new AuthError(403, STAFFING_APPROVAL_REFUSAL);
  const ok = await refuseCut(db, v, { roomId, date, at, kind }, opts);
  const [h, m] = at.split(':').map(Number) as [number, number];
  const approvalId = cutApprovalId(date, h * 60 + m);
  const label = `${ok.live.day} ${clockLabel(h * 60 + m)} to close`;
  const a = { roomId, approvalId, title: ok.title, system: '7shifts', diff: [[label, `${ok.servers} servers`, `${ok.servers - 1} servers`]] as [string, string, string][] };
  const task = await createTask(db, v, a, { ...opts, checked: true, evidence: ok.evidence });
  await dropCalls(db, v.orgId, roomId);
  pulls.delete(`${v.orgId}:${roomId}`);
  return { task, approval: a };
}
