// Scheduled jobs. Vercel Cron calls /api/cron/<job> with CRON_SECRET; an owner
// or admin can also run one for their own org from the System screen. Every
// run is recorded per org in job_runs.
import { drainEvents } from './events';
import { and, desc, eq, inArray, lt, notInArray, sql } from 'drizzle-orm';

import { leverReport } from '../lib/data/levers.js';
import { deriveRoom } from '../lib/data/model.js';
import { dataEnd } from '../lib/data/readers.js';
import type { Db } from './db/client';
import { jobRuns, linkedSources, memberships, orgs, snapshots, staffConnections, toastConnections, users, events, inputRequests } from './db/schema';
import { loadDataset } from './dataset';
import { runProofLoop, runReverify } from './proof';
import { verifyTasks } from './tasks';
import { deliverOutbox } from './notify';
import { deliverInvoices, runBilling } from './billing';
import { previousPeriod } from '../lib/data/billing.js';
import { syncToast } from './pos-sync';
import { runRecompute } from './recompute';
import { pullSchedules } from './sevenshifts';
import { pullLinks } from './links';
import { runAgents } from './agents/service';
import { runMeetingReminders } from './page/meeting';
import { runLive } from './live';
import { runTrendsWatch } from './page/trends';
import { runWeekDigest } from './page/week';
import { runPortfolio } from './page/portfolio';
import { thinkMise } from './ai/mise';
import { isPooledKind, MODELS_KIND, runIndustry, runTraining, snapshotStore, TRAIN_BUDGET_MS } from './network-layer';
import { runSous } from './ai/sous';

export const JOBS = {
  sync: { schedule: 'Daily, 2:20 am Pacific (hourly on Vercel Pro: set the cron to 20 * * * *)', what: 'Pulls new Toast orders and time entries for every connected restaurant (13 weeks the first time) and rebuilds each room’s figures from them', cron: '20 10 * * *' },
  links: { schedule: 'Daily, 1:30 am Pacific', what: 'Re-reads every linked Google Sheet and Dropbox file; tabs that pass every check are committed, the rest are flagged', cron: '30 9 * * *' },
  agents: { schedule: 'Daily, 2:40 am Pacific', what: 'Runs the agent crew for every real group: data check, findings, ranking, plans, measurement, guardrails, ledger mappings and the morning brief', cron: '40 10 * * *' },
  detection: { schedule: 'Daily, 2:00 am Pacific', what: 'Re-reads every room’s data, re-grades the six levers and re-ranks the findings', cron: '0 10 * * *' },
  proof: { schedule: 'Daily, 4:00 am Pacific', what: 'Records due checkpoints and closes test windows that reached day 28', cron: '0 12 * * *' },
  reverify: { schedule: 'Mondays, 3:00 am Pacific', what: 'Checks average check and turn time against each verified test’s guardrails; a breach reverses it', cron: '0 11 * * 1' },
  billing: { schedule: '2nd of the month, 6:00 am Pacific', what: 'Drafts last month’s invoice for every group from its verified tests', cron: '0 14 2 * *' },
  cleanup: { schedule: 'Daily, 5:00 am Pacific', what: 'Deletes “try the sample” guests older than 30 days and their sample copies, removes old reset links from the outbox, clears expired sign-in records, and deletes restaurant data older than 7 years', cron: '0 13 * * *' },
  live: { schedule: 'Off until Vercel Pro (then every 5 minutes: add */5 * * * * for /api/cron/live). Today pulls the same data every 5 minutes while it’s open', what: 'Pulls tonight’s Toast covers and 7shifts shifts for every connected room during dinner', cron: null },
  meeting: { schedule: 'Daily, 7:00 am Pacific', what: 'Reminds each room about weekly-meeting actions due tomorrow or overdue, and about the meeting on its day', cron: '0 15 * * *' },
  trends: { schedule: 'Daily, 2:10 am Pacific', what: 'Judges every room’s latest weeks against its control limits and tells the room about a new, unexplained signal', cron: '10 10 * * *' },
  week: { schedule: 'Mondays, 7:00 am Pacific', what: 'Sends each room of every real group its week in review (This week), once per week of data', cron: '0 15 * * 1' },
  portfolio: { schedule: 'Daily, 5:30 am Pacific', what: 'Ranks every real group’s rooms, tells each room’s people about an urgent issue once, raises it to the group if it stays open 2 days, and sends the owner a weekly summary on Mondays', cron: '30 13 * * *' },
  mise: { schedule: 'Daily, 4:30 am Pacific, and right after new data lands (a Toast sync, a linked sheet, an entry or import, a test checkpoint)', what: 'Mise, the restaurant’s brain, re-reads every room: keeps what it now knows, tells the room what it learned from any test that closed, and with the AI engine on re-writes its read. For a restaurant on its own data it also leaves bad days out before anything learns, scores yesterday’s forecast by kind of night and service, checks the forecast’s range, and watches for a changed restaurant', cron: '30 12 * * *' },
  sous: { schedule: 'Daily, 2:50 am Pacific', what: 'Sous, the AI teammate, re-reads every room of every real group: tells its people what it noticed (once per finding per week of data) and writes the morning briefs', cron: '50 10 * * *' },
  // No cron of their own: both ride in Mise's nightly slot (docs/NETWORK_LAYER.md 7.2).
  industry: { schedule: 'Daily, with Mise at 4:30 am Pacific, before it re-reads each group', what: 'Reads public industry data for every real group (price indexes, minimum wage) from each feed that has a key, and keeps what was entered by hand. Never for a sample group', cron: null },
  schedules: { schedule: 'Daily, 1:45 am Pacific', what: 'Keeps every connected 7shifts location’s published schedule for yesterday and the week ahead, as sent and as scheduled shifts, so scheduled hours can be checked against worked hours over weeks', cron: '45 9 * * *' },
  recompute: { schedule: 'Sundays, 1:00 am Pacific', what: 'Rebuilds each stored POS day from what the POS sent and checks it reads the same as what is stored; reports any day that differs and never changes a booked result. Also re-keeps invoice and count lines', cron: '0 9 * * 0' },
  train: { schedule: 'Daily, with Mise at 4:30 am Pacific, after every group', what: 'Trains the models that learn from restaurants like yours on what real groups chose to share, checks each on restaurants it never saw, and keeps or promotes it. On real restaurants only, a new model first runs quietly beside the one in use and is re-scored on a fixed set before it can replace it. Nothing runs below the network floor. From the schedule only, never Run now', cron: null, manual: false },
} as const;
export type JobName = keyof typeof JOBS;
/** Jobs the schedule runs only for real groups (a sample visitor can still run one by hand from System).
 * The meeting reminders are picked in their own branch of runJob, for real groups too. */
