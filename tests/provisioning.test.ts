// The rest of enterprise sign-in (docs/SIGN_IN.md): SAML end to end against a
// stand-in identity provider (signed answers, replays, single logout), an
// owner resetting a member's two-step, and the provider adding and removing
// people (SCIM). Through Better Auth's real handler and our own routes.
import { createHmac } from 'node:crypto';

import { and, eq, like } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DELETE as scimDelete, GET as scimGet, PATCH as scimPatch, POST as scimPost, PUT as scimPut } from '../app/api/scim/v2/[...path]/route';
import { setAccountMailFetch } from '../server/account-mail';
import { FRESH_MS, getAuth, resetAuth } from '../server/auth';
import { addCompanySignIn, setTxtResolver, verifyCompanyDomain } from '../server/company-sso';
import type { Db } from '../server/db/client';
import { memberships, orgs, schema, sessions, twoFactors, users, verifications } from '../server/db/schema';
import { scimNewToken, scimOff, scimStatus } from '../server/scim';
import { DEFAULT_POLICY, orgSecurityLog, resetMemberTwoStep, setPolicy } from '../server/security';
import { viewerFor, type Viewer } from '../server/session';
import { deleteOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { samlIdp, samlKeys } from './helpers/saml-idp';

let db: Db;
let mail: { to: string; subject: string; text: string }[];
const ENV = { ...process.env };
const PW = 'correct horse battery staple';
const BASE = 'http://localhost:3000';

beforeEach(async () => {
  process.env.RESEND_API_KEY = 'test-key';
  process.env.MAIL_FROM = 'Coversight <hello@example.com>';
  process.env.CREDENTIALS_KEY = 'k'.repeat(40);
  process.env.PASSWORD_BREACH_CHECK = 'off';
  process.env.SSO_TRUSTED_ORIGINS = 'https://idp.harbor.example';
  db = await freshDb();
  mail = [];
  setAccountMailFetch((async (_url: unknown, init?: { body?: string }) => {
    const b = JSON.parse(String(init?.body ?? '{}'));
    mail.push({ to: b.to[0], subject: b.subject, text: b.text });
    return new Response(JSON.stringify({ id: 'm1' }), { status: 200 });
  }) as typeof fetch);
});
afterEach(() => {
  process.env = { ...ENV };
  setAccountMailFetch(null);
  setTxtResolver(null);
  resetAuth();
});

/** A browser: keeps every cookie the server sets. */
function browser() {
  const jar = new Map<string, string>();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const take = (res: Response) => {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair, ...attrs] = c.split(';');
      const i = pair!.indexOf('=');
      const name = pair!.slice(0, i), value = pair!.slice(i + 1);
      if (!value || attrs.some((a) => /max-age=0/i.test(a))) jar.delete(name); else jar.set(name, value);
    }
  };
  const send = async (path: string, init: RequestInit) => {
    const res = await getAuth().handler(new Request(`${BASE}/api/auth${path}`, { ...init, headers: { origin: BASE, cookie: cookie(), ...(init.headers as Record<string, string>) }, redirect: 'manual' }));
    take(res);
    return { status: res.status, json: (await res.clone().json().catch(() => null)) as Record<string, any> | null, location: res.headers.get('location') };
  };
  return {
    headers: () => new Headers({ cookie: cookie() }),
    call: (path: string, body?: unknown, method = 'POST') => send(path, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) }),
    /** What an identity provider's page does: post a form back to us. */
    form: (path: string, fields: Record<string, string>) => send(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() }),
  };
}
type Browser = ReturnType<typeof browser>;

async function person(b: Browser, email: string, verified = true) {
  const ctx = await getAuth().$context;
  const id = crypto.randomUUID();
  await db.insert(users).values({ id, name: email.split('@')[0]!, email, emailVerified: verified });
  await db.insert(schema.accounts).values({ id: crypto.randomUUID(), accountId: id, providerId: 'credential', userId: id, password: await ctx.password.hash(PW) });
  expect((await b.call('/sign-in/email', { email, password: PW })).status).toBe(200);
  return id;
}
async function group(people: Record<string, 'owner' | 'admin' | 'gm' | 'floor'>, name = 'Harbor Group') {
  const [o] = await db.insert(orgs).values({ name, sample: false, meta: {} }).returning();
  for (const [userId, role] of Object.entries(people)) await db.insert(memberships).values({ orgId: o!.id, userId, role, rooms: null });
  return o!.id;
}
const v = (userId: string, orgId: string, role: Viewer['role'] = 'owner') => ({ userId, orgId, role, anonymous: false, rooms: null });
async function totp(uri: string) {
  const b32 = new URL(uri).searchParams.get('secret')!.replace(/=+$/, '').toUpperCase();
  let bits = '';
  for (const ch of b32) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((x) => parseInt(x, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const at = mac[mac.length - 1]! & 0xf;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1e6).padStart(6, '0');
}
const fresh = () => ({ createdAt: new Date() });
const role = async (orgId: string, userId: string) => (await db.select().from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId))))[0]?.role ?? null;

