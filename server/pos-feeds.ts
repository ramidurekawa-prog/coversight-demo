// POS feeds that need no Toast API key: Toast's nightly SFTP export, and Square and Clover connected with their own
// "Connect" sign-in (OAuth). Each one lands days in pos_days, beside the Toast API sync and the dropped exports, and
// rebuilds the room's Toast summary with the same reader (server/pos-sync.ts rebuildRoom → lib/data/toast.js). No
// figure is computed differently by feed.
//
//   Toast nightly export  Toast writes the export CSVs to its SFTP server every night, one folder per day
//                         ({export id}/{YYYYMMDD}/), kept 7 days. Coversight makes a key pair per group: the owner
//                         adds the public key in Toast Web (Reports > Settings > SSH keys) and types the username
//                         Toast support gives them. Each night the last 7 folders are read; days a Toast API sync
//                         already holds stay the sync's. 13 weeks of history come from one dropped export.
//   Square, Clover        The owner taps Connect, signs in on Square or Clover and comes back. Tokens are sealed
//                         (CREDENTIALS_KEY) and refreshed before they run out. 13 weeks are backfilled, 35 days a
//                         run, newest first; after that each run re-pulls the last two days and today. Field names
//                         are from each API's reference pages: confirm on a sandbox before the first restaurant.
//
// Switched on by keys in Vercel's env, never typed into a page: SQUARE_APPLICATION_ID + SQUARE_APPLICATION_SECRET
// (SQUARE_ENV=sandbox for the test site), CLOVER_APP_ID + CLOVER_APP_SECRET (CLOVER_REGION us|eu|la|sandbox). Without
// them the buttons say so and the dropped files keep working. The SFTP feed needs only CREDENTIALS_KEY.
//
// Connections are kept in `snapshots` (room '' , kind conn.*), so this needed no migration. Every secret in them is
// sealed; exportOrg and the agents' store leave conn.* out, and status() never returns a secret.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { gunzipSync } from 'node:zlib';
import { and, eq, gte, inArray, like, lt } from 'drizzle-orm';
import { z } from 'zod';

import { adaptDay } from '../lib/data/pos/index.js';
import { toExportRows } from '../lib/data/pos/canonical.js';
import { spotOnExportInput } from '../lib/data/pos/spoton.js';
import { parseCSV } from '../lib/data/ingest.js';
import { localStamp } from '../lib/data/toast-api.js';
import { BUSINESS_DAY_HOURS, detectToastFile } from '../lib/data/toast.js';
import { exportDays } from '../lib/data/upload-days.js';
import { booksStatus } from './books-feeds';
import type { Db } from './db/client';
import { auditLog, posDays, rawPayloads, rooms, snapshots } from './db/schema';
import { dataChanged } from './invalidate';
import { notify } from './notify';
import { InputError } from './org';
import { unpricedPeople } from '../lib/data/pos/pay.js';
import { addDays, planDays, rebuildRoom, SYNC } from './pos-sync';
import { AuthError, can, type Viewer } from './session';
import { finishRun, keepRaw, startRun, storeDay, type Lane } from './storage';
import { seal, unseal } from './toast-conn';

export type Provider = 'toast-sftp' | 'square' | 'clover' | 'simphony' | 'spoton';
export const PROVIDERS: Provider[] = ['toast-sftp', 'square', 'clover', 'simphony', 'spoton'];
type ApiProvider = Exclude<Provider, 'toast-sftp'>;
export const CONN_PREFIX = 'conn.';
const kindOf = (p: Provider) => `${CONN_PREFIX}${p}`;
const DEFAULT_TZ = 'America/Los_Angeles';
const LABEL: Record<Provider, string> = { 'toast-sftp': 'Toast nightly export', square: 'Square sync', clover: 'Clover sync', simphony: 'Micros sync', spoton: 'SpotOn sync' };
const NAME: Record<Provider, string> = { 'toast-sftp': 'Toast nightly export', square: 'Square', clover: 'Clover', simphony: 'Micros (Oracle Simphony)', spoton: 'SpotOn' };
const SOURCE: Record<Provider, Lane> = { 'toast-sftp': 'toast-sftp', square: 'square-api', clover: 'clover-api', simphony: 'simphony-api', spoton: 'spoton-api' };

type Fetch = typeof fetch;
type V = Pick<Viewer, 'orgId' | 'userId' | 'role'>;
type SyncState = { state: 'off' | 'backfilling' | 'live' | 'failing'; at: string | null; error: string | null; rooms: Record<string, { days: number; newest: string | null; missing: number }> };
const NO_SYNC: SyncState = { state: 'off', at: null, error: null, rooms: {} };

type ToastSftpConn = { provider: 'toast-sftp'; publicKey: string; privateSealed: string; username: string | null; exports: { exportId: string; roomId: string }[]; checked: { at: string; ok: boolean; folders: number; error: string | null } | null; sync: SyncState; by: string | null };
type Location = { id: string; name: string; tz: string; roomId: string | null };
/** `hosts` and `org`: Simphony only (each customer has its own Oracle addresses and enterprise short name). */
type OAuthConn = { /** Hourly rates the owner typed for a POS that keeps none (Clover), by the POS's spelling of the name. */ payRates?: Record<string, number>; provider: ApiProvider; hosts?: { auth: string; app: string }; org?: string; env: string; merchantId: string; accessSealed: string; refreshSealed: string | null; accessExpires: string | null; refreshExpires: string | null; locations: Location[]; sync: SyncState; by: string | null; at: string };
type Conn = ToastSftpConn | OAuthConn;

export class FeedError extends Error {
  override name = 'FeedError';
}

// ── the store (snapshots, group row) ─────────────────────────────────────────
async function readConn<T extends Conn>(db: Db, orgId: string, p: Provider): Promise<T | null> {
  const [row] = await db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, ''), eq(snapshots.kind, kindOf(p))));
  return (row?.data as T | undefined) ?? null;
}
async function writeConn(db: Db, orgId: string, c: Conn) {
  await db.insert(snapshots).values({ orgId, roomId: '', kind: kindOf(c.provider), data: c }).onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data: c, at: new Date() } });
}
/** Groups with any feed connected (the nightly sync job runs for them). */
export async function feedOrgs(db: Db) {
  return [...new Set((await db.select({ id: snapshots.orgId }).from(snapshots).where(and(eq(snapshots.roomId, ''), like(snapshots.kind, `${CONN_PREFIX}%`)))).map((r) => r.id))];
}

// ── what is switched on ──────────────────────────────────────────────────────
const SQUARE_HOSTS = { production: { auth: 'https://connect.squareup.com', api: 'https://connect.squareup.com' }, sandbox: { auth: 'https://connect.squareupsandbox.com', api: 'https://connect.squareupsandbox.com' } } as const;
const CLOVER_HOSTS = {
  us: { auth: 'https://www.clover.com', api: 'https://api.clover.com' },
  eu: { auth: 'https://www.eu.clover.com', api: 'https://api.eu.clover.com' },
  la: { auth: 'https://www.la.clover.com', api: 'https://api.la.clover.com' },
  sandbox: { auth: 'https://sandbox.dev.clover.com', api: 'https://apisandbox.dev.clover.com' },
} as const;
/** The Square-Version these calls were written against. */
export const SQUARE_VERSION = '2025-01-23';
export const SQUARE_SCOPES = ['MERCHANT_PROFILE_READ', 'ORDERS_READ', 'PAYMENTS_READ', 'ITEMS_READ', 'EMPLOYEES_READ', 'TIMECARDS_READ'];

function squareApp() {
  const id = process.env.SQUARE_APPLICATION_ID, secret = process.env.SQUARE_APPLICATION_SECRET;
  if (!id || !secret) return null;
  const env = process.env.SQUARE_ENV === 'sandbox' ? 'sandbox' : 'production';
  return { id, secret, env, ...SQUARE_HOSTS[env] };
}
function cloverApp() {
  const id = process.env.CLOVER_APP_ID, secret = process.env.CLOVER_APP_SECRET;
  if (!id || !secret) return null;
  const r = (process.env.CLOVER_REGION ?? 'us').toLowerCase();
  const env = (r in CLOVER_HOSTS ? r : 'us') as keyof typeof CLOVER_HOSTS;
  return { id, secret, env, ...CLOVER_HOSTS[env] };
}
const canStore = () => (process.env.CREDENTIALS_KEY ?? '').length >= 32;
export function switchedOn() {
  return { 'toast-sftp': canStore(), square: canStore() && !!squareApp(), clover: canStore() && !!cloverApp(), simphony: canStore(), spoton: canStore() } as Record<Provider, boolean>;
}
export function appUrl(path: string) {
  const base = process.env.BETTER_AUTH_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:3000');
  return `${base.replace(/\/$/, '')}${path}`;
}
export const callbackUrl = (p: 'square' | 'clover') => appUrl(`/api/pos/callback/${p}/`);

