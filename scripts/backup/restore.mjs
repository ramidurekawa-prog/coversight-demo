#!/usr/bin/env node
// Put a nightly copy back (docs/release/RUNBOOK.md, "The nightly copy").
//
//   node scripts/backup/restore.mjs --list
//   DATABASE_URL=... node scripts/backup/restore.mjs --all [--day 2026-12-20]
//   DATABASE_URL=... node scripts/backup/restore.mjs --group <id> [--day ...] [--replace]
//   DATABASE_URL=... node scripts/backup/restore.mjs --practice            (changes nothing)
//
// --all fills a migrated database that has no people in it, and refuses any other. --group puts one group back; when
// the group is still there it refuses unless --replace is given and the group's name is typed. Everything happens in
// one transaction per run: if a table does not match the copy row for row, nothing is kept.
import { createInterface } from 'node:readline/promises';
import postgres from 'postgres';

import { copiedGroups, manifests, PLATFORM, practice, readManifest, restoreSet } from '../../server/backup-core.js';
import { backupMissing, lockWith, s3Store } from '../../server/backup-store.js';

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const value = (n) => { const i = args.indexOf(`--${n}`); return i < 0 ? null : args[i + 1] ?? null; };
const stop = (why) => { console.error(why); process.exit(1); };

const missing = backupMissing();
if (missing.length) stop(`Set ${missing.join(', ')} first.`);
const env = process.env;
const store = s3Store({ endpoint: env.BACKUP_S3_ENDPOINT, bucket: env.BACKUP_S3_BUCKET, keyId: env.BACKUP_S3_KEY_ID, secret: env.BACKUP_S3_SECRET, region: env.BACKUP_S3_REGION || 'auto' });
const lock = lockWith(env.BACKUP_KEY);
const asked = value('day');

process.on('uncaughtException', (e) => stop(e.message));
if (flag('list')) {
  for (const set of [PLATFORM, ...(await copiedGroups(store))]) {
    const days = await manifests(store, set);
    const m = days.length ? await readManifest(store, lock, set, days.at(-1)) : null;
    console.log(`${set}\n  copies: ${days.join(', ') || 'none'}\n  newest: ${m ? `${m.tables.reduce((n, t) => n + t.rows, 0)} rows in ${m.tables.length} tables` : 'none'}`);
  }
  process.exit(0);
}
if (!env.DATABASE_URL) stop('Set DATABASE_URL to the database to fill.');
const group = value('group');
if (!flag('all') && !group && !flag('practice')) stop('Say --list, --practice, --all or --group <id>.');

/** The newest copy on or before the day asked for. */
const dayFor = async (set) => {
  const day = (await manifests(store, set)).filter((d) => !asked || d <= asked).at(-1);
  if (!day) stop(`There is no copy of ${set}${asked ? ` from ${asked} or before` : ''}.`);
  return day;
};
const db = postgres(env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const began = Date.now();
const UNDO = Symbol('undo');
const show = (set, r) => console.log(`${set}: copy of ${r.day}, ${r.rows} rows in ${r.tables} tables${r.left && Object.keys(r.left).length ? `; left off (their account is gone, or already there): ${JSON.stringify(r.left)}` : ''}`);
const mustMatch = (set, r) => { if (r.wrong.length) throw new Error(`${set}: these tables did not match the copy: ${r.wrong.join(', ')}. Nothing was kept.`); };

try {
  await db.begin(async (tx) => {
    const q = (text, params = []) => tx.unsafe(text, params);
    if (flag('practice')) {
      for (const set of group ? [group] : [PLATFORM, ...(await copiedGroups(store))]) { const r = await practice(q, store, lock, set, await dayFor(set)); mustMatch(set, r); show(set, r); }
      throw UNDO;
    }
    if (flag('all')) {
      const [{ n }] = await q('select count(*)::int as n from users');
      if (n) throw new Error(`This database already has ${n} people in it. --all only fills an empty one.`);
      const p = await restoreSet(q, store, lock, PLATFORM, await dayFor(PLATFORM));
      show(PLATFORM, p);
      const here = new Set((await q('select id::text as id from orgs')).map((o) => o.id));
      // A group deleted since its last copy is not in the platform's list, and stays deleted.
      for (const g of (await copiedGroups(store)).filter((x) => here.has(x))) { const r = await restoreSet(q, store, lock, g, await dayFor(g)); mustMatch(g, r); show(g, r); }
      return;
    }
    const [org] = await q('select name from orgs where id = $1::uuid', [group]);
    if (org) {
      if (!flag('replace')) throw new Error(`"${org.name}" is still in this database. --replace rewinds it to the copy; everything it wrote since is lost.`);
      const day = await dayFor(group);
      const ask = createInterface({ input: process.stdin, output: process.stdout });
      const typed = await ask.question(`Type the group's name to rewind it to the copy of ${day}: `);
      ask.close();
      if (typed.trim() !== org.name) throw new Error('That is not its name. Nothing was changed.');
      await q('delete from orgs where id = $1::uuid', [group]);
    }
    const r = await restoreSet(q, store, lock, group, await dayFor(group));
    mustMatch(group, r); show(group, r);
  });
  console.log(`Done in ${((Date.now() - began) / 1000).toFixed(1)} s.`);
} catch (e) {
  if (e === UNDO) console.log(`Every copy goes back whole. Nothing was changed. ${((Date.now() - began) / 1000).toFixed(1)} s.`);
  else { console.error(e.message); process.exitCode = 1; }
} finally { await db.end(); }
