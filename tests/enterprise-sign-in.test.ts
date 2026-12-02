// Enterprise sign-in (docs/SIGN_IN.md): two-step on every way in, a group's
// sign-in rules checked on every protected request, company sign-in on a
// proved domain, devices and the security log. Through Better Auth's real
// HTTP handler and our own routes' services.
import { createHmac, createSign, generateKeyPairSync } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { getSchema } from 'better-auth/db';
import { eq, sql } from 'drizzle-orm';
import { getTableColumns } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setAccountMailFetch } from '../server/account-mail';
import { deviceName, securityLog } from '../server/auth-store';
import { FRESH_MS, getAuth, resetAuth } from '../server/auth';
import { addCompanySignIn, removeCompanySignIn, setTxtResolver, verifyCompanyDomain } from '../server/company-sso';
import type { Db } from '../server/db/client';
import { memberships, orgs, schema, sessions, ssoProviders, users } from '../server/db/schema';
import { accountSecurity, companyFor, gateFor, DEFAULT_POLICY, orgSecurityLog, orgSecurityView, revokeDevice, securityCsv, setPolicy } from '../server/security';
import { AuthError, viewerAndGate, viewerFor, type Viewer } from '../server/session';
import { freshDb } from './helpers/db';

let db: Db;
let mail: { to: string; subject: string; text: string }[];
const ENV = { ...process.env };
const PW = 'correct horse battery staple';

beforeEach(async () => {
  process.env.RESEND_API_KEY = 'test-key';
  process.env.MAIL_FROM = 'Coversight <hello@example.com>';
  process.env.CREDENTIALS_KEY = 'k'.repeat(40);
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
function browser(agent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36') {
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
  return {
    headers: () => new Headers({ cookie: cookie(), 'user-agent': agent }),
    signedIn: () => [...jar.keys()].some((k) => k.includes('session_token')),
    async call(path: string, body?: unknown, method = 'POST') {
      const headers = new Headers({ 'content-type': 'application/json', origin: 'http://localhost:3000', 'user-agent': agent, cookie: cookie() });
      const res = await getAuth().handler(new Request(`http://localhost:3000/api/auth${path}`, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}), redirect: 'manual' }));
      take(res);
      return { status: res.status, json: (await res.clone().json().catch(() => null)) as Record<string, any> | null, location: res.headers.get('location') };
    },
  };
}
type Browser = ReturnType<typeof browser>;

const lastCode = () => /\b(\d{6})\b/.exec(mail.at(-1)?.text ?? '')?.[1] ?? null;
/** What an authenticator app shows for this setup address right now (RFC 6238). */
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

/** A verified account with a password, signed in on `b`. */
async function person(b: Browser, email: string) {
  const ctx = await getAuth().$context;
  const id = crypto.randomUUID();
  await db.insert(users).values({ id, name: email.split('@')[0]!, email, emailVerified: true });
  await db.insert(schema.accounts).values({ id: crypto.randomUUID(), accountId: id, providerId: 'credential', userId: id, password: await ctx.password.hash(PW) });
  const r = await b.call('/sign-in/email', { email, password: PW });
  expect(r.status).toBe(200);
  return id;
}

/** Turn two-step on from a signed-in session; returns the authenticator URI and the backup codes. */
async function enroll(b: Browser) {
  const on = await b.call('/two-factor/enable', { password: PW });
  expect(on.status).toBe(200);
  const uri = on.json!.totpURI as string;
  const ok = await b.call('/two-factor/verify-totp', { code: await totp(uri) });
  expect(ok.status).toBe(200);
  return { uri, backupCodes: on.json!.backupCodes as string[] };
}

/** A real (not sample) group with these people in it. */
async function group(people: Record<string, 'owner' | 'admin' | 'gm' | 'floor'>) {
  const [o] = await db.insert(orgs).values({ name: 'Harbor Group', sample: false, meta: {} }).returning();
  for (const [userId, role] of Object.entries(people)) await db.insert(memberships).values({ orgId: o!.id, userId, role, rooms: null });
  return o!.id;
}
const reason = async (b: Browser) => viewerFor(b.headers(), db).then(() => null, (e: AuthError) => e.reason ?? `status ${e.status}`);
const viewer = (b: Browser) => viewerFor(b.headers(), db);

