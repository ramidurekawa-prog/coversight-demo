// The nightly copy itself: what is read, how it is laid out, and how it goes back (docs/GOVERNANCE.md).
//
// Works on `q(text, params) => rows`, so the job, the restore script and the tests run the same code. A set is one
// group (every table with its rows) or the platform (people and how they sign in, and the list of groups). Each table
// is split into parts; the database works out a part's row count and fingerprint, and a part that has not changed
// since the last copy is not read or sent again. The manifest is written last, so a copy that stopped half way is
// never mistaken for a whole one.
import { createHash } from 'node:crypto';

const id = (s) => `"${String(s).replace(/"/g, '""')}"`;
const ROOT = 'v1';
export const PLATFORM = 'platform';

/** The platform's own tables: accounts and sign-in. Sessions and codes are left out, so a restore signs everyone in again. */
export const PLATFORM_TABLES = ['users', 'accounts', 'two_factors', 'passkeys', 'orgs'];

/** Big tables, split by location and month so a night sends only the months that changed. */
const SPLIT = {
  raw_payloads: "room_id || ':' || coalesce(left(day, 7), to_char(received_at, 'YYYY-MM'))",
  std_checks: "room_id || ':' || left(day, 7)", std_lines: "room_id || ':' || left(day, 7)",
  std_payments: "room_id || ':' || left(day, 7)", std_shifts: "room_id || ':' || left(day, 7)", std_days: "room_id || ':' || left(day, 7)",
  pos_days: "room_id || ':' || left(day, 7)",
};
/** Rows reached through their parent, not by a group column. */
const CHILD = {
  checkpoints: 'window_id in (select id from test_windows where org_id = $1::uuid)',
  notification_reads: 'notification_id in (select id from notifications where org_id = $1::uuid)',
};

/** Every table of a set, with the clause that picks its rows. A new table with org_id is in the copy the day it exists. */
async function tablesOf(q, set) {
  if (set === PLATFORM) return PLATFORM_TABLES.map((name) => ({ name, where: 'true or $1::text is null' }));
  const own = await q(`select c.table_name as name from information_schema.columns c join information_schema.tables b using (table_schema, table_name)
    where c.table_schema = 'public' and c.column_name = 'org_id' and b.table_type = 'BASE TABLE' order by 1`);
  return [{ name: 'orgs', where: 'id = $1::uuid' }, ...own.map(({ name }) => ({ name, where: 'org_id = $1::uuid' })),
    { name: 'sso_providers', where: 'organization_id = $1::text' }, ...Object.entries(CHILD).map(([name, where]) => ({ name, where }))];
}

/** Rows as text, written the same on every server: dates in UTC, bytes in hex. Call inside the transaction that reads. */
export const settle = (q) => q("select set_config('timezone', 'UTC', true), set_config('bytea_output', 'hex', true), set_config('extra_float_digits', '1', true), set_config('datestyle', 'ISO, YMD', true)");

/** A part's fingerprint, whatever order the rows come in. */
const PRINT = (row) => `count(*)::int as rows, coalesce(sum(('x' || substr(md5(${row}), 1, 16))::bit(64)::bigint::numeric), 0)::text || ':' || coalesce(sum(('x' || substr(md5(${row}), 17, 16))::bit(64)::bigint::numeric), 0)::text as print`;

const columnsOf = async (q, table) => (await q("select column_name as name from information_schema.columns where table_schema = 'public' and table_name = $1 order by 1", [table])).map((r) => r.name);
const dir = (set) => (set === PLATFORM ? `${ROOT}/${PLATFORM}` : `${ROOT}/groups/${set}`);
const manifestKey = (set, day) => `${dir(set)}/manifest/${day}`;
const dayOf = (now) => now.toISOString().slice(0, 10);

