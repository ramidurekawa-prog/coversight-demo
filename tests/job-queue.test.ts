// The job queue (server/job-queue.ts, B9.2): the schedule only adds rows, a worker takes a row with a
// lease, a run that crashed is taken again after the lease, a failing job backs off and, after its
// last try, is dead and its owner is told once. Two real workers at once: tests/postgres-race.test.ts.
import { and, asc, eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../server/db/client';
import { invoices, jobQueue, jobRuns, memberships, notifications, users } from '../server/db/schema';
import {
  DRAIN_BUDGET_MS, drainJobs, enqueueJob, JOB_BACKOFF_MIN, JOB_LEASE_MS, JOB_MAX_ATTEMPTS, ONE_ATTEMPT, queueBacklog, queueReady, runNow, runScheduled, type UnitRun,
} from '../server/job-queue';
import { JOBS, TRAIN_REFUSED, type JobName } from '../server/jobs';
import { RUN_MAX_MS } from '../server/ops-health';
import { createSampleOrg } from '../server/org';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { dataSince } from './helpers/billing';

const MIN = 60_000;
const now = new Date('2026-12-03T12:05:00Z');
const later = (ms: number) => new Date(now.getTime() + ms);

let db: Db;
let real: string;
let sample: string;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'owner@example.com' }, { id: 'u2', name: 'Admin', email: 'admin@example.com' }]);
  real = (await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] })).id;
  await db.insert(memberships).values({ orgId: real, userId: 'u2', role: 'admin', rooms: null });
  sample = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});

const rows = () => db.select().from(jobQueue).orderBy(asc(jobQueue.createdAt), asc(jobQueue.id));
const one = async (id: string) => (await db.select().from(jobQueue).where(eq(jobQueue.id, id)))[0]!;
const fine: UnitRun = async (_db, _job, orgId) => ({ orgId, ok: true, detail: {} });
const broken: UnitRun = async () => { throw new Error('postgres://user:hunter2@db.internal/prod refused the connection'); };

describe('the schedule only adds rows', () => {
  it('one row per group the job runs for, and the same job for the same group and hour is queued once', async () => {
    const first = await enqueueJob(db, 'detection', { now });
    expect(first.queued).toBe(2);
    expect((await rows()).map((r) => r.orgId).sort()).toEqual([real, sample].sort());
    for (const r of await rows()) expect(r).toMatchObject({ job: 'detection', status: 'queued', attempts: 0, trigger: 'schedule', maxAttempts: JOB_MAX_ATTEMPTS, leaseOwner: null });
    // The scheduler delivering the same slot twice, and a second server doing the same, add nothing.
    expect((await enqueueJob(db, 'detection', { now: later(20 * MIN) })).queued).toBe(0);
    await Promise.all([enqueueJob(db, 'detection', { now }), enqueueJob(db, 'detection', { now })]);
    expect(await rows()).toHaveLength(2);
    // Nothing ran: adding a row runs no job.
    expect(await db.select().from(jobRuns)).toHaveLength(0);
  });

  it('a job only real groups get is not queued for a sample group; one pass over every group is one row with no group', async () => {
    await enqueueJob(db, 'agents', { now });
    expect((await rows()).map((r) => r.orgId)).toEqual([real]);
    await enqueueJob(db, 'cleanup', { now });
    expect((await rows()).filter((r) => r.job === 'cleanup').map((r) => r.orgId)).toEqual([null]);
  });

  it('a row still waiting from an earlier slot stands for the new slot too, so a backlog never grows by a row a night', async () => {
    await enqueueJob(db, 'detection', { now });
    expect((await enqueueJob(db, 'detection', { now: later(24 * 60 * MIN) })).queued).toBe(0);
    // Once it has run, the next slot is queued as usual.
    await drainJobs(db, { now: later(24 * 60 * MIN), run: fine });
    expect((await enqueueJob(db, 'detection', { now: later(48 * 60 * MIN) })).queued).toBe(2);
  });

  it('Mise’s slot queues each real group and then training, which waits until every group’s Mise run has ended', async () => {
    await enqueueJob(db, 'mise', { now });
    const all = await rows();
    expect(all.map((r) => r.job)).toEqual(['mise', 'train']);
    expect(all[1]).toMatchObject({ orgId: null, maxAttempts: 1 });
    const order: string[] = [];
    const seen: UnitRun = async (_db, job, orgId) => { order.push(job); return { orgId, ok: true, detail: {} }; };
    // Another worker holds the group's Mise run: training is not taken.
    await db.update(jobQueue).set({ status: 'running', attempts: 1, leaseOwner: 'other', leaseUntil: later(JOB_LEASE_MS) }).where(eq(jobQueue.job, 'mise'));
    expect((await drainJobs(db, { now, run: seen })).claimed).toBe(0);
    await db.update(jobQueue).set({ status: 'done', leaseOwner: null, leaseUntil: null }).where(eq(jobQueue.job, 'mise'));
    expect((await drainJobs(db, { now, run: seen })).claimed).toBe(1);
    expect(order).toEqual(['train']);
  });
});

