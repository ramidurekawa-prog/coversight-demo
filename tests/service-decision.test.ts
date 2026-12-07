// One staffing call per room and service, on every page (B4.2). Service works
// tonight's call out; Today's tonight tile answers with that same call. These
// fail when the two routes can answer with different covers, a different call
// or a different time for the same room, when a second server instance works
// the call out again instead of reading the one kept, or when an old or absent
// call is not said to be one. The same idea as tests/consistency.test.js, on
// the two server reads behind `/api/page/service` and `/api/page/today/live`.
import { callOver } from '../lib/data/page/service-call.js';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';

import { LIVE } from '../lib/data/live.js';
import { mapToastDay } from '../lib/data/toast-api.js';
import { saveAction } from '../server/actions';
import { commitInput } from '../server/org';
import { updateTask } from '../server/tasks';
import type { Db } from '../server/db/client';
import { posDays, snapshots, users } from '../server/db/schema';
import { and, eq } from 'drizzle-orm';
import { loadLive } from '../server/live';
import { createSampleOrg } from '../server/org';
import { approveCut, clearServiceCache, LIVE_TTL_MS, liveService } from '../server/page/service';
import { connectToast } from '../server/toast-conn';
import { freshDb } from './helpers/db';
import { fakeToastApi, GUID, ordersFor, timeFor } from './helpers/fake-toast';

