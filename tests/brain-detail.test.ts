// The brain reads the detailed rows (server/brain-detail.ts, docs/BRAIN.md).
// A real group's stored checks and shifts reach Mise and Sous as facts; a
// sample group, or a real one with nothing stored, reads exactly as before.
// Every name and number below is invented (tests/helpers/standard-rows.js).
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadSous } from '../server/ai/sous';
import { loadMise, thinkMise } from '../server/ai/mise';
import { detailFacts, loadDetail } from '../server/brain-detail';
import type { Db } from '../server/db/client';
import { orgs, snapshots, tasks, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { storeDay, storeSchedule } from '../server/storage';
import { freshDb } from './helpers/db';
import { fakeClaude } from './helpers/fake-claude';
import { canonicalOf, DATE, SCHEDULED, STD_DAY, TZ } from './helpers/standard-rows.js';

const NOW = new Date('2026-10-28T03:15:00Z');
let db: Db;
let orgId: string;
let otherOrg: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'O', email: 'o@example.com' }, { id: 'u2', name: 'P', email: 'p@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  otherOrg = (await createSampleOrg(db, { ownerId: 'u2' })).id;
});
afterEach(() => { delete process.env.ANTHROPIC_API_KEY; });

const real = (id: string) => db.update(orgs).set({ sample: false }).where(eq(orgs.id, id));

/** The fixture day for a room: the POS day (checks and clock-ins) and its schedule from 7shifts. */
async function seed(id: string, roomId = 'oakland') {
  await storeDay(db, { orgId: id, roomId, day: canonicalOf(STD_DAY) as never });
  await storeSchedule(db, { orgId: id, roomId, source: '7shifts', day: DATE, shifts: SCHEDULED as never });
}

/** An approved "one more server at dinner" change, marked done, with a schedule of one server. */
const addServer = (id: string) => db.insert(tasks).values({
  orgId: id, roomId: 'oakland', approvalId: `shift:${DATE}:dinner:add:server-1700:1700`, title: 'Add a server at dinner', system: 'Schedule',
  steps: [], expect: { type: 'shift' }, status: 'done', evidence: { change: { kind: 'add' }, schedule: { servers: 1 } },
});

const state = async (id: string) => {
  const [s] = await db.select().from(snapshots).where(and(eq(snapshots.orgId, id), eq(snapshots.roomId, 'oakland'), eq(snapshots.kind, 'mise.state')));
  return s?.data as { hash: string; detail?: { days: number; scheduleDays: number; score: unknown } } | undefined;
};


/** The database with every select it runs written down (its SQL and how many rows came back). */
function watch(base: Db) {
  const seen: { sql: string; rows: number }[] = [];
  const wrap = (x: any): any => new Proxy(x, { get(xt, xk, xr) {
    if (xk === 'then') return (res: any, rej: any) => xt.then((rows: unknown[]) => { seen.push({ sql: xt.toSQL().sql, rows: Array.isArray(rows) ? rows.length : 0 }); return rows; }).then(res, rej);
    const v = Reflect.get(xt, xk, xr);
    return typeof v === 'function' ? (...ya: unknown[]) => { const y = v.apply(xt, ya); return y && typeof y === 'object' && 'toSQL' in y ? wrap(y) : y; } : v;
  } });
  const spy = new Proxy(base, { get(t, k, r) {
    if (k !== 'select') return Reflect.get(t, k, r);
    return (...a: unknown[]) => {
      const q = (t as any).select(...a);
      return new Proxy(q, { get(qt, qk, qr) { return qk === 'from' ? (...fa: unknown[]) => wrap((qt as any).from(...fa)) : Reflect.get(qt, qk, qr); } });
    };
  } }) as Db;
  return { spy, seen };
}

describe('the server reader', () => {
  it('reads the latest revision of the group’s own rows, by service and hour', async () => {
    await real(orgId);
    await seed(orgId);
    // A later revision drops the 7:30 pm check: only the latest is read.
    const later = canonicalOf({ ...STD_DAY, checks: STD_DAY.checks.filter((c) => c.checkId !== 'c6') });
    await storeDay(db, { orgId, roomId: 'oakland', day: later as never });
    // Another group's rows for the same room id are never read.
    await seed(otherOrg);
    const d = await loadDetail(db, orgId, 'oakland', { now: NOW, tz: TZ });
    expect(d).toMatchObject({ days: 1, scheduleDays: 1, claim: 'Observed' });
    const dinner = d!.services.find((s) => s.iso === DATE && s.service === 'dinner');
    expect(dinner).toMatchObject({ covers: 8, workedHours: 15, scheduledHours: 16, serversPeak: 2 });
    expect(d!.labor.find((x) => x.service === 'dinner')).toMatchObject({ overHours: -1, missing: null });
    // Both revisions are kept for the day checks.
    expect(d!.std.map((r) => r.revision).sort()).toEqual([1, 2]);
  });

  it('asks the database for the kept revision only, and only the columns the hours need', async () => {
    await real(orgId);
    await seed(orgId);
    const later = canonicalOf({ ...STD_DAY, checks: STD_DAY.checks.filter((c) => c.checkId !== 'c6') });
    await storeDay(db, { orgId, roomId: 'oakland', day: later as never });
    // Watch every query the reader sends: the checks and shifts come back at their kept revision only.
    const { spy, seen } = watch(db);
    const d = await loadDetail(spy, orgId, 'oakland', { now: NOW, tz: TZ });
    expect(d).toMatchObject({ days: 1, scheduleDays: 1 });
    const checks = seen.find((q) => /from "std_checks"/.test(q.sql))!;
    expect(checks.rows).toBe(STD_DAY.checks.length - 1);
    expect(checks.sql).not.toMatch(/"check_id"/);
    const shifts = seen.find((q) => /from "std_shifts"/.test(q.sql))!;
    expect(shifts.sql).not.toMatch(/"hours"/);
  });

  it('is null with nothing stored, and a sample group is never read', async () => {
    expect(await loadDetail(db, orgId, 'oakland', { now: NOW })).toBeNull();
    await seed(orgId);
    expect(await detailFacts(db, { orgId, roomId: 'oakland', sample: true, room: { tz: TZ }, now: NOW })).toEqual({ detail: null, facts: [], score: null });
    const r = await detailFacts(db, { orgId, roomId: 'oakland', sample: false, room: { tz: TZ }, now: NOW });
    expect(r.facts.map((f) => f.id)).toEqual(['data:detail']);
  });
});