describe('the schema covers the enterprise plugins', () => {
  it('has every table and column Better Auth needs with two-step, passkeys and company sign-in on', () => {
    const need = getSchema(getAuth().options as never) as Record<string, { fields: Record<string, { fieldName?: string }> }>;
    const ours: Record<string, object> = { user: schema.users, session: schema.sessions, account: schema.accounts, verification: schema.verifications, twoFactor: schema.twoFactors, passkey: schema.passkeys, ssoProvider: schema.ssoProviders };
    expect(Object.keys(need).sort()).toEqual(Object.keys(ours).sort());
    for (const [model, def] of Object.entries(need)) {
      const cols = Object.keys(getTableColumns(ours[model] as never));
      for (const f of Object.keys(def.fields)) expect(cols, `${model}.${f}`).toContain(f);
    }
  });
});

describe('two-step sign-in', () => {
  it('turns on with an authenticator code, and the session that turned it on keeps working', async () => {
    const b = browser();
    const id = await person(b, 'ana@example.com');
    const { backupCodes } = await enroll(b);
    expect(backupCodes).toHaveLength(10);
    expect((await db.select().from(users).where(eq(users.id, id)))[0]!.twoFactorEnabled).toBe(true);
    expect((await viewer(b)).userId).toBe(id);
    expect((await securityLog(db, id)).map((e) => e.action)).toContain('two-step.on');
  });

  it('a password sign-in gets no session until the code is right', async () => {
    const a = browser();
    const id = await person(a, 'ana@example.com');
    const { uri } = await enroll(a);
    const b = browser();
    const first = await b.call('/sign-in/email', { email: 'ana@example.com', password: PW });
    expect(first.json).toMatchObject({ twoFactorRedirect: true });
    expect(b.signedIn()).toBe(false);
    expect((await b.call('/two-factor/verify-totp', { code: '000000' })).status).toBe(401);
    expect(b.signedIn()).toBe(false);
    expect((await b.call('/two-factor/verify-totp', { code: await totp(uri) })).status).toBe(200);
    expect((await viewer(b)).userId).toBe(id);
    const [s] = await db.select().from(sessions).where(eq(sessions.userId, id)).orderBy(sql`${sessions.createdAt} desc`).limit(1);
    expect(s).toMatchObject({ authMethod: 'password' });
    expect(s!.twoStepAt).toBeInstanceOf(Date);
    expect((await securityLog(db, id)).map((e) => e.action)).toEqual(expect.arrayContaining(['two-step.failed', 'sign-in']));
  });

  it('an emailed code is one step: its session can do nothing until the second step passes', async () => {
    const a = browser();
    const id = await person(a, 'ana@example.com');
    const { uri, backupCodes } = await enroll(a);
    const b = browser();
    await b.call('/email-otp/send-verification-otp', { email: 'ana@example.com', type: 'sign-in' });
    expect((await b.call('/sign-in/email-otp', { email: 'ana@example.com', otp: lastCode() })).status).toBe(200);
    expect(await reason(b)).toBe('two_step');
    // Nothing that changes or reads the account works from a half-finished sign-in.
    for (const [path, body] of [['/two-factor/disable', {}], ['/two-factor/generate-backup-codes', {}], ['/list-sessions', undefined], ['/revoke-other-sessions', {}], ['/passkey/generate-register-options', undefined], ['/change-password', { currentPassword: PW, newPassword: `${PW} two` }]] as const) {
      const r = await b.call(path, body, body === undefined ? 'GET' : 'POST');
      expect(r.status, path).toBe(403);
      expect(r.json, path).toMatchObject({ code: 'TWO_STEP_REQUIRED' });
    }
    expect((await db.select().from(users).where(eq(users.id, id)))[0]!.twoFactorEnabled).toBe(true);
    expect((await b.call('/two-factor/verify-totp', { code: await totp(uri) })).status).toBe(200);
    expect((await viewer(b)).userId).toBe(id);

    // A backup code is the other second step, and works once.
    const c = browser();
    await db.execute(sql`delete from verifications where identifier like 'cooldown:%' or identifier like 'rate:%'`);
    await c.call('/email-otp/send-verification-otp', { email: 'ana@example.com', type: 'sign-in' });
    await c.call('/sign-in/email-otp', { email: 'ana@example.com', otp: lastCode() });
    expect((await c.call('/two-factor/verify-backup-code', { code: backupCodes[0] })).status).toBe(200);
    expect((await viewer(c)).userId).toBe(id);
    const d = browser();
    await d.call('/sign-in/email', { email: 'ana@example.com', password: PW });
    expect((await d.call('/two-factor/verify-backup-code', { code: backupCodes[0] })).status).not.toBe(200);
    expect(d.signedIn()).toBe(false);
  });

  it('no device can be remembered past the second step', async () => {
    const a = browser();
    await person(a, 'ana@example.com');
    const { uri } = await enroll(a);
    const b = browser();
    await b.call('/sign-in/email', { email: 'ana@example.com', password: PW });
    const r = await b.call('/two-factor/verify-totp', { code: await totp(uri), trustDevice: true });
    expect(r.status).toBe(403);
    expect(b.signedIn()).toBe(false);
  });

  it('changing how you sign in needs a recent sign-in', async () => {
    const b = browser();
    const id = await person(b, 'ana@example.com');
    await db.update(sessions).set({ createdAt: new Date(Date.now() - FRESH_MS - 60e3) }).where(eq(sessions.userId, id));
    const r = await b.call('/two-factor/enable', { password: PW });
    expect(r.status).toBe(403);
    expect(r.json).toMatchObject({ code: 'CONFIRM_IDENTITY' });
    expect((await b.call('/passkey/generate-register-options', undefined, 'GET')).json).toMatchObject({ code: 'CONFIRM_IDENTITY' });
  });
});

