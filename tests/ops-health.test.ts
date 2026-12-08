// The operator's health summary (server/ops-health.ts, GET /api/system/health): what is waiting,
// stuck or failing for the group in view. Counts and ages only, the group in view only, and
// nothing about a sample group that reads as a live fault.
import { readFileSync } from 'node:fs';

import { beforeEach, describe, expect, it } from 'vitest';

import { ROLES, can } from '../lib/auth/roles.js';
import { deriveRoom } from '../lib/data/model.js';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { events, invoices, jobQueue, jobRuns, linkedSources, orgs, outbox, toastConnections, users } from '../server/db/schema';
import { EVENT_BACKOFF_MIN, EVENT_LEASE_MS, MAX_ATTEMPTS } from '../server/events';
import { DRAIN_BUDGET_MS, JOB_BACKOFF_MIN, JOB_LEASE_MS, JOB_MAX_ATTEMPTS } from '../server/job-queue';
import { JOBS, REAL_ONLY, type JobName } from '../server/jobs';
import { ALERTS, CRON_LATE_MS, EVENT_WAIT_MS, lastDue, opsHealth, RUN_MAX_MS } from '../server/ops-health';
import { createSampleOrg } from '../server/org';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';

const now = new Date('2026-12-03T18:00:00Z'); // a Thursday, after every daily slot of the day
const ago = (ms: number) => new Date(now.getTime() - ms);
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const SECRET = 'sk_live_do_not_show';

let db: Db;
let real: string; // a real group
let other: string; // another real group, whose rows must never be counted
let sample: string;
const owner = (orgId: string) => ({ orgId, role: 'owner' as const, rooms: null });

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'owner@example.com' }, { id: 'u2', name: 'Other', email: 'other@example.com' }]);
  real = (await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }, { name: 'Harbor House', seats: 60 }] })).id;
  other = (await createOwnOrg(db, 'u2', { name: 'Pier Group', rooms: [{ name: 'Pier Grill', seats: 90 }] })).id;
  sample = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  // The groups are older than every slot the tests look at.
  await db.update(orgs).set({ createdAt: ago(90 * DAY) });
});

/** Every job the schedule would have run for this group by `now`, run and finished fine just after its slot. */
async function ranOnTime(orgId: string, except: JobName[] = []) {
  for (const [job, j] of Object.entries(JOBS) as [JobName, { cron: string | null }][]) {
    if (!j.cron || except.includes(job)) continue;
    const at = new Date(lastDue(j.cron, now)!.getTime() + MIN);
    await db.insert(jobRuns).values({ job, orgId: job === 'cleanup' ? null : orgId, startedAt: at, finishedAt: at, ok: true, detail: { note: SECRET } });
  }
}

describe('who may read it', () => {
  it('is for the people who run the group (group.manage), and nobody else', async () => {
    for (const role of ROLES) {
      const ask = opsHealth(db, { orgId: real, role, rooms: null }, { now });
      if (can(role, 'group.manage')) await expect(ask, role).resolves.toMatchObject({ sample: false });
      else await expect(ask, role).rejects.toMatchObject({ status: 403 });
    }
    await expect(opsHealth(db, { orgId: real, role: 'nobody', rooms: null }, { now })).rejects.toMatchObject({ status: 403 });
  });
});