// ── status: what anyone in the group may see ─────────────────────────────────
export async function feedStatus(db: Db, orgId: string) {
  const [t, s, c, m, so] = await Promise.all([readConn<ToastSftpConn>(db, orgId, 'toast-sftp'), readConn<OAuthConn>(db, orgId, 'square'), readConn<OAuthConn>(db, orgId, 'clover'), readConn<OAuthConn>(db, orgId, 'simphony'), readConn<OAuthConn>(db, orgId, 'spoton')]);
  const oauth = (x: OAuthConn | null) => x && { merchant: `…${x.merchantId.slice(-4)}`, env: x.env, connectedAt: x.at, locations: x.locations.map(({ id, name, tz, roomId }) => ({ id, name, tz, roomId })), sync: x.sync };
  return {
    on: switchedOn(),
    'toast-sftp': t && { publicKey: t.publicKey, username: t.username, exports: t.exports, checked: t.checked, sync: t.sync, host: TOAST_SFTP.host },
    square: oauth(s),
    // How many people have a typed pay rate: the count only. Names and rates go to the owner alone (payPeople).
    clover: oauth(c) && { ...oauth(c)!, payRates: Object.keys(c!.payRates ?? {}).length },
    simphony: oauth(m) && { ...oauth(m)!, org: m!.org ?? '' },
    spoton: oauth(so),
    // What a POS doesn't hold (invoices from MarginEdge; server/books-feeds.ts).
    books: await booksStatus(db, orgId),
  };
}

// ── owner checks ─────────────────────────────────────────────────────────────
function owner(v: V, what: string) {
  if (!can(v.role, 'group.own')) throw new AuthError(403, `Only an owner can ${what}.`);
  if (!canStore()) throw new InputError('CREDENTIALS_KEY isn’t set on the server (32+ characters), so a connection can’t be stored safely.');
}
async function roomIds(db: Db, orgId: string) {
  return (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, orgId))).map((r) => r.id).filter((id) => id !== 'all');
}

// ══ Toast nightly export (SFTP) ══════════════════════════════════════════════
export const TOAST_SFTP = {
  /** Toast's export server (doc.toasttab.com, "Accessing the Toast data export SFTP server"). */
  host: 's-9b0f88558b264dfda.server.transfer.us-east-1.amazonaws.com',
  port: 22,
  /** Toast keeps each night's folder this many days. */
  keepsDays: 7,
  /** The export files the summary reads; anything else in the folder is left. */
  files: ['ItemSelectionDetails.csv', 'OrderDetails.csv', 'TimeEntries.csv', 'PaymentDetails.csv'],
  maxFileBytes: 200 * 1024 * 1024,
} as const;

/** The little an SFTP session needs to do here. Tests pass a fake. */
export type Sftp = { list(path: string): Promise<{ name: string; size: number; dir: boolean }[]>; read(path: string): Promise<Buffer>; end(): void };
export type SftpOpen = (o: { host: string; port: number; username: string; privateKey: string }) => Promise<Sftp>;

/** The real client (ssh2, pure JS path). Loaded only when a run needs it. */
export const openSftp: SftpOpen = async ({ host, port, username, privateKey }) => {
  const { Client } = await import('ssh2');
  const conn = new Client();
  type Wrapper = import('ssh2').SFTPWrapper;
  const sftp = await new Promise<Wrapper>((resolve, reject) => {
    const t = setTimeout(() => { conn.end(); reject(new FeedError('Toast’s export server didn’t answer in 20 seconds.')); }, 20_000);
    conn.on('ready', () => conn.sftp((err, s) => { clearTimeout(t); if (err) reject(new FeedError('Signed in, but the file service didn’t open.')); else resolve(s); }));
    conn.on('error', (e: Error & { level?: string }) => {
      clearTimeout(t);
      reject(new FeedError(e.level === 'client-authentication' ? 'Toast refused the key. Check the username and that the public key is added in Toast Web under Reports > Settings > SSH keys.' : 'Couldn’t reach Toast’s export server.'));
    });
    conn.connect({ host, port, username, privateKey, readyTimeout: 20_000 });
  });
  return {
    list: (path) => new Promise((resolve, reject) => sftp.readdir(path, (err, l) => (err ? reject(new FeedError(`No folder ${path} on Toast’s export server. Check the export ID.`)) : resolve(l.map((f) => ({ name: f.filename, size: f.attrs.size, dir: (f.attrs.mode & 0o170000) === 0o040000 })))))),
    read: (path) => new Promise((resolve, reject) => sftp.readFile(path, (err, b) => (err ? reject(new FeedError(`Couldn’t read ${path}.`)) : resolve(b)))),
    end: () => conn.end(),
  };
};

/** A fresh key pair (RSA 4096, OpenSSH format: Toast's own instructions use RSA). */
export async function makeKeyPair() {
  const { utils } = await import('ssh2');
  const k = utils.generateKeyPairSync('rsa', { bits: 4096, comment: 'coversight-toast-export' });
  return { publicKey: k.public.trim(), privateKey: k.private };
}

const EXPORT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const sftpInput = z.object({
  username: z.string().trim().min(2, 'Type the username Toast support gave you.').max(100).regex(/^[A-Za-z0-9._@-]+$/, 'That username has characters Toast doesn’t use.'),
  exports: z.array(z.object({ exportId: z.string().trim().regex(EXPORT_ID, 'An export ID is letters and numbers, as in the folder name Toast gives.'), roomId: z.string().min(1).max(60) })).min(1, 'Add the export ID for at least one restaurant.').max(20),
});

/** Make (or keep) the group's key pair. Returns the public key to paste into Toast Web. */
export async function toastSftpKey(db: Db, v: V, { fresh = false, make = makeKeyPair }: { fresh?: boolean; make?: typeof makeKeyPair } = {}) {
  owner(v, 'set up the Toast nightly export');
  const had = await readConn<ToastSftpConn>(db, v.orgId, 'toast-sftp');
  if (had && !fresh) return { publicKey: had.publicKey };
  const k = await make();
  const c: ToastSftpConn = { provider: 'toast-sftp', publicKey: k.publicKey, privateSealed: seal(k.privateKey), username: had?.username ?? null, exports: had?.exports ?? [], checked: null, sync: had?.sync ?? NO_SYNC, by: v.userId };
  await writeConn(db, v.orgId, c);
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'pos.key', detail: { provider: 'toast-sftp', fresh } });
  return { publicKey: k.publicKey };
}

/** Look at what Toast has written: the date folders under each export. */
async function toastFolders(sftp: Sftp, exportId: string) {
  return (await sftp.list(`/${exportId}`)).filter((f) => /^\d{8}$/.test(f.name)).map((f) => f.name).sort();
}

/** Save the username and export IDs, then try them. Saved either way, so a key Toast hasn't taken yet can be tried again. */
export async function saveToastSftp(db: Db, v: V, raw: unknown, open: SftpOpen = openSftp) {
  owner(v, 'set up the Toast nightly export');
  const p = sftpInput.safeParse(raw);
  if (!p.success) throw new InputError(p.error.issues[0]?.message ?? 'invalid input');
  const have = await roomIds(db, v.orgId);
  const bad = p.data.exports.find((e) => !have.includes(e.roomId));
  if (bad) throw new InputError(`no room '${bad.roomId}' in this group`);
  const ids = p.data.exports.map((e) => e.exportId);
  if (new Set(ids).size !== ids.length) throw new InputError('Each export ID once, please.');
  const c = await readConn<ToastSftpConn>(db, v.orgId, 'toast-sftp');
  if (!c) throw new InputError('Make the key first, then add it in Toast Web.');
  c.username = p.data.username;
  c.exports = p.data.exports;
  c.checked = await testToastSftp(c, open);
  await writeConn(db, v.orgId, c);
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'pos.connected', detail: { provider: 'toast-sftp', exports: c.exports.length, ok: c.checked.ok } });
  return c.checked;
}

