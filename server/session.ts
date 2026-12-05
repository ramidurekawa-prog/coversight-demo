// Who is asking, and which org they're looking at. Better Auth says who; our
// memberships say what they can see. A "try the sample" visitor (anonymous)
// with no org yet gets a private copy of the sample group on first load.
import { asc, eq, sql } from 'drizzle-orm';

import { getAuth } from './auth';
import { checkShared } from './auth-store';
import { getDb, type Db } from './db/client';
import { memberships, sessions } from './db/schema';
import { can as roleCan, ROLE_LABEL } from '../lib/auth/roles.js';
import { GROUP_HEADER } from '../lib/client/backend.js';
import { limitSaves, rateLimitMessage } from './http';
import { ConflictError, createSampleOrg } from './org';
import { GATE_MESSAGE, groupGate, twoStepPending, type Gate, type SessionFacts } from './security';

export type Role = 'owner' | 'gm' | 'admin' | 'floor' | 'accountant' | 'regional';
export type Viewer = { userId: string; anonymous: boolean; orgId: string; role: Role; rooms: string[] | null };
/** The one permission check (lib/auth/roles.js). An unknown role or permission is refused. */
export const can = (role: string | null | undefined, permission: string): boolean => (roleCan as (r: unknown, p: string) => boolean)(role, permission);
/** What a role without `room.write` is told when it tries to act on a room's work (the accountant keeps the books only, D4). One sentence, wherever it is refused. */
export const ROOM_WRITE_REFUSAL = 'Only an owner, admin, regional manager, GM or floor manager can change this.';
/**
 * Owners and admins run the whole group. Nobody else does, whatever they can see. Kept for the tests that read it:
 * a service or a route writes `can(role, 'group.manage')` itself, so each check names what it asks (tests/roles.test.ts).
 */
export const groupWide = (role: string) => can(role, 'group.manage');
/** Sees every location without a list of them (owner, admin, accountant). */
export const allRooms = (role: string) => can(role, 'rooms.all');
const SPOKEN: Record<string, string> = { owner: 'owner', admin: 'admin', gm: 'GM' };
export const roleName = (role: string) => SPOKEN[role] ?? (ROLE_LABEL as Record<string, string>)[role]?.toLowerCase() ?? role;

export class AuthError extends Error {
  /** `reason` tells the browser which sign-in step is owed (two_step, enroll, sso, expired, shared). */
  constructor(public status: 401 | 403, message: string, public reason?: string) {
    super(message);
  }
}

/**
 * Who is asking, held to the group's sign-in rules (server/security.ts).
 * `viewerAndGate` is for the sign-in screens and a person's own security
 * settings only: it returns the viewer together with the step still owed
 * instead of refusing. Anything that returns group data uses `viewerFor`.
 */
export async function viewerFor(headers: Headers, db: Db = getDb()): Promise<Viewer> {
  return (await viewerWithSession(headers, db)).viewer;
}

/**
 * `viewerFor` for a route that saves: the same person, then one count against
 * the everyday-save limit (`RATE.save`, server/http.ts), before the body is
 * read or anything is stored. Every handler that is not a GET takes its viewer
 * from here unless it has a limit of its own; tests/save-limit.test.ts fails
 * on one that has neither. Never for a GET.
 */
export async function saverFor(headers: Headers, db: Db = getDb()): Promise<Viewer> {
  const viewer = await viewerFor(headers, db);
  await limitSaves(db, viewer);
  return viewer;
}

/**
 * The viewer, held to the gate like `viewerFor`, together with the session
 * facts the gate read: for a route that also reads another of this person's
 * groups and so must run that group's gate too (server/brain.ts clientsFor).
 */
export async function viewerWithSession(headers: Headers, db: Db = getDb()) {
  const { viewer, gate, user, session } = await viewerAndGate(headers, db);
  if (gate) throw new AuthError(gate === 'two_step' || gate === 'expired' ? 401 : 403, GATE_MESSAGE[gate], gate);
  return { viewer, user: { twoFactorEnabled: user.twoFactorEnabled, anonymous: viewer.anonymous }, session };
}

