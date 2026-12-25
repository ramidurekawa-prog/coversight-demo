// Covercast on the server: one room's forecast from what's stored for it.
// History comes from the Toast days the sync keeps (pos_days); a sample room
// with none uses the sample's own days. A manager's hand-entered signals
// (`forecast.signals`) and any feed with a key add to it. Every number comes
// from lib/data/forecast, the same code the browser runs.
import { and, desc, eq, gte } from 'drizzle-orm';
import { z } from 'zod';

import { addDays } from '../lib/data/forecast/calendar.js';
import { arrivalsForecast, covercastRoom, reforecast, seriesFromOrders, seriesFromDays, seriesFromSample } from '../lib/data/forecast/index.js';
import { localDay } from '../lib/data/page/today.js';
import { deriveRoom } from '../lib/data/model.js';
import { casesFrom } from '../lib/ai/casebook.js';
import type { Db } from './db/client';
import { actions, posDays, serviceLive, snapshots, testWindows } from './db/schema';
import { loadDataset } from './dataset';
import { arrivalsFeed, eventsFeed, reservationsFeed, weatherFeed } from './forecast-feeds';
import { priorFor, snapshotStore } from './network-layer';
import { InputError } from './org';
import { EVENT_SAYS, wordsAbout } from '../lib/data/people.js';
import { groupNames } from './people-view';
import { AuthError, can, type Viewer } from './session';

type V = Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>;
type Fetch = typeof fetch;
const DEFAULT_TZ = 'America/Los_Angeles';
const roomId = z.string().min(1).max(60);
/** Days of stored Toast history read (the sync keeps 371). */
const HISTORY_DAYS = 371;

type Signals = {
  events?: { date: string; name: string; lift?: number | null; by?: string }[];
  closures?: string[];
  weather?: { date: string; rainIn: number; tempF?: number | null; source?: string }[];
  reservations?: { date: string; covers: number; asOf: string; source?: string }[];
  days?: { date: string; covers?: number; net?: number }[];
  location?: { lat: number; lon: number } | null;
};

/** The room's covers so far today by hour, from tonight's pull (slots from 5 pm). */
function hoursFromSlots(slots: number[]) {
  const by = new Map<number, number>();
  slots.forEach((c, i) => { const h = 17 + Math.floor(i / 4); by.set(h, (by.get(h) ?? 0) + (c || 0)); });
  return by;
}

/** A room's days for reading back (last night, missing days): its Toast pull when it has one, else the sample's. */
export async function loadSeries(db: Db, orgId: string, roomId: string, room: { fromToast?: unknown; ownBase?: unknown; tz?: string; dayStartsAt?: number }, now = new Date()) {
  const local = localDay(now, room.tz || DEFAULT_TZ, room.dayStartsAt);
  const stored = await db.select({ day: posDays.day, orders: posDays.orders }).from(posDays)
    .where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, roomId), gte(posDays.day, addDays(local, -HISTORY_DAYS))));
  const fromPos = stored.length ? seriesFromOrders(stored) : null;
  /* A room on its own data with no POS pull reads the days typed in for it; the sample's days never stand in. */
  return fromPos?.days.length ? fromPos : room.ownBase ? seriesFromDays(room) : room.fromToast ? null : seriesFromSample(room);
}

export async function loadForecast(db: Db, v: V, room: unknown, opts: { now?: Date; fetchImpl?: Fetch; days?: number; golden?: string[] | null } = {}) {
  return (await forecastParts(db, v, room, opts)).reply;
}

/**
 * The forecast for one room with what it was made from: `reply` is what loadForecast answers (shaped for the
 * viewer's role); `made`, `series`, `signals`, `prior`, `notes` and `cases` are the forecast as worked out and everything it read,
 * for the nightly pass that keeps what was issued (server/forecast-issued.ts). Never sent to a browser.
 */
