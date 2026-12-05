// The job queue. The schedule (/api/cron/<job>) only adds rows, one per job
// and group, and then works through a bounded amount of what is due; "Run
// now" goes through the same table. A slow or failing group no longer holds
// up, or loses, every group behind it in one serial loop.
//
// Contract:
//  - enqueueJob() adds one row per group the job runs for. `key` is the job,
//    the group and the period (the hour; five minutes for the live pull), so
//    the same slot delivered twice, or by two servers, is one row. A row still
//    waiting from an earlier slot stands for the new slot too.
//  - drainJobs() may run anywhere, any number of times, at once. A worker
//    takes one row at a time (SELECT ... FOR UPDATE SKIP LOCKED) with a lease
//    and its own name; closing the row needs that name, so a worker whose
//    lease ran out cannot write over the one that took the job after it.
//  - A run that crashed or was cut off is taken again once its lease is over.
//    A run that failed waits (JOB_BACKOFF_MIN) and is tried again; after its
//    last try it is 'dead', stays on the record, and each owner of the group
//    is told once per job and day (server/notify.ts).
//  - Every job is safe to run twice (the list is in docs/release/RUNBOOK.md,
//    "The job queue"); the two that gain nothing from a second try are kept
//    at one (ONE_ATTEMPT).
//  - On a database with no job_queue table (the code deployed before its
//    migration, or rolled back onto), queueReady() is false and the callers
//    run jobs the old way (runJob): one after another, inside the request.
//  - `error` is one of the sentences in SAID, never a provider's or the
//    database's message: what a run found stays in job_runs.
import { randomUUID } from 'node:crypto';

