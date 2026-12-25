#!/usr/bin/env node
// The 11 release gates, run and recorded (RELEASE_RECORD section 6; definitions in docs/release/gates.json).
//
//   node scripts/release/gates.mjs [--commit <sha>] [--url https://staging...] [--out docs/release/evidence] [--offline]
//
// --commit: the tested commit (default HEAD). GitHub checks are read for it with `gh api` (or GITHUB_TOKEN).
// --url: the deployed environment the gates are for (staging). Without it, live checks are recorded as not run,
//        so no gate that needs them can pass: a pass always names its environment.
// --offline: skip GitHub (the ci checks are recorded as not run).
// Writes docs/release/evidence/gates-<sha>.json and prints a table. Exit 0 only when all 11 pass. Read-only:
// the live checks are GETs and unauthenticated requests that must be refused.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = new URL('../../', import.meta.url).pathname;
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

export function parseArgs(argv) {
  const a = { commit: null, url: null, out: 'docs/release/evidence', offline: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--offline') a.offline = true;
    else if (k === '--commit') a.commit = argv[++i];
    else if (k === '--url') a.url = argv[++i].replace(/\/+$/, '');
    else if (k === '--out') a.out = argv[++i];
    else throw new Error(`Unknown option ${k}`);
  }
  return a;
}

/** Backlog items and whether each is ticked, from RELEASE_RECORD section 5. */
export function backlogState(record) {
  const state = {};
  for (const m of record.matchAll(/^\s*- \[([ x])\] (?:\*\*)?(B\d+\.\d+[a-z0-9]*)/gm)) state[m[2]] = m[1] === 'x';
  return state;
}

/** Every live probe: name -> async (url, http) => null when it passes, else why not. */
export const LIVE = {
  async health(url, http) {
    const r = await http(`${url}/api/health`);
    const b = await r.json().catch(() => null);
    return r.ok && b?.ok && b?.database === 'ok' ? null : `health answered ${r.status} ${JSON.stringify(b)}`;
  },
  async 'schema-current'(url, http) {
    const b = await (await http(`${url}/api/health`)).json().catch(() => null);
    return b?.schema === 'current' ? null : `schema is ${b?.schema ?? 'not reported'}`;
  },
  async 'routes-refuse-without-session'(url, http) {
    const routes = JSON.parse(read('docs/release/routes.json')).routes ?? [];
    const gets = routes.filter((r) => r.auth === 'session' && r.method === 'GET' && !r.route.includes('['));
    const leaks = [];
    for (const r of gets) {
      const res = await http(`${url}${r.route}`, { redirect: 'manual' });
      if (res.status !== 401) leaks.push(`${r.route} ${res.status}`);
    }
    return leaks.length ? `answered without a session: ${leaks.slice(0, 5).join(', ')}` : null;
  },
  async 'security-headers'(url, http) {
    const res = await http(`${url}/login`);
    const want = ['strict-transport-security', 'x-content-type-options', 'content-security-policy', 'referrer-policy'];
    const missing = want.filter((h) => !res.headers.get(h));
    return missing.length ? `missing ${missing.join(', ')}` : null;
  },
  async 'login-loads'(url, http) {
    const res = await http(`${url}/login`);
    return res.status === 200 ? null : `sign-in page answered ${res.status}`;
  },
};

/** The newest evidence file of a kind that passed, if it is recent enough. */
export function evidenceFor(dir, kind, maxAgeDays, now = Date.now()) {
  if (!existsSync(dir)) return { ok: false, why: `no ${kind} evidence yet` };
  const files = readdirSync(dir).filter((f) => f.startsWith(kind) && f.endsWith('.json')).sort().reverse();
  for (const f of files) {
    const e = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    const passed = e.passed ?? e.result?.ok;
    const age = (now - Date.parse(e.ranAt)) / 864e5;
    if (passed && age <= maxAgeDays) return { ok: true, why: `${f} (${Math.floor(age)} days old)` };
  }
  return { ok: false, why: files.length ? `no passing ${kind} in the last ${maxAgeDays} days (newest: ${files[0]})` : `no ${kind} evidence yet` };
}