async function testToastSftp(c: ToastSftpConn, open: SftpOpen) {
  const at = new Date().toISOString();
  let sftp: Sftp | null = null;
  try {
    sftp = await open({ host: TOAST_SFTP.host, port: TOAST_SFTP.port, username: c.username!, privateKey: unseal(c.privateSealed) });
    let folders = 0;
    for (const e of c.exports) folders += (await toastFolders(sftp, e.exportId)).length;
    return { at, ok: true, folders, error: folders ? null : 'Connected. Toast hasn’t written a nightly export yet: the first one lands after tonight’s close.' };
  } catch (e) {
    return { at, ok: false, folders: 0, error: e instanceof FeedError ? e.message : 'Couldn’t reach Toast’s export server.' };
  } finally {
    sftp?.end();
  }
}

/** One night's run: read the last 7 folders per export and keep their days. */
export async function syncToastSftp(db: Db, orgId: string, { open = openSftp, now = new Date() }: { open?: SftpOpen; now?: Date } = {}) {
  const c = await readConn<ToastSftpConn>(db, orgId, 'toast-sftp');
  if (!c || !c.username || !c.exports.length) return { skipped: 'Toast nightly export isn’t set up.' };
  let sftp: Sftp | null = null;
  const rooms: SyncState['rooms'] = {};
  try {
    sftp = await open({ host: TOAST_SFTP.host, port: TOAST_SFTP.port, username: c.username, privateKey: unseal(c.privateSealed) });
    for (const e of c.exports) {
      const runId = await startRun(db, { orgId, roomId: e.roomId, lane: 'toast-sftp' });
      const folders = (await toastFolders(sftp, e.exportId)).slice(-TOAST_SFTP.keepsDays);
      const files: { kind: string; rows: Record<string, string>[]; name: string }[] = [];
      const rejected: { day?: string; reason: string }[] = [];
      for (const f of folders) {
        const list = await sftp.list(`/${e.exportId}/${f}`);
        for (const file of list.filter((x) => !x.dir && /\.csv$/i.test(x.name)).sort((a, b) => a.name.localeCompare(b.name))) {
          if (file.size > TOAST_SFTP.maxFileBytes) { rejected.push({ reason: `${f}/${file.name} is over ${TOAST_SFTP.maxFileBytes / 1048576} MB; skipped.` }); continue; }
          const text = (await sftp.read(`/${e.exportId}/${f}/${file.name}`)).toString('utf8');
          const parsed = parseCSV(text) as { headers: string[]; rows: Record<string, string>[] };
          const kind = detectToastFile(parsed.headers ?? []);
          if (!kind) continue;
          // Kitchen timings have no place in a POS day: the file is kept as sent and read back below.
          if (kind !== 'kitchen') files.push({ kind, rows: parsed.rows, name: `${f}/${file.name}` });
          await keepRaw(db, { orgId, roomId: e.roomId, source: 'toast-sftp', kind, day: `${f.slice(0, 4)}-${f.slice(4, 6)}-${f.slice(6, 8)}`, body: text, contentType: 'text/csv', runId }).catch((err) => rejected.push({ reason: `Not stored: ${String(err?.message ?? err).slice(0, 200)}` }));
        }
      }
      const days = exportDays(files) as { day: string; items: object[]; orders: object[]; time: object[]; payments: object[] }[];
      const kept = await keepDays(db, orgId, e.roomId, 'toast-sftp', days);
      const today = localStamp(now.toISOString(), DEFAULT_TZ).slice(0, 10);
      if (kept.length) await rebuildRoom(db, orgId, e.roomId, today, LABEL['toast-sftp'], { kitchen: await keptKitchen(db, orgId, e.roomId, today) });
      await finishRun(db, runId, { ok: true, days: kept, counts: { folders: folders.length, files: files.length, days: kept.length }, rejected });
      rooms[e.roomId] = { days: kept.length, newest: kept.at(-1) ?? null, missing: 0 };
      if (kept.length) dataChanged(orgId, e.roomId);
    }
  } catch (e) {
    return failed(db, orgId, c, e instanceof FeedError ? e.message : 'The nightly export run hit an unexpected error. The next run will try again.', now);
  } finally {
    sftp?.end();
  }
  return succeeded(db, orgId, c, rooms, now, false);
}

/** The KitchenTimings rows kept from the nightly export for a room's last 13 weeks: the newest file per night. */
async function keptKitchen(db: Db, orgId: string, roomId: string, today: string) {
  const held = await db.select({ day: rawPayloads.day, body: rawPayloads.body }).from(rawPayloads)
    .where(and(eq(rawPayloads.orgId, orgId), eq(rawPayloads.roomId, roomId), eq(rawPayloads.source, 'toast-sftp'), eq(rawPayloads.kind, 'kitchen'), gte(rawPayloads.day, addDays(today, -KITCHEN_DAYS))))
    .orderBy(rawPayloads.lastSeenAt);
  const byDay = new Map<string, Buffer>();
  for (const r of held) byDay.set(r.day ?? '', r.body as Buffer);
  const rows: Record<string, string>[] = [];
  for (const body of byDay.values()) {
    const parsed = parseCSV(gunzipSync(body).toString('utf8')) as { rows?: Record<string, string>[] };
    for (const r of parsed.rows ?? []) rows.push(r);
  }
  return rows;
}
const KITCHEN_DAYS = 91;

/**
 * Keep export-shaped days for a room. Never over a day the Toast API sync pulled (the better copy). Returns the
 * days kept.
 */
async function keepDays(db: Db, orgId: string, roomId: string, source: string, days: { day: string; items: object[]; orders: object[]; time: object[]; payments: object[] }[]) {
  if (!days.length) return [];
  const synced = new Set((await db.select({ day: posDays.day }).from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, roomId), inArray(posDays.day, days.map((d) => d.day)), eq(posDays.source, 'toast-api')))).map((r) => r.day));
  const kept: string[] = [];
  for (const d of days) {
    if (synced.has(d.day) && source !== 'toast-api') continue;
    const row = { orgId, roomId, day: d.day, source, items: d.items, orders: d.orders, time: d.time, payments: d.payments, fetchedAt: new Date() };
    await db.insert(posDays).values(row as never).onConflictDoUpdate({ target: [posDays.orgId, posDays.roomId, posDays.day], set: row as never });
    kept.push(d.day);
  }
  return kept;
}

// ══ Square and Clover: sign in with them (OAuth) ═════════════════════════════
const STATE_TTL_MS = 15 * 60e3;
const stateKey = () => {
  const k = process.env.BETTER_AUTH_SECRET;
  if (!k || k.length < 16) throw new InputError('BETTER_AUTH_SECRET isn’t set on the server.');
  return k;
};
/** A state the provider sends back: who started it, for which group, until when. Signed, so it can't be made up. */
export function signState(s: { orgId: string; userId: string; provider: 'square' | 'clover'; exp?: number }) {
  const body = Buffer.from(JSON.stringify({ o: s.orgId, u: s.userId, p: s.provider, e: s.exp ?? Date.now() + STATE_TTL_MS, n: randomBytes(8).toString('base64url') })).toString('base64url');
  return `${body}.${createHmac('sha256', stateKey()).update(body).digest('base64url')}`;
}
export function readState(state: string, now = Date.now()) {
  const [body, mac] = String(state).split('.');
  if (!body || !mac) return null;
  const want = createHmac('sha256', stateKey()).update(body).digest();
  const got = Buffer.from(mac, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { o: string; u: string; p: string; e: number };
    if (!(s.e > now) || (s.p !== 'square' && s.p !== 'clover')) return null;
    return { orgId: s.o, userId: s.u, provider: s.p as 'square' | 'clover' };
  } catch {
    return null;
  }
}

/** Where the owner's Connect button goes. */
export function startOAuth(v: V, provider: 'square' | 'clover') {
  owner(v, `connect ${NAME[provider]}`);
  const state = signState({ orgId: v.orgId, userId: v.userId, provider });
  if (provider === 'square') {
    const app = squareApp();
    if (!app) throw new InputError('Square isn’t switched on for this site yet. Drop Square’s export files on the Data page meanwhile.');
    const q = new URLSearchParams({ client_id: app.id, scope: SQUARE_SCOPES.join(' '), state, redirect_uri: callbackUrl('square') });
    if (app.env === 'production') q.set('session', 'false');
    return { url: `${app.auth}/oauth2/authorize?${q}` };
  }
  const app = cloverApp();
  if (!app) throw new InputError('Clover isn’t switched on for this site yet. Drop Clover’s export files on the Data page meanwhile.');
  const q = new URLSearchParams({ client_id: app.id, redirect_uri: callbackUrl('clover'), response_type: 'code', state });
  return { url: `${app.auth}/oauth/v2/authorize?${q}` };
}

async function postJson(fetchImpl: Fetch, url: string, body: unknown, headers: Record<string, string> = {}) {
  let res: Response;
  try {
    res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...headers }, body: JSON.stringify(body) });
  } catch {
    throw new FeedError('Couldn’t reach the POS. Try again in a minute.');
  }
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, json };
}