export async function manifests(store, set) {
  return (await store.list(`${dir(set)}/manifest/`)).map((k) => k.slice(k.lastIndexOf('/') + 1)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
}
export async function readManifest(store, lock, set, day) {
  const key = manifestKey(set, day);
  const bytes = await store.get(key);
  return bytes ? JSON.parse(lock.unlock(key, bytes).toString('utf8')) : null;
}

/**
 * Copy one set. `q` must be inside one repeatable-read transaction, so every table is read as of the same moment.
 * @returns the manifest, with how much was sent and how much was already there
 */
export async function copySet(q, store, lock, set, { now = new Date(), stopAt = Infinity } = {}) {
  await settle(q);
  const days = await manifests(store, set);
  const last = days.length ? await readManifest(store, lock, set, days[days.length - 1]) : null;
  const had = new Map((last?.tables ?? []).flatMap((t) => t.parts.map((p) => [`${t.name}|${p.bucket}|${p.print}|${p.rows}`, p])));
  const manifest = { format: 'coversight-backup/1', set, at: now.toISOString(), tables: [], sentParts: 0, sentBytes: 0, keptParts: 0 };
  for (const t of await tablesOf(q, set)) {
    const bucket = set === PLATFORM ? "''" : SPLIT[t.name] ?? "''";
    const from = `from ${id(t.name)} t where ${t.where}`;
    const prints = await q(`select ${bucket} as bucket, ${PRINT('to_jsonb(t)::text')} ${from} group by 1 order by 1`, [set]);
    const parts = [];
    for (const p of prints) {
      if (Date.now() > stopAt) throw new Error('The copy ran out of time before every table was in. What was sent is kept, and the next run carries on from it.');
      const same = had.get(`${t.name}|${p.bucket}|${p.print}|${p.rows}`);
      if (same) { parts.push(same); manifest.keptParts++; continue; }
      const [{ body }] = await q(`select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb)::text as body ${from} and ${bucket} = $2::text`, [set, p.bucket]);
      const key = `${dir(set)}/${t.name}/${createHash('sha256').update(`${p.bucket}|${p.print}|${p.rows}`).digest('hex').slice(0, 32)}`;
      const bytes = lock.lock(key, body);
      await store.put(key, bytes);
      parts.push({ bucket: p.bucket, rows: p.rows, print: p.print, key });
      manifest.sentParts++; manifest.sentBytes += bytes.length;
    }
    manifest.tables.push({ name: t.name, columns: await columnsOf(q, t.name), rows: parts.reduce((n, p) => n + p.rows, 0), parts });
  }
  const key = manifestKey(set, dayOf(now));
  await store.put(key, lock.lock(key, JSON.stringify(manifest)));
  return manifest;
}

/**
 * Which days to keep: the last 7, then Sundays, nothing past `keepDays`. A group that still exists always keeps its
 * newest copy, however old, so a copy job that has been broken for weeks never deletes the only good one.
 */
export function daysToKeep(days, now, { keepDays = 35, exists = true } = {}) {
  const age = (d) => Math.floor((now.getTime() - Date.parse(`${d}T00:00:00Z`)) / 864e5);
  return days.filter((d, i) => (exists && i === days.length - 1) || (age(d) <= keepDays && (age(d) < 7 || new Date(`${d}T00:00:00Z`).getUTCDay() === 0)));
}

/** Drop the copies past their time and every part no kept copy uses. */
export async function pruneSet(store, lock, set, { now = new Date(), exists = true, keepDays = 35 } = {}) {
  const days = await manifests(store, set);
  const keep = daysToKeep(days, now, { exists, keepDays });
  const used = new Set();
  for (const d of keep) for (const t of (await readManifest(store, lock, set, d))?.tables ?? []) for (const p of t.parts) used.add(p.key);
  let removed = 0;
  // Copies go before their parts, so nothing left ever points at a missing file.
  for (const d of days) if (!keep.includes(d)) { await store.remove(manifestKey(set, d)); removed++; }
  for (const k of await store.list(`${dir(set)}/`)) if (!k.includes('/manifest/') && !used.has(k)) { await store.remove(k); removed++; }
  return { kept: keep.length, removed };
}

/** Every group that has a copy, whether it still exists or not. */
export const copiedGroups = async (store) => [...new Set((await store.list(`${ROOT}/groups/`)).map((k) => k.split('/')[2]))];

async function rowsOf(store, lock, part) {
  const bytes = await store.get(part.key);
  if (!bytes) throw new Error(`A backup file is missing: ${part.key}`);
  return lock.unlock(part.key, bytes).toString('utf8');
}

/** The rows now in `table` must count and fingerprint the same as the copy says. */
async function check(q, table, t, where = 'true', params = []) {
  const extra = (await columnsOf(q, t.name)).filter((c) => !t.columns.includes(c));
  const row = extra.length ? `(to_jsonb(t) - array[${extra.map((c) => `'${c.replace(/'/g, "''")}'`).join(',')}]::text[])::text` : 'to_jsonb(t)::text';
  const [now] = await q(`select ${PRINT(row)} from ${table} t where ${where}`, params);
  const sum = (i) => t.parts.reduce((n, p) => n + BigInt(p.print.split(':')[i]), 0n).toString();
  return now.rows === t.rows && now.print === `${sum(0)}:${sum(1)}`;
}

