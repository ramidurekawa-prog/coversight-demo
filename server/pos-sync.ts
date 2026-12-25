// Lane 1: the POS data channel. Pulls each connected restaurant's Toast data
// one business day at a time (Standard API: orders, time entries and the
// reference lists that name them), keeps the mapped rows per day in pos_days,
// and rebuilds the room's Toast summary from them with the same reader an
// uploaded export goes through (lib/data/toast.js). Nothing the browser can't
// also compute is computed here.
//
// First run backfills 13 weeks, newest first, a few weeks per run so a run
// never outlasts the serverless limit; after that each run refreshes the last
// two days plus today. Credentials stay sealed; the token lives for one run.
import { dataChanged } from './invalidate';
import { and, desc, eq, gte, lt } from 'drizzle-orm';

import { rulesFor } from '../lib/data/pay-rules.js';
import { estimateGuests } from '../lib/data/pos/guests.js';
import { fillOvertime } from '../lib/data/pos/overtime.js';
import { fillPay } from '../lib/data/pos/pay.js';

import { fromToast } from '../lib/data/pos/toast.js';
import { daysToFiles, localStamp, mapToastDay, toBusinessDate } from '../lib/data/toast-api.js';
import { summarizeToast } from '../lib/data/toast.js';
import type { Db } from './db/client';
import { auditLog, inputHeads, inputs, posDays, snapshots, toastConnections } from './db/schema';
import { emitEvent } from './events';
import { commitInput, headOf, lockInput } from './org';
import { stable } from './links';
import { finishRun, keepRaw, startRun, storeDay } from './storage';
import { notify } from './notify';
import { TOAST_MSG, unseal } from './toast-conn';
import { toastSummary } from './toast-schema';

export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

export const SYNC = {
  /** Days of history kept and backfilled (13 weeks). */
  backfillDays: 91,
  /** Days re-pulled every run besides today: late voids, tips and clock-outs land after close. */
  refreshDays: 2,
  /** Days fetched per restaurant per run, so a backfill spreads over a few runs. */
  maxDaysPerRun: 35,
  pageSize: 100,
  /** Stop starting new days after this long; the next run carries on. */
  budgetMs: 240_000,
  /** Kept for the year-on-year history the summary reads; older days are pruned. */
  keepDays: 371,
} as const;

const DEFAULT_TZ = 'America/Los_Angeles';
type Fetch = typeof fetch;
type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SyncError extends Error {
  override name = 'SyncError';
}

/** A Toast API client for one run. Retries 429 and 5xx with Retry-After; never puts the token in an error. */
export function toastClient(host: string, token: string, fetchImpl: Fetch = fetch, sleep: Sleep = realSleep) {
  async function get(path: string, guid: string): Promise<{ body: unknown; next: string | null }> {
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetchImpl(`https://${host}${path}`, { headers: { authorization: `Bearer ${token}`, 'Toast-Restaurant-External-ID': guid } });
      } catch {
        if (attempt < 3) { await sleep(500 * 2 ** attempt); continue; }
        throw new SyncError(TOAST_MSG.host);
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        const wait = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(wait) && wait > 0 ? Math.min(wait, 30) * 1000 : 1000 * 2 ** attempt);
        continue;
      }
      if (res.status === 401) throw new SyncError(TOAST_MSG.secret);
      if (res.status === 403) throw new SyncError(`${TOAST_MSG.guid} (${path.split('?')[0]})`);
      if (!res.ok) throw new SyncError(`Toast answered ${res.status} for ${path.split('?')[0]}.`);
      return { body: await res.json().catch(() => null), next: res.headers.get('toast-next-page-token') };
    }
  }
  /** A config list that pages by token (config/v2, labor/v1). */
  async function list(path: string, guid: string) {
    const out: unknown[] = [];
    let token: string | null = null;
    for (let i = 0; i < 20; i++) {
      const sep = path.includes('?') ? '&' : '?';
      const { body, next } = await get(token ? `${path}${sep}pageToken=${encodeURIComponent(token)}` : path, guid);
      if (Array.isArray(body)) out.push(...body);
      if (!next || next === token) break;
      token = next;
    }
    return out;
  }
  /** Every order of one business day (ordersBulk pages by number). */
  async function orders(guid: string, day: string) {
    const out: unknown[] = [];
    for (let page = 1; page <= 200; page++) {
      const { body } = await get(`/orders/v2/ordersBulk?businessDate=${toBusinessDate(day)}&pageSize=${SYNC.pageSize}&page=${page}`, guid);
      const rows = Array.isArray(body) ? body : [];
      out.push(...rows);
      if (rows.length < SYNC.pageSize) break;
    }
    return out;
  }
  return { get, list, orders };
}