describe('a worker takes a job with a lease', () => {
  it('runs each queued job once, marks it done and keeps the run in the log', async () => {
    await enqueueJob(db, 'detection', { now });
    const out = await drainJobs(db, { now });
    expect(out).toMatchObject({ claimed: 2, done: 2, failed: 0, dead: 0 });
    for (const r of await rows()) expect(r).toMatchObject({ status: 'done', attempts: 1, leaseOwner: null, leaseUntil: null, error: null });
    expect((await db.select().from(jobRuns)).filter((r) => r.job === 'detection' && r.ok)).toHaveLength(2);
    // Nothing is left to take.
    expect((await drainJobs(db, { now })).claimed).toBe(0);
  });

  it('holds a lease longer than any run is allowed to last', () => {
    expect(JOB_LEASE_MS).toBeGreaterThan(RUN_MAX_MS);
    expect(DRAIN_BUDGET_MS).toBeLessThan(RUN_MAX_MS);
  });

  it('a run that crashed is left alone until its lease is over, then taken again', async () => {
    await enqueueJob(db, 'proof', { orgId: real, now });
    // A worker took it and died: nothing was written back.
    const crash: UnitRun = () => new Promise(() => {});
    void drainJobs(db, { now, run: crash, worker: 'w1' });
    await expect.poll(async () => (await rows())[0]!.status).toBe('running');
    const [held] = await rows();
    expect(held).toMatchObject({ attempts: 1, leaseOwner: 'w1' });
    expect(held!.leaseUntil!.getTime()).toBe(now.getTime() + JOB_LEASE_MS);
    expect((await drainJobs(db, { now: later(JOB_LEASE_MS - 1000), run: fine, worker: 'w2' })).claimed).toBe(0);
    const out = await drainJobs(db, { now: later(JOB_LEASE_MS + 1000), run: fine, worker: 'w2' });
    expect(out).toMatchObject({ claimed: 1, done: 1 });
    expect((await rows())[0]).toMatchObject({ status: 'done', attempts: 2 });
  });

  it('a worker whose lease ran out cannot write over the one that took the job after it', async () => {
    await enqueueJob(db, 'proof', { orgId: real, now });
    let release!: () => void;
    const slow: UnitRun = async (_db, _job, orgId) => { await new Promise<void>((r) => { release = r; }); throw new Error('late failure'); };
    const first = drainJobs(db, { now, run: slow, worker: 'w1' });
    await expect.poll(async () => (await rows())[0]!.status).toBe('running');
    await drainJobs(db, { now: later(JOB_LEASE_MS + 1000), run: fine, worker: 'w2' });
    release();
    expect(await first).toMatchObject({ claimed: 1, done: 0, failed: 0, dead: 0 });
    expect((await rows())[0]).toMatchObject({ status: 'done', attempts: 2, error: null });
  });

  it('stops taking new jobs when its time is used up, and the rest wait for the next drain', async () => {
    await enqueueJob(db, 'detection', { now });
    let t = 0;
    const slow: UnitRun = async (_db, _job, orgId) => { t += DRAIN_BUDGET_MS; return { orgId, ok: true, detail: {} }; };
    const out = await drainJobs(db, { now, run: slow, clock: () => t });
    expect(out).toMatchObject({ claimed: 1, done: 1 });
    expect((await rows()).map((r) => r.status).sort()).toEqual(['done', 'queued']);
    expect(await drainJobs(db, { now, run: fine, limit: 1 })).toMatchObject({ claimed: 1 });
  });
});

