// Step-up (server/step-up.ts): a sensitive change needs a sign-in, a second
// step or a "confirm it's you" from the last 30 minutes; everyday saves never
// do; the sample visitor is never asked; a confirm is the password (or the
// authenticator code when two-step is on); every sensitive change that goes
// through, and every missed confirm, is in the security log.
import { readFileSync } from 'node:fs';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { STEP_UP, STEP_UP_EVENTS } from '../lib/auth/step-up.js';
import { securityLog } from '../server/auth-store';
import { getAuth, resetAuth } from '../server/auth';
import type { Db } from '../server/db/client';
import { memberships, orgs, schema, sessions, users } from '../server/db/schema';
import { RATE } from '../server/http';
import { viewerFor, type Viewer } from '../server/session';
import { confirmPassword, confirmWays, stepUp } from '../server/step-up';
import { freshDb } from './helpers/db';

let db: Db;
const ENV = { ...process.env };
const PW = 'correct horse battery staple';
const STALE = 31 * 60e3;

beforeEach(async () => { db = await freshDb(); });
afterEach(() => { process.env = { ...ENV }; resetAuth(); });

/** A person with a password, signed in; returns their id and the request headers of their browser. */
async function person(email: string) {
  const ctx = await getAuth().$context;
  const id = crypto.randomUUID();
  await db.insert(users).values({ id, name: email.split('@')[0]!, email, emailVerified: true });
  await db.insert(schema.accounts).values({ id: crypto.randomUUID(), accountId: id, providerId: 'credential', userId: id, password: await ctx.password.hash(PW) });
  const res = await getAuth().handler(new Request('http://localhost:3000/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3000', 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130.0 Safari/537.36' }, body: JSON.stringify({ email, password: PW }) }));
  expect(res.status).toBe(200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return { id, headers: () => new Headers({ cookie, 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/130.0 Safari/537.36', 'content-type': 'application/json' }) };
}

async function ownerOfGroup() {
  const p = await person('owner@example.com');
  const [o] = await db.insert(orgs).values({ name: 'Harbor Group', sample: false, meta: {} }).returning();
  await db.insert(memberships).values({ orgId: o!.id, userId: p.id, role: 'owner', rooms: null });
  return { ...p, orgId: o!.id, viewer: (await viewerFor(p.headers(), db)) as Viewer };
}

const age = (userId: string, ms = STALE) => db.update(sessions).set({ createdAt: new Date(Date.now() - ms) }).where(eq(sessions.userId, userId));

describe('a sensitive change', () => {
  it('goes through right after signing in, and is logged', async () => {
    const o = await ownerOfGroup();
    const done = await stepUp(db, o.viewer, o.headers(), 'team.role');
    await done({ member: 'someone' });
    const log = await securityLog(db, o.id);
    expect(log[0]).toMatchObject({ action: 'sensitive.team.role', device: 'Chrome on Mac', detail: { member: 'someone' } });
  });

  it('is refused 30 minutes after signing in, with the reason the browser asks on', async () => {
    const o = await ownerOfGroup();
    await age(o.id);
    await expect(stepUp(db, o.viewer, o.headers(), 'billing.finalize')).rejects.toMatchObject({ status: 403, reason: 'confirm', message: expect.stringMatching(/finalize an invoice/) });
    // Everyday reading and saving still work on the same session.
    await expect(viewerFor(o.headers(), db)).resolves.toMatchObject({ userId: o.id });
  });

  it('goes through again after confirming with the password, for 30 minutes', async () => {
    const o = await ownerOfGroup();
    await age(o.id);
    expect(await confirmWays(db, o.headers())).toMatchObject({ way: 'password', fresh: false });
    await expect(confirmPassword(db, o.viewer, o.headers(), { password: 'not it at all' })).rejects.toMatchObject({ name: 'InputError' });
    expect((await securityLog(db, o.id))[0]).toMatchObject({ action: 'identity.failed', method: 'password' });
    await expect(stepUp(db, o.viewer, o.headers(), 'data.export')).rejects.toMatchObject({ reason: 'confirm' });
    await confirmPassword(db, o.viewer, o.headers(), { password: PW });
    expect((await securityLog(db, o.id))[0]).toMatchObject({ action: 'identity.confirmed' });
    expect(await confirmWays(db, o.headers())).toMatchObject({ fresh: true });
    await expect(stepUp(db, o.viewer, o.headers(), 'data.export')).resolves.toBeTypeOf('function');
    // The confirm is this session's alone, and it runs out.
    await expect(stepUp(db, o.viewer, o.headers(), 'data.export', Date.now() + STALE)).rejects.toMatchObject({ reason: 'confirm' });
    // Never logged: the password itself.
    expect(JSON.stringify(await securityLog(db, o.id))).not.toContain(PW);
  });

  it('confirms with the authenticator when two-step is on, never the password alone', async () => {
    const o = await ownerOfGroup();
    await db.update(users).set({ twoFactorEnabled: true }).where(eq(users.id, o.id));
    // A session that passed its second step: stamped like Better Auth does after the code.
    await db.update(sessions).set({ twoStepAt: new Date(Date.now() - STALE), createdAt: new Date(Date.now() - STALE) }).where(eq(sessions.userId, o.id));
    const v = await viewerFor(o.headers(), db);
    expect(await confirmWays(db, o.headers())).toMatchObject({ way: 'authenticator', fresh: false });
    await expect(confirmPassword(db, v, o.headers(), { password: PW })).rejects.toMatchObject({ name: 'InputError', message: expect.stringMatching(/authenticator/) });
    await expect(stepUp(db, v, o.headers(), 'team.invite')).rejects.toMatchObject({ reason: 'confirm' });
    // Passing the code again (twoStepAt now) makes it fresh.
    await db.update(sessions).set({ twoStepAt: new Date() }).where(eq(sessions.userId, o.id));
    await expect(stepUp(db, v, o.headers(), 'team.invite')).resolves.toBeTypeOf('function');
  });

  it('never asks the sample visitor', async () => {
    const res = await getAuth().api.signInAnonymous({ asResponse: true });
    const headers = new Headers({ cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') });
    const v = await viewerFor(headers, db);
    await db.update(sessions).set({ createdAt: new Date(Date.now() - STALE) }).where(eq(sessions.userId, v.userId));
    await expect(stepUp(db, v, headers, 'group.delete')).resolves.toBeTypeOf('function');
    await expect(confirmPassword(db, v, headers, { password: 'x' })).rejects.toMatchObject({ status: 403 });
  });

  it('is refused through the real route, and the same request goes through once confirmed', async () => {
    const o = await ownerOfGroup();
    const send = async () => {
      const { POST } = await import('../app/api/inputs/reset/route');
      return POST(new Request('http://localhost/api/inputs/reset', { method: 'POST', headers: o.headers() }));
    };
    await age(o.id);
    const refused = await send();
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'forbidden', reason: 'confirm' });
    const { POST } = await import('../app/api/account/confirm/route');
    const ok = await POST(new Request('http://localhost/api/account/confirm', { method: 'POST', headers: o.headers(), body: JSON.stringify({ password: PW }) }));
    expect(ok.status).toBe(200);
    expect((await send()).status).toBe(200);
    expect((await securityLog(db, o.id)).map((e) => e.action)).toContain('sensitive.data.reset');
  });
});

describe('every sensitive route asks', () => {
  /** Each route, and what it guards. A route missing here or not calling stepUp for it fails. */
  const ROUTES: Record<string, keyof typeof STEP_UP> = {
    'app/api/billing/finalize/route.ts': 'billing.finalize',
    'app/api/billing/attest/route.ts': 'billing.attest',
    'app/api/actions/route.ts': 'billing.approve',
    'app/api/team/invites/route.ts': 'team.invite',
    'app/api/team/members/[userId]/route.ts': 'team.role',
    'app/api/team/members/[userId]/remove/route.ts': 'team.remove',
    'app/api/export/route.ts': 'data.export',
    'app/api/storage/download/route.ts': 'data.export',
    'app/api/inputs/reset/route.ts': 'data.reset',
    'app/api/team/forget/route.ts': 'data.forget',
    'app/api/org/delete/route.ts': 'group.delete',
    'app/api/toast/connect/route.ts': 'toast.connect',
    'app/api/toast/disconnect/route.ts': 'toast.disconnect',
    'app/api/pos/connect/route.ts': 'pos.connect',
    'app/api/pos/disconnect/route.ts': 'pos.disconnect',
    'app/api/org/security/route.ts': 'policy.change',
    'app/api/org/sso/route.ts': 'sso.change',
  };

  it('calls stepUp for what it changes', () => {
    for (const [file, what] of Object.entries(ROUTES)) expect(readFileSync(file, 'utf8'), file).toContain(`stepUp(db, v, req.headers, '${what}')`);
    expect(new Set(Object.values(ROUTES))).toEqual(new Set(Object.keys(STEP_UP)));
  });

  it('has words for the security log, and the confirm has a limit of its own', () => {
    for (const k of Object.keys(STEP_UP)) expect(STEP_UP_EVENTS[`sensitive.${k}` as keyof typeof STEP_UP_EVENTS]).toBeTruthy();
    expect(RATE.confirm.max).toBeLessThanOrEqual(5);
  });
});
