// Automatic adding and removing of people from a group's identity provider
// (SCIM 2.0, the protocol Okta, Microsoft Entra and others speak). When HR
// closes someone's work account, the provider tells Coversight and that person
// is out of the group and signed out within minutes, with nobody remembering
// to do it.
//
// What the provider may do, and nothing more:
//   - only for a group whose email domain is proved (company sign-in is live)
//   - only people at that domain: it can never pull in an outside account
//   - add a person to this group as a floor manager or GM (the group's
//     "joins without an invite" rule), remove them, put them back
//   - never touch an owner: owners are managed in Coversight, so a mistake at
//     the provider can't lock the group out
//   - never delete an account, change an email or read anything but the people
//     it manages
//
// The provider proves itself with one long secret per group, made by an owner,
// shown once and stored only as a hash. No migration: the secret's hash and
// each managed person's record live in `verifications`, like the rest of the
// sign-in store (server/auth-store.ts).
import { createHash, randomBytes } from 'node:crypto';

import { and, eq, inArray, like } from 'drizzle-orm';
import { z } from 'zod';

import { securityEvent } from './auth-store';
import type { Db } from './db/client';
import { handOver } from './handover';
import { memberships, sessions, ssoProviders, users, verifications } from './db/schema';
import { InputError } from './org';
import { isFresh, policyFor, type SessionFacts } from './security';
import { AuthError, can } from './session';

type V = { userId: string; anonymous: boolean; orgId: string; role: string };
type Role = 'floor' | 'gm';

const FOREVER = () => new Date(Date.now() + 50 * 365 * 864e5);
const tokenKey = (orgId: string) => `scim-token:${orgId}`;
const personKey = (orgId: string, userId: string) => `scim-user:${orgId}:${userId}`;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';

/* ------------------------------------------------------------- owner's side */

const owner = (v: V) => { if (!can(v.role, 'group.own') || v.anonymous) throw new AuthError(403, 'Only an owner can set up automatic adding and removing of people.'); };

async function domains(db: Db, orgId: string) {
  const rows = await db.select({ domain: ssoProviders.domain }).from(ssoProviders).where(and(eq(ssoProviders.organizationId, orgId), eq(ssoProviders.domainVerified, true)));
  return rows.flatMap((r) => r.domain.toLowerCase().split(',').map((d) => d.trim())).filter(Boolean);
}

export async function scimStatus(db: Db, v: V, base: string) {
  owner(v);
  const [t] = await db.select({ createdAt: verifications.createdAt }).from(verifications).where(eq(verifications.identifier, tokenKey(v.orgId))).limit(1);
  const managed = await db.select({ id: verifications.id }).from(verifications).where(like(verifications.identifier, `scim-user:${v.orgId}:%`));
  return { on: !!t, since: t?.createdAt ?? null, endpoint: `${base}/api/scim/v2`, managed: managed.length, ready: (await domains(db, v.orgId)).length > 0 };
}

/** Make (or replace) the group's secret. Returned once, never stored readable. */
export async function scimNewToken(db: Db, v: V, session: SessionFacts, headers: Headers, base: string) {
  owner(v);
  if (!isFresh(session)) throw new AuthError(403, 'For your security, sign in again before making this secret.', 'confirm');
  if (!(await domains(db, v.orgId)).length) throw new InputError('Set up company sign-in and prove your domain first. Only people at a proved domain can be added automatically.');
  const token = `cvscim_${randomBytes(32).toString('base64url')}`;
  await db.transaction(async (tx) => {
    await tx.delete(verifications).where(eq(verifications.identifier, tokenKey(v.orgId)));
    await tx.insert(verifications).values({ id: crypto.randomUUID(), identifier: tokenKey(v.orgId), value: hash(token), expiresAt: FOREVER() });
  });
  await securityEvent(db, { userId: v.userId, orgId: v.orgId, action: 'scim.on', headers });
  return { token, ...(await scimStatus(db, v, base)) };
}

/** Turn it off: the secret stops working at once. The people it added stay until an owner removes them. */
export async function scimOff(db: Db, v: V, headers: Headers, base: string) {
  owner(v);
  const gone = await db.delete(verifications).where(eq(verifications.identifier, tokenKey(v.orgId))).returning({ id: verifications.id });
  if (gone.length) await securityEvent(db, { userId: v.userId, orgId: v.orgId, action: 'scim.off', headers });
  return scimStatus(db, v, base);
}