describe('a failing job', () => {
  it('backs off between tries, is dead after the last one and tells each owner once, in plain words', async () => {
    await enqueueJob(db, 'proof', { orgId: real, now });
    const [row] = await rows();
    let at = now;
    for (let n = 1; n < JOB_MAX_ATTEMPTS; n++) {
      expect(await drainJobs(db, { now: at, run: broken })).toMatchObject({ claimed: 1, failed: 1, dead: 0 });
      const r = await one(row!.id);
      const wait = JOB_BACKOFF_MIN[n - 1]! * MIN;
      expect(r).toMatchObject({ status: 'failed', attempts: n, leaseOwner: null });
      expect(r.nextAt!.getTime()).toBe(at.getTime() + wait);
      // Not before its time.
      expect((await drainJobs(db, { now: new Date(at.getTime() + wait - 1000), run: broken })).claimed).toBe(0);
      at = new Date(at.getTime() + wait);
    }
    expect(await drainJobs(db, { now: at, run: broken })).toMatchObject({ claimed: 1, failed: 0, dead: 1 });
    const dead = await one(row!.id);
    expect(dead).toMatchObject({ status: 'dead', attempts: JOB_MAX_ATTEMPTS, nextAt: null });
    // Never taken again.
    expect((await drainJobs(db, { now: new Date(at.getTime() + 24 * 60 * MIN), run: fine })).claimed).toBe(0);
    // The stored words are ours, never the error's (which can carry an address or a password).
    expect(dead.error).toBeTruthy();
    expect(dead.error).not.toMatch(/hunter2|postgres:|db\.internal/);
    // The owner is told once; the admin, who is not the owner, is not.
    const notes = await db.select().from(notifications).where(eq(notifications.kind, 'job.dead'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ orgId: real, userId: 'u1', severity: 'warn' });
    expect(`${notes[0]!.title} ${notes[0]!.body}`).toContain(`${JOB_MAX_ATTEMPTS} tries`);
    expect(`${notes[0]!.title} ${notes[0]!.body}`).not.toMatch(/hunter2|postgres:|db\.internal/);
    // The same job giving up again the same day adds no second note.
    await enqueueJob(db, 'proof', { orgId: real, now: later(3 * 60 * MIN) });
    await db.update(jobQueue).set({ attempts: JOB_MAX_ATTEMPTS - 1 }).where(eq(jobQueue.status, 'queued'));
    expect(await drainJobs(db, { now: later(3 * 60 * MIN), run: broken })).toMatchObject({ dead: 1 });
    expect(await db.select().from(notifications).where(eq(notifications.kind, 'job.dead'))).toHaveLength(1);
  });

  it('a job that says it did not finish (ok: false) is a failure too, and one that works on a later try is done', async () => {
    await enqueueJob(db, 'sync', { orgId: real, now });
    const refused: UnitRun = async (_db, _job, orgId) => ({ orgId, ok: false, detail: { ok: false } });
    expect(await drainJobs(db, { now, run: refused })).toMatchObject({ failed: 1 });
    expect(await drainJobs(db, { now: later(JOB_BACKOFF_MIN[0]! * MIN), run: fine })).toMatchObject({ done: 1 });
    expect((await rows())[0]).toMatchObject({ status: 'done', attempts: 2, error: null, nextAt: null });
    expect(await db.select().from(notifications).where(eq(notifications.kind, 'job.dead'))).toHaveLength(0);
  });

  it('a job kept at one try is dead on its first failure, and a run cut off on its last try is dead without running again', async () => {
    for (const job of ONE_ATTEMPT) expect(job in JOBS).toBe(true);
    await enqueueJob(db, 'live', { orgId: real, now });
    expect((await rows())[0]!.maxAttempts).toBe(1);
    expect(await drainJobs(db, { now, run: broken })).toMatchObject({ dead: 1 });
    // Cut off: taken, never answered, on its only try.
    await enqueueJob(db, 'live', { orgId: real, now: later(10 * MIN) });
    await db.update(jobQueue).set({ status: 'running', attempts: 1, leaseOwner: 'gone', leaseUntil: later(11 * MIN) }).where(eq(jobQueue.status, 'queued'));
    let ran = 0;
    const count: UnitRun = async (_db, _job, orgId) => { ran++; return { orgId, ok: true, detail: {} }; };
    const out = await drainJobs(db, { now: later(60 * MIN), run: count });
    expect(out).toMatchObject({ claimed: 0, dead: 1 });
    expect(ran).toBe(0);
    expect((await rows()).map((r) => r.status)).toEqual(['dead', 'dead']);
  });

  it('billing is drafted for the month it was queued in, even when it only works on a later try in the next month', async () => {
    const queuedAt = new Date('2026-12-02T14:00:00Z');
    await dataSince(db, real); // a month before the group's first data drafts nothing (SUBSCRIPTION_FROM)
    await enqueueJob(db, 'billing', { now: queuedAt });
    const out = await drainJobs(db, { now: new Date('2027-01-01T00:30:00Z') });
    expect(out.done).toBe(2);
    expect((await db.select().from(invoices).where(eq(invoices.orgId, real))).map((i) => i.period)).toEqual(['2026-11']);
  });
});

