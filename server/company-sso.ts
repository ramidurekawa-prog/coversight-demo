// A group's company sign-in (OIDC or SAML), set up by an owner from Settings.
// The owner names their email domain and their identity provider; Coversight
// gives back the callback address to paste into the provider and a DNS record
// that proves the domain is theirs. Nobody is signed in through the provider
// until that record is found. The provider's secret is stored sealed
// (server/db/sealed.ts) and never returned.
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { getAuth } from './auth';
import { securityEvent } from './auth-store';
import type { Db } from './db/client';
import { sealKeyReady, SealKeyError } from './db/sealed';
import { orgSecurity, ssoProviders, verifications } from './db/schema';
import { InputError } from './org';
import { AuthError, can } from './session';

type V = { userId: string; anonymous: boolean; orgId: string; role: string };

const TOKEN_PREFIX = 'coversight-verify';
const owner = (v: V) => { if (!can(v.role, 'group.own') || v.anonymous) throw new AuthError(403, 'Only an owner can set up company sign-in.'); };

const domainField = z.string().trim().toLowerCase().max(253).regex(/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/, 'Enter your email domain, like yourgroup.com.');
/** Mail anyone can sign up for: no group can claim these. */
const PUBLIC_MAIL = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com']);

const oidcBody = z.object({
  kind: z.literal('oidc'),
  domain: domainField,
  issuer: z.string().trim().url().max(500),
  clientId: z.string().trim().min(1).max(500),
  clientSecret: z.string().min(1).max(2000),
});
const samlBody = z.object({
  kind: z.literal('saml'),
  domain: domainField,
  /** The identity provider's entity ID. */
  issuer: z.string().trim().min(1).max(500),
  entryPoint: z.string().trim().url().max(1000),
  cert: z.string().trim().min(100).max(20000),
  /** Where the provider takes sign-out requests (single logout). Optional: without it, signing out here leaves the provider signed in. */
  logoutUrl: z.string().trim().url().max(1000).optional().or(z.literal('').transform(() => undefined)),
});
const body = z.discriminatedUnion('kind', [oidcBody, samlBody]);

const trusted = () => (process.env.SSO_TRUSTED_ORIGINS ?? '').split(',').map((x) => x.trim()).filter(Boolean);

function privateAddress(ip: string) {
  if (isIP(ip) === 6) { const x = ip.toLowerCase(); return x === '::1' || x === '::' || x.startsWith('fc') || x.startsWith('fd') || x.startsWith('fe80') || x.startsWith('::ffff:'); }
  const [a, b] = ip.split('.').map(Number) as [number, number];
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
}

/** The server only ever calls an identity provider on the public internet over https (or one the operator listed). */
async function assertPublic(url: string, what: string) {
  let u: URL;
  try { u = new URL(url); } catch { throw new InputError(`${what} isn’t a web address.`); }
  if (trusted().includes(u.origin)) return u;
  if (u.protocol !== 'https:') throw new InputError(`${what} must start with https://.`);
  if (isIP(u.hostname.replace(/^\[|\]$/g, ''))) throw new InputError(`${what} must be a host name, not a number address.`);
  const found = await lookup(u.hostname, { all: true }).catch(() => []);
  if (!found.length || found.some((f) => privateAddress(f.address))) throw new InputError(`${what} can’t be reached from the public internet.`);
  return u;
}

let fetcher: typeof fetch = (...a) => fetch(...a);
/** Tests stand in for the identity provider. */
export function setSsoFetch(f: typeof fetch | null) { fetcher = f ?? ((...a) => fetch(...a)); }