/** Log in with the sealed credentials. Returns the bearer token for this run only. */
export async function toastLogin(host: string, clientId: string, secret: string, fetchImpl: Fetch = fetch) {
  let res: Response;
  try {
    res = await fetchImpl(`https://${host}/authentication/v1/authentication/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clientId, clientSecret: secret, userAccessType: 'TOAST_MACHINE_CLIENT' }) });
  } catch {
    throw new SyncError(TOAST_MSG.host);
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) throw new SyncError(TOAST_MSG.secret);
  if (!res.ok) throw new SyncError(`Toast answered ${res.status} at login. The next run will try again.`);
  const token = ((await res.json().catch(() => ({}))) as { token?: { accessToken?: string } }).token?.accessToken;
  if (!token) throw new SyncError(TOAST_MSG.secret);
  return token;
}


/** The days this run should pull: today and the refresh window always, then the newest missing days. */
export function planDays(today: string, have: Set<string>, max: number = SYNC.maxDaysPerRun) {
  const refresh = Array.from({ length: SYNC.refreshDays + 1 }, (_, i) => addDays(today, -i));
  const missing: string[] = [];
  for (let i = SYNC.refreshDays + 1; i < SYNC.backfillDays; i++) {
    const d = addDays(today, -i);
    if (!have.has(d)) missing.push(d);
  }
  return { days: [...refresh, ...missing].slice(0, Math.max(max, refresh.length)), missingAfter: Math.max(0, missing.length - Math.max(0, max - refresh.length)) };
}

/**
 * Rebuild one room's Toast summary from its stored days and keep it as the
 * room's 'toast' input. `by` names the feed (Toast sync, Square sync, Toast nightly export…). A sync input is updated in place (one row per room,
 * not one per hour); a manual upload made since is left alone and the sync
 * starts a fresh row on top of it.
 */
/** The feeds whose POS has no guest count in its API. */
const NO_GUEST_COUNT = ['square-api', 'clover-api'];
export async function rebuildRoom(db: Db, orgId: string, roomId: string, today: string, by = 'Toast sync', extra: { kitchen?: Record<string, string>[]; rates?: Record<string, number> } = {}) {
  const days = await db.select().from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, roomId), gte(posDays.day, addDays(today, -SYNC.keepDays)))).orderBy(posDays.day);
  if (!days.length) return { ok: false as const, why: 'no days yet' };
  // Kitchen timings are not in a POS day: a lane that has them (Toast's nightly export) hands them in.
  const files: { kind: string; name: string; rows: Record<string, string>[] }[] = [...(daysToFiles(days) as { kind: string; name: string; rows: Record<string, string>[] }[]), ...(extra.kitchen?.length ? [{ kind: 'kitchen', name: 'kitchen', rows: extra.kitchen }] : [])];
  // A POS that sends clock hours with no overtime split (Square, Clover): the split is worked out from those hours
  // and the place's overtime line (lib/data/pos/overtime.js). Rows a POS split itself are never touched.
  const time = files.find((f) => f.kind === 'time');
  // A POS with no pay rates (Clover): hours take the rate the owner typed for that person (lib/data/pos/pay.js).
  // The rates live on the group's Clover connection, so every rebuild of the room (a sync, a dropped file) uses them.
  if (time?.rows.some((r) => !(Number(r.Wage) > 0) && !(Number(r['Total Pay']) > 0))) {
    const rates = extra.rates ?? ((await db.select({ data: snapshots.data }).from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, ''), eq(snapshots.kind, 'conn.clover'))))[0]?.data as { payRates?: Record<string, number> } | undefined)?.payRates;
    if (rates && Object.keys(rates).length) time.rows = fillPay(time.rows, rates).rows as Record<string, string>[];
  }
  if (time?.rows.some((r) => r['Overtime Hours'] === '')) {
    const { loadDataset } = await import('./dataset');
    const profile = ((await loadDataset(db, orgId).catch(() => null))?.ds.rooms as Record<string, { profile?: { state?: string; city?: string } }> | undefined)?.[roomId]?.profile;
    time.rows = fillOvertime(time.rows, rulesFor(profile ?? {})).rows as Record<string, string>[];
  }
  // A POS with no guest count on any order (Square, Clover): guests are estimated from the mains on each check
  // (lib/data/pos/guests.js) and the room is marked, so every screen says Estimated and nothing bills against them.
  const orderFile = files.find((f) => f.kind === 'orders');
  // Only for a room fed by those POS alone: a Toast room with blank guest counts keeps them missing, as every Toast lane does.
  const noCounts = days.every((d) => NO_GUEST_COUNT.includes(d.source));
  const guessed = orderFile && noCounts ? estimateGuests(orderFile.rows, files.find((f) => f.kind === 'items')?.rows ?? []) : null;
  if (orderFile && guessed?.estimated) orderFile.rows = guessed.rows as Record<string, string>[];
  const summary = summarizeToast(files) as { ok: boolean; error?: string; files?: string[]; toast?: Record<string, unknown> };
  if (summary.ok && guessed?.estimated) summary.toast = { ...(summary.toast || {}), guestsEstimated: { checks: guessed.estimated, of: guessed.of } };
  if (!summary.ok) return { ok: false as const, why: summary.error ?? 'nothing to summarise' };
  // No kitchen rows this time: the ticket times the room already had stay (the same rule as an upload without KitchenTimings).
  if (summary.toast?.tickets == null) {
    const [prior] = await db.select({ rows: inputs.rows }).from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.roomId, roomId), eq(inputs.kind, 'toast'), eq(inputs.undone, false))).orderBy(desc(inputs.createdAt)).limit(1);
    const tickets = (prior?.rows as { toast?: { tickets?: unknown } }[] | undefined)?.[0]?.toast?.tickets;
    if (tickets != null) {
      summary.toast = { ...(summary.toast || {}), tickets };
      summary.files = [...new Set([...(summary.files || []), 'kitchen'])];
    }
  }
  const parsed = toastSummary.safeParse(summary);
  if (!parsed.success) return { ok: false as const, why: `${parsed.error.issues[0]?.path.join('.')}: ${parsed.error.issues[0]?.message}` };
  const label = `${by} · ${days.length} days to ${days.at(-1)!.day}`;
  const [seen] = await db.select().from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.roomId, roomId), eq(inputs.kind, 'toast'), eq(inputs.undone, false))).orderBy(desc(inputs.createdAt)).limit(1);
  const mine = (r: typeof seen) => !!r && r.userId == null && r.summary.startsWith(by);
  if (mine(seen) && stable(seen!.rows) === stable([parsed.data])) return { ok: true as const, changed: false, label };
  // Under the room's lock, like every other writer: the sync's own row is refreshed in place and the
  // version moves, so a person replacing the Toast data at the same moment is told rather than overwritten.
  const refreshed = await db.transaction(async (t) => {
    const tx = t as unknown as Db;
    await lockInput(tx, orgId, roomId, 'toast');
    const head = await headOf(tx, orgId, roomId, 'toast');
    const [last] = await tx.select().from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.roomId, roomId), eq(inputs.kind, 'toast'), eq(inputs.undone, false))).orderBy(desc(inputs.createdAt)).limit(1);
    if (!mine(last)) return false;
    const version = head.version + 1;
    await tx.update(inputs).set({ rows: [parsed.data], summary: label, version, updatedAt: new Date() }).where(eq(inputs.id, last!.id));
    await tx.update(inputHeads).set({ version, inputId: last!.id, updatedAt: new Date() }).where(and(eq(inputHeads.orgId, orgId), eq(inputHeads.roomId, roomId), eq(inputHeads.kind, 'toast')));
    await emitEvent(tx, { orgId, roomId, kind: 'input.saved', key: `input:${last!.id}:synced:${version}`, payload: { inputId: last!.id, kind: 'toast', version } });
    return true;
  });
  if (!refreshed) await commitInput(db, { orgId, userId: null, roomId, kind: 'toast', rows: [parsed.data], summary: label });
  return { ok: true as const, changed: true, label };
}

/** One run of the live sync for one group. */
export async function syncToast(db: Db, orgId: string, { fetchImpl = fetch, now = new Date(), sleep = realSleep, maxDays = SYNC.maxDaysPerRun as number }: { fetchImpl?: Fetch; now?: Date; sleep?: Sleep; maxDays?: number } = {}) {
  const [c] = await db.select().from(toastConnections).where(eq(toastConnections.orgId, orgId));
  if (!c) return { skipped: 'Toast isn’t connected.' };
  const started = Date.now();
  const detail: Record<string, { days: number; missing: number; newest: string | null; orders: number; shifts: number }> = {};
  const fail = async (message: string) => {
    const was = c.syncState;
    await db.update(toastConnections).set({ syncState: 'failing', status: 'failing', lastError: message, syncedAt: new Date() }).where(eq(toastConnections.orgId, orgId));
    if (was !== 'failing') {
      await notify(db, { orgId, kind: 'toast.sync', severity: 'warn', title: 'Toast sync stopped', body: `${message} Figures stay on the last data that came in until it's fixed.`, link: '/connect', dedupe: `toast-sync-failing:${now.toISOString().slice(0, 10)}` }).catch(() => null);
    }
    return { ok: false as const, error: message };
  };

  let token: string;
  try {
    token = await toastLogin(c.host, c.clientId, unseal(c.secretSealed), fetchImpl);
  } catch (e) {
    return fail(e instanceof SyncError ? e.message : 'The stored credentials can’t be read. Reconnect Toast.');
  }
  const api = toastClient(c.host, token, fetchImpl, sleep);
  const restaurants = [...c.restaurants];

  let openRun: string | null = null;
  try {
    for (const r of restaurants) {
      if (!r.tz || r.closeoutHour == null) {
        const { body } = await api.get(`/restaurants/v1/restaurants/${r.guid}`, r.guid);
        const g = (body as { general?: { timeZone?: string; closeoutHour?: number } } | null)?.general;
        r.tz = r.tz || g?.timeZone || DEFAULT_TZ;
        // Toast's business-day cutoff (0 to 12): pages read "now" by it (lib/data/business-day.js).
        if (Number.isInteger(g?.closeoutHour) && g!.closeoutHour! >= 0 && g!.closeoutHour! <= 12) r.closeoutHour = g!.closeoutHour;
      }
      const tz = r.tz;
      const today = localStamp(now.toISOString(), tz).slice(0, 10);
      // Only days the sync pulled itself count as held: a day kept from an uploaded export is pulled again and replaced.
      const have = new Set((await db.select({ day: posDays.day }).from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, r.roomId), eq(posDays.source, 'toast-api')))).map((x) => x.day));
      const plan = planDays(today, have, maxDays);
      const [employees, jobs, diningOptions, salesCategories, tables, menuGroups] = await Promise.all([
        api.list('/labor/v1/employees', r.guid), api.list('/labor/v1/jobs', r.guid), api.list('/config/v2/diningOptions', r.guid),
        api.list('/config/v2/salesCategories', r.guid), api.list('/config/v2/tables', r.guid), api.list('/config/v2/menuGroups', r.guid),
      ]);
      const refs = { employees, jobs, diningOptions, salesCategories, tables, menuGroups };
      // What Toast sent is kept as sent (docs/STORAGE.md), and each day also as standard rows by revision.
      const runId = await startRun(db, { orgId, roomId: r.roomId, lane: 'toast-api' });
      openRun = runId;
      // Keeping the original never stops the figures: a storage error is logged on the run and the day still lands in pos_days.
      const rejected: { day?: string; reason: string }[] = [];
      const kept = async <T,>(day: string | undefined, fn: () => Promise<T>) => {
        try { return await fn(); } catch (e) { rejected.push({ ...(day ? { day } : {}), reason: `Not stored: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` }); return null; }
      };
      const refsRaw = await kept(undefined, () => keepRaw(db, { orgId, roomId: r.roomId, source: 'toast', kind: 'refs', body: { ...refs, tz }, runId }));
      const stored = { new: 0, revised: 0, same: 0, failed: 0 };
      let pulledOrders = 0, pulledShifts = 0, skipped = 0;
      for (const day of plan.days) {
        if (Date.now() - started > SYNC.budgetMs) { skipped++; continue; }
        const [orders, timeEntries] = await Promise.all([api.orders(r.guid, day), api.list(`/labor/v1/timeEntries?businessDate=${toBusinessDate(day)}`, r.guid)]);
        const std = await kept(day, async () => {
          const rawOrders = await keepRaw(db, { orgId, roomId: r.roomId, source: 'toast', kind: 'orders', day, body: orders, runId });
          const rawTime = await keepRaw(db, { orgId, roomId: r.roomId, source: 'toast', kind: 'time-entries', day, body: timeEntries, runId });
          return storeDay(db, { orgId, roomId: r.roomId, day: fromToast({ orders: orders as never[], timeEntries: timeEntries as never[], refs: refs as never, tz, date: day }) as never, rawIds: [rawOrders.id, rawTime.id, ...(refsRaw ? [refsRaw.id] : [])], runId });
        });
        if (!std) stored.failed++; else if (!std.changed) stored.same++; else if (std.revision > 1) stored.revised++; else stored.new++;
        const m = mapToastDay({ orders: orders as never[], timeEntries: timeEntries as never[], refs: refs as never, tz });
        pulledOrders += m.orders.length; pulledShifts += m.time.length;
        const row = { orgId, roomId: r.roomId, day, source: 'toast-api', items: m.items, orders: m.orders, time: m.time, payments: m.payments, fetchedAt: new Date() };
        await db.insert(posDays).values(row).onConflictDoUpdate({ target: [posDays.orgId, posDays.roomId, posDays.day], set: row });
        have.add(day);
      }
      await rebuildRoom(db, orgId, r.roomId, today);
      openRun = null;
      await finishRun(db, runId, { ok: stored.failed === 0, days: plan.days.slice(0, plan.days.length - skipped), counts: { orders: pulledOrders, shifts: pulledShifts, daysNew: stored.new, daysRevised: stored.revised, daysSame: stored.same, daysNotStored: stored.failed }, rejected });
      const held = [...have].filter((d) => d > addDays(today, -SYNC.backfillDays)).sort();
      detail[r.roomId] = { days: held.length, missing: plan.missingAfter + skipped, newest: held.at(-1) ?? null, orders: pulledOrders, shifts: pulledShifts };
      await db.delete(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, r.roomId), lt(posDays.day, addDays(today, -SYNC.keepDays))));
      dataChanged(orgId, r.roomId);
    }
  } catch (e) {
    const message = e instanceof SyncError ? e.message : 'The sync hit an unexpected error. The next run will try again.';
    if (openRun) await finishRun(db, openRun, { ok: false, rejected: [{ reason: message }] }).catch(() => null);
    return fail(message);
  }

  const state = Object.values(detail).some((d) => d.missing > 0) ? 'backfilling' : 'live';
  await db.update(toastConnections).set({ restaurants, syncState: state, syncedAt: new Date(), syncDetail: detail, status: 'connected', lastError: null }).where(eq(toastConnections.orgId, orgId));
  if (c.syncState === 'off' || (c.syncState === 'backfilling' && state === 'live')) {
    await notify(db, { orgId, kind: 'toast.sync', title: state === 'live' ? 'Toast history is in' : 'Toast sync started', body: state === 'live' ? '13 weeks of Toast data are loaded. Every figure now reads your own data, refreshed every night (or on Sync now).' : 'Coversight is pulling 13 weeks of Toast history, newest first. Figures update as each run lands.', link: '/connect', dedupe: `toast-sync-${state}` }).catch(() => null);
  }
  await db.insert(auditLog).values({ orgId, userId: null, action: 'toast.synced', detail: { state, rooms: Object.keys(detail).length } });
  return { ok: true as const, state, rooms: detail };
}