/** Everything SCIM kept for a group, for when the group is deleted. */
export async function forgetScim(db: Db, orgId: string) {
  await db.delete(verifications).where(eq(verifications.identifier, tokenKey(orgId)));
  await db.delete(verifications).where(like(verifications.identifier, `scim-user:${orgId}:%`));
}

/* ---------------------------------------------------------- provider's side */

/** Which group this request's secret belongs to, or null. */
export async function scimOrg(db: Db, authorization: string | null) {
  const m = /^Bearer\s+(cvscim_[A-Za-z0-9_-]{20,100})$/.exec(authorization ?? '');
  if (!m) return null;
  const [row] = await db.select({ identifier: verifications.identifier }).from(verifications).where(and(like(verifications.identifier, 'scim-token:%'), eq(verifications.value, hash(m[1]!)))).limit(1);
  return row ? row.identifier.slice('scim-token:'.length) : null;
}

export type ScimReply = { status: number; body?: unknown };
const fail = (status: number, detail: string, scimType?: string): ScimReply => ({ status, body: { schemas: [ERROR], status: String(status), ...(scimType ? { scimType } : {}), detail } });

type Mark = { externalId: string | null; role: Role };
type Person = { id: string; email: string; name: string; mark: Mark; active: boolean; owner: boolean };

const readMark = (value: string): Mark => {
  try { const j = JSON.parse(value) as Partial<Mark>; return { externalId: typeof j.externalId === 'string' ? j.externalId : null, role: j.role === 'gm' ? 'gm' : 'floor' }; } catch { return { externalId: null, role: 'floor' }; }
};

/** The people this provider manages in this group. */
async function managed(db: Db, orgId: string, onlyId?: string): Promise<Person[]> {
  const marks = await db.select({ identifier: verifications.identifier, value: verifications.value }).from(verifications)
    .where(onlyId ? eq(verifications.identifier, personKey(orgId, onlyId)) : like(verifications.identifier, `scim-user:${orgId}:%`));
  const ids = marks.map((m) => m.identifier.slice(`scim-user:${orgId}:`.length));
  if (!ids.length) return [];
  const us = await db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(inArray(users.id, ids));
  const ms = await db.select({ userId: memberships.userId, role: memberships.role }).from(memberships).where(and(eq(memberships.orgId, orgId), inArray(memberships.userId, ids)));
  return us.map((u) => {
    const m = ms.find((x) => x.userId === u.id);
    return { id: u.id, email: u.email, name: u.name, mark: readMark(marks.find((k) => k.identifier.endsWith(`:${u.id}`))!.value), active: !!m, owner: m?.role === 'owner' };
  }).sort((a, b) => a.email.localeCompare(b.email));
}

const out = (p: Person, base: string) => ({
  schemas: [USER],
  id: p.id,
  ...(p.mark.externalId ? { externalId: p.mark.externalId } : {}),
  userName: p.email,
  displayName: p.name,
  name: { formatted: p.name },
  emails: [{ value: p.email, primary: true }],
  active: p.active,
  meta: { resourceType: 'User', location: `${base}/api/scim/v2/Users/${p.id}` },
});

const saveMark = async (db: Db, orgId: string, userId: string, mark: Mark) => {
  await db.delete(verifications).where(eq(verifications.identifier, personKey(orgId, userId)));
  await db.insert(verifications).values({ id: crypto.randomUUID(), identifier: personKey(orgId, userId), value: JSON.stringify(mark), expiresAt: FOREVER() });
};

/** Providers send true, false, "True" or "False". */
const bool = (v: unknown) => (typeof v === 'boolean' ? v : typeof v === 'string' && /^(true|false)$/i.test(v) ? v.toLowerCase() === 'true' : undefined);

const userBody = z.object({
  userName: z.string().max(320).optional(),
  externalId: z.string().max(200).optional(),
  displayName: z.string().max(200).optional(),
  name: z.object({ formatted: z.string().max(200).optional(), givenName: z.string().max(100).optional(), familyName: z.string().max(100).optional() }).partial().optional(),
  emails: z.array(z.object({ value: z.string().max(320), primary: z.boolean().optional() }).passthrough()).max(10).optional(),
  active: z.unknown().optional(),
}).passthrough();

const emailOf = (b: z.infer<typeof userBody>) => {
  const e = (b.emails?.find((x) => x.primary) ?? b.emails?.[0])?.value ?? b.userName ?? '';
  return e.trim().toLowerCase();
};
const nameOf = (b: z.infer<typeof userBody>, email: string) => (b.displayName || b.name?.formatted || [b.name?.givenName, b.name?.familyName].filter(Boolean).join(' ') || email.split('@')[0]!).trim().slice(0, 200);

