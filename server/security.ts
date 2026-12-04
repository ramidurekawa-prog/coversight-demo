// Sign-in security for a restaurant group (docs/SIGN_IN.md, "Enterprise"):
// the group's rules (who must use two-step sign-in, company sign-in only, how
// long a session lasts), the check every protected request runs against them,
// and what the Security page shows: a person's own devices and methods, and
// for owners and admins the group's people and its security log.
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { securityEvent, type SecurityAction } from './auth-store';
import type { Db } from './db/client';
import { accounts, memberships, orgSecurity, orgs, passkeys, securityEvents, sessions, ssoProviders, twoFactors, users } from './db/schema';
import { InputError } from './org';
import { AuthError, can } from './session';
import { safeCell } from '../lib/data/csv.js';

type Role = 'owner' | 'gm' | 'admin' | 'floor' | 'accountant' | 'regional';
const groupWide = (role: string) => can(role, 'group.manage');

/** Changing how an account signs in (yours, or a member's) needs a sign-in or a second step this recent. */
export const FRESH_MS = 30 * 60e3;
export const isFresh = (s: SessionFacts, now = Date.now()) => now - Math.max(new Date(s.createdAt).getTime(), s.twoStepAt ? new Date(s.twoStepAt).getTime() : 0) <= FRESH_MS;

export const SESSION_HOURS = [8, 12, 24, 168, 720] as const;
export type Policy = { twoStep: 'off' | 'admins' | 'everyone'; ssoOnly: boolean; ssoJoin: 'invite' | 'floor' | 'gm'; sessionHours: number };
export const DEFAULT_POLICY: Policy = { twoStep: 'off', ssoOnly: false, ssoJoin: 'invite', sessionHours: 720 };

export async function policyFor(db: Db, orgId: string): Promise<Policy> {
  const [p] = await db.select().from(orgSecurity).where(eq(orgSecurity.orgId, orgId)).limit(1);
  return p ? { twoStep: p.twoStep, ssoOnly: p.ssoOnly, ssoJoin: p.ssoJoin, sessionHours: p.sessionHours } : DEFAULT_POLICY;
}

/** The group's company sign-in providers that may sign people in (their domain is proved). */
export async function verifiedProviders(db: Db, orgId: string) {
  const rows = await db.select({ providerId: ssoProviders.providerId }).from(ssoProviders).where(and(eq(ssoProviders.organizationId, orgId), eq(ssoProviders.domainVerified, true)));
  return rows.map((r) => r.providerId);
}

/* ------------------------------------------------------------------- the gate */

export type SessionFacts = { authMethod?: string | null; authProvider?: string | null; twoStepAt?: Date | string | null; createdAt: Date | string };
export type Gate = null | 'two_step' | 'enroll' | 'sso' | 'expired';

/** A passkey or a company sign-in already is a strong sign-in: no authenticator code on top. */
const strong = (s: SessionFacts) => s.authMethod === 'passkey' || s.authMethod === 'sso';

/** This account has two-step on and this session has not passed it yet. Such a session can do nothing but finish the second step. */
export const twoStepPending = (user: { twoFactorEnabled?: boolean | null }, s: SessionFacts) => !!user.twoFactorEnabled && !s.twoStepAt && !strong(s);

/**
 * What stands between this session and this group, if anything:
 *   two_step  the account's second step is still owed
 *   expired   the session is older than the group allows
 *   sso       the group takes company sign-in only (owners keep another way in, so a broken provider can't lock the group out)
 *   enroll    the group requires two-step for this role and the account has none
 */