import { and, asc, eq, exists, gt, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { can } from '../lib/auth/roles.js';
import type { Db } from './db/client';
import { jobQueue, memberships } from './db/schema';
import { afterRun, JOBS, jobTargets, runJob, runUnit, TRAIN_REFUSED, type JobName, type UnitResult } from './jobs';
import { notify } from './notify';

/** How long a worker holds a job. Longer than a job route may run (300 s, `maxDuration`), so a run still going is never taken from under itself. */
export const JOB_LEASE_MS = 6 * 60_000;
/** Tries of a scheduled job before it is dead. */
export const JOB_MAX_ATTEMPTS = 3;
/** Minutes to wait after the nth failed try. */
export const JOB_BACKOFF_MIN = [5, 30];
/**
 * Jobs kept at one try. Training is one pass over every group's shared records with its own time
 * budget, and a second pass the same night is a second training step, not a repeat of the first.
 * The live pull is stale by the time a retry would run; the next pull replaces it.
 */
export const ONE_ATTEMPT: ReadonlySet<JobName> = new Set<JobName>(['train', 'live']);
/** A drain takes no new job after this long, which leaves the rest of the route's 300 s for the job in hand. */
export const DRAIN_BUDGET_MS = 180_000;
/** The most jobs one drain takes. */
export const DRAIN_MAX = 200;
/** Jobs whose work is for the period they were queued in: run with the time they were queued, and never stood in for by an older row. */
const PERIOD_BOUND: ReadonlySet<JobName> = new Set<JobName>(['billing']);
const HOUR_MS = 3_600_000;
/** The period a scheduled job is queued once in: the hour, or five minutes for a job with no slot of its own (the live pull). */
const periodMs = (job: JobName) => (JOBS[job].cron ? HOUR_MS : 5 * 60_000);

/** The only words stored on a row. */
export const SAID = {
  failed: 'The run did not finish its work. System shows what it found.',
  threw: 'The run stopped on an error. System shows the run.',
  cutOff: 'The run was cut off before it finished and its time ran out.',
  unknown: 'This job is not one the system runs any more.',
} as const;

type Row = typeof jobQueue.$inferSelect;
export type UnitRun = (db: Db, job: JobName, orgId: string | null, opts: { trigger: string; now: Date; fetchImpl?: typeof fetch; nightly: boolean }) => Promise<UnitResult>;

const ready = new WeakSet<object>();
const missing = (e: unknown): boolean => {
  for (let x = e as { code?: unknown; cause?: unknown } | null | undefined, i = 0; x && i < 4; x = x.cause as typeof x, i++) if (x.code === '42P01' || x.code === '42703') return true;
  return false;
};
/** Is the queue's table in this database? False on a schema from before its migration: callers then run jobs the old way. */
export async function queueReady(db: Db): Promise<boolean> {
  if (ready.has(db)) return true;
  try {
    await db.select({ id: jobQueue.id, max: jobQueue.maxAttempts }).from(jobQueue).limit(1);
    ready.add(db);
    return true;
  } catch (e) {
    if (missing(e)) return false;
    throw e;
  }
}

const maxFor = (job: JobName, trigger: string) => (trigger === 'manual' || ONE_ATTEMPT.has(job) ? 1 : JOB_MAX_ATTEMPTS);

/**
 * Add the rows for one scheduled slot of a job: one per group it runs for (Mise's slot also queues
 * training, after every group). Runs nothing. Returns how many rows were new.
 */
export async function enqueueJob(db: Db, job: JobName, { orgId, now = new Date() }: { orgId?: string; now?: Date } = {}) {
  const targets: { job: JobName; orgId: string | null }[] = (await jobTargets(db, job, orgId)).map((id) => ({ job, orgId: id }));
  if (job === 'mise' && !orgId) targets.push({ job: 'train', orgId: null });
  if (!targets.length) return { queued: 0 };
  // A row of this job that no worker has started yet will do this slot's work when it runs.
  const names = [...new Set(targets.map((t) => t.job))].filter((j) => !PERIOD_BOUND.has(j));
  const waiting = names.length
    ? await db.select({ job: jobQueue.job, orgId: jobQueue.orgId }).from(jobQueue).where(and(inArray(jobQueue.job, names), eq(jobQueue.status, 'queued'), eq(jobQueue.attempts, 0), eq(jobQueue.trigger, 'schedule')))
    : [];
  const held = new Set(waiting.map((w) => `${w.job}:${w.orgId ?? ''}`));
  const values = targets.filter((t) => !held.has(`${t.job}:${t.orgId ?? ''}`)).map((t, i) => ({
    job: t.job, orgId: t.orgId, trigger: 'schedule', maxAttempts: maxFor(t.job, 'schedule'),
    key: `${t.job}:${t.orgId ?? 'all'}:${new Date(Math.floor(now.getTime() / periodMs(t.job)) * periodMs(t.job)).toISOString().slice(0, 16)}`,
    // In the order given, so training (last) is the newest row of its slot.
    createdAt: new Date(now.getTime() + i),
  }));
  let queued = 0;
  for (let i = 0; i < values.length; i += 500) queued += (await db.insert(jobQueue).values(values.slice(i, i + 500)).onConflictDoNothing({ target: jobQueue.key }).returning({ id: jobQueue.id })).length;
  return { queued };
}

/** Tell each owner of the group that a scheduled job gave up: once per job, day and owner. A job with no group has nobody to tell; the health summary shows it. */
async function tellOwners(db: Db, row: Row) {
  if (!row.orgId || !(row.job in JOBS)) return;
  const job = JOBS[row.job as JobName];
  const people = await db.select({ userId: memberships.userId, role: memberships.role }).from(memberships).where(eq(memberships.orgId, row.orgId));
  const tries = row.maxAttempts === 1 ? '1 try' : `${row.maxAttempts} tries`;
  for (const p of people.filter((m) => can(m.role, 'group.own'))) {
    await notify(db, {
      orgId: row.orgId, userId: p.userId, kind: 'job.dead', severity: 'warn', link: '/system',
      title: `A scheduled job stopped after ${tries}: ${row.job}`,
      body: `What it does: ${job.what}. It did not finish in ${tries}, so that work is not done for now. It is tried again at its next scheduled time (${job.schedule}). System shows each run.`,
      dedupe: `job.dead:${row.job}:${row.createdAt.toISOString().slice(0, 10)}:${p.userId}`,
    }).catch(() => null);
  }
}

/** Runs whose lease is over on their last try: closed without running again (dead, or failed for a Run now, whose person saw no answer). */
async function reap(db: Db, at: Date) {
  const gone = await db.update(jobQueue)
    .set({ status: sql`case when ${jobQueue.trigger} = 'manual' then 'failed' else 'dead' end`, error: SAID.cutOff, leaseOwner: null, leaseUntil: null, nextAt: null, finishedAt: at })
    .where(and(eq(jobQueue.status, 'running'), lt(jobQueue.leaseUntil, at), sql`${jobQueue.attempts} >= ${jobQueue.maxAttempts}`)).returning();
  const dead = gone.filter((r) => r.status === 'dead');
  for (const r of dead) await tellOwners(db, r);
  return dead.length;
}

/** Take the oldest due row for this worker, or nothing. One statement: of two workers, each row goes to exactly one. */
async function claim(db: Db, at: Date, worker: string): Promise<Row | null> {
  const c = alias(jobQueue, 'c');
  const m = alias(jobQueue, 'm');
  const due = or(
    and(eq(c.status, 'queued'), or(isNull(c.nextAt), lte(c.nextAt, at))),
    and(eq(c.status, 'failed'), isNotNull(c.nextAt), lte(c.nextAt, at)),
    // Taken by a worker that never answered, with a try left.
    and(eq(c.status, 'running'), lt(c.leaseUntil, at), sql`${c.attempts} < ${c.maxAttempts}`),
  );
  // Training runs after every group's Mise run of its slot has ended (done or dead), as it did in the one loop.
  const miseOpen = db.select({ id: m.id }).from(m).where(and(eq(m.job, 'mise'), lte(m.createdAt, c.createdAt), or(inArray(m.status, ['queued', 'running']), and(eq(m.status, 'failed'), isNotNull(m.nextAt)))));
  const next = db.select({ id: c.id }).from(c).where(and(due, or(ne(c.job, 'train'), sql`not ${exists(miseOpen)}`))).orderBy(asc(c.createdAt), asc(c.id)).limit(1).for('update', { skipLocked: true });
  const [row] = await db.update(jobQueue)
    .set({ status: 'running', attempts: sql`${jobQueue.attempts} + 1`, leaseOwner: worker, leaseUntil: new Date(at.getTime() + JOB_LEASE_MS), startedAt: at, nextAt: null })
    .where(eq(jobQueue.id, sql`(${next})`)).returning();
  return row ?? null;
}

/** Run a row this worker holds and close it. Closing needs the worker's name on the row still. */
async function work(db: Db, row: Row, worker: string, { at, run, fetchImpl }: { at: () => Date; run: UnitRun; fetchImpl?: typeof fetch }) {
  const mine = and(eq(jobQueue.id, row.id), eq(jobQueue.status, 'running'), eq(jobQueue.leaseOwner, worker));
  let result: UnitResult;
  let said: string = SAID.failed;
  if (!(row.job in JOBS)) { result = { orgId: row.orgId, ok: false, detail: { error: SAID.unknown } }; said = SAID.unknown; }
  else {
    const job = row.job as JobName;
    try {
      result = await run(db, job, row.orgId, { trigger: row.trigger, now: PERIOD_BOUND.has(job) ? row.createdAt : at(), nightly: row.trigger === 'schedule', ...(fetchImpl ? { fetchImpl } : {}) });
    } catch (err) {
      // The message goes back to the caller (as a run's always did) and is never stored on the row.
      result = { orgId: row.orgId, ok: false, detail: { error: err instanceof Error ? err.message : String(err) } };
      said = SAID.threw;
    }
  }
  const now = at();
  if (result.ok) {
    const [r] = await db.update(jobQueue).set({ status: 'done', finishedAt: now, error: null, leaseOwner: null, leaseUntil: null, nextAt: null }).where(mine).returning({ id: jobQueue.id });
    return { result, state: r ? ('done' as const) : ('lost' as const) };
  }
  const last = row.attempts >= row.maxAttempts || said === SAID.unknown;
  const wait = JOB_BACKOFF_MIN[Math.min(row.attempts, JOB_BACKOFF_MIN.length) - 1]!;
  // A Run now that failed was answered to the person who pressed it: it is not tried again and nobody else is told.
  const status = last && row.trigger !== 'manual' ? 'dead' : 'failed';
  const [r] = await db.update(jobQueue).set({ status, error: said, leaseOwner: null, leaseUntil: null, finishedAt: now, nextAt: last ? null : new Date(now.getTime() + wait * 60_000) }).where(mine).returning();
  if (r && status === 'dead') await tellOwners(db, r);
  return { result, state: !r ? ('lost' as const) : status === 'dead' ? ('dead' as const) : ('failed' as const) };
}

type DrainOpts = { now?: Date; fetchImpl?: typeof fetch; worker?: string; budgetMs?: number; limit?: number; clock?: () => number; run?: UnitRun };

/**
 * Take and run what is due, one job at a time, until nothing is due, `limit` jobs were taken or
 * `budgetMs` has passed. Never throws for a job's failure. `now` fixes the clock (tests); without it
 * each step reads the time.
 */
export async function drainJobs(db: Db, { now, fetchImpl, worker = randomUUID(), budgetMs = DRAIN_BUDGET_MS, limit = DRAIN_MAX, clock = Date.now, run = runUnit }: DrainOpts = {}) {
  const at = () => now ?? new Date();
  const started = clock();
  const out = { claimed: 0, done: 0, failed: 0, dead: await reap(db, at()), results: [] as UnitResult[] };
  const ran = new Set<JobName>();
  while (out.claimed < limit && clock() - started < budgetMs) {
    const row = await claim(db, at(), worker);
    if (!row) break;
    out.claimed++;
    const { result, state } = await work(db, row, worker, { at, run, ...(fetchImpl ? { fetchImpl } : {}) });
    out.results.push(result);
    if (state !== 'lost') out[state]++;
    if (row.job in JOBS) ran.add(row.job as JobName);
  }
  if (ran.size) await afterRun(db, [...ran], { now: at(), ...(fetchImpl ? { fetchImpl } : {}) });
  return out;
}

/** Rows a drain could take now or later: queued, waiting for another try, or running. */
const open = or(inArray(jobQueue.status, ['queued', 'running']), and(eq(jobQueue.status, 'failed'), isNotNull(jobQueue.nextAt)));

/**
 * The schedule's entry point (/api/cron/<job>): queue this slot's rows, then work through a bounded
 * amount of whatever is due, this job's or an earlier one's. On a database without the queue's
 * table, or if the rows cannot be added, the job runs the old way, inside the request.
 */
export async function runScheduled(db: Db, job: JobName, opts: DrainOpts = {}) {
  const inline = async () => {
    const results = await runJob(db, job, { ...(opts.now ? { now: opts.now } : {}), ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) });
    return { job, mode: 'inline' as const, orgs: results.length, failed: results.filter((r) => !r.ok).length, queued: 0, waiting: 0 };
  };
  if (!(await queueReady(db))) return inline();
  let queued: number;
  try {
    ({ queued } = await enqueueJob(db, job, opts.now ? { now: opts.now } : {}));
  } catch {
    return inline();
  }
  const d = await drainJobs(db, opts);
  const [left] = await db.select({ n: sql<number>`count(*)::int` }).from(jobQueue).where(open);
  return { job, mode: 'queue' as const, orgs: d.claimed, failed: d.failed + d.dead, queued, waiting: left?.n ?? 0 };
}

