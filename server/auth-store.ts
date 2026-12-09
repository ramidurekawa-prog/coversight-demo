// Account-level records that exist before a person belongs to a restaurant
// group. Short-lived ones live in Better Auth's own `verifications` table:
//
//   rate:<key>             shared, atomic request limits across every Vercel instance
//   rate:save:<group>:<person>  the everyday-save count: the same, in one statement (countInWindow)
//   cooldown:<what>:<id>   "wait before asking again" (resend a code)
//   shared:<token hash>    a shared-device session: its hard cap and last activity
//
// The security log (sign-in, failure, recovery, devices, two-step, policy) has
// its own table, `security_events`, so a group's owners can read and export it.
//
// Nothing secret is stored here: no codes, links, passwords or session tokens
// (a shared-device row is keyed by a hash of the token, never the token).
import { createHash, randomUUID } from 'node:crypto';

import { and, desc, eq, lt, sql } from 'drizzle-orm';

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

/** Per server instance: keys this instance already knows are used up, and until when. Only ever a shortcut to the same refusal the row would give. */
const usedUp = new WeakMap<object, Map<string, number>>();

/**
 * The cheap count, for limits that sit on every save (release record B9.6d).
 * One row per key for good (its id is the key, so the primary key does the
 * work a unique index would), and one statement per call: insert the row at
 * one, or add one to it, or start it again when its window has ended. No
 * transaction and no advisory lock: Postgres takes the row's own lock for the
 * length of that statement, so two instances counting the same key cannot
 * both read the old number, and nobody else's key waits. Past the limit the
 * statement changes nothing; this instance then remembers the key is used up
 * until its window ends and answers further calls without the database.
 */