export const REAL_ONLY: ReadonlySet<JobName> = new Set<JobName>(['agents', 'week', 'trends', 'portfolio', 'sous', 'mise', 'industry', 'meeting']);
/** Jobs that bring in new data or new results; Mise re-reads the group after each. */
const AFTER_DATA = new Set<JobName>(['sync', 'links', 'proof', 'reverify']);

/** Nightly detection for one org: one snapshot per room. */
export async function runDetection(db: Db, orgId: string) {
  const loaded = await loadDataset(db, orgId);
  if (!loaded) return { rooms: 0 };
  const out: Record<string, unknown> = {};
  for (const id of Object.keys(loaded.ds.rooms)) {
    const room = loaded.ds.rooms[id];
    const d = deriveRoom(loaded.ds, id);
    const levers = leverReport(room, d).map((l: Record<string, unknown>) => ({ key: l.key, name: l.name, scope: l.scope, weekly: l.weekly, grade: l.grade, confidence: l.confidence ?? null }));
    const findings = d.candidates.filter((c: { value: number }) => c.value > 0.5).sort((a: { value: number }, b: { value: number }) => b.value - a.value)
      .slice(0, 20).map((c: { id: string; title?: string; lever?: string; value: number }) => ({ id: c.id, title: c.title ?? c.id, lever: c.lever ?? null, value: Math.round(c.value) }));
    const data = { dataEnd: dataEnd(room), own: !!(room.fromToast || room.ownBase), week: { net: Math.round(d.week.net), earned: Math.round(d.week.earned), covers: d.week.covers }, levers, findings };
    await db.insert(snapshots).values({ orgId, roomId: id, kind: 'detection', data })
      .onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: new Date() } });
    out[id] = { levers: levers.length, findings: findings.length, own: data.own };
  }
  const checked = await verifyTasks(db, orgId);
  return { rooms: Object.keys(out).length, byRoom: out, tasks: checked };
}