let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
// Thursday Oct 29, 7:10 pm Pacific.
const NOW = new Date('2026-10-30T02:10:00Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);
const refs = { employees: [{ guid: 'e1', firstName: 'Ana', lastName: 'Ruiz' }, { guid: 'e2', firstName: 'Ben', lastName: 'Cho' }, { guid: 'e3', firstName: 'Cam', lastName: 'Diaz' }, { guid: 'e4', firstName: 'Dee', lastName: 'Park' }, { guid: 'e5', firstName: 'Eli', lastName: 'Moss' }],
  jobs: [{ guid: 'j1', title: 'Server' }, { guid: 'j2', title: 'Line Cook' }, { guid: 'j3', title: 'Bartender' }] };
/** A server instance that has never seen this room: nothing kept in memory. */
const anotherInstance = () => clearServiceCache();
const down = () => fakeToastApi({ failOrders: 500 }).f;
/**
 * A Toast that holds one pull at its orders request until the test lets it go
 * (and then answers, or refuses): the pull began at its own moment and ends
 * after whatever the test did meanwhile.
 */
function held(inner: typeof fetch, { refuse = false } = {}) {
  let release!: () => void, arrived!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const waiting = new Promise<void>((r) => { arrived = r; });
  const f = (async (url: string, init?: RequestInit) => {
    if (String(url).includes('/orders/v2/ordersBulk')) {
      arrived();
      await gate;
      if (refuse) return new Response('{}', { status: 403, headers: { 'content-type': 'application/json' } });
    }
    return inner(url, init);
  }) as unknown as typeof fetch;
  return { f, release, waiting };
}
const keptRow = async () => (await db.select().from(snapshots)).find((s) => s.kind === 'service:dinner')!.data as { at: string; failed?: { at: string } | null };

async function connected() {
  const api = fakeToastApi();
  await connectToast(db, owner(), { host: 'ws-api.toasttab.com', clientId: 'client-abcdef', secret: 'super-secret-value', restaurants: [{ guid: GUID, roomId: 'oakland' }] }, api.f);
  for (const day of ['2026-10-22', '2026-10-15', '2026-10-08']) {
    const m = mapToastDay({ orders: ordersFor(day) as never[], timeEntries: timeFor(day) as never[], refs: refs as never, tz: 'America/Los_Angeles' });
    await db.insert(posDays).values({ orgId, roomId: 'oakland', day, items: m.items, orders: m.orders, time: m.time, payments: m.payments });
  }
  return api;
}

const FENCES = { version: 2, f: { minDinner: 2, minAny: 2, cutBy: '9:00 pm', lockHours: 24, maxPrice: 8, priceGap: 6, maxPar: 15 }, al: { push: true, sms: true, email: false, onePerService: true, quiet: true } };
/** A night when one fewer server is safe: the call is a release at 7:15 pm, with eight servers on. */
async function releaseNight() {
  const api = fakeToastApi();
  // Tonight: eight servers clocked in at 4 pm, against busy comparable Thursdays, so one fewer is safe.
  const eight = Array.from({ length: 8 }, (_, i) => ({ guid: `te${i}`, employeeReference: { guid: `s${i}` }, jobReference: { guid: 'j1' }, inDate: '2026-10-29T23:00:00.000Z', regularHours: 0, hourlyWage: 18 }));
  const f = (async (url: string, init?: RequestInit) => (String(url).includes('/labor/v1/timeEntries') && String(url).includes('20261029')
    ? new Response(JSON.stringify(eight), { headers: { 'content-type': 'application/json' } })
    : api.f(url, init))) as unknown as typeof fetch;
  await connectToast(db, owner(), { host: 'ws-api.toasttab.com', clientId: 'client-abcdef', secret: 'super-secret-value', restaurants: [{ guid: GUID, roomId: 'oakland' }] }, f);
  await saveAction(db, owner(), { roomId: 'oakland', key: 'fences', value: FENCES });
  for (const day of ['2026-10-22', '2026-10-15', '2026-10-08']) {
    const shift = Date.parse(`${day}T12:00:00Z`) - Date.parse('2026-10-24T12:00:00Z');
    const orders = ordersFor('2026-10-24').map((o) => ({ ...o, openedDate: new Date(Date.parse(o.openedDate) + shift).toISOString() }));
    const m = mapToastDay({ orders: orders as never[], timeEntries: [], refs: refs as never, tz: 'America/Los_Angeles' });
    await db.insert(posDays).values({ orgId, roomId: 'oakland', day, items: [], orders: m.orders, time: [], payments: [] });
  }
  return f;
}

beforeEach(async () => {
  db = await freshDb();
  clearServiceCache();
  process.env.CREDENTIALS_KEY = 'k'.repeat(40);
  await db.insert(users).values({ id: 'u1', name: 'O', email: 'o@example.com' });
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});
afterEach(() => { delete process.env.CREDENTIALS_KEY; });

describe('tonight’s staffing call is one thing, read by Service and by Today', () => {
  it('Today and Service answer with the same covers, staffing call and time for the same room', async () => {
    const api = await connected();
    const service = await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: api.f });
    if (!service.live) throw new Error(`not live: ${service.why}`);
    const today = await loadLive(db, owner(), 'oakland', { now: NOW, fetchImpl: api.f });
    // The same answer, field for field.
    expect(today.decision).toEqual(service.decision);
    // And it is Service's own call, not a second working-out: its covers, its call, its servers, the moment it was taken.
    const call = service.night.call;
    expect(today.decision).toMatchObject({
      state: 'fresh', meal: 'dinner', date: '2026-10-29', source: 'toast', at: NOW.toISOString(), time: '19:10',
      covers: call.so, pace: call.pace, call: { mode: call.mode, at: call.at, serversNow: call.serversNow },
    });
    expect(Number.isFinite(today.decision.covers)).toBe(true);
    // Whether covers are above the likely range goes with the call (B4.2b), so Today can say "keep everyone on" as Service does.
    expect(today.decision.call!.over).toBe(callOver(call));
    expect(typeof today.decision.call!.over).toBe('boolean');
  });

  it('a second server instance reads the call that was kept, and does not work it out again', async () => {
    const api = await connected();
    const first = await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: api.f });
    if (!first.live) throw new Error(`not live: ${first.why}`);
    anotherInstance();
    const calls = api.calls.length;
    const second = await liveService(db, owner(), 'oakland', { now: later(60_000), fetchImpl: api.f });
    expect(api.calls.length).toBe(calls); // no second Toast pull inside the call's lifetime
    if (!second.live) throw new Error(`not live: ${second.why}`);
    expect(second.fetchedAt).toBe(first.fetchedAt);
    expect(second.night.call).toEqual(first.night.call);
    expect(second.decision).toEqual(first.decision);
    // Past its lifetime the next reader takes a new one, and both pages move to it together.
    anotherInstance();
    const third = await liveService(db, owner(), 'oakland', { now: later(LIVE_TTL_MS + 1000), fetchImpl: api.f });
    expect(api.calls.length).toBeGreaterThan(calls);
    expect(third.decision!.at).toBe(later(LIVE_TTL_MS + 1000).toISOString());
    const today = await loadLive(db, owner(), 'oakland', { now: later(LIVE_TTL_MS + 1000), fetchImpl: api.f });
    expect(today.decision).toEqual(third.decision);
  });

  it('a call that was never taken is said to be missing, never worked out another way', async () => {
    // Toast not connected: Service says so, and Today has no call to show.
    const off = await loadLive(db, owner(), 'oakland', { now: NOW });
    expect(off.decision).toMatchObject({ state: 'missing', why: 'not-connected', at: null, covers: null, call: null });
    expect((await liveService(db, owner(), 'oakland', { now: NOW })).decision).toEqual(off.decision);
    // Connected, but nobody has asked Service yet tonight.
    const api = await connected();
    const today = await loadLive(db, owner(), 'oakland', { now: NOW, fetchImpl: api.f });
    expect(today.decision).toMatchObject({ state: 'missing', why: 'not-taken', at: null, covers: null, call: null });
    // Today's own pace still stands: the tile is not blanked by a missing call.
    expect(today.tonight.source).toBe('toast');
  });

  it('when Toast stops answering, both pages keep the last call and say it is stale, with its time', async () => {
    const api = await connected();
    const first = await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: api.f });
    if (!first.live) throw new Error(`not live: ${first.why}`);
    anotherInstance();
    const at = later(LIVE_TTL_MS + 60_000);
    const service = await liveService(db, owner(), 'oakland', { now: at, fetchImpl: down() });
    expect(service).toMatchObject({ live: false, why: 'error' });
    expect(service.decision).toMatchObject({ state: 'stale', why: 'error', at: NOW.toISOString(), time: '19:10', covers: first.night.call.so, call: { mode: first.night.call.mode } });
    const today = await loadLive(db, owner(), 'oakland', { now: at, fetchImpl: down() });
    expect(today.decision).toEqual(service.decision);
    // Toast back: a new call, fresh again on both.
    const back = await liveService(db, owner(), 'oakland', { now: later(LIVE_TTL_MS + 120_000), fetchImpl: api.f });
    expect(back.decision).toMatchObject({ state: 'fresh', why: null, at: later(LIVE_TTL_MS + 120_000).toISOString() });
  });

  it('a call nobody refreshed is stale by Today’s own rule for old Toast data, and yesterday’s is not tonight’s', async () => {
    const api = await connected();
    await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: api.f });
    const soon = await loadLive(db, owner(), 'oakland', { now: later(LIVE.staleMs - 60_000), fetchImpl: api.f });
    expect(soon.decision).toMatchObject({ state: 'fresh', at: NOW.toISOString() });
    const old = await loadLive(db, owner(), 'oakland', { now: later(LIVE.staleMs + 60_000), fetchImpl: api.f });
    expect(old.decision).toMatchObject({ state: 'stale', why: 'old', at: NOW.toISOString(), time: '19:10' });
    expect(old.decision.call).not.toBeNull(); // shown with its time, not dropped
    const tomorrow = await loadLive(db, owner(), 'oakland', { now: later(24 * 3600_000), fetchImpl: api.f });
    expect(tomorrow.decision).toMatchObject({ state: 'missing', why: 'not-taken', date: '2026-10-30', call: null, covers: null });
  });

  it('is kept in storage that already exists, one row per room and service, with no person’s name in it', async () => {
    const api = await connected();
    await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: api.f });
    const rows = (await db.select().from(snapshots)).filter((s) => s.kind.startsWith('service:'));
    expect(rows.map((s) => `${s.roomId}:${s.kind}`)).toEqual(['oakland:service:dinner']);
    const text = JSON.stringify(rows);
    for (const e of refs.employees) { expect(text).not.toContain(e.firstName); expect(text).not.toContain(e.lastName); }
    expect(text).not.toContain('super-secret-value');
  });

  it('an approved release drops the kept call, so the next read is worked out with the release in it', async () => {
    const f = await releaseNight();
    const first = await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: f });
    if (!first.live) throw new Error(`not live: ${first.why}`);
    expect(first.decision).toMatchObject({ state: 'fresh', call: { mode: 'cut', at: 19 * 60 + 15, serversNow: 8 } });
    expect((await loadLive(db, owner(), 'oakland', { now: NOW, fetchImpl: f })).decision).toEqual(first.decision);
    await approveCut(db, owner(), { roomId: 'oakland', date: '2026-10-29', at: '19:15' }, { now: NOW, fetchImpl: f });
    anotherInstance();
    // Today does not go on showing a release that has been answered.
    expect((await loadLive(db, owner(), 'oakland', { now: NOW, fetchImpl: f })).decision).toMatchObject({ state: 'missing', why: 'not-taken', call: null });
    // The next Service read, on any instance, is a new call that knows the release; Today follows it.
    const next = await liveService(db, owner(), 'oakland', { now: later(60_000), fetchImpl: f });
    if (!next.live) throw new Error(`not live: ${next.why}`);
    expect(next.night.execution).not.toBeNull();
    expect(next.decision!.at).toBe(later(60_000).toISOString());
    expect((await loadLive(db, owner(), 'oakland', { now: later(60_000), fetchImpl: f })).decision).toEqual(next.decision);
  });
});

