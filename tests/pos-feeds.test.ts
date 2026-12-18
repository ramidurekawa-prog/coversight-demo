// POS feeds that need no Toast API key (server/pos-feeds.ts): Toast's nightly SFTP export, Square and Clover sign-in.
// Each lands days in pos_days and rebuilds the room's Toast summary with the same reader as every other lane; secrets
// are sealed and never leave the server (status, export, agents); a sign-in can't be started by one person or group
// and finished by another; and the nightly sync job runs them.
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { toCSV } from '../lib/data/ingest.js';
import { mapToastDay } from '../lib/data/toast-api.js';
import { dbStore } from '../server/agents/store';
import type { Db } from '../server/db/client';
import { inputs, notifications, posDays, snapshots, users } from '../server/db/schema';
import { jobTargets } from '../server/jobs';
import { createSampleOrg } from '../server/org';
import {
  connectSimphony, connectSpotOn, dayWindow, disconnectFeed, feedStatus, finishOAuth, makeKeyPair, mapLocations, payPeople, readState, savePayRates, saveToastSftp, signState, startOAuth, syncFeeds,
  SPOTON, syncOAuthFeed, syncToastSftp, toastSftpKey, type Sftp, type SftpOpen,
} from '../server/pos-feeds';
import { rebuildRoom } from '../server/pos-sync';
import { exportOrg } from '../server/team';
import { CLOVER_SAME_DAY, TOAST_SAME_DAY } from './helpers/pos-fixtures.js';
import { freshDb } from './helpers/db';

const NOW = new Date('2026-10-26T18:00:00Z'); // Mon Oct 26, 11 am Pacific
let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
const gm = () => ({ orgId, userId: 'u2', role: 'gm' as const, rooms: null });
const ENV = { CREDENTIALS_KEY: 'k'.repeat(40), BETTER_AUTH_SECRET: 's'.repeat(40), BETTER_AUTH_URL: 'https://app.example.test', SQUARE_APPLICATION_ID: 'sq0idp-app', SQUARE_APPLICATION_SECRET: 'sq0csp-secret', CLOVER_APP_ID: 'CLVAPP', CLOVER_APP_SECRET: 'clover-secret' };

// One RSA key for the whole file: making a 4096-bit key takes a moment.
let keys: { publicKey: string; privateKey: string };
beforeAll(async () => { keys = await makeKeyPair(); }, 60_000);
beforeEach(async () => {
  db = await freshDb();
  Object.assign(process.env, ENV);
  await db.insert(users).values([{ id: 'u1', name: 'O', email: 'o@example.com' }, { id: 'u2', name: 'G', email: 'g@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; });

const conn = async (kind: string) => (await db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, kind))))[0];
const daysOf = async (roomId: string) => db.select({ day: posDays.day, source: posDays.source }).from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, roomId)));
const toastInput = async (roomId: string) => (await db.select().from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.roomId, roomId), eq(inputs.kind, 'toast'), eq(inputs.undone, false))))[0];

/* ------------------------------------------------------------------ Toast nightly export */
/** Toast's export files for the fixture's Saturday, as CSV text. */
function exportCsvs() {
  const m = mapToastDay({ orders: TOAST_SAME_DAY.orders as never[], timeEntries: TOAST_SAME_DAY.timeEntries as never[], refs: TOAST_SAME_DAY.refs as never, tz: TOAST_SAME_DAY.tz });
  const csv = (rows: Record<string, string>[]) => toCSV(Object.keys(rows[0] ?? {}), rows) as string;
  return { 'ItemSelectionDetails.csv': csv(m.items), 'OrderDetails.csv': csv(m.orders), 'TimeEntries.csv': csv(m.time), 'PaymentDetails.csv': csv(m.payments), 'notes.txt': 'not a csv' } as Record<string, string>;
}
/** A fake of Toast's export server: export 'exp1' holds one night's folder. */
function fakeSftp({ refuse = false, folders = { '20261025': exportCsvs() } as Record<string, Record<string, string>> } = {}) {
  const seen: { username?: string; key?: string } = {};
  const open: SftpOpen = async ({ username, privateKey, host }) => {
    expect(host).toMatch(/transfer\.us-east-1\.amazonaws\.com$/);
    seen.username = username; seen.key = privateKey;
    if (refuse) throw Object.assign(new (await import('../server/pos-feeds')).FeedError('Toast refused the key.'));
    const s: Sftp = {
      async list(path) {
        const parts = path.split('/').filter(Boolean);
        if (parts[0] !== 'exp1') throw new (await import('../server/pos-feeds')).FeedError(`No folder ${path}`);
        if (parts.length === 1) return Object.keys(folders).map((name) => ({ name, size: 0, dir: true }));
        return Object.entries(folders[parts[1]!] ?? {}).map(([name, text]) => ({ name, size: text.length, dir: false }));
      },
      async read(path) { const [, f, name] = path.split('/').filter(Boolean); return Buffer.from(folders[f!]![name!]!); },
      end() {},
    };
    return s;
  };
  return { open, seen };
}