/** Sample guests older than 30 days, and orgs nobody belongs to any more. */
export async function runCleanup(db: Db, now = new Date()) {
  const cutoff = new Date(now.getTime() - 30 * 864e5);
  const gone = await db.delete(users).where(and(eq(users.isAnonymous, true), lt(users.createdAt, cutoff))).returning({ id: users.id });
  const orphans = await db.delete(orgs).where(and(eq(orgs.sample, true), notInArray(orgs.id, db.select({ id: memberships.orgId }).from(memberships)))).returning({ id: orgs.id });
  // Save attempts are only replayable for 30 days; finished outbox events are kept as long. Dead ones stay until a person has looked.
  const attempts = await db.delete(inputRequests).where(lt(inputRequests.createdAt, cutoff)).returning({ key: inputRequests.key });
  const worked = await db.delete(events).where(and(eq(events.status, 'done'), lt(events.createdAt, cutoff))).returning({ id: events.id });
  // Old reset links out of the outbox (and ended), and expired sign-in records (limits, shared devices, the security log).
  const { scrubResetSecrets } = await import('./account');
  const { pruneAuthStore } = await import('./auth-store');
  const scrubbed = await scrubResetSecrets(db);
  const authRows = await pruneAuthStore(db, now);
  // A restaurant's original data and the standard rows read from it: 7 years (docs/STORAGE.md).
  const { pruneOriginals } = await import('./storage');
  const originals = await pruneOriginals(db, now);
  return { originals, guests: gone.length, orgs: orphans.length, attempts: attempts.length, events: worked.length, resetLinksRemoved: scrubbed.rows, resetLinksEnded: scrubbed.linksEnded, authRows };
}

async function record(db: Db, job: JobName, orgId: string | null, trigger: string, fn: () => Promise<unknown>) {
  const [run] = await db.insert(jobRuns).values({ job, orgId, trigger }).returning({ id: jobRuns.id });
  try {
    const detail = await fn();
    // A job that reports its own failure (the sync: Toast refused) is recorded as failed.
    const ok = !(detail && typeof detail === 'object' && (detail as { ok?: unknown }).ok === false);
    await db.update(jobRuns).set({ finishedAt: new Date(), ok, detail: detail as object }).where(eq(jobRuns.id, run!.id));
    return { orgId, ok, detail };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.update(jobRuns).set({ finishedAt: new Date(), ok: false, detail: { error: message.slice(0, 500) } }).where(eq(jobRuns.id, run!.id));
    return { orgId, ok: false, detail: { error: message } };
  }
}

/** Run a job for one org (owner's "Run now") or every org (the schedule). */
export async function runJob(db: Db, job: JobName, { orgId, trigger = 'schedule', now = new Date(), fetchImpl }: { orgId?: string; trigger?: string; now?: Date; fetchImpl?: typeof fetch } = {}) {
  if (job === 'cleanup') return [await record(db, job, null, trigger, () => runCleanup(db, now))];
  // Training is one pass over the whole pool (like cleanup), from the schedule only: no group can start it,
  // read its counts or rewrite every pooling group's model copy on demand (a sample visitor owns their copy).
  if (job === 'train') {
    if (orgId) return [{ orgId, ok: false, detail: { refused: TRAIN_REFUSED } }];
    return [await record(db, job, null, trigger, () => trainWithin(db, now))];
  }
  if (job === 'live') {
    const ids = orgId ? [orgId] : [...new Set([...(await db.select({ id: toastConnections.orgId }).from(toastConnections)).map((o) => o.id), ...(await db.select({ id: staffConnections.orgId }).from(staffConnections)).map((o) => o.id)])];
    const out = [];
    for (const id of ids) out.push(await record(db, job, id, trigger, () => runLive(db, id, { now, ...(fetchImpl ? { fetchImpl } : {}) })));
    return out;
  }
  if (job === 'schedules' || job === 'recompute') {
    const ids = orgId ? [orgId] : job === 'schedules'
      ? (await db.select({ id: staffConnections.orgId }).from(staffConnections)).map((o) => o.id)
      : (await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.sample, false))).map((o) => o.id);
    const out = [];
    for (const id of ids) out.push(await record(db, job, id, trigger, () => (job === 'schedules' ? pullSchedules(db, id, { now, ...(fetchImpl ? { fetchImpl } : {}) }) : runRecompute(db, id))));
    return out;
  }
  if (job === 'meeting') {
    const real = orgId ? [orgId] : (await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.sample, false))).map((o) => o.id);
    const out = [];
    for (const id of real) out.push(await record(db, job, id, trigger, () => runMeetingReminders(db, id, now)));
    await deliverOutbox(db, { now }).catch(() => null);
    return out;
  }
  // The sync and linked sheets run only for groups that have them, the crew only for real groups
  // (a sample visitor runs it from System); every other job, for every group.
  const ids = orgId ? [orgId] : job === 'sync' ? (await db.select({ id: toastConnections.orgId }).from(toastConnections)).map((o) => o.id) : job === 'links' ? [...new Set((await db.select({ id: linkedSources.orgId }).from(linkedSources)).map((o) => o.id))] : REAL_ONLY.has(job) ? (await db.select({ id: orgs.id }).from(orgs).where(eq(orgs.sample, false))).map((o) => o.id) : (await db.select({ id: orgs.id }).from(orgs)).map((o) => o.id);
  const results = [];
  // Mise's scheduled slot also runs, per group, the industry pass first, and after every group, training once.
  const nightly = job === 'mise' && !orgId;
  for (const id of ids) {
    if (nightly) await record(db, 'industry', id, trigger, () => runIndustry(db, id, { now, ...(fetchImpl ? { fetchImpl } : {}) }));
    results.push(await record(db, job, id, trigger, () => (job === 'sync' ? syncToast(db, id, { now, ...(fetchImpl ? { fetchImpl } : {}) }) : job === 'links' ? pullLinks(db, id, fetchImpl ? { fetchImpl } : {}) : job === 'agents' ? runAgents(db, id, { trigger, now, ...(fetchImpl ? { fetchImpl } : {}) }) : job === 'detection' ? runDetection(db, id) : job === 'proof' ? runProofLoop(db, id, now) : job === 'billing' ? runBilling(db, id, previousPeriod(now)) : job === 'week' ? runWeekDigest(db, id, now) : job === 'trends' ? runTrendsWatch(db, id) : job === 'portfolio' ? runPortfolio(db, id, now) : job === 'sous' ? runSous(db, id, { now, ...(fetchImpl ? { fetchImpl } : {}) }) : job === 'mise' ? thinkMise(db, id, { now, ...(fetchImpl ? { fetchImpl } : {}) }) : job === 'industry' ? runIndustry(db, id, { now, ...(fetchImpl ? { fetchImpl } : {}) }) : runReverify(db, id))));
    // New data has landed: Mise re-reads the group straight away instead of waiting for the night.
    if (AFTER_DATA.has(job)) await thinkMise(db, id, { now, ...(fetchImpl ? { fetchImpl } : {}) }).catch(() => null);
  }
  if (nightly) await record(db, 'train', null, trigger, () => trainWithin(db, now));
  // Outbox events left behind (a save whose server went away before the follow-up ran) are picked up on every job run.
  await drainEvents(db, { now, ...(fetchImpl ? { fetchImpl } : {}), ...(orgId ? { orgId } : {}) }).catch(() => null);
  await deliverOutbox(db, { now }).catch(() => null);
  // Stripe deliveries that are due (retries with backoff) ride on every job run.
  await deliverInvoices(db, { now, ...(fetchImpl ? { fetchImpl } : {}), ...(orgId ? { orgId } : {}) }).catch(() => null);
  return results;
}