export function gateFor(a: { user: { twoFactorEnabled?: boolean | null; anonymous?: boolean }; session: SessionFacts; role: Role; policy: Policy; providers: string[]; now?: number }): Gate {
  if (twoStepPending(a.user, a.session)) return 'two_step';
  if (a.user.anonymous) return null;
  const now = a.now ?? Date.now();
  if (now - new Date(a.session.createdAt).getTime() > a.policy.sessionHours * 3600e3) return 'expired';
  const viaCompany = a.session.authMethod === 'sso' && !!a.session.authProvider && a.providers.includes(a.session.authProvider);
  // An owner can always get in past company sign-in, so a broken provider cannot lock the group out. Asked of the one list, like every other owner-only rule.
  if (a.policy.ssoOnly && a.providers.length > 0 && !can(a.role, 'group.own') && !viaCompany) return 'sso';
  const must = a.policy.twoStep === 'everyone' || (a.policy.twoStep === 'admins' && groupWide(a.role));
  if (must && !(viaCompany || a.session.authMethod === 'passkey' || (a.user.twoFactorEnabled && a.session.twoStepAt))) return a.user.twoFactorEnabled ? 'two_step' : 'enroll';
  return null;
}

/**
 * The gate for one of a person's groups: that group's own rules and proved
 * providers, read and run through gateFor(). viewerAndGate uses it for the
 * group in view; anything that reads another of the person's groups in the
 * same request (an accountant's client list) must run it for that group too.
 */
export async function groupGate(db: Db, a: { orgId: string; role: Role; user: { twoFactorEnabled?: boolean | null; anonymous?: boolean }; session: SessionFacts; now?: number }): Promise<Gate> {
  const policy = await policyFor(db, a.orgId);
  // The group's providers matter only when a rule could turn on them.
  const providers = policy.ssoOnly || (policy.twoStep !== 'off' && a.session.authMethod === 'sso') ? await verifiedProviders(db, a.orgId) : [];
  return gateFor({ user: a.user, session: a.session, role: a.role, policy, providers, ...(a.now != null ? { now: a.now } : {}) });
}

export const GATE_MESSAGE: Record<Exclude<Gate, null>, string> = {
  two_step: 'Enter the code from your authenticator app to finish signing in.',
  enroll: 'This group requires two-step sign-in. Set it up to continue.',
  sso: 'This group uses company sign-in. Sign in with your company account to continue.',
  expired: 'Your session ended. Sign in to continue.',
};

/** Does any group this person belongs to require two-step for their role? Then they can't turn it off. */
export async function twoStepRequiredFor(db: Db, userId: string) {
  const rows = await db.select({ role: memberships.role, twoStep: orgSecurity.twoStep }).from(memberships).innerJoin(orgSecurity, eq(orgSecurity.orgId, memberships.orgId)).where(eq(memberships.userId, userId));
  return rows.some((r) => r.twoStep === 'everyone' || (r.twoStep === 'admins' && groupWide(r.role)));
}

/* ------------------------------------------------------------- your account */

type V = { userId: string; anonymous: boolean; orgId: string; role: Role };

export async function accountSecurity(db: Db, v: V, currentToken: string | null) {
  const [u] = await db.select({ email: users.email, verified: users.emailVerified, twoStep: users.twoFactorEnabled }).from(users).where(eq(users.id, v.userId)).limit(1);
  const accts = await db.select({ providerId: accounts.providerId, password: accounts.password }).from(accounts).where(eq(accounts.userId, v.userId));
  const keys = await db.select({ id: passkeys.id, name: passkeys.name, createdAt: passkeys.createdAt, synced: passkeys.backedUp }).from(passkeys).where(eq(passkeys.userId, v.userId)).orderBy(desc(passkeys.createdAt));
  const sess = await db.select().from(sessions).where(and(eq(sessions.userId, v.userId), sql`${sessions.expiresAt} > now()`)).orderBy(desc(sessions.updatedAt));
  const { deviceName } = await import('./auth-store');
  const events = await db.select().from(securityEvents).where(eq(securityEvents.userId, v.userId)).orderBy(desc(securityEvents.createdAt)).limit(30);
  const policy = await policyFor(db, v.orgId);
  return {
    email: v.anonymous ? null : u?.email ?? null,
    guest: v.anonymous,
    emailVerified: !!u?.verified,
    twoStep: !!u?.twoStep,
    hasPassword: accts.some((a) => a.providerId === 'credential' && !!a.password),
    google: accts.some((a) => a.providerId === 'google'),
    company: accts.some((a) => a.providerId !== 'credential' && a.providerId !== 'google'),
    passkeys: keys.map((k) => ({ id: k.id, name: k.name || 'Passkey', createdAt: k.createdAt, synced: k.synced })),
    // Never a session token: the id is enough to end one.
    devices: sess.map((s) => ({ id: s.id, device: deviceName(s.userAgent) ?? 'Unknown device', method: s.authMethod ?? null, signedIn: s.createdAt, lastSeen: s.updatedAt, current: s.token === currentToken })),
    events: events.map(eventOut),
    required: policy.twoStep === 'everyone' || (policy.twoStep === 'admins' && groupWide(v.role)),
  };
}

