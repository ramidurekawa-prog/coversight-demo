// Load test on real PostgreSQL, in one process (release record B9.4). Skipped unless LOAD_DB names an empty
// scratch database (it creates tables, people and groups there; never production or a preview branch).
//
//   LOAD_DB=postgres://user:pass@127.0.0.1:5432/scratch pnpm exec vitest run tests/release/load.test.ts
//   options: LOAD_SIZES=10,50,100  LOAD_USERS=50  LOAD_SECONDS=30  LOAD_THINK_MS=3000 (0 = no pause, a stress test)  LOAD_OUT=docs/release/evidence
//
// For each size it makes one group with that many locations (copies of the sample's three rooms, as a real group
// on its own data), signs in LOAD_USERS people as its owners, and has them all use it at once for LOAD_SECONDS
// through the real route handlers (sign-in check, group check, rate limit, the same reads and saves the pages
// make; scripts/release/load-plan.mjs). It also times what each browser does after the load: deriving every
// figure for the group. Judged by the limits in load-plan.mjs. What this leaves out: network, TLS, Vercel's cold
// starts and many server instances; scripts/release/load-test.mjs runs the same mix against staging for that.
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SEED } from '../../lib/data/seed.js';
import { deriveGroup } from '../../lib/data/model.js';
import { getAuth, resetAuth } from '../../server/auth';
import { setDb, type Db } from '../../server/db/client';
import { memberships, orgs, roomData, rooms, schema } from '../../server/db/schema';
import { loadDataset } from '../../server/dataset';
import { judge, pick, SIZES, table, THINK_MS, USERS } from '../../scripts/release/load-plan.mjs';

const url = process.env.LOAD_DB;
const sizes = (process.env.LOAD_SIZES ?? SIZES.join(',')).split(',').map(Number).filter((n) => n > 0);
const users = Number(process.env.LOAD_USERS ?? USERS);
const seconds = Number(process.env.LOAD_SECONDS ?? 30);
const out = process.env.LOAD_OUT ?? '/tmp/coversight-load';
// A person reads what a page shows before the next tap: a pause of 0 to 2x this between their requests (THINK_MS in load-plan.mjs).
const think = Number(process.env.LOAD_THINK_MS ?? THINK_MS);

type Json = Record<string, unknown>;

/** A real group (not the sample) with `n` locations, each a copy of one of the sample's rooms under its own id. */
async function bigGroup(db: Db, n: number, ownerIds: string[]) {
  const seed = SEED as unknown as Json & { rooms: Record<string, Json>; locs: Json[] };
  const { rooms: seedRooms, locs, ...meta } = seed;
  const [org] = await db.insert(orgs).values({ name: `Load test, ${n} locations`, sample: false, meta }).returning();
  await db.insert(memberships).values(ownerIds.map((userId) => ({ orgId: org!.id, userId, role: 'owner' as const, rooms: null })));
  const real = locs.filter((l) => l.id !== 'all');
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const from = real[i % real.length]!;
    const id = `loc-${String(i + 1).padStart(3, '0')}`;
    ids.push(id);
    await db.insert(rooms).values({ orgId: org!.id, id, position: i, loc: { ...from, id, name: `${from.name} ${i + 1}`, short: `${from.short} ${i + 1}` } });
    const data = seedRooms[String(from.id)]!;
    await db.insert(roomData).values(Object.entries(data).filter(([k]) => k !== 'id').map(([kind, d]) => ({ orgId: org!.id, roomId: id, kind, data: d as object })));
  }
  return { orgId: org!.id, ids };
}