/** Why "Run now" never starts training. */
export const TRAIN_REFUSED = 'Training runs on its own each night, after every group. It cannot be started from here.';

/** One training pass, stopped at TRAIN_BUDGET_MS (recorded as skipped: time) so Mise's slot always finishes. */
async function trainWithin(db: Db, now: Date) {
  return runTraining(snapshotStore(db), { now, budgetMs: TRAIN_BUDGET_MS });
}

/** The System screen: last runs per job for this org, and the latest snapshots. */
export async function jobStatus(db: Db, orgId: string, roomScope: string[] | null = null) {
  const all = await db.select().from(jobRuns).where(sql`${jobRuns.orgId} = ${orgId} or ${jobRuns.orgId} is null`).orderBy(desc(jobRuns.startedAt)).limit(60);
  const snaps = await db.select({ roomId: snapshots.roomId, kind: snapshots.kind, at: snapshots.at }).from(snapshots).where(roomScope ? and(eq(snapshots.orgId, orgId), inArray(snapshots.roomId, roomScope)) : eq(snapshots.orgId, orgId));
  // What a run found (invoice totals, other rooms' counts, platform-wide cleanup counts) is for the
  // people who run the group. A room-level person, and anyone looking at a run that covered every
  // group, sees that it ran and whether it worked, nothing more.
  // A training run is about the whole pool, so its detail is never shown to a group (an old "Run now" row included).
  const shown = all.map((r) => (roomScope || r.orgId == null || r.job === 'train' ? { ...r, detail: null } : r));
  return {
    jobs: Object.entries(JOBS).map(([k, j]) => ({ job: k, ...j, last: shown.find((r) => r.job === k) ?? null })),
    runs: shown.slice(0, 30),
    // Which snapshots exist and when they were taken. Never their data: a snapshot can hold a brief
    // written from another role's facts, and no screen reads it from here. A person's own conversation and the
    // network's model copy (not this group's data) are not listed at all.
    snapshots: Object.fromEntries(snaps.filter((s) => !s.kind.startsWith('sous.talk') && !(isPooledKind(s.kind) && s.kind === MODELS_KIND)).map((s) => [`${s.roomId}:${s.kind}`, { roomId: s.roomId, kind: s.kind, at: s.at }])),
  };
}