/**
 * The provider sent the owner back with a code. Checked against the signed state and the person now signed in,
 * swapped for tokens, sealed and kept, then the locations are read and matched to rooms where that is plain.
 */
export async function finishOAuth(db: Db, v: V, provider: 'square' | 'clover', q: { code?: string | null; state?: string | null; merchantId?: string | null }, fetchImpl: Fetch = fetch) {
  const s = q.state ? readState(q.state) : null;
  if (!s || s.provider !== provider) throw new InputError('That sign-in link ran out or wasn’t started here. Tap Connect again.');
  if (s.orgId !== v.orgId || s.userId !== v.userId) throw new AuthError(403, 'This sign-in was started by someone else or for another group.');
  owner(v, `connect ${NAME[provider]}`);
  if (!q.code || q.code.length > 2000) throw new InputError(`${NAME[provider]} didn’t send a sign-in code. Tap Connect again.`);
  const now = Date.now();
  let conn: OAuthConn;
  if (provider === 'square') {
    const app = squareApp();
    if (!app) throw new InputError('Square isn’t switched on for this site.');
    const r = await postJson(fetchImpl, `${app.api}/oauth2/token`, { client_id: app.id, client_secret: app.secret, code: q.code, grant_type: 'authorization_code', redirect_uri: callbackUrl('square') }, { 'Square-Version': SQUARE_VERSION });
    const t = r.json as { access_token?: string; refresh_token?: string; expires_at?: string; merchant_id?: string };
    if (!r.ok || !t.access_token || !t.merchant_id) throw new InputError('Square didn’t accept the sign-in. Tap Connect again.');
    conn = { provider, env: app.env, merchantId: t.merchant_id, accessSealed: seal(t.access_token), refreshSealed: t.refresh_token ? seal(t.refresh_token) : null, accessExpires: t.expires_at ?? null, refreshExpires: null, locations: [], sync: NO_SYNC, by: v.userId, at: new Date(now).toISOString() };
  } else {
    const app = cloverApp();
    if (!app) throw new InputError('Clover isn’t switched on for this site.');
    if (!q.merchantId || !/^[A-Z0-9]{8,20}$/i.test(q.merchantId)) throw new InputError('Clover didn’t say which merchant signed in. Tap Connect again.');
    const r = await postJson(fetchImpl, `${app.api}/oauth/v2/token`, { client_id: app.id, client_secret: app.secret, code: q.code });
    const t = r.json as { access_token?: string; refresh_token?: string; access_token_expiration?: number; refresh_token_expiration?: number };
    if (!r.ok || !t.access_token) throw new InputError('Clover didn’t accept the sign-in. Tap Connect again.');
    const iso = (sec?: number) => (sec ? new Date(sec * 1000).toISOString() : null);
    conn = { provider, env: app.env, merchantId: q.merchantId, accessSealed: seal(t.access_token), refreshSealed: t.refresh_token ? seal(t.refresh_token) : null, accessExpires: iso(t.access_token_expiration), refreshExpires: iso(t.refresh_token_expiration), locations: [], sync: NO_SYNC, by: v.userId, at: new Date(now).toISOString() };
  }
  const api = provider === 'square' ? squareClient(conn, fetchImpl) : cloverClient(conn, fetchImpl);
  const have = await roomIds(db, v.orgId);
  const found = await api.locations().catch(() => [] as Omit<Location, 'roomId'>[]);
  // One location and one room: they are the same place. Otherwise the owner matches them on the page.
  conn.locations = found.map((l) => ({ ...l, roomId: found.length === 1 && have.length === 1 ? have[0]! : null }));
  await writeConn(db, v.orgId, conn);
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'pos.connected', detail: { provider, locations: conn.locations.length } });
  return { connected: true, locations: conn.locations.length, matched: conn.locations.filter((l) => l.roomId).length };
}

/** Match each POS location to a room (owner). A room takes one location. */
export async function mapLocations(db: Db, v: V, provider: ApiProvider, raw: unknown) {
  owner(v, `connect ${NAME[provider]}`);
  const p = z.array(z.object({ id: z.string().min(1).max(100), roomId: z.string().max(60).nullable() })).max(50).safeParse(raw);
  if (!p.success) throw new InputError('invalid locations');
  const c = await readConn<OAuthConn>(db, v.orgId, provider);
  if (!c) throw new InputError(`${NAME[provider]} isn’t connected.`);
  const have = await roomIds(db, v.orgId);
  const by = new Map(p.data.map((x) => [x.id, x.roomId || null]));
  let next = c.locations.map((l) => (by.has(l.id) ? { ...l, roomId: by.get(l.id) ?? null } : l));
  // SpotOn's locations carry no time zone, so a matched one takes its room's.
  if (provider === 'spoton') {
    const zones = new Map((await db.select({ id: rooms.id, loc: rooms.loc }).from(rooms).where(eq(rooms.orgId, v.orgId))).map((r) => [r.id, String((r.loc as { tz?: unknown } | null)?.tz ?? '')]));
    next = next.map((l) => (l.roomId && zones.get(l.roomId) ? { ...l, tz: zones.get(l.roomId)! } : l));
  }
  const bad = next.find((l) => l.roomId && !have.includes(l.roomId));
  if (bad) throw new InputError(`no room '${bad.roomId}' in this group`);
  const used = next.map((l) => l.roomId).filter(Boolean);
  if (new Set(used).size !== used.length) throw new InputError('Two locations can’t feed the same room.');
  c.locations = next;
  await writeConn(db, v.orgId, c);
  return c.locations;
}

// ── pay rates for a POS that keeps none (Clover) ─────────────────────────────
export const PAY = { maxPeople: 400, maxRate: 300 } as const;
async function unpriced(db: Db, orgId: string, c: OAuthConn) {
  const names = new Set<string>();
  for (const l of c.locations.filter((x) => x.roomId)) {
    const days = await db.select({ time: posDays.time }).from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, l.roomId!), eq(posDays.source, SOURCE[c.provider])));
    for (const n of unpricedPeople(days.flatMap((d) => d.time))) names.add(n);
  }
  return [...names].sort();
}
/** The people Clover clocked with no pay, and the rate typed for each (owner only: pay is private). */
export async function payPeople(db: Db, v: V) {
  owner(v, 'set pay rates');
  const c = await readConn<OAuthConn>(db, v.orgId, 'clover');
  if (!c) throw new InputError('Clover isn’t connected.');
  const rates = c.payRates ?? {};
  const names = [...new Set([...(await unpriced(db, v.orgId, c)), ...Object.keys(rates)])].sort();
  return names.map((name) => ({ name, rate: rates[name] ?? null }));
}
/** Save the typed rates (owner), then rebuild each matched room so labor cost fills in now. A blank rate clears that person. */
export async function savePayRates(db: Db, v: V, raw: unknown, now = new Date()) {
  owner(v, 'set pay rates');
  const p = z.array(z.object({ name: z.string().trim().min(1).max(80), rate: z.number().finite().min(0).max(PAY.maxRate).nullable() })).max(PAY.maxPeople).safeParse(raw);
  if (!p.success) throw new InputError(`Each pay rate is a dollar amount per hour, up to $${PAY.maxRate}.`);
  const c = await readConn<OAuthConn>(db, v.orgId, 'clover');
  if (!c) throw new InputError('Clover isn’t connected.');
  const next = { ...(c.payRates ?? {}) };
  for (const { name, rate } of p.data) { if (rate && rate > 0) next[name] = Math.round(rate * 100) / 100; else delete next[name]; }
  c.payRates = next;
  await writeConn(db, v.orgId, c);
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'pos.pay-rates', detail: { provider: 'clover', people: Object.keys(next).length } });
  for (const l of c.locations.filter((x) => x.roomId)) {
    const r = await rebuildRoom(db, v.orgId, l.roomId!, localStamp(now.toISOString(), l.tz).slice(0, 10), LABEL.clover, { rates: next });
    if (r.ok) dataChanged(v.orgId, l.roomId!);
  }
  return payPeople(db, v);
}

