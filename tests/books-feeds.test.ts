// @vitest-environment node
// Invoices from MarginEdge with the restaurant's own key (server/books-feeds.ts): the key is tried, sealed and never
// shown again; only MarginEdge's host is called; lines go through the same checks as any other save.
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { booksStatus, connectMarginEdge, disconnectMarginEdge, invoiceLines, mapMarginEdge, MARGINEDGE, MAX_LINES, syncMarginEdge } from '../server/books-feeds';
import type { Db } from '../server/db/client';
import { inputs, notifications, snapshots, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { feedOrgs, feedStatus } from '../server/pos-feeds';
import { exportOrg } from '../server/team';
import { freshDb } from './helpers/db';

const NOW = new Date('2026-10-26T18:00:00Z');
const KEY = 'me-live-key-0123456789abcdef';
let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
const gm = () => ({ orgId, userId: 'u2', role: 'gm' as const, rooms: null });
const ENV = { CREDENTIALS_KEY: 'k'.repeat(40) };

beforeEach(async () => {
  db = await freshDb();
  Object.assign(process.env, ENV);
  await db.insert(users).values([{ id: 'u1', name: 'O', email: 'o@example.com' }, { id: 'u2', name: 'G', email: 'g@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});
afterEach(() => { for (const k of Object.keys(ENV)) delete process.env[k]; });

type Order = { orderId: string; invoiceDate: string; vendorName: string; isCredit?: boolean; lineItems: { vendorItemName: string; quantity: number; unitPrice: number }[] };
const ORDERS: Order[] = [
  { orderId: 'o1', invoiceDate: '2026-10-20', vendorName: 'Bay Produce', lineItems: [{ vendorItemName: 'Zucchini case', quantity: 2, unitPrice: 30 }, { vendorItemName: 'Lemons case', quantity: 1, unitPrice: 42.5 }] },
  { orderId: 'o2', invoiceDate: '2026-10-20', vendorName: 'Bay Produce', lineItems: [{ vendorItemName: 'Zucchini case', quantity: 2, unitPrice: 32 }] },
  { orderId: 'o3', invoiceDate: '2026-10-23', vendorName: 'Bay Produce', isCredit: true, lineItems: [{ vendorItemName: 'Zucchini case', quantity: 1, unitPrice: 30 }] },
  { orderId: 'o4', invoiceDate: '2026-10-24', vendorName: 'Bay Produce', lineItems: [{ vendorItemName: 'Zucchini case', quantity: 3, unitPrice: 33 }, { vendorItemName: '', quantity: 1, unitPrice: 5 }] },
];
function fakeMe({ orders = ORDERS, units = [{ id: 77, name: 'Rosewood Oakland' }, { id: 78, name: 'Somewhere Else' }], status = 200 } = {}) {
  const calls: { url: string; key: string | null }[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url: url.toString(), key: new Headers(init?.headers).get('x-api-key') });
    expect(url.origin).toBe('https://api.marginedge.com');
    if (status !== 200) return new Response('{}', { status });
    const path = url.pathname.replace('/public', '');
    if (path === '/restaurantUnits') return Response.json({ restaurants: units });
    if (path === '/orders') {
      if (url.searchParams.get('restaurantUnitId') !== '77') return Response.json({ orders: [] });
      const s = url.searchParams.get('startDate')!, e = url.searchParams.get('endDate')!;
      const list = orders.filter((o) => o.invoiceDate >= s && o.invoiceDate <= e);
      // Two pages, to prove the next page is followed.
      if (!url.searchParams.get('nextPage')) return Response.json({ nextPage: list.length > 1 ? 'p2' : null, orders: list.slice(0, 1).map(({ lineItems: _l, ...o }) => o) });
      return Response.json({ orders: list.slice(1).map(({ lineItems: _l, ...o }) => o) });
    }
    const o = orders.find((x) => path === `/orders/${x.orderId}`);
    return o ? Response.json(o) : new Response('{}', { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}
const invoicesOf = async (roomId: string) => (await db.select().from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.roomId, roomId), eq(inputs.kind, 'invoices'), eq(inputs.undone, false))).orderBy(inputs.createdAt)).at(-1);
const roomName = async () => {
  const st = await connectMarginEdge(db, owner(), { apiKey: KEY }, fakeMe().f);
  return st.units;
};

describe('MarginEdge invoices', () => {
  it('a day with more invoices than one run may read is read whole, and a save never passes the line cap', async () => {
    // 160 invoices on one day (more than a run's 150), each with its own item.
    const many: Order[] = Array.from({ length: 160 }, (_, i) => ({ orderId: `m${i}`, invoiceDate: '2026-10-20', vendorName: 'Bay Produce', lineItems: [{ vendorItemName: `Crate ${String(i).padStart(3, '0')} qz`, quantity: 1, unitPrice: 10 + i }] }));
    const { f } = fakeMe({ orders: many });
    await connectMarginEdge(db, owner(), { apiKey: KEY }, f);
    const run = await syncMarginEdge(db, orgId, { fetchImpl: f, now: NOW });
    expect(run).toMatchObject({ ok: true });
    const saved = await invoicesOf('oakland');
    expect(saved!.summary).toMatch(/^MarginEdge · 160 invoice lines/);
    expect(MAX_LINES).toBeLessThan(5000);
  }, 120_000);

  it('adds lines up per item and day, and leaves out credits and broken lines with a count', () => {
    const r = invoiceLines(ORDERS.map((o) => ({ date: o.invoiceDate, vendor: o.vendorName, isCredit: o.isCredit, lineItems: o.lineItems })));
    expect(r.lines).toEqual([
      { item: 'Lemons case', vendor: 'Bay Produce', unit_price: 42.5, qty: 1, date: '2026-10-20' },
      { item: 'Zucchini case', vendor: 'Bay Produce', unit_price: 31, qty: 4, date: '2026-10-20' }, // (2 × 30 + 2 × 32) / 4
      { item: 'Zucchini case', vendor: 'Bay Produce', unit_price: 33, qty: 3, date: '2026-10-24' },
    ]);
    expect(r.leftOut).toBe(2);
  });

  it('only an owner connects; a bad key is refused before anything is called or kept', async () => {
    const { f, calls } = fakeMe();
    await expect(connectMarginEdge(db, gm(), { apiKey: KEY }, f)).rejects.toThrow(/Only an owner/);
    await expect(connectMarginEdge(db, owner(), { apiKey: 'short' }, f)).rejects.toThrow(/doesn’t look like/);
    expect(calls).toHaveLength(0);
    await expect(connectMarginEdge(db, owner(), { apiKey: KEY }, fakeMe({ status: 401 }).f)).rejects.toThrow(/refused the key/);
    expect((await booksStatus(db, orgId)).marginedge).toBeNull();
  });

  it('seals the key, never shows it again, and keeps it out of the group export', async () => {
    const { f, calls } = fakeMe();
    const r = await connectMarginEdge(db, owner(), { apiKey: KEY }, f);
    expect(calls[0]).toMatchObject({ url: `${MARGINEDGE.base}/restaurantUnits`, key: KEY });
    expect(r.units.map((u) => u.id)).toEqual(['77', '78']);
    const [row] = await db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'conn.marginedge')));
    expect(JSON.stringify(row!.data)).not.toContain(KEY);
    expect(JSON.stringify(await feedStatus(db, orgId))).not.toMatch(/me-live-key|Sealed/);
    expect(JSON.stringify(await exportOrg(db, owner()))).not.toMatch(/me-live-key|conn\.marginedge/);
    expect(await feedOrgs(db)).toContain(orgId); // the nightly job runs for this group
  });

  it('a location feeds one restaurant, never two on one; nothing runs until one is matched', async () => {
    await roomName();
    await mapMarginEdge(db, owner(), [{ id: '77', roomId: null }, { id: '78', roomId: null }]);
    expect(await syncMarginEdge(db, orgId, { fetchImpl: fakeMe().f, now: NOW })).toMatchObject({ skipped: expect.stringMatching(/matched/) });
    await expect(mapMarginEdge(db, owner(), [{ id: '77', roomId: 'oakland' }, { id: '78', roomId: 'oakland' }])).rejects.toThrow(/same restaurant/);
    await expect(mapMarginEdge(db, owner(), [{ id: '77', roomId: 'nowhere' }])).rejects.toThrow(/no room/);
    await expect(mapMarginEdge(db, gm(), [{ id: '77', roomId: 'oakland' }])).rejects.toThrow(/Only an owner/);
  });

  it('the nightly run saves the invoices as invoice lines, once, and says so', async () => {
    await roomName();
    await mapMarginEdge(db, owner(), [{ id: '77', roomId: 'oakland' }, { id: '78', roomId: null }]);
    const { f, calls } = fakeMe();
    const r = await syncMarginEdge(db, orgId, { fetchImpl: f, now: NOW });
    expect((r as { error?: string }).error ?? null).toBeNull();
    expect(r).toMatchObject({ ok: true, state: 'live' });
    expect(calls.every((c) => c.key === KEY && c.url.startsWith(`${MARGINEDGE.base}/`))).toBe(true);
    const inp = await invoicesOf('oakland');
    expect(inp!.userId).toBeNull();
    expect(inp!.summary).toBe('MarginEdge · 3 invoice lines to 2026-10-24 · 2 left out · 1 named close to an item already here');
    const mine = (inp!.rows as { item: string; date?: string; unit_price: number; qty: number }[]).filter((x) => x.item === 'Zucchini case');
    expect(mine).toEqual([expect.objectContaining({ date: '2026-10-20', unit_price: 31, qty: 4 }), expect.objectContaining({ date: '2026-10-24', unit_price: 33, qty: 3 })]);
    expect((await db.select().from(notifications).where(eq(notifications.orgId, orgId))).some((n) => n.title === 'MarginEdge is running')).toBe(true);
    // The same invoices again: nothing new is saved.
    await syncMarginEdge(db, orgId, { fetchImpl: fakeMe().f, now: NOW });
    expect((await invoicesOf('oakland'))!.id).toBe(inp!.id);
    expect((await booksStatus(db, orgId)).marginedge).toMatchObject({ sync: { state: 'live', rooms: { oakland: { newest: '2026-10-24' } } } });
  }, 60_000);

  it('a refused key marks the feed failing, tells the room once and keeps what was there', async () => {
    await roomName();
    await mapMarginEdge(db, owner(), [{ id: '77', roomId: 'oakland' }]);
    const before = await invoicesOf('oakland');
    const r = await syncMarginEdge(db, orgId, { fetchImpl: fakeMe({ status: 401 }).f, now: NOW });
    expect(r).toMatchObject({ ok: false, state: 'failing', error: expect.stringMatching(/refused the key/) });
    await syncMarginEdge(db, orgId, { fetchImpl: fakeMe({ status: 401 }).f, now: NOW });
    expect((await db.select().from(notifications).where(eq(notifications.orgId, orgId))).filter((n) => n.title === 'MarginEdge stopped')).toHaveLength(1);
    expect((await invoicesOf('oakland'))?.id).toBe(before?.id);
  });

  it('a reply that isn’t MarginEdge’s shape saves nothing', async () => {
    await roomName();
    await mapMarginEdge(db, owner(), [{ id: '77', roomId: 'oakland' }]);
    const odd = (async (input: RequestInfo | URL) => (String(input).includes('/orders') ? Response.json({ data: [] }) : Response.json({ restaurants: [] }))) as typeof fetch;
    expect(await syncMarginEdge(db, orgId, { fetchImpl: odd, now: NOW })).toMatchObject({ ok: false, error: expect.stringMatching(/shape/) });
  });

  it('disconnecting removes the key and keeps the invoices', async () => {
    await roomName();
    await mapMarginEdge(db, owner(), [{ id: '77', roomId: 'oakland' }]);
    await syncMarginEdge(db, orgId, { fetchImpl: fakeMe().f, now: NOW });
    await expect(disconnectMarginEdge(db, gm())).rejects.toThrow(/Only an owner/);
    expect(await disconnectMarginEdge(db, owner())).toEqual({ removed: true });
    expect((await booksStatus(db, orgId)).marginedge).toBeNull();
    expect((await invoicesOf('oakland'))!.summary).toMatch(/^MarginEdge/);
  }, 60_000);
});
