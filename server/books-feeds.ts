// The data a POS never holds, pulled from where the restaurant already keeps it. First: supplier invoices from
// MarginEdge, opened with the restaurant's own API key (a MarginEdge admin makes one; nothing waits on Coversight).
//
// The same rules as every other feed (server/pos-feeds.ts): the key is sealed and never comes back out, only
// MarginEdge's own host is ever called, the connection lives in `snapshots` kind `conn.marginedge` (so exports and the
// agents' store leave it out, and no migration), and the lines go through the one set of checks every lane uses
// before the one save path. A run with a line that fails a check is held with the reason, never saved in part.
//
// MarginEdge's public API is read-only. Field names follow its published reference and have not run against a live
// account: a reply that does not look like one is refused, never guessed at.
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';

import { checkRows } from '../lib/data/page/inputs.js';
import { localStamp } from '../lib/data/toast-api.js';
import type { Db } from './db/client';
import { auditLog, inputs, rooms, snapshots } from './db/schema';
import { loadDataset } from './dataset';
import { dataChanged } from './invalidate';
import { stable } from './links';
import { notify } from './notify';
import { InputError, commitInput } from './org';
import { addDays } from './pos-sync';
import { AuthError, can, type Viewer } from './session';
import { keepRaw } from './storage';
import { seal, unseal } from './toast-conn';

type Fetch = typeof fetch;
type V = Pick<Viewer, 'orgId' | 'userId' | 'role'>;
const KIND = 'conn.marginedge';
const DEFAULT_TZ = 'America/Los_Angeles';

/** The one address this file calls. A key is never sent anywhere else. */
export const MARGINEDGE = {
  base: 'https://api.marginedge.com/public',
  /** How far back invoices are kept, and read on the first runs. */
  keepDays: 91,
  /** Invoices are often keyed in days after they are dated: each run re-reads this far back. */
  overlapDays: 14,
  /** One invoice is one call for its lines: a run stops here and the next carries on. */
  maxOrdersPerRun: 150,
  maxPages: 20,
  timeoutMs: 15_000,
} as const;

type Unit = { id: string; name: string; roomId: string | null };
type SyncState = { state: 'off' | 'backfilling' | 'live' | 'failing' | 'held'; at: string | null; error: string | null; rooms: Record<string, { lines: number; newest: string | null }> };
type MeConn = { provider: 'marginedge'; keySealed: string; units: Unit[]; through: Record<string, string>; sync: SyncState; at: string };
type Line = { item: string; vendor: string; unit_price: number; qty: number; date: string };

export class BooksFeedError extends Error {
  override name = 'BooksFeedError';
}

const canStore = () => (process.env.CREDENTIALS_KEY ?? '').length >= 32;
/** MarginEdge needs no key of Coversight's: it is on whenever a connection can be stored safely. */
export const booksOn = () => ({ marginedge: canStore() });

async function readConn(db: Db, orgId: string): Promise<MeConn | null> {
  const [row] = await db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, ''), eq(snapshots.kind, KIND)));
  return (row?.data as MeConn | undefined) ?? null;
}
async function writeConn(db: Db, orgId: string, c: MeConn) {
  await db.insert(snapshots).values({ orgId, roomId: '', kind: KIND, data: c }).onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data: c, at: new Date() } });
}

/** What anyone in the group may see: never the key. */
export async function booksStatus(db: Db, orgId: string) {
  const c = await readConn(db, orgId);
  return { on: booksOn(), marginedge: c && { connectedAt: c.at, units: c.units, sync: c.sync } };
}

function owner(v: V, what: string) {
  if (!can(v.role, 'group.own')) throw new AuthError(403, `Only an owner can ${what}.`);
  if (!canStore()) throw new InputError('CREDENTIALS_KEY isn’t set on the server (32+ characters), so a connection can’t be stored safely.');
}