export async function disconnectFeed(db: Db, v: V, provider: Provider, fetchImpl: Fetch = fetch) {
  if (!can(v.role, 'group.own')) throw new AuthError(403, `Only an owner can disconnect ${NAME[provider]}.`);
  const c = await readConn<Conn>(db, v.orgId, provider);
  if (!c) return { removed: false };
  // Square lets an app give its access back; the token is gone from here either way.
  if (c.provider === 'square') {
    const app = squareApp();
    if (app) await postJson(fetchImpl, `${app.api}/oauth2/revoke`, { client_id: app.id, merchant_id: c.merchantId }, { authorization: `Client ${app.secret}`, 'Square-Version': SQUARE_VERSION }).catch(() => null);
  }
  await db.delete(snapshots).where(and(eq(snapshots.orgId, v.orgId), eq(snapshots.roomId, ''), eq(snapshots.kind, kindOf(provider))));
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'pos.disconnected', detail: { provider } });
  return { removed: true };
}

// ── API clients (one run each; never put a token in an error) ────────────────
type DayPull = { input: Record<string, unknown>; raw: Record<string, unknown> };
/** `reach`: how many days back the POS still serves (SpotOn: about 90). Older days are left alone, not asked for. */
type Client = { locations(): Promise<Omit<Location, 'roomId'>[]>; day(l: Location, day: string): Promise<DayPull>; reach?: number };

async function getJson(fetchImpl: Fetch, url: string, token: string, init: RequestInit = {}, extra: Record<string, string> = {}, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(url, { ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}), ...extra } });
    } catch {
      if (attempt < 3) { await sleep(500 * 2 ** attempt); continue; }
      throw new FeedError('Couldn’t reach the POS. The next run will try again.');
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      const wait = Number(res.headers.get('retry-after'));
      await sleep(Number.isFinite(wait) && wait > 0 ? Math.min(wait, 30) * 1000 : 1000 * 2 ** attempt);
      continue;
    }
    if (res.status === 401) throw new FeedError('The POS sign-in ran out or was taken back. Tap Connect again.');
    if (res.status === 403) throw new FeedError(`The POS refused ${new URL(url).pathname.split('/').slice(0, 4).join('/')}: the access asked for doesn’t cover it.`);
    if (!res.ok) throw Object.assign(new FeedError(`The POS answered ${res.status} for ${new URL(url).pathname}.`), { status: res.status });
    return (await res.json().catch(() => ({}))) as Record<string, unknown>;
  }
}

/** Local wall-clock minute of a day in a zone → the UTC instant. */
export function zonedToUtc(day: string, min: number, tz: string) {
  const guess = Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), Math.floor(min / 60), min % 60);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  const asLocal = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!);
  return new Date(guess - (asLocal - guess));
}
/** A business day in a zone: from the cutoff (4 am) to the next day's cutoff. */
export const dayWindow = (day: string, tz: string) => ({ start: zonedToUtc(day, BUSINESS_DAY_HOURS * 60, tz), end: zonedToUtc(addDays(day, 1), BUSINESS_DAY_HOURS * 60, tz) });

const arr = (x: unknown) => (Array.isArray(x) ? (x as Record<string, unknown>[]) : []);

export function squareClient(c: OAuthConn, fetchImpl: Fetch = fetch, sleep?: (ms: number) => Promise<void>): Client {
  const host = SQUARE_HOSTS[c.env === 'sandbox' ? 'sandbox' : 'production'].api;
  const token = unseal(c.accessSealed);
  const call = (path: string, body?: unknown) => getJson(fetchImpl, `${host}${path}`, token, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }, { 'Square-Version': SQUARE_VERSION }, sleep);
  /** Follow Square's cursor, at most `pages` pages. */
  async function all(path: string, key: string, body?: Record<string, unknown>, pages = 50) {
    const out: Record<string, unknown>[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < pages; i++) {
      const sep = path.includes('?') ? '&' : '?';
      const r = body ? await call(path, { ...body, ...(cursor ? { cursor } : {}) }) : await call(cursor ? `${path}${sep}cursor=${encodeURIComponent(cursor)}` : path);
      out.push(...arr(r[key]));
      cursor = typeof r.cursor === 'string' && r.cursor ? r.cursor : undefined;
      if (!cursor) break;
    }
    return out;
  }
  let directory: { teamMembers: Record<string, unknown>[]; categories: Record<string, string> } | null = null;
  return {
    async locations() {
      const r = await call('/v2/locations');
      return arr(r.locations).filter((l) => l.status !== 'INACTIVE').map((l) => ({ id: String(l.id), name: String(l.name ?? l.business_name ?? l.id), tz: String(l.timezone ?? DEFAULT_TZ) }));
    },
    async day(l, day) {
      const w = dayWindow(day, l.tz);
      const range = { start_at: w.start.toISOString(), end_at: w.end.toISOString() };
      if (!directory) {
        const teamMembers = await all('/v2/team-members/search', 'team_members', { query: { filter: { location_ids: [l.id] } }, limit: 200 }, 10).catch(() => []);
        // Line items name an item variation; the category sits on its item.
        const objects = await all('/v2/catalog/list?types=ITEM,CATEGORY', 'objects', undefined, 20).catch(() => []);
        const catName = new Map(objects.filter((o) => o.type === 'CATEGORY').map((o) => [String(o.id), String((o.category_data as { name?: string } | undefined)?.name ?? '')]));
        const categories: Record<string, string> = {};
        for (const o of objects.filter((x) => x.type === 'ITEM')) {
          const d = (o.item_data ?? {}) as { category_id?: string; categories?: { id: string }[]; reporting_category?: { id: string }; variations?: { id: string }[] };
          const cat = catName.get(d.reporting_category?.id ?? d.category_id ?? d.categories?.[0]?.id ?? '');
          if (cat) for (const vv of d.variations ?? []) categories[vv.id] = cat;
        }
        directory = { teamMembers, categories };
      }
      const orders = await all('/v2/orders/search', 'orders', { location_ids: [l.id], limit: 500, query: { filter: { date_time_filter: { closed_at: range }, state_filter: { states: ['COMPLETED', 'CANCELED'] } }, sort: { sort_field: 'CLOSED_AT', sort_order: 'ASC' } } });
      const payments = await all(`/v2/payments?location_id=${encodeURIComponent(l.id)}&begin_time=${encodeURIComponent(range.start_at)}&end_time=${encodeURIComponent(range.end_at)}&limit=100`, 'payments');
      // Square is moving Shifts to Timecards: the older search first (this Square-Version has it), the newer one if it is gone.
      const laborQuery = { query: { filter: { location_ids: [l.id], start: range } }, limit: 200 };
      const shifts = await all('/v2/labor/shifts/search', 'shifts', laborQuery, 10)
        .catch(async (e) => ((e as { status?: number }).status === 404 || (e as { status?: number }).status === 410 ? all('/v2/labor/timecards/search', 'timecards', laborQuery, 10) : Promise.reject(e)));
      const input = { orders, payments, shifts, teamMembers: directory.teamMembers, categories: directory.categories };
      return { input, raw: { orders, payments, shifts } };
    },
  };
}

export function cloverClient(c: OAuthConn, fetchImpl: Fetch = fetch, sleep?: (ms: number) => Promise<void>): Client {
  const host = (CLOVER_HOSTS[c.env as keyof typeof CLOVER_HOSTS] ?? CLOVER_HOSTS.us).api;
  const token = unseal(c.accessSealed);
  const base = `${host}/v3/merchants/${encodeURIComponent(c.merchantId)}`;
  /** Clover pages by offset, 1,000 at a time. */
  async function all(path: string, pages = 50) {
    const out: Record<string, unknown>[] = [];
    for (let i = 0; i < pages; i++) {
      const sep = path.includes('?') ? '&' : '?';
      const r = await getJson(fetchImpl, `${base}${path}${sep}limit=1000&offset=${i * 1000}`, token, {}, {}, sleep);
      const rows = arr(r.elements);
      out.push(...rows);
      if (rows.length < 1000) break;
    }
    return out;
  }
  let directory: { employees: Record<string, unknown>[]; categories: Record<string, string> } | null = null;
  return {
    async locations() {
      const m = await getJson(fetchImpl, `${base}?expand=properties`, token, {}, {}, sleep);
      const tz = String((m.properties as { timezone?: string } | undefined)?.timezone ?? DEFAULT_TZ);
      return [{ id: c.merchantId, name: String(m.name ?? 'Clover'), tz }];
    },
    async day(l, day) {
      const w = dayWindow(day, l.tz);
      const [a, b] = [w.start.getTime(), w.end.getTime()];
      if (!directory) {
        const employees = await all('/employees', 5).catch(() => []);
        const items = await all('/items?expand=categories', 20).catch(() => []);
        const categories: Record<string, string> = {};
        for (const it of items) {
          const name = arr((it.categories as { elements?: unknown } | undefined)?.elements)[0]?.name;
          if (it.id && name) categories[String(it.id)] = String(name);
        }
        directory = { employees, categories };
      }
      const f = (field: string) => `filter=${encodeURIComponent(`${field}>=${a}`)}&filter=${encodeURIComponent(`${field}<${b}`)}`;
      const orders = await all(`/orders?${f('createdTime')}&expand=${encodeURIComponent('lineItems,lineItems.discounts,lineItems.modifications,discounts,employee,orderType')}`);
      const payments = await all(`/payments?${f('createdTime')}&expand=${encodeURIComponent('refunds,order,employee')}`);
      const shifts = await all(`/shifts?${f('inTime')}&expand=employee`, 10).catch(() => []);
      // Items removed from a check live in their own list. If Clover refuses it, voids stay unknown (never read as none).
      const voidedItems = await all(`/voided_line_items?${f('deletedTime')}`, 5).catch(() => null);
      const input = { orders, payments, shifts, employees: directory.employees, categories: directory.categories, voidedItems };
      return { input, raw: { orders, payments, shifts, voidedItems } };
    },
  };
}