/** In or out of the group. Out also ends every session, so a closed work account can't keep a tab open. */
async function setActive(db: Db, orgId: string, p: Person, active: boolean): Promise<ScimReply | null> {
  if (p.active === active) return null;
  if (p.owner) {
    await securityEvent(db, { userId: p.id, orgId, action: 'scim.refused', method: 'scim', detail: { reason: 'owner' } });
    return fail(403, 'Owners are managed in Coversight, not by the identity provider.');
  }
  if (active) {
    await db.insert(memberships).values({ orgId, userId: p.id, role: p.mark.role, rooms: null }).onConflictDoNothing();
    await securityEvent(db, { userId: p.id, orgId, action: 'scim.added', method: 'scim', detail: { role: p.mark.role } });
  } else {
    const [m] = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, p.id))).limit(1);
    // Remember the role they had, so being put back restores it (never above GM).
    if (m) await saveMark(db, orgId, p.id, { ...p.mark, role: m.role === 'gm' || m.role === 'admin' ? 'gm' : 'floor' });
    await db.delete(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, p.id)));
    await db.delete(sessions).where(eq(sessions.userId, p.id));
    // As for a removal on the Team page: open work that names them reads "no owner", and the group's managers are told.
    if (m) await handOver(db, { orgId, userId: null }, p.id, null);
    await securityEvent(db, { userId: p.id, orgId, action: 'scim.removed', method: 'scim' });
  }
  return null;
}

async function create(db: Db, orgId: string, raw: unknown, base: string): Promise<ScimReply> {
  const b = userBody.safeParse(raw);
  if (!b.success) return fail(400, 'That user record isn’t valid.', 'invalidSyntax');
  const email = emailOf(b.data);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(400, 'userName must be the person’s work email address.', 'invalidValue');
  if (!(await domains(db, orgId)).includes(email.split('@')[1]!)) return fail(400, 'Only people at this group’s proved email domain can be added.', 'invalidValue');
  let [u] = await db.select({ id: users.id, verified: users.emailVerified }).from(users).where(eq(users.email, email)).limit(1);
  // An account whose address was never proved could have been made by anyone who typed that address: never hand it a seat.
  if (u && !u.verified) return fail(409, 'That address has a Coversight account that hasn’t confirmed its email yet. They sign in and confirm it first.', 'uniqueness');
  if (u && (await managed(db, orgId, u.id)).length) return fail(409, 'That person is already managed here.', 'uniqueness');
  if (!u) {
    // The provider vouches for an address at a domain the group proved it owns.
    [u] = await db.insert(users).values({ id: crypto.randomUUID(), email, name: nameOf(b.data, email), emailVerified: true }).returning({ id: users.id, verified: users.emailVerified });
  }
  const policy = await policyFor(db, orgId);
  await saveMark(db, orgId, u!.id, { externalId: b.data.externalId ?? null, role: policy.ssoJoin === 'gm' ? 'gm' : 'floor' });
  const [p] = await managed(db, orgId, u!.id);
  if (bool(b.data.active) !== false) { const refused = await setActive(db, orgId, p!, true); if (refused) return refused; }
  return { status: 201, body: out((await managed(db, orgId, u!.id))[0]!, base) };
}

/** Apply a full record (PUT) or the fields a PATCH touched. An email can't be changed from the provider. */
async function change(db: Db, orgId: string, p: Person, next: { email?: string; externalId?: string; active?: boolean }, base: string): Promise<ScimReply> {
  if (next.email !== undefined && next.email !== p.email) return fail(400, 'A person’s email can’t be changed from the identity provider. Remove them and add the new address.', 'mutability');
  if (next.externalId !== undefined && next.externalId !== p.mark.externalId) { p.mark = { ...p.mark, externalId: next.externalId }; await saveMark(db, orgId, p.id, p.mark); }
  if (next.active !== undefined) { const refused = await setActive(db, orgId, p, next.active); if (refused) return refused; }
  return { status: 200, body: out((await managed(db, orgId, p.id))[0]!, base) };
}

const patchBody = z.object({
  schemas: z.array(z.string()).optional(),
  Operations: z.array(z.object({ op: z.string(), path: z.string().optional(), value: z.unknown().optional() })).min(1).max(50),
});