// ── MarginEdge's API ─────────────────────────────────────────────────────────
async function meGet(fetchImpl: Fetch, key: string, path: string, query: Record<string, string> = {}) {
  const url = new URL(`${MARGINEDGE.base}${path}`);
  for (const [k, val] of Object.entries(query)) url.searchParams.set(k, val);
  let res: Response;
  try {
    res = await fetchImpl(url, { headers: { 'x-api-key': key, accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(MARGINEDGE.timeoutMs) });
  } catch {
    throw new BooksFeedError('Couldn’t reach MarginEdge. The next run will try again.');
  }
  if (res.status === 401 || res.status === 403) throw new BooksFeedError('MarginEdge refused the key. Make a new one in MarginEdge and paste it here.');
  if (res.status === 429) throw new BooksFeedError('MarginEdge asked us to slow down. The next run will carry on.');
  if (!res.ok) throw new BooksFeedError(`MarginEdge answered with an error (${res.status}). The next run will try again.`);
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') throw new BooksFeedError('MarginEdge’s reply wasn’t in the shape its API describes. Nothing was saved.');
  return body;
}

const unitsReply = z.object({ restaurants: z.array(z.object({ id: z.union([z.string(), z.number()]).transform(String), name: z.string().min(1).max(200) })).max(500) });
async function meUnits(fetchImpl: Fetch, key: string) {
  const p = unitsReply.safeParse(await meGet(fetchImpl, key, '/restaurantUnits'));
  if (!p.success) throw new BooksFeedError('MarginEdge’s list of restaurants wasn’t in the shape its API describes. Nothing was saved.');
  return p.data.restaurants;
}

const day10 = (s: unknown) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);
const ordersReply = z.object({ nextPage: z.string().nullish(), orders: z.array(z.object({ orderId: z.union([z.string(), z.number()]).transform(String), invoiceDate: z.string().nullish(), vendorName: z.string().nullish() }).passthrough()).max(5000) });
const orderReply = z.object({
  isCredit: z.boolean().nullish(), vendorName: z.string().nullish(), invoiceDate: z.string().nullish(),
  lineItems: z.array(z.object({ vendorItemName: z.string().nullish(), quantity: z.number().nullish(), unitPrice: z.number().nullish() }).passthrough()).max(2000).nullish(),
}).passthrough();

/** A room's invoices between two days, oldest first: [{ id, date, vendor }]. */
async function meOrders(fetchImpl: Fetch, key: string, unitId: string, start: string, end: string) {
  const out: { id: string; date: string; vendor: string }[] = [];
  let nextPage: string | null = null;
  for (let page = 0; page < MARGINEDGE.maxPages; page++) {
    const p = ordersReply.safeParse(await meGet(fetchImpl, key, '/orders', { startDate: start, endDate: end, restaurantUnitId: unitId, ...(nextPage ? { nextPage } : {}) }));
    if (!p.success) throw new BooksFeedError('MarginEdge’s list of invoices wasn’t in the shape its API describes. Nothing was saved.');
    for (const o of p.data.orders) {
      const date = day10(o.invoiceDate);
      if (date) out.push({ id: o.orderId, date, vendor: (o.vendorName ?? '').trim() });
    }
    nextPage = p.data.nextPage ?? null;
    if (!nextPage) break;
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

// ── connect (owner) ──────────────────────────────────────────────────────────
const KEY = /^[\x21-\x7e]{16,300}$/;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Save a MarginEdge key: tried against MarginEdge first, sealed only when it works. Each MarginEdge restaurant is
 * matched to a room when the names are the same (or there is one of each); the owner matches the rest.
 */
export async function connectMarginEdge(db: Db, v: V, raw: unknown, fetchImpl: Fetch = fetch) {
  owner(v, 'connect MarginEdge');
  const key = String((raw as { apiKey?: unknown } | null)?.apiKey ?? '').trim();
  if (!KEY.test(key)) throw new InputError('That doesn’t look like a MarginEdge API key. Copy the whole key, with no spaces.');
  // Said on the card, where the person is typing: a refusal here is theirs to fix, not a crash.
  const found = await meUnits(fetchImpl, key).catch((e) => { throw e instanceof BooksFeedError ? new InputError(e.message.replace(' The next run will try again.', ' Try again in a minute.')) : e; });
  if (!found.length) throw new InputError('That key works, but MarginEdge shows no restaurants for it. Ask a MarginEdge admin to make the key.');
  const mine = await db.select({ id: rooms.id, loc: rooms.loc }).from(rooms).where(eq(rooms.orgId, v.orgId));
  const real = mine.filter((r) => r.id !== 'all').map((r) => ({ id: r.id, name: String((r.loc as { name?: unknown } | null)?.name ?? r.id) }));
  const taken = new Set<string>();
  const units: Unit[] = found.map((u) => {
    const hit = found.length === 1 && real.length === 1 ? real[0] : real.find((r) => !taken.has(r.id) && norm(r.name) === norm(u.name));
    if (hit) taken.add(hit.id);
    return { id: u.id, name: u.name.slice(0, 80), roomId: hit?.id ?? null };
  });
  const c: MeConn = { provider: 'marginedge', keySealed: seal(key), units, through: {}, sync: { state: 'off', at: null, error: null, rooms: {} }, at: new Date().toISOString() };
  await writeConn(db, v.orgId, c);
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'books.connected', detail: { provider: 'marginedge', units: units.length, matched: units.filter((u) => u.roomId).length } });
  return { units };
}