describe('the outbox of follow-up work (events)', () => {
  it('counts what is waiting and what is dead, with the age of the oldest of each, for this group only', async () => {
    await db.insert(events).values([
      { orgId: real, kind: 'input.saved', key: 'a', status: 'pending', createdAt: ago(3 * HOUR), error: SECRET },
      { orgId: real, kind: 'input.saved', key: 'b', status: 'claimed', createdAt: ago(10 * MIN) },
      { orgId: real, kind: 'input.saved', key: 'c', status: 'dead', createdAt: ago(2 * DAY), error: SECRET },
      { orgId: real, kind: 'input.saved', key: 'd', status: 'dead', createdAt: ago(5 * DAY) },
      { orgId: real, kind: 'input.saved', key: 'e', status: 'done', createdAt: ago(9 * DAY) },
      { orgId: other, kind: 'input.saved', key: 'a', status: 'dead', createdAt: ago(30 * DAY) },
      { orgId: other, kind: 'input.saved', key: 'b', status: 'pending', createdAt: ago(30 * DAY) },
    ]);
    const h = await opsHealth(db, owner(real), { now });
    expect(h.events).toEqual({ waiting: 2, oldestWaitingAgeMs: 3 * HOUR, dead: 2, oldestDeadAgeMs: 5 * DAY });
    expect(h.alerts).toEqual(expect.arrayContaining(['events.dead', 'events.waiting']));
  });

  it('calls a wait a fault only past the whole retry ladder, a figure taken from the outbox’s own settings', async () => {
    expect(EVENT_WAIT_MS).toBe(EVENT_BACKOFF_MIN.reduce((a, b) => a + b, 0) * MIN + MAX_ATTEMPTS * EVENT_LEASE_MS);
    await db.insert(events).values({ orgId: real, kind: 'input.saved', key: 'a', status: 'pending', createdAt: ago(EVENT_WAIT_MS - MIN) });
    expect((await opsHealth(db, owner(real), { now })).alerts).not.toContain('events.waiting');
    await db.update(events).set({ createdAt: ago(EVENT_WAIT_MS + MIN) });
    expect((await opsHealth(db, owner(real), { now })).alerts).toContain('events.waiting');
  });
});