/**
 * "Run now" for one group, through the queue: the row is made already taken by this request (its
 * own lease), run once and closed, and the person gets the result in the reply. Every press is its
 * own run, as before. It is not tried again if it fails.
 */
export async function runNow(db: Db, job: JobName, { orgId, now, fetchImpl, run = runUnit }: { orgId: string; now?: Date; fetchImpl?: typeof fetch; run?: UnitRun }): Promise<UnitResult> {
  if (job === 'train') return { orgId, ok: false, detail: { refused: TRAIN_REFUSED } };
  const f = fetchImpl ? { fetchImpl } : {};
  if (!(await queueReady(db))) return (await runJob(db, job, { orgId, trigger: 'manual', ...(now ? { now } : {}), ...f }))[0]!;
  const at = () => now ?? new Date();
  const worker = randomUUID();
  const [target] = await jobTargets(db, job, orgId);
  const [row] = await db.insert(jobQueue).values({
    job, orgId: target ?? null, trigger: 'manual', key: `${job}:${target ?? 'all'}:manual:${worker}`, maxAttempts: 1,
    status: 'running', attempts: 1, leaseOwner: worker, leaseUntil: new Date(at().getTime() + JOB_LEASE_MS), createdAt: at(), startedAt: at(),
  }).returning();
  const { result } = await work(db, row!, worker, { at, run, ...f });
  await afterRun(db, [job], { now: at(), ...f, orgId });
  return result;
}