describe('a group’s sign-in rules', () => {
  const facts = (b: Browser) => getAuth().api.getSession({ headers: b.headers() }).then((s) => ({ ...(s!.session as never as { createdAt: Date }), twoFactorEnabled: (s!.user as { twoFactorEnabled?: boolean }).twoFactorEnabled }));
  const v = (userId: string, orgId: string, role: Viewer['role']) => ({ userId, orgId, role, anonymous: false, rooms: null });

  it('the pure check', () => {
    const base = { user: { twoFactorEnabled: false }, session: { createdAt: new Date(), authMethod: 'code' }, role: 'admin' as const, policy: DEFAULT_POLICY, providers: [] as string[] };
    expect(gateFor(base)).toBeNull();
    expect(gateFor({ ...base, policy: { ...DEFAULT_POLICY, twoStep: 'admins' } })).toBe('enroll');
    expect(gateFor({ ...base, role: 'floor', policy: { ...DEFAULT_POLICY, twoStep: 'admins' } })).toBeNull();
    expect(gateFor({ ...base, role: 'floor', policy: { ...DEFAULT_POLICY, twoStep: 'everyone' } })).toBe('enroll');
    expect(gateFor({ ...base, session: { createdAt: new Date(), authMethod: 'passkey' }, policy: { ...DEFAULT_POLICY, twoStep: 'everyone' } })).toBeNull();
    expect(gateFor({ ...base, user: { twoFactorEnabled: true } })).toBe('two_step');
    expect(gateFor({ ...base, user: { twoFactorEnabled: true }, session: { createdAt: new Date(), authMethod: 'code', twoStepAt: new Date() }, policy: { ...DEFAULT_POLICY, twoStep: 'everyone' } })).toBeNull();
    // Company only: owners keep another way in; another group's provider doesn't count.
    const co = { ...DEFAULT_POLICY, ssoOnly: true };
    expect(gateFor({ ...base, policy: co, providers: ['p1'] })).toBe('sso');
    expect(gateFor({ ...base, role: 'owner', policy: co, providers: ['p1'] })).toBeNull();
    expect(gateFor({ ...base, session: { createdAt: new Date(), authMethod: 'sso', authProvider: 'p1' }, policy: co, providers: ['p1'] })).toBeNull();
    expect(gateFor({ ...base, session: { createdAt: new Date(), authMethod: 'sso', authProvider: 'other' }, policy: co, providers: ['p1'] })).toBe('sso');
    expect(gateFor({ ...base, policy: co, providers: [] })).toBeNull();
    expect(gateFor({ ...base, session: { createdAt: new Date(Date.now() - 9 * 3600e3), authMethod: 'code' }, policy: { ...DEFAULT_POLICY, sessionHours: 8 } })).toBe('expired');
    expect(gateFor({ ...base, user: { twoFactorEnabled: false, anonymous: true }, policy: { ...DEFAULT_POLICY, twoStep: 'everyone', sessionHours: 8 }, session: { createdAt: new Date(0) } })).toBeNull();
  });

  it('an owner must meet a two-step rule before turning it on, then it holds for the roles it names', async () => {
    const boss = browser(), adm = browser(), flo = browser();
    const owner = await person(boss, 'boss@example.com'), admin = await person(adm, 'adm@example.com'), floor = await person(flo, 'flo@example.com');
    const orgId = await group({ [owner]: 'owner', [admin]: 'admin', [floor]: 'floor' });
    const rule = { ...DEFAULT_POLICY, twoStep: 'admins' as const };
    await expect(setPolicy(db, v(admin, orgId, 'admin'), rule, await facts(adm), adm.headers())).rejects.toThrow(/Only an owner/);
    await expect(setPolicy(db, v(owner, orgId, 'owner'), rule, await facts(boss), boss.headers())).rejects.toThrow(/for yourself first/);
    await enroll(boss);
    await setPolicy(db, v(owner, orgId, 'owner'), rule, await facts(boss), boss.headers());
    expect(await reason(boss)).toBeNull();
    expect(await reason(adm)).toBe('enroll');
    expect(await reason(flo)).toBeNull();
    // The admin sets it up from the sign-in screen and is let in.
    await enroll(adm);
    expect(await reason(adm)).toBeNull();
    // And can't turn it back off while the group requires it.
    const off = await adm.call('/two-factor/disable', { password: PW });
    expect(off.status).toBe(403);
    expect((await db.select().from(users).where(eq(users.id, admin)))[0]!.twoFactorEnabled).toBe(true);
    await setPolicy(db, v(owner, orgId, 'owner'), { ...rule, twoStep: 'everyone' }, await facts(boss), boss.headers());
    expect(await reason(flo)).toBe('enroll');
    const log = await orgSecurityLog(db, v(owner, orgId, 'owner'));
    expect(log.filter((e) => e.action === 'policy.changed')).toHaveLength(2);
    expect(securityCsv(log).split('\n')[0]).toBe('time,person,event,method,device,ip');
    await expect(orgSecurityLog(db, v(floor, orgId, 'floor'))).rejects.toThrow(/owner or admin/);
  });

  it('ends a session older than the group allows', async () => {
    const boss = browser();
    const owner = await person(boss, 'boss@example.com');
    const orgId = await group({ [owner]: 'owner' });
    await setPolicy(db, v(owner, orgId, 'owner'), { ...DEFAULT_POLICY, sessionHours: 8 }, await facts(boss), boss.headers());
    expect(await reason(boss)).toBeNull();
    await db.update(sessions).set({ createdAt: new Date(Date.now() - 9 * 3600e3) }).where(eq(sessions.userId, owner));
    expect(await reason(boss)).toBe('expired');
    expect(await db.select().from(sessions).where(eq(sessions.userId, owner))).toHaveLength(0);
  });

  it('refuses a session length that isn’t on the list, and company-only with no proved domain', async () => {
    const boss = browser();
    const owner = await person(boss, 'boss@example.com');
    const orgId = await group({ [owner]: 'owner' });
    await expect(setPolicy(db, v(owner, orgId, 'owner'), { ...DEFAULT_POLICY, sessionHours: 1 }, await facts(boss), boss.headers())).rejects.toThrow(/session length/);
    await expect(setPolicy(db, v(owner, orgId, 'owner'), { ...DEFAULT_POLICY, ssoOnly: true }, await facts(boss), boss.headers())).rejects.toThrow(/prove your domain/);
  });
});