describe('Run now', () => {
  it('goes through the queue: its row is taken by the request that made it, run once and closed', async () => {
    const res = await runNow(db, 'proof', { orgId: sample, now });
    expect(res).toMatchObject({ orgId: sample, ok: true });
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({ job: 'proof', orgId: sample, trigger: 'manual', status: 'done', attempts: 1, maxAttempts: 1 });
    expect((await db.select().from(jobRuns).where(eq(jobRuns.orgId, sample))).map((r) => r.trigger)).toEqual(['manual']);
    // Every press is its own run, as before.
    await runNow(db, 'proof', { orgId: sample, now });
    expect(await rows()).toHaveLength(2);
  });

  it('a Run now that fails is not tried again behind the person’s back, and adds no note: they were told in the reply', async () => {
    const res = await runNow(db, 'proof', { orgId: real, now, run: broken });
    expect(res.ok).toBe(false);
    expect((await rows())[0]).toMatchObject({ status: 'failed', nextAt: null, attempts: 1 });
    expect((await drainJobs(db, { now: later(24 * 60 * MIN), run: fine })).claimed).toBe(0);
    expect(await db.select().from(notifications).where(eq(notifications.kind, 'job.dead'))).toHaveLength(0);
  });

  it('never starts training', async () => {
    expect(await runNow(db, 'train', { orgId: real, now })).toEqual({ orgId: real, ok: false, detail: { refused: TRAIN_REFUSED } });
    expect(await rows()).toHaveLength(0);
  });
});