describe('Toast nightly export (SFTP)', () => {
  it('makes one key pair per group: the public key to show, the private one sealed', async () => {
    const { publicKey } = await toastSftpKey(db, owner(), { make: async () => keys });
    expect(publicKey).toMatch(/^ssh-rsa AAAA/);
    const row = await conn('conn.toast-sftp');
    const text = JSON.stringify(row!.data);
    expect(text).not.toMatch(/PRIVATE KEY/);
    expect(text).toMatch(/"privateSealed":"v1\./);
    // Asking again keeps the same key (it is already in Toast Web); only `fresh` replaces it.
    expect((await toastSftpKey(db, owner(), { make: async () => keys })).publicKey).toBe(publicKey);
    await expect(toastSftpKey(db, gm(), { make: async () => keys })).rejects.toThrow(/Only an owner/);
  }, 60_000);

  it('saves the username and export IDs, tries them, and the nightly run lands the days', async () => {
    await toastSftpKey(db, owner(), { make: async () => keys });
    const f = fakeSftp();
    await expect(saveToastSftp(db, owner(), { username: 'rosewood', exports: [{ exportId: 'exp1', roomId: 'nowhere' }] }, f.open)).rejects.toThrow(/no room 'nowhere'/);
    const checked = await saveToastSftp(db, owner(), { username: 'rosewood', exports: [{ exportId: 'exp1', roomId: 'oakland' }] }, f.open);
    expect(checked).toMatchObject({ ok: true, folders: 1, error: null });
    expect(f.seen.username).toBe('rosewood');
    expect(f.seen.key).toMatch(/PRIVATE KEY/); // unsealed only for the session

    const r = await syncToastSftp(db, orgId, { open: f.open, now: NOW });
    expect(r).toMatchObject({ ok: true, state: 'live' });
    expect(await daysOf('oakland')).toContainEqual({ day: '2026-10-24', source: 'toast-sftp' });
    const inp = await toastInput('oakland');
    expect(inp!.summary).toMatch(/^Toast nightly export · /);
    expect(inp!.userId).toBeNull();
    const status = await feedStatus(db, orgId);
    expect(status['toast-sftp']).toMatchObject({ username: 'rosewood', sync: { state: 'live' } });
    expect(JSON.stringify(status)).not.toMatch(/Sealed|PRIVATE/);
  }, 60_000);

  it('keeps the kitchen timings file and reads ticket times from it; a night without one keeps them', async () => {
    await toastSftpKey(db, owner(), { make: async () => keys });
    const kitchen = toCSV(['ID', 'Station', 'Fired Date', 'Fulfilled Date', 'Fulfillment Time'], [
      { ID: 'k1', Station: 'Grill', 'Fired Date': '10/24/26 6:10 PM', 'Fulfilled Date': '10/24/26 6:24 PM', 'Fulfillment Time': '0:14:00' },
      { ID: 'k2', Station: 'Grill', 'Fired Date': '10/24/26 7:05 PM', 'Fulfilled Date': '10/24/26 7:15 PM', 'Fulfillment Time': '0:10:00' },
      { ID: 'k3', Station: 'Saute', 'Fired Date': '10/24/26 7:20 PM', 'Fulfilled Date': '10/24/26 7:28 PM', 'Fulfillment Time': '0:08:00' },
    ]) as string;
    const withKitchen = fakeSftp({ folders: { '20261025': { ...exportCsvs(), 'KitchenTimings.csv': kitchen } } });
    await saveToastSftp(db, owner(), { username: 'rosewood', exports: [{ exportId: 'exp1', roomId: 'oakland' }] }, withKitchen.open);
    await syncToastSftp(db, orgId, { open: withKitchen.open, now: NOW });
    const tickets = ((await toastInput('oakland'))!.rows as { files: string[]; toast: { tickets?: { stations: [string, number][]; sat: (number | null)[] } } }[])[0]!;
    expect(tickets.files).toContain('kitchen');
    expect(tickets.toast.tickets!.stations).toEqual([['Grill', 67], ['Saute', 33]]);
    expect(tickets.toast.tickets!.sat.slice(1, 3)).toEqual([14, 9]); // 6 pm: 14 min; 7 pm: (10 + 8) / 2
    // The next night's folder has no kitchen file: what was read before is still there.
    await syncToastSftp(db, orgId, { open: fakeSftp().open, now: NOW });
    expect(((await toastInput('oakland'))!.rows as { toast: { tickets?: unknown } }[])[0]!.toast.tickets).toBeTruthy();
  }, 60_000);

  it('never replaces a day the Toast API sync pulled', async () => {
    await db.insert(posDays).values({ orgId, roomId: 'oakland', day: '2026-10-24', source: 'toast-api', items: [], orders: [{ 'Order Id': 'api' }], time: [], payments: [] });
    await toastSftpKey(db, owner(), { make: async () => keys });
    const f = fakeSftp();
    await saveToastSftp(db, owner(), { username: 'rosewood', exports: [{ exportId: 'exp1', roomId: 'oakland' }] }, f.open);
    await syncToastSftp(db, orgId, { open: f.open, now: NOW });
    const [d] = await db.select().from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, 'oakland'), eq(posDays.day, '2026-10-24')));
    expect(d!.source).toBe('toast-api');
  }, 60_000);

  it('a refused key is saved with why, and a failing run tells the owner once', async () => {
    await toastSftpKey(db, owner(), { make: async () => keys });
    const bad = fakeSftp({ refuse: true });
    const checked = await saveToastSftp(db, owner(), { username: 'rosewood', exports: [{ exportId: 'exp1', roomId: 'oakland' }] }, bad.open);
    expect(checked).toMatchObject({ ok: false, error: 'Toast refused the key.' });
    const r = await syncToastSftp(db, orgId, { open: bad.open, now: NOW });
    expect(r).toMatchObject({ ok: false, error: 'Toast refused the key.' });
    await syncToastSftp(db, orgId, { open: bad.open, now: NOW });
    const notes = await db.select().from(notifications).where(and(eq(notifications.orgId, orgId), eq(notifications.kind, 'pos.sync')));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.title).toBe('Toast nightly export stopped');
  }, 60_000);
});