function patchFields(raw: unknown): { email?: string; externalId?: string; active?: boolean } | null {
  const b = patchBody.safeParse(raw);
  if (!b.success || (b.data.schemas && !b.data.schemas.includes(PATCH))) return null;
  const next: { email?: string; externalId?: string; active?: boolean } = {};
  const take = (key: string, value: unknown) => {
    const k = key.toLowerCase();
    if (k === 'active') { const a = bool(value); if (a !== undefined) next.active = a; }
    else if (k === 'externalid' && typeof value === 'string') next.externalId = value.slice(0, 200);
    else if ((k === 'username' || k === 'emails[type eq "work"].value' || k === 'emails[primary eq true].value') && typeof value === 'string') next.email = value.trim().toLowerCase();
    // Names and everything else: accepted and ignored, so a provider's routine sync never fails.
  };
  for (const op of b.data.Operations) {
    const kind = op.op.toLowerCase();
    if (kind !== 'replace' && kind !== 'add') continue;
    if (op.path) take(op.path, op.value);
    else if (op.value && typeof op.value === 'object') for (const [k, v] of Object.entries(op.value as Record<string, unknown>)) take(k, v);
  }
  return next;
}

const FILTER = /^\s*(userName|externalId|emails\.value|emails\[type eq "work"\]\.value)\s+eq\s+"([^"]{0,320})"\s*$/i;

/** One request from the provider, already matched to its group. */
export async function scimHandle(db: Db, orgId: string, method: string, path: string[], query: URLSearchParams, raw: unknown, base: string): Promise<ScimReply> {
  const [kind, id, extra] = path;
  if (extra) return fail(404, 'Not found.');
  if (method === 'GET' && kind === 'ServiceProviderConfig' && !id) {
    return { status: 200, body: {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 }, filter: { supported: true, maxResults: 200 },
      changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false },
      authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'The secret an owner makes in Coversight, Settings, Security.' }],
    } };
  }
  if (method === 'GET' && kind === 'ResourceTypes' && !id) {
    return { status: 200, body: { schemas: [LIST], totalResults: 1, startIndex: 1, itemsPerPage: 1, Resources: [{ schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'User', name: 'User', endpoint: '/Users', schema: USER }] } };
  }
  if (method === 'GET' && kind === 'Schemas' && !id) return { status: 200, body: { schemas: [LIST], totalResults: 0, startIndex: 1, itemsPerPage: 0, Resources: [] } };
  // Roles are set in Coversight, not by provider groups: an empty list keeps a provider's group sync quiet.
  if (kind === 'Groups') return method === 'GET' && !id ? { status: 200, body: { schemas: [LIST], totalResults: 0, startIndex: 1, itemsPerPage: 0, Resources: [] } } : fail(method === 'GET' ? 404 : 501, 'Groups aren’t used: roles are set in Coversight.');
  if (kind !== 'Users') return fail(404, 'Not found.');

  if (!id) {
    if (method === 'POST') return create(db, orgId, raw, base);
    if (method !== 'GET') return fail(405, 'Not allowed.');
    let all = await managed(db, orgId);
    const f = query.get('filter');
    if (f) {
      const m = FILTER.exec(f);
      if (!m) return fail(400, 'Only filters like userName eq "a@b.com" or externalId eq "…" are supported.', 'invalidFilter');
      const want = m[2]!;
      all = m[1]!.toLowerCase() === 'externalid' ? all.filter((p) => p.mark.externalId === want) : all.filter((p) => p.email === want.toLowerCase());
    }
    const start = Math.max(1, Number(query.get('startIndex')) || 1);
    const count = Math.min(200, Math.max(0, query.get('count') === null ? 100 : Number(query.get('count')) || 0));
    const page = all.slice(start - 1, start - 1 + count);
    return { status: 200, body: { schemas: [LIST], totalResults: all.length, startIndex: start, itemsPerPage: page.length, Resources: page.map((p) => out(p, base)) } };
  }

  const [p] = await managed(db, orgId, id);
  if (!p) return fail(404, 'No such person.');
  if (method === 'GET') return { status: 200, body: out(p, base) };
  if (method === 'PUT') {
    const b = userBody.safeParse(raw);
    if (!b.success) return fail(400, 'That user record isn’t valid.', 'invalidSyntax');
    return change(db, orgId, p, { email: emailOf(b.data) || undefined, externalId: b.data.externalId, active: bool(b.data.active) }, base);
  }
  if (method === 'PATCH') {
    const next = patchFields(raw);
    if (!next) return fail(400, 'That change isn’t valid.', 'invalidSyntax');
    return change(db, orgId, p, next, base);
  }
  if (method === 'DELETE') {
    const refused = await setActive(db, orgId, p, false);
    if (refused) return refused;
    await db.delete(verifications).where(eq(verifications.identifier, personKey(orgId, p.id)));
    return { status: 204 };
  }
  return fail(405, 'Not allowed.');
}
