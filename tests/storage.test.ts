// The storage layer for real restaurants (docs/STORAGE.md): what a source
// sent is kept as sent, each day is kept as standard rows by revision, a
// stored day replays to the same figures, lines are kept per entry, and the
// 7-year limit is enforced. Every name and number below is invented.
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { toExportRows } from '../lib/data/pos/canonical.js';
import { adaptDay } from '../lib/data/pos/index.js';
import type { Db } from '../server/db/client';
import { ingestRuns, notifications, rawPayloads, stdDays, stdInvoiceLines, stdShifts, testWindows, users } from '../server/db/schema';
import { drainEvents } from '../server/events';
import { runJob } from '../server/jobs';
import { commitInput, createSampleOrg, undoInput } from '../server/org';
import { syncToast } from '../server/pos-sync';
import { runRecompute, storageCounts } from '../server/recompute';
import { connectSevenShifts, pullSchedules } from '../server/sevenshifts';
import { dataRevisions, keepRaw, loadDay, pruneOriginals, readRaw, storeDay, syncLines } from '../server/storage';
import { connectToast } from '../server/toast-conn';
import { freshDb } from './helpers/db';
import { fakeToastApi, GUID } from './helpers/fake-toast';
import { TOAST_SAME_DAY } from './helpers/pos-fixtures.js';

let db: Db;
let orgId: string;
let otherOrg: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
const evening = () => adaptDay('toast', TOAST_SAME_DAY).day as { date: string; orders: { tips: number }[] };