/** Swap a token that runs out within a day for a fresh one, and keep it sealed. */
async function freshTokens(db: Db, orgId: string, c: OAuthConn, fetchImpl: Fetch, now: Date) {
  const soon = now.getTime() + 864e5;
  if (!c.accessExpires || Date.parse(c.accessExpires) > soon) return c;
  if (!c.refreshSealed) throw new FeedError(`${NAME[c.provider]}’s sign-in ran out. Tap Connect again.`);
  if (c.provider === 'simphony') {
    const t = await simphonyToken(c.hosts!.auth, { grant_type: 'refresh_token', client_id: c.merchantId, refresh_token: unseal(c.refreshSealed), scope: 'openid' }, fetchImpl);
    c.accessSealed = seal(t.id);
    if (t.refresh) c.refreshSealed = seal(t.refresh);
    c.accessExpires = t.expires;
    await writeConn(db, orgId, c);
    return c;
  }
  if (c.provider === 'square') {
    const app = squareApp();
    if (!app) throw new FeedError('Square’s app keys are gone from this site, so the sign-in can’t be renewed.');
    const r = await postJson(fetchImpl, `${app.api}/oauth2/token`, { client_id: app.id, client_secret: app.secret, grant_type: 'refresh_token', refresh_token: unseal(c.refreshSealed) }, { 'Square-Version': SQUARE_VERSION });
    const t = r.json as { access_token?: string; refresh_token?: string; expires_at?: string };
    if (!r.ok || !t.access_token) throw new FeedError('Square wouldn’t renew the sign-in. Tap Connect again.');
    c.accessSealed = seal(t.access_token);
    if (t.refresh_token) c.refreshSealed = seal(t.refresh_token);
    c.accessExpires = t.expires_at ?? null;
  } else {
    const app = cloverApp();
    if (!app) throw new FeedError('Clover’s app keys are gone from this site, so the sign-in can’t be renewed.');
    const r = await postJson(fetchImpl, `${app.api}/oauth/v2/refresh`, { client_id: app.id, refresh_token: unseal(c.refreshSealed) });
    const t = r.json as { access_token?: string; refresh_token?: string; access_token_expiration?: number; refresh_token_expiration?: number };
    if (!r.ok || !t.access_token) throw new FeedError('Clover wouldn’t renew the sign-in. Tap Connect again.');
    // Clover's refresh token is single-use: the new one is kept before anything else can fail.
    c.accessSealed = seal(t.access_token);
    c.refreshSealed = t.refresh_token ? seal(t.refresh_token) : null;
    c.accessExpires = t.access_token_expiration ? new Date(t.access_token_expiration * 1000).toISOString() : null;
    c.refreshExpires = t.refresh_token_expiration ? new Date(t.refresh_token_expiration * 1000).toISOString() : null;
  }
  await writeConn(db, orgId, c);
  return c;
}

/** One run of a Square or Clover feed for one group. */
export async function syncOAuthFeed(db: Db, orgId: string, provider: ApiProvider, { fetchImpl = fetch, now = new Date(), maxDays = SYNC.maxDaysPerRun as number, sleep }: { fetchImpl?: Fetch; now?: Date; maxDays?: number; sleep?: (ms: number) => Promise<void> } = {}) {
  let c = await readConn<OAuthConn>(db, orgId, provider);
  if (!c) return { skipped: `${NAME[provider]} isn’t connected.` };
  const mapped = c.locations.filter((l) => l.roomId);
  if (!mapped.length) return { skipped: `Match a ${NAME[provider]} location to a room first.` };
  const started = Date.now();
  const rooms: SyncState['rooms'] = {};
  const source = SOURCE[provider];
  let openRun: string | null = null;
  try {
    c = await freshTokens(db, orgId, c, fetchImpl, now);
    const api = provider === 'square' ? squareClient(c, fetchImpl, sleep) : provider === 'clover' ? cloverClient(c, fetchImpl, sleep) : provider === 'spoton' ? spotOnClient(c, fetchImpl, sleep, now) : simphonyClient(c, fetchImpl, sleep);
    for (const l of mapped) {
      const roomId = l.roomId!;
      const today = localStamp(now.toISOString(), l.tz).slice(0, 10);
      const have = new Set((await db.select({ day: posDays.day }).from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, roomId), eq(posDays.source, source)))).map((x) => x.day));
      const plan = planDays(today, have, maxDays);
      const runId = await startRun(db, { orgId, roomId, lane: source });
      openRun = runId;
      const rejected: { day?: string; reason: string }[] = [];
      let skipped = 0, orders = 0;
      const kept: { day: string; items: object[]; orders: object[]; time: object[]; payments: object[] }[] = [];
      for (const day of plan.days) {
        if (day > today) continue;
        if (api.reach && day < addDays(today, -api.reach)) continue;
        if (Date.now() - started > SYNC.budgetMs) { skipped++; continue; }
        const pulled = await api.day(l, day);
        const a = adaptDay(provider, pulled.input, { date: day, tz: l.tz }) as { ok: boolean; day: Record<string, unknown> | null; errors: string[] };
        if (!a.ok || !a.day) { rejected.push({ day, reason: a.errors.join(' ').slice(0, 300) }); continue; }
        try {
          const raw = await keepRaw(db, { orgId, roomId, source: provider, kind: 'day', day, body: pulled.raw, runId });
          await storeDay(db, { orgId, roomId, day: a.day as never, rawIds: [raw.id], runId });
        } catch (e) {
          rejected.push({ day, reason: `Not stored: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` });
        }
        const rows = toExportRows(a.day) as { items: object[]; orders: object[]; time: object[]; payments: object[] };
        orders += rows.orders.length;
        kept.push({ day, ...rows });
        have.add(day);
      }
      const done = await keepDays(db, orgId, roomId, source, kept);
      await rebuildRoom(db, orgId, roomId, today, LABEL[provider], { rates: c.payRates });
      openRun = null;
      await finishRun(db, runId, { ok: !rejected.length, days: done, counts: { orders, days: done.length }, rejected });
      const held = [...have].filter((d) => d > addDays(today, -SYNC.backfillDays)).sort();
      rooms[roomId] = { days: held.length, newest: held.at(-1) ?? null, missing: plan.missingAfter + skipped };
      await db.delete(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, roomId), eq(posDays.source, source), lt(posDays.day, addDays(today, -SYNC.keepDays))));
      dataChanged(orgId, roomId);
    }
  } catch (e) {
    const message = e instanceof FeedError ? e.message : 'The sync hit an unexpected error. The next run will try again.';
    if (openRun) await finishRun(db, openRun, { ok: false, rejected: [{ reason: message }] }).catch(() => null);
    return failed(db, orgId, c, message, now);
  }
  return succeeded(db, orgId, c, rooms, now, Object.values(rooms).some((r) => r.missing > 0));
}