describe('jobs', () => {
  it('reads every scheduled time from the job list, which is what the scheduler is given', () => {
    const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as { crons: { path: string; schedule: string }[] };
    for (const [job, j] of Object.entries(JOBS) as [string, { cron: string | null }][]) {
      const listed = vercel.crons.find((c) => c.path === `/api/cron/${job}`);
      expect(listed?.schedule ?? null, job).toBe(j.cron);
      if (j.cron) expect(lastDue(j.cron, now), job).toBeInstanceOf(Date);
    }
    expect(lastDue('20 10 * * *', now)!.toISOString()).toBe('2026-12-03T10:20:00.000Z');
    expect(lastDue('20 10 * * *', new Date('2026-12-03T10:19:00Z'))!.toISOString()).toBe('2026-12-02T10:20:00.000Z');
    expect(lastDue('0 11 * * 1', now)!.toISOString()).toBe('2026-11-30T11:00:00.000Z'); // Monday
    expect(lastDue('0 14 2 * *', now)!.toISOString()).toBe('2026-12-02T14:00:00.000Z');
    expect(lastDue('0 14 2 * *', new Date('2026-12-01T00:00:00Z'))!.toISOString()).toBe('2026-11-02T14:00:00.000Z');
    // A schedule it cannot read is not judged, never guessed.
    for (const odd of ['*/5 * * * *', '0 10 * 1 *', '0 10', 'nonsense']) expect(lastDue(odd, now), odd).toBeNull();
  });

  it('gives a run as long as the routes that run jobs are allowed', async () => {
    const cron = await import('../app/api/cron/[job]/route');
    const manual = await import('../app/api/jobs/route');
    expect(RUN_MAX_MS).toBe(Math.max(cron.maxDuration, manual.maxDuration) * 1000);
  });

  it('is quiet when every job due for the group ran and finished', async () => {
    await ranOnTime(real);
    const h = await opsHealth(db, owner(real), { now });
    expect(h.jobs).toMatchObject({ failed: [], unfinished: [], overdue: [] });
    expect(h.alerts.filter((a) => a.startsWith('jobs.'))).toEqual([]);
  });

  it('names a job whose last run failed, one that never finished and one whose slot passed with no run', async () => {
    await ranOnTime(real, ['proof', 'detection', 'mise']);
    await db.insert(jobRuns).values([
      { job: 'proof', orgId: real, startedAt: ago(5 * HOUR), finishedAt: ago(5 * HOUR), ok: false, detail: { error: SECRET } },
      { job: 'detection', orgId: real, startedAt: ago(7 * HOUR), finishedAt: null, ok: null },
      // an older failure that a later good run replaced is not reported
      { job: 'trends', orgId: real, startedAt: ago(40 * HOUR), finishedAt: ago(40 * HOUR), ok: false, detail: { error: SECRET } },
      // another group's failure is not this group's
      { job: 'sous', orgId: other, startedAt: ago(HOUR), finishedAt: ago(HOUR), ok: false },
    ]);
    const h = await opsHealth(db, owner(real), { now });
    expect(h.jobs.failed).toEqual([{ job: 'proof', ageMs: 5 * HOUR }]);
    expect(h.jobs.unfinished).toEqual([{ job: 'detection', ageMs: 7 * HOUR }]);
    // Mise was due at 12:30 UTC and has never run for this group.
    expect(h.jobs.overdue).toEqual([{ job: 'mise', ageMs: now.getTime() - lastDue(JOBS.mise.cron, now)!.getTime(), lastRunAgeMs: null }]);
    expect(h.alerts).toEqual(expect.arrayContaining(['jobs.failed', 'jobs.unfinished', 'jobs.overdue']));
  });

  it('counts the job queue: queued, running, the age of the oldest queued, and dead jobs by name, for this group only (B9.2)', async () => {
    await ranOnTime(real);
    await db.insert(jobQueue).values([
      { job: 'proof', orgId: real, key: 'a', status: 'queued', createdAt: ago(2 * HOUR) },
      { job: 'detection', orgId: real, key: 'b', status: 'queued', createdAt: ago(HOUR) },
      { job: 'sous', orgId: real, key: 'c', status: 'failed', attempts: 1, nextAt: ago(-5 * MIN), createdAt: ago(30 * MIN), error: SECRET },
      { job: 'cleanup', orgId: null, key: 'd', status: 'running', attempts: 1, leaseOwner: SECRET, createdAt: ago(MIN) },
      { job: 'trends', orgId: real, key: 'e', status: 'dead', attempts: 3, createdAt: ago(9 * HOUR), finishedAt: ago(8 * HOUR), error: SECRET },
      { job: 'week', orgId: real, key: 'f', status: 'done', createdAt: ago(3 * HOUR) },
      // another group's rows are not this group's
      { job: 'proof', orgId: other, key: 'g', status: 'queued', createdAt: ago(20 * HOUR) },
      { job: 'proof', orgId: other, key: 'h', status: 'dead', createdAt: ago(20 * HOUR) },
    ]);
    const h = await opsHealth(db, owner(real), { now });
    // Changed on purpose (B9.7, the queue on System): `open` names each job still on the queue, so the screen can say
    // which job is waiting, running or being tried again and since when. Names, counts and ages only.
    expect(h.queue).toEqual({
      queued: 2, retrying: 1, running: 1, oldestQueuedAgeMs: 2 * HOUR, dead: 1, oldestDeadAgeMs: 8 * HOUR, deadJobs: [{ job: 'trends', count: 1, ageMs: 8 * HOUR }],
      open: [
        { job: 'cleanup', state: 'running', count: 1, ageMs: MIN },
        { job: 'sous', state: 'retrying', count: 1, ageMs: 30 * MIN },
        { job: 'proof', state: 'waiting', count: 1, ageMs: 2 * HOUR },
        { job: 'detection', state: 'waiting', count: 1, ageMs: HOUR },
      ],
    });
    expect(h.alerts).toContain('jobs.dead');
    expect(JSON.stringify(h)).not.toContain(SECRET);
    // A later run of the same job that worked puts the dead one behind it, and the alert clears.
    await db.insert(jobQueue).values({ job: 'trends', orgId: real, key: 'i', status: 'done', createdAt: ago(HOUR) });
    const after = await opsHealth(db, owner(real), { now });
    expect(after.queue).toMatchObject({ dead: 0, deadJobs: [] });
    expect(after.alerts).not.toContain('jobs.dead');
  });

  it('on a database with no queue table yet, says so and reports the rest as before', async () => {
    const { sql } = await import('drizzle-orm');
    await ranOnTime(real);
    await db.execute(sql`drop table job_queue`);
    const h = await opsHealth(db, owner(real), { now });
    expect(h.queue).toBeNull();
    expect(h.held.queue).toMatch(/queue/);
    expect(h.jobs).toMatchObject({ failed: [], unfinished: [], overdue: [] });
  });

  it('waits out the scheduler’s allowed lateness and a run still going before calling anything late or unfinished', async () => {
    await ranOnTime(real, ['mise']);
    const slot = lastDue(JOBS.mise.cron, now)!;
    // Changed on purpose (2026-12-04): inside the newest slot's allowance the slot before it is judged, so this
    // job, which used to have no run at all here, now has the run that slot was owed. Both expectations below stand.
    const before = new Date(lastDue(JOBS.mise.cron, new Date(slot.getTime() - 1))!.getTime() + MIN);
    await db.insert(jobRuns).values({ job: 'mise', orgId: real, startedAt: before, finishedAt: before, ok: true });
    const early = new Date(slot.getTime() + CRON_LATE_MS + RUN_MAX_MS - MIN);
    expect((await opsHealth(db, owner(real), { now: early })).jobs.overdue.map((o) => o.job)).not.toContain('mise');
    const late = new Date(slot.getTime() + CRON_LATE_MS + RUN_MAX_MS + MIN);
    expect((await opsHealth(db, owner(real), { now: late })).jobs.overdue.map((o) => o.job)).toContain('mise');
    await db.insert(jobRuns).values({ job: 'mise', orgId: real, startedAt: new Date(late.getTime() - RUN_MAX_MS + MIN), finishedAt: null });
    expect((await opsHealth(db, owner(real), { now: late })).jobs).toMatchObject({ overdue: [], unfinished: [] });
  });

  it('keeps calling a job late through the first hour after each new slot, when it has not run for days', async () => {
    // Every daily job the schedule runs for this group last ran ten days ago.
    const daily = (Object.entries(JOBS) as [JobName, { cron: string | null }][])
      .filter(([job, j]) => j.cron && /^\d+ \d+ \* \* \*$/.test(j.cron) && job !== 'sync' && job !== 'links').map(([job]) => job);
    expect(daily).toContain('mise');
    await ranOnTime(real, daily); // the weekly and monthly jobs ran at their time; none of their slots falls in the day read below
    const ran = ago(10 * DAY);
    await db.insert(jobRuns).values(daily.map((job) => ({ job, orgId: job === 'cleanup' ? null : real, startedAt: ran, finishedAt: ran, ok: true })));
    // Read every twenty minutes for a day: before, just after and long after each job's slot.
    for (let q = 0; q < 72; q++) {
      const at = new Date(now.getTime() + 5 * MIN + q * 20 * MIN);
      const late = (await opsHealth(db, owner(real), { now: at })).jobs.overdue;
      expect(late.map((o) => o.job).sort(), at.toISOString()).toEqual([...daily].sort());
      for (const o of late) {
        // The slot it is judged by is the newest one whose allowed lateness is over: never more than a day and that lateness old.
        expect(o.ageMs, `${o.job} ${at.toISOString()}`).toBeGreaterThan(CRON_LATE_MS + RUN_MAX_MS);
        expect(o.ageMs, `${o.job} ${at.toISOString()}`).toBeLessThanOrEqual(DAY + CRON_LATE_MS + RUN_MAX_MS);
        expect(o.lastRunAgeMs).toBe(at.getTime() - ran.getTime());
      }
    }
    // 72 full health reads on PGlite: about 40 s on a laptop and past the suite's 60 s on a shared CI runner, so this one test gets its own limit.
  }, 180_000);

  it('judges the Toast sync and linked sheets only for a group that has them, from the slot after they were added', async () => {
    await ranOnTime(real, ['sync', 'links']);
    expect((await opsHealth(db, owner(real), { now })).jobs.overdue).toEqual([]);
    await db.insert(toastConnections).values({ orgId: real, host: 'h', clientId: 'c', secretSealed: SECRET, restaurants: [], createdAt: ago(HOUR) });
    await db.insert(linkedSources).values({ orgId: real, roomId: 'harbor-grill', url: 'https://docs.google.com/x', picks: [], createdAt: ago(HOUR) });
    expect((await opsHealth(db, owner(real), { now })).jobs.overdue).toEqual([]);
    await db.update(toastConnections).set({ createdAt: ago(3 * DAY) });
    await db.update(linkedSources).set({ createdAt: ago(3 * DAY) });
    expect((await opsHealth(db, owner(real), { now })).jobs.overdue.map((o) => o.job).sort()).toEqual(['links', 'sync']);
  });

  it('never calls a job late for a sample group when the schedule does not run it for sample groups', async () => {
    const h = await opsHealth(db, owner(sample), { now });
    const late = h.jobs.overdue.map((o) => o.job);
    expect(late.length).toBeGreaterThan(0); // detection, proof and the rest do run for it
    for (const job of late) expect(REAL_ONLY.has(job as JobName), job).toBe(false);
    expect(late).not.toContain('sync');
    // The same group, real: those jobs are judged.
    const r = await opsHealth(db, owner(real), { now });
    expect(r.jobs.overdue.map((o) => o.job)).toEqual(expect.arrayContaining([...REAL_ONLY].filter((j) => JOBS[j].cron)));
  });

  it('says whether the scheduler is set up at all, without the secret', async () => {
    expect((await opsHealth(db, owner(real), { now })).jobs.scheduler).toBe(false);
    process.env.CRON_SECRET = SECRET;
    try { expect((await opsHealth(db, owner(real), { now })).jobs.scheduler).toBe(true); } finally { delete process.env.CRON_SECRET; }
  });
});

