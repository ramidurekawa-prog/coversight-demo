import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { readToastExports } from '../lib/data/toast.js';
import { weeklySeries } from '../lib/data/readers.js';
import type { Db } from '../server/db/client';
import { checkpoints, jobQueue, jobRuns, orgs, snapshots, testWindows, users } from '../server/db/schema';
import { runJob, runCleanup, jobStatus } from '../server/jobs';
import { commitInput, createSampleOrg } from '../server/org';
import { listWindows, runProofLoop, runReverify, startWindow, stopWindow } from '../server/proof';
import { loadDataset } from '../server/dataset';
import { freshDb } from './helpers/db';
import { toastFixture } from './helpers/toast-fixture.js';

let db: Db;
let orgId: string;
const v = () => ({ orgId, userId: 'u1', rooms: null });
beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'U', email: 'u@x.co' });
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});

const summary = (opts: Parameters<typeof toastFixture>[0]) => {
  const files = toastFixture(opts);
  const { unknown, ...s } = readToastExports(Object.entries(files).map(([name, text]) => ({ name, text })));
  return JSON.parse(JSON.stringify(s));
};
const load = (s: unknown) => commitInput(db, { ...v(), roomId: 'oakland', kind: 'toast', rows: [s] });

describe('nightly detection', () => {
  it('snapshots every room: levers, findings and the week, and marks own data', async () => {
    await load(summary({}));
    const [res] = await runJob(db, 'detection', { orgId });
    expect(res!.ok).toBe(true);
    // (The saved input's outbox event is worked on this run too, so Mise's own snapshots sit beside these.)
    const detection = async () => (await db.select().from(snapshots).where(eq(snapshots.orgId, orgId))).filter((s) => s.kind === 'detection');
    const snaps = await detection();
    expect(snaps.map((s) => s.roomId).sort()).toEqual(['berkeley', 'oakland', 'walnut']);
    const oak = snaps.find((s) => s.roomId === 'oakland')!.data as { own: boolean; dataEnd: string; levers: unknown[] };
    expect(oak.own).toBe(true);
    expect(oak.dataEnd).toBe('2026-10-24');
    expect(oak.levers).toHaveLength(6);
    expect((snaps.find((s) => s.roomId === 'walnut')!.data as { own: boolean }).own).toBe(false);
    // Running it again replaces, never duplicates.
    await runJob(db, 'detection', { orgId });
    expect((await detection()).length).toBe(3);
  });
});

describe('a test window, end to end on the restaurant’s own Toast data', () => {
  const cut = Date.UTC(2026, 9, 25); // the day after the test starts

  it('starts on the overtime lever, records a checkpoint per new week, and closes Verified at the lower bound', async () => {
    await load(summary({}));
    const w = await startWindow(db, v(), { roomId: 'oakland', lever: 'overtime' });
    expect(w.startedAt).toBe('2026-10-24');
    expect(w.metric).toBe('otMinutes');
    expect(w.baseline).toBe(240); // 2 cooks × 2 h every Saturday
    await expect(startWindow(db, v(), { roomId: 'oakland', lever: 'overtime' })).rejects.toThrow(/already running/);

    // Two weeks later: two checkpoints, still running.
    await load(summary({ weeks: 15, end: Date.UTC(2026, 10, 8), otCut: cut }));
    let res = await runProofLoop(db, orgId, new Date('2026-11-09T12:00:00Z'));
    expect(res.recorded).toBe(2);
    let [state] = await listWindows(db, orgId);
    expect(state!.status).toBe('running');
    expect(state!.day).toBe(14);
    expect(state!.checkpoints.map((c) => c.observed)).toEqual([0, 0]);

    // Day 28: four checkpoints, closed, booked at the lower bound.
    await load(summary({ weeks: 17, end: Date.UTC(2026, 10, 22), otCut: cut }));
    res = await runProofLoop(db, orgId, new Date('2026-11-23T12:00:00Z'));
    expect(res.recorded).toBe(2);
    expect(res.closed).toHaveLength(1);
    [state] = await listWindows(db, orgId);
    expect(state!.status).toBe('verified');
    expect(state!.checkpoints.map((c) => c.day)).toEqual([7, 14, 21, 28]);
    expect(state!.bookedCents).toBeGreaterThan(0);
    expect(state!.bookedCents).toBe(Math.max(0, state!.lowCents!));
    // 240 min/wk saved × the half-time premium per minute.
    expect(state!.pointCents).toBe(240 * w.centsPerUnitWeek);
    // Running the loop again changes nothing.
    expect((await runProofLoop(db, orgId, new Date('2026-11-24T12:00:00Z'))).recorded).toBe(0);
  });

  it('a lever that did not move closes Rejected and books nothing', async () => {
    await load(summary({}));
    await startWindow(db, v(), { roomId: 'oakland', lever: 'overtime' });
    await load(summary({ weeks: 17, end: Date.UTC(2026, 10, 22) }));
    await runProofLoop(db, orgId, new Date('2026-11-23T12:00:00Z'));
    const [state] = await listWindows(db, orgId);
    expect(state!.status).toBe('rejected');
    expect(state!.bookedCents).toBe(0);
  });

  it('waits, rather than failing, when no new data has arrived for over a week', async () => {
    await load(summary({}));
    await startWindow(db, v(), { roomId: 'oakland', lever: 'overtime' });
    await runProofLoop(db, orgId, new Date('2026-11-20T12:00:00Z'));
    const [state] = await listWindows(db, orgId, null, new Date('2026-11-20T12:00:00Z'));
    expect(state!.status).toBe('waiting');
    expect(state!.staleDays).toBeGreaterThan(9);
  });

  it('weekly reverification reverses a verified result whose guardrail broke', async () => {
    await load(summary({}));
    const w = await startWindow(db, v(), { roomId: 'oakland', lever: 'overtime' });
    await load(summary({ weeks: 17, end: Date.UTC(2026, 10, 22), otCut: cut }));
    await runProofLoop(db, orgId, new Date('2026-11-23T12:00:00Z'));
    expect((await runReverify(db, orgId)).reversed).toEqual([]);
    // The check base was set at start; pretend checks have since fallen 10%.
    const g = (await db.select().from(testWindows).where(eq(testWindows.id, w.id)))[0]!.guard as { avgCheckBase: number; turnBase: number };
    await db.update(testWindows).set({ guard: { ...g, avgCheckBase: g.avgCheckBase / 0.9 } }).where(eq(testWindows.id, w.id));
    expect((await runReverify(db, orgId)).reversed).toEqual([w.id]);
    const [state] = await listWindows(db, orgId);
    expect(state!.status).toBe('reversed');
    expect(state!.bookedCents).toBe(0);
  });

  it('refuses unknown levers, too little history, and other people’s rooms; can be stopped', async () => {
    await expect(startWindow(db, v(), { roomId: 'oakland', lever: 'nope' })).rejects.toThrow(/known lever/);
    await expect(startWindow(db, { ...v(), rooms: ['berkeley'] }, { roomId: 'oakland', lever: 'overtime' })).rejects.toThrow(/not one of yours/);
    await expect(startWindow(db, v(), { roomId: 'oakland', lever: 'menu_margin', dish: 'nope' })).rejects.toThrow(/dish with price history/);
    const w = await startWindow(db, v(), { roomId: 'walnut', lever: 'labour' }); // sample data works too
    await stopWindow(db, v(), w.id);
    expect((await listWindows(db, orgId))[0]!.status).toBe('stopped');
    await expect(stopWindow(db, v(), w.id)).rejects.toThrow(/Only a running/);
  });
});

