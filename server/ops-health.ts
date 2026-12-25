// The operator's health summary: what is waiting, stuck or failing for the
// group in view. Read-only. It returns counts, ages, job names and room ids,
// never an error message, an address, a subject, an amount, a Stripe id, a
// job's detail or a key, and it reads no other group's rows.
//
// Every alert here has a section in docs/release/RUNBOOK.md (tests/ops-health.test.ts
// fails when one is missing). Nothing is typed: each threshold is worked out
// from the setting of the thing it watches.
//
// A sample group: its feeds and invoices are part of the sample, not live
// connections, so they are not reported (`held` says why), and a job the
// schedule never runs for a sample group is never called late.
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import { deriveRoom } from '../lib/data/model.js';
import { loadDataset } from './dataset';
import type { Db } from './db/client';
import { invoices, jobRuns, linkedSources, orgs, outbox, toastConnections } from './db/schema';
import { EVENT_BACKOFF_MIN, EVENT_LEASE_MS, eventBacklog, MAX_ATTEMPTS } from './events';
import { backupTarget } from './backup';
import { queueBacklog } from './job-queue';
import { JOBS, REAL_ONLY, type JobName } from './jobs';
import { AuthError, can, type Viewer } from './session';

/** The alerts this summary can raise, each with the one line that says what it is. docs/release/RUNBOOK.md has a section per id. */
export const ALERTS = {
  'events.dead': 'Follow-up work after a save gave up after its last try.',
  'events.waiting': 'Follow-up work after a save has waited longer than every retry would take.',
  'jobs.failed': 'The last run of a job failed.',
  'jobs.unfinished': 'A job started and never recorded an end.',
  'jobs.overdue': 'A scheduled job did not run at its time.',
  'jobs.dead': 'A queued job gave up after its last try and no later run of it has worked.',
  'mail.skipped': 'Email is being kept instead of sent: no mail provider is set.',
  'mail.failed': 'The mail provider refused an email. It is not retried.',
  'invoices.stopped': 'A final invoice’s delivery to Stripe stopped after its last try.',
  'invoices.retrying': 'A final invoice’s delivery to Stripe has failed at least once and will be tried again.',
  'history.changed': 'A sealed past record no longer matches its fingerprint.',
  'backup.off': 'The nightly copy outside the database is not switched on: its settings are missing.',
  'feeds.stale': 'A data feed needs updating.',
} as const;
export type AlertId = keyof typeof ALERTS;

/** The longest a job route may run (`maxDuration` of /api/cron/[job] and /api/jobs, in seconds there). A run older than this with no end was cut off. */
export const RUN_MAX_MS = 300_000;
/** How late the scheduler may start a job and still be on time: the hosting plan in use (Vercel Hobby) starts a cron anywhere within its hour. */
export const CRON_LATE_MS = 60 * 60_000;
/** The whole retry ladder of an outbox event: every wait between tries plus a full lease per try. Still open past this means nothing is draining. */
export const EVENT_WAIT_MS = EVENT_BACKOFF_MIN.reduce((a, b) => a + b, 0) * 60_000 + MAX_ATTEMPTS * EVENT_LEASE_MS;

const DAY_MS = 86_400_000;

/**
 * The latest time at or before `now` that a cron line was due, in UTC as the scheduler reads it.
 * Reads the shapes the job list uses ("m h * * *", "m h * * d", "m h D * *"); anything else is
 * null and is not judged.
 */
export function lastDue(cron: string, now: Date): Date | null {
  const f = cron.trim().split(/\s+/);
  if (f.length !== 5 || f[3] !== '*') return null;
  const num = (s: string, lo: number, hi: number) => (/^\d+$/.test(s) && +s >= lo && +s <= hi ? +s : null);
  const m = num(f[0]!, 0, 59), h = num(f[1]!, 0, 23);
  const dom = f[2] === '*' ? '*' : num(f[2]!, 1, 31), dow = f[4] === '*' ? '*' : num(f[4]!, 0, 7);
  if (m == null || h == null || dom == null || dow == null) return null;
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m);
  // A day-of-month can be up to two months back (the 31st); a weekday within the week.
  for (let i = 0; i <= 62; i++) {
    const at = new Date(day - i * DAY_MS);
    if (at.getTime() > now.getTime()) continue;
    if (dom !== '*' && at.getUTCDate() !== dom) continue;
    if (dow !== '*' && at.getUTCDay() !== dow % 7) continue;
    return at;
  }
  return null;
}

type Span = { count: number; oldestAgeMs: number; newestAgeMs: number };