function checksFor(commit, offline) {
  if (offline) return null;
  try {
    const repo = process.env.GITHUB_REPOSITORY ?? 'ramidurekawa-prog/coversight-demo';
    const out = execFileSync('gh', ['api', `repos/${repo}/commits/${commit}/check-runs?per_page=100`, '--jq', '[.check_runs[] | {name, conclusion, status}]'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return JSON.parse(out);
  } catch { return null; }
}

/**
 * Judge every gate. Pure apart from `live` (which calls the site): everything else is passed in.
 * @returns {Promise<{ id: string, name: string, pass: boolean, checks: { what: string, ok: boolean | null, why: string }[] }[]>}
 */
export async function judgeGates({ defs, record, checks, url, http = fetch, evidenceDir, pages, signoffs, commit, files = (p) => existsSync(join(ROOT, p)), now = Date.now() }) {
  const backlog = backlogState(record);
  const liveCache = {};
  const out = [];
  for (const g of defs.gates) {
    const c = [];
    for (const name of g.ci ?? []) {
      const runs = checks?.filter((r) => r.name === name) ?? null;
      if (!checks) c.push({ what: `GitHub check "${name}"`, ok: null, why: 'not read (offline or no access)' });
      else if (!runs.length) c.push({ what: `GitHub check "${name}"`, ok: false, why: 'did not run on this commit' });
      else c.push({ what: `GitHub check "${name}"`, ok: runs.every((r) => r.conclusion === 'success'), why: runs.map((r) => r.conclusion ?? r.status).join(', ') });
    }
    for (const id of g.backlog ?? []) c.push({ what: `Backlog ${id}`, ok: backlog[id] === true, why: backlog[id] == null ? 'not in the record' : backlog[id] ? 'ticked' : 'open' });
    for (const name of g.live ?? []) {
      if (!url) { c.push({ what: `Live: ${name}`, ok: null, why: 'no --url given' }); continue; }
      liveCache[name] ??= await LIVE[name](url, http).catch((e) => `could not check: ${e.message}`);
      c.push({ what: `Live: ${name}`, ok: liveCache[name] === null, why: liveCache[name] ?? 'ok' });
    }
    for (const e of g.evidence ?? []) { const r = evidenceFor(evidenceDir, e.kind, e.maxAgeDays, now); c.push({ what: `Evidence: ${e.kind}`, ok: r.ok, why: r.why }); }
    for (const f of g.files ?? []) c.push({ what: `File ${f}`, ok: files(f), why: files(f) ? 'present' : 'missing' });
    if (g.pages) {
      const below = pages.filter((p) => (p.acceptance?.score ?? 0) < g.pages);
      c.push({ what: `Every page scores ${g.pages}`, ok: below.length === 0, why: below.length ? `${pages.length - below.length} of ${pages.length} at ${g.pages}` : 'all pages' });
    }
    for (const s of g.signoff ?? []) {
      const by = signoffs.find((x) => x.gate === g.id && x.what === s && x.commit && commit.startsWith(x.commit));
      c.push({ what: `Sign-off: ${s}`, ok: !!by, why: by ? `${by.by}, ${by.date}` : 'not signed off for this commit' });
    }
    out.push({ id: g.id, name: g.name, pass: c.length > 0 && c.every((x) => x.ok === true), checks: c });
  }
  return out;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const commit = a.commit ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const defs = JSON.parse(read('docs/release/gates.json'));
  const gates = await judgeGates({
    defs, commit, url: a.url,
    record: read('docs/release/RELEASE_RECORD.md'),
    checks: checksFor(commit, a.offline),
    evidenceDir: resolve(ROOT, a.out),
    pages: JSON.parse(read('docs/release/pages.json')).pages,
    signoffs: defs.signoffs ?? [],
  });
  const passed = gates.filter((g) => g.pass).length;
  console.log(`Release gates for ${commit.slice(0, 7)}${a.url ? ` on ${a.url}` : ' (no environment given)'}: ${passed} of ${gates.length} pass\n`);
  console.log('| Gate | Result | Open |\n|---|---|---|');
  for (const g of gates) {
    const open = g.checks.filter((c) => c.ok !== true);
    console.log(`| ${g.name} | ${g.pass ? 'Pass' : 'Fail'} | ${open.length ? open.map((c) => `${c.what}: ${c.why}`).join('; ') : ''} |`);
  }
  mkdirSync(resolve(ROOT, a.out), { recursive: true });
  const file = resolve(ROOT, a.out, `gates-${commit.slice(0, 12)}.json`);
  writeFileSync(file, JSON.stringify({ kind: 'gates', ranAt: new Date().toISOString(), commit, url: a.url, passed, of: gates.length, gates }, null, 2) + '\n');
  console.log(`\nEvidence: ${file}`);
  if (passed !== gates.length) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
