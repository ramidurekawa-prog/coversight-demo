// Upgrade and rollback check (release record B9.3 and B9.5, gate "Build and migrations").
//
// One file, run by two versions of the code against one real PostgreSQL, so it
// only uses functions both versions have. `scripts/release/upgrade-check.sh`
// copies it into a checkout of the released commit (main, which is what
// production runs) and drives three steps through RELEASE_STEP:
//
//   seed        the RELEASED code, on an empty database: its migrations, then a
//               signed-up person, the sample group, saved rows, a task and a
//               saved decision. It writes what it made to RELEASE_OUT.
//   upgrade     the NEW code: applies its migrations on top (what the next
//               production deploy does), checks no row was lost, that the old
//               group reads exactly like the same group made fresh by the new
//               code, and that the new code can save to it.
//   rollback    the RELEASED code again, now on the NEW schema: what an instant
//               rollback on Vercel serves until a forward fix. It must still read
//               the group and save to it. A migration that breaks this needs a
//               written rollback step in the PR (RUNBOOK "Rolling back").
//
// Skipped unless RELEASE_DB names a scratch database: it creates tables there.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { sql as raw } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { saveAction } from '../../server/actions';
import { loadDataset } from '../../server/dataset';
import { setDb, type Db } from '../../server/db/client';
import { schema, users } from '../../server/db/schema';
import { createSampleOrg } from '../../server/org';
import { commitChecked } from '../../server/page/inputs';
import { createTask } from '../../server/tasks';

const url = process.env.RELEASE_DB;
const step = process.env.RELEASE_STEP ?? 'seed';
const out = process.env.RELEASE_OUT ?? '/tmp/coversight-release';
const migrations = new URL('../../server/db/migrations', import.meta.url).pathname;

type Made = { orgId: string; userId: string; counts: Record<string, number>; step: string };

/** Every table in the public schema and its row count. */
async function counts(db: Db) {
  const tables = (await db.execute(raw`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`)) as unknown as { table_name: string }[];
  const n: Record<string, number> = {};
  for (const t of tables) {
    const [row] = (await db.execute(raw.raw(`select count(*)::int as n from "${t.table_name}"`))) as unknown as { n: number }[];
    n[t.table_name] = row!.n;
  }
  return n;
}

/** The dataset with what differs between two copies of one group taken out: ids, times, the group's own id. */
function shape(value: unknown, orgId: string): unknown {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return v === orgId || uuid.test(v) ? '<id>' : iso.test(v) ? '<time>' : v;
    if (v instanceof Date) return '<time>';
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !/^(id|at|createdAt|updatedAt|created_at|orgId|userId|by|version|entryId|attempt)$/.test(k)).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

/** The same saves, whichever code runs them. Only arguments both versions accept. */
async function work(db: Db, orgId: string, userId: string, tag: string) {
  const v = { orgId, userId, role: 'owner' as const, rooms: null };
  await commitChecked(db, v, { roomId: 'oakland', kind: 'invoices', rows: [{ item: 'Salmon fillet', vendor: 'Pacific Seafood', unit: 'lb', qty: 40, unit_price: 14.5, date: '2026-10-20' }], opts: { replace: true }, attempt: `release-${tag}-${randomUUID().slice(0, 8)}` });
  await createTask(db, v, { roomId: 'oakland', approvalId: `release-${tag}-${randomUUID().slice(0, 8)}`, title: 'Require a reason code', system: 'Toast', diff: [['Void after send', 'Server can void', 'Manager only']] });
  await saveAction(db, v, { roomId: 'oakland', key: 'meeting.schedule', value: { day: 4, time: '09:00' } });
}

async function person(db: Db) {
  const id = `release-${randomUUID()}`;
  await db.insert(users).values({ id, name: 'Release check', email: `${id}@example.com` });
  return id;
}

describe.skipIf(!url)(`upgrade and rollback: ${step}`, () => {
  let sql: ReturnType<typeof postgres>;
  let db: Db;

  beforeAll(async () => {
    sql = postgres(url!, { max: 4, onnotice: () => {} });
    db = drizzle(sql, { schema }) as unknown as Db;
    // seed: the released schema. upgrade: the new migrations on top of it. rollback: already the new schema, nothing to apply
    // (and the released code's migrator must not be asked to understand migrations it has never seen).
    if (step !== 'rollback') await migrate(db as never, { migrationsFolder: migrations });
    setDb(db);
    mkdirSync(out, { recursive: true });
  }, 180_000);
  afterAll(async () => { setDb(null); await sql?.end(); });

  if (step === 'seed') {
    it('the released code makes a group with saved rows, a task and a decision', async () => {
      const userId = await person(db);
      const { id: orgId } = await createSampleOrg(db, { ownerId: userId });
      await work(db, orgId, userId, 'seed');
      const made: Made = { orgId, userId, counts: await counts(db), step };
      expect(made.counts.orgs).toBeGreaterThan(0);
      writeFileSync(join(out, 'seed.json'), JSON.stringify(made, null, 2));
    }, 180_000);
  }

  if (step === 'upgrade') {
    it('no row is lost, the old group reads like a fresh one, and the new code saves to it', async () => {
      const seed = JSON.parse(readFileSync(join(out, 'seed.json'), 'utf8')) as Made;
      const after = await counts(db);
      for (const [table, n] of Object.entries(seed.counts)) expect(after[table], `rows in ${table} after the upgrade`).toBeGreaterThanOrEqual(n);

      const old = await loadDataset(db, seed.orgId);
      expect(old, 'the released group still loads').not.toBeNull();
      // The same group made by the new code, with the same saves: the upgraded one must read the same.
      const freshUser = await person(db);
      const { id: freshOrg } = await createSampleOrg(db, { ownerId: freshUser });
      await work(db, freshOrg, freshUser, 'fresh');
      const fresh = await loadDataset(db, freshOrg);
      expect(shape(old!.ds, seed.orgId)).toEqual(shape(fresh!.ds, freshOrg));

      await work(db, seed.orgId, seed.userId, 'upgrade');
      writeFileSync(join(out, 'upgrade.json'), JSON.stringify({ ...seed, counts: await counts(db), step }, null, 2));
    }, 300_000);
  }

  if (step === 'rollback') {
    it('the released code still reads and saves on the new schema', async () => {
      const seed = JSON.parse(readFileSync(join(out, 'seed.json'), 'utf8')) as Made;
      const up = JSON.parse(readFileSync(join(out, 'upgrade.json'), 'utf8')) as Made;
      const loaded = await loadDataset(db, seed.orgId);
      expect(loaded, 'the group loads under the released code').not.toBeNull();
      expect(Object.keys(loaded!.ds.rooms).length).toBeGreaterThan(0);
      await work(db, seed.orgId, seed.userId, 'rollback');
      const after = await counts(db);
      for (const [table, n] of Object.entries(up.counts)) expect(after[table], `rows in ${table} after the rollback`).toBeGreaterThanOrEqual(n);
    }, 300_000);
  }
});