/* ------------------------------------------------------------------ Square */
const usd = (amount: number) => ({ amount, currency: 'USD' });
const SQUARE_ORDERS = [
  { id: 'sq-1', location_id: 'LOC-1', state: 'COMPLETED', created_at: '2026-10-25T00:10:00Z', closed_at: '2026-10-25T01:22:00Z', source: { name: 'Square Point of Sale' }, metadata: { guests: '2' },
    line_items: [{ uid: 'a', name: 'Grilled Salmon', catalog_object_id: 'var-salmon', quantity: '2', base_price_money: usd(2800), gross_sales_money: usd(5600), total_discount_money: usd(0), total_tax_money: usd(574), total_money: usd(6174) }],
    total_money: usd(7614), total_tax_money: usd(574), total_discount_money: usd(0), total_tip_money: usd(1440) },
];
const SQUARE_PAYMENTS = [{ id: 'p1', order_id: 'sq-1', status: 'COMPLETED', created_at: '2026-10-25T01:22:00Z', amount_money: usd(6174), tip_money: usd(1440), total_money: usd(7614), team_member_id: 'TM-ana' }];
const SQUARE_SHIFTS = [{ id: 'sh-1', team_member_id: 'TM-ana', location_id: 'LOC-1', status: 'CLOSED', start_at: '2026-10-24T16:30:00-07:00', end_at: '2026-10-24T22:30:00-07:00', wage: { title: 'Server', hourly_rate: usd(1650) } }];

type Call = { url: string; method: string; body: Record<string, unknown> | null; auth: string | null };
function fakeSquare({ expiresAt = '2026-12-01T00:00:00Z', revoked = false } = {}) {
  const calls: Call[] = [];
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method: init?.method ?? 'GET', body, auth: (init?.headers as Record<string, string> | undefined)?.authorization ?? null });
    const path = new URL(url).pathname;
    if (path === '/oauth2/token') return json(body.grant_type === 'refresh_token' ? { access_token: 'sq-access-2', expires_at: '2027-01-01T00:00:00Z', merchant_id: 'M-123456' } : { access_token: 'sq-access-1', refresh_token: 'sq-refresh-1', expires_at: expiresAt, merchant_id: 'M-123456' });
    if (path === '/oauth2/revoke') return json({ success: true });
    if (revoked) return json({ errors: [{ code: 'UNAUTHORIZED' }] }, 401);
    if (path === '/v2/locations') return json({ locations: [{ id: 'LOC-1', name: 'Harbor Grill', timezone: 'America/Los_Angeles', status: 'ACTIVE' }, { id: 'LOC-OLD', name: 'Closed', status: 'INACTIVE' }] });
    if (path === '/v2/team-members/search') return json({ team_members: [{ id: 'TM-ana', given_name: 'Ana', family_name: 'Ruiz' }] });
    if (path === '/v2/catalog/list') return json({ objects: [{ type: 'CATEGORY', id: 'cat-food', category_data: { name: 'Food' } }, { type: 'ITEM', id: 'it-salmon', item_data: { category_id: 'cat-food', variations: [{ id: 'var-salmon' }] } }] });
    const day = (iso: string) => iso.slice(0, 10);
    if (path === '/v2/orders/search') {
      const start = body.query.filter.date_time_filter.closed_at.start_at as string;
      return json({ orders: dayWindow('2026-10-24', 'America/Los_Angeles').start.toISOString() === start ? SQUARE_ORDERS : [] });
    }
    if (path === '/v2/payments') return json({ payments: day(new URL(url).searchParams.get('begin_time')!) === '2026-10-24' ? SQUARE_PAYMENTS : [] });
    if (path === '/v2/labor/shifts/search') return json({ shifts: day(body.query.filter.start.start_at) === '2026-10-24' ? SQUARE_SHIFTS : [] });
    return json({ errors: [{ code: 'NOT_FOUND' }] }, 404);
  }) as typeof fetch;
  return { f, calls };
}

