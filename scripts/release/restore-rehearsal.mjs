#!/usr/bin/env node
// Restore rehearsal (release record B9.5, RUNBOOK "Restoring from a backup").
//
// Makes a Neon branch of the production database as it was at a past moment, opens it, checks it is a
// whole Coversight database (migrations, every table, rows from before that moment), times how long it
// took, writes the evidence and deletes the branch. Production is only ever read: nothing is restored
// over it. A real restore is the runbook's job and needs Ramidu's go-ahead.
//
//   NEON_API_KEY=... NEON_PROJECT_ID=... node scripts/release/restore-rehearsal.mjs [--at 2026-12-19T18:00:00Z | --ago 60] [--keep] [--out docs/release/evidence]
//
// NEON_API_KEY: Neon console > Account settings > API keys (a personal key; never commit it).
// NEON_PROJECT_ID: Neon console > the "coversight" project > Settings > Project ID.
// --ago N: minutes back (default 60). The free plan keeps 6 hours of history; Launch keeps 7 days.
// Without the two variables it prints what it would do and exits 0 (a dry run).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const API = 'https://console.neon.tech/api/v2';

export function parseArgs(argv) {
  const a = { ago: 60, at: null, keep: false, out: 'docs/release/evidence', database: null, role: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--keep') a.keep = true;
    else if (k === '--ago') a.ago = Number(argv[++i]);
    else if (k === '--at') a.at = argv[++i];
    else if (k === '--out') a.out = argv[++i];
    else if (k === '--database') a.database = argv[++i];
    else if (k === '--role') a.role = argv[++i];
    else throw new Error(`Unknown option ${k}`);
  }
  if (!a.at && !(a.ago > 0)) throw new Error('--ago must be a number of minutes above 0');
  return a;
}

/** The moment to restore to, as RFC 3339. */
export function restorePoint(args, now = new Date()) {
  const t = args.at ? new Date(args.at) : new Date(now.getTime() - args.ago * 60_000);
  if (Number.isNaN(t.getTime())) throw new Error(`Not a time: ${args.at}`);
  if (t >= now) throw new Error('The restore point must be in the past.');
  return t.toISOString();
}