/** A group whose owner set up SAML company sign-in and proved harbor.example. */
async function samlGroup() {
  const keys = samlKeys();
  const idp = samlIdp({ entityID: 'https://idp.harbor.example/meta', entryPoint: 'https://idp.harbor.example/sso', logoutUrl: 'https://idp.harbor.example/slo', ...keys });
  const boss = browser();
  const owner = await person(boss, 'boss@harbor.example');
  const orgId = await group({ [owner]: 'owner' });
  const added = await addCompanySignIn(db, v(owner, orgId), { kind: 'saml', domain: 'harbor.example', issuer: 'https://idp.harbor.example/meta', entryPoint: 'https://idp.harbor.example/sso', logoutUrl: 'https://idp.harbor.example/slo', cert: keys.cert }, boss.headers());
  setTxtResolver(async () => [[added.record!.value]]);
  await verifyCompanyDomain(db, v(owner, orgId), { providerId: added.providerId }, boss.headers());
  const meta = await (await getAuth().handler(new Request(added.metadata!))).text();
  const acs = new URL(added.callback).pathname.replace('/api/auth', '');
  return { idp, keys, boss, owner, orgId, added, meta, acs };
}

describe('SAML company sign-in, end to end', () => {
  it('signs a colleague in from a signed answer and stamps the session as company sign-in', async () => {
    const { idp, boss, owner, orgId, added, meta, acs } = await samlGroup();
    expect(added).toMatchObject({ kind: 'saml', logout: `${BASE}/api/auth/sso/saml2/sp/slo/${added.providerId}` });
    expect(meta).toContain('AssertionConsumerService');
    await setPolicy(db, v(owner, orgId), { ...DEFAULT_POLICY, ssoJoin: 'floor' }, { ...fresh(), twoFactorEnabled: false }, boss.headers());

    const sam = browser();
    const start = await sam.call('/sign-in/sso', { email: 'sam@harbor.example', callbackURL: '/today/' });
    expect(start.status).toBe(200);
    expect(start.json!.url).toContain('https://idp.harbor.example/sso?SAMLRequest=');
    const done = await sam.form(acs, await idp.answer(meta, start.json!.url, { email: 'sam@harbor.example', name: 'Sam Rivera' }));
    expect(done.status).toBe(302);
    expect(done.location).toContain('/today/');
    const [u] = await db.select().from(users).where(eq(users.email, 'sam@harbor.example'));
    expect(u).toMatchObject({ name: 'Sam Rivera' });
    const [s] = await db.select().from(sessions).where(eq(sessions.userId, u!.id));
    expect(s).toMatchObject({ authMethod: 'sso', authProvider: added.providerId });
    expect(await viewerFor(sam.headers(), db)).toMatchObject({ orgId, role: 'floor' });
  });

  it('someone who already has an account at the proved domain lands in that same account; an unproved one is not handed over', async () => {
    const { idp, owner, orgId, meta, acs } = await samlGroup();
    const via = async (email: string) => {
      const b = browser();
      const start = await b.call('/sign-in/sso', { email, callbackURL: '/today/' });
      const done = await b.form(acs, await idp.answer(meta, start.json!.url, { email, name: 'From The Provider' }));
      return { b, done };
    };
    const boss = await via('boss@harbor.example');
    expect(boss.done.location).toContain('/today/');
    expect(boss.done.location).not.toContain('error');
    expect(await viewerFor(boss.b.headers(), db)).toMatchObject({ userId: owner, orgId, role: 'owner' });
    const all = await db.select().from(users).where(eq(users.email, 'boss@harbor.example'));
    expect(all).toHaveLength(1);
    // Their own name is kept, not overwritten by the provider's.
    expect(all[0]).toMatchObject({ name: 'boss' });

    // An account made with this address that never proved it: the company sign-in doesn't take it over.
    const squatter = await person(browser(), 'squat@harbor.example', false);
    const before = (await db.select().from(sessions).where(eq(sessions.userId, squatter))).length;
    const s = await via('squat@harbor.example');
    expect(s.done.location).toContain('error=account_not_linked');
    expect((await db.select().from(sessions).where(eq(sessions.userId, squatter))).length).toBe(before);
    await expect(viewerFor(s.b.headers(), db)).rejects.toMatchObject({ status: 401 });
  });

  it('refuses an answer signed by someone else, one replayed, and one that answers no request of ours', async () => {
    const { idp, meta, acs } = await samlGroup();
    const count = async () => (await db.select().from(sessions)).length;
    const before = await count();

    // Signed with a key that is not the provider's.
    const a = browser();
    const s1 = await a.call('/sign-in/sso', { email: 'sam@harbor.example', callbackURL: '/today/' });
    const forged = await a.form(acs, await idp.answer(meta, s1.json!.url, { email: 'boss@harbor.example', name: 'Boss' }, { key: samlKeys().key }));
    expect(await count()).toBe(before);
    expect(forged.location ?? '').not.toContain('/today/');

    // A good answer works once; the same answer sent again signs nobody in.
    const b = browser();
    const s2 = await b.call('/sign-in/sso', { email: 'sam@harbor.example', callbackURL: '/today/' });
    const good = await idp.answer(meta, s2.json!.url, { email: 'sam@harbor.example', name: 'Sam Rivera' });
    expect((await b.form(acs, good)).location).toContain('/today/');
    expect(await count()).toBe(before + 1);
    await browser().form(acs, good);
    expect(await count()).toBe(before + 1);

    // An answer to a request we never made.
    const c = browser();
    const s3 = await c.call('/sign-in/sso', { email: 'sam@harbor.example', callbackURL: '/today/' });
    await c.form(acs, await idp.answer(meta, s3.json!.url, { email: 'sam@harbor.example', name: 'Sam Rivera' }, { inResponseTo: '_made-up' }));
    expect(await count()).toBe(before + 1);
  });

  it('single logout: a signed sign-out from the provider ends the session it started, an unsigned one does not', async () => {
    const { idp, meta, acs, added } = await samlGroup();
    const sam = browser();
    const start = await sam.call('/sign-in/sso', { email: 'sam@harbor.example', callbackURL: '/today/' });
    await sam.form(acs, await idp.answer(meta, start.json!.url, { email: 'sam@harbor.example', name: 'Sam Rivera' }));
    const [u] = await db.select().from(users).where(eq(users.email, 'sam@harbor.example'));
    const open = async () => (await db.select().from(sessions).where(eq(sessions.userId, u!.id))).length;
    expect(await open()).toBe(1);
    const slo = `/sso/saml2/sp/slo/${added.providerId}`;
    await browser().form(slo, idp.logout(meta, 'sam@harbor.example', false));
    expect(await open()).toBe(1);
    // Signed, but for somebody who has no session here: nobody else is signed out.
    await browser().form(slo, idp.logout(meta, 'boss@harbor.example'));
    expect(await open()).toBe(1);

    await browser().form(slo, idp.logout(meta, 'sam@harbor.example'));
    expect(await open()).toBe(0);
    await expect(viewerFor(sam.headers(), db)).rejects.toMatchObject({ status: 401 });
  });
});

