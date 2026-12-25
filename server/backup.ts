// The nightly copy (docs/GOVERNANCE.md, "The nightly copy"): every real group and the platform's accounts, locked and
// sent to storage outside the database's own company. Off until its five settings are in Vercel; the health summary
// says so (`backup.off`). On Sundays each group's newest copy is also put back into stand-in tables and checked row
// for row, so a copy that would not restore is found by us and not on the day it is needed.
import { eq, sql, type SQL } from 'drizzle-orm';

import { KEEP } from '../lib/data/storage-policy.js';
import { copiedGroups, copySet, manifests, PLATFORM, practice, pruneSet } from './backup-core.js';
import { backupMissing, lockWith, s3Store } from './backup-store.js';
import type { Db } from './db/client';
import { orgs } from './db/schema';
import { noteEgress } from './egress';

export type Store = ReturnType<typeof s3Store>;
export type Backup = { store: Store; lock: ReturnType<typeof lockWith> };
type Rows = Record<string, any>[];

/** Leaves room inside a job's five minutes for the manifest and the clean-up. */
const COPY_MS = 200_000;

let override: Backup | null = null;
/** Tests hand in a bucket in memory. */
export const setBackup = (b: Backup | null) => { override = b; };

/** The bucket and the lock, or null while the settings are not all there. */
export function backupTarget(env: NodeJS.ProcessEnv = process.env): Backup | null {
  if (override) return override;
  if (backupMissing(env).length) return null;
  return {
    store: s3Store({ endpoint: env.BACKUP_S3_ENDPOINT!, bucket: env.BACKUP_S3_BUCKET!, keyId: env.BACKUP_S3_KEY_ID!, secret: env.BACKUP_S3_SECRET!, region: env.BACKUP_S3_REGION || 'auto' }),
    lock: lockWith(env.BACKUP_KEY!),
  };
}

/** `$1` text with its values, run on a Drizzle handle. */
export const queryOn = (db: Db) => async (text: string, params: unknown[] = []): Promise<Rows> => {
  const parts: SQL[] = text.split(/(\$\d+)/).map((s) => (/^\$\d+$/.test(s) ? sql`${params[Number(s.slice(1)) - 1]}` : sql.raw(s)));
  const r = await db.execute(sql.join(parts)) as unknown as Rows | { rows: Rows };
  return Array.isArray(r) ? r : r.rows;
};

class Undo extends Error {}

/** Put the newest copy back into stand-in tables, check it, and undo it all. */
export async function practiceSet(db: Db, b: Backup, set: string, day?: string) {
  const which = day ?? (await manifests(b.store, set)).at(-1);
  if (!which) return null;
  const began = Date.now();
  let out: Awaited<ReturnType<typeof practice>> | null = null;
  await db.transaction(async (tx) => {
    out = await practice(queryOn(tx as unknown as Db), b.store, b.lock, set, which);
    throw new Undo();
  }).catch((e) => { if (!(e instanceof Undo)) throw e; });
  return { ...out!, ms: Date.now() - began };
}

const OFF = { skipped: 'The nightly copy is not switched on: its storage settings are not in place.' };

/** One set's copy, its clean-up, and on Sundays (or when asked) its practice restore. */
async function runSet(db: Db, set: string, { now, practice }: { now: Date; practice: boolean }) {
  const b = backupTarget();
  if (!b) return OFF;
  const m = await db.transaction((tx) => copySet(queryOn(tx as unknown as Db), b.store, b.lock, set, { now, stopAt: Date.now() + COPY_MS }), { isolationLevel: 'repeatable read', accessMode: 'read only' });
  if (set !== PLATFORM) await noteEgress({ db, orgId: set }, 'backup', 'backup', JSON.stringify(m), true, m.sentBytes);
  const pruned = await pruneSet(b.store, b.lock, set, { now, keepDays: KEEP.backups });
  const tried = practice ? await practiceSet(db, b, set) : null;
  return {
    ok: !tried?.wrong.length,
    tables: m.tables.length, rows: m.tables.reduce((n: number, t: { rows: number }) => n + t.rows, 0), sentParts: m.sentParts, sentBytes: m.sentBytes, keptParts: m.keptParts, copies: pruned.kept,
    ...(tried ? { practice: { ok: !tried.wrong.length, rows: tried.rows, ms: tried.ms, wrong: tried.wrong } } : {}),
  };
}

/** One group's nightly copy. */
export async function backupGroup(db: Db, orgId: string, { now = new Date(), practice = now.getUTCDay() === 0 }: { now?: Date; practice?: boolean } = {}) {
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
  if (!org || org.sample) return { skipped: 'A sample group is not copied: there is nothing of anyone’s in it.' };
  return runSet(db, orgId, { now, practice });
}

/** The platform's own copy, and the end of the copies of groups that were deleted. */
export async function backupPlatform(db: Db, { now = new Date(), practice = now.getUTCDay() === 0 }: { now?: Date; practice?: boolean } = {}) {
  const out = await runSet(db, PLATFORM, { now, practice });
  const b = backupTarget();
  if (!b) return out;
  const here = new Set((await db.select({ id: orgs.id }).from(orgs)).map((o) => o.id));
  let goneFiles = 0;
  for (const g of await copiedGroups(b.store)) if (!here.has(g)) goneFiles += (await pruneSet(b.store, b.lock, g, { now, exists: false, keepDays: KEEP.backups })).removed;
  return { ...out, goneFiles };
}