describe('the scheduled entry point', () => {
  it('queues, then drains within the request, and says how much is still waiting', async () => {
    const out = await runScheduled(db, 'detection', { now });
    expect(out).toMatchObject({ job: 'detection', mode: 'queue', orgs: 2, failed: 0, waiting: 0 });
    const cut = await runScheduled(db, 'proof', { now, limit: 1 });
    expect(cut).toMatchObject({ mode: 'queue', orgs: 1, waiting: 1 });
    // The next scheduled job of any name works through what was left.
    const next = await runScheduled(db, 'cleanup', { now: later(60 * MIN) });
    expect(next.orgs).toBe(2);
    expect((await rows()).every((r) => r.status === 'done')).toBe(true);
  });

  it('with the queue’s table missing (a database from before this release) every job still runs the old way', async () => {
    await db.execute(sql`drop table job_queue`);
    expect(await queueReady(db)).toBe(false);
    const out = await runScheduled(db, 'detection', { now });
    expect(out).toMatchObject({ job: 'detection', mode: 'inline', orgs: 2, failed: 0 });
    expect((await db.select().from(jobRuns)).filter((r) => r.job === 'detection' && r.ok)).toHaveLength(2);
    expect(await runNow(db, 'proof', { orgId: sample, now })).toMatchObject({ orgId: sample, ok: true });
    expect(await queueBacklog(db, real, now)).toBeNull();
  });
});

describe('what is waiting', () => {
  it('counts queued, retrying, running and dead for the group and for every-group jobs, never another group’s', async () => {
    await enqueueJob(db, 'detection', { now });
    await enqueueJob(db, 'cleanup', { now });
    await enqueueJob(db, 'proof', { orgId: real, now });
    await drainJobs(db, { now: later(MIN), run: async (_db, job: JobName, orgId) => { if (job === 'proof') throw new Error('x'); return { orgId, ok: true, detail: {} }; }, limit: 2 });
    // detection for both groups is done or queued by order; make the picture exact.
    await db.update(jobQueue).set({ status: 'queued', attempts: 0 }).where(eq(jobQueue.job, 'detection'));
    await db.update(jobQueue).set({ status: 'running', startedAt: later(MIN), leaseUntil: later(JOB_LEASE_MS) }).where(eq(jobQueue.job, 'cleanup'));
    // (startedAt is set here because the drain above takes two of three jobs in no fixed order: cleanup may not have run.)
    await db.update(jobQueue).set({ status: 'failed', attempts: 1, nextAt: later(5 * MIN) }).where(eq(jobQueue.job, 'proof'));
    const at = later(10 * MIN);
    // Changed on purpose (B9.7, the queue on System): `open` names each job still on the queue and since when.
    // A running job counts from when it started (the drain above took cleanup a minute in), the others from when they were queued.
    const open = [['cleanup', 'running', 9], ['proof', 'retrying', 10], ['detection', 'waiting', 10]].map(([job, state, min]) => ({ job, state, count: 1, ageMs: (min as number) * MIN }));
    expect(await queueBacklog(db, real, at)).toEqual({ queued: 1, retrying: 1, running: 1, oldestQueuedAgeMs: 10 * MIN, dead: 0, oldestDeadAgeMs: 0, deadJobs: [], open });
    await db.update(jobQueue).set({ status: 'dead', nextAt: null, finishedAt: later(6 * MIN) }).where(eq(jobQueue.job, 'proof'));
    const b = (await queueBacklog(db, real, at))!;
    expect(b).toMatchObject({ retrying: 0, dead: 1, oldestDeadAgeMs: 4 * MIN, deadJobs: [{ job: 'proof', count: 1, ageMs: 4 * MIN }] });
    expect((await queueBacklog(db, sample, at))!.dead).toBe(0);
    // A later run of the same job for the group that worked puts the dead one behind it.
    await db.insert(jobQueue).values({ job: 'proof', orgId: real, key: 'later', status: 'done', createdAt: later(8 * MIN) });
    expect((await queueBacklog(db, real, at))!.dead).toBe(0);
    expect(await db.select().from(jobQueue).where(and(eq(jobQueue.job, 'proof'), eq(jobQueue.status, 'dead')))).toHaveLength(1);
  });
});