/** Read the provider's own description of itself, so the owner only types the issuer. */
async function discover(issuer: string) {
  const base = issuer.replace(/\/+$/, '');
  await assertPublic(base, 'The issuer address');
  let doc: Record<string, unknown>;
  try {
    const res = await fetcher(`${base}/.well-known/openid-configuration`, { redirect: 'error', signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(String(res.status));
    const text = await res.text();
    if (text.length > 100_000) throw new Error('too large');
    doc = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new InputError('Couldn’t read that identity provider. Check the issuer address: it is the one that has /.well-known/openid-configuration after it.');
  }
  const str = (k: string) => (typeof doc[k] === 'string' ? (doc[k] as string) : '');
  if (str('issuer').replace(/\/+$/, '') !== base) throw new InputError('That identity provider describes itself with a different issuer address. Copy the issuer exactly as your provider shows it.');
  const out = { authorizationEndpoint: str('authorization_endpoint'), tokenEndpoint: str('token_endpoint'), jwksEndpoint: str('jwks_uri'), userInfoEndpoint: str('userinfo_endpoint') || undefined };
  if (!out.authorizationEndpoint || !out.tokenEndpoint || !out.jwksEndpoint) throw new InputError('That identity provider didn’t list its sign-in addresses.');
  for (const [k, v] of Object.entries(out)) if (v) await assertPublic(v, `The provider’s ${k}`);
  return out;
}

const recordFor = (providerId: string, domain: string, token: string) => ({ type: 'TXT', name: `_${TOKEN_PREFIX}-${providerId}.${domain}`, value: `_${TOKEN_PREFIX}-${providerId}=${token}` });

async function mine(db: Db, v: V, providerId: unknown) {
  if (typeof providerId !== 'string') throw new InputError('Pick a provider.');
  const [p] = await db.select().from(ssoProviders).where(and(eq(ssoProviders.providerId, providerId), eq(ssoProviders.organizationId, v.orgId))).limit(1);
  if (!p) throw new InputError('That company sign-in isn’t set up for this group.');
  return p;
}

/** What the owner pastes into their identity provider, and the DNS record that proves the domain. */
export async function setupDetails(db: Db, v: V, providerId: string) {
  owner(v);
  const p = await mine(db, v, providerId);
  const base = `${getAuth().options.baseURL}${getAuth().options.basePath ?? '/api/auth'}`;
  const [pending] = await db.select({ value: verifications.value }).from(verifications).where(eq(verifications.identifier, `_${TOKEN_PREFIX}-${p.providerId}`)).limit(1);
  return {
    providerId: p.providerId,
    kind: p.samlConfig ? 'saml' : 'oidc',
    domain: p.domain,
    verified: !!p.domainVerified,
    callback: p.samlConfig ? `${base}/sso/saml2/sp/acs/${p.providerId}` : `${base}/sso/callback/${p.providerId}`,
    metadata: p.samlConfig ? `${base}/sso/saml2/sp/metadata?providerId=${encodeURIComponent(p.providerId)}` : null,
    /** Where the provider sends "this person signed out" (single logout), for SAML. */
    logout: p.samlConfig ? `${base}/sso/saml2/sp/slo/${p.providerId}` : null,
    record: !p.domainVerified && pending ? recordFor(p.providerId, p.domain, pending.value) : null,
  };
}

export async function addCompanySignIn(db: Db, v: V, input: unknown, headers: Headers) {
  owner(v);
  if (!sealKeyReady()) throw new SealKeyError();
  const p = body.safeParse(input);
  if (!p.success) throw new InputError(p.error.issues[0]?.message || 'Those details aren’t valid.');
  const d = p.data;
  if (PUBLIC_MAIL.has(d.domain)) throw new InputError('Use your company’s own email domain. A public mail service can’t be claimed.');
  const taken = (await db.select({ domain: ssoProviders.domain, org: ssoProviders.organizationId, verified: ssoProviders.domainVerified }).from(ssoProviders)).filter((x) => x.domain.toLowerCase() === d.domain);
  if (taken.some((x) => x.org === v.orgId)) throw new InputError('This group already has company sign-in for that domain. Remove it first to change it.');
  if (taken.some((x) => x.verified)) throw new InputError('Another group has already proved that domain.');
  const providerId = `cs-${randomBytes(6).toString('hex')}`;
  const auth = getAuth();
  try {
    if (d.kind === 'oidc') {
      const endpoints = await discover(d.issuer);
      await auth.api.registerSSOProvider({ headers, body: { providerId, issuer: d.issuer.replace(/\/+$/, ''), domain: d.domain, oidcConfig: { clientId: d.clientId, clientSecret: d.clientSecret, skipDiscovery: true, pkce: true, scopes: ['openid', 'email', 'profile'], ...endpoints } } });
    } else {
      await assertPublic(d.entryPoint, 'The sign-in address');
      if (d.logoutUrl) await assertPublic(d.logoutUrl, 'The sign-out address');
      await auth.api.registerSSOProvider({ headers, body: { providerId, issuer: d.issuer, domain: d.domain, samlConfig: { entryPoint: d.entryPoint, cert: d.cert, wantAssertionsSigned: true, idpMetadata: { entityID: d.issuer, cert: d.cert, singleSignOnService: [{ Binding: 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect', Location: d.entryPoint }], ...(d.logoutUrl ? { singleLogoutService: [{ Binding: 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect', Location: d.logoutUrl }] } : {}) } } } });
    }
  } catch (err) {
    if ((err as { name?: string }).name === 'InputError') throw err;
    throw new InputError((err as { body?: { message?: string } }).body?.message || 'Couldn’t save that company sign-in. Check the details and try again.');
  }
  // The library has no notion of our groups: bind the provider to this one here.
  await db.update(ssoProviders).set({ organizationId: v.orgId }).where(eq(ssoProviders.providerId, providerId));
  await securityEvent(db, { userId: v.userId, orgId: v.orgId, action: 'sso.added', method: d.kind, headers, detail: { domain: d.domain } });
  return setupDetails(db, v, providerId);
}