describe('mail', () => {
  const mail = (orgId: string, status: string, age: number) => ({ orgId, channel: 'email', kind: 'x', toAddress: 'gm@example.com', subject: `Subject ${SECRET}`, body: SECRET, status, error: status === 'failed' ? SECRET : null, createdAt: ago(age) });

  it('counts mail kept as skipped, failed and still waiting, with the oldest and newest of each', async () => {
    await db.insert(outbox).values([
      mail(real, 'skipped', 4 * DAY), mail(real, 'skipped', DAY), mail(real, 'failed', 2 * HOUR), mail(real, 'queued', 20 * MIN), mail(real, 'held', 30 * MIN),
      mail(real, 'sent', DAY), mail(real, 'draft', DAY), mail(other, 'failed', DAY), mail(other, 'skipped', DAY),
    ]);
    const h = await opsHealth(db, owner(real), { now });
    expect(h.mail).toEqual({
      provider: false,
      skipped: { count: 2, oldestAgeMs: 4 * DAY, newestAgeMs: DAY },
      failed: { count: 1, oldestAgeMs: 2 * HOUR, newestAgeMs: 2 * HOUR },
      waiting: { count: 2, oldestAgeMs: 30 * MIN, newestAgeMs: 20 * MIN },
    });
    expect(h.alerts).toEqual(expect.arrayContaining(['mail.skipped', 'mail.failed']));
  });

  it('skipped mail is an alert while there is no provider; with one, the old rows are counted and nothing more', async () => {
    await db.insert(outbox).values(mail(real, 'skipped', DAY));
    process.env.RESEND_API_KEY = SECRET; process.env.MAIL_FROM = 'a@example.com';
    try {
      const h = await opsHealth(db, owner(real), { now });
      expect(h.mail).toMatchObject({ provider: true, skipped: { count: 1 } });
      expect(h.alerts).not.toContain('mail.skipped');
    } finally { delete process.env.RESEND_API_KEY; delete process.env.MAIL_FROM; }
  });
});