/** A small Neon API client. `http` is fetch, swapped in tests. */
export function neon({ key, project, http = fetch }) {
  const call = async (method, path, body) => {
    const res = await http(`${API}/projects/${project}${path}`, { method, headers: { authorization: `Bearer ${key}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    if (!res.ok) throw new Error(`Neon ${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : {};
  };
  return {
    branches: () => call('GET', '/branches').then((b) => b.branches ?? []),
    databases: (branch) => call('GET', `/branches/${branch}/databases`).then((b) => b.databases ?? []),
    create: (body) => call('POST', '/branches', body),
    operation: (id) => call('GET', `/operations/${id}`).then((b) => b.operation),
    uri: (branch, database, role) => call('GET', `/connection_uri?branch_id=${encodeURIComponent(branch)}&database_name=${encodeURIComponent(database)}&role_name=${encodeURIComponent(role)}&pooled=false`).then((b) => b.uri),
    remove: (branch) => call('DELETE', `/branches/${branch}`),
  };
}

/** Wait for every operation to finish. */
export async function settle(api, ops, { wait = (ms) => new Promise((r) => setTimeout(r, ms)), limitMs = 10 * 60_000, now = () => Date.now() } = {}) {
  const start = now();
  for (const op of ops ?? []) {
    let o = op;
    while (o.status !== 'finished') {
      if (['failed', 'error', 'cancelled'].includes(o.status)) throw new Error(`Neon operation ${o.action} ${o.status}`);
      if (now() - start > limitMs) throw new Error(`Neon operation ${o.action} still ${o.status} after ${Math.round(limitMs / 60000)} minutes`);
      await wait(2000);
      o = await api.operation(o.id);
    }
  }
}

/** What a database holds: the migration count, each table's rows, and the newest row time in tables that have one. */
export async function inventory(sql) {
  const [m] = await sql`select count(*)::int as n from drizzle.__drizzle_migrations`.catch(() => [{ n: null }]);
  const tables = await sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`;
  const rows = {};
  for (const { table_name: t } of tables) rows[t] = (await sql.unsafe(`select count(*)::int as n from "${t}"`))[0].n;
  const newest = {};
  for (const t of ['inputs', 'actions', 'audit_log', 'tasks']) {
    if (!(t in rows)) continue;
    const col = t === 'actions' || t === 'audit_log' ? 'at' : 'created_at';
    const [r] = await sql.unsafe(`select max("${col}") as at from "${t}"`).catch(() => [{ at: null }]);
    newest[t] = r?.at ? new Date(r.at).toISOString() : null;
  }
  return { migrations: m?.n ?? null, rows, newest };
}

/**
 * The checks a restored copy must pass against production as it is now.
 * @returns {{ name: string, ok: boolean, detail: string }[]}
 */
export function judge(restored, live, point) {
  const out = [];
  out.push({ name: 'Same migrations as production', ok: restored.migrations != null && restored.migrations === live.migrations, detail: `${restored.migrations} restored, ${live.migrations} live` });
  const missing = Object.keys(live.rows).filter((t) => !(t in restored.rows));
  out.push({ name: 'Every table is there', ok: missing.length === 0, detail: missing.length ? `missing: ${missing.join(', ')}` : `${Object.keys(restored.rows).length} tables` });
  const grew = Object.entries(restored.rows).filter(([t, n]) => live.rows[t] != null && n > live.rows[t] && !['sessions', 'verifications', 'job_queue', 'job_runs', 'rate_limits'].includes(t));
  out.push({ name: 'No table holds more than production now (except ones that are trimmed)', ok: grew.length === 0, detail: grew.length ? grew.map(([t, n]) => `${t} ${n} > ${live.rows[t]}`).join(', ') : 'ok' });
  const late = Object.entries(restored.newest).filter(([, at]) => at && at > point);
  out.push({ name: 'Nothing newer than the restore point', ok: late.length === 0, detail: late.length ? late.map(([t, at]) => `${t} ${at}`).join(', ') : `all at or before ${point}` });
  const total = Object.values(restored.rows).reduce((s, n) => s + n, 0);
  out.push({ name: 'The copy has data', ok: total > 0 && (restored.rows.orgs ?? 0) > 0, detail: `${total} rows, ${restored.rows.orgs ?? 0} groups` });
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const point = restorePoint(args);
  const key = process.env.NEON_API_KEY;
  const project = process.env.NEON_PROJECT_ID;
  const name = `restore-rehearsal-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}`;
  if (!key || !project) {
    console.log(`Dry run (set NEON_API_KEY and NEON_PROJECT_ID to run it):\n  1. branch "${name}" from production as it was at ${point}, read-only\n  2. open it, count migrations and rows, compare with production now\n  3. write the evidence to ${args.out}\n  4. ${args.keep ? 'keep' : 'delete'} the branch`);
    return;
  }
  const { default: postgres } = await import('postgres');
  const api = neon({ key, project });
  const started = Date.now();
  const branches = await api.branches();
  const prod = branches.find((b) => b.default) ?? branches.find((b) => b.primary);
  if (!prod) throw new Error('No default branch found in that Neon project.');
  const dbs = await api.databases(prod.id);
  const database = args.database ?? dbs[0]?.name;
  const role = args.role ?? dbs.find((d) => d.name === database)?.owner_name;
  if (!database || !role) throw new Error('Could not tell which database and role to open; pass --database and --role.');
  console.log(`Branching "${prod.name}" as it was at ${point} ...`);
  const made = await api.create({ branch: { name, parent_id: prod.id, parent_timestamp: point }, endpoints: [{ type: 'read_only' }] });
  const branchId = made.branch.id;
  const evidence = { kind: 'restore-rehearsal', ranAt: new Date().toISOString(), point, project, from: prod.name, branch: name, checks: [], timings: {} };
  try {
    await settle(api, made.operations);
    const restoredUri = await api.uri(branchId, database, role);
    evidence.timings.readySeconds = Math.round((Date.now() - started) / 1000);
    const restored = postgres(restoredUri, { max: 1, ssl: 'require', onnotice: () => {} });
    const live = postgres(await api.uri(prod.id, database, role), { max: 1, ssl: 'require', onnotice: () => {} });
    try {
      // Read only, both sides.
      await live`set default_transaction_read_only = on`;
      const [r, l] = [await inventory(restored), await inventory(live)];
      evidence.timings.checkedSeconds = Math.round((Date.now() - started) / 1000);
      evidence.restored = r;
      evidence.live = { migrations: l.migrations, rows: l.rows };
      evidence.checks = judge(r, l, point);
    } finally {
      await restored.end();
      await live.end();
    }
  } finally {
    if (!args.keep) { await api.remove(branchId).catch((e) => console.error(`Could not delete branch ${name}: ${e.message}. Delete it in the Neon console.`)); evidence.deleted = true; }
  }
  evidence.passed = evidence.checks.length > 0 && evidence.checks.every((c) => c.ok);
  mkdirSync(args.out, { recursive: true });
  const file = join(args.out, `${name}.json`);
  writeFileSync(file, JSON.stringify(evidence, null, 2) + '\n');
  for (const c of evidence.checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}: ${c.detail}`);
  console.log(`${evidence.passed ? 'Restore rehearsal passed' : 'Restore rehearsal FAILED'} in ${evidence.timings.checkedSeconds ?? '?'} s (copy ready in ${evidence.timings.readySeconds ?? '?'} s). Evidence: ${file}`);
  if (!evidence.passed) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