let txt: (name: string) => Promise<string[][]> = async (name) => (await import('node:dns/promises')).resolveTxt(name);
/** Tests answer the DNS question. */
export function setTxtResolver(f: typeof txt | null) { txt = f ?? (async (name) => (await import('node:dns/promises')).resolveTxt(name)); }

/** Look for the DNS record. Only then may the provider sign anyone in. */
export async function verifyCompanyDomain(db: Db, v: V, input: unknown, headers: Headers) {
  owner(v);
  const p = await mine(db, v, (input as { providerId?: unknown } | null)?.providerId);
  if (p.domainVerified) return setupDetails(db, v, p.providerId);
  const id = `_${TOKEN_PREFIX}-${p.providerId}`;
  let [pending] = await db.select().from(verifications).where(eq(verifications.identifier, id)).limit(1);
  if (!pending || pending.expiresAt < new Date()) {
    // The week to add the record ran out: start a new one, and say so.
    await db.delete(verifications).where(eq(verifications.identifier, id));
    [pending] = await db.insert(verifications).values({ id: crypto.randomUUID(), identifier: id, value: randomBytes(18).toString('base64url'), expiresAt: new Date(Date.now() + 7 * 864e5) }).returning();
    throw new InputError('The old record expired. Add the new one shown here, then check again.');
  }
  const want = recordFor(p.providerId, p.domain, pending.value);
  const found = (await txt(want.name).catch(() => [] as string[][])).map((r) => r.join('').trim());
  if (!found.some((r) => r === want.value || r === pending!.value)) throw new InputError('That record isn’t showing up yet. DNS changes can take up to an hour; check again in a few minutes.');
  // One group per domain: if another group proved it in the meantime, this one loses.
  const others = (await db.select({ domain: ssoProviders.domain, id: ssoProviders.providerId, verified: ssoProviders.domainVerified }).from(ssoProviders)).filter((x) => x.domain.toLowerCase() === p.domain.toLowerCase() && x.id !== p.providerId && x.verified);
  if (others.length) throw new InputError('Another group has already proved that domain.');
  await db.update(ssoProviders).set({ domainVerified: true }).where(eq(ssoProviders.providerId, p.providerId));
  await db.delete(verifications).where(eq(verifications.identifier, id));
  await securityEvent(db, { userId: v.userId, orgId: v.orgId, action: 'sso.verified', headers, detail: { domain: p.domain } });
  return setupDetails(db, v, p.providerId);
}

/** Remove a provider. "Company sign-in only" goes off with the last proved one, so nobody is locked out. */
export async function removeCompanySignIn(db: Db, v: V, input: unknown, headers: Headers) {
  owner(v);
  const p = await mine(db, v, (input as { providerId?: unknown } | null)?.providerId);
  await db.delete(ssoProviders).where(eq(ssoProviders.providerId, p.providerId));
  await db.delete(verifications).where(eq(verifications.identifier, `_${TOKEN_PREFIX}-${p.providerId}`));
  const left = await db.select({ id: ssoProviders.id }).from(ssoProviders).where(and(eq(ssoProviders.organizationId, v.orgId), eq(ssoProviders.domainVerified, true))).limit(1);
  if (!left.length) await db.update(orgSecurity).set({ ssoOnly: false }).where(eq(orgSecurity.orgId, v.orgId));
  await securityEvent(db, { userId: v.userId, orgId: v.orgId, action: 'sso.removed', headers, detail: { domain: p.domain } });
  return { ok: true };
}