describe('readers on the sample', () => {
  it('every lever metric reads a series on every sample room', async () => {
    const { ds } = (await loadDataset(db, orgId))!;
    for (const id of ['oakland', 'berkeley', 'walnut']) {
      for (const m of ['otMinutes', 'idleServerHours', 'exceptionDollars', 'menuMargin', 'turnMinutes', 'avgCheck']) {
        expect(weeklySeries(ds.rooms[id], m).length, `${id} ${m}`).toBeGreaterThanOrEqual(4);
      }
    }
  });
});

describe('job runs and cleanup', () => {
  it('records every run per org, ok or not', async () => {
    await runJob(db, 'proof', { orgId, trigger: 'manual' });
    const st = await jobStatus(db, orgId);
    // The job list is append-only (page threads add theirs at the end).
    expect(st.jobs.map((j) => j.job).slice(0, 10)).toEqual(['sync', 'links', 'agents', 'detection', 'proof', 'reverify', 'billing', 'cleanup', 'live', 'meeting']);
    expect(st.jobs.map((j) => j.job)).toContain('week');
    expect(st.jobs.map((j) => j.job)).toContain('portfolio');
    expect(st.jobs.map((j) => j.job)).toContain('trends');
    expect(st.jobs.find((j) => j.job === 'proof')!.last!.ok).toBe(true);
    expect(st.jobs.find((j) => j.job === 'proof')!.last!.trigger).toBe('manual');
    expect(st.jobs.find((j) => j.job === 'detection')!.last).toBeNull();
  });

  it('deletes sample guests older than 30 days with their sample copy, and nobody else', async () => {
    await db.insert(users).values({ id: 'g-old', name: 'G', email: 'g1@sample.coversight.local', isAnonymous: true, createdAt: new Date('2026-09-01'), updatedAt: new Date('2026-09-01') });
    await db.insert(users).values({ id: 'g-new', name: 'G', email: 'g2@sample.coversight.local', isAnonymous: true });
    const old = await createSampleOrg(db, { ownerId: 'g-old' });
    await createSampleOrg(db, { ownerId: 'g-new' });
    await db.insert(jobQueue).values([
      { job: 'proof', orgId, key: 'old-done', status: 'done', createdAt: new Date('2026-09-01') },
      { job: 'proof', orgId, key: 'old-waiting', status: 'queued', createdAt: new Date('2026-09-01') },
      { job: 'proof', orgId, key: 'new-done', status: 'done', createdAt: new Date('2026-11-01') },
    ]);
    const res = await runCleanup(db, new Date('2026-11-10'));
    // `queue: 1` added on purpose with the job queue (B9.2): cleanup also removes queue rows that ended over 30 days ago.
    expect(res).toEqual({ queue: 1, guests: 1, orgs: 1, attempts: 0, events: 0, resetLinksRemoved: 0, resetLinksEnded: 0, authRows: 0, names: { days: 0 }, sentLog: 0, originals: { std_checks: 0, std_lines: 0, std_payments: 0, std_shifts: 0, std_days: 0, raw_payloads: 0, std_invoice_lines: 0, std_count_lines: 0, ingest_runs: 0 } });
    expect(await db.select().from(orgs).where(eq(orgs.id, old.id))).toEqual([]);
    expect((await db.select().from(orgs)).length).toBe(2); // the owner's and the new guest's
    expect((await db.select().from(jobQueue)).map((r) => r.key).sort()).toEqual(['new-done', 'old-waiting']);
  });
});