describe.skipIf(!url)('load: many locations, many people at once', () => {
  let sql: ReturnType<typeof postgres>;
  let db: Db;
  const people: { userId: string; cookie: string }[] = [];
  const evidence: Json[] = [];

  beforeAll(async () => {
    // About four serverless instances' worth of connections (server/db/client.ts opens 3 each).
    sql = postgres(url!, { max: 12, prepare: false, onnotice: () => {} });
    db = drizzle(sql, { schema }) as unknown as Db;
    await migrate(db as never, { migrationsFolder: new URL('../../server/db/migrations', import.meta.url).pathname });
    setDb(db);
    resetAuth();
    for (let i = 0; i < users; i++) {
      const email = `load-${randomUUID().slice(0, 8)}@example.com`;
      const res = await getAuth().api.signUpEmail({ body: { email, password: 'correct horse battery staple', name: `Load ${i + 1}` }, asResponse: true });
      const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
      const body = (await res.json()) as { user: { id: string } };
      people.push({ userId: body.user.id, cookie });
    }
  }, 600_000);
  afterAll(async () => {
    mkdirSync(out, { recursive: true });
    const file = join(out, `load-local-${new Date().toISOString().slice(0, 10)}.json`);
    writeFileSync(file, JSON.stringify({ kind: 'load-local', ranAt: new Date().toISOString(), users, seconds, thinkMs: think, node: process.version, runs: evidence }, null, 2) + '\n');
    console.log(`Evidence: ${file}`);
    setDb(null);
    await sql?.end();
  });

  for (const n of sizes) {
    it(`${n} locations, ${users} people for ${seconds} s`, async () => {
      const { orgId, ids } = await bigGroup(db, n, people.map((p) => p.userId));
      const { GET: state } = await import('../../app/api/state/route');
      const { GET: forecast } = await import('../../app/api/forecast/route');
      const { POST: save } = await import('../../app/api/actions/route');
      const byOp: Record<string, { ms: number[]; errors: number }> = { state: { ms: [], errors: 0 }, forecast: { ms: [], errors: 0 }, 'forecast-first': { ms: [], errors: 0 }, save: { ms: [], errors: 0 } };
      // Each person works mostly at one location (a GM's own room), spread over the group.
      const home = new Map(people.map((p, i) => [p.cookie, ids[i % ids.length]!]));
      const forecastSeen = new Set<string>();
      const failures: string[] = [];
      const end = Date.now() + seconds * 1000;

      const one = async (p: { cookie: string }) => {
        const headers = { cookie: `${p.cookie}; cv-org=${orgId}`, 'x-cv-group': orgId, origin: 'http://localhost', 'content-type': 'application/json' };
        const room = Math.random() < 0.8 ? home.get(p.cookie)! : ids[Math.floor(Math.random() * ids.length)]!;
        let op = pick();
        // Not yet worked out on this server (no forecast for the room has come back yet): the full, first cost.
        if (op === 'forecast' && !forecastSeen.has(room)) op = 'forecast-first';
        const t = performance.now();
        let res: Response;
        if (op === 'state') res = await state(new Request('http://localhost/api/state', { headers }));
        else if (op === 'forecast' || op === 'forecast-first') res = await forecast(new Request(`http://localhost/api/forecast?room=${room}&days=14`, { headers }));
        else res = await save(new Request('http://localhost/api/actions', { method: 'POST', headers, body: JSON.stringify({ roomId: room, key: 'meeting.schedule', value: { day: 1 + Math.floor(Math.random() * 6), time: '09:00' } }) }));
        const ms = performance.now() - t;
        if (op === 'forecast-first' && res.ok) forecastSeen.add(room);
        // A refused save because someone saved the same key a moment earlier (409) is the app working, not a failure.
        if (res.ok || res.status === 409) byOp[op]!.ms.push(ms);
        else { byOp[op]!.errors++; if (failures.length < 5) failures.push(`${op} ${res.status} ${(await res.text()).slice(0, 160)}`); }
      };
      const pause = () => new Promise((r) => setTimeout(r, Math.random() * 2 * think));
      await Promise.all(people.map(async (p) => { await pause(); while (Date.now() < end) { await one(p).catch((e) => { failures.push(String(e).slice(0, 160)); }); await pause(); } }));

      // What each person's browser then does: every figure for the whole group, once.
      const loaded = await loadDataset(db, orgId);
      const t = performance.now();
      deriveGroup(loaded!.ds);
      const deriveMs = performance.now() - t;

      const result = judge(byOp);
      console.log(`${table(`${n} locations, ${users} people, ${seconds} s`, result)}\nBrowser: every figure for the group in ${Math.round(deriveMs)} ms.${failures.length ? `\nFirst failures: ${failures.join(' | ')}` : ''}`);
      evidence.push({ locations: n, users, seconds, result, deriveGroupMs: Math.round(deriveMs), failures });
      expect(failures, 'requests that failed').toEqual([]);
      expect(result.ok, table(`${n} locations`, result)).toBe(true);
    }, (seconds + 600) * 1000);
  }
});