const eventOut = (e: typeof securityEvents.$inferSelect) => ({ id: e.id, action: e.action as SecurityAction, method: e.method, device: e.device, at: e.createdAt, userId: e.userId });

/** End one of your own sessions (a lost phone, a tablet you forgot to sign out of). */
export async function revokeDevice(db: Db, v: V, input: unknown, headers: Headers) {
  const p = z.object({ id: z.string().min(1).max(100) }).safeParse(input);
  if (!p.success) throw new InputError('Pick a device to sign out.');
  const gone = await db.delete(sessions).where(and(eq(sessions.id, p.data.id), eq(sessions.userId, v.userId))).returning({ id: sessions.id });
  if (!gone.length) throw new InputError('That device is already signed out.');
  await securityEvent(db, { userId: v.userId, action: 'session.revoked', headers });
  return { ok: true };
}

/* ---------------------------------------------------------------- the group */

const manage = (v: V) => { if (!groupWide(v.role)) throw new AuthError(403, 'Only an owner or admin can see the group’s security settings.'); };

const providerOut = (p: typeof ssoProviders.$inferSelect) => ({ providerId: p.providerId, kind: p.samlConfig ? 'saml' : 'oidc', issuer: p.issuer, domain: p.domain, verified: !!p.domainVerified });

async function memberIds(db: Db, orgId: string) {
  return (await db.select({ userId: memberships.userId }).from(memberships).where(eq(memberships.orgId, orgId))).map((m) => m.userId);
}

export async function orgSecurityView(db: Db, v: V) {
  const policy = await policyFor(db, v.orgId);
  const providers = (await db.select().from(ssoProviders).where(eq(ssoProviders.organizationId, v.orgId))).map(providerOut);
  const people = await db.select({ userId: memberships.userId, role: memberships.role, name: users.name, email: users.email, guest: users.isAnonymous, twoStep: users.twoFactorEnabled })
    .from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.orgId, v.orgId));
  const ids = people.map((p) => p.userId);
  const keyCounts = ids.length ? await db.select({ userId: passkeys.userId, n: sql<number>`count(*)::int` }).from(passkeys).where(inArray(passkeys.userId, ids)).groupBy(passkeys.userId) : [];
  const company = ids.length && providers.length ? await db.select({ userId: accounts.userId }).from(accounts).where(and(inArray(accounts.userId, ids), inArray(accounts.providerId, providers.map((p) => p.providerId)))) : [];
  const last = ids.length ? await db.select({ userId: securityEvents.userId, at: sql<Date>`max(${securityEvents.createdAt})` }).from(securityEvents).where(and(inArray(securityEvents.userId, ids), eq(securityEvents.action, 'sign-in'))).groupBy(securityEvents.userId) : [];
  return {
    role: v.role,
    canEdit: can(v.role, 'group.own') && !v.anonymous,
    policy,
    sessionHours: SESSION_HOURS,
    providers,
    people: people.map((p) => ({
      userId: p.userId, name: p.name || (p.guest ? 'Sample guest' : p.email), role: p.role, you: p.userId === v.userId,
      twoStep: !!p.twoStep, passkeys: keyCounts.find((k) => k.userId === p.userId)?.n ?? 0, company: company.some((c) => c.userId === p.userId),
      lastSignIn: last.find((l) => l.userId === p.userId)?.at ?? null,
      must: policy.twoStep === 'everyone' || (policy.twoStep === 'admins' && groupWide(p.role)),
    })),
  };
}