describe('the cron route', () => {
  it('needs the secret', async () => {
    const { GET } = await import('../app/api/cron/[job]/route');
    const ctx = (job: string) => ({ params: Promise.resolve({ job }) });
    delete process.env.CRON_SECRET;
    expect((await GET(new Request('http://x/api/cron/proof'), ctx('proof'))).status).toBe(503);
    process.env.CRON_SECRET = 's3cret-s3cret-s3cret-s3cret-s3cret';
    expect((await GET(new Request('http://x/api/cron/proof', { headers: { authorization: 'Bearer nope' } }), ctx('proof'))).status).toBe(401);
    expect((await GET(new Request('http://x/api/cron/nope', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }), ctx('nope'))).status).toBe(404);
    const ok = await GET(new Request('http://x/api/cron/detection', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }), ctx('detection'));
    expect(ok.status).toBe(200);
    expect((await ok.json()).orgs).toBe(1);
    expect((await db.select().from(jobRuns)).length).toBe(1);
    expect((await db.select().from(checkpoints)).length).toBe(0);
    delete process.env.CRON_SECRET;
  });

  it('only queues the job and then works the queue: the run is a queue row, taken and closed (B9.2)', async () => {
    const { GET } = await import('../app/api/cron/[job]/route');
    process.env.CRON_SECRET = 's3cret-s3cret-s3cret-s3cret-s3cret';
    const call = () => GET(new Request('http://x/api/cron/detection', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }), { params: Promise.resolve({ job: 'detection' }) });
    const ok = await call();
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ job: 'detection', orgs: 1, failed: 0, waiting: 0 });
    const queued = await db.select().from(jobQueue);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ job: 'detection', orgId, status: 'done', attempts: 1, trigger: 'schedule' });
    // The scheduler delivering the same slot again runs nothing a second time.
    expect(await (await call()).json()).toMatchObject({ orgs: 0 });
    expect((await db.select().from(jobRuns)).length).toBe(1);
    delete process.env.CRON_SECRET;
  });

  it('still runs the job the old way on a database that has no queue table yet', async () => {
    const { sql } = await import('drizzle-orm');
    await db.execute(sql`drop table job_queue`);
    const { GET } = await import('../app/api/cron/[job]/route');
    process.env.CRON_SECRET = 's3cret-s3cret-s3cret-s3cret-s3cret';
    const ok = await GET(new Request('http://x/api/cron/detection', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }), { params: Promise.resolve({ job: 'detection' }) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ job: 'detection', orgs: 1, failed: 0 });
    expect((await db.select().from(jobRuns)).filter((r) => r.ok)).toHaveLength(1);
    delete process.env.CRON_SECRET;
  });
});

describe('a group is re-ranked right after its own sync (data plan, hole 11)', () => {
  it('detection and trends run for that group as soon as its sync ends, before Mise, each as its own run', async () => {
    const { afterSync, runUnit } = await import('../server/jobs');
    const db2 = await freshDb();
    await db2.insert(users).values({ id: 'u7', name: 'R', email: 'r@example.com' });
    const { createOwnOrg } = await import('../server/team');
    const own = await createOwnOrg(db2, 'u7', { name: 'Harbor', rooms: [{ name: 'Harbor Grill', seats: 80 }] }, { blank: true });
    await runUnit(db2, 'sync', own.id, { trigger: 'schedule' });
    const runs = await db2.select({ job: jobRuns.job, trigger: jobRuns.trigger }).from(jobRuns).where(eq(jobRuns.orgId, own.id));
    expect(runs.filter((r) => r.trigger === 'after-sync:schedule').map((r) => r.job).sort()).toEqual(['detection', 'trends']);
    // A sample copy is re-ranked too, but its trends are never watched (REAL_ONLY).
    const s = await createSampleOrg(db2, { ownerId: 'u7', name: 'Sample' });
    await afterSync(db2, s.id, 'manual');
    const sruns = await db2.select({ job: jobRuns.job }).from(jobRuns).where(eq(jobRuns.orgId, s.id));
    expect(sruns.map((r) => r.job)).toEqual(['detection']);
  }, 60_000);
});