export async function forecastParts(db: Db, v: V, room: unknown, { now = new Date(), fetchImpl = fetch, days = 14, golden = null }: { now?: Date; fetchImpl?: Fetch; days?: number; golden?: string[] | null } = {}) {
  const p = roomId.safeParse(room);
  if (!p.success) throw new InputError('room is required');
  if (v.rooms && !v.rooms.includes(p.data)) throw new AuthError(403, 'That room is not one of yours.');
  const loaded = await loadDataset(db, v.orgId, v.rooms, v.role);
  const r = loaded?.ds.rooms[p.data];
  if (!loaded || !r) throw new InputError(`no room '${p.data}' in this group`);
  const tz: string = r.tz || DEFAULT_TZ;
  const local = localDay(now, tz);
  const [saved] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, p.data), eq(actions.key, 'forecast.signals'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  const own = (saved?.value ?? {}) as Signals;
  const latest = async (key: string) => {
    const [row] = await db.select({ value: actions.value }).from(actions)
      .where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, p.data), eq(actions.key, key))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
    return (row?.value ?? null) as any;
  };
  const liveLog = await latest('forecast.live');
  const decisions = await latest('forecast.decisions');
  const stored = await db.select({ day: posDays.day, orders: posDays.orders, items: posDays.items }).from(posDays)
    .where(and(eq(posDays.orgId, v.orgId), eq(posDays.roomId, p.data), gte(posDays.day, addDays(local, -HISTORY_DAYS))));
  const fromPos = stored.length ? seriesFromOrders(stored) : null;
  const series = fromPos?.days.length ? fromPos : r.ownBase ? seriesFromDays(r) : r.fromToast ? null : seriesFromSample(r);
  const source = fromPos?.days.length ? 'toast' : series?.source === 'manual' ? 'manual' : series ? 'sample' : (own.days?.length ? 'manual' : 'none');
  // A sample room's "today" is the day after its data; a real room's is its own local day.
  const today = source === 'sample' && series ? addDays(series.days.at(-1)!.iso, 1) : local;

  // Feeds (never for the sample group: nothing is sent for it).
  const loc = own.location ?? null;
  const sample = !!loaded.org.sample;
  const wx = sample ? null : await weatherFeed(loc, { fetchImpl, now: now.getTime() });
  const ev = sample ? null : await eventsFeed(loc, today, addDays(today, days), { fetchImpl, now: now.getTime() });
  const rs = reservationsFeed();
  const manualWx = new Set((own.weather ?? []).map((w) => w.date));
  const manualEv = new Set((own.events ?? []).map((e) => `${e.date}|${e.name.toLowerCase()}`));
  const signals = {
    ...own,
    weather: [...(own.weather ?? []).map((w) => ({ ...w, source: 'manual' })), ...(wx?.days ?? []).filter((w) => !manualWx.has(w.date))],
    events: [...(own.events ?? []), ...(ev?.events ?? []).filter((e) => !manualEv.has(`${e.date}|${e.name.toLowerCase()}`))],
    reservations: (own.reservations ?? []).map((x) => ({ ...x, source: 'manual' })),
  };
  // Restaurants like yours (docs/NETWORK_LAYER.md 4.1): a prior only for a real group, only once one has been
  // promoted, fitted on other groups only. With none (always, today) the forecast is exactly what it was.
  const net = await priorFor(snapshotStore(db), v.orgId, sample ? null : () => deriveRoom(loaded.ds, p.data), { sample }).catch(() => ({ prior: null, status: { on: false, say: 'Off: restaurants like yours could not be read just now.' } }));
  // Covercast's self-check (lib/data/forecast/tune.js): a Trends note that the place changed can date a change of level, and
  // a real group's tests say how its consultants' estimates have come in. Neither for the sample group.
  const trendNotes = sample ? {} : ((await latest('trends.notes')) ?? {});
  const wins = sample ? [] : await db.select().from(testWindows).where(and(eq(testWindows.orgId, v.orgId), eq(testWindows.roomId, p.data)));
  const cases = wins.length ? casesFrom(deriveRoom(loaded.ds, p.data), { windows: wins, today: local }).filter((c: { room: string }) => c.room === p.data) : [];
  // A new day model runs in shadow on a real room's own nights before it is used (lib/data/forecast/index.js `trial`): Mise
  // keeps its ledger (mise.state.covercast.trial) and the forecast runs it only once that says it did better. Never the sample.
  let trial: { model: string | null; ready: boolean; nights: number } | null = null;
  if (!sample) {
    const [st] = await db.select({ data: snapshots.data }).from(snapshots).where(and(eq(snapshots.orgId, v.orgId), eq(snapshots.roomId, p.data), eq(snapshots.kind, 'mise.state')));
    const t = (st?.data as { covercast?: { trial?: { model?: string; verdict?: { ready?: boolean; nights?: number } } | null } } | undefined)?.covercast?.trial;
    trial = { model: t?.model ?? null, ready: t?.verdict?.ready === true, nights: t?.verdict?.nights ?? 0 };
  }
  const f = covercastRoom(r, { scope: `org:${v.orgId}:room:${p.data}`, series: series ?? undefined, today, days, signals, models: true, live: liveLog, decisions, notes: trendNotes, cases, trial, ...(golden?.length ? { golden } : {}), ...(net.prior ? { prior: net.prior } : {}) });
  const arrivalsStatus = arrivalsFeed().status;
  // Tonight from the host's counts, when the latest check is logged for today.
  let arrivals = null;
  const todayLog = (liveLog?.services ?? []).filter((x: any) => x.date === local && x.cuts?.length).at(-1);
  if (todayLog && f.ready && f.covers?.days?.[0]?.iso === local) {
    const cut = todayLog.cuts.at(-1);
    arrivals = { service: todayLog.service, at: cut.at, ...arrivalsForecast({ ...cut, planTotal: cut.planSoFar + cut.planRest, learned: f.live!.learned, q: (f.live!.validation as any)?.q ?? null }) };
  }

  // During service: the rest of today, re-forecast from covers so far.
  let intraday = null;
  const first = f.ready ? f.covers?.days?.[0] : null;
  if (first?.iso === local && source !== 'sample') {
    const [live] = await db.select().from(serviceLive).where(and(eq(serviceLive.orgId, v.orgId), eq(serviceLive.roomId, p.data), eq(serviceLive.day, local)));
    const stamp = now.toLocaleTimeString('en-GB', { timeZone: tz, hour12: false });
    const nowHour = +stamp.slice(0, 2);
    const cut = nowHour >= 19 ? 19 : 18;
    const tuned = f.accuracy?.covers?.hours?.intraday?.[cut];
    const opt = { nowHour, fromHour: 17, kappa: tuned?.kappa ?? 0.1, q: tuned?.q ?? null };
    if (live?.manual?.covers != null && (!live.pulledAt || Date.parse(live.manual.at) > live.pulledAt.getTime())) {
      intraday = { from: 'manual', ...reforecast(first, live.manual.covers, opt) };
    } else if (live?.slots?.length && nowHour >= 17) {
      intraday = { from: 'toast', ...reforecast(first, hoursFromSlots(live.slots), opt) };
    }
  }
  // An event's name is typed by hand ("<someone>'s leaving party"). The forecast is worked out on the stored signals,
  // the same for everyone (a named event keys its own learned effect); what goes back to a role that is not given
  // people says such an event plainly, wherever its name was written into the forecast.
  let seen = f;
  if (!can(v.role, 'staff.names') && own.events?.length) {
    const people = await groupNames(db, v.orgId);
    const held = own.events.map((e) => e.name.trim()).filter((name) => wordsAbout([name], people));
    if (held.length) {
      let text = JSON.stringify(f);
      for (const name of [...new Set(held)].sort((x, y) => y.length - x.length)) for (const [from, to] of [[name, EVENT_SAYS], [name.toLowerCase(), EVENT_SAYS.toLowerCase()]] as const) text = text.split(JSON.stringify(from).slice(1, -1)).join(to);
      seen = JSON.parse(text);
    }
  }
  const reply = {
    roomId: p.data, today, tz, source, sample,
    feeds: [wx?.status ?? { key: 'weather', label: 'Weather', status: 'off', note: 'Not used for the sample group.' }, ev?.status ?? { key: 'events', label: 'Events nearby', status: 'off', note: 'Not used for the sample group.' }, rs.status, arrivalsStatus],
    prior: net.status,
    location: loc,
    forecast: seen,
    intraday,
    arrivals,
  };
  return { reply, made: f, series, signals, prior: net.prior ?? null, notes: trendNotes, cases, local };
}
