// The fixes to the storage layer and what its rows are used for
// (docs/STORAGE.md, "What the stored data is for"). Every name and number
// below is invented.
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { scheduledShifts } from '../lib/data/standard.js';
import { adaptDay } from '../lib/data/pos/index.js';
import type { Db } from '../server/db/client';
import { rawPayloads, stdDays, users } from '../server/db/schema';
import { commitInput, createSampleOrg } from '../server/org';
import { runRecompute } from '../server/recompute';
import { keepRaw, pruneOriginals, storeDay, storeSchedule, syncLines } from '../server/storage';
import { corrections, downloadTable, health, priceHistory, scheduledVsWorked } from '../server/storage-reads';
import { freshDb } from './helpers/db';
import { TOAST_SAME_DAY } from './helpers/pos-fixtures.js';

let db: Db;
let orgId: string;
let otherOrg: string;
const evening = () => adaptDay('toast', TOAST_SAME_DAY).day as { date: string; orders: { tips: number }[] };
const now = new Date('2026-11-01T18:00:00Z');

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'O', email: 'o@example.com' }, { id: 'u2', name: 'P', email: 'p@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  otherOrg = (await createSampleOrg(db, { ownerId: 'u2' })).id;
});

describe('what a source sent, kept once per day', () => {
  it('the same body on two days is two rows, and sending it again marks it seen', async () => {
    const a = await keepRaw(db, { orgId, roomId: 'oakland', source: 'toast', kind: 'orders', day: '2026-10-24', body: [] });
    const b = await keepRaw(db, { orgId, roomId: 'oakland', source: 'toast', kind: 'orders', day: '2026-10-25', body: [] });
    expect(b.isNew).toBe(true);
    expect(b.id).not.toBe(a.id);
    const refs1 = await keepRaw(db, { orgId, roomId: 'oakland', source: 'toast', kind: 'refs', body: { tz: 'America/Los_Angeles' } });
    const [before] = await db.select({ at: rawPayloads.lastSeenAt }).from(rawPayloads).where(eq(rawPayloads.id, refs1.id));
    await new Promise((r) => setTimeout(r, 5));
    const refs2 = await keepRaw(db, { orgId, roomId: 'oakland', source: 'toast', kind: 'refs', body: { tz: 'America/Los_Angeles' } });
    expect(refs2).toMatchObject({ id: refs1.id, isNew: false });
    const [after] = await db.select({ at: rawPayloads.lastSeenAt }).from(rawPayloads).where(eq(rawPayloads.id, refs1.id));
    expect(after!.at.getTime()).toBeGreaterThan(before!.at.getTime());
  });

  it('the 7-year cleanup keeps a reference list still in use and drops one last seen 8 years ago', async () => {
    const used = await keepRaw(db, { orgId, roomId: 'oakland', source: 'toast', kind: 'refs', body: { v: 1 } });
    const gone = await keepRaw(db, { orgId, roomId: 'oakland', source: 'toast', kind: 'refs', body: { v: 2 } });
    await db.update(rawPayloads).set({ receivedAt: new Date('2018-01-01'), lastSeenAt: new Date('2018-01-01') }).where(eq(rawPayloads.id, gone.id));
    await db.update(rawPayloads).set({ receivedAt: new Date('2018-01-01') }).where(eq(rawPayloads.id, used.id));
    expect(await pruneOriginals(db, now)).toMatchObject({ raw_payloads: 1 });
    expect((await db.select({ id: rawPayloads.id }).from(rawPayloads)).map((r) => r.id)).toEqual([used.id]);
  });
});

describe('the weekly re-check', () => {
  it('marks each day it checked, so the next run starts with the ones checked longest ago', async () => {
    await storeDay(db, { orgId, roomId: 'oakland', day: evening() as never });
    expect(await runRecompute(db, orgId, { roomId: 'oakland' })).toMatchObject({ checked: 1, cannot: 1 }); // nothing raw kept for a hand-stored day
    const [d] = await db.select({ checkedAt: stdDays.checkedAt }).from(stdDays).where(eq(stdDays.orgId, orgId));
    expect(d!.checkedAt).toBeInstanceOf(Date);
  });
});

