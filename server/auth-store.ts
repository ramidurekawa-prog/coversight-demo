// Account-level records that exist before a person belongs to a restaurant
// group, kept in Better Auth's own `verifications` table so Stage 1 of the
// sign-in work needs no schema change (tests/auth-schema.test.ts holds that):
//
//   rate:<key>             shared, atomic request limits across every Vercel instance
//   cooldown:<what>:<id>   "wait before asking again" (resend a code)
//   shared:<token hash>    a shared-device session: its hard cap and last activity
//   security:<user>:<n>    the account-level security log (sign-in, failure, recovery, revocation)
//
// Nothing secret is stored here: no codes, links, passwords or session tokens
// (a shared-device row is keyed by a hash of the token, never the token).
import { createHash, randomUUID } from 'node:crypto';

import { and, desc, eq, like, lt, sql } from 'drizzle-orm';

import type { Db } from './db/client';
import { verifications } from './db/schema';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

async function locked<T>(db: Db, key: string, fn: (tx: Db) => Promise<T>): Promise<T> {
  return db.transaction(async (t) => {
    const tx = t as unknown as Db;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`auth:${key}`}))`);
    return fn(tx);
  });
}

async function read(db: Db, identifier: string) {
  const [row] = await db.select().from(verifications).where(eq(verifications.identifier, identifier)).limit(1);
  return row ?? null;
}

async function write(db: Db, identifier: string, value: unknown, expiresAt: Date) {
  await db.delete(verifications).where(eq(verifications.identifier, identifier));
  await db.insert(verifications).values({ id: randomUUID(), identifier, value: JSON.stringify(value), expiresAt });
}

/* ---------------------------------------------------------------- rate limits */

/**
 * Better Auth's `rateLimit.customStorage`: one row per key, read and written
 * under a Postgres advisory lock, so two instances counting the same key take
 * turns and the limit holds across all of them.
 */
export function rateLimitStorage(getDb: () => Db) {
  return {
    async consume(key: string, rule: { window: number; max: number }) {
      const id = `rate:${key}`;
      return locked(getDb(), id, async (tx) => {
        const now = Date.now();
        const row = await read(tx, id);
        const data = row && row.expiresAt.getTime() > now ? (JSON.parse(row.value) as { count: number; start: number }) : null;
        if (data && data.count >= rule.max) return { allowed: false, retryAfter: Math.max(1, Math.ceil((data.start + rule.window * 1e3 - now) / 1e3)) };
        const next = data ? { count: data.count + 1, start: data.start } : { count: 1, start: now };
        await write(tx, id, next, new Date(next.start + rule.window * 1e3));
        return { allowed: true, retryAfter: null };
      });
    },
  };
}

/** True when `what` for `id` happened less than `seconds` ago; otherwise starts the wait and says false. */
export async function coolingDown(db: Db, what: string, id: string, seconds: number) {
  const key = `cooldown:${what}:${sha256(id.toLowerCase())}`;
  return locked(db, key, async (tx) => {
    const row = await read(tx, key);
    if (row && row.expiresAt.getTime() > Date.now()) return true;
    await write(tx, key, {}, new Date(Date.now() + seconds * 1e3));
    return false;
  });
}

/* ---------------------------------------------------------- shared devices */

/** A shared device's session ends this long after sign-in, whatever happens. */
export const SHARED_CAP_MS = 12 * 3600e3;
/** And after this long with no request. */
export const SHARED_IDLE_MS = 30 * 60e3;
/** The browser cookie that says "this is a shared device" (set on the first sign-in screen). */
export const SHARED_COOKIE = 'cv-shared';

export const isSharedRequest = (headers: Headers | undefined | null) => /(?:^|;\s*)cv-shared=1(?:;|$)/.test(headers?.get('cookie') ?? '');

/** The session token in a request's Better Auth cookie, if any (the part before the signature). */
export function sessionTokenFrom(headers: Headers | undefined | null) {
  const m = /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=([^;]+)/.exec(headers?.get('cookie') ?? '');
  if (!m) return null;
  const raw = decodeURIComponent(m[1]!);
  return raw.split('.')[0] || null;
}

type Shared = { cap: number; seen: number };

export async function markShared(db: Db, token: string, now = Date.now()) {
  const cap = now + SHARED_CAP_MS;
  await write(db, `shared:${sha256(token)}`, { cap, seen: now } satisfies Shared, new Date(cap));
  return cap;
}

export async function sharedCap(db: Db, token: string) {
  const row = await read(db, `shared:${sha256(token)}`);
  return row ? (JSON.parse(row.value) as Shared).cap : null;
}

/**
 * A shared-device session still allowed? Ends it (deletes the session) past its
 * cap or idle limit; otherwise records the activity. Personal sessions: 'personal'.
 */
export async function checkShared(db: Db, token: string, now = Date.now()): Promise<'personal' | 'ok' | 'ended'> {
  const id = `shared:${sha256(token)}`;
  const row = await read(db, id);
  if (!row) return 'personal';
  const s = JSON.parse(row.value) as Shared;
  if (now >= s.cap || now - s.seen >= SHARED_IDLE_MS) {
    const { sessions } = await import('./db/schema');
    await db.delete(sessions).where(eq(sessions.token, token));
    await db.delete(verifications).where(eq(verifications.identifier, id));
    return 'ended';
  }
  if (now - s.seen > 60e3) await db.update(verifications).set({ value: JSON.stringify({ ...s, seen: now }) }).where(eq(verifications.identifier, id));
  return 'ok';
}

/* ------------------------------------------------------------ security log */

export type SecurityAction =
  | 'sign-in' | 'sign-in.failed' | 'sign-out' | 'sessions.revoked' | 'code.sent' | 'code.held'
  | 'recovery.sent' | 'recovery.held' | 'password.reset' | 'email.verified' | 'google.linked' | 'shared.ended' | 'invite.refused';

/** How long the account-level security log keeps an entry. */
export const SECURITY_DAYS = 180;

/**
 * One line in a person's security log. Works before they belong to any group.
 * `detail` must never hold a code, link, password, token or address.
 */
export async function securityEvent(db: Db, e: { userId?: string | null; action: SecurityAction; method?: string; detail?: Record<string, string | number | boolean | null> }) {
  const who = e.userId ?? 'unknown';
  const at = Date.now();
  try {
    await db.insert(verifications).values({
      id: randomUUID(),
      identifier: `security:${who}:${at}:${randomUUID().slice(0, 8)}`,
      value: JSON.stringify({ action: e.action, method: e.method ?? null, at, ...(e.detail ?? {}) }),
      expiresAt: new Date(at + SECURITY_DAYS * 864e5),
    });
  } catch {
    /* the log never blocks a sign-in */
  }
}

export async function securityLog(db: Db, userId: string, limit = 50) {
  const rows = await db.select().from(verifications).where(like(verifications.identifier, `security:${userId}:%`)).orderBy(desc(verifications.createdAt)).limit(limit);
  return rows.map((r) => JSON.parse(r.value) as { action: SecurityAction; method: string | null; at: number });
}

/** Expired rate, cooldown, shared and security rows (the nightly cleanup). */
export async function pruneAuthStore(db: Db, now = new Date()) {
  const gone = await db.delete(verifications).where(and(lt(verifications.expiresAt, now), sql`split_part(${verifications.identifier}, ':', 1) in ('rate','cooldown','shared','security')`)).returning({ id: verifications.id });
  return gone.length;
}
