// The nightly seal over a group's history (docs/GOVERNANCE.md, "Audit").
//
// The history tables already refuse an edit (migration 0027). The seal is how anyone can tell if that was ever got
// round: each night the new rows of the audit log, the decisions, the task history, the locked results and the ledger
// are fingerprinted together with the seal before, so changing, adding or removing one old row breaks its seal and
// every copy of the chain kept since (the owner's export and the nightly backup both carry it). Who did it is left
// out of the fingerprint, because deleting an account rightly clears a name; what and when are in it.
//
// The columns sealed are listed here and never changed: a new column needs a new list for later seals only.
import { asc, eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';

import type { Db } from './db/client';
import { inGroup } from './db/tenant';
import { auditSeals, orgs } from './db/schema';
import { notify } from './notify';

const SEALED = {
  audit_log: { at: 'at', cols: ['id', 'org_id', 'action', 'detail', 'at'], where: 'true' },
  // A person's open conversation with Sous is saved in place, so it is not history.
  actions: { at: 'at', cols: ['id', 'org_id', 'room_id', 'key', 'value', 'summary', 'at'], where: "key <> 'sous.thread'" },
  task_events: { at: 'at', cols: ['id', 'org_id', 'room_id', 'task_id', 'meeting_action_id', 'version', 'event', 'from', 'to', 'actor', 'unversioned', 'at'], where: 'true' },
  test_results: { at: 'created_at', cols: ['id', 'org_id', 'window_id', 'version', 'cause', 'status', 'verdict', 'reason', 'method', 'booked_cents', 'low_cents', 'point_cents', 'calc_version', 'data_revisions', 'evidence', 'created_at'], where: 'true' },
  ledger_entries: { at: 'created_at', cols: ['id', 'org_id', 'invoice_id', 'period', 'kind', 'line', 'window_id', 'source_period', 'cents', 'label', 'created_at'], where: 'true' },
} as const;
export const SEALED_TABLES = Object.keys(SEALED);

/** Rows still being written when the seal is taken: nothing younger than this is sealed until the next night. */
export const SETTLE_MS = 60 * 60_000;
/** Seals read again on a weekday; on Sundays every one is. */
const RECENT = 8;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
type Print = { sha256: string; counts: Record<string, number> };

/** The rows of one stretch of time, fingerprinted with the seal before it. */
async function print(tx: Db, orgId: string, from: Date, to: Date, prev: string): Promise<Print> {
  const counts: Record<string, number> = {};
  const lines = [prev, from.toISOString(), to.toISOString()];
  for (const [table, t] of Object.entries(SEALED)) {
    const at = sql.identifier(t.at);
    const row = sql.raw(`jsonb_build_array(${t.cols.map((c) => `"${c}"`).join(', ')})::text`);
    const r = await tx.execute(sql`select count(*)::int as n, coalesce(encode(sha256(convert_to(string_agg(encode(sha256(convert_to(${row}, 'UTF8')), 'hex'), '' order by ${at}, id), 'UTF8')), 'hex'), '') as h
      from ${sql.identifier(table)} where org_id = ${orgId}::uuid and ${at} >= ${from.toISOString()}::timestamptz and ${at} < ${to.toISOString()}::timestamptz and ${sql.raw(t.where)}`) as unknown as { n: number; h: string }[] | { rows: { n: number; h: string }[] };
    const { n, h } = (Array.isArray(r) ? r : r.rows)[0]!;
    counts[table] = n;
    lines.push(`${table}:${n}:${h}`);
  }
  return { sha256: sha(lines.join('\n')), counts };
}

/** Read seals again against the rows they cover. Returns the numbers of the ones that no longer match. */
export async function verifySeals(tx: Db, orgId: string, { all = true }: { all?: boolean } = {}) {
  await tx.execute(sql`select set_config('timezone', 'UTC', true)`);
  const seals = await tx.select().from(auditSeals).where(eq(auditSeals.orgId, orgId)).orderBy(asc(auditSeals.seq));
  const broken: number[] = [];
  let checked = 0;
  for (const [i, s] of seals.entries()) {
    const before = seals[i - 1];
    // The chain itself is read whole every time: it costs nothing and a removed seal shows in it.
    const chained = s.seq === i + 1 && s.prevSha256 === (before?.sha256 ?? '') && (!before || before.upTo.getTime() === s.fromAt.getTime());
    if (!chained) { broken.push(s.seq); continue; }
    if (!all && i < seals.length - RECENT) continue;
    checked++;
    if ((await print(tx, orgId, s.fromAt, s.upTo, s.prevSha256)).sha256 !== s.sha256) broken.push(s.seq);
  }
  return { seals: seals.length, checked, broken, last: seals.at(-1) ?? null };
}

/** The nightly pass for one group: read the seals again, then seal what is new. */
export async function sealGroup(db: Db, orgId: string, now = new Date()) {
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
  if (!org || org.sample) return { skipped: 'A sample group’s history is not sealed.' };
  const out = await inGroup(db, orgId, async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`seal:${orgId}`}))`);
    const seen = await verifySeals(tx, orgId, { all: now.getUTCDay() === 0 });
    const from = seen.last?.upTo ?? new Date(0);
    const to = new Date(now.getTime() - SETTLE_MS);
    if (to.getTime() <= from.getTime()) return { seals: seen.seals, checked: seen.checked, broken: seen.broken, sealed: 0 };
    const prev = seen.last?.sha256 ?? '';
    const p = await print(tx, orgId, from, to, prev);
    await tx.insert(auditSeals).values({ orgId, seq: (seen.last?.seq ?? 0) + 1, fromAt: from, upTo: to, counts: p.counts, sha256: p.sha256, prevSha256: prev });
    return { seals: seen.seals + 1, checked: seen.checked, broken: seen.broken, sealed: Object.values(p.counts).reduce((a, n) => a + n, 0) };
  });
  if (out.broken.length) {
    await notify(db, { orgId, kind: 'team.history', severity: 'warn', title: 'Part of your history no longer matches its seal', body: 'A past record in this group was changed or removed after it was locked. We are looking into it. Your newest export holds the seals to compare with.', dedupe: `seal:${out.broken[0]}` });
  }
  return { ok: !out.broken.length, ...out };
}
