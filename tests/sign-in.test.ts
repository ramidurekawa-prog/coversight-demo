// Stage 1 of the sign-in page (docs/SIGN_IN.md): every rule held by the server,
// through Better Auth's real HTTP handler, on the existing schema.
import { readFileSync } from 'node:fs';

import { eq, like } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { HOME_PATH, safeNext } from '../lib/auth/next.js';
import { scrubResetSecrets, SCRUBBED, setupAccount } from '../server/account';
import { setAccountMailFetch } from '../server/account-mail';
import { checkShared, markShared, rateLimitStorage, securityLog, sha256, SHARED_CAP_MS, SHARED_IDLE_MS } from '../server/auth-store';
import { getAuth, resetAuth } from '../server/auth';
import type { Db } from '../server/db/client';
import { schema, accounts, memberships, orgs, outbox, sessions, users, verifications } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { viewerFor } from '../server/session';
import { freshDb } from './helpers/db';

let db: Db;
let mail: { to: string; subject: string; text: string }[];
const ENV = { ...process.env };

function mailOn() {
  process.env.RESEND_API_KEY = 'test-key';
  process.env.MAIL_FROM = 'Coversight <hello@example.com>';
  resetAuth();
}

beforeEach(async () => {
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
  resetAuth();
});

/** Better Auth's real handler, as the browser calls it. */
async function call(path: string, body: unknown, cookie = '', method = 'POST') {
  const headers = new Headers({ 'content-type': 'application/json', origin: 'http://localhost:3000' });
  if (cookie) headers.set('cookie', cookie);
  const res = await getAuth().handler(new Request(`http://localhost:3000/api/auth${path}`, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body) }));
  const set = res.headers.getSetCookie?.() ?? [];
  const session = set.map((c) => c.split(';')[0]!).find((c) => c.includes('session_token=')) ?? '';
  return { status: res.status, json: (await res.json().catch(() => null)) as Record<string, any> | null, cookie: session };
}
const lastCode = () => /\b(\d{6})\b/.exec(mail.at(-1)?.text ?? '')?.[1] ?? null;
const lastLink = () => /\/reset-password\/([A-Za-z0-9_-]+)/.exec(mail.at(-1)?.text ?? '')?.[1] ?? null;

/** An account made before this change: a password shorter than the new rule, address never proved. */
async function legacyUser(email: string, password = 'oldpass123', withRealGroup = true) {
  const ctx = await getAuth().$context;
  const id = crypto.randomUUID();
  await db.insert(users).values({ id, name: 'Legacy', email, emailVerified: false });
  await db.insert(accounts).values({ id: crypto.randomUUID(), accountId: id, providerId: 'credential', userId: id, password: await ctx.password.hash(password) });
  if (withRealGroup) {
    const [o] = await db.insert(orgs).values({ name: 'Real Diner', sample: false, meta: {} }).returning();
    await db.insert(memberships).values({ orgId: o!.id, userId: id, role: 'owner', rooms: null });
  }
  return id;
}