const unitsBody = z.array(z.object({ id: z.string().min(1).max(100), roomId: z.string().max(100).nullable() })).max(500);
/** Match MarginEdge's restaurants to rooms (one room per restaurant, never two on one room). */
export async function mapMarginEdge(db: Db, v: V, raw: unknown) {
  owner(v, 'match MarginEdge’s restaurants');
  const c = await readConn(db, v.orgId);
  if (!c) throw new InputError('MarginEdge isn’t connected.');
  const p = unitsBody.safeParse(raw);
  if (!p.success) throw new InputError('Pick a restaurant for each MarginEdge location.');
  const ids = new Set((await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, v.orgId))).map((r) => r.id).filter((id) => id !== 'all'));
  const used = new Set<string>();
  for (const m of p.data) {
    if (m.roomId == null) continue;
    if (!ids.has(m.roomId)) throw new InputError(`There is no room '${m.roomId}' in this group.`);
    if (used.has(m.roomId)) throw new InputError('Two MarginEdge locations can’t feed the same restaurant.');
    used.add(m.roomId);
  }
  c.units = c.units.map((u) => { const m = p.data.find((x) => x.id === u.id); return m ? { ...u, roomId: m.roomId } : u; });
  await writeConn(db, v.orgId, c);
  return c.units;
}

export async function disconnectMarginEdge(db: Db, v: V) {
  if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can disconnect MarginEdge.');
  const c = await readConn(db, v.orgId);
  if (!c) return { removed: false };
  await db.delete(snapshots).where(and(eq(snapshots.orgId, v.orgId), eq(snapshots.roomId, ''), eq(snapshots.kind, KIND)));
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'books.disconnected', detail: { provider: 'marginedge' } });
  return { removed: true };
}

// ── the nightly run ──────────────────────────────────────────────────────────
const itemKey = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
/** The most lines one save may hold (commitInput refuses more than 5,000 rows). */
export const MAX_LINES = 4_500;

/**
 * Invoice lines from MarginEdge's invoices, one per item and day: quantities added, the price the average paid per
 * unit. Credits and lines with no name, price or quantity are left out and counted, never repaired.
 */