export async function viewerAndGate(headers: Headers, db: Db = getDb()): Promise<{ viewer: Viewer; gate: Gate; user: { email: string; name: string; emailVerified: boolean; twoFactorEnabled: boolean }; token: string; session: SessionFacts }> {
  const session = await getAuth().api.getSession({ headers });
  if (!session) throw new AuthError(401, 'Sign in to see Coversight.');
  // A shared-device session ends after 12 hours or 30 idle minutes, checked on every protected request.
  if ((await checkShared(db, session.session.token)) === 'ended') throw new AuthError(401, 'You were signed out on this shared device. Sign in to continue.', 'shared');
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
  /* A tab says which group it is showing (components/engine.js). If the browser has since moved to another group
     (the switcher in another tab, or this person was taken out of that one), nothing is read or saved for the
     wrong group: the tab is told and reloads. A request that names no group is served as before. */
  const showing = headers.get(GROUP_HEADER);
  if (showing && showing !== m.orgId) throw new ConflictError('This tab was showing another group. Nothing was saved. Reloading now.', { reason: 'group_switched' });
  const anonymous = !!(session.user as { isAnonymous?: boolean }).isAnonymous;
  const twoFactorEnabled = !!(session.user as { twoFactorEnabled?: boolean | null }).twoFactorEnabled;
  const facts = session.session as typeof session.session & { authMethod?: string | null; authProvider?: string | null; twoStepAt?: Date | null };
  const gate = await groupGate(db, { orgId: m.orgId, role: m.role, user: { twoFactorEnabled, anonymous }, session: facts });
  if (gate === 'expired') await db.delete(sessions).where(eq(sessions.token, session.session.token));
  return {
    viewer: { userId, anonymous, orgId: m.orgId, role: m.role, rooms: m.rooms ?? null },
    gate,
    user: { email: session.user.email, name: session.user.name, emailVerified: session.user.emailVerified, twoFactorEnabled },
    token: session.session.token,
    session: { authMethod: facts.authMethod ?? null, authProvider: facts.authProvider ?? null, twoStepAt: facts.twoStepAt ?? null, createdAt: facts.createdAt },
  };
}

/**
 * The signed-in person, for the two routes that run before they have a group
 * (accepting an invite, finishing a new account). A session that still owes
 * its second step is refused here too.
 */
export async function signedInFor(headers: Headers) {
  const session = await getAuth().api.getSession({ headers });
  if (!session) throw new AuthError(401, 'Sign in first.');
  if (twoStepPending(session.user as { twoFactorEnabled?: boolean | null }, session.session as never)) throw new AuthError(401, GATE_MESSAGE.two_step, 'two_step');
  return session;
}

/** The same request without the group a tab says it is showing: for the one route whose job is to change group. */
export function anyGroup(headers: Headers) {
  const h = new Headers(headers);
  h.delete(GROUP_HEADER);
  return h;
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
 *   too_large 413 (past the route's byte limit) · rate_limited 429 (wait
 *   Retry-After seconds) · unavailable 503 (retry later) · internal 500 (carries a traceId; the
 *   stack stays in the server log, never in the reply).
 */
export function errorResponse(err: unknown) {
  if (err instanceof AuthError) return Response.json({ error: err.message, code: err.status === 401 ? 'unauthenticated' : 'forbidden', ...(err.reason ? { reason: err.reason } : {}) }, { status: err.status });
  const e = err as { name?: string; message?: string; detail?: Record<string, unknown> };
  if (e?.name === 'InputError') return Response.json({ error: e.message, code: 'invalid_input' }, { status: 400 });
  if (e?.name === 'ConflictError') return Response.json({ error: e.message, code: 'conflict', ...(e.detail ?? {}) }, { status: 409 });
  // Past a route's byte limit (server/http.ts): refused before the body is parsed.
  if (e?.name === 'TooLargeError') return Response.json({ error: 'That is too large to send.', code: 'too_large' }, { status: 413 });
  // A costly route called too often: the browser is told how many seconds to wait.
  if (e?.name === 'RateLimitError') {
    const wait = Math.max(1, Math.ceil((err as { retryAfter?: number }).retryAfter ?? 1));
    return Response.json({ error: rateLimitMessage(wait), code: 'rate_limited' }, { status: 429, headers: { 'Retry-After': String(wait) } });
  }
  // No database: a 503 the browser reads as "run the demo locally", not a crash with a stack trace on every request.
  if (e?.name === 'NoDatabaseError') return Response.json({ error: 'No database is connected, so this runs in your browser only.', code: 'unavailable' }, { status: 503 });
  const traceId = crypto.randomUUID();
  console.error(`[${traceId}]`, err);
  return Response.json({ error: 'Something went wrong on our side.', code: 'internal', traceId }, { status: 500 });
}

export { HOME_PATH, safeNext } from '../lib/auth/next.js';
