// Deny by default. docs/release/routes.json lists every API route, who may
// call it and what it can reach; this file holds the code to that list:
//   1. a route or method that is not listed fails the build,
//   2. only the nine named routes may answer without a signed-in member,
//   3. every other route answers 401 with no session,
//   4. a role the list leaves out is refused (403),
//   5. a room-level person asking for a room that is not theirs gets nothing.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { getAuth, resetAuth } from '../server/auth';
import { setDb, type Db } from '../server/db/client';
import { jobRuns, memberships } from '../server/db/schema';
import { viewerFor } from '../server/session';
import { ROLES, can } from '../lib/auth/roles.js';
import { freshDb } from './helpers/db';

type Entry = { route: string; method: string; auth: string; roles: 'any' | string[] | null; scope: string; roomParam?: string; note?: string };
const MATRIX = (JSON.parse(readFileSync('docs/release/routes.json', 'utf8')) as { routes: Entry[] }).routes;

/** The only routes that may answer without a signed-in member of the group. Adding one is a decision: write the reason here. */
const NOT_SESSION: Record<string, string> = {
  '/api/auth/[...all]': 'auth-library', // signing in has to work before there is a session
  '/api/cron/[job]': 'cron-secret', // the scheduler, with CRON_SECRET
  '/api/health': 'public', // uptime check: says only whether the database answers and its schema is current
  '/api/invites/[token]': 'invite-token', // shows an invite before the person has an account
  '/api/invites/accept': 'session-no-group', // signed in, joining their first group
  '/api/account/setup': 'session-no-group', // signed in, finishing a new account before it has a group
  '/api/scim/v2/[...path]': 'scim-secret', // a group's identity provider adding and removing people, with the group's own secret
  '/api/attest/[token]': 'attest-token', // an outside accountant, who is never a member, signs off on one month's statement by its one-time link
  '/api/scorecard': 'public', // the public scorecard: counts across real groups, figures only past a floor of 3 restaurants
};

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : n === 'route.ts' ? [p] : []; });
}
const FILES = walk('app/api');
const routeOf = (file: string) => file.replace(/\\/g, '/').replace(/^app/, '').replace(/\/route\.ts$/, '');
const methodsOf = (src: string) => [...src.matchAll(/export (?:async )?function (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]!);

const VERBS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const ID = '00000000-0000-4000-8000-000000000000';
async function call(e: Entry, headers: Headers, query = '') {
  const mod = (await import(`../app${e.route}/route`)) as Record<string, Handler>;
  const body = e.method === 'GET' ? undefined : '{}';
  const req = new Request(`http://localhost${e.route}${query}`, { method: e.method, headers: new Headers([...headers, ['content-type', 'application/json']]), body });
  return mod[e.method]!(req, { params: Promise.resolve({ id: ID, userId: 'nobody', token: 'x'.repeat(32), job: 'sync', provider: 'square' }) });
}

describe('the route list', () => {
  it('names every route and method in app/api, and nothing that is gone', () => {
    const inCode = FILES.flatMap((f) => { const m = methodsOf(readFileSync(f, 'utf8')); return (m.length ? m : ['*']).map((x) => `${x} ${routeOf(f)}`); }).sort();
    const listed = MATRIX.map((e) => `${e.method} ${e.route}`).sort();
    expect(listed).toEqual(inCode);
  });

  it('lets only the nine named routes answer without a signed-in member', () => {
    const open = MATRIX.filter((e) => e.auth !== 'session');
    expect(Object.fromEntries(open.map((e) => [e.route, e.auth]))).toEqual(NOT_SESSION);
    for (const f of FILES) {
      if (NOT_SESSION[routeOf(f)]) continue;
      const src = readFileSync(f, 'utf8');
      // One sign-in check per handler, at least: viewerFor, or viewerWithSession (server/session.ts), which runs the same gate and also hands back the session facts,
      // or saverFor, which is viewerFor followed by the everyday-save count (B9.6d; tests/save-limit.test.ts holds it to a 401 with nobody signed in).
      expect(src.split(/\b(?:viewer(?:For|WithSession)|saverFor)\(/).length - 1, routeOf(f)).toBeGreaterThanOrEqual(methodsOf(src).length);
    }
  });

  it('gives every entry a role rule and a scope', () => {
    for (const e of MATRIX) {
      expect(['rooms', 'group', 'own', 'none', 'all-groups'], e.route).toContain(e.scope);
      if (e.auth === 'session') expect(e.roles === 'any' || (Array.isArray(e.roles) && e.roles.length > 0), e.route).toBe(true);
      for (const r of Array.isArray(e.roles) ? e.roles : []) expect(ROLES).toContain(r);
    }
  });
});

describe('the routes, held to the list', () => {
  let floor: Headers;
  let db: Db;
  let orgId: string;
  beforeAll(async () => {
    db = await freshDb();
    setDb(db);
    resetAuth();
    const res = await getAuth().api.signUpEmail({ body: { email: 'floor@example.com', password: 'correct horse battery', name: 'Floor' }, asResponse: true });
    floor = new Headers({ cookie: res.headers.get('set-cookie')!.split(';')[0]! });
    const v = await viewerFor(floor, db);
    orgId = v.orgId;
    // A floor manager of one room: the least a member can be.
    await db.update(memberships).set({ role: 'floor', rooms: ['berkeley'] }).where(eq(memberships.userId, v.userId));
  }, 120_000);

  const session = MATRIX.filter((e) => e.auth === 'session');

  it('no session: every one of them answers 401 and nothing else', async () => {
    for (const e of session) {
      const res = await call(e, new Headers());
      expect(res.status, `${e.method} ${e.route}`).toBe(401);
      expect(await res.json(), `${e.method} ${e.route}`).toMatchObject({ code: 'unauthenticated' });
    }
  }, 120_000);

  it('the open routes give nothing away with no session', async () => {
    const health = await (await import('../app/api/health/route')).GET();
    // Changed on purpose (2026-12-19): `schema` says whether every migration this build ships is applied
    // ('current', 'behind' or 'unknown'), so the uptime check catches a deploy whose migrations failed. Counts only, no names.
    const said = await health.json();
    expect(Object.keys(said).sort()).toEqual(['database', 'ok', 'schema', 'wall']);
    expect(said).toEqual({ ok: true, database: 'ok', schema: 'current', wall: 'up' });
    const invite = await call(MATRIX.find((e) => e.route === '/api/invites/[token]')!, new Headers());
    expect(invite.status).toBe(404);
    const accept = await call(MATRIX.find((e) => e.route === '/api/invites/accept')!, new Headers());
    expect(accept.status).toBe(401);
    const cron = await call(MATRIX.find((e) => e.route === '/api/cron/[job]')!, new Headers());
    expect([401, 503]).toContain(cron.status);
    // The provider's address answers nothing without the group's secret, and nothing to a made-up one.
    const scim = await import('../app/api/scim/v2/[...path]/route');
    for (const h of [new Headers(), new Headers({ authorization: 'Bearer cvscim_' + 'x'.repeat(43) }), floor]) {
      const r = await scim.GET(new Request('http://localhost/api/scim/v2/Users', { headers: h }), { params: Promise.resolve({ path: ['Users'] }) });
      expect(r.status).toBe(401);
      expect(await r.text()).not.toContain('@');
    }
    process.env.CRON_SECRET = 'test-secret';
    try {
      const wrong = await call(MATRIX.find((e) => e.route === '/api/cron/[job]')!, new Headers({ authorization: 'Bearer nope' }));
      expect(wrong.status).toBe(401);
    } finally { delete process.env.CRON_SECRET; }
  });

  it('a floor manager is refused on every route the list keeps from them', async () => {
    for (const e of session.filter((x) => Array.isArray(x.roles) && !x.roles.includes('floor'))) {
      const res = await call(e, floor);
      expect(res.status, `${e.method} ${e.route}`).toBe(403);
      expect(await res.json(), `${e.method} ${e.route}`).toMatchObject({ code: 'forbidden' });
    }
  }, 120_000);

  it('a floor manager of one room gets nothing from another room', async () => {
    for (const e of session.filter((x) => x.roomParam)) {
      const res = await call(e, floor, `?${e.roomParam}=oakland`);
      expect([400, 403], `${e.method} ${e.route}`).toContain(res.status);
    }
  }, 120_000);

  it('a room-level person sees that a job ran, never what it found', async () => {
    await db.insert(jobRuns).values([
      { job: 'billing', orgId, ok: true, finishedAt: new Date(), detail: { period: '2026-10', totalCents: 123456 } },
      { job: 'cleanup', orgId: null, ok: true, finishedAt: new Date(), detail: { guests: 4, orgs: 4 } },
    ]);
    const body = (await (await call(MATRIX.find((e) => e.route === '/api/jobs' && e.method === 'GET')!, floor)).json()) as { runs: { job: string; ok: boolean; detail: unknown }[] };
    expect(body.runs.map((r) => r.job).sort()).toEqual(['billing', 'cleanup']);
    expect(JSON.stringify(body)).not.toContain('123456');
    for (const r of body.runs) expect(r.detail).toBeNull();
  });

  it('the health summary is refused to a floor manager and gives an owner counts, never what a run found', async () => {
    const e = MATRIX.find((x) => x.route === '/api/system/health' && x.method === 'GET')!;
    expect(e.roles).toEqual(ROLES.filter((r) => can(r, 'group.manage')));
    expect((await call(e, floor)).status).toBe(403);
    await db.insert(jobRuns).values({ job: 'proof', orgId, ok: false, finishedAt: new Date(), detail: { error: 'secret-detail-777' } });
    const v = await viewerFor(floor, db);
    await db.update(memberships).set({ role: 'owner', rooms: null }).where(eq(memberships.userId, v.userId));
    try {
      const res = await call(e, floor);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { alerts: string[]; jobs: { failed: { job: string }[] } };
      expect(body.jobs.failed.map((f) => f.job)).toEqual(['proof']);
      expect(body.alerts).toContain('jobs.failed');
      expect(JSON.stringify(body)).not.toMatch(/secret-detail-777|123456|example\.com/);
    } finally {
      await db.update(memberships).set({ role: 'floor', rooms: ['berkeley'] }).where(eq(memberships.userId, v.userId));
    }
  });

  it('never lists a verb the handler does not export', async () => {
    for (const e of session) {
      const mod = (await import(`../app${e.route}/route`)) as Record<string, unknown>;
      expect(VERBS.filter((m) => typeof mod[m] === 'function').sort(), e.route).toEqual(session.filter((x) => x.route === e.route).map((x) => x.method).sort());
    }
  });
});
