#!/usr/bin/env node
// Load test against a deployed site over HTTP (release record B9.4): the same mix and limits as the in-process run
// (scripts/release/load-plan.mjs, tests/release/load.test.ts), with what that run leaves out: the network, TLS,
// Vercel's cold starts and its many server instances.
//
// STAGING ONLY. It signs in as real people and saves decisions. Never point it at production while a restaurant
// is on it, and never at a preview link (a preview branch is a copy of production's data).
//
//   node scripts/release/load-test.mjs --url https://staging.example.com --cookies cookies.txt [--users 50] [--seconds 600] [--think 3000] [--out docs/release/evidence]
//
// cookies.txt: one signed-in session per line, as the browser sends it (the `better-auth.session_token=...` or
// `__Secure-better-auth.session_token=...` cookie: browser dev tools > Application > Cookies, after signing in as a
// test owner on staging). Each line should be a different person in the group under test; lines are reused when
// --users is larger. Every person is put on the group their session has open (GET /api/state names it).
// The 60-minute hold is --seconds 3600; the 4-hour soak is --seconds 14400.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

import { judge, pick, table, THINK_MS, USERS } from './load-plan.mjs';

export function parseArgs(argv) {
  const a = { url: null, cookies: null, users: USERS, seconds: 300, think: THINK_MS, out: 'docs/release/evidence' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[++i];
    if (k === '--url') a.url = v.replace(/\/+$/, '');
    else if (k === '--cookies') a.cookies = v;
    else if (k === '--users') a.users = Number(v);
    else if (k === '--seconds') a.seconds = Number(v);
    else if (k === '--think') a.think = Number(v);
    else if (k === '--out') a.out = v;
    else throw new Error(`Unknown option ${k}`);
  }
  if (!a.url || !a.cookies) throw new Error('Pass --url and --cookies.');
  if (/\/\/coversight-demo\.vercel\.app|-git-/.test(a.url) && !process.env.LOAD_I_MEAN_IT) throw new Error('That looks like production or a preview link. Use staging (or set LOAD_I_MEAN_IT=1 if this really is staging).');
  return a;
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const lines = readFileSync(a.cookies, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new Error('No sessions in the cookies file.');
  // Who each session is and what it has open.
  const sessions = [];
  for (const cookie of lines) {
    const res = await fetch(`${a.url}/api/state`, { headers: { cookie } });
    if (!res.ok) throw new Error(`A session in the cookies file was refused (${res.status}). Sign in again and copy it.`);
    const s = await res.json();
    sessions.push({ cookie, orgId: s.org.id, rooms: Object.keys(s.base.rooms) });
  }
  const people = Array.from({ length: a.users }, (_, i) => ({ ...sessions[i % sessions.length], home: null }));
  people.forEach((p, i) => { p.home = p.rooms[i % p.rooms.length]; });
  const byOp = { state: { ms: [], errors: 0 }, forecast: { ms: [], errors: 0 }, 'forecast-first': { ms: [], errors: 0 }, save: { ms: [], errors: 0 } };
  const seen = new Set();
  const failures = [];
  const end = Date.now() + a.seconds * 1000;
  const pause = () => new Promise((r) => setTimeout(r, Math.random() * 2 * a.think));

  const one = async (p) => {
    const headers = { cookie: p.cookie, 'x-cv-group': p.orgId, origin: a.url, 'content-type': 'application/json' };
    const room = Math.random() < 0.8 ? p.home : p.rooms[Math.floor(Math.random() * p.rooms.length)];
    let op = pick();
    if (op === 'forecast' && !seen.has(room)) op = 'forecast-first';
    const t = performance.now();
    let res;
    try {
      if (op === 'state') res = await fetch(`${a.url}/api/state`, { headers, signal: AbortSignal.timeout(60_000) });
      else if (op.startsWith('forecast')) res = await fetch(`${a.url}/api/forecast?room=${encodeURIComponent(room)}&days=14`, { headers, signal: AbortSignal.timeout(60_000) });
      else res = await fetch(`${a.url}/api/actions`, { method: 'POST', headers, body: JSON.stringify({ roomId: room, key: 'meeting.schedule', value: { day: 1 + Math.floor(Math.random() * 6), time: '09:00' } }), signal: AbortSignal.timeout(60_000) });
      await res.arrayBuffer();
    } catch (e) {
      byOp[op].errors++;
      if (failures.length < 10) failures.push(`${op}: ${e.name === 'TimeoutError' ? 'no answer in 60 s' : e.message}`);
      return;
    }
    const ms = performance.now() - t;
    if (op === 'forecast-first' && res.ok) seen.add(room);
    if (res.ok || res.status === 409) byOp[op].ms.push(ms);
    else { byOp[op].errors++; if (failures.length < 10) failures.push(`${op}: ${res.status}`); }
  };

  console.log(`${a.users} people on ${a.url} for ${a.seconds} s (pause ${a.think} ms on average) ...`);
  await Promise.all(people.map(async (p) => { await pause(); while (Date.now() < end) { await one(p); await pause(); } }));
  const result = judge(byOp);
  const label = `${a.users} people, ${a.seconds} s, ${sessions[0].rooms.length} locations`;
  console.log(table(label, result));
  if (failures.length) console.log(`First failures: ${failures.join(' | ')}`);
  mkdirSync(a.out, { recursive: true });
  const file = join(a.out, `load-http-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify({ kind: 'load-http', ranAt: new Date().toISOString(), url: a.url, users: a.users, seconds: a.seconds, thinkMs: a.think, locations: sessions[0].rooms.length, result, failures }, null, 2) + '\n');
  console.log(`Evidence: ${file}`);
  if (!result.ok) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exit(1); });