beforeEach(async () => {
  db = await freshDb();
  process.env.CREDENTIALS_KEY = 'k'.repeat(40);
  await db.insert(users).values([{ id: 'u1', name: 'O', email: 'o@example.com' }, { id: 'u2', name: 'P', email: 'p@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  otherOrg = (await createSampleOrg(db, { ownerId: 'u2' })).id;
});
afterEach(() => { delete process.env.CREDENTIALS_KEY; });

describe('what a source sent', () => {
  it('is kept once, compressed, read back exactly, and only by its own group', async () => {
    const body = { orders: [{ guid: 'o1', amount: 12.5 }] };
    const a = await keepRaw(db, { orgId, roomId: 'oakland', source: 'toast', kind: 'orders', day: '2026-10-24', body });
    const b = await keepRaw(db, { orgId, roomId: 'oakland', source: 'toast', kind: 'orders', day: '2026-10-24', body });
    expect(a.isNew).toBe(true);
    expect(b).toMatchObject({ id: a.id, isNew: false });
    expect((await readRaw(db, orgId, a.id))!.body).toEqual(body);
    expect(await readRaw(db, otherOrg, a.id)).toBeNull();
    const [row] = await db.select().from(rawPayloads).where(eq(rawPayloads.id, a.id));
    expect(row!.body.toString('utf8')).not.toContain('o1'); // stored compressed
  });
});

describe('a day as standard rows', () => {
  it('keeps revisions: the same pull is no new one, a late tip is, and both stay readable', async () => {
    const day = evening();
    const r1 = await storeDay(db, { orgId, roomId: 'oakland', day: day as never });
    expect(r1).toMatchObject({ revision: 1, changed: true });
    expect(await storeDay(db, { orgId, roomId: 'oakland', day: day as never })).toMatchObject({ revision: 1, changed: false });

    const later = structuredClone(day);
    later.orders[0]!.tips += 5;
    const r2 = await storeDay(db, { orgId, roomId: 'oakland', day: later as never });
    expect(r2).toMatchObject({ revision: 2, changed: true });
    expect(r2.totals.tipsCents - r1.totals.tipsCents).toBe(500);

    const first = await loadDay(db, orgId, 'oakland', 'toast', day.date, 1, { people: true });
    const latest = await loadDay(db, orgId, 'oakland', 'toast', day.date, undefined, { people: true });
    expect(latest!.revision).toBe(2);
    // Read back from the database, a day gives exactly the export rows (and so the figures) it came in with.
    expect(toExportRows(first!.day)).toEqual(toExportRows(day));
    expect(toExportRows(latest!.day)).toEqual(toExportRows(later));
    expect(JSON.stringify((await loadDay(db, orgId, 'oakland', 'toast', day.date))!.day)).not.toMatch(/Ana Ruiz/); // names only when asked
    expect(await loadDay(db, otherOrg, 'oakland', 'toast', day.date)).toBeNull();
    expect(await dataRevisions(db, orgId, 'oakland', '2026-10-01', '2026-10-31')).toEqual({ [`toast:${day.date}`]: 2 });
  });
});

describe('the Toast sync keeps what Toast sent', () => {
  it('stores each day raw and standard, logs the run, and replays every day to the same rows', async () => {
    const api = fakeToastApi();
    await connectToast(db, owner(), { host: 'ws-api.toasttab.com', clientId: 'client-abcdef', secret: 'super-secret-value', restaurants: [{ guid: GUID, roomId: 'oakland' }] }, api.f);
    const now = new Date('2026-10-26T18:00:00Z');
    expect(await syncToast(db, orgId, { fetchImpl: api.f, now, sleep: async () => {}, maxDays: 5 })).toMatchObject({ ok: true });
    const days = await db.select().from(stdDays).where(eq(stdDays.orgId, orgId));
    expect(days).toHaveLength(5);
    expect(days.every((d) => d.revision === 1 && d.rawIds.length === 3)).toBe(true);
    const [run] = await db.select().from(ingestRuns).where(and(eq(ingestRuns.orgId, orgId), eq(ingestRuns.lane, 'toast-api')));
    expect(run).toMatchObject({ status: 'done', counts: expect.objectContaining({ daysNew: 5, daysSame: 0 }) });

    // The next run re-pulls the last three days (they read the same, so no new revision) and backfills two more.
    await syncToast(db, orgId, { fetchImpl: api.f, now, sleep: async () => {}, maxDays: 5 });
    const after = await db.select().from(stdDays).where(eq(stdDays.orgId, orgId));
    expect(after).toHaveLength(7);
    expect(after.every((d) => d.revision === 1)).toBe(true);

    const replay = await runRecompute(db, orgId);
    expect(replay).toMatchObject({ apply: false, checked: 7, same: 7, differ: 0, cannot: 0 });
    const counts = await storageCounts(db, orgId);
    expect(counts.std_checks).toBeGreaterThan(100);
    expect((await storageCounts(db, otherOrg)).std_checks).toBe(0);
  });
});

describe('invoice and count lines', () => {
  it('are kept per entry after a save, marked not current after an undo, and a repeated line is counted', async () => {
    const line = { date: '2026-11-20', invoice: 'INV-7', vendor: 'Coast Fish', item: 'Salmon', unit: 'lb', billed: 20, received: 18, unit_price: 12.35 };
    const saved = await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'deliveries', rows: [line, line] });
    await drainEvents(db, { orgId, handlers: { 'input.saved': async (d, batch) => { for (const e of batch) await syncLines(d, e.orgId, e.roomId!); } } });
    let rows = await db.select().from(stdInvoiceLines).where(eq(stdInvoiceLines.orgId, orgId));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ unitCents: 1235, totalCents: 24700, current: true });
    expect(await syncLines(db, orgId, 'oakland')).toMatchObject({ deliveries: 'unchanged' });

    await undoInput(db, { orgId, userId: 'u1', id: (saved as { id: string }).id } as never);
    const out = await syncLines(db, orgId, 'oakland');
    expect(out.deliveries).toBe('none');
    rows = await db.select().from(stdInvoiceLines).where(eq(stdInvoiceLines.orgId, orgId));
    expect(rows.every((r) => !r.current)).toBe(true); // history kept, nothing current
  });
});