/* ------------------------------------------------------------------ Micros (Oracle Simphony) */
const SIM = { authHost: 'https://sim-idm.oraclecloud.com', appHost: 'sim-bi.oraclecloud.com', org: 'RSW', clientId: 'RSW.client-123', username: 'api-acct', password: 'api-pass-1' };
function fakeSimphony({ expiresIn = 14 * 86400 } = {}) {
  const calls: { url: string; body: string; auth: string | null }[] = [];
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = String(init?.body ?? '');
    calls.push({ url: String(input), body, auth: (init?.headers as Record<string, string> | undefined)?.authorization ?? null });
    const path = url.pathname;
    if (url.host === 'sim-idm.oraclecloud.com') {
      if (path.endsWith('/authorize')) return new Response('', { status: 302, headers: { 'set-cookie': 'sess=abc; Path=/' } });
      if (path.endsWith('/signin')) return new URLSearchParams(body).get('password') === 'api-pass-1' ? json({ success: true, redirectUrl: 'apiaccount://callback?code=the-code' }) : json({ success: false }, 401);
      if (path.endsWith('/token')) {
        const b = new URLSearchParams(body);
        if (b.get('grant_type') === 'refresh_token') return json({ id_token: 'sim-id-2', refresh_token: 'sim-refresh-2', expires_in: 14 * 86400 });
        return b.get('code') === 'the-code' && b.get('code_verifier') ? json({ id_token: 'sim-id-1', refresh_token: 'sim-refresh-1', expires_in: expiresIn }) : json({}, 400);
      }
    }
    if (url.host !== 'sim-bi.oraclecloud.com' || !path.startsWith('/bi/v1/RSW/')) return json({}, 404);
    const q = body ? JSON.parse(body) : {};
    const name = path.split('/').pop();
    if (name === 'getLocationDimensions') return json({ locations: [{ locRef: 'HG1', name: 'Harbor Grill', active: true, tz: 'America/Los_Angeles' }] });
    if (name === 'getMenuItemDimensions') return json({ menuItems: [{ num: 501, name: 'Grilled Salmon', majGrpName: 'Food', famGrpName: 'Mains' }] });
    if (name === 'getEmployeeDimensions') return json({ employees: [{ num: 7, fName: 'Ana', lName: 'Ruiz' }] });
    if (name === 'getOrderTypeDimensions') return json({ orderTypes: [{ num: 1, name: 'Dine In' }] });
    if (name === 'getJobCodeDimensions') return json({ jobCodes: [{ num: 3, name: 'Server' }] });
    if (name === 'getGuestChecks') return json({ guestChecks: q.clsdBusDt === '2026-10-24' ? [{ guestCheckId: 9001, chkNum: 41, opnUTC: '2026-10-25T02:00:00', clsdUTC: '2026-10-25T03:10:00', clsdFlag: true, gstCnt: 2, subTtl: 60, dscTtl: -4, chkTtl: 61.6, tipTotal: 11, taxes: [{ taxCollTtl: 5.6 }], tblName: '12', otNum: 1, empNum: 7,
      detailLines: [{ dspQty: 2, aggTtl: 60, detailUTC: '2026-10-25T02:05:00', menuItem: { miNum: 501 } }, { aggTtl: -4, discount: { dscNum: 1 } }, { aggTtl: 72.6, tenderMedia: { tmedNum: 2 } }] }] : [] });
    if (name === 'getTimeCardDetails') return json({ timeCardDetails: q.busDt === '2026-10-24' ? [{ empNum: 7, jcNum: 3, clkInUTC: '2026-10-24T23:00:00', clkOutUTC: '2026-10-25T05:00:00', regHrs: 6, regPay: 108 }] : [] });
    return json({}, 404);
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('Micros (Oracle Simphony)', () => {
  it('only ever calls an address that is Oracle’s, and only an owner can connect', async () => {
    const { f, calls } = fakeSimphony();
    for (const authHost of ['https://evil.example.com', 'http://sim-idm.oraclecloud.com', 'https://oraclecloud.com.evil.example', 'https://169.254.169.254']) {
      await expect(connectSimphony(db, owner(), { ...SIM, authHost }, f)).rejects.toThrow(/isn’t an Oracle one/);
    }
    await expect(connectSimphony(db, owner(), { ...SIM, appHost: 'https://localhost:5432' }, f)).rejects.toThrow(/isn’t an Oracle one/);
    await expect(connectSimphony(db, gm(), SIM, f)).rejects.toThrow(/Only an owner/);
    expect(calls).toEqual([]);
    await expect(connectSimphony(db, owner(), { ...SIM, password: 'wrong' }, f)).rejects.toThrow(/didn’t accept that API account/);
    expect(await conn('conn.simphony')).toBeUndefined();
  });

  it('signs in with the API account, keeps tokens sealed and never the password, and pulls days like every other lane', async () => {
    const { f, calls } = fakeSimphony();
    expect(await connectSimphony(db, owner(), SIM, f)).toMatchObject({ connected: true, locations: 1 });
    const stored = JSON.stringify((await conn('conn.simphony'))!.data);
    expect(stored).not.toMatch(/api-pass-1|sim-id-1|sim-refresh-1|api-acct/);
    expect(calls.find((c) => c.url.includes('/signin'))!.body).toMatch(/orgname=RSW/);

    await mapLocations(db, owner(), 'simphony', [{ id: 'HG1', roomId: 'oakland' }]);
    const run = await syncOAuthFeed(db, orgId, 'simphony', { fetchImpl: f, now: NOW, maxDays: 5, sleep: async () => {} });
    expect(run).toMatchObject({ ok: true, state: 'backfilling' });
    expect(calls.filter((c) => c.url.includes('/bi/v1/')).every((c) => c.auth === 'Bearer sim-id-1')).toBe(true);
    const [sat] = await db.select().from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, 'oakland'), eq(posDays.day, '2026-10-24')));
    expect(sat!.source).toBe('simphony-api');
    expect(sat!.orders).toEqual([expect.objectContaining({ '# of Guests': '2', Server: 'Ana Ruiz' })]);
    expect((sat!.items as Record<string, string>[])[0]).toMatchObject({ 'Menu Item': 'Grilled Salmon', 'Sales Category': 'Food' });
    expect((await toastInput('oakland'))!.summary).toMatch(/^Micros sync · /);
    const st = await feedStatus(db, orgId);
    expect(st.simphony).toMatchObject({ locations: [{ id: 'HG1', roomId: 'oakland' }], sync: { state: 'backfilling' } });
    expect(JSON.stringify(st)).not.toMatch(/sim-id|sim-refresh|Sealed|api-pass/);
    expect(JSON.stringify(await exportOrg(db, owner()))).not.toMatch(/sim-id|sim-refresh|conn\.simphony|api-pass/);
  });

  it('renews the sign-in by itself before it runs out', async () => {
    const { f, calls } = fakeSimphony({ expiresIn: 3600 });
    await connectSimphony(db, owner(), SIM, f);
    await mapLocations(db, owner(), 'simphony', [{ id: 'HG1', roomId: 'oakland' }]);
    await syncOAuthFeed(db, orgId, 'simphony', { fetchImpl: f, now: new Date(), maxDays: 2, sleep: async () => {} }); // an hour left on the clock
    expect(calls.some((c) => c.url.endsWith('/token') && /grant_type=refresh_token/.test(c.body) && /refresh_token=sim-refresh-1/.test(c.body))).toBe(true);
    expect(calls.filter((c) => c.url.includes('/getGuestChecks')).every((c) => c.auth === 'Bearer sim-id-2')).toBe(true);
  });
});

