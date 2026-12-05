// One staffing call per room and service, on every page (B4.2). Service works
// tonight's call out; Today's tonight tile answers with that same call. These
// fail when the two routes can answer with different covers, a different call
// or a different time for the same room, when a second server instance works
// the call out again instead of reading the one kept, or when an old or absent
// call is not said to be one. The same idea as tests/consistency.test.js, on
// the two server reads behind `/api/page/service` and `/api/page/today/live`.
import { beforeEach, afterEach, describe, expect, it } from 'vitest';

import { LIVE } from '../lib/data/live.js';
import { mapToastDay } from '../lib/data/toast-api.js';
import { saveAction } from '../server/actions';
import type { Db } from '../server/db/client';
import { posDays, snapshots, users } from '../server/db/schema';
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

async function connected() {
  const api = fakeToastApi();
  await connectToast(db, owner(), { host: 'ws-api.toasttab.com', clientId: 'client-abcdef', secret: 'super-secret-value', restaurants: [{ guid: GUID, roomId: 'oakland' }] }, api.f);
  for (const day of ['2026-10-22', '2026-10-15', '2026-10-08']) {
    const m = mapToastDay({ orders: ordersFor(day) as never[], timeEntries: timeFor(day) as never[], refs: refs as never, tz: 'America/Los_Angeles' });
    await db.insert(posDays).values({ orgId, roomId: 'oakland', day, items: m.items, orders: m.orders, time: m.time, payments: m.payments });
  }
  return api;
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
    const api = fakeToastApi();
    // Tonight: eight servers clocked in at 4 pm, against busy comparable Thursdays, so one fewer is safe.
    const eight = Array.from({ length: 8 }, (_, i) => ({ guid: `te${i}`, employeeReference: { guid: `s${i}` }, jobReference: { guid: 'j1' }, inDate: '2026-10-29T23:00:00.000Z', regularHours: 0, hourlyWage: 18 }));
    const f = (async (url: string, init?: RequestInit) => (String(url).includes('/labor/v1/timeEntries') && String(url).includes('20261029')
      ? new Response(JSON.stringify(eight), { headers: { 'content-type': 'application/json' } })
      : api.f(url, init))) as unknown as typeof fetch;
    await connectToast(db, owner(), { host: 'ws-api.toasttab.com', clientId: 'client-abcdef', secret: 'super-secret-value', restaurants: [{ guid: GUID, roomId: 'oakland' }] }, f);
    await saveAction(db, owner(), { roomId: 'oakland', key: 'fences', value: { version: 2, f: { minDinner: 2, minAny: 2, cutBy: '9:00 pm', lockHours: 24, maxPrice: 8, priceGap: 6, maxPar: 15 }, al: { push: true, sms: true, email: false, onePerService: true, quiet: true } } });
    for (const day of ['2026-10-22', '2026-10-15', '2026-10-08']) {
      const shift = Date.parse(`${day}T12:00:00Z`) - Date.parse('2026-10-24T12:00:00Z');
      const orders = ordersFor('2026-10-24').map((o) => ({ ...o, openedDate: new Date(Date.parse(o.openedDate) + shift).toISOString() }));
      const m = mapToastDay({ orders: orders as never[], timeEntries: [], refs: refs as never, tz: 'America/Los_Angeles' });
      await db.insert(posDays).values({ orgId, roomId: 'oakland', day, items: [], orders: m.orders, time: [], payments: [] });
    }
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