describe('the 7shifts schedule history', () => {
  it('keeps yesterday and the week ahead, and a published change is a new revision', async () => {
    let start = '2026-10-28T00:00:00Z';
    const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
    const f = (async (url: string) => {
      const p = new URL(url).pathname;
      if (p === '/v2/whoami') return json({ data: { companies: [{ id: 77 }] } });
      if (p === '/v2/company/77/locations') return json({ data: [{ id: 501, name: 'Oakland' }] });
      if (p === '/v2/company/77/roles') return json({ data: [{ id: 9, name: 'Server' }] });
      if (p === '/v2/company/77/shifts') {
        const from = new URL(url).searchParams.get('start[gte]')!;
        return json({ data: from.startsWith('2026-10-27') ? [{ id: 1, user_id: 4, role_id: 9, start, end: '2026-10-28T04:00:00Z' }] : [] });
      }
      return json({}, 404);
    }) as unknown as typeof fetch;
    await connectSevenShifts(db, owner(), { token: 'seven-token-abc', companyId: '77', locations: [{ locationId: '501', roomId: 'oakland' }] }, f);
    const now = new Date('2026-10-27T18:00:00Z');
    expect(await pullSchedules(db, orgId, { fetchImpl: f, now })).toMatchObject({ ok: true, rooms: { oakland: { days: 7 + 1, shifts: 1, revised: 0 } } });
    start = '2026-10-28T00:30:00Z'; // the shift moved
    expect(await pullSchedules(db, orgId, { fetchImpl: f, now })).toMatchObject({ ok: true, rooms: { oakland: { revised: 1 } } });
    const shifts = await db.select().from(stdShifts).where(and(eq(stdShifts.orgId, orgId), eq(stdShifts.kind, 'scheduled')));
    expect(shifts.map((s) => s.revision).sort()).toEqual([1, 2]);
    expect(shifts.every((s) => s.employeeRef === '7s:4' && s.wageCents === null)).toBe(true);
  });
});

describe('the 7shifts schedule stops coming in', () => {
  it('tells the owner once a day, with the way to keep going by hand', async () => {
    const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
    let refuse = false;
    const f = (async (url: string) => {
      const p = new URL(url).pathname;
      if (refuse) return json({ error: 'unauthorized' }, 401);
      if (p === '/v2/whoami') return json({ data: { companies: [{ id: 77 }] } });
      if (p === '/v2/company/77/locations') return json({ data: [{ id: 501, name: 'Oakland' }] });
      if (p === '/v2/company/77/roles') return json({ data: [] });
      return json({ data: [] });
    }) as unknown as typeof fetch;
    await connectSevenShifts(db, owner(), { token: 'seven-token-abc', companyId: '77', locations: [{ locationId: '501', roomId: 'oakland' }] }, f);
    refuse = true;
    const now = new Date('2026-10-27T18:00:00Z');
    expect(await pullSchedules(db, orgId, { fetchImpl: f, now })).toMatchObject({ ok: false });
    await pullSchedules(db, orgId, { fetchImpl: f, now });
    const told = await db.select().from(notifications).where(and(eq(notifications.orgId, orgId), eq(notifications.kind, '7shifts.pull')));
    expect(told).toHaveLength(1);
    expect(told[0]!.body).toMatch(/type tonight’s schedule on the Data page/);
  });
});

describe('results and the 7-year limit', () => {
  it('a closed test window records what it was built on', async () => {
    const { PROOF_CALC_VERSION } = await import('../server/proof');
    expect(PROOF_CALC_VERSION).toMatch(/^pilot-1\/std-1$/);
    // A window has the columns; the proof loop fills them when it closes one (tests/proof*.ts cover the close itself).
    const cols = Object.keys((await db.select().from(testWindows).limit(1))[0] ?? { calcVersion: null, dataRevisions: null });
    expect(cols).toEqual(expect.arrayContaining(['calcVersion', 'dataRevisions']));
  });

  it('deletes days, payloads and runs older than 7 years, and nothing newer', async () => {
    const old = evening(); old.date = '2018-01-06';
    await storeDay(db, { orgId, roomId: 'oakland', day: old as never });
    await storeDay(db, { orgId, roomId: 'oakland', day: evening() as never });
    await keepRaw(db, { orgId, roomId: 'oakland', source: 'toast', kind: 'orders', day: '2018-01-06', body: [] });
    const n = await pruneOriginals(db, new Date('2026-12-04T12:00:00Z'));
    expect(n).toMatchObject({ std_days: 1, raw_payloads: 1 });
    expect((await db.select().from(stdDays).where(eq(stdDays.orgId, orgId))).map((d) => d.day)).toEqual(['2026-10-24']);
  });

  it('runs as part of the nightly cleanup, and the new jobs run for a group with nothing connected', async () => {
    const [c] = await runJob(db, 'cleanup', { now: new Date('2026-12-04T12:00:00Z') });
    expect((c!.detail as { originals: Record<string, number> }).originals).toBeTruthy();
    expect(await runJob(db, 'schedules', { orgId })).toEqual([expect.objectContaining({ ok: true })]);
    expect(await runJob(db, 'recompute', { orgId })).toEqual([expect.objectContaining({ ok: true })]);
  });
});