export function invoiceLines(orders: { date: string; vendor: string; isCredit?: boolean | null; lineItems?: { vendorItemName?: string | null; quantity?: number | null; unitPrice?: number | null }[] | null }[]) {
  const by = new Map<string, { item: string; vendor: string; date: string; qty: number; spend: number }>();
  let leftOut = 0;
  for (const o of orders) {
    if (o.isCredit) { leftOut += o.lineItems?.length ?? 0; continue; }
    for (const l of o.lineItems ?? []) {
      const item = String(l.vendorItemName ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
      const qty = Number(l.quantity), price = Number(l.unitPrice);
      if (!item || !(qty > 0 && qty <= 100000) || !(price > 0 && price <= 5000)) { leftOut++; continue; }
      const k = `${itemKey(item)}|${o.date}`;
      const had = by.get(k);
      if (had) { had.qty += qty; had.spend += qty * price; }
      else by.set(k, { item, vendor: o.vendor.slice(0, 40), date: o.date, qty, spend: qty * price });
    }
  }
  const lines: Line[] = [...by.values()].map((x) => ({ item: x.item, vendor: x.vendor, unit_price: Math.round((x.spend / x.qty) * 100) / 100, qty: Math.round(x.qty * 100) / 100, date: x.date }));
  return { lines: lines.sort((a, b) => a.date.localeCompare(b.date) || a.item.localeCompare(b.item)), leftOut };
}

async function end(db: Db, orgId: string, c: MeConn, state: SyncState['state'], error: string | null, now: Date) {
  const was = c.sync.state;
  c.sync = { ...c.sync, state, at: now.toISOString(), error };
  await writeConn(db, orgId, c);
  if ((state === 'failing' || state === 'held') && was !== state) {
    await notify(db, { orgId, kind: 'pos.sync', severity: 'warn', title: state === 'held' ? 'MarginEdge invoices need a look' : 'MarginEdge stopped', body: `${error} Supplier prices stay on the last invoices that came in. Dropping invoices on the Data page still works.`, link: '/connect', dedupe: `books-marginedge-${state}-${now.toISOString().slice(0, 10)}` }).catch(() => null);
  }
  if (state === 'live' && was !== 'live') {
    await notify(db, { orgId, kind: 'pos.sync', title: 'MarginEdge is running', body: 'Your invoices from MarginEdge are in. New ones load every night by themselves.', link: '/connect', dedupe: 'books-marginedge-live' }).catch(() => null);
  }
  await db.insert(auditLog).values({ orgId, userId: null, action: 'books.synced', detail: { provider: 'marginedge', state } });
  return state === 'failing' || state === 'held' ? { ok: false as const, provider: 'marginedge' as const, state, error } : { ok: true as const, provider: 'marginedge' as const, state, rooms: c.sync.rooms };
}

/** One run for one group: each matched restaurant's new invoices, checked and saved as its invoice lines. */
export async function syncMarginEdge(db: Db, orgId: string, { fetchImpl = fetch, now = new Date() }: { fetchImpl?: Fetch; now?: Date } = {}) {
  const c = await readConn(db, orgId);
  if (!c) return { skipped: 'MarginEdge isn’t connected.' };
  const matched = c.units.filter((u) => u.roomId);
  if (!matched.length) return { skipped: 'No MarginEdge location is matched to a restaurant yet.' };
  const today = localStamp(now.toISOString(), DEFAULT_TZ).slice(0, 10);
  const floor = addDays(today, -MARGINEDGE.keepDays);
  let key: string;
  try { key = unseal(c.keySealed); } catch { return end(db, orgId, c, 'failing', 'The saved MarginEdge key can’t be read any more. Paste the key again.', now); }
  const loaded = await loadDataset(db, orgId);
  let budget: number = MARGINEDGE.maxOrdersPerRun;
  let more = false;
  const held: string[] = [];
  try {
    // The restaurant furthest behind goes first, so a run's budget never starves the same one every night.
    for (const u of [...matched].sort((x, y) => (c.through[x.roomId!] ?? '').localeCompare(c.through[y.roomId!] ?? ''))) {
      const roomId = u.roomId!;
      const from = c.through[roomId] ? addDays(c.through[roomId]!, -MARGINEDGE.overlapDays) : floor;
      const start = from < floor ? floor : from;
      const list = await meOrders(fetchImpl, key, u.id, start, today);
      const hadAll = budget === MARGINEDGE.maxOrdersPerRun;
      const take = list.slice(0, Math.max(0, budget));
      budget = Math.max(0, budget - take.length);
      // A run that stops part-way stops on a whole day, so a day's quantities are never half added.
      let reached = today;
      if (take.length < list.length) {
        more = true;
        const cut = list[take.length]!.date;
        while (take.length && take.at(-1)!.date === cut) take.pop();
        // One day with more invoices than a whole run may read: with the whole budget in hand that day is read
        // whole, so the run always moves forward.
        if (!take.length && hadAll) take.push(...list.filter((o) => o.date === cut));
        reached = take.at(-1)?.date ?? c.through[roomId] ?? start;
      }
      const orders = [];
      for (const o of take) {
        const body = await meGet(fetchImpl, key, `/orders/${encodeURIComponent(o.id)}`, { restaurantUnitId: u.id });
        const p = orderReply.safeParse(body);
        if (!p.success) throw new BooksFeedError('A MarginEdge invoice wasn’t in the shape its API describes. Nothing was saved.');
        await keepRaw(db, { orgId, roomId, source: 'marginedge', kind: 'order', day: o.date, body }).catch(() => null);
        orders.push({ date: day10(p.data.invoiceDate) ?? o.date, vendor: (p.data.vendorName ?? o.vendor ?? '').trim(), isCredit: p.data.isCredit, lineItems: p.data.lineItems });
      }
      const { lines, leftOut } = invoiceLines(orders);
      // What the room already holds stays, inside the window; a day MarginEdge sent again is MarginEdge's.
      const [last] = await db.select().from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.roomId, roomId), eq(inputs.kind, 'invoices'), eq(inputs.undone, false))).orderBy(desc(inputs.createdAt)).limit(1);
      const fresh = new Set(lines.map((l) => `${itemKey(l.item)}|${l.date}`));
      const redone = new Set(orders.map((o) => o.date));
      const kept = ((last?.rows ?? []) as Partial<Line>[]).filter((r) => r.item && (!r.date || (r.date >= floor && !(redone.has(r.date) && last?.userId == null) && !fresh.has(`${itemKey(r.item)}|${r.date}`))));
      let rows = [...kept, ...lines];
      // A save holds at most MAX_LINES lines: past that the oldest whole days go, and the save says from when.
      let keptFrom: string | null = null;
      if (rows.length > MAX_LINES) {
        const dated = rows.filter((r) => r.date).sort((x, y) => y.date!.localeCompare(x.date!));
        const room4 = MAX_LINES - (rows.length - dated.length);
        keptFrom = dated[Math.max(0, room4 - 1)]?.date ?? null;
        // Only whole days: the cut day itself is dropped unless all of it fits.
        const fits = dated.filter((r) => keptFrom != null && r.date! > keptFrom);
        const onCut = dated.filter((r) => r.date === keptFrom);
        const whole = fits.length + onCut.length <= room4 ? [...fits, ...onCut] : fits;
        if (whole.length === fits.length && fits.length) keptFrom = fits.at(-1)!.date!;
        rows = [...rows.filter((r) => !r.date), ...whole];
      }
      if (!lines.length) { c.through[roomId] = reached; c.sync.rooms[roomId] = c.sync.rooms[roomId] ?? { lines: 0, newest: null }; continue; }
      const room = (loaded?.ds.rooms as Record<string, unknown> | undefined)?.[roomId];
      const checked = checkRows('invoices', rows, room, null, { now }) as { ok: boolean; rows: unknown[]; issues: { row: number; level: string; msg: string; confirm?: boolean }[]; error: string | null };
      if (!checked.ok) { held.push(`${u.name}: ${checked.error ?? 'a line did not pass its checks'}`); continue; }
      if (last && stable(last.rows) === stable(checked.rows)) { c.through[roomId] = reached; continue; }
      // A name close to one already here is kept as MarginEdge wrote it (these are the supplier's own item names, read
      // from the invoice, and holding the run would leave nobody a way to say yes), and the save says how many.
      const alike = checked.issues.filter((i) => i.confirm).length;
      await commitInput(db, { orgId, userId: null, roomId, kind: 'invoices', rows: checked.rows as never, summary: `MarginEdge · ${lines.length} invoice line${lines.length === 1 ? '' : 's'} to ${lines.at(-1)!.date}${leftOut ? ` · ${leftOut} left out` : ''}${keptFrom ? ` · kept from ${keptFrom}` : ''}${alike ? ` · ${alike} named close to an item already here` : ''}` });
      c.through[roomId] = reached;
      c.sync.rooms[roomId] = { lines: rows.length, newest: lines.at(-1)!.date };
      dataChanged(orgId, roomId);
    }
  } catch (e) {
    return end(db, orgId, c, 'failing', e instanceof BooksFeedError ? e.message : 'The MarginEdge run hit an unexpected error. The next run will try again.', now);
  }
  if (held.length) return end(db, orgId, c, 'held', `These invoices were not saved because a line did not pass its checks. ${held.join(' · ').slice(0, 400)}`, now);
  return end(db, orgId, c, more ? 'backfilling' : 'live', null, now);
}