describe('devices and the security log', () => {
  it('lists your devices without their tokens and signs one out', async () => {
    const mac = browser();
    const id = await person(mac, 'ana@example.com');
    const phone = browser('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1');
    await phone.call('/sign-in/email', { email: 'ana@example.com', password: PW });
    const { viewer: me, token } = await viewerAndGate(mac.headers(), db);
    const view = await accountSecurity(db, me, token);
    expect(view.devices.map((d) => d.device).sort()).toEqual(['Chrome on Mac', 'Safari on iPhone']);
    expect(view.devices.filter((d) => d.current)).toHaveLength(1);
    expect(JSON.stringify(view)).not.toContain(token);
    expect(view).toMatchObject({ twoStep: false, hasPassword: true, passkeys: [], required: false });
    const other = view.devices.find((d) => !d.current)!;
    await revokeDevice(db, me, { id: other.id }, mac.headers());
    expect(await reason(phone)).toBe('status 401');
    expect(await reason(mac)).toBeNull();
    // Someone else's device id does nothing.
    const eve = browser();
    const eveId = await person(eve, 'eve@example.com');
    const mine = (await db.select().from(sessions).where(eq(sessions.userId, id)))[0]!;
    await expect(revokeDevice(db, { ...me, userId: eveId }, { id: mine.id }, eve.headers())).rejects.toThrow(/already signed out/);
    expect(deviceName('curl/8')).toBe('Unknown device');
  });

  it('shows owners and admins each person’s sign-in methods, never a secret', async () => {
    const boss = browser(), flo = browser();
    const owner = await person(boss, 'boss@example.com'), floor = await person(flo, 'flo@example.com');
    const orgId = await group({ [owner]: 'owner', [floor]: 'floor' });
    await enroll(boss);
    const view = await orgSecurityView(db, { userId: owner, orgId, role: 'owner', anonymous: false });
    expect(view.people.find((p) => p.you)).toMatchObject({ twoStep: true, passkeys: 0, role: 'owner' });
    expect(view.people.find((p) => !p.you)).toMatchObject({ twoStep: false });
    expect(view.canEdit).toBe(true);
    expect(JSON.stringify(view)).not.toMatch(/secret|backup/i);
  });
});