describe('what the stored rows are used for', () => {
  it('supplier prices over time: a rise of 3% or more is flagged, the same line twice counts once, other groups never show', async () => {
    const line = (date: string, unit_price: number) => ({ date, invoice: `INV-${date}`, vendor: 'Coast Fish', item: 'Salmon', unit: 'lb', billed: 20, received: 20, unit_price });
    const flat = (date: string) => ({ date, invoice: `B-${date}`, vendor: 'Valley Farms', item: 'Lemons', unit: 'case', billed: 2, received: 2, unit_price: 30 });
    await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'deliveries', rows: [line('2026-09-01', 12), line('2026-10-01', 12.6), line('2026-10-01', 12.6), flat('2026-09-01'), flat('2026-10-01')] });
    await syncLines(db, orgId, 'oakland');
    const p = await priceHistory(db, orgId, 'oakland', { now });
    expect(p.rose).toBe(1);
    expect(p.items[0]).toMatchObject({ item: 'Salmon', first: { unitCents: 1200 }, last: { unitCents: 1260 }, changeCents: 60, share: 0.05, rose: true, claim: 'Observed' });
    expect(p.items[0]!.points).toHaveLength(2);
    expect(p.items.find((i) => i.item === 'Lemons')).toMatchObject({ rose: false, changeCents: 0 });
    expect((await priceHistory(db, otherOrg, 'oakland', { now })).items).toEqual([]);
  });

  it('hours scheduled beside hours worked: only days with both sides are compared, never a person or a wage', async () => {
    const day = evening();
    const worked = await storeDay(db, { orgId, roomId: 'oakland', day: day as never });
    const shifts = scheduledShifts([{ id: 1, user_id: 4, role_id: 9, start: `${day.date}T23:00:00Z`, end: `${day.date}T23:30:00Z` }]);
    await storeSchedule(db, { orgId, roomId: 'oakland', source: '7shifts:schedule', day: day.date, shifts });
    await storeSchedule(db, { orgId, roomId: 'oakland', source: '7shifts:schedule', day: '2026-10-25', shifts: scheduledShifts([{ id: 2, user_id: 4, start: '2026-10-25T23:00:00Z', end: '2026-10-26T03:00:00Z' }]) });
    const l = await scheduledVsWorked(db, orgId, 'oakland', { now });
    const first = l.days.find((d) => d.day === day.date)!;
    expect(first).toMatchObject({ scheduledHours: 0.5, workedHours: worked.totals.laborHours, missing: null });
    expect(first.overHours).toBeCloseTo(worked.totals.laborHours - 0.5, 2);
    expect(l.days.find((d) => d.day === '2026-10-25')).toMatchObject({ scheduledHours: 4, workedHours: null, overHours: null, missing: 'clock-ins' });
    expect(l.compared).toBe(1);
    expect(JSON.stringify(l)).not.toMatch(/7s:|Cents|Ana Ruiz/);
  });

  it('a late correction shows with its change; a day sent once does not', async () => {
    const day = evening();
    await storeDay(db, { orgId, roomId: 'oakland', day: day as never });
    const later = structuredClone(day); later.orders[0]!.tips += 5;
    await storeDay(db, { orgId, roomId: 'oakland', day: later as never });
    const c = await corrections(db, orgId, 'oakland', { now });
    expect(c.days).toEqual([expect.objectContaining({ source: 'toast', day: day.date, revisions: 2, change: { tipsCents: 500 } })]);
    expect((await corrections(db, otherOrg, 'oakland', { now })).days).toEqual([]);
  });

  it('feed health: days per source, the newest, and a source that stopped landing', async () => {
    await storeDay(db, { orgId, roomId: 'oakland', day: evening() as never });
    const h = await health(db, orgId, 'oakland', { now });
    expect(h.sources).toEqual([expect.objectContaining({ source: 'toast', days: 1, newest: '2026-10-24' })]);
    expect(h.stale).toEqual(['toast']);
  });
});

describe('the owner download of one stored table', () => {
  it('is CSV of the group’s own rows, references only, with formula-looking cells made safe', async () => {
    const day = evening();
    await storeDay(db, { orgId, roomId: 'oakland', day: day as never });
    await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'deliveries', rows: [{ date: '2026-10-01', invoice: 'X', vendor: '=HYPERLINK("x")', item: 'Salmon', unit: 'lb', billed: 1, received: 1, unit_price: 2 }] });
    await syncLines(db, orgId, 'oakland');
    const read = async (it: AsyncGenerator<string>) => { let s = ''; for await (const p of it) s += p; return s; };
    const checks = await read(downloadTable(db, orgId, 'std_checks'));
    const [head, ...rows] = checks.trim().split('\n');
    expect(head).toMatch(/^room_id,source,day,revision,check_id/);
    expect(rows.length).toBeGreaterThan(0);
    expect(checks).not.toMatch(/Ana Ruiz/);
    expect((await read(downloadTable(db, otherOrg, 'std_checks'))).trim().split('\n')).toHaveLength(1);
    expect((await read(downloadTable(db, orgId, 'std_checks', { roomIds: ['berkeley'] }))).trim().split('\n')).toHaveLength(1);
    expect((await read(downloadTable(db, orgId, 'std_checks', { from: '2026-10-25' }))).trim().split('\n')).toHaveLength(1);
    expect(await read(downloadTable(db, orgId, 'std_invoice_lines'))).toContain(`"'=HYPERLINK(""x"")"`);
    const days = await read(downloadTable(db, orgId, 'std_days'));
    expect(days).not.toMatch(/people|Ana Ruiz/);
    expect(await db.select().from(stdDays).where(and(eq(stdDays.orgId, orgId)))).toHaveLength(1);
  });
});
