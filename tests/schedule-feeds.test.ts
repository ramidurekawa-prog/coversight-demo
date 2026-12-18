// Scheduling tools besides 7shifts (server/schedule-feeds.ts): Homebase, Toast Scheduling (Sling), HotSchedules
// (Fourth) and Square Shifts. Each is checked against the tool, stored sealed, and read into the same shift shape as
// 7shifts, so Today's "servers on" and the nightly schedule history work the same whichever tool a group uses.
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../server/db/client';
import { staffConnections, stdShifts, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { finishOAuth, mapLocations, signState } from '../server/pos-feeds';
import { checkSchedule } from '../server/schedule-feeds';
import { checkScheduleTool, connectScheduleTool, disconnectSevenShifts, pullSchedules, pullStaff, staffStatus } from '../server/sevenshifts';
import { unseal } from '../server/toast-conn';
import { freshDb } from './helpers/db';

const NOW = new Date('2026-10-27T18:00:00Z'); // Tue Oct 27, 11 am Pacific
const DAY = '2026-10-27', TZ = 'America/Los_Angeles';
let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
const gm = () => ({ orgId, userId: 'u2', role: 'gm' as const, rooms: null });
const ENV = { CREDENTIALS_KEY: 'k'.repeat(40), BETTER_AUTH_SECRET: 's'.repeat(40), BETTER_AUTH_URL: 'https://app.example.test', SQUARE_APPLICATION_ID: 'sq0idp-app', SQUARE_APPLICATION_SECRET: 'sq0csp-secret' };

beforeEach(async () => {
  db = await freshDb();
  Object.assign(process.env, ENV);
  await db.insert(users).values([{ id: 'u1', name: 'O', email: 'o@example.com' }, { id: 'u2', name: 'G', email: 'g@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; });

type Call = { url: string; method: string; auth: string | null; body: string };
const json = (b: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', ...headers } });
/** A fake of one tool: `route(path, url, call)` answers, every call is recorded. */
function fake(route: (path: string, url: URL, call: Call) => Response) {
  const calls: Call[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const call = { url: String(input), method: init?.method ?? 'GET', auth: (init?.headers as Record<string, string> | undefined)?.authorization ?? null, body: String(init?.body ?? '') };
    calls.push(call);
    return route(url.pathname, url, call);
  }) as unknown as typeof fetch;
  return { f, calls };
}
const row = async () => (await db.select().from(staffConnections).where(eq(staffConnections.orgId, orgId)))[0]!;
const scheduled = async () => db.select().from(stdShifts).where(and(eq(stdShifts.orgId, orgId), eq(stdShifts.kind, 'scheduled')));
/** Tuesday dinner, 5 pm to 10 pm Pacific. */
const START = '2026-10-28T00:00:00Z', END = '2026-10-28T05:00:00Z';

describe('Homebase', () => {
  const homebase = (key = 'hb-key-0123456789') => fake((path, _u, call) => {
    if (call.auth !== `Bearer ${key}`) return json({ error: 'unauthorized' }, 401);
    if (path === '/api/public/locations') return json([{ uuid: 'loc-a', name: 'Harbor Grill' }]);
    if (path === '/api/public/locations/loc-a/shifts') return json([
      { id: 1, user_id: 4, role: 'Server', start_at: START, end_at: END, published: true },
      { id: 2, user_id: 5, role: 'Cook', start_at: START, end_at: END, published: true },
      { id: 3, user_id: null, role: 'Server', start_at: START, end_at: END, published: true },
    ]);
    return json({}, 404);
  });

  it('checks the key, stores it sealed, and Today reads who is on', async () => {
    const api = homebase();
    const creds = { apiKey: 'hb-key-0123456789' };
    const check = await checkScheduleTool(db, owner(), { provider: 'homebase', creds }, api.f);
    expect(check).toMatchObject({ ok: true, locations: [{ id: 'loc-a', name: 'Harbor Grill' }], roles: [{ id: 'Server' }, { id: 'Cook' }] });
    expect(JSON.stringify(check)).not.toMatch(/hb-key/);
    const body = { provider: 'homebase', creds, locations: [{ locationId: 'loc-a', roomId: 'oakland' }], serverRoles: ['Server'] };
    await expect(connectScheduleTool(db, gm(), body, api.f)).rejects.toThrow(/Only an owner/);
    await expect(connectScheduleTool(db, owner(), { ...body, locations: [{ locationId: 'elsewhere', roomId: 'oakland' }] }, api.f)).rejects.toThrow(/isn’t visible/);
    expect((await connectScheduleTool(db, owner(), body, api.f)).connected).toBe(true);
    const r = await row();
    expect(r.provider).toBe('homebase');
    expect(r.tokenSealed).not.toMatch(/hb-key/);
    expect(JSON.parse(unseal(r.tokenSealed))).toEqual(creds);
    expect(JSON.stringify(await staffStatus(db, orgId))).not.toMatch(/hb-key|Sealed/);

    const pulled = await pullStaff(db, orgId, 'oakland', DAY, TZ, { fetchImpl: api.f, now: NOW });
    expect(pulled).toMatchObject({ ok: true });
    // One assigned server at dinner: the cook is another role and the open shift has nobody on it.
    expect(Math.max(...(pulled as { staff: number[] }).staff)).toBe(1);
  });

  it('a refused key says so and connects nothing; a key that stops working marks the connection failing', async () => {
    const bad = await checkScheduleTool(db, owner(), { provider: 'homebase', creds: { apiKey: 'wrong-key-0123456789' } }, homebase().f);
    expect(bad).toMatchObject({ ok: false, error: /didn’t accept that API key/ });
    expect(await staffStatus(db, orgId)).toBeNull();

    const api = homebase();
    await connectScheduleTool(db, owner(), { provider: 'homebase', creds: { apiKey: 'hb-key-0123456789' }, locations: [{ locationId: 'loc-a', roomId: 'oakland' }] }, api.f);
    const r = await pullStaff(db, orgId, 'oakland', DAY, TZ, { fetchImpl: homebase('rotated-key-0123456789').f, now: NOW });
    expect(r).toMatchObject({ ok: false, error: /Homebase/ });
    expect(await staffStatus(db, orgId)).toMatchObject({ status: 'failing' });
  });

  it('the nightly schedule history keeps its shifts under the tool’s own prefix', async () => {
    const api = homebase();
    await connectScheduleTool(db, owner(), { provider: 'homebase', creds: { apiKey: 'hb-key-0123456789' }, locations: [{ locationId: 'loc-a', roomId: 'oakland' }] }, api.f);
    expect(await pullSchedules(db, orgId, { fetchImpl: api.f, now: NOW })).toMatchObject({ ok: true, rooms: { oakland: { shifts: 2 } } });
    const refs = (await scheduled()).map((s) => s.employeeRef).sort();
    expect(refs).toEqual(['homebase:4', 'homebase:5']);
  });
});

describe('Toast Scheduling (Sling)', () => {
  const sling = () => fake((path, url, call) => {
    if (path === '/v1/account/login') return JSON.parse(call.body).password === 'right-pass' ? json({}, 200, { authorization: 'sling-session-1' }) : json({}, 401);
    if (call.auth !== 'sling-session-1') return json({}, 401);
    if (path === '/v1/account/session') return json({ org: { id: 900 }, user: { id: 12 } });
    if (path === '/v1/groups') return json([{ id: 31, type: 'location', name: 'Harbor Grill' }, { id: 41, type: 'position', name: 'Server' }, { id: 42, type: 'position', name: 'Cook' }]);
    if (path === '/v1/calendar/900/users/12') {
      expect(url.searchParams.get('dates')).toMatch(/^2026-10-27T.*\/2026-10-28T/);
      return json([
        { id: 's1', type: 'shift', status: 'published', dtstart: START, dtend: END, user: { id: 7 }, location: { id: 31 }, position: { id: 41 } },
        { id: 's2', type: 'shift', status: 'planning', dtstart: START, dtend: END, user: { id: 8 }, location: { id: 31 }, position: { id: 41 } },
        { id: 's3', type: 'shift', status: 'published', dtstart: START, dtend: END, user: { id: 9 }, location: { id: 99 }, position: { id: 41 } },
        { id: 'l1', type: 'leave', status: 'published', dtstart: START, dtend: END, user: { id: 7 }, location: { id: 31 } },
      ]);
    }
    return json({}, 404);
  });

  it('signs in once and keeps only Sling’s session: the password is never stored', async () => {
    const api = sling();
    const creds = { email: 'boss@example.com', password: 'right-pass' };
    expect(await checkScheduleTool(db, owner(), { provider: 'sling', creds: { ...creds, password: 'nope' } }, api.f)).toMatchObject({ ok: false, error: /didn’t accept that email and password/ });
    const out = await connectScheduleTool(db, owner(), { provider: 'sling', creds, locations: [{ locationId: '31', roomId: 'oakland' }], serverRoles: ['41'] }, api.f);
    expect(out.connected).toBe(true);
    const r = await row();
    expect(r.companyId).toBe('900');
    const kept = unseal(r.tokenSealed);
    expect(JSON.parse(kept)).toEqual({ token: 'sling-session-1', userId: '12' });
    expect(kept).not.toMatch(/right-pass|boss@example\.com/);

    const pulled = await pullStaff(db, orgId, 'oakland', DAY, TZ, { fetchImpl: api.f, now: NOW });
    // One published shift here: the unpublished one, the other location's and the time off don't count.
    expect(Math.max(...(pulled as { staff: number[] }).staff)).toBe(1);
  });
});

describe('HotSchedules (Fourth)', () => {
  const fourth = () => fake((path, url, call) => {
    if (call.auth !== `Basic ${Buffer.from('api-user:api-pass').toString('base64')}`) return json({}, 401);
    if (path === '/rosewood/shifts') {
      expect(url.searchParams.get('fromDate')).toMatch(/^\d{8}$/);
      return json([
        { locationTnAId: 'T1', locationName: 'Harbor Grill', fourthAccountId: 'A1', roleName: 'Server', startDateTime: '2026-10-28T00:00:00', endDateTime: '2026-10-28T05:00:00' },
        { locationTnAId: 'T2', locationName: 'Other', fourthAccountId: 'A2', roleName: 'Server', startDateTime: '2026-10-28T00:00:00', endDateTime: '2026-10-28T05:00:00' },
      ]);
    }
    return json({}, 404);
  });
  const creds = { rootUrl: 'https://api.fourth.com/rosewood/', username: 'api-user', password: 'api-pass' };

  it('only ever calls an address that is Fourth’s', async () => {
    const api = fourth();
    for (const rootUrl of ['https://evil.example.com/x', 'http://api.fourth.com/x', 'https://fourth.com.evil.example/x', 'https://user:pw@api.fourth.com/x', 'https://169.254.169.254/latest']) {
      expect(await checkSchedule(db, orgId, 'fourth', { ...creds, rootUrl }, api.f)).toMatchObject({ ok: false, error: /isn’t a Fourth or HotSchedules address/ });
    }
    expect(api.calls).toEqual([]);
  });

  it('reads its times as UTC and counts the shift at the matched location', async () => {
    const api = fourth();
    expect(await checkScheduleTool(db, owner(), { provider: 'fourth', creds: { ...creds, password: 'wrong' } }, api.f)).toMatchObject({ ok: false, error: /didn’t accept that username and password/ });
    await connectScheduleTool(db, owner(), { provider: 'fourth', creds, locations: [{ locationId: 'T1', roomId: 'oakland' }] }, api.f);
    expect((await row()).tokenSealed).not.toMatch(/api-pass/);
    const pulled = await pullStaff(db, orgId, 'oakland', DAY, TZ, { fetchImpl: api.f, now: NOW });
    expect(Math.max(...(pulled as { staff: number[] }).staff)).toBe(1);
  });
});

describe('Square Shifts', () => {
  const square = () => fake((path, _u, call) => {
    if (path === '/oauth2/token') return json({ access_token: 'sq-access-1', refresh_token: 'sq-refresh-1', expires_at: '2026-12-01T00:00:00Z', merchant_id: 'M-123456' });
    if (path === '/v2/locations') return json({ locations: [{ id: 'LOC-1', name: 'Harbor Grill', timezone: TZ, status: 'ACTIVE' }] });
    if (call.auth !== 'Bearer sq-access-1') return json({}, 401);
    if (path === '/v2/team-members/jobs') return json({ jobs: [{ id: 'J-server', title: 'Server' }] });
    if (path === '/v2/labor/scheduled-shifts/search') {
      expect(JSON.parse(call.body).query.filter).toMatchObject({ location_ids: ['LOC-1'], scheduled_shift_statuses: ['PUBLISHED'] });
      return json({ scheduled_shifts: [{ id: 'SS1', published_shift_details: { team_member_id: 'TM-ana', job_id: 'J-server', start_at: START, end_at: END } }, { id: 'SS2', draft_shift_details: { start_at: START, end_at: END } }] });
    }
    return json({}, 404);
  });

  it('needs Square connected first, then reads the schedule through the same sign-in with nothing more to type', async () => {
    const api = square();
    expect(await checkScheduleTool(db, owner(), { provider: 'square', creds: {} }, api.f)).toMatchObject({ ok: false, error: /Connect Square first/ });
    await finishOAuth(db, owner(), 'square', { code: 'c', state: signState({ orgId, userId: 'u1', provider: 'square' }) }, api.f);
    await mapLocations(db, owner(), 'square', [{ id: 'LOC-1', roomId: 'oakland' }]);
    expect(await checkScheduleTool(db, owner(), { provider: 'square', creds: {} }, api.f)).toMatchObject({ ok: true, locations: [{ id: 'LOC-1' }], roles: [{ id: 'J-server', name: 'Server' }] });
    await connectScheduleTool(db, owner(), { provider: 'square', creds: {}, locations: [{ locationId: 'LOC-1', roomId: 'oakland' }], serverRoles: ['J-server'] }, api.f);
    expect(unseal((await row()).tokenSealed)).toBe('{}'); // the tokens stay with the Square connection
    const pulled = await pullStaff(db, orgId, 'oakland', DAY, TZ, { fetchImpl: api.f, now: NOW });
    expect(Math.max(...(pulled as { staff: number[] }).staff)).toBe(1);
  });
});

describe('whichever tool', () => {
  it('an unknown tool is refused, and disconnect deletes what was stored', async () => {
    expect(await checkScheduleTool(db, owner(), { provider: 'deputy', creds: {} })).toMatchObject({ ok: false });
    const api = fake((path) => (path === '/api/public/locations' ? json([{ uuid: 'loc-a', name: 'Harbor Grill' }]) : json([])));
    await connectScheduleTool(db, owner(), { provider: 'homebase', creds: { apiKey: 'hb-key-0123456789' }, locations: [{ locationId: 'loc-a', roomId: 'oakland' }] }, api.f);
    await disconnectSevenShifts(db, owner());
    expect(await staffStatus(db, orgId)).toBeNull();
  });
});