// ══ Micros (Oracle Simphony): an API account the restaurant makes ═════════════
// Oracle's Business Intelligence API. The restaurant (or its Oracle partner) makes an "API account" in Reporting and
// Analytics and gives: the sign-in server address, the application server address, the enterprise short name, the
// client ID, and the API account's username and password. The password is used once to sign in (OAuth with PKCE, as
// Oracle's guide describes) and is not kept: only the tokens Oracle returns are, sealed, and renewed every night.
const ORACLE_HOST = /(^|\.)(oracleindustry\.com|oraclecloud\.com|oraclehospitality\.[a-z-]+\.ocs\.oraclecloud\.com)$/i;
function oracleOrigin(raw: string, what: string) {
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`); } catch { throw new InputError(`Paste the ${what} address Oracle gave you.`); }
  // Only Oracle's own hosts: this server never calls an address someone typed that isn't theirs.
  if (u.protocol !== 'https:' || !ORACLE_HOST.test(u.hostname) || u.username || u.password) throw new InputError(`That ${what} address isn’t an Oracle one. Paste it as Oracle gave it.`);
  return u.origin;
}
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const FORM = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };

async function simphonyToken(auth: string, body: Record<string, string>, fetchImpl: Fetch) {
  let res: Response;
  try {
    res = await fetchImpl(`${auth}/oidc-provider/v1/oauth2/token`, { method: 'POST', headers: FORM, body: form(body) });
  } catch {
    throw new FeedError('Couldn’t reach Oracle’s sign-in server. The next run will try again.');
  }
  const t = (await res.json().catch(() => ({}))) as { id_token?: string; refresh_token?: string; expires_in?: number | string };
  if (!res.ok || !t.id_token) throw new FeedError('Oracle wouldn’t renew the sign-in. Enter the API account again.');
  const secs = Number(t.expires_in);
  return { id: t.id_token, refresh: t.refresh_token ?? null, expires: new Date(Date.now() + (Number.isFinite(secs) && secs > 0 ? secs : 14 * 86400) * 1000).toISOString() };
}

const simphonyInput = z.object({
  authHost: z.string().trim().min(4).max(300), appHost: z.string().trim().min(4).max(300),
  org: z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/, 'The enterprise short name is letters and numbers, as Oracle shows it.'),
  clientId: z.string().trim().min(4, 'Paste the client ID of the API account.').max(300),
  username: z.string().trim().min(1, 'Type the API account’s username.').max(200), password: z.string().min(1, 'Type the API account’s password.').max(500),
});

/** Sign in with the API account, keep the tokens sealed, and list the locations it can read (owner). */
export async function connectSimphony(db: Db, v: V, raw: unknown, fetchImpl: Fetch = fetch) {
  owner(v, 'connect Micros');
  const p = simphonyInput.safeParse(raw);
  if (!p.success) throw new InputError(p.error.issues[0]?.message ?? 'invalid input');
  const auth = oracleOrigin(p.data.authHost, 'sign-in server'), app = oracleOrigin(p.data.appHost, 'application server');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const redirect = 'apiaccount://callback';
  const refused = new InputError('Oracle didn’t accept that API account. Check the short name, client ID, username and password.');
  let code: string | null = null;
  try {
    const a = await fetchImpl(`${auth}/oidc-provider/v1/oauth2/authorize?${form({ response_type: 'code', client_id: p.data.clientId, scope: 'openid', redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256' })}`, { redirect: 'manual' });
    const cookie = (a.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
    const sres = await fetchImpl(`${auth}/oidc-provider/v1/oauth2/signin`, { method: 'POST', headers: { ...FORM, ...(cookie ? { cookie } : {}) }, body: form({ username: p.data.username, password: p.data.password, orgname: p.data.org }), redirect: 'manual' });
    const j = (await sres.json().catch(() => ({}))) as { redirectUrl?: string; success?: boolean };
    const to = j.redirectUrl ?? sres.headers.get('location') ?? '';
    code = /[?&]code=([^&]+)/.exec(to)?.[1] ?? null;
    if (code) code = decodeURIComponent(code);
  } catch {
    throw new InputError('Couldn’t reach Oracle’s sign-in server. Check the address and try again.');
  }
  if (!code) throw refused;
  let t: Awaited<ReturnType<typeof simphonyToken>>;
  try {
    t = await simphonyToken(auth, { grant_type: 'authorization_code', client_id: p.data.clientId, code_verifier: verifier, code, redirect_uri: redirect, scope: 'openid' }, fetchImpl);
  } catch {
    throw refused;
  }
  const conn: OAuthConn = { provider: 'simphony', hosts: { auth, app }, org: p.data.org, env: 'production', merchantId: p.data.clientId, accessSealed: seal(t.id), refreshSealed: t.refresh ? seal(t.refresh) : null, accessExpires: t.expires, refreshExpires: null, locations: [], sync: NO_SYNC, by: v.userId, at: new Date().toISOString() };
  const have = await roomIds(db, v.orgId);
  const found = await simphonyClient(conn, fetchImpl).locations().catch(() => [] as Omit<Location, 'roomId'>[]);
  conn.locations = found.map((l) => ({ ...l, roomId: found.length === 1 && have.length === 1 ? have[0]! : null }));
  await writeConn(db, v.orgId, conn);
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'pos.connected', detail: { provider: 'simphony', locations: conn.locations.length } });
  return { connected: true, locations: conn.locations.length, matched: conn.locations.filter((l) => l.roomId).length };
}

export function simphonyClient(c: OAuthConn, fetchImpl: Fetch = fetch, sleep?: (ms: number) => Promise<void>): Client {
  const token = unseal(c.accessSealed);
  const base = `${c.hosts!.app}/bi/v1/${encodeURIComponent(c.org ?? '')}`;
  const post = (name: string, body: Record<string, unknown>) => getJson(fetchImpl, `${base}/${name}`, token, { method: 'POST', body: JSON.stringify(body) }, {}, sleep);
  const dims = new Map<string, Record<string, Record<string, unknown>[]>>();
  return {
    async locations() {
      const r = await post('getLocationDimensions', {});
      return arr(r.locations).filter((l) => l.active !== false).map((l) => ({ id: String(l.locRef), name: String(l.name ?? l.locRef), tz: String(l.tz ?? DEFAULT_TZ) }));
    },
    async day(l, day) {
      if (!dims.has(l.id)) {
        const one = async (name: string, key: string) => arr((await post(name, { locRef: l.id }).catch(() => ({} as Record<string, unknown>)))[key]);
        dims.set(l.id, { menuItems: await one('getMenuItemDimensions', 'menuItems'), employees: await one('getEmployeeDimensions', 'employees'), orderTypes: await one('getOrderTypeDimensions', 'orderTypes'), jobCodes: await one('getJobCodeDimensions', 'jobCodes') });
      }
      const guestChecks = arr((await post('getGuestChecks', { locRef: l.id, clsdBusDt: day })).guestChecks);
      const timeCards = arr((await post('getTimeCardDetails', { locRef: l.id, busDt: day })).timeCardDetails);
      return { input: { guestChecks, timeCards, ...dims.get(l.id)! }, raw: { guestChecks, timeCards } };
    },
  };
}

// ══ SpotOn: the POS Export API, with the key SpotOn issues ════════════════════
// SpotOn's POS Export API (developers.spoton.com/restaurant/docs) takes one `x-api-key` header, and access is granted
// location by location. There is no list of locations to read, so the owner types each location ID and each is
// checked against SpotOn before anything is kept. Only SpotOn's own host is ever called. Orders can be read at most
// 26 hours at a time and only once they are five minutes old, which a business day already keeps to.
export const SPOTON = { base: 'https://restaurantapi.spoton.com/posexport/v1', maxLocations: 20 } as const;
const SPOTON_ID = /^[A-Za-z0-9_-]{4,80}$/;
const spotOnInput = z.object({
  apiKey: z.string().trim().regex(/^[\x21-\x7e]{16,300}$/, 'That doesn’t look like a SpotOn API key. Copy the whole key, with no spaces.'),
  locationIds: z.array(z.string().trim().regex(SPOTON_ID, 'A SpotOn location ID is letters, numbers and dashes. Copy it as SpotOn gave it.')).min(1, 'Add at least one SpotOn location ID.').max(SPOTON.maxLocations),
});
const spotOnGet = (fetchImpl: Fetch, key: string, path: string, sleep?: (ms: number) => Promise<void>) => getJson(fetchImpl, `${SPOTON.base}${path}`, '', {}, { 'x-api-key': key }, sleep);

export async function connectSpotOn(db: Db, v: V, raw: unknown, fetchImpl: Fetch = fetch) {
  owner(v, 'connect SpotOn');
  const p = spotOnInput.safeParse(raw);
  if (!p.success) throw new InputError(p.error.issues[0]?.message ?? 'invalid input');
  const ids = [...new Set(p.data.locationIds)];
  const found: Omit<Location, 'roomId'>[] = [];
  for (const id of ids) {
    let l: Record<string, unknown>;
    try {
      l = await spotOnGet(fetchImpl, p.data.apiKey, `/locations/${encodeURIComponent(id)}`, async () => {});
    } catch (e) {
      const status = (e as { status?: number }).status;
      const m = e instanceof FeedError ? e.message : '';
      throw new InputError(/ran out|taken back/.test(m) ? 'SpotOn didn’t accept that API key. Copy it again as SpotOn gave it.'
        : /refused/.test(m) ? `SpotOn says this key can’t read location ${id}. Ask SpotOn to add that location to the key.`
          : status === 404 ? `SpotOn has no location ${id}. Check the ID.` : 'Couldn’t reach SpotOn. Try again in a minute.');
    }
    if (!l || typeof l.id !== 'string' || l.id !== id) throw new InputError(`SpotOn’s answer for location ${id} wasn’t in the shape its API describes. Nothing was saved.`);
    if (l.deleted === true) throw new InputError(`SpotOn marks location ${id} as deleted.`);
    // SpotOn's location carries no time zone: the room's own is used once it is matched (Pacific until then).
    found.push({ id, name: String(l.name ?? id).slice(0, 80), tz: DEFAULT_TZ });
  }
  const have = await roomIds(db, v.orgId);
  const conn: OAuthConn = { provider: 'spoton', env: 'production', merchantId: ids[0]!, accessSealed: seal(p.data.apiKey), refreshSealed: null, accessExpires: null, refreshExpires: null, locations: found.map((l) => ({ ...l, roomId: found.length === 1 && have.length === 1 ? have[0]! : null })), sync: { ...NO_SYNC }, at: new Date().toISOString(), by: v.userId } as OAuthConn;
  await writeConn(db, v.orgId, conn);
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'pos.connected', detail: { provider: 'spoton', locations: conn.locations.length } });
  return { connected: true, locations: conn.locations.length, matched: conn.locations.filter((l) => l.roomId).length };
}