describe('Mise and Sous pick the rows up', () => {
  it('a real group: Mise keeps the detail and its facts change; the clock-ins read the staffing change', async () => {
    await real(orgId);
    await addServer(orgId);
    await thinkMise(db, orgId, { now: NOW });
    const before = await state(orgId);
    expect(before?.detail).toBeUndefined();
    await seed(orgId);
    const r = await thinkMise(db, orgId, { now: NOW });
    expect(r.changed).toBeGreaterThanOrEqual(1);
    const after = await state(orgId);
    expect(after?.hash).not.toBe(before?.hash);
    expect(after?.detail).toMatchObject({ days: 1, scheduleDays: 1, score: null });

    const f = await detailFacts(db, { orgId, roomId: 'oakland', sample: false, room: { tz: TZ }, now: NOW, tasks: await db.select().from(tasks) });
    const staffing = f.facts.find((x) => x.id === 'labor:executed');
    expect(staffing?.text).toMatch(/1 made as planned/);
    expect(staffing?.say && staffing.todo).toBeTruthy();

    // Sous's records (what the brief is written from) carry the detail.
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const { f: fetchImpl, calls } = fakeClaude({ headline: 'Oakland is on track.', lines: [] });
    await loadSous(db, owner(), 'oakland', { now: NOW, fetchImpl });
    const sent = JSON.stringify(calls.map((c) => c.body));
    expect(sent).toMatch(/Checks by hour are on file for 1 day/);
    expect(sent).toMatch(/approved staffing change/);
  });

  it('a floor lead reads the detail on tonight and data, never the staffing cost record', async () => {
    await real(orgId);
    await addServer(orgId);
    await seed(orgId);
    await thinkMise(db, orgId, { now: NOW });
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const { f: fetchImpl, calls } = fakeClaude({ headline: 'Oakland is on track.', lines: [] });
    await loadSous(db, { orgId, userId: 'u1', role: 'floor' as const, rooms: null }, 'oakland', { now: NOW, fetchImpl });
    const sent = JSON.stringify(calls.map((c) => c.body));
    expect(sent).toMatch(/Checks by hour are on file for 1 day/);
    expect(sent).not.toMatch(/approved staffing change/);
    expect(sent).not.toMatch(/Staffing changes in the clock-ins/);
  });

  it('reads the rows once a night, and opening Consultants reads the kept score instead of re-scoring', async () => {
    await real(orgId);
    await seed(orgId);
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const { f: fetchImpl } = fakeClaude({ levels: [], consultants: [] });
    const { spy, seen } = watch(db);
    await thinkMise(spy, orgId, { now: NOW, fetchImpl });
    // One read of Oakland's checks on the nightly pass, not a second one for the brain model's read; a room with nothing
    // stored never asks for checks at all.
    expect(seen.filter((q) => /from "std_checks"/.test(q.sql)).length).toBe(1);
    expect(seen.filter((q) => /from "std_checks"/.test(q.sql))[0]!.rows).toBe(STD_DAY.checks.length);
    // Opening Consultants reads the rows once and takes the score Mise kept, the same records the nightly read was written from.
    seen.length = 0;
    const open = await loadMise(spy, owner(), 'oakland', { now: NOW, fetchImpl });
    expect(seen.filter((q) => /from "std_checks"/.test(q.sql)).length).toBe(1);
    expect(open.roomId).toBe('oakland');
  });

  it('a sample group with rows stored, or a real one with none, reads exactly as before', async () => {
    await thinkMise(db, orgId, { now: NOW });
    const sampleBefore = await state(orgId);
    await seed(orgId);
    expect((await thinkMise(db, orgId, { now: NOW })).changed).toBe(0);
    expect((await state(orgId))?.hash).toBe(sampleBefore?.hash);

    await real(otherOrg);
    await thinkMise(db, otherOrg, { now: NOW });
    const empty = await state(otherOrg);
    expect((await thinkMise(db, otherOrg, { now: NOW })).changed).toBe(0);
    expect((await state(otherOrg))?.hash).toBe(empty?.hash);
    expect(empty?.detail).toBeUndefined();

    process.env.ANTHROPIC_API_KEY = 'test-key';
    const { f: fetchImpl, calls } = fakeClaude({ headline: 'Oakland is on track.', lines: [] });
    await loadSous(db, owner(), 'oakland', { now: NOW, fetchImpl });
    expect(JSON.stringify(calls.map((c) => c.body))).not.toMatch(/Checks by hour are on file/);
  });
});
