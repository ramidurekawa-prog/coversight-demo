#!/usr/bin/env node
// Simulated users: hundreds of restaurant people using Coversight in a real
// browser, then a ranked findings report.
//
//   node scripts/sim-users/run.mjs                      full run (every persona x task x device, 3 repeats)
//   node scripts/sim-users/run.mjs --quick              one pass, fewer people (about 2 minutes)
//   node scripts/sim-users/run.mjs --serve              build is already there: start it on a free port, no database
//   node scripts/sim-users/run.mjs --base http://localhost:3000
//   node scripts/sim-users/run.mjs --persona owner-tired-phone --task guests-tonight
//   node scripts/sim-users/run.mjs --judge              screenshot judge with claude-opus-5-5 (needs ANTHROPIC_API_KEY)
//   node scripts/sim-users/run.mjs --llm-nav            the model chooses each press too (slow, costs more)
//   node scripts/sim-users/run.mjs --report-only        rebuild the report from the last results
//
// Results go to sim-results/<stamp>/ (ignored by git): sessions.jsonl,
// pages.json, judgments.json, findings.json, report.md, report.html, screens/.
//
// Safety: only a local app is ever driven (localhost / 127.0.0.1). With no
// DATABASE_URL the app is the browser-only demo, so nothing is written
// anywhere but the throwaway browser profile. Never point this at the live
// site or a preview link: those share the production database.

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PERSONAS, DEVICES } from './personas.mjs';
import { TASKS } from './tasks.mjs';
import { runSession } from './session.mjs';
import { judgeAll, llmNavigator } from './judge.mjs';
import { buildReport } from './report.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function args(argv) {
  const a = { repeats: 3, workers: 4, judgeMax: 40 };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = () => argv[++i];
    if (k === '--base') a.base = v();
    else if (k === '--serve') a.serve = true;
    else if (k === '--quick') { a.quick = true; a.repeats = 1; }
    else if (k === '--repeats') a.repeats = Number(v());
    else if (k === '--workers') a.workers = Number(v());
    else if (k === '--persona') a.persona = v();
    else if (k === '--task') a.task = v();
    else if (k === '--device') a.device = v();
    else if (k === '--seed') a.seed = Number(v());
    else if (k === '--judge') a.judge = true;
    else if (k === '--judge-max') a.judgeMax = Number(v());
    else if (k === '--llm-nav') a.llmNav = true;
    else if (k === '--out') a.out = v();
    else if (k === '--report-only') a.reportOnly = true;
    else if (k === '--help' || k === '-h') a.help = true;
    else throw new Error(`Unknown option ${k}`);
  }
  return a;
}

/** Playwright from the project, or from the machine's global install (NODE_PATH), so the repo needs no new dependency. */
function loadPlaywright() {
  const req = createRequire(join(ROOT, 'package.json'));
  for (const p of ['playwright', ...(process.env.NODE_PATH || '').split(':').filter(Boolean).map((d) => join(d, 'playwright'))]) {
    try { return req(p); } catch { /* next */ }
  }
  throw new Error('Playwright not found. Install it globally (npm i -g playwright && npx playwright install chromium) and set NODE_PATH=$(npm root -g).');
}

function assertLocal(base) {
  const u = new URL(base);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) {
    throw new Error(`Refusing to drive ${u.hostname}: simulated users only run against a local build (the live site and preview links share the production database).`);
  }
}

async function serve(port) {
  if (!existsSync(join(ROOT, '.next', 'BUILD_ID'))) throw new Error('No build found. Run `pnpm build` first (with no DATABASE_URL).');
  const env = { ...process.env, PORT: String(port) };
  delete env.DATABASE_URL; // the browser-only demo: no accounts, nothing stored server-side
  const child = spawn(process.execPath, [join(ROOT, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port)], { cwd: ROOT, env, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { const res = await fetch(base + '/today'); if (res.ok) return { base, child }; } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  child.kill();
  throw new Error('The app did not start.');
}

/** Every session in the run: persona x task they would do x device, with repeats moving across the persona's devices. */
export function plan(a) {
  const out = [];
  let seed = a.seed || 1;
  let personas = PERSONAS.filter((p) => !a.persona || p.id === a.persona);
  if (a.quick && !a.persona) personas = personas.filter((p) => ['owner-tired-phone', 'owner-busy', 'gm-preshift-phone', 'accountant-close'].includes(p.id));
  for (let rep = 0; rep < a.repeats; rep++) {
    for (const p of personas) {
      const devices = [p.device, ...(p.alsoOn || [])];
      const device = a.device || devices[rep % devices.length];
      if (!DEVICES[device]) throw new Error(`Unknown device ${device}`);
      for (const t of TASKS) {
        if (a.task && t.id !== a.task) continue;
        if (!t.roles.includes(p.role)) continue;
        out.push({ persona: p, task: t, device, seed: seed++ });
      }
    }
  }
  return out;
}

async function main() {
  const a = args(process.argv);
  if (a.help) { console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 25).join('\n')); return; }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const root = join(ROOT, 'sim-results');
  if (a.reportOnly) {
    const last = a.out || join(root, readdirSync(root).filter((d) => !d.startsWith('.')).sort().pop());
    const r = buildReport(last);
    console.log(`Report: ${join(last, 'report.html')} (${r.findings.length} findings)`);
    return;
  }
  const out = a.out || join(root, stamp);
  mkdirSync(out, { recursive: true });

  let server = null;
  let base = a.base || 'http://localhost:3000';
  if (a.serve) { server = await serve(3300 + Math.floor(Math.random() * 500)); base = server.base; }
  assertLocal(base);

  const { chromium } = loadPlaywright();
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const sessions = plan(a);
  const audits = new Map();
  const navigator = a.llmNav ? llmNavigator() : null;
  console.log(`${sessions.length} sessions, ${a.workers} at a time, against ${base}${navigator ? ' (model picks each press)' : ''}`);
  const started = Date.now();
  let done = 0;
  const queue = [...sessions];
  const results = [];
  const work = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const r = await runSession({ browser, base, ...s, out, audits, navigator });
      results.push(r);
      appendFileSync(join(out, 'sessions.jsonl'), JSON.stringify(r) + '\n');
      done++;
      if (done % 10 === 0 || done === sessions.length) {
        const ok = results.filter((x) => x.success).length;
        console.log(`  ${done}/${sessions.length}  ${Math.round((ok / results.length) * 100)}% done the task  ${Math.round((Date.now() - started) / 1000)}s`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, a.workers) }, work));
  await browser.close();
  if (server) server.child.kill();

  const pages = [...audits.values()].filter((x) => !x.pending);
  writeFileSync(join(out, 'pages.json'), JSON.stringify(pages, null, 1));
  writeFileSync(join(out, 'run.json'), JSON.stringify({ stamp, base: base.replace(/\/\/.*@/, '//'), sessions: sessions.length, workers: a.workers, repeats: a.repeats, llmNav: !!a.llmNav, seconds: Math.round((Date.now() - started) / 1000) }, null, 1));

  await judgeAll({ out, pages, results, enabled: !!a.judge, max: a.judgeMax });
  const rep = buildReport(out);
  console.log(`\nReport: ${join(out, 'report.html')}\n${rep.findings.length} findings; top 5:`);
  for (const f of rep.findings.slice(0, 5)) console.log(`  [${f.severityLabel}] ${f.title}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message || e); process.exit(1); });
}