/** The group's security log: its own events and its members' account events, newest first. */
export async function orgSecurityLog(db: Db, v: V, limit = 200) {
  manage(v);
  const ids = await memberIds(db, v.orgId);
  const rows = await db.select().from(securityEvents).where(or(eq(securityEvents.orgId, v.orgId), ids.length ? inArray(securityEvents.userId, ids) : sql`false`)).orderBy(desc(securityEvents.createdAt)).limit(limit);
  const names = ids.length ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, ids)) : [];
  return rows.map((e) => ({ ...eventOut(e), who: names.find((n) => n.id === e.userId)?.name || names.find((n) => n.id === e.userId)?.email || null, ip: e.ip, detail: e.detail }));
}

const csvCell = safeCell as (v: unknown) => string;
export function securityCsv(rows: Awaited<ReturnType<typeof orgSecurityLog>>) {
  return [['time', 'person', 'event', 'method', 'device', 'ip'], ...rows.map((r) => [new Date(r.at).toISOString(), r.who, r.action, r.method, r.device, r.ip])].map((l) => l.map(csvCell).join(',')).join('\n');
}

const policyBody = z.object({
  twoStep: z.enum(['off', 'admins', 'everyone']),
  ssoOnly: z.boolean(),
  ssoJoin: z.enum(['invite', 'floor', 'gm']),
  sessionHours: z.number().int().refine((h) => (SESSION_HOURS as readonly number[]).includes(h), 'Pick one of the listed session lengths.'),
});

/**
 * An owner changes the group's sign-in rules. Two guards against locking the
 * group out: the owner must already meet a two-step rule before turning it on,
 * and "company sign-in only" needs a provider whose domain is proved.
 */
export async function setPolicy(db: Db, v: V, input: unknown, session: SessionFacts & { twoFactorEnabled?: boolean | null }, headers: Headers) {
  if (!can(v.role, 'group.own') || v.anonymous) throw new AuthError(403, 'Only an owner can change the group’s sign-in rules.');
  const p = policyBody.safeParse(input);
  if (!p.success) throw new InputError(p.error.issues[0]?.message || 'Those settings aren’t valid.');
  const before = await policyFor(db, v.orgId);
  const providers = await verifiedProviders(db, v.orgId);
  if (p.data.ssoOnly && !providers.length) throw new InputError('Add your company sign-in and prove your domain before making it the only way in.');
  // The owner's own session must pass the new rules, or saving them would shut the owner out.
  const mine = gateFor({ user: { twoFactorEnabled: session.twoFactorEnabled }, session: { ...session, createdAt: new Date() }, role: 'owner', policy: p.data, providers });
  if (mine === 'enroll' || mine === 'two_step') throw new InputError('Turn on two-step sign-in for yourself first, so you can’t lock yourself out.');
  await db.insert(orgSecurity).values({ orgId: v.orgId, ...p.data, updatedBy: v.userId }).onConflictDoUpdate({ target: orgSecurity.orgId, set: { ...p.data, updatedBy: v.userId, updatedAt: new Date() } });
  const changed = (Object.keys(p.data) as (keyof Policy)[]).filter((k) => p.data[k] !== before[k]);
  if (changed.length) await securityEvent(db, { userId: v.userId, orgId: v.orgId, action: 'policy.changed', headers, detail: Object.fromEntries(changed.map((k) => [k, p.data[k]])) });
  return { policy: p.data };
}

/**
 * An owner resets a member's two-step sign-in (a lost phone and no backup
 * codes). The member is signed out everywhere and told by account mail; if the
 * group requires two-step they set it up again at their next sign-in.
 *
 * Guards: owner only, with a recent sign-in; never yourself (use your backup
 * codes); and never someone who runs another group, since that would weaken an
 * account this group does not own.
 */