describe('Square sign-in', () => {
  it('Connect goes to Square with the app, the read-only scopes and a signed state', () => {
    const { url } = startOAuth(owner(), 'square');
    const u = new URL(url);
    expect(u.origin).toBe('https://connect.squareup.com');
    expect(u.searchParams.get('client_id')).toBe('sq0idp-app');
    expect(u.searchParams.get('scope')).toMatch(/ORDERS_READ/);
    expect(u.searchParams.get('scope')).not.toMatch(/WRITE/);
    expect(u.searchParams.get('redirect_uri')).toBe('https://app.example.test/api/pos/callback/square/');
    expect(readState(u.searchParams.get('state')!)).toEqual({ orgId, userId: 'u1', provider: 'square' });
    expect(() => startOAuth(gm(), 'square')).toThrow(/Only an owner/);
  });

  it('is not switched on without its keys: says so, and the files still work', async () => {
    delete process.env.SQUARE_APPLICATION_SECRET;
    expect(() => startOAuth(owner(), 'square')).toThrow(/isn’t switched on/);
    expect((await feedStatus(db, orgId)).on).toEqual({ 'toast-sftp': true, square: false, clover: true, simphony: true, spoton: true });
  });

  it('refuses a state that was changed, ran out, or belongs to someone else', async () => {
    const { f } = fakeSquare();
    const good = signState({ orgId, userId: 'u1', provider: 'square' });
    const forged = `${good.split('.')[0]}x.${good.split('.')[1]}`;
    await expect(finishOAuth(db, owner(), 'square', { code: 'c', state: forged }, f)).rejects.toThrow(/ran out or wasn’t started here/);
    const old = signState({ orgId, userId: 'u1', provider: 'square', exp: Date.now() - 1 });
    await expect(finishOAuth(db, owner(), 'square', { code: 'c', state: old }, f)).rejects.toThrow(/ran out/);
    const other = signState({ orgId, userId: 'u2', provider: 'square' });
    await expect(finishOAuth(db, owner(), 'square', { code: 'c', state: other }, f)).rejects.toThrow(/someone else/);
    await expect(finishOAuth(db, owner(), 'clover', { code: 'c', state: good }, f)).rejects.toThrow(/ran out or wasn’t started here/);
    expect(await conn('conn.square')).toBeUndefined();
  });

  it('keeps the tokens sealed, lists the locations, and the run lands Square days through the same reader', async () => {
    const { f, calls } = fakeSquare();
    const r = await finishOAuth(db, owner(), 'square', { code: 'the-code', state: signState({ orgId, userId: 'u1', provider: 'square' }) }, f);
    expect(r).toMatchObject({ connected: true, locations: 1, matched: 0 }); // three rooms: the owner picks
    expect(calls[0]!.body).toMatchObject({ client_id: 'sq0idp-app', client_secret: 'sq0csp-secret', code: 'the-code', grant_type: 'authorization_code' });
    const stored = JSON.stringify((await conn('conn.square'))!.data);
    expect(stored).not.toMatch(/sq-access-1|sq-refresh-1/);
    expect(await syncOAuthFeed(db, orgId, 'square', { fetchImpl: f, now: NOW })).toMatchObject({ skipped: /Match a Square location/ });

    await expect(mapLocations(db, owner(), 'square', [{ id: 'LOC-1', roomId: 'nowhere' }])).rejects.toThrow(/no room/);
    await mapLocations(db, owner(), 'square', [{ id: 'LOC-1', roomId: 'oakland' }]);
    const run = await syncOAuthFeed(db, orgId, 'square', { fetchImpl: f, now: NOW, maxDays: 5, sleep: async () => {} });
    expect(run).toMatchObject({ ok: true, state: 'backfilling' });
    expect(calls.filter((c) => c.url.includes('/v2/')).every((c) => c.auth === 'Bearer sq-access-1')).toBe(true);
    const days = await daysOf('oakland');
    expect(days.filter((d) => d.source === 'square-api').map((d) => d.day).sort()).toEqual(['2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26']);
    const [sat] = await db.select().from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, 'oakland'), eq(posDays.day, '2026-10-24')));
    expect(sat!.orders).toEqual([expect.objectContaining({ 'Order Id': 'sq-1', '# of Guests': '2', Server: 'Ana Ruiz' })]);
    expect((sat!.items as Record<string, string>[])[0]).toMatchObject({ 'Menu Item': 'Grilled Salmon', 'Sales Category': 'Food' });
    expect((await toastInput('oakland'))!.summary).toMatch(/^Square sync · /);
    const st = await feedStatus(db, orgId);
    expect(st.square).toMatchObject({ merchant: '…3456', locations: [{ id: 'LOC-1', roomId: 'oakland' }], sync: { state: 'backfilling' } });
    expect(JSON.stringify(st)).not.toMatch(/sq-access|sq-refresh|Sealed/);
  });

  it('renews a token that runs out within a day, and a revoked one stops the feed with why', async () => {
    const soon = fakeSquare({ expiresAt: '2026-10-27T00:00:00Z' });
    await finishOAuth(db, owner(), 'square', { code: 'c', state: signState({ orgId, userId: 'u1', provider: 'square' }) }, soon.f);
    await mapLocations(db, owner(), 'square', [{ id: 'LOC-1', roomId: 'oakland' }]);
    await syncOAuthFeed(db, orgId, 'square', { fetchImpl: soon.f, now: NOW, maxDays: 3, sleep: async () => {} });
    expect(soon.calls.some((c) => c.body?.grant_type === 'refresh_token' && c.body.refresh_token === 'sq-refresh-1')).toBe(true);
    expect(soon.calls.filter((c) => c.url.includes('/v2/orders')).every((c) => c.auth === 'Bearer sq-access-2')).toBe(true);

    const gone = fakeSquare({ revoked: true });
    const r = await syncOAuthFeed(db, orgId, 'square', { fetchImpl: gone.f, now: NOW, maxDays: 3, sleep: async () => {} });
    expect(r).toMatchObject({ ok: false, error: /Tap Connect again/ });
    expect((await feedStatus(db, orgId)).square!.sync.state).toBe('failing');
  });

  it('disconnect gives the access back and deletes the tokens; only an owner can', async () => {
    const { f, calls } = fakeSquare();
    await finishOAuth(db, owner(), 'square', { code: 'c', state: signState({ orgId, userId: 'u1', provider: 'square' }) }, f);
    await expect(disconnectFeed(db, gm(), 'square', f)).rejects.toThrow(/Only an owner/);
    expect(await disconnectFeed(db, owner(), 'square', f)).toEqual({ removed: true });
    expect(calls.at(-1)).toMatchObject({ url: 'https://connect.squareup.com/oauth2/revoke', auth: 'Client sq0csp-secret' });
    expect(await conn('conn.square')).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ Clover */
function fakeClover() {
  const calls: Call[] = [];
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url: String(input), method: init?.method ?? 'GET', body, auth: (init?.headers as Record<string, string> | undefined)?.authorization ?? null });
    if (url.pathname === '/oauth/v2/token') return json({ access_token: 'clv-access', refresh_token: 'clv-refresh', access_token_expiration: Date.parse('2026-12-01T00:00:00Z') / 1000, refresh_token_expiration: Date.parse('2027-12-01T00:00:00Z') / 1000 });
    const base = '/v3/merchants/MERCH1234567';
    const p = url.pathname.slice(base.length);
    const from = Number((url.searchParams.getAll('filter')[0] ?? '').split('>=')[1]);
    const sat = from === dayWindow('2026-10-24', 'America/Los_Angeles').start.getTime();
    if (p === '') return json({ id: 'MERCH1234567', name: 'Harbor Grill', properties: { timezone: 'America/Los_Angeles' } });
    if (p === '/employees') return json({ elements: CLOVER_SAME_DAY.employees });
    if (p === '/items') return json({ elements: [{ id: 'it-salmon', categories: { elements: [{ name: 'Food' }] } }] });
    if (p === '/orders') return json({ elements: sat ? CLOVER_SAME_DAY.orders : [] });
    if (p === '/payments') return json({ elements: sat ? CLOVER_SAME_DAY.payments : [] });
    if (p === '/shifts') return json({ elements: sat ? CLOVER_SAME_DAY.shifts : [] });
    return json({ message: 'not found' }, 404);
  }) as typeof fetch;
  return { f, calls };
}

