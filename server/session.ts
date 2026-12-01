// Who is asking, and which org they're looking at. Better Auth says who; our
// memberships say what they can see. A "try the sample" visitor (anonymous)
// with no org yet gets a private copy of the sample group on first load.
import { asc, eq, sql } from 'drizzle-orm';

import { getAuth } from './auth';
import { checkShared } from './auth-store';
import { getDb, type Db } from './db/client';
import { memberships } from './db/schema';
import { createSampleOrg } from './org';

export type Role = 'owner' | 'gm' | 'admin' | 'floor';
export type Viewer = { userId: string; anonymous: boolean; orgId: string; role: Role; rooms: string[] | null };
/** Owners and admins see and run the whole group; a GM or floor manager only their rooms. */
export const groupWide = (role: string) => role === 'owner' || role === 'admin';
/** A room-level role (GM or floor manager): limited to their rooms, no group settings. */
export const roomLevel = (role: string) => !groupWide(role);
export const roleName = (role: string) => ({ owner: 'owner', gm: 'GM', admin: 'admin', floor: 'floor manager' } as Record<string, string>)[role] ?? role;

export class AuthError extends Error {
  constructor(public status: 401 | 403, message: string) {
    super(message);
  }
}

export async function viewerFor(headers: Headers, db: Db = getDb()): Promise<Viewer> {
  const session = await getAuth().api.getSession({ headers });
  if (!session) throw new AuthError(401, 'Sign in to see Coversight.');
  // A shared-device session ends after 12 hours or 30 idle minutes, checked on every protected request.
  if ((await checkShared(db, session.session.token)) === 'ended') throw new AuthError(401, 'You were signed out on this shared device. Sign in to continue.');
  const userId = session.user.id;
  const all = await db.select().from(memberships).where(eq(memberships.userId, userId)).orderBy(asc(memberships.createdAt));
  // The group picked in the switcher (cookie), if this person still belongs to it; else their first.
  const want = orgCookie(headers);
  let m = all.find((x) => x.orgId === want) ?? all[0];
  if (!m) {
    // Every new account starts on its own copy of the sample group, so every
    // page works on day one; connecting Toast replaces it with real data.
    // Serialised per user so two first loads at once can't make two orgs.
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}))`);
      const [again] = await tx.select().from(memberships).where(eq(memberships.userId, userId));
      if (!again) await createSampleOrg(tx as unknown as Db, { ownerId: userId, inTx: true });
    });
    [m] = await db.select().from(memberships).where(eq(memberships.userId, userId));
    if (!m) throw new AuthError(403, 'No organization for this account.');
  }
  return { userId, anonymous: !!(session.user as { isAnonymous?: boolean }).isAnonymous, orgId: m.orgId, role: m.role, rooms: m.rooms ?? null };
}

export const ORG_COOKIE = 'cv-org';
export function orgCookie(headers: Headers) {
  const m = /(?:^|;\s*)cv-org=([0-9a-f-]{36})/.exec(headers.get('cookie') ?? '');
  return m ? m[1] : null;
}
/** Set-Cookie for the group switcher (or clear it with null). */
export function setOrgCookie(orgId: string | null) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return orgId ? `${ORG_COOKIE}=${orgId}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}` : `${ORG_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

/** Turn a thrown error into a JSON response. */
/**
 * Stable error codes every route shares. `error` is the sentence a person
 * reads; `code` is what code branches on and never changes wording:
 *   unauthenticated 401 · forbidden 403 · invalid_input 400 · conflict 409
 *   (a stale version or a reused attempt id: re-read, then decide) ·
 *   unavailable 503 (retry later) · internal 500 (carries a traceId; the
 *   stack stays in the server log, never in the reply).
 */
export function errorResponse(err: unknown) {
  if (err instanceof AuthError) return Response.json({ error: err.message, code: err.status === 401 ? 'unauthenticated' : 'forbidden' }, { status: err.status });
  const e = err as { name?: string; message?: string; detail?: Record<string, unknown> };
  if (e?.name === 'InputError') return Response.json({ error: e.message, code: 'invalid_input' }, { status: 400 });
  if (e?.name === 'ConflictError') return Response.json({ error: e.message, code: 'conflict', ...(e.detail ?? {}) }, { status: 409 });
  // No database: a 503 the browser reads as "run the demo locally", not a crash with a stack trace on every request.
  if (e?.name === 'NoDatabaseError') return Response.json({ error: 'No database is connected, so this runs in your browser only.', code: 'unavailable' }, { status: 503 });
  const traceId = crypto.randomUUID();
  console.error(`[${traceId}]`, err);
  return Response.json({ error: 'Something went wrong on our side.', code: 'internal', traceId }, { status: 500 });
}

export { HOME_PATH, safeNext } from '../lib/auth/next.js';