export function spotOnClient(c: OAuthConn, fetchImpl: Fetch = fetch, sleep?: (ms: number) => Promise<void>, now: Date = new Date()): Client {
  const key = unseal(c.accessSealed);
  const stamp = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z'); // RFC 3339, no milliseconds
  return {
    reach: 85, // SpotOn serves orders updated in roughly the last 90 days
    async locations() { return c.locations.map(({ id, name, tz }) => ({ id, name, tz })); },
    async day(l, day) {
      const w = dayWindow(day, l.tz);
      const at = `/locations/${encodeURIComponent(l.id)}`;
      // SpotOn only serves a window whose end is at least five minutes old: today's stops six minutes ago, and a
      // business day that has not started yet has nothing to ask for.
      const latest = new Date(now.getTime() - 6 * 60_000);
      const end = w.end > latest ? latest : w.end;
      if (end <= w.start) return { input: spotOnExportInput({ orders: [], labor: [] }) as Record<string, unknown>, raw: { orders: [], labor: [] } };
      const orders = await spotOnGet(fetchImpl, key, `${at}/orders?createdAtStart=${encodeURIComponent(stamp(w.start))}&createdAtEnd=${encodeURIComponent(stamp(end))}`, sleep) as unknown;
      const labor = await spotOnGet(fetchImpl, key, `${at}/reports/labor?businessDateKey=${day.replaceAll('-', '')}`, sleep) as unknown;
      // Both replies are lists. Anything else is not SpotOn's shape: the day is refused, never read as an empty day.
      if (!Array.isArray(orders) || !Array.isArray(labor)) throw new FeedError('SpotOn’s reply wasn’t in the shape its API describes. Nothing was saved.');
      return { input: spotOnExportInput({ orders, labor }) as Record<string, unknown>, raw: { orders, labor } };
    },
  };
}

// ── how a run ends ───────────────────────────────────────────────────────────
async function failed(db: Db, orgId: string, c: Conn, message: string, now: Date) {
  const was = c.sync.state;
  c.sync = { ...c.sync, state: 'failing', at: now.toISOString(), error: message };
  await writeConn(db, orgId, c);
  if (was !== 'failing') {
    await notify(db, { orgId, kind: 'pos.sync', severity: 'warn', title: `${NAME[c.provider]} stopped`, body: `${message} Figures stay on the last data that came in until it’s fixed. Dropping the files on the Data page still works.`, link: '/connect', dedupe: `pos-sync-failing:${c.provider}:${now.toISOString().slice(0, 10)}` }).catch(() => null);
  }
  return { ok: false as const, provider: c.provider, error: message };
}
async function succeeded(db: Db, orgId: string, c: Conn, rooms: SyncState['rooms'], now: Date, backfilling: boolean) {
  const was = c.sync.state;
  const state: SyncState['state'] = backfilling ? 'backfilling' : 'live';
  c.sync = { state, at: now.toISOString(), error: null, rooms: { ...c.sync.rooms, ...rooms } };
  await writeConn(db, orgId, c);
  if (was === 'off' || was === 'failing' || (was === 'backfilling' && state === 'live')) {
    const body = c.provider === 'toast-sftp'
      ? 'Last night’s Toast export is in. From now on it loads every morning by itself.'
      : state === 'live' ? `13 weeks of ${NAME[c.provider]} data are loaded. It refreshes every night by itself.` : `Coversight is pulling 13 weeks of ${NAME[c.provider]} history, newest first. Figures update as each run lands.`;
    await notify(db, { orgId, kind: 'pos.sync', title: `${NAME[c.provider]} is ${state === 'live' ? 'running' : 'loading'}`, body, link: '/connect', dedupe: `pos-sync-${c.provider}-${state}` }).catch(() => null);
  }
  await db.insert(auditLog).values({ orgId, userId: null, action: 'pos.synced', detail: { provider: c.provider, state, rooms: Object.keys(rooms).length } });
  return { ok: true as const, provider: c.provider, state, rooms };
}

/** Every connected feed of a group, one after another (the nightly `sync` job, and Sync now). */
export async function syncFeeds(db: Db, orgId: string, opts: { fetchImpl?: Fetch; now?: Date; open?: SftpOpen; only?: Provider } = {}) {
  const out: Record<string, unknown> = {};
  for (const p of PROVIDERS) {
    if (opts.only && opts.only !== p) continue;
    out[p] = p === 'toast-sftp'
      ? await syncToastSftp(db, orgId, { ...(opts.open ? { open: opts.open } : {}), ...(opts.now ? { now: opts.now } : {}) })
      : await syncOAuthFeed(db, orgId, p, { ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.now ? { now: opts.now } : {}) });
  }
  return out;
}

// ── Square Shifts (the schedule, through the same sign-in; server/schedule-feeds.ts) ─────────────────────────────
/** The Square-Version the scheduling calls need (scheduled shifts and jobs came after SQUARE_VERSION). */
export const SQUARE_SCHEDULE_VERSION = '2025-05-21';
/** Square's published schedule for a connected group, or null when Square isn't connected. Read-only. */
export async function squareScheduled(db: Db, orgId: string, fetchImpl: Fetch = fetch, now = new Date()) {
  let c = await readConn<OAuthConn>(db, orgId, 'square');
  if (!c) return null;
  c = await freshTokens(db, orgId, c, fetchImpl, now);
  const host = SQUARE_HOSTS[c.env === 'sandbox' ? 'sandbox' : 'production'].api;
  const token = unseal(c.accessSealed);
  const call = (path: string, body?: unknown) => getJson(fetchImpl, `${host}${path}`, token, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }, { 'Square-Version': SQUARE_SCHEDULE_VERSION });
  return {
    merchant: c.merchantId,
    locations: c.locations.map((l) => ({ id: l.id, name: l.name })),
    async roles() {
      const r = await call('/v2/team-members/jobs');
      return arr(r.jobs).map((j) => ({ id: String(j.id), name: String(j.title ?? j.id) }));
    },
    async shifts(locationId: string, from: string, to: string) {
      const out: { id: string; user_id: string | null; role_id: string | null; start: string; end: string; open: boolean; draft: boolean; deleted: boolean }[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 20; i++) {
        const r = await call('/v2/labor/scheduled-shifts/search', { query: { filter: { location_ids: [locationId], start: { start_at: from, end_at: to }, scheduled_shift_statuses: ['PUBLISHED'] } }, limit: 50, ...(cursor ? { cursor } : {}) });
        for (const s of arr(r.scheduled_shifts)) {
          const d = (s.published_shift_details ?? null) as { team_member_id?: string; job_id?: string; start_at?: string; end_at?: string; is_deleted?: boolean } | null;
          if (!d?.start_at || !d.end_at) continue;
          out.push({ id: String(s.id), user_id: d.team_member_id ?? null, role_id: d.job_id ?? null, start: new Date(d.start_at).toISOString(), end: new Date(d.end_at).toISOString(), open: !d.team_member_id, draft: false, deleted: d.is_deleted === true });
        }
        cursor = typeof r.cursor === 'string' && r.cursor ? r.cursor : undefined;
        if (!cursor) break;
      }
      return out;
    },
  };
}