describe('Clover sign-in', () => {
  it('connects one merchant as one location and lands its days', async () => {
    const { url } = startOAuth(owner(), 'clover');
    expect(new URL(url).origin).toBe('https://www.clover.com');
    const { f, calls } = fakeClover();
    await expect(finishOAuth(db, owner(), 'clover', { code: 'c', state: signState({ orgId, userId: 'u1', provider: 'clover' }) }, f)).rejects.toThrow(/which merchant/);
    const r = await finishOAuth(db, owner(), 'clover', { code: 'c', merchantId: 'MERCH1234567', state: signState({ orgId, userId: 'u1', provider: 'clover' }) }, f);
    expect(r).toMatchObject({ connected: true, locations: 1 });
    expect(calls[0]).toMatchObject({ url: 'https://api.clover.com/oauth/v2/token', body: { client_id: 'CLVAPP', client_secret: 'clover-secret', code: 'c' } });
    expect(JSON.stringify((await conn('conn.clover'))!.data)).not.toMatch(/clv-access|clv-refresh/);
    await mapLocations(db, owner(), 'clover', [{ id: 'MERCH1234567', roomId: 'berkeley' }]);
    const run = await syncOAuthFeed(db, orgId, 'clover', { fetchImpl: f, now: NOW, maxDays: 3, sleep: async () => {} });
    expect(run).toMatchObject({ ok: true });
    const [sat] = await db.select().from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, 'berkeley'), eq(posDays.day, '2026-10-24')));
    expect(sat!.source).toBe('clover-api');
    expect((sat!.orders as unknown[]).length).toBe(5);
    expect((await toastInput('berkeley'))!.summary).toMatch(/^Clover sync · /);
  });

  it('guests are estimated from the mains and marked; pay comes from rates only the owner types', async () => {
    const { f } = fakeClover();
    await finishOAuth(db, owner(), 'clover', { code: 'c', merchantId: 'MERCH1234567', state: signState({ orgId, userId: 'u1', provider: 'clover' }) }, f);
    await mapLocations(db, owner(), 'clover', [{ id: 'MERCH1234567', roomId: 'berkeley' }]);
    await syncOAuthFeed(db, orgId, 'clover', { fetchImpl: f, now: NOW, maxDays: 3, sleep: async () => {} });
    type T = { toast: { guestsEstimated?: { checks: number; of: number }; history?: { covers: number | null; coversMissing?: number; labour: number | null }[] } };
    const before = ((await toastInput('berkeley'))!.rows as T[])[0]!.toast;
    // Clover sent no guest count: every live check is estimated, the weeks have guests, and the room says so.
    expect(before.guestsEstimated!.checks).toBe(before.guestsEstimated!.of);
    expect(before.history!.every((h) => (h.covers ?? 0) > 0 && !h.coversMissing)).toBe(true);
    expect(before.history!.every((h) => !h.labour)).toBe(true);
    // Pay: only an owner sees the list or saves it; the people are the ones Clover clocked with no pay.
    await expect(payPeople(db, gm())).rejects.toThrow(/Only an owner/);
    const people = await payPeople(db, owner());
    expect(people.length).toBeGreaterThan(0);
    expect(people.every((p) => p.rate === null)).toBe(true);
    await expect(savePayRates(db, owner(), [{ name: people[0]!.name, rate: 5000 }])).rejects.toThrow(/up to \$300/);
    const saved = await savePayRates(db, owner(), people.map((p) => ({ name: p.name, rate: 20 })), NOW);
    expect(saved.every((p) => p.rate === 20)).toBe(true);
    const after = ((await toastInput('berkeley'))!.rows as T[])[0]!.toast;
    expect(after.history!.some((h) => (h.labour ?? 0) > 0)).toBe(true);
    // Anyone in the group sees a count, never the names or rates.
    const st = await feedStatus(db, orgId);
    expect(st.clover).toMatchObject({ payRates: people.length });
    expect(JSON.stringify(st)).not.toContain(people[0]!.name);
    // Any rebuild of the room uses them (a dropped file, another feed), not only Clover's own run.
    await db.update(inputs).set({ undone: true }).where(and(eq(inputs.orgId, orgId), eq(inputs.roomId, 'berkeley'), eq(inputs.kind, 'toast')));
    expect(await rebuildRoom(db, orgId, 'berkeley', '2026-10-26', 'Clover sync')).toMatchObject({ ok: true, changed: true });
    expect(((await toastInput('berkeley'))!.rows as T[])[0]!.toast.history!.some((h) => (h.labour ?? 0) > 0)).toBe(true);
    // The nightly run keeps using them, and a blank clears a person.
    await syncOAuthFeed(db, orgId, 'clover', { fetchImpl: f, now: NOW, maxDays: 3, sleep: async () => {} });
    expect(((await toastInput('berkeley'))!.rows as T[])[0]!.toast.history!.some((h) => (h.labour ?? 0) > 0)).toBe(true);
    expect((await savePayRates(db, owner(), people.map((p) => ({ name: p.name, rate: null })), NOW)).every((p) => p.rate === null)).toBe(true);
  }, 60_000);
});