describe('an owner resets a member’s two-step sign-in', () => {
  async function setup() {
    const boss = browser(), pat = browser();
    const owner = await person(boss, 'boss@harbor.example');
    const patId = await person(pat, 'pat@harbor.example');
    const orgId = await group({ [owner]: 'owner', [patId]: 'gm' });
    const on = await pat.call('/two-factor/enable', { password: PW });
    expect((await pat.call('/two-factor/verify-totp', { code: await totp(on.json!.totpURI) })).status).toBe(200);
    return { boss, pat, owner, patId, orgId };
  }

  it('turns it off, signs them out everywhere, tells them, and logs who did it', async () => {
    const { boss, pat, owner, patId, orgId } = await setup();
    expect(await resetMemberTwoStep(db, v(owner, orgId), { userId: patId }, fresh(), boss.headers())).toEqual({ ok: true });
    expect((await db.select().from(users).where(eq(users.id, patId)))[0]).toMatchObject({ twoFactorEnabled: false });
    expect(await db.select().from(twoFactors).where(eq(twoFactors.userId, patId))).toHaveLength(0);
    expect(await db.select().from(sessions).where(eq(sessions.userId, patId))).toHaveLength(0);
    await expect(viewerFor(pat.headers(), db)).rejects.toMatchObject({ status: 401 });
    expect(mail.at(-1)).toMatchObject({ to: 'pat@harbor.example', subject: 'Your Coversight two-step sign-in was reset' });
    expect(mail.at(-1)!.text).toContain('Harbor Group');
    const log = await orgSecurityLog(db, v(owner, orgId));
    expect(log.find((e) => e.action === 'two-step.reset')).toMatchObject({ userId: patId, detail: { by: owner } });
    // They get back in with their password alone, and a group that requires two-step makes them set it up again.
    const again = browser();
    expect((await again.call('/sign-in/email', { email: 'pat@harbor.example', password: PW })).json).not.toHaveProperty('twoFactorRedirect');
  });

  it('only an owner, only with a recent sign-in, never themselves, never an outsider or someone who runs another group', async () => {
    const { boss, pat, owner, patId, orgId } = await setup();
    await expect(resetMemberTwoStep(db, v(patId, orgId, 'gm'), { userId: owner }, fresh(), pat.headers())).rejects.toMatchObject({ status: 403 });
    await db.update(memberships).set({ role: 'admin' }).where(eq(memberships.userId, patId));
    await expect(resetMemberTwoStep(db, v(patId, orgId, 'admin'), { userId: owner }, fresh(), pat.headers())).rejects.toMatchObject({ status: 403 });
    await expect(resetMemberTwoStep(db, v(owner, orgId), { userId: patId }, { createdAt: new Date(Date.now() - FRESH_MS - 1000) }, boss.headers())).rejects.toMatchObject({ status: 403, reason: 'confirm' });
    await expect(resetMemberTwoStep(db, v(owner, orgId), { userId: owner }, fresh(), boss.headers())).rejects.toThrow(/backup code/);
    const stranger = await person(browser(), 'x@elsewhere.example');
    await expect(resetMemberTwoStep(db, v(owner, orgId), { userId: stranger }, fresh(), boss.headers())).rejects.toThrow(/isn’t in this group/);
    // Pat also owns another real group: this owner can't weaken that account.
    await group({ [patId]: 'owner' }, 'Pat’s Place');
    await expect(resetMemberTwoStep(db, v(owner, orgId), { userId: patId }, fresh(), boss.headers())).rejects.toThrow(/another group/);
    expect((await db.select().from(users).where(eq(users.id, patId)))[0]).toMatchObject({ twoFactorEnabled: true });
  });
});