describe('a pull that began earlier never replaces a newer kept call', () => {
  it('a slow pull that ends after a newer one: the newer call stays, and the slow reader answers with it', async () => {
    const api = await connected();
    // Pull A begins at 7:10 and waits on Toast.
    const a = held(api.f);
    const slow = liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: a.f });
    await a.waiting;
    // Pull B begins at 7:11:50 on another instance, ends, and is kept.
    const newer = later(110_000);
    const b = await liveService(db, owner(), 'oakland', { now: newer, fetchImpl: api.f });
    if (!b.live) throw new Error(`not live: ${b.why}`);
    expect(b.decision).toMatchObject({ state: 'fresh', at: newer.toISOString() });
    // A ends.
    a.release();
    const answered = await slow;
    expect((await keptRow()).at).toBe(newer.toISOString());
    const today = await loadLive(db, owner(), 'oakland', { now: later(115_000), fetchImpl: api.f });
    expect(today.decision).toMatchObject({ state: 'fresh', at: newer.toISOString(), time: '19:11' });
    // The slow reader is told the call that stands, not the older one it worked out.
    if (!answered.live) throw new Error(`not live: ${answered.why}`);
    expect(answered.fetchedAt).toBe(newer.toISOString());
    expect(answered.night.call).toEqual(b.night.call);
    expect(answered.decision).toMatchObject({ state: 'fresh', at: newer.toISOString() });
    // And Service, read again at Today's moment, gives Today's answer.
    expect((await liveService(db, owner(), 'oakland', { now: later(115_000), fetchImpl: api.f })).decision).toEqual(today.decision);
  });

  it('a slow pull that fails after a newer one succeeded: the newer call is not marked failed, nor put back', async () => {
    const api = await connected();
    await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: api.f });
    anotherInstance();
    // Pull A begins once the first call's lifetime is over, and waits on Toast, which will refuse it.
    const a = held(api.f, { refuse: true });
    const slow = liveService(db, owner(), 'oakland', { now: later(LIVE_TTL_MS + 10_000), fetchImpl: a.f });
    await a.waiting;
    // Pull B begins five seconds later, succeeds and is kept.
    const newer = later(LIVE_TTL_MS + 15_000);
    const b = await liveService(db, owner(), 'oakland', { now: newer, fetchImpl: api.f });
    expect(b.decision).toMatchObject({ state: 'fresh', at: newer.toISOString() });
    a.release();
    const answered = await slow;
    expect(answered).toMatchObject({ live: false, why: 'error' });
    const row = await keptRow();
    expect(row.at).toBe(newer.toISOString());
    expect(row.failed ?? null).toBeNull();
    const today = await loadLive(db, owner(), 'oakland', { now: later(LIVE_TTL_MS + 20_000), fetchImpl: api.f });
    expect(today.decision).toMatchObject({ state: 'fresh', why: null, at: newer.toISOString(), failedAt: null });
    // The reader whose pull failed is told the call that stands, as Today is.
    expect(answered.decision).toEqual(today.decision);
  });

  it('a pull that fails with nothing newer kept still marks the call it read as failed', async () => {
    const api = await connected();
    await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: api.f });
    anotherInstance();
    const at = later(LIVE_TTL_MS + 10_000);
    const a = held(api.f, { refuse: true });
    const slow = liveService(db, owner(), 'oakland', { now: at, fetchImpl: a.f });
    await a.waiting;
    a.release();
    expect((await slow).decision).toMatchObject({ state: 'stale', why: 'error', at: NOW.toISOString(), failedAt: at.toISOString() });
    expect(await keptRow()).toMatchObject({ at: NOW.toISOString(), failed: { at: at.toISOString() } });
  });
});