export async function resetMemberTwoStep(db: Db, v: V, input: unknown, session: SessionFacts, headers: Headers) {
  if (!can(v.role, 'group.own') || v.anonymous) throw new AuthError(403, 'Only an owner can reset someone’s two-step sign-in.');
  const p = z.object({ userId: z.string().min(1).max(100) }).safeParse(input);
  if (!p.success) throw new InputError('Pick a person.');
  if (!isFresh(session)) throw new AuthError(403, 'For your security, sign in again before resetting someone’s two-step sign-in.', 'confirm');
  if (p.data.userId === v.userId) throw new InputError('To reset your own, use a backup code, then turn two-step off and on again.');
  const [m] = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.orgId, v.orgId), eq(memberships.userId, p.data.userId))).limit(1);
  if (!m) throw new InputError('That person isn’t in this group.');
  const [u] = await db.select({ email: users.email, twoStep: users.twoFactorEnabled, guest: users.isAnonymous }).from(users).where(eq(users.id, p.data.userId)).limit(1);
  if (!u?.twoStep) throw new InputError('That person doesn’t have two-step sign-in on.');
  const elsewhere = await db.select({ role: memberships.role }).from(memberships).innerJoin(orgs, eq(orgs.id, memberships.orgId))
    .where(and(eq(memberships.userId, p.data.userId), sql`${memberships.orgId} <> ${v.orgId}`, eq(orgs.sample, false)));
  if (elsewhere.some((e) => groupWide(e.role))) throw new InputError('This person also runs another group, so their two-step can’t be reset from here. They can use a backup code.');
  await db.transaction(async (tx) => {
    await tx.delete(twoFactors).where(eq(twoFactors.userId, p.data.userId));
    await tx.update(users).set({ twoFactorEnabled: false }).where(eq(users.id, p.data.userId));
    await tx.delete(sessions).where(eq(sessions.userId, p.data.userId));
  });
  await securityEvent(db, { userId: p.data.userId, orgId: v.orgId, action: 'two-step.reset', headers, detail: { by: v.userId } });
  if (!u.guest) {
    const [o] = await db.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, v.orgId)).limit(1);
    const { MAIL, sendAccountMail } = await import('./account-mail');
    await sendAccountMail({ to: u.email, ...MAIL.twoStepReset(o?.name ?? 'your group') });
  }
  return { ok: true };
}

/* ----------------------------------------------------------- company sign-in */

/** Which company sign-in, if any, an email address belongs to. Says nothing about whether the address has an account. */
export async function companyFor(db: Db, email: string) {
  const domain = email.trim().toLowerCase().split('@')[1];
  if (!domain) return null;
  const rows = await db.select({ providerId: ssoProviders.providerId, domain: ssoProviders.domain, orgId: ssoProviders.organizationId, name: orgs.name })
    .from(ssoProviders).leftJoin(orgs, sql`${orgs.id}::text = ${ssoProviders.organizationId}`).where(eq(ssoProviders.domainVerified, true));
  const hit = rows.find((r) => r.domain.toLowerCase().split(',').map((d) => d.trim()).includes(domain));
  return hit ? { providerId: hit.providerId, name: hit.name ?? domain } : null;
}

/** After a company sign-in: join the provider's group if its rules let colleagues in without an invite. Safe to run on every sign-in. */
export async function joinFromCompany(db: Db, userId: string, providerId: string) {
  const [p] = await db.select({ orgId: ssoProviders.organizationId, verified: ssoProviders.domainVerified }).from(ssoProviders).where(eq(ssoProviders.providerId, providerId)).limit(1);
  if (!p?.orgId || !p.verified) return false;
  const policy = await policyFor(db, p.orgId);
  if (policy.ssoJoin === 'invite') return false;
  const added = await db.insert(memberships).values({ orgId: p.orgId, userId, role: policy.ssoJoin, rooms: null }).onConflictDoNothing().returning({ userId: memberships.userId });
  if (added.length) await securityEvent(db, { userId, orgId: p.orgId, action: 'sso.joined', method: 'sso', detail: { role: policy.ssoJoin } });
  return added.length > 0;
}
