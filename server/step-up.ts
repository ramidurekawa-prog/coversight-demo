// Step-up: the changes that need a recent sign-in, or a fresh "confirm it's
// you" (lib/auth/step-up.js STEP_UP). A stolen or forgotten-open session can
// read, but it can't finalize an invoice, hand out a role, download the
// group's data or delete it without its person proving they are there.
//
// Fresh means: signed in, passed the second step, or confirmed within the last
// 30 minutes (CONFIRM_MS). Confirming is the authenticator code when two-step
// is on (Better Auth stamps the session's twoStepAt), else the account's
// password (confirmPassword below). With neither, the person signs in again.
// The sample visitor is never asked. Each sensitive change that goes through
// is written to the security log with who, the device and the address.
import { eq } from 'drizzle-orm';

import { CONFIRM_MS, CONFIRM_REASON, STEP_UP } from '../lib/auth/step-up.js';
import { getAuth } from './auth';
import { confirmedAt, markConfirmed, securityEvent, sessionTokenFrom } from './auth-store';
import type { Db } from './db/client';
import { accounts, users } from './db/schema';
import { InputError } from './org';
import { AuthError, type Viewer } from './session';

export type Sensitive = keyof typeof STEP_UP;

/** What the person is about to do, said at the end of "confirm it's you before you …". */
const BEFORE: Record<Sensitive, string> = {
  'billing.finalize': 'finalize an invoice',
  'billing.approve': 'approve the month’s package',
  'billing.attest': 'send a month’s statement to an outside accountant',
  'team.invite': 'invite someone',
  'team.role': 'change someone’s role',
  'team.remove': 'remove someone from the group',
  'data.export': 'download the group’s data',
  'data.reset': 'clear entered data',
  'data.forget': 'remove a staff member’s name from your data',
  'group.delete': 'delete the group',
  'toast.connect': 'connect Toast',
  'toast.disconnect': 'disconnect Toast',
  'pos.connect': 'connect your POS',
  'pos.disconnect': 'disconnect your POS',
  'policy.change': 'change the sign-in rules',
  'sso.change': 'change company sign-in',
};

type Facts = { createdAt: Date | string; twoStepAt?: Date | string | null };

/** The last time this session proved its person: sign-in, second step or confirm. */
export async function lastProved(db: Db, session: Facts, token: string | null, now = Date.now()) {
  const stamp = token ? await confirmedAt(db, token, now) : null;
  return Math.max(new Date(session.createdAt).getTime(), session.twoStepAt ? new Date(session.twoStepAt).getTime() : 0, stamp ?? 0);
}

/**
 * Refuse a sensitive change unless this session proved its person in the last
 * 30 minutes. Call after the viewer is known (viewerFor / saverFor), before
 * anything is read from the body or stored. Returns `done`: call it once the
 * change has been made, to write it to the security log.
 */
export async function stepUp(db: Db, v: Viewer, headers: Headers, what: Sensitive, now = Date.now()) {
  const done = async (detail?: Record<string, string | number | boolean | null>) => {
    if (v.anonymous) return;
    // A deleted group takes its log with it, so that line is kept as the person's own.
    await securityEvent(db, { userId: v.userId, orgId: what === 'group.delete' ? null : v.orgId, action: `sensitive.${what}`, headers, ...(detail ? { detail } : {}) });
  };
  // The sample visitor's group is their own copy of the sample, and they have no password to type.
  if (v.anonymous) return done;
  const s = await getAuth().api.getSession({ headers });
  if (!s) throw new AuthError(401, 'Sign in to see Coversight.');
  if (now - (await lastProved(db, s.session as unknown as Facts, sessionTokenFrom(headers), now)) > CONFIRM_MS) {
    throw new AuthError(403, `For your security, confirm it’s you before you ${BEFORE[what]}.`, CONFIRM_REASON);
  }
  return done;
}

/** How this person can confirm it's them, for the confirm sheet. Never says anything about another account. */
export async function confirmWays(db: Db, headers: Headers, now = Date.now()) {
  const s = await getAuth().api.getSession({ headers });
  if (!s) throw new AuthError(401, 'Sign in to see Coversight.');
  const [u] = await db.select({ twoStep: users.twoFactorEnabled }).from(users).where(eq(users.id, s.user.id)).limit(1);
  const hasPassword = (await db.select({ password: accounts.password, providerId: accounts.providerId }).from(accounts).where(eq(accounts.userId, s.user.id))).some((a) => a.providerId === 'credential' && !!a.password);
  const last = await lastProved(db, s.session as unknown as Facts, sessionTokenFrom(headers), now);
  // With two-step on, the authenticator code is the way: a password alone is weaker than how they signed in.
  const way = u?.twoStep ? 'authenticator' : hasPassword ? 'password' : 'sign-in';
  return { way, fresh: now - last <= CONFIRM_MS, until: last + CONFIRM_MS };
}

/**
 * Confirm with the account's password: on a match this session counts as fresh
 * for 30 minutes. The route counts five tries a minute per person (RATE.confirm); a miss is in the security log.
 * Refused for an account with two-step on (it confirms with its authenticator).
 */
export async function confirmPassword(db: Db, v: Viewer, headers: Headers, input: unknown, now = Date.now()) {
  if (v.anonymous) throw new AuthError(403, 'The sample has nothing to confirm.');
  const password = typeof (input as { password?: unknown } | null)?.password === 'string' ? (input as { password: string }).password : '';
  if (!password || password.length > 256) throw new InputError('Type your password.');
  const token = sessionTokenFrom(headers);
  if (!token) throw new AuthError(401, 'Sign in to see Coversight.');
  const [u] = await db.select({ twoStep: users.twoFactorEnabled }).from(users).where(eq(users.id, v.userId)).limit(1);
  if (u?.twoStep) throw new InputError('Use the code from your authenticator app.');
  const ok = await getAuth().api.verifyPassword({ body: { password }, headers }).then((r) => !!(r as { status?: boolean })?.status).catch(() => false);
  if (!ok) {
    await securityEvent(db, { userId: v.userId, orgId: v.orgId, action: 'identity.failed', method: 'password', headers });
    throw new InputError('That password isn’t right.');
  }
  await markConfirmed(db, token, CONFIRM_MS, now);
  await securityEvent(db, { userId: v.userId, orgId: v.orgId, action: 'identity.confirmed', method: 'password', headers });
  return { ok: true, until: now + CONFIRM_MS };
}