/* ------------------------------------------------------------ company sign-in */

/** A tiny OpenID provider on localhost: discovery, authorize (handled by the test), token, keys. */
async function identityProvider() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const state: { issuer: string; clientId: string; nonce?: string; person: { sub: string; email: string; name: string } } = { issuer: '', clientId: 'coversight', person: { sub: 'u-1', email: 'sam@harbor.example', name: 'Sam Rivera' } };
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url!, state.issuer);
    const json = (o: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (url.pathname === '/.well-known/openid-configuration') return json({ issuer: state.issuer, authorization_endpoint: `${state.issuer}/authorize`, token_endpoint: `${state.issuer}/token`, jwks_uri: `${state.issuer}/keys`, userinfo_endpoint: `${state.issuer}/userinfo`, token_endpoint_auth_methods_supported: ['client_secret_basic'], id_token_signing_alg_values_supported: ['RS256'], response_types_supported: ['code'], subject_types_supported: ['public'] });
    if (url.pathname === '/keys') return json({ keys: [jwk] });
    if (url.pathname === '/userinfo') return json({ ...state.person, email_verified: true });
    if (url.pathname === '/token') {
      const now = Math.floor(Date.now() / 1000);
      const head = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
      const claims = b64({ iss: state.issuer, aud: state.clientId, iat: now, exp: now + 300, ...state.person, email_verified: true, ...(state.nonce ? { nonce: state.nonce } : {}) });
      const sig = createSign('RSA-SHA256').update(`${head}.${claims}`).sign(privateKey).toString('base64url');
      return json({ access_token: 'at', token_type: 'Bearer', expires_in: 300, id_token: `${head}.${claims}.${sig}` });
    }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  state.issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { state, close: () => new Promise((r) => server.close(r)) };
}