/**
 * The practice restore: put a copy back into empty stand-in tables, check every table row for row, and leave nothing
 * behind (the caller rolls the transaction back). This is what makes a copy a backup.
 */
export async function practice(q, store, lock, set, day) {
  await settle(q);
  const m = await readManifest(store, lock, set, day);
  if (!m) throw new Error('There is no copy for that day.');
  const wrong = [];
  let rows = 0;
  for (const t of m.tables) {
    const tmp = id(`practice_${t.name}`);
    await q(`create temp table ${tmp} (like public.${id(t.name)}) on commit drop`);
    for (const p of t.parts) await q(`insert into ${tmp} select * from jsonb_populate_recordset(null::public.${id(t.name)}, $1::text::jsonb)`, [await rowsOf(store, lock, p)]);
    if (!(await check(q, tmp, t))) wrong.push(t.name);
    await q(`drop table ${tmp}`);
    rows += t.rows;
  }
  return { day, tables: m.tables.length, rows, wrong };
}

/** Tables in the order their rows can go in: a table after every table it points at. */
async function inOrder(q, names) {
  const links = await q(`select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace`);
  const strip = (s) => s.replace(/^public\./, '').replace(/"/g, '');
  const needs = new Map(names.map((n) => [n, new Set(links.filter((l) => strip(l.child) === n && strip(l.parent) !== n && names.includes(strip(l.parent))).map((l) => strip(l.parent)))]));
  const out = [];
  while (needs.size) {
    const next = [...needs].filter(([, s]) => [...s].every((p) => out.includes(p))).map(([n]) => n);
    if (!next.length) throw new Error(`These tables point at each other: ${[...needs.keys()].join(', ')}`);
    for (const n of next) { out.push(n); needs.delete(n); }
  }
  return out;
}

/**
 * Put one set back for real, inside the caller's transaction. A group must not be there already: the caller deletes it
 * first when replacing it (scripts/backup/restore.mjs asks twice). The platform's people go in where they are missing
 * and never overwrite an account that exists. A person whose account is gone is left off the rows that named them,
 * exactly as deleting the account would have done.
 */
export async function restoreSet(q, store, lock, set, day) {
  await settle(q);
  const m = await readManifest(store, lock, set, day);
  if (!m) throw new Error('There is no copy for that day.');
  const byName = new Map(m.tables.map((t) => [t.name, t]));
  const people = await q(`select c.conrelid::regclass::text as child, a.attname as col, a.attnotnull as needed from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'public.users'::regclass`);
  const left = {};
  for (const name of await inOrder(q, [...byName.keys()])) {
    const t = byName.get(name);
    const cols = (await columnsOf(q, name)).filter((c) => t.columns.includes(c));
    const refs = people.filter((p) => p.child.replace(/^public\./, '').replace(/"/g, '') === name && set !== PLATFORM);
    const pick = cols.map((c) => (refs.some((r) => r.col === c) ? `(select u.id from users u where u.id = r.${id(c)})` : `r.${id(c)}`)).join(', ');
    const only = refs.filter((r) => r.needed).map((r) => `exists (select 1 from users u where u.id = r.${id(r.col)})`).join(' and ') || 'true';
    let put = 0;
    for (const p of t.parts) {
      const rows = await q(`with put as (insert into public.${id(name)} (${cols.map(id).join(', ')}) select ${pick} from jsonb_populate_recordset(null::public.${id(name)}, $1::text::jsonb) r where ${only}
        ${set === PLATFORM || name === 'orgs' ? 'on conflict do nothing' : ''} returning 1) select count(*)::int as n from put`, [await rowsOf(store, lock, p)]);
      put += rows[0].n;
    }
    if (put !== t.rows) left[name] = t.rows - put;
  }
  // Row for row, against what the copy said. Tables that lost a person's link are reported in `left`, not called wrong.
  const wrong = [];
  if (set !== PLATFORM) {
    for (const t of await tablesOf(q, set)) if (byName.has(t.name) && !left[t.name] && !(await check(q, `public.${id(t.name)}`, byName.get(t.name), t.where, [set]))) wrong.push(t.name);
  }
  return { day, tables: m.tables.length, rows: m.tables.reduce((n, t) => n + t.rows, 0), left, wrong };
}