/* ------------------------------------------------------------------ secrets stay in, and the job runs them */
describe('every feed', () => {
  it('stays out of the group’s export and the agents’ facts, and an agent can’t write one', async () => {
    const { f } = fakeSquare();
    await finishOAuth(db, owner(), 'square', { code: 'c', state: signState({ orgId, userId: 'u1', provider: 'square' }) }, f);
    await toastSftpKey(db, owner(), { make: async () => keys });
    const out = await exportOrg(db, owner());
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/accessSealed|refreshSealed|privateSealed|conn\.square|conn\.toast-sftp/);
    expect((out as { connections: { pos: { square: unknown } } }).connections.pos.square).toMatchObject({ merchant: '…3456' });
    const store = dbStore(db, orgId, { now: NOW });
    const facts = await store.facts();
    expect(JSON.stringify(facts)).not.toMatch(/Sealed|conn\./);
  }, 60_000);

  it('the nightly sync job runs for a group whose only feed is one of these', async () => {
    await toastSftpKey(db, owner(), { make: async () => keys });
    expect(await jobTargets(db, 'sync')).toContain(orgId);
    const all = await syncFeeds(db, orgId, { now: NOW });
    expect(all).toMatchObject({ 'toast-sftp': { skipped: /isn’t set up/ }, square: { skipped: /isn’t connected/ }, clover: { skipped: /isn’t connected/ }, simphony: { skipped: /isn’t connected/ } });
  }, 60_000);
});