describe('invoice delivery', () => {
  const inv = (orgId: string, period: string, extra: Record<string, unknown>) => ({ orgId, period, status: 'final', lines: [], accruals: [], pricing: {}, reconciledCents: 0, totalCents: 987654, finalizedAt: ago(2 * DAY), ...extra });

  it('counts deliveries retrying, stopped, part-way at Stripe and unsure, never an amount', async () => {
    await db.insert(invoices).values([
      inv(real, '2026-07', { delivery: 'pending', deliveryAttempts: 0, finalizedAt: ago(10 * MIN) }), // just queued
      inv(real, '2026-08', { delivery: 'pending', deliveryAttempts: 2, deliveryError: SECRET, deliveryProgress: { customer: 'cus_1', invoice: 'in_1', items: { 0: 'ii_1' } }, finalizedAt: ago(3 * DAY) }),
      inv(real, '2026-09', { delivery: 'pending', deliveryAttempts: 1, deliveryProgress: { customer: 'cus_1', uncertain: { step: 'invoice', at: 'x', why: SECRET } } }),
      inv(real, '2026-10', { delivery: 'failed', deliveryAttempts: 5, deliveryError: SECRET, deliveryProgress: { customer: 'cus_1' }, finalizedAt: ago(6 * DAY) }),
      inv(real, '2026-11', { delivery: 'sent', deliveryProgress: { customer: 'cus_1', invoice: 'in_9', finalized: true } }),
      inv(real, '2026-12', { status: 'draft', delivery: 'none', finalizedAt: null }),
      inv(other, '2026-10', { delivery: 'failed', deliveryAttempts: 5 }),
    ]);
    const h = await opsHealth(db, owner(real), { now });
    expect(h.invoices).toEqual({
      provider: false,
      pending: { count: 3, oldestAgeMs: 3 * DAY },
      retrying: 2,
      stopped: { count: 1, oldestAgeMs: 6 * DAY },
      partWay: 3,
      unsure: 1,
    });
    expect(h.alerts).toEqual(expect.arrayContaining(['invoices.stopped', 'invoices.retrying']));
    expect(JSON.stringify(h)).not.toContain('987654');
  });

  it('is not reported for a sample group, whose invoices are never sent anywhere', async () => {
    await db.insert(invoices).values(inv(sample, '2026-10', { delivery: 'failed', deliveryAttempts: 5 }));
    const h = await opsHealth(db, owner(sample), { now });
    expect(h.sample).toBe(true);
    expect(h.invoices).toBeNull();
    expect(h.held.invoices).toMatch(/sample/i);
    expect(h.alerts.filter((a) => a.startsWith('invoices.'))).toEqual([]);
  });
});