describe('what the call was worked out from is printed into it: a call whose inputs moved is never said to be fresh', () => {
  it('a floor rule saved after the call: Today says the call is stale, and Service works it out again at once', async () => {
    const f = await releaseNight();
    const first = await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: f });
    expect(first.decision).toMatchObject({ state: 'fresh', call: { mode: 'cut', at: 19 * 60 + 15, serversNow: 8 } });
    // The floor is raised to the eight servers on: the release is no longer allowed.
    await saveAction(db, owner(), { roomId: 'oakland', key: 'fences', value: { ...FENCES, f: { ...FENCES.f, minDinner: 8 } } });
    anotherInstance();
    // Today, ten minutes on, with nobody on Service since: the old call is shown with its time and said to be stale.
    const at = later(10 * 60_000);
    const today = await loadLive(db, owner(), 'oakland', { now: at, fetchImpl: f });
    expect(today.decision).toMatchObject({ state: 'stale', why: 'changed', at: NOW.toISOString(), time: '19:10', call: { mode: 'cut', at: 19 * 60 + 15 } });
    // Service at the same moment works the call out with the new floor; Today then gives that answer.
    const service = await liveService(db, owner(), 'oakland', { now: at, fetchImpl: f });
    expect(service.decision).toMatchObject({ state: 'fresh', why: null, at: at.toISOString(), call: { mode: 'quiet', why: 'floor' } });
    expect((await loadLive(db, owner(), 'oakland', { now: at, fetchImpl: f })).decision).toEqual(service.decision);
  });

  it('inside the kept call’s two minutes too: Service does not serve a call taken under the old floor', async () => {
    const f = await releaseNight();
    await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: f });
    await saveAction(db, owner(), { roomId: 'oakland', key: 'fences', value: { ...FENCES, f: { ...FENCES.f, minDinner: 8 } } });
    const at = later(30_000);
    expect((await loadLive(db, owner(), 'oakland', { now: at, fetchImpl: f })).decision).toMatchObject({ state: 'stale', why: 'changed', at: NOW.toISOString() });
    const service = await liveService(db, owner(), 'oakland', { now: at, fetchImpl: f });
    if (!service.live) throw new Error(`not live: ${service.why}`);
    expect(service.night.call).toMatchObject({ mode: 'quiet', why: 'floor' });
    expect(service.decision).toMatchObject({ state: 'fresh', at: at.toISOString() });
  });

  it('tonight’s release cancelled after the call: the call that still counts the release is stale', async () => {
    const f = await releaseNight();
    await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: f });
    const { task } = await approveCut(db, owner(), { roomId: 'oakland', date: '2026-10-29', at: '19:15' }, { now: NOW, fetchImpl: f });
    const withRelease = await liveService(db, owner(), 'oakland', { now: later(60_000), fetchImpl: f });
    if (!withRelease.live) throw new Error(`not live: ${withRelease.why}`);
    expect(withRelease.night.execution).not.toBeNull();
    expect((await loadLive(db, owner(), 'oakland', { now: later(70_000), fetchImpl: f })).decision).toMatchObject({ state: 'fresh', at: later(60_000).toISOString() });
    await updateTask(db, owner(), task.id, 'cancel', { was: 'open' });
    const at = later(90_000);
    expect((await loadLive(db, owner(), 'oakland', { now: at, fetchImpl: f })).decision).toMatchObject({ state: 'stale', why: 'changed', at: later(60_000).toISOString() });
    const service = await liveService(db, owner(), 'oakland', { now: at, fetchImpl: f });
    if (!service.live) throw new Error(`not live: ${service.why}`);
    expect(service.night.execution).toBeNull();
    expect((await loadLive(db, owner(), 'oakland', { now: at, fetchImpl: f })).decision).toEqual(service.decision);
  });

  it('a signal, an entry or a synced day that Covercast would forget its forecast for: the call taken before it is stale', async () => {
    const api = await connected();
    const changes: [string, () => Promise<unknown>][] = [
      ['a forecast signal', () => saveAction(db, owner(), { roomId: 'oakland', key: 'forecast.signals', value: { closures: [], events: [{ date: '2026-10-29', name: 'Street fair', lift: 10 }] } })],
      ['a data entry', () => commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [{ item: 'Salmon fillet', qty: 1, reason: 'trim', date: '2026-10-20' }] })],
      ['a synced day', () => db.update(posDays).set({ fetchedAt: later(0) }).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, 'oakland'), eq(posDays.day, '2026-10-22')))],
    ];
    let step = 0;
    for (const [what, change] of changes) {
      const taken = later(step * 5 * 60_000);
      const kept = await liveService(db, owner(), 'oakland', { now: taken, fresh: true, fetchImpl: api.f });
      expect(kept.decision, what).toMatchObject({ state: 'fresh', at: taken.toISOString() });
      await change();
      const at = new Date(taken.getTime() + 30_000);
      expect((await loadLive(db, owner(), 'oakland', { now: at, fetchImpl: api.f })).decision, what).toMatchObject({ state: 'stale', why: 'changed', at: taken.toISOString() });
      // Service takes a new call instead of serving the kept one, and Today follows it.
      const service = await liveService(db, owner(), 'oakland', { now: at, fetchImpl: api.f });
      expect(service.decision, what).toMatchObject({ state: 'fresh', at: at.toISOString() });
      expect((await loadLive(db, owner(), 'oakland', { now: at, fetchImpl: api.f })).decision, what).toEqual(service.decision);
      step++;
    }
  });

  it('another room’s rule, or reading the pages, changes nothing: the call stays fresh', async () => {
    const api = await connected();
    const first = await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: api.f });
    await saveAction(db, owner(), { roomId: 'berkeley', key: 'fences', value: { ...FENCES, f: { ...FENCES.f, minDinner: 8 } } });
    for (let i = 0; i < 3; i++) {
      anotherInstance();
      expect((await loadLive(db, owner(), 'oakland', { now: later(20_000 * (i + 1)), fetchImpl: api.f })).decision).toEqual(first.decision);
      expect((await liveService(db, owner(), 'oakland', { now: later(20_000 * (i + 1)), fetchImpl: api.f })).decision).toEqual(first.decision);
    }
  });

  it('a call kept with no print of its inputs is read as stale, never as fresh', async () => {
    const api = await connected();
    await liveService(db, owner(), 'oakland', { now: NOW, fetchImpl: api.f });
    const [row] = (await db.select().from(snapshots)).filter((s) => s.kind === 'service:dinner');
    const { print: _print, ...bare } = row!.data as Record<string, unknown>;
    await db.update(snapshots).set({ data: bare }).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, 'oakland'), eq(snapshots.kind, 'service:dinner')));
    expect((await loadLive(db, owner(), 'oakland', { now: later(30_000), fetchImpl: api.f })).decision).toMatchObject({ state: 'stale', why: 'changed', at: NOW.toISOString() });
  });
});