/* ------------------------------------------------------------------ SpotOn (POS Export API) */
describe('SpotOn', () => {
  const KEY = 'spoton-key-0123456789abcdef';
  const item = (name: string, pre: number, off: number, tax: string, extra: object = {}) => ({ name, quantity: '1', preDiscountsAmount: String(pre), discountsAmount: String(off), postDiscountsAmount: (pre - off).toFixed(2), taxesAmount: tax, ...extra });
  const ORDER = {
    id: 'o1', deleted: false, tableNumber: '12', createdAt: '2026-10-25T02:05:00Z', closedAt: '2026-10-25T03:20:00Z', orderTypeName: 'Dine In', ownerInfo: { employeeId: 'e1', employeeName: 'Ana Ruiz' },
    checks: [{
      gratuityAmount: '3.02', items: [], voidedItems: [], surcharges: [{ amount: '3.02' }],
      guests: [
        { name: 'Guest 1', items: [item('Soup', 1.1, 0, '0.08'), item('Chicken Salad', 9.29, 4.64, '0.37', { modifiers: [{ text: 'Add Bacon', preDiscountsAmount: '1.00', discountsAmount: '0', postDiscountsAmount: '1.00', taxesAmount: '0.07' }] })], voidedItems: [item('Fries', 5, 0, '0')] },
        { name: 'Guest 2', items: [item('Steak', 20, 0, '1.61')], voidedItems: [] },
      ],
      payments: [{ amount: '38.69', tipAmount: '6.00', createdAt: '2026-10-25T03:19:00Z', employeeId: 'e1', employeeName: 'Ana Ruiz' }],
    }],
  };
  const LABOR = [{ employeeId: 'e1', employeeFullName: 'Ana Ruiz', jobPositionName: 'Server', inAt: '2026-10-24T23:00:00Z', outAt: '2026-10-25T08:30:00Z', regularSecondsWorked: 28800, overtimeSecondsWorked: 5400, regularPayRateAmount: '18.00', totalPayAmount: '184.50' }];
  function fakeSpotOn({ status = 200, odd = false } = {}) {
    const calls: { url: string; key: string | null; auth: string | null }[] = [];
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const h = new Headers(init?.headers);
      calls.push({ url: url.toString(), key: h.get('x-api-key'), auth: h.get('authorization') });
      expect(url.origin).toBe('https://restaurantapi.spoton.com');
      if (status !== 200) return new Response('{}', { status });
      const path = url.pathname.replace('/posexport/v1', '');
      if (path === '/locations/loc-1') return Response.json({ id: 'loc-1', name: 'Harbor Grill', deleted: false });
      if (path === '/locations/loc-1/orders') {
        if (odd) return Response.json({ orders: [] });
        const a = url.searchParams.get('createdAtStart')!, b = url.searchParams.get('createdAtEnd')!;
        expect(a).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/); // no milliseconds
        return Response.json(ORDER.createdAt >= a && ORDER.createdAt < b ? [ORDER] : []);
      }
      if (path === '/locations/loc-1/reports/labor') return Response.json(url.searchParams.get('businessDateKey') === '20261024' ? LABOR : []);
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    return { f, calls };
  }

  it('checks each location with SpotOn, seals the key and never shows it', async () => {
    const { f, calls } = fakeSpotOn();
    await expect(connectSpotOn(db, gm(), { apiKey: KEY, locationIds: ['loc-1'] }, f)).rejects.toThrow(/Only an owner/);
    await expect(connectSpotOn(db, owner(), { apiKey: 'short', locationIds: ['loc-1'] }, f)).rejects.toThrow(/doesn’t look like/);
    await expect(connectSpotOn(db, owner(), { apiKey: KEY, locationIds: ['loc/../x'] }, f)).rejects.toThrow(/letters, numbers and dashes/);
    expect(calls).toHaveLength(0);
    await expect(connectSpotOn(db, owner(), { apiKey: KEY, locationIds: ['loc-1'] }, fakeSpotOn({ status: 401 }).f)).rejects.toThrow(/didn’t accept that API key/);
    await expect(connectSpotOn(db, owner(), { apiKey: KEY, locationIds: ['loc-1'] }, fakeSpotOn({ status: 403 }).f)).rejects.toThrow(/can’t read location loc-1/);
    await expect(connectSpotOn(db, owner(), { apiKey: KEY, locationIds: ['loc-9'] }, f)).rejects.toThrow(/no location loc-9/);
    expect(await conn('conn.spoton')).toBeUndefined();
    const r = await connectSpotOn(db, owner(), { apiKey: KEY, locationIds: ['loc-1'] }, f);
    expect(r).toMatchObject({ connected: true, locations: 1 });
    expect(calls.at(-1)).toMatchObject({ url: `${SPOTON.base}/locations/loc-1`, key: KEY, auth: null });
    expect(JSON.stringify((await conn('conn.spoton'))!.data)).not.toContain(KEY);
    expect(JSON.stringify(await feedStatus(db, orgId))).not.toMatch(/spoton-key|Sealed/);
    expect(JSON.stringify(await exportOrg(db, owner()))).not.toMatch(/spoton-key|conn\.spoton/);
  });

  it('the nightly run lands the day with guests, the table, the voided item, pay and overtime', async () => {
    const { f, calls } = fakeSpotOn();
    await connectSpotOn(db, owner(), { apiKey: KEY, locationIds: ['loc-1'] }, f);
    await mapLocations(db, owner(), 'spoton', [{ id: 'loc-1', roomId: 'oakland' }]);
    const run = await syncOAuthFeed(db, orgId, 'spoton', { fetchImpl: f, now: NOW, maxDays: 5, sleep: async () => {} });
    expect(run).toMatchObject({ ok: true });
    expect(calls.every((c) => c.key === KEY && c.auth === null && c.url.startsWith(`${SPOTON.base}/`))).toBe(true);
    // SpotOn refuses a window that ends less than five minutes ago: no call ever asks past six minutes before now.
    const ends = calls.map((c) => new URL(c.url).searchParams.get('createdAtEnd')).filter(Boolean) as string[];
    expect(ends.length).toBeGreaterThan(0);
    expect(ends.every((e) => Date.parse(e) <= NOW.getTime() - 5 * 60_000)).toBe(true);
    expect(ends).toContain('2026-10-26T17:54:00Z'); // today's window stops six minutes ago
    const [sat] = await db.select().from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, 'oakland'), eq(posDays.day, '2026-10-24')));
    expect(sat!.source).toBe('spoton-api');
    const order = (sat!.orders as Record<string, string>[])[0]!;
    expect(order).toMatchObject({ '# of Guests': '2', Table: '12', Server: 'Ana Ruiz', Amount: '26.75', 'Discount Amount': '4.64' }); // 1.10 + (4.65 + 1.00 bacon) + 20.00
    expect((sat!.items as Record<string, string>[]).find((i) => i['Menu Item'] === 'Fries')).toMatchObject({ 'Void?': 'true' });
    expect((sat!.time as Record<string, string>[])[0]).toMatchObject({ Employee: 'Ana Ruiz', 'Job Title': 'Server', Wage: '18.00', 'Regular Hours': '8', 'Overtime Hours': '1.5', 'Total Pay': '184.50' });
    expect((await toastInput('oakland'))!.summary).toMatch(/^SpotOn sync · /);
  }, 60_000);

  it('a reply that isn’t SpotOn’s shape is refused, never read as an empty day', async () => {
    const ok = fakeSpotOn();
    await connectSpotOn(db, owner(), { apiKey: KEY, locationIds: ['loc-1'] }, ok.f);
    await mapLocations(db, owner(), 'spoton', [{ id: 'loc-1', roomId: 'oakland' }]);
    const run = await syncOAuthFeed(db, orgId, 'spoton', { fetchImpl: fakeSpotOn({ odd: true }).f, now: NOW, maxDays: 2, sleep: async () => {} });
    expect(run).toMatchObject({ ok: false, error: expect.stringMatching(/shape/) });
    expect((await daysOf('oakland')).filter((d) => d.source === 'spoton-api')).toHaveLength(0);
  }, 60_000);
});

/* ------------------------------------------------------------------ overtime for a POS with no split */
describe('overtime when the POS sends hours only', () => {
  it('is worked out from the clock rows when the room is rebuilt; a split the POS sent is left alone', async () => {
    const m = mapToastDay({ orders: TOAST_SAME_DAY.orders as never[], timeEntries: TOAST_SAME_DAY.timeEntries as never[], refs: TOAST_SAME_DAY.refs as never, tz: TOAST_SAME_DAY.tz });
    // Mon Oct 19 to Sat Oct 24: six 8-hour days for one server, 8 hours past 40, with no split from the POS.
    const shift = (d: string) => ({ Employee: 'Pat Long', 'Job Title': 'Server', 'In Date': `${d} 10:00:00`, 'Out Date': `${d} 18:00:00`, Wage: '18.00', 'Regular Hours': '', 'Overtime Hours': '', 'Payable Hours': '8', 'Total Hours': '8', 'Total Pay': '144.00' });
    const time = ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24'].map(shift);
    await db.insert(posDays).values({ orgId, roomId: 'oakland', day: '2026-10-24', source: 'clover-api', items: m.items, orders: m.orders, time, payments: m.payments });
    expect(await rebuildRoom(db, orgId, 'oakland', '2026-10-26', 'Clover sync')).toMatchObject({ ok: true });
    const ot = ((await toastInput('oakland'))!.rows as { toast: { ot: Record<string, number[]> } }[])[0]!.toast.ot;
    expect(Object.values(ot).flat().reduce((a, b) => a + b, 0)).toBe(480); // 8 hours, in minutes
  }, 60_000);
});