describe('feeds', () => {
  it('are counted per room by feedHealth, the one source every screen reads', async () => {
    const loaded = (await loadDataset(db, real))!;
    const h = await opsHealth(db, owner(real), { now });
    const ids = Object.keys(loaded.ds.rooms);
    expect(h.feeds!.rooms.map((r) => r.roomId).sort()).toEqual([...ids].sort());
    let stale = 0;
    for (const id of ids) {
      const { label, ...want } = deriveRoom(loaded.ds, id).feedHealth as { label: string; stale: number };
      expect(h.feeds!.rooms.find((r) => r.roomId === id)).toEqual({ roomId: id, ...want });
      stale += want.stale;
    }
    expect(h.feeds!.stale).toBe(stale);
    expect(h.alerts.includes('feeds.stale')).toBe(stale > 0);
  });

  it('are not reported for a sample group: its stale feed is part of the sample, not a live connection', async () => {
    const loaded = (await loadDataset(db, sample))!;
    // The sample does carry a stale feed, which is exactly what must not read as a fault.
    expect(Object.keys(loaded.ds.rooms).some((id) => deriveRoom(loaded.ds, id).feedHealth.stale > 0)).toBe(true);
    const h = await opsHealth(db, owner(sample), { now });
    expect(h.feeds).toBeNull();
    expect(h.held.feeds).toMatch(/sample/i);
    expect(h.alerts).not.toContain('feeds.stale');
  });
});