describe('company sign-in', () => {
  const v = (userId: string, orgId: string, role: Viewer['role']) => ({ userId, orgId, role, anonymous: false, rooms: null });

  async function setup() {
    const idp = await identityProvider();
    process.env.SSO_TRUSTED_ORIGINS = idp.state.issuer;
    resetAuth();
    const boss = browser();
    const owner = await person(boss, 'boss@harbor.example');
    const orgId = await group({ [owner]: 'owner' });
    const added = await addCompanySignIn(db, v(owner, orgId, 'owner'), { kind: 'oidc', domain: 'harbor.example', issuer: idp.state.issuer, clientId: 'coversight', clientSecret: 'idp-secret-value' }, boss.headers());
    return { idp, boss, owner, orgId, added };
  }
  /** Walk the redirect a browser would: to the provider and back with a code. */
  async function through(b: Browser, email: string) {
    const start = await b.call('/sign-in/sso', { email, callbackURL: '/today/' });
    if (start.status !== 200) return start;
    const to = new URL(start.json!.url);
    const back = new URL(to.searchParams.get('redirect_uri')!);
    return b.call(`${back.pathname.replace('/api/auth', '')}?code=abc&state=${encodeURIComponent(to.searchParams.get('state')!)}`, undefined, 'GET');
  }

  it('only an owner sets it up, through Settings, and the secret is sealed', async () => {
    const { idp, boss, owner, orgId, added } = await setup();
    try {
      expect(added).toMatchObject({ kind: 'oidc', domain: 'harbor.example', verified: false });
      expect(added.callback).toBe(`http://localhost:3000/api/auth/sso/callback/${added.providerId}`);
      expect(added.record).toMatchObject({ type: 'TXT', name: `_coversight-verify-${added.providerId}.harbor.example` });
      expect(JSON.stringify(added)).not.toContain('idp-secret-value');
      const raw = await db.execute(sql`select oidc_config from sso_providers`);
      const stored = String(((raw as unknown as { rows?: { oidc_config: string }[] }).rows ?? (raw as unknown as { oidc_config: string }[]))[0]!.oidc_config);
      expect(stored.startsWith('v1.')).toBe(true);
      expect(stored).not.toContain('idp-secret-value');
      // Not for an admin, and not by calling the library from a browser.
      const adm = browser();
      const admin = await person(adm, 'adm@harbor.example');
      await db.insert(memberships).values({ orgId, userId: admin, role: 'admin', rooms: null });
      await expect(addCompanySignIn(db, v(admin, orgId, 'admin'), { kind: 'oidc', domain: 'other.example', issuer: idp.state.issuer, clientId: 'x', clientSecret: 'y' }, adm.headers())).rejects.toThrow(/Only an owner/);
      const direct = await boss.call('/sso/register', { providerId: 'mine', issuer: idp.state.issuer, domain: 'evil.example', oidcConfig: { clientId: 'x', clientSecret: 'y' } });
      expect(direct.status).toBe(403);
      expect(await db.select().from(ssoProviders)).toHaveLength(1);
      // A public mail service can't be claimed; the same domain twice is refused.
      await expect(addCompanySignIn(db, v(owner, orgId, 'owner'), { kind: 'oidc', domain: 'gmail.com', issuer: idp.state.issuer, clientId: 'x', clientSecret: 'y' }, boss.headers())).rejects.toThrow(/public mail/);
      await expect(addCompanySignIn(db, v(owner, orgId, 'owner'), { kind: 'oidc', domain: 'harbor.example', issuer: idp.state.issuer, clientId: 'x', clientSecret: 'y' }, boss.headers())).rejects.toThrow(/already has/);
      // An address on a private network is never fetched.
      delete process.env.SSO_TRUSTED_ORIGINS;
      await expect(addCompanySignIn(db, v(owner, orgId, 'owner'), { kind: 'oidc', domain: 'inside.example', issuer: 'http://169.254.169.254', clientId: 'x', clientSecret: 'y' }, boss.headers())).rejects.toThrow(/https/);
      await expect(addCompanySignIn(db, v(owner, orgId, 'owner'), { kind: 'oidc', domain: 'inside.example', issuer: 'https://10.0.0.8', clientId: 'x', clientSecret: 'y' }, boss.headers())).rejects.toThrow(/host name/);
    } finally { await idp.close(); }
  });

  it('signs nobody in until the domain is proved, then routes that domain to the company', async () => {
    const { idp, boss, owner, orgId, added } = await setup();
    try {
      expect(await companyFor(db, 'sam@harbor.example')).toBeNull();
      const sam = browser();
      expect((await through(sam, 'sam@harbor.example')).status).toBe(401);
      setTxtResolver(async () => [['something else']]);
      await expect(verifyCompanyDomain(db, v(owner, orgId, 'owner'), { providerId: added.providerId }, boss.headers())).rejects.toThrow(/isn’t showing up yet/);
      setTxtResolver(async (name) => (name === added.record!.name ? [[added.record!.value]] : []));
      expect(await verifyCompanyDomain(db, v(owner, orgId, 'owner'), { providerId: added.providerId }, boss.headers())).toMatchObject({ verified: true, record: null });
      expect(await companyFor(db, 'Sam@Harbor.Example')).toMatchObject({ providerId: added.providerId, name: 'Harbor Group' });
      expect(await companyFor(db, 'sam@elsewhere.example')).toBeNull();
      const route = await browser().call('/sign-in/route', { email: 'nobody@harbor.example' });
      expect(route.json).toEqual({ company: { name: 'Harbor Group' } });
      expect((await browser().call('/sign-in/route', { email: 'x@elsewhere.example' })).json).toEqual({ company: null });
    } finally { await idp.close(); }
  });

  it('a colleague signs in through the company, joins by the group’s rule, and company-only holds for everyone but owners', async () => {
    const { idp, boss, owner, orgId, added } = await setup();
    try {
      setTxtResolver(async () => [[added.record!.value]]);
      await verifyCompanyDomain(db, v(owner, orgId, 'owner'), { providerId: added.providerId }, boss.headers());
      const facts = await getAuth().api.getSession({ headers: boss.headers() }).then((s) => ({ ...(s!.session as never as { createdAt: Date }), twoFactorEnabled: false }));

      // Invite only (the default): Sam gets in, but not into the group.
      const sam = browser();
      const done = await through(sam, 'sam@harbor.example');
      expect(done.status).toBe(302);
      expect(done.location).toContain('/today/');
      const [samUser] = await db.select().from(users).where(eq(users.email, 'sam@harbor.example'));
      expect(samUser).toMatchObject({ name: 'Sam Rivera' });
      const [s] = await db.select().from(sessions).where(eq(sessions.userId, samUser!.id));
      expect(s).toMatchObject({ authMethod: 'sso', authProvider: added.providerId });
      expect(await db.select().from(memberships).where(eq(memberships.userId, samUser!.id))).toHaveLength(0);

      // The owner lets colleagues in as floor managers and makes the company the only way in.
      await setPolicy(db, v(owner, orgId, 'owner'), { ...DEFAULT_POLICY, ssoJoin: 'floor', ssoOnly: true, twoStep: 'off' }, facts, boss.headers());
      const sam2 = browser();
      await through(sam2, 'sam@harbor.example');
      expect(await viewer(sam2)).toMatchObject({ orgId, role: 'floor' });
      expect((await orgSecurityLog(db, v(owner, orgId, 'owner'))).map((e) => e.action)).toEqual(expect.arrayContaining(['sso.added', 'sso.verified', 'sso.joined', 'sign-in']));

      // A member who comes in with a password instead is stopped at this group; the owner is not.
      const pat = browser();
      const patId = await person(pat, 'pat@harbor.example');
      await db.insert(memberships).values({ orgId, userId: patId, role: 'gm', rooms: null });
      expect(await reason(pat)).toBe('sso');
      expect(await reason(boss)).toBeNull();

      // Removing the last proved provider turns company-only off, so nobody is locked out.
      await removeCompanySignIn(db, v(owner, orgId, 'owner'), { providerId: added.providerId }, boss.headers());
      expect(await reason(pat)).toBeNull();
      expect(await companyFor(db, 'sam@harbor.example')).toBeNull();
    } finally { await idp.close(); }
  });
});