/**
 * What is waiting, running and dead for one group (and for the jobs that are one pass over every
 * group): counts and ages, never a row's words. A dead job counts until a later run of the same job
 * for the same group has worked. Null on a database without the queue's table.
 */
export async function queueBacklog(db: Db, orgId: string, now = new Date()) {
  if (!(await queueReady(db))) return null;
  const mine = or(eq(jobQueue.orgId, orgId), isNull(jobQueue.orgId));
  const rows = await db.select({ status: jobQueue.status, retry: sql<boolean>`${jobQueue.nextAt} is not null`, n: sql<number>`count(*)::int`, oldest: sql<Date | null>`min(${jobQueue.createdAt})` })
    .from(jobQueue).where(and(mine, open)).groupBy(jobQueue.status, sql`${jobQueue.nextAt} is not null`);
  const age = (d: Date | string | null | undefined) => (d ? Math.max(0, now.getTime() - new Date(d).getTime()) : 0);
  const of = (s: string) => rows.filter((r) => r.status === s);
  const count = (s: string) => of(s).reduce((a, r) => a + r.n, 0);
  const x = alias(jobQueue, 'x');
  const worked = db.select({ id: x.id }).from(x).where(and(eq(x.job, jobQueue.job), sql`${x.orgId} is not distinct from ${jobQueue.orgId}`, eq(x.status, 'done'), gt(x.createdAt, jobQueue.createdAt)));
  const dead = await db.select({ job: jobQueue.job, n: sql<number>`count(*)::int`, oldest: sql<Date | null>`min(coalesce(${jobQueue.finishedAt}, ${jobQueue.createdAt}))` })
    .from(jobQueue).where(and(mine, eq(jobQueue.status, 'dead'), sql`not ${exists(worked)}`)).groupBy(jobQueue.job).orderBy(asc(jobQueue.job));
  const deadJobs = dead.filter((d) => d.job in JOBS).map((d) => ({ job: d.job, count: d.n, ageMs: age(d.oldest) }));
  // Each job still on the queue, by name, for the System page: running since it started, the others since they were queued.
  const named = await db.select({ job: jobQueue.job, status: jobQueue.status, n: sql<number>`count(*)::int`, oldest: sql<Date | null>`min(case when ${jobQueue.status} = 'running' then coalesce(${jobQueue.startedAt}, ${jobQueue.createdAt}) else ${jobQueue.createdAt} end)` })
    .from(jobQueue).where(and(mine, open)).groupBy(jobQueue.job, jobQueue.status);
  const STATE = { running: 'running', failed: 'retrying', queued: 'waiting' } as const;
  const ORDER = ['running', 'retrying', 'waiting'];
  const openJobs = named.filter((r) => r.job in JOBS && r.status in STATE)
    .map((r) => ({ job: r.job, state: STATE[r.status as keyof typeof STATE], count: r.n, ageMs: age(r.oldest) }))
    .sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.ageMs - a.ageMs || a.job.localeCompare(b.job));
  return {
    open: openJobs,
    queued: count('queued'), retrying: count('failed'), running: count('running'),
    /** How long the oldest job not yet started (or waiting for another try) has been on the queue. */
    oldestQueuedAgeMs: Math.max(0, ...[...of('queued'), ...of('failed')].map((r) => age(r.oldest))),
    dead: deadJobs.reduce((a, d) => a + d.count, 0), oldestDeadAgeMs: Math.max(0, ...deadJobs.map((d) => d.ageMs)), deadJobs,
  };
}

/** Rows that ended (done, dead, a Run now that failed) more than 30 days ago, as the outbox's finished events are. For the cleanup job. */
export async function pruneQueue(db: Db, now = new Date()) {
  if (!(await queueReady(db))) return 0;
  const cutoff = new Date(now.getTime() - 30 * 864e5);
  return (await db.delete(jobQueue).where(and(lt(jobQueue.createdAt, cutoff), or(inArray(jobQueue.status, ['done', 'dead']), and(eq(jobQueue.status, 'failed'), isNull(jobQueue.nextAt))))).returning({ id: jobQueue.id })).length;
}
