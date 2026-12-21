// The one place that says what is held, where it goes, what learns from it and whether the guards are up
// (docs/GOVERNANCE.md; Settings > Your data). Counts, dates and yes or no only: never a row's content, never a key.
// The rows are counted behind the group's own wall, so this page is itself a check that the wall stands.
import { and, desc, eq, gte, inArray, max, sql } from 'drizzle-orm';

import { aiAllowedBy, guardChecks, inventory, LEARNERS, PROVIDERS, TABLE_CLASS } from '../lib/data/governance.js';
import { CHILD_TABLES } from '../lib/data/storage-policy.js';
import { backupTarget } from './backup';
import type { Db } from './db/client';
import { inGroup, wallReady } from './db/tenant';
import { auditSeals, dataEgress, ingestRuns, jobRuns, orgs, testResults } from './db/schema';
import { aiChoice } from './egress';
import { sharing } from './network';
import { replayVersions } from './results';

const rowsOf = <T>(r: unknown) => (Array.isArray(r) ? r : (r as { rows: T[] }).rows) as T[];
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

/** Tables the wall lets a group count: sign-in set-up is outside it. */
const COUNTED = Object.keys(TABLE_CLASS).filter((t) => t !== 'sso_providers');

export async function governance(db: Db, orgId: string, now = new Date()) {
  const wall = await wallReady(db);
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
  const { counts, sent, seals, replays, runs, rebuilt } = await inGroup(db, orgId, async (tx) => {
    const one = COUNTED.map((t) => (t in CHILD_TABLES ? sql`select ${t}::text as t, count(*)::int as n from ${sql.identifier(t)} where window_id in (select id from test_windows where org_id = ${orgId}::uuid)`
      : sql`select ${t}::text as t, count(*)::int as n from ${sql.identifier(t)} where org_id = ${orgId}::uuid`));
    const counts = Object.fromEntries(rowsOf<{ t: string; n: number }>(await tx.execute(sql.join(one, sql` union all `))).map((r) => [r.t, r.n]));
    const since = new Date(now.getTime() - 30 * 864e5);
    const sent = await tx.select({ provider: dataEgress.provider, n: sql<number>`count(*)::int`, last: max(dataEgress.at) }).from(dataEgress).where(and(eq(dataEgress.orgId, orgId), gte(dataEgress.at, since))).groupBy(dataEgress.provider);
    const [seals] = await tx.select({ n: sql<number>`count(*)::int`, last: max(auditSeals.madeAt) }).from(auditSeals).where(eq(auditSeals.orgId, orgId));
    const ids = (await tx.selectDistinct({ id: testResults.windowId }).from(testResults).where(eq(testResults.orgId, orgId))).map((r) => r.id);
    const states = [...(await replayVersions(tx, orgId, ids)).values()].map((r) => r.state);
    const replays = { matches: states.filter((s) => s === 'matches').length, differs: states.filter((s) => s === 'differs').length };
    const runs = await tx.select({ job: jobRuns.job, at: jobRuns.finishedAt, ok: jobRuns.ok, detail: jobRuns.detail }).from(jobRuns)
      .where(and(eq(jobRuns.orgId, orgId), inArray(jobRuns.job, ['seal', 'backup']), sql`${jobRuns.finishedAt} is not null`)).orderBy(desc(jobRuns.startedAt)).limit(120);
    const rebuilt = await tx.selectDistinctOn([ingestRuns.roomId], { counts: ingestRuns.counts, at: ingestRuns.finishedAt }).from(ingestRuns)
      .where(and(eq(ingestRuns.orgId, orgId), eq(ingestRuns.lane, 'recompute'), sql`${ingestRuns.finishedAt} is not null`)).orderBy(ingestRuns.roomId, desc(ingestRuns.startedAt));
    return { counts, sent, seals, replays, runs, rebuilt };
  });
  type Detail = { broken?: number[]; checked?: number; skipped?: string; rows?: number; practice?: { ok: boolean; ms: number; rows: number } } | null;
  const of = (job: string) => runs.filter((r) => r.job === job).map((r) => ({ at: iso(r.at), ok: r.ok, detail: r.detail as Detail }));
  const sealRun = of('seal').find((r) => r.detail?.broken) ?? null;
  const copy = of('backup').find((r) => r.ok && !r.detail?.skipped) ?? null;
  const tried = of('backup').find((r) => r.detail?.practice) ?? null;
  const add = (k: string) => rebuilt.reduce((n, r) => n + Number((r.counts as Record<string, number> | null)?.[k] ?? 0), 0);
  const ai = await aiChoice(db, orgId);
  const share = await sharing(db, orgId);
  return {
    at: now.toISOString(), sample: !!org?.sample,
    checks: guardChecks({
      sample: !!org?.sample, wall,
      seals: { count: seals?.n ?? 0, lastAt: iso(seals?.last), broken: sealRun?.detail?.broken?.length ?? 0 },
      rebuilt: rebuilt.length ? { checked: add('checked'), same: add('same'), at: iso(rebuilt[0]!.at) } : null,
      replays,
      copy: { on: !!backupTarget(), lastAt: copy?.at ?? null, practice: tried ? { at: tried.at, ok: tried.detail!.practice!.ok, rows: tried.detail!.practice!.rows } : null },
    }, now),
    holds: inventory(counts),
    goes: Object.entries(PROVIDERS).map(([id, p]) => {
      const s = sent.find((x) => x.provider === id);
      return { id, label: p.label, role: p.role, gets: p.gets, ai: p.ai, on: p.on == null || !!process.env[p.on], allowed: !p.ai || aiAllowedBy(ai), sent30: s?.n ?? 0, lastAt: iso(s?.last) };
    }),
    learns: LEARNERS.map((l) => ({ ...l, on: l.id === 'network' ? share : true })),
    ai: { on: aiAllowedBy(ai) },
  };
}