describe('the schema', () => {
  // Stage 1 shipped with no schema change. The enterprise work adds one migration (two-step, passkeys,
  // company sign-in, group rules, the security log); tests/enterprise-sign-in.test.ts holds the schema to
  // what Better Auth needs. This pins the journal, so any further migration is a deliberate change here.
  it('adds exactly one migration for sign-in', () => {
    const journal = JSON.parse(readFileSync('server/db/migrations/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] };
    // Sign-in's own migration is 0018 and nothing else: the one after it belongs to the two new roles (tests/roles.test.ts); 0020 on belong to later work (0020 is storage, docs/STORAGE.md).
    expect(journal.entries.filter((e) => e.tag >= '0018' && e.tag < '0020').map((e) => e.tag)).toEqual(['0018_slippery_captain_universe', '0019_lively_magdalene']);
    const sqlText = readFileSync('server/db/migrations/0018_slippery_captain_universe.sql', 'utf8');
    // Additive only: new tables and nullable or defaulted columns, so the release before it keeps working.
    expect(sqlText).not.toMatch(/DROP |ALTER COLUMN|RENAME /);
  });
});

describe('sign in with a code', () => {
  it('a new address gets a code, signs in verified, and setup makes exactly one private sample workspace', async () => {
    mailOn();
    expect((await call('/email-otp/send-verification-otp', { email: 'new@example.com', type: 'sign-in' })).status).toBe(200);
    expect(mail).toHaveLength(1);
    const code = lastCode()!;
    expect(code).toMatch(/^\d{6}$/);
    const r = await call('/sign-in/email-otp', { email: 'new@example.com', otp: code });
    expect(r.status).toBe(200);
    expect(r.json!.user).toMatchObject({ email: 'new@example.com', emailVerified: true, name: '' });
    // The code is stored hashed, and works once.
    expect((await db.select().from(verifications)).some((v) => v.value.includes(code))).toBe(false);
    expect((await call('/sign-in/email-otp', { email: 'new@example.com', otp: code })).status).toBe(400);
    // Setup twice (a retry) makes one workspace; the first page load finds the same one.
    const uid = r.json!.user.id as string;
    const a = await setupAccount(db, uid, false, { name: 'Nia', group: 'Nia’s Kitchen' });
    const b = await setupAccount(db, uid, false, { name: 'Nia', group: 'Nia’s Kitchen' });
    expect(b).toEqual({ orgId: a.orgId, created: false });
    expect(await db.select().from(memberships).where(eq(memberships.userId, uid))).toHaveLength(1);
    expect((await viewerFor(new Headers({ cookie: r.cookie }), db)).orgId).toBe(a.orgId);
    const [o] = await db.select().from(orgs).where(eq(orgs.id, a.orgId));
    expect(o).toMatchObject({ name: 'Nia’s Kitchen', sample: true });
  });

  it('answers a known and an unknown address the same way', async () => {
    mailOn();
    await legacyUser('known@example.com');
    const known = await call('/email-otp/send-verification-otp', { email: 'known@example.com', type: 'sign-in' });
    const unknown = await call('/email-otp/send-verification-otp', { email: 'nobody@example.com', type: 'sign-in' });
    expect([known.status, known.json]).toEqual([unknown.status, unknown.json]);
  });

  it('waits between codes, the same for every address', async () => {
    mailOn();
    expect((await call('/email-otp/send-verification-otp', { email: 'a@example.com', type: 'sign-in' })).status).toBe(200);
    expect((await call('/email-otp/send-verification-otp', { email: 'a@example.com', type: 'sign-in' })).status).toBe(429);
  });

  it('allows five guesses, then the code is gone', async () => {
    mailOn();
    await call('/email-otp/send-verification-otp', { email: 'g@example.com', type: 'sign-in' });
    const code = lastCode()!;
    const wrong = code === '000000' ? '111111' : '000000';
    const tries = [];
    for (let i = 0; i < 5; i++) tries.push((await call('/sign-in/email-otp', { email: 'g@example.com', otp: wrong })).status);
    expect(tries, tries.join()).toEqual([400, 400, 400, 400, 400]);
    // The right code no longer works: ask for a new one.
    expect((await call('/sign-in/email-otp', { email: 'g@example.com', otp: code })).status).toBe(403);
    expect(await db.select().from(users).where(eq(users.email, 'g@example.com'))).toHaveLength(0);
  });

  it('refuses the kinds of code this app doesn’t use (no code resets a password)', async () => {
    mailOn();
    expect((await call('/email-otp/send-verification-otp', { email: 'x@example.com', type: 'forget-password' })).status).toBe(403);
    expect((await call('/email-otp/reset-password', { email: 'x@example.com', otp: '123456', password: 'a long enough password' })).status).toBe(404);
  });
});

describe('existing accounts during the switch', () => {
  it('a legacy account gets no code: its password still works, it proves its email, and only then codes work, keeping password and group', async () => {
    mailOn();
    const id = await legacyUser('legacy@example.com', 'oldpass123');
    await call('/email-otp/send-verification-otp', { email: 'legacy@example.com', type: 'sign-in' });
    expect(mail.at(-1)!.subject).toMatch(/with your password/);
    expect(lastCode()).toBeNull();
    // Even a code from the store is refused: Better Auth would otherwise strip the account's password and sessions.
    expect((await call('/sign-in/email-otp', { email: 'legacy@example.com', otp: '123456' })).status).toBe(400);
    expect(await db.select().from(accounts).where(eq(accounts.userId, id))).toHaveLength(1);

    // The existing (short) password still signs in.
    const pw = await call('/sign-in/email', { email: 'legacy@example.com', password: 'oldpass123' });
    expect(pw.status).toBe(200);
    // Confirming the address needs that session; nobody else can ask for it.
    expect((await call('/email-otp/send-verification-otp', { email: 'legacy@example.com', type: 'email-verification' })).status).toBe(403);
    await new Promise((r) => setTimeout(r, 5));
    expect((await call('/email-otp/send-verification-otp', { email: 'legacy@example.com', type: 'email-verification' }, pw.cookie)).status).toBe(200);
    expect((await call('/email-otp/verify-email', { email: 'legacy@example.com', otp: lastCode() }, pw.cookie)).status).toBe(200);
    expect((await db.select().from(users).where(eq(users.id, id)))[0]!.emailVerified).toBe(true);

    // Now a code works, and the password and the group are both still there.
    await db.delete(verifications).where(like(verifications.identifier, 'cooldown:%'));
    await call('/email-otp/send-verification-otp', { email: 'legacy@example.com', type: 'sign-in' });
    expect((await call('/sign-in/email-otp', { email: 'legacy@example.com', otp: lastCode() })).status).toBe(200);
    expect((await call('/sign-in/email', { email: 'legacy@example.com', password: 'oldpass123' })).status).toBe(200);
    expect(await db.select().from(memberships).where(eq(memberships.userId, id))).toHaveLength(1);
  });

  it('new passwords need 15 characters, and with mail on a new account starts from a code', async () => {
    expect((await call('/sign-up/email', { email: 'p@example.com', password: 'fourteen chars', name: '' })).status).toBe(400);
    expect((await call('/sign-up/email', { email: 'p@example.com', password: 'fifteen chars ok', name: '' })).status).toBe(200);
    mailOn();
    expect((await call('/sign-up/email', { email: 'q@example.com', password: 'fifteen chars ok', name: '' })).status).toBe(403);
  });

  it('Google never joins an existing account on its own', () => {
    const o = getAuth().options as { account?: { accountLinking?: { disableImplicitLinking?: boolean; allowDifferentEmails?: boolean } } };
    expect(o.account?.accountLinking).toMatchObject({ disableImplicitLinking: true, allowDifferentEmails: false });
  });
});

describe('password recovery', () => {
  it('an account with no group gets a reset by account mail; nothing goes in any outbox; the link works once and ends every session', async () => {
    mailOn();
    const up = await call('/sign-up/email', { email: 'solo@example.com', password: 'fifteen chars ok', name: 'Solo' }).catch(() => null);
    expect(up?.status).toBe(403); // mail on: accounts start from a code
    const id = await legacyUser('solo@example.com', 'oldpass123', false);
    const old = await call('/sign-in/email', { email: 'solo@example.com', password: 'oldpass123' });
    expect(old.status).toBe(200);
    expect((await call('/request-password-reset', { email: 'solo@example.com', redirectTo: '/reset-password/' })).status).toBe(200);
    const token = lastLink();
    expect(token).toBeTruthy();
    expect(await db.select().from(outbox)).toHaveLength(0);
    expect((await call('/reset-password', { newPassword: 'a brand new passphrase', token })).status).toBe(200);
    expect((await call('/reset-password', { newPassword: 'another new passphrase', token })).status).toBe(400);
    expect(await db.select().from(sessions).where(eq(sessions.userId, id))).toHaveLength(0);
    expect((await call('/sign-in/email', { email: 'solo@example.com', password: 'a brand new passphrase' })).status).toBe(200);
    expect((await securityLog(db, id)).map((e) => e.action)).toEqual(expect.arrayContaining(['recovery.sent', 'password.reset', 'sign-in']));
  });

  it('an unproved address that runs a real group gets no reset link (assisted recovery), with the same public answer', async () => {
    mailOn();
    const id = await legacyUser('typo@exmaple.com');
    const held = await call('/request-password-reset', { email: 'typo@exmaple.com', redirectTo: '/reset-password/' });
    const unknown = await call('/request-password-reset', { email: 'nobody@example.com', redirectTo: '/reset-password/' });
    expect([held.status, held.json]).toEqual([unknown.status, unknown.json]);
    expect(mail).toHaveLength(0);
    expect((await securityLog(db, id)).map((e) => e.action)).toContain('recovery.held');
  });

  it('old reset links come out of the outbox, and the ones still open stop working', async () => {
    const [o] = await db.insert(orgs).values({ name: 'G', sample: false, meta: {} }).returning();
    await db.insert(outbox).values({ orgId: o!.id, channel: 'email', kind: 'password-reset', toAddress: 'a@example.com', subject: 'Reset', body: 'Choose a new password: https://x/api/auth/reset-password/abcdefghijklmnop?callbackURL=/reset-password/', status: 'queued' });
    await db.insert(verifications).values({ id: crypto.randomUUID(), identifier: 'reset-password:abcdefghijklmnop', value: 'u', expiresAt: new Date(Date.now() + 3600e3) });
    expect(await scrubResetSecrets(db)).toEqual({ rows: 1, linksEnded: 1 });
    const [row] = await db.select().from(outbox);
    expect(row).toMatchObject({ body: SCRUBBED, status: 'skipped' });
    expect(await db.select().from(verifications).where(eq(verifications.identifier, 'reset-password:abcdefghijklmnop'))).toHaveLength(0);
    expect(await scrubResetSecrets(db)).toEqual({ rows: 0, linksEnded: 0 });
  });
});

describe('shared devices', () => {
  it('every sign-in on a shared device is capped at 12 hours and ends after 30 idle minutes, on the server', async () => {
    const res = await getAuth().handler(new Request('http://localhost:3000/api/auth/sign-up/email', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3000', cookie: 'cv-shared=1' },
      body: JSON.stringify({ email: 'host@example.com', password: 'fifteen chars ok', name: 'Host' }),
    }));
    expect(res.status).toBe(200);
    const [s] = await db.select().from(sessions);
    expect(s!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + SHARED_CAP_MS + 1000);
    expect(await db.select().from(verifications).where(eq(verifications.identifier, `shared:${sha256(s!.token)}`))).toHaveLength(1);
    expect(await checkShared(db, s!.token, Date.now() + 60e3)).toBe('ok');
    expect(await checkShared(db, s!.token, Date.now() + 60e3 + SHARED_IDLE_MS + 1000)).toBe('ended');
    expect(await db.select().from(sessions)).toHaveLength(0);
  });

  it('a protected request on an ended shared session answers 401', async () => {
    const r = await call('/sign-up/email', { email: 'pos@example.com', password: 'fifteen chars ok', name: 'Pos' });
    const [s] = await db.select().from(sessions);
    await markShared(db, s!.token, Date.now() - SHARED_CAP_MS - 1000);
    await expect(viewerFor(new Headers({ cookie: r.cookie }), db)).rejects.toMatchObject({ status: 401 });
  });

  it('a personal device keeps its 30-day session', async () => {
    await call('/sign-up/email', { email: 'me@example.com', password: 'fifteen chars ok', name: 'Me' });
    const [s] = await db.select().from(sessions);
    expect(s!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * 864e5);
    expect(await checkShared(db, s!.token)).toBe('personal');
  });
});

describe('limits and the security log', () => {
  it('a limit holds when many requests arrive at once (shared storage, one count)', async () => {
    const store = rateLimitStorage(() => db);
    const out = await Promise.all(Array.from({ length: 12 }, () => store.consume('1.2.3.4|/sign-in/email', { window: 60, max: 5 })));
    expect(out.filter((o) => o.allowed)).toHaveLength(5);
    expect(out.find((o) => !o.allowed)!.retryAfter).toBeGreaterThan(0);
  });

  it('records sign-ins and failures before a person is in any group, with no secret in it', async () => {
    mailOn();
    await call('/email-otp/send-verification-otp', { email: 'log@example.com', type: 'sign-in' });
    const code = lastCode()!;
    const r = await call('/sign-in/email-otp', { email: 'log@example.com', otp: code });
    const id = r.json!.user.id as string;
    expect(await db.select().from(memberships).where(eq(memberships.userId, id))).toHaveLength(0);
    await call('/sign-in/email', { email: 'log@example.com', password: 'wrong wrong wrong' });
    const log = await securityLog(db, id);
    expect(log.map((e) => e.action)).toEqual(expect.arrayContaining(['sign-in', 'sign-in.failed']));
    expect(log.find((e) => e.action === 'sign-in')!.method).toBe('code');
    const raw = JSON.stringify(await db.select().from(schema.securityEvents).where(eq(schema.securityEvents.userId, id)));
    expect(raw).not.toContain(code);
    expect(raw).not.toContain('log@example.com');
  });
});

describe('return destinations', () => {
  it('lands on Today unless an allowed path on this site was asked for', () => {
    expect(safeNext(null)).toBe(HOME_PATH);
    expect(safeNext('/')).toBe('/today/');
    expect(safeNext('/accountant/?period=2026-10')).toBe('/accountant/?period=2026-10');
    expect(safeNext('/join/abc/')).toBe('/join/abc/');
    for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com', '/api/state', '/login/', 'javascript:alert(1)', '/%0a']) expect(safeNext(bad), bad).not.toMatch(/evil|api|login|javascript/);
  });
});

describe('invites through the sign-in', () => {
  it('a new person invited by email joins the right group before any sample is made', async () => {
    mailOn();
    const [u] = await db.insert(users).values({ id: 'own', name: 'Owner', email: 'boss@example.com', emailVerified: true }).returning();
    const org = await createSampleOrg(db, { ownerId: u!.id });
    const { createInvite, acceptInvite } = await import('../server/team');
    const { token } = await createInvite(db, { orgId: org.id, userId: 'own', role: 'owner', rooms: null }, { role: 'floor', rooms: ['oakland'], email: 'flo@example.com' });
    await call('/email-otp/send-verification-otp', { email: 'flo@example.com', type: 'sign-in' });
    const r = await call('/sign-in/email-otp', { email: 'flo@example.com', otp: lastCode() });
    const id = r.json!.user.id as string;
    expect(await acceptInvite(db, id, false, token)).toEqual({ orgId: org.id });
    expect(await setupAccount(db, id, false, { name: 'Flo', group: null })).toEqual({ orgId: org.id, created: false });
    const v = await viewerFor(new Headers({ cookie: r.cookie }), db);
    expect(v).toMatchObject({ orgId: org.id, role: 'floor', rooms: ['oakland'] });
    expect(await db.select().from(memberships).where(eq(memberships.userId, id))).toHaveLength(1);
  });
});