describe('what it never carries', () => {
  it('no error text, address, subject, amount, Stripe id, job detail or other group', async () => {
    await ranOnTime(real, ['proof']);
    await db.insert(jobRuns).values({ job: 'proof', orgId: real, startedAt: ago(HOUR), finishedAt: ago(HOUR), ok: false, detail: { error: SECRET } });
    await db.insert(events).values({ orgId: real, kind: 'input.saved', key: 'c', status: 'dead', createdAt: ago(DAY), error: SECRET, payload: { secret: SECRET } });
    await db.insert(outbox).values({ orgId: real, channel: 'email', kind: 'x', toAddress: 'gm@example.com', subject: SECRET, body: SECRET, status: 'failed', error: SECRET });
    await db.insert(invoices).values({ orgId: real, period: '2026-10', status: 'final', lines: [], accruals: [], pricing: {}, reconciledCents: 0, totalCents: 987654, delivery: 'failed', deliveryError: SECRET, deliveryProgress: { customer: 'cus_secret' }, finalizedAt: ago(DAY) });
    await db.insert(toastConnections).values({ orgId: real, host: 'toast.example', clientId: 'client-id-x', secretSealed: SECRET, restaurants: [], createdAt: ago(9 * DAY) });
    const text = JSON.stringify(await opsHealth(db, owner(real), { now }));
    for (const never of [SECRET, 'example.com', '987654', 'cus_secret', 'client-id-x', 'toast.example', other, 'Pier', 'Harbor']) expect(text, never).not.toContain(never);
    // Every alert it can raise is one the runbook's list knows.
    const h = await opsHealth(db, owner(real), { now });
    for (const a of h.alerts) expect(Object.keys(ALERTS)).toContain(a);
  });

  it('only counts, ages, job names, room ids and yes/no', async () => {
    await ranOnTime(real, ['proof']);
    const h = await opsHealth(db, owner(real), { now });
    const jobs = Object.keys(JOBS);
    const rooms = Object.keys((await loadDataset(db, real))!.ds.rooms);
    const walk = (v: unknown, path: string): void => {
      if (v === null || typeof v === 'number' || typeof v === 'boolean') return;
      if (typeof v === 'string') {
        const ok = path === 'at' ? v === now.toISOString() : path.endsWith('.job') ? jobs.includes(v) : path.endsWith('.roomId') ? rooms.includes(v) : path.startsWith('alerts') ? v in ALERTS : path.startsWith('held.');
        expect(ok, `${path} = ${v}`).toBe(true);
        return;
      }
      if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`));
      for (const [k, x] of Object.entries(v as object)) walk(x, path ? `${path}.${k}` : k);
    };
    walk(h, '');
    expect(h.held).toEqual({});
  });
});
describe('the route', () => {
  it('answers a signed-in owner with the summary for the group in view, and is listed', async () => {
    const { getAuth } = await import('../server/auth');
    const { viewerFor } = await import('../server/session');
    const res = await getAuth().api.signUpEmail({ body: { email: 'boss@example.com', password: 'correct horse battery', name: 'Boss' }, asResponse: true });
    const headers = new Headers({ cookie: res.headers.get('set-cookie')!.split(';')[0]! });
    const v = await viewerFor(headers, db);
    await db.insert(events).values([{ orgId: v.orgId, kind: 'input.saved', key: 'mine', status: 'dead' }, { orgId: real, kind: 'input.saved', key: 'theirs', status: 'dead' }, { orgId: real, kind: 'input.saved', key: 'theirs2', status: 'dead' }]);
    const { GET } = await import('../app/api/system/health/route');
    const out = await GET(new Request('http://localhost/api/system/health', { headers }));
    expect(out.status).toBe(200);
    const body = (await out.json()) as { events: { dead: number }; alerts: string[] };
    expect(body.events.dead).toBe(1);
    expect(body.alerts).toContain('events.dead');
    const listed = (JSON.parse(readFileSync('docs/release/routes.json', 'utf8')) as { routes: { route: string; method: string; roles: unknown; scope: string }[] }).routes.find((e) => e.route === '/api/system/health');
    expect(listed).toMatchObject({ method: 'GET', scope: 'group' });
    expect(listed!.roles).toEqual(ROLES.filter((r) => can(r, 'group.manage')));
  });
});

describe('the runbook', () => {
  it('has a section for every alert the summary can raise, each saying what it means, what to check, the safe action and what needs the go-ahead', () => {
    const text = readFileSync('docs/release/RUNBOOK.md', 'utf8');
    const sections = [...text.matchAll(/^### `([a-z.]+)`\n([\s\S]*?)(?=^##+ |(?![\s\S]))/gm)].map((m) => ({ id: m[1]!, body: m[2]! }));
    expect(sections.map((s) => s.id).sort()).toEqual(Object.keys(ALERTS).sort());
    for (const s of sections) for (const part of ['**Means.**', '**Check.**', '**Safe.**', '**Needs Ramidu’s go-ahead.**']) expect(s.body, `${s.id}: ${part}`).toContain(part);
    // The figures it quotes are the code's.
    expect(text).toContain(`${Math.round(EVENT_WAIT_MS / MIN)} minutes`);
    expect(text).toContain(`${MAX_ATTEMPTS} tries`);
    expect(text).toContain(`${(CRON_LATE_MS + RUN_MAX_MS) / MIN} minutes`);
    expect(text).toContain('/api/system/health');
    // The job queue's settings (server/job-queue.ts).
    expect(text).toContain(`${JOB_MAX_ATTEMPTS} tries`);
    expect(text).toContain(`${JOB_BACKOFF_MIN.join(' and then ')} minutes`);
    expect(text).toContain(`${JOB_LEASE_MS / MIN}-minute lease`);
    expect(text).toContain(`${DRAIN_BUDGET_MS / 1000} seconds`);
  });

  it('says, for every job, whether it is safe to run twice', () => {
    const text = readFileSync('docs/release/RUNBOOK.md', 'utf8');
    const table = text.slice(text.indexOf('### Safe to run twice'));
    for (const job of Object.keys(JOBS)) expect(table, job).toMatch(new RegExp(`^\\| \`${job}\` \\|`, 'm'));
  });

  it('says, wherever Run now is the safe action, when it also sends invoices to Stripe and so needs the go-ahead', async () => {
    // What the runbook must warn about is what the code does: a Run now ends with the group's due Stripe deliveries.
    const run = readFileSync('server/jobs.ts', 'utf8');
    // Changed on purpose with the job queue (B9.2): what rides on the end of a run moved into afterRun, which
    // runJob calls with the group that asked; the deliveries are sent from there.
    expect(run).toMatch(/export async function afterRun\([\s\S]*?await deliverInvoices\(db, \{[^\n]*orgId[^\n]*\n\}/);
    expect(run).toMatch(/await afterRun\(db, \[job\], \{[^\n]*orgId[^\n]*\n\s*return results;/);
    // Run now goes through the queue (runNow, server/job-queue.ts), which ends the same way for that group.
    expect(readFileSync('server/job-queue.ts', 'utf8')).toMatch(/export async function runNow\([\s\S]*?await afterRun\(db, \[job\], \{[^\n]*orgId \}\);\n\s*return result;/);
    expect(readFileSync('app/api/jobs/route.ts', 'utf8')).toContain('runNow(db, job as JobName, { orgId: v.orgId');
    const text = readFileSync('docs/release/RUNBOOK.md', 'utf8');
    const sections = [...text.matchAll(/^### `([a-z.]+)`\n([\s\S]*?)(?=^##+ |(?![\s\S]))/gm)].map((m) => ({ id: m[1]!, body: m[2]! }));
    const safeOf = (body: string) => body.slice(body.indexOf('**Safe.**'), body.indexOf('**Needs Ramidu’s go-ahead.**'));
    const offering = sections.filter((s) => safeOf(s.body).includes('Run now'));
    // `jobs.dead` added on purpose with the job queue (B9.2).
    expect(offering.map((s) => s.id).sort()).toEqual(['events.dead', 'events.waiting', 'feeds.stale', 'jobs.dead', 'jobs.failed', 'jobs.overdue', 'jobs.unfinished']);
    for (const s of offering) {
      const safe = safeOf(s.body).replace(/\s+/g, ' ');
      // The two fields of the summary that decide it, and who is asked.
      expect(safe, s.id).toContain('`invoices.pending.count`');
      expect(safe, s.id).toContain('`invoices.provider`');
      expect(safe, s.id).toMatch(/Ramidu’s go-ahead/);
    }
  });
});