export async function countInWindow(db: Db, key: string, rule: { window: number; max: number }, now = Date.now()) {
  const id = `rate:${key}`;
  const wait = (until: number) => ({ allowed: false as const, retryAfter: Math.max(1, Math.ceil((until - now) / 1e3)) });
  let known = usedUp.get(db);
  if (!known) usedUp.set(db, (known = new Map()));
  const until = known.get(id);
  if (until != null) {
    if (until > now) return wait(until);
    known.delete(id);
  }
  const at = new Date(now).toISOString();
  const ended = sql`${verifications.expiresAt} <= ${at}::timestamptz`;
  const end = new Date(now + rule.window * 1e3);
  const counted = await db.insert(verifications).values({ id, identifier: id, value: '1', expiresAt: end })
    .onConflictDoUpdate({
      target: verifications.id,
      set: {
        value: sql`case when ${ended} then '1' else (${verifications.value}::int + 1)::text end`,
        expiresAt: sql`case when ${ended} then ${end.toISOString()}::timestamptz else ${verifications.expiresAt} end`,
        updatedAt: new Date(now),
      },
      setWhere: sql`${ended} or ${verifications.value}::int < ${rule.max}`,
    })
    .returning({ id: verifications.id });
  if (counted.length) return { allowed: true as const, retryAfter: null };
  // Used up: nothing was written. Read when the window ends, to say how long to wait.
  const [row] = await db.select({ expiresAt: verifications.expiresAt }).from(verifications).where(eq(verifications.id, id)).limit(1);
  const stop = row?.expiresAt.getTime() ?? now + 1e3;
  if (stop > now) {
    // Bounded: a flood of different keys cannot grow this without end.
    if (known.size >= 5000) known.clear();
    known.set(id, stop);
  }
  return wait(stop);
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

/* ------------------------------------------------------ confirm it's you */

/**
 * "Confirm it's you" for one session (server/step-up.ts): kept for `ms` by the
 * session's hashed token, never the token itself. Signing out or ending the
 * session leaves nothing usable: a new session has a new token.
 */
export async function markConfirmed(db: Db, token: string, ms: number, now = Date.now()) {
  await write(db, `confirm:${sha256(token)}`, { at: now }, new Date(now + ms));
}

/** When this session last confirmed it was its person, if that still counts. */
export async function confirmedAt(db: Db, token: string, now = Date.now()) {
  const row = await read(db, `confirm:${sha256(token)}`);
  return row && row.expiresAt.getTime() > now ? (JSON.parse(row.value) as { at: number }).at : null;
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
  | 'sign-in' | 'sign-in.failed' | 'sign-out' | 'sessions.revoked' | 'session.revoked' | 'code.sent' | 'code.held'
  | 'recovery.sent' | 'recovery.held' | 'password.reset' | 'email.verified' | 'google.linked' | 'shared.ended' | 'invite.refused'
  | 'two-step.on' | 'two-step.off' | 'two-step.passed' | 'two-step.failed' | 'backup-codes.new' | 'passkey.added' | 'passkey.removed'
  | 'sso.added' | 'sso.verified' | 'sso.removed' | 'sso.joined' | 'policy.changed' | 'session.policy-ended'
  | 'two-step.reset' | 'scim.on' | 'scim.off' | 'scim.added' | 'scim.removed' | 'scim.refused'
  /** Step-up (server/step-up.ts): a confirm, and each sensitive change it let through (lib/auth/step-up.js STEP_UP). */
  | 'identity.confirmed' | 'identity.failed' | `sensitive.${string}`;

/** How long the security log keeps an entry. */
export const SECURITY_DAYS = 180;

/** "Chrome on Mac" from a user-agent string: enough to recognise a device, never the full string. */
export function deviceName(ua: string | null | undefined) {
  if (!ua) return null;
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : null;
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : null;
  return browser && os ? `${browser} on ${os}` : browser ?? os ?? 'Unknown device';
}

/** The caller's address as Vercel reports it (first hop), or null. */
export const requestIp = (headers: Headers | undefined | null) => headers?.get('x-forwarded-for')?.split(',')[0]?.trim().slice(0, 64) || null;

export type SecurityEvent = { userId?: string | null; orgId?: string | null; action: SecurityAction; method?: string | null; headers?: Headers | null; detail?: Record<string, string | number | boolean | null> };

/**
 * One line in the security log. Works before a person belongs to any group.
 * `detail` must never hold a code, link, password, token, secret or address.
 */
export async function securityEvent(db: Db, e: SecurityEvent) {
  try {
    const { securityEvents } = await import('./db/schema');
    await db.insert(securityEvents).values({
      userId: e.userId ?? null,
      orgId: e.orgId ?? null,
      action: e.action,
      method: e.method ?? null,
      device: deviceName(e.headers?.get('user-agent')),
      ip: requestIp(e.headers),
      detail: e.detail ?? null,
    });
  } catch {
    /* the log never blocks a sign-in */
  }
}

/** A person's own security log, newest first. */
export async function securityLog(db: Db, userId: string, limit = 50) {
  const { securityEvents } = await import('./db/schema');
  const rows = await db.select().from(securityEvents).where(eq(securityEvents.userId, userId)).orderBy(desc(securityEvents.createdAt)).limit(limit);
  return rows.map((r) => ({ action: r.action as SecurityAction, method: r.method, device: r.device, at: r.createdAt.getTime(), detail: r.detail }));
}

/** Expired rate, cooldown and shared rows, and security events past their keep time (the nightly cleanup). */
export async function pruneAuthStore(db: Db, now = new Date()) {
  const { securityEvents } = await import('./db/schema');
  const gone = await db.delete(verifications).where(and(lt(verifications.expiresAt, now), sql`split_part(${verifications.identifier}, ':', 1) in ('rate','cooldown','shared','security','confirm')`)).returning({ id: verifications.id });
  const old = await db.delete(securityEvents).where(lt(securityEvents.createdAt, new Date(now.getTime() - SECURITY_DAYS * 864e5))).returning({ id: securityEvents.id });
  return gone.length + old.length;
}