export async function opsHealth(db: Db, v: Pick<Viewer, 'orgId' | 'rooms'> & { role: string }, { now = new Date() }: { now?: Date } = {}) {
  // The same people who see a run's detail and the outbox on System.
  if (!can(v.role, 'group.manage')) throw new AuthError(403, 'Only an owner or admin can see the system’s health.');
  const [org] = await db.select({ sample: orgs.sample, createdAt: orgs.createdAt }).from(orgs).where(eq(orgs.id, v.orgId));
  if (!org) throw new AuthError(403, 'Only an owner or admin can see the system’s health.');
  const age = (d: Date | string | null | undefined) => (d ? Math.max(0, now.getTime() - new Date(d).getTime()) : 0);
  const alerts = new Set<AlertId>();
  const held: Record<string, string> = {};

  // ── Outbox events ──────────────────────────────────────────────────────────
  const backlog = await eventBacklog(db, v.orgId, now);
  const events = { waiting: backlog.pending + backlog.claimed, oldestWaitingAgeMs: backlog.oldestAgeMs, dead: backlog.dead, oldestDeadAgeMs: backlog.oldestDeadAgeMs };
  if (events.dead) alerts.add('events.dead');
  if (events.oldestWaitingAgeMs > EVENT_WAIT_MS) alerts.add('events.waiting');

  // ── Jobs: the latest run of each, for this group or for every group at once (cleanup, training) ──
  const mine = or(eq(jobRuns.orgId, v.orgId), isNull(jobRuns.orgId));
  const latest = await db.selectDistinctOn([jobRuns.job], { job: jobRuns.job, startedAt: jobRuns.startedAt, finishedAt: jobRuns.finishedAt, ok: jobRuns.ok })
    .from(jobRuns).where(mine).orderBy(jobRuns.job, desc(jobRuns.startedAt));
  const [toast] = await db.select({ at: toastConnections.createdAt }).from(toastConnections).where(eq(toastConnections.orgId, v.orgId));
  const [link] = await db.select({ at: sql<Date | null>`min(${linkedSources.createdAt})` }).from(linkedSources).where(eq(linkedSources.orgId, v.orgId));
  const failed: { job: string; ageMs: number }[] = [];
  const unfinished: { job: string; ageMs: number }[] = [];
  const overdue: { job: string; ageMs: number; lastRunAgeMs: number | null }[] = [];
  for (const [job, j] of Object.entries(JOBS) as [JobName, { cron: string | null }][]) {
    const last = latest.find((r) => r.job === job);
    const running = !!last && !last.finishedAt && age(last.startedAt) <= RUN_MAX_MS;
    if (last?.finishedAt && last.ok === false) failed.push({ job, ageMs: age(last.finishedAt) });
    if (last && !last.finishedAt && !running) unfinished.push({ job, ageMs: age(last.startedAt) });
    // Late: its slot passed, with the scheduler's allowed lateness and one full run, and no run began since.
    // While the newest slot is still inside that allowance it cannot be judged yet, so the slot before it is:
    // a job that has not run for days stays late through the first hour after each new slot.
    const due = j.cron ? lastDue(j.cron, now) : null;
    const slot = due && age(due) <= CRON_LATE_MS + RUN_MAX_MS ? lastDue(j.cron!, new Date(due.getTime() - 1)) : due;
    if (!slot) continue;
    if (org.sample && REAL_ONLY.has(job)) continue; // the schedule never runs it for a sample group
    // The group, its Toast connection or its first linked sheet must have been there at the slot.
    const since = job === 'sync' ? toast?.at : job === 'links' ? link?.at : org.createdAt;
    if (!since || new Date(since).getTime() > slot.getTime()) continue;
    if (last && new Date(last.startedAt).getTime() >= slot.getTime()) continue;
    overdue.push({ job, ageMs: age(slot), lastRunAgeMs: last ? age(last.startedAt) : null });
  }
  if (failed.length) alerts.add('jobs.failed');
  if (unfinished.length) alerts.add('jobs.unfinished');
  if (overdue.length) alerts.add('jobs.overdue');
  const jobs = { scheduler: !!process.env.CRON_SECRET, failed, unfinished, overdue };

  // ── The job queue: this group's rows and the jobs that are one pass over every group ──
  // Counts and ages only. Waiting has no alert of its own: a job that was queued and never started is
  // already `jobs.overdue` once its slot is past the allowed lateness.
  const queue = await queueBacklog(db, v.orgId, now);
  if (!queue) held.queue = 'This database has no job queue table yet, so jobs run the old way: each at its scheduled time, one group after another, with no retries.';
  else if (queue.dead) alerts.add('jobs.dead');

  // ── The history's seals and the nightly copy (real groups only: a sample has neither) ──
  let guard: { seal: { ageMs: number; checked: number; broken: number } | null; backup: { on: boolean; lastGoodAgeMs: number | null; practiceAgeMs: number | null } } | null = null;
  if (org.sample) held.guard = 'A sample group’s history is not sealed and it is not copied: there is nothing of anyone’s in it.';
  else {
    const runs = await db.select({ job: jobRuns.job, at: jobRuns.finishedAt, ok: jobRuns.ok, detail: jobRuns.detail }).from(jobRuns)
      .where(and(eq(jobRuns.orgId, v.orgId), inArray(jobRuns.job, ['seal', 'backup']), sql`${jobRuns.finishedAt} is not null`)).orderBy(desc(jobRuns.startedAt)).limit(120);
    const of = (job: string) => runs.filter((r) => r.job === job) as { at: Date; ok: boolean; detail: { checked?: number; broken?: number[]; skipped?: string; practice?: { ok: boolean } } | null }[];
    const seal = of('seal').find((r) => r.detail?.broken);
    const copy = of('backup').find((r) => r.ok && !r.detail?.skipped);
    const tried = of('backup').find((r) => r.detail?.practice?.ok);
    guard = {
      seal: seal ? { ageMs: age(seal.at), checked: seal.detail!.checked ?? 0, broken: seal.detail!.broken!.length } : null,
      backup: { on: !!backupTarget(), lastGoodAgeMs: copy ? age(copy.at) : null, practiceAgeMs: tried ? age(tried.at) : null },
    };
    if (guard.seal?.broken) alerts.add('history.changed');
    if (!guard.backup.on) alerts.add('backup.off');
  }

  // ── Mail ───────────────────────────────────────────────────────────────────
  const sent = await db.select({ status: outbox.status, n: sql<number>`count(*)::int`, oldest: sql<Date | null>`min(${outbox.createdAt})`, newest: sql<Date | null>`max(${outbox.createdAt})` }).from(outbox)
    .where(and(eq(outbox.orgId, v.orgId), eq(outbox.channel, 'email'), inArray(outbox.status, ['skipped', 'failed', 'queued', 'held']))).groupBy(outbox.status);
  const span = (...statuses: string[]): Span => {
    const rows = sent.filter((r) => statuses.includes(r.status));
    return { count: rows.reduce((a, r) => a + r.n, 0), oldestAgeMs: Math.max(0, ...rows.map((r) => age(r.oldest))), newestAgeMs: rows.length ? Math.min(...rows.map((r) => age(r.newest))) : 0 };
  };
  const mail = { provider: !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM), skipped: span('skipped'), failed: span('failed'), waiting: span('queued', 'held') };
  if (mail.skipped.count && !mail.provider) alerts.add('mail.skipped');
  if (mail.failed.count) alerts.add('mail.failed');

  // ── Invoice delivery (a sample group's invoices are never sent anywhere) ──
  let invoiceHealth: { provider: boolean; pending: { count: number; oldestAgeMs: number }; retrying: number; stopped: { count: number; oldestAgeMs: number }; partWay: number; unsure: number } | null = null;
  if (org.sample) held.invoices = 'A sample group’s invoices are never sent anywhere, so there is no delivery to watch.';
  else {
    const open = await db.select({ delivery: invoices.delivery, attempts: invoices.deliveryAttempts, progress: invoices.deliveryProgress, finalizedAt: invoices.finalizedAt }).from(invoices)
      .where(and(eq(invoices.orgId, v.orgId), eq(invoices.status, 'final'), inArray(invoices.delivery, ['pending', 'failed'])));
    const of = (d: string) => open.filter((r) => r.delivery === d);
    const tally = (rows: typeof open) => ({ count: rows.length, oldestAgeMs: Math.max(0, ...rows.map((r) => age(r.finalizedAt))) });
    const progress = (r: (typeof open)[number]) => (r.progress ?? {}) as { customer?: string; invoice?: string; items?: Record<string, string>; inflight?: unknown; uncertain?: unknown };
    invoiceHealth = {
      provider: !!process.env.STRIPE_SECRET_KEY,
      pending: tally(of('pending')),
      retrying: of('pending').filter((r) => r.attempts > 0).length,
      stopped: tally(of('failed')),
      // Something of it already exists at Stripe (delivery_progress), so the next try resumes rather than starts.
      partWay: open.filter((r) => { const p = progress(r); return !!(p.customer || p.invoice || Object.keys(p.items ?? {}).length); }).length,
      // A call left and its answer was never saved: the next try reads Stripe first.
      unsure: open.filter((r) => { const p = progress(r); return !!(p.inflight || p.uncertain); }).length,
    };
    if (invoiceHealth.stopped.count) alerts.add('invoices.stopped');
    if (invoiceHealth.retrying) alerts.add('invoices.retrying');
  }

  // ── Feeds, by the one feedHealth every screen reads ───────────────────────
  let feeds: { stale: number; rooms: { roomId: string; total: number; healthy: number; stale: number; partial: number; off: number }[] } | null = null;
  if (org.sample) held.feeds = 'A sample group’s feeds are part of the sample, not live connections.';
  else {
    const loaded = await loadDataset(db, v.orgId, v.rooms, v.role);
    const rooms = Object.keys(loaded?.ds.rooms ?? {}).map((roomId) => {
      const { total, healthy, stale, partial, off } = deriveRoom(loaded!.ds, roomId).feedHealth as { total: number; healthy: number; stale: number; partial: number; off: number };
      return { roomId, total, healthy, stale, partial, off };
    });
    feeds = { stale: rooms.reduce((a, r) => a + r.stale, 0), rooms };
    if (feeds.stale) alerts.add('feeds.stale');
  }

  return { at: now.toISOString(), sample: org.sample, alerts: (Object.keys(ALERTS) as AlertId[]).filter((a) => alerts.has(a)), events, jobs, queue, guard, mail, invoices: invoiceHealth, feeds, held };
}