describe('the identity provider adds and removes people (SCIM)', () => {
  const scim = async (token: string | null, method: string, path: string, body?: unknown) => {
    const fn = { GET: scimGet, POST: scimPost, PUT: scimPut, PATCH: scimPatch, DELETE: scimDelete }[method]!;
    const url = new URL(`${BASE}/api/scim/v2/${path}`);
    const res = await fn(new Request(url, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/scim+json' }, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve({ path: url.pathname.replace('/api/scim/v2/', '').split('/') }) });
    return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> | null, type: res.headers.get('content-type') };
  };
  const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
  const off = { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', path: 'active', value: false }] };

  async function setup() {
    const g = await samlGroup();
    const made = await scimNewToken(db, v(g.owner, g.orgId), fresh(), g.boss.headers(), BASE);
    return { ...g, token: made.token };
  }

  it('needs an owner, a recent sign-in and a proved domain; the secret is shown once and stored only as a hash', async () => {
    const boss = browser();
    const owner = await person(boss, 'boss@harbor.example');
    const orgId = await group({ [owner]: 'owner' });
    await expect(scimNewToken(db, v(owner, orgId), fresh(), boss.headers(), BASE)).rejects.toThrow(/prove your domain/);
    const g = await samlGroup2(owner, orgId, boss);
    await expect(scimNewToken(db, v(owner, orgId, 'admin'), fresh(), boss.headers(), BASE)).rejects.toMatchObject({ status: 403 });
    await expect(scimNewToken(db, v(owner, orgId), { createdAt: new Date(Date.now() - FRESH_MS - 1000) }, boss.headers(), BASE)).rejects.toMatchObject({ reason: 'confirm' });
    const made = await scimNewToken(db, v(owner, orgId), fresh(), boss.headers(), BASE);
    expect(made).toMatchObject({ on: true, endpoint: `${BASE}/api/scim/v2`, managed: 0, ready: true });
    expect(made.token).toMatch(/^cvscim_/);
    const stored = await db.select().from(verifications).where(like(verifications.identifier, 'scim-token:%'));
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(made.token);
    expect(JSON.stringify(await scimStatus(db, v(owner, orgId), BASE))).not.toContain(made.token);
    // A new secret replaces the old one; turning it off stops the last one at once.
    const next = await scimNewToken(db, v(owner, orgId), fresh(), boss.headers(), BASE);
    expect((await scim(made.token, 'GET', 'Users')).status).toBe(401);
    expect((await scim(next.token, 'GET', 'Users')).status).toBe(200);
    await scimOff(db, v(owner, orgId), boss.headers(), BASE);
    expect((await scim(next.token, 'GET', 'Users')).status).toBe(401);
    expect((await orgSecurityLog(db, v(owner, orgId))).map((e) => e.action)).toEqual(expect.arrayContaining(['scim.on', 'scim.off']));
    void g;
  });
  /** Company sign-in on an existing group. */
  async function samlGroup2(owner: string, orgId: string, boss: Browser) {
    const keys = samlKeys();
    const added = await addCompanySignIn(db, v(owner, orgId), { kind: 'saml', domain: 'harbor.example', issuer: 'https://idp.harbor.example/meta', entryPoint: 'https://idp.harbor.example/sso', cert: keys.cert }, boss.headers());
    setTxtResolver(async () => [[added.record!.value]]);
    await verifyCompanyDomain(db, v(owner, orgId), { providerId: added.providerId }, boss.headers());
    return added;
  }

  it('speaks the protocol a provider expects', async () => {
    const { token } = await setup();
    const cfg = await scim(token, 'GET', 'ServiceProviderConfig');
    expect(cfg.type).toContain('application/scim+json');
    expect(cfg.json).toMatchObject({ patch: { supported: true }, filter: { supported: true } });
    expect((await scim(token, 'GET', 'ResourceTypes')).json!.Resources[0]).toMatchObject({ id: 'User', endpoint: '/Users' });
    expect((await scim(token, 'GET', 'Groups')).json).toMatchObject({ totalResults: 0 });
    expect((await scim(token, 'GET', 'Users?filter=' + encodeURIComponent('userName eq "nobody@harbor.example"'))).json).toMatchObject({ totalResults: 0, Resources: [] });
    expect((await scim(token, 'GET', 'Users?filter=' + encodeURIComponent('title pr'))).json).toMatchObject({ scimType: 'invalidFilter' });
    expect((await scim(token, 'GET', 'Users/nope')).status).toBe(404);
    expect((await scim(token, 'GET', 'Nothing')).status).toBe(404);
  });

  it('adds a colleague, who then signs in through the company; closing their work account removes them and signs them out', async () => {
    const { idp, meta, acs, token, orgId, owner } = await setup();
    const made = await scim(token, 'POST', 'Users', { schemas: [USER], userName: 'Sam@Harbor.example', externalId: 'okta-00u1', name: { givenName: 'Sam', familyName: 'Rivera' }, emails: [{ value: 'sam@harbor.example', primary: true }], active: true });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ userName: 'sam@harbor.example', externalId: 'okta-00u1', displayName: 'Sam Rivera', active: true, meta: { resourceType: 'User' } });
    const id = made.json!.id as string;
    expect(await role(orgId, id)).toBe('floor');
    // The provider looks them up the ways providers do.
    expect((await scim(token, 'GET', 'Users?filter=' + encodeURIComponent('userName eq "sam@harbor.example"'))).json).toMatchObject({ totalResults: 1 });
    expect((await scim(token, 'GET', 'Users?filter=' + encodeURIComponent('externalId eq "okta-00u1"'))).json!.Resources[0]).toMatchObject({ id });
    expect((await scim(token, 'GET', `Users/${id}`)).json).toMatchObject({ id, active: true });
    expect((await scim(token, 'POST', 'Users', { userName: 'sam@harbor.example' })).status).toBe(409);

    // Sam signs in through the company and lands in the group, on the same account.
    const sam = browser();
    const start = await sam.call('/sign-in/sso', { email: 'sam@harbor.example', callbackURL: '/today/' });
    expect((await sam.form(acs, await idp.answer(meta, start.json!.url, { email: 'sam@harbor.example', name: 'Sam Rivera' }))).location).toContain('/today/');
    expect(await db.select().from(users).where(eq(users.email, 'sam@harbor.example'))).toHaveLength(1);
    expect(await viewerFor(sam.headers(), db)).toMatchObject({ userId: id, orgId, role: 'floor' });

    // The owner makes Sam a GM. Then the work account is closed (Entra sends the string "False").
    await db.update(memberships).set({ role: 'gm' }).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, id)));
    const gone = await scim(token, 'PATCH', `Users/${id}`, { schemas: off.schemas, Operations: [{ op: 'Replace', path: 'active', value: 'False' }] });
    expect(gone.json).toMatchObject({ id, active: false });
    expect(await role(orgId, id)).toBeNull();
    expect(await db.select().from(sessions).where(eq(sessions.userId, id))).toHaveLength(0);
    // The account itself is kept, and so is the role for when they come back.
    expect(await db.select().from(users).where(eq(users.id, id))).toHaveLength(1);
    expect((await scim(token, 'PATCH', `Users/${id}`, { Operations: [{ op: 'replace', value: { active: true } }] })).json).toMatchObject({ active: true });
    expect(await role(orgId, id)).toBe('gm');
    expect((await scim(token, 'PUT', `Users/${id}`, { userName: 'sam@harbor.example', active: false })).json).toMatchObject({ active: false });
    expect((await scim(token, 'DELETE', `Users/${id}`)).status).toBe(204);
    expect((await scim(token, 'GET', `Users/${id}`)).status).toBe(404);
    expect((await orgSecurityLog(db, v(owner, orgId))).map((e) => e.action)).toEqual(expect.arrayContaining(['scim.added', 'scim.removed']));
  });

  it('can only reach its own group, its own domain and people below owner', async () => {
    const { token, orgId, owner } = await setup();
    // Not an outside address, and not a public mailbox.
    expect((await scim(token, 'POST', 'Users', { userName: 'eve@elsewhere.example' })).json).toMatchObject({ scimType: 'invalidValue' });
    expect((await scim(token, 'POST', 'Users', { userName: 'eve@gmail.com' })).status).toBe(400);
    expect((await scim(token, 'POST', 'Users', { userName: 'not an email' })).status).toBe(400);
    // An account at the domain that never proved its address could be anyone: no seat.
    await person(browser(), 'squatter@harbor.example', false);
    expect((await scim(token, 'POST', 'Users', { userName: 'squatter@harbor.example' })).status).toBe(409);
    expect(await db.select().from(memberships).where(eq(memberships.orgId, orgId))).toHaveLength(1);

    // The owner can be listed as managed, but the provider can never remove them.
    const linked = await scim(token, 'POST', 'Users', { userName: 'boss@harbor.example' });
    expect(linked.status).toBe(201);
    expect(await role(orgId, owner)).toBe('owner');
    expect((await scim(token, 'PATCH', `Users/${owner}`, off)).status).toBe(403);
    expect((await scim(token, 'DELETE', `Users/${owner}`)).status).toBe(403);
    expect(await role(orgId, owner)).toBe('owner');
    expect((await orgSecurityLog(db, v(owner, orgId))).map((e) => e.action)).toContain('scim.refused');
    // An email is never changed from the provider.
    expect((await scim(token, 'PATCH', `Users/${owner}`, { Operations: [{ op: 'replace', path: 'userName', value: 'new@harbor.example' }] })).json).toMatchObject({ scimType: 'mutability' });

    // Another group's people are invisible, even by id.
    const other = browser();
    const otherOwner = await person(other, 'chef@elsewhere.example');
    const otherOrg = await group({ [otherOwner]: 'owner' }, 'Elsewhere');
    expect((await scim(token, 'GET', `Users/${otherOwner}`)).status).toBe(404);
    expect((await scim(token, 'PATCH', `Users/${otherOwner}`, off)).status).toBe(404);
    expect(await role(otherOrg, otherOwner)).toBe('owner');
    const list = await scim(token, 'GET', 'Users');
    expect(list.json!.Resources.map((r: { userName: string }) => r.userName)).toEqual(['boss@harbor.example']);
    expect(JSON.stringify(list.json)).not.toContain('elsewhere');

    // Deleting the group forgets its secret and its records.
    await deleteOrg(db, v(owner, orgId), 'Harbor Group');
    expect(await db.select().from(verifications).where(like(verifications.identifier, 'scim-%'))).toHaveLength(0);
    expect((await scim(token, 'GET', 'Users')).status).toBe(401);
  });
});
