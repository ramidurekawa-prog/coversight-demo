// Deny by default, for what is saved and what runs on its own. docs/release/actions.json
// lists every saved decision key and every job, and who may write or start each; this
// file holds the code to that list, as tests/route-matrix.test.ts does for routes:
//   1. a key or a job that is not listed (or is listed and gone) fails the build,
//   2. every role gets from saveAction exactly the answer the list gives it,
//   3. a job's schedule is the one in vercel.json, and the scheduler runs nothing unlisted,
//   4. "Run now" is refused for every role the list keeps from it, and for the jobs it never starts.
import { readFileSync } from 'node:fs';

import { eq, like } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { ACTION_CLASSES, ACTION_KEYS, saveAction } from '../server/actions';
import { getAuth, resetAuth } from '../server/auth';
import { setDb, type Db } from '../server/db/client';
import { memberships, verifications } from '../server/db/schema';
import { JOBS } from '../server/jobs';
import { InputError } from '../server/org';
import { AuthError, viewerFor } from '../server/session';
import { can, rolesWith, ROLES } from '../lib/auth/roles.js';
import { freshDb } from './helpers/db';

type Action = { key: string; scope: string; class: string; writers: 'any' | string[]; note?: string };
type Job = { job: string; cron: string | null; runNow: boolean; scope: string; note?: string };
const LIST = JSON.parse(readFileSync('docs/release/actions.json', 'utf8')) as { actions: Action[]; jobs: Job[]; cronReads: string[] };
const writersOf = (a: Action): string[] => (a.writers === 'any' ? [...(ROLES as string[])] : a.writers);

describe('the list of saved decision keys', () => {
  it('names every key in ACTION_KEYS, once, with its scope and class, and nothing that is gone', () => {
    const inCode = (Object.entries(ACTION_KEYS) as [string, { scope: string; class?: string }][]).map(([key, s]) => `${key} ${s.scope} ${s.class}`).sort();
    expect(LIST.actions.map((a) => `${a.key} ${a.scope} ${a.class}`).sort()).toEqual(inCode);
  });

  it('gives every key a writer rule the one list of roles knows', () => {
    for (const a of LIST.actions) {
      expect(['room', 'group', 'person'], a.key).toContain(a.scope);
      expect(ACTION_CLASSES as readonly string[], a.key).toContain(a.class);
      expect(a.writers === 'any' || Array.isArray(a.writers), a.key).toBe(true);
      for (const r of writersOf(a)) expect(ROLES, a.key).toContain(r);
      // "any" is the only way to say every role, and a key nobody writes says why.
      if (Array.isArray(a.writers)) expect(a.writers.length, a.key).toBeLessThan(ROLES.length);
      if (Array.isArray(a.writers) && !a.writers.length) expect((a.note ?? '').length, a.key).toBeGreaterThan(20);
    }
  });

  describe('held to the list', () => {
    let db: Db;
    let orgId: string;
    let userId: string;
    beforeAll(async () => {
      db = await freshDb();
      setDb(db);
      resetAuth();
      const res = await getAuth().api.signUpEmail({ body: { email: 'keys@example.com', password: 'correct horse battery', name: 'Keys' }, asResponse: true });
      const v = await viewerFor(new Headers({ cookie: res.headers.get('set-cookie')!.split(';')[0]! }), db);
      orgId = v.orgId;
      userId = v.userId;
    }, 120_000);

    /**
     * What saveAction says to a role, before it looks at the value: a value no key accepts gets either the
     * role's refusal (403) or, past the role rules, "invalid …". The person is given the room, so a 403 is
     * never about the room.
     */
    const answer = async (role: string, key: string) => {
      try {
        await saveAction(db, { orgId, userId, role: role as never, rooms: can(role, 'rooms.all') ? null : ['oakland'] }, { roomId: 'oakland', key, value: Symbol('no key takes this') });
        return 'saved';
      } catch (e) {
        if (e instanceof AuthError && e.status === 403) return 'refused';
        if (e instanceof InputError && /^invalid /.test(e.message)) return 'allowed';
        throw e;
      }
    };

    it('every role, every key: refused unless the list names the role as a writer', async () => {
      const got: Record<string, string[]> = {};
      for (const a of LIST.actions) {
        got[a.key] = [];
        for (const role of ROLES as string[]) {
          const said = await answer(role, a.key);
          expect(said, `${role} ${a.key}`).not.toBe('saved');
          if (said === 'allowed') got[a.key]!.push(role);
        }
      }
      expect(got).toEqual(Object.fromEntries(LIST.actions.map((a) => [a.key, writersOf(a)])));
    }, 120_000);

    it('a group key is written by those who run the group, or keep the books for a finance key, and never by more', () => {
      for (const a of LIST.actions.filter((x) => x.scope === 'group')) {
        const most = (ROLES as string[]).filter((r) => can(r, 'group.manage') || (a.class === 'finance' && can(r, 'books.write')));
        for (const r of writersOf(a)) expect(most, `${a.key} ${r}`).toContain(r);
      }
      // The keys only the owner writes, so one cannot be opened to an admin without this failing.
      expect(LIST.actions.filter((a) => Array.isArray(a.writers) && a.writers.join() === rolesWith('group.own').join()).map((a) => a.key).sort()).toEqual(['brain.bonus', 'data.ai', 'network.share', 'pricing']);
    });
  });
});

describe('the list of jobs', () => {
  it('names every job in JOBS, once, with its schedule, and nothing that is gone', () => {
    const inCode = (Object.entries(JOBS) as [string, { cron: string | null }][]).map(([job, j]) => `${job} ${j.cron}`).sort();
    expect(LIST.jobs.map((j) => `${j.job} ${j.cron}`).sort()).toEqual(inCode);
    for (const j of LIST.jobs) expect(['group', 'all-groups'], j.job).toContain(j.scope);
  });

  it('vercel.json schedules exactly the listed jobs that have a cron, at the listed time', () => {
    const crons = (JSON.parse(readFileSync('vercel.json', 'utf8')) as { crons: { path: string; schedule: string }[] }).crons;
    expect(crons.map((c) => `${c.path} ${c.schedule}`).sort()).toEqual(LIST.jobs.filter((j) => j.cron).map((j) => `/api/cron/${j.job} ${j.cron}`).sort());
  });

  it('the scheduler’s address answers a listed job or a listed read-only report, and nothing else', async () => {
    const src = readFileSync('app/api/cron/[job]/route.ts', 'utf8');
    // Every name the route handles by itself is on the list of reads; every other name must be a job.
    expect([...src.matchAll(/job === '([\w-]+)'/g)].map((m) => m[1]).sort()).toEqual([...LIST.cronReads].sort());
    for (const name of LIST.cronReads) expect(Object.keys(JOBS)).not.toContain(name);
    expect(src).toContain('if (!(job in JOBS)) return Response.json({ error: `unknown job \'${job}\'` }, { status: 404 });');
    setDb(await freshDb());
    process.env.CRON_SECRET = 'test-secret';
    try {
      const { GET } = await import('../app/api/cron/[job]/route');
      const ask = (job: string, secret = 'test-secret') => GET(new Request(`http://localhost/api/cron/${job}`, { headers: { authorization: `Bearer ${secret}` } }), { params: Promise.resolve({ job }) });
      expect((await ask('not-a-job')).status).toBe(404);
      for (const name of [...LIST.jobs.map((j) => j.job), ...LIST.cronReads, 'not-a-job']) expect((await ask(name, 'wrong')).status, name).toBe(401);
    } finally { delete process.env.CRON_SECRET; }
  }, 120_000);

  describe('Run now, held to the list', () => {
    let db: Db;
    let me: Headers;
    let userId: string;
    const run = async (role: string, job: unknown) => {
      await db.update(memberships).set({ role: role as never, rooms: can(role, 'rooms.all') ? null : ['berkeley'] }).where(eq(memberships.userId, userId));
      // This asks more often than "Run now" allows in a minute; the limit itself is held by tests/http-limits.test.ts.
      await db.delete(verifications).where(like(verifications.identifier, 'rate:api:jobs-run:%'));
      const { POST } = await import('../app/api/jobs/route');
      return POST(new Request('http://localhost/api/jobs', { method: 'POST', headers: new Headers([...me, ['content-type', 'application/json']]), body: JSON.stringify({ job }) }));
    };
    beforeAll(async () => {
      db = await freshDb();
      setDb(db);
      resetAuth();
      const res = await getAuth().api.signUpEmail({ body: { email: 'jobs@example.com', password: 'correct horse battery', name: 'Jobs' }, asResponse: true });
      me = new Headers({ cookie: res.headers.get('set-cookie')!.split(';')[0]! });
      userId = (await viewerFor(me, db)).userId;
    }, 120_000);

    it('every role: only those who run the group get past the role check', async () => {
      // 'cleanup' is never started from here, so a role that gets past the check is told 400 and nothing runs.
      const past: string[] = [];
      for (const role of ROLES as string[]) {
        const res = await run(role, 'cleanup');
        expect([400, 403], role).toContain(res.status);
        if (res.status === 400) past.push(role);
        else expect(await res.json(), role).toMatchObject({ code: 'forbidden' });
      }
      expect(past).toEqual(rolesWith('group.manage'));
    }, 120_000);

    it('the jobs the list says are never started from System are refused for an owner, and so is an unlisted name', async () => {
      const never = LIST.jobs.filter((j) => !j.runNow).map((j) => j.job);
      expect(never.sort()).toEqual(['cleanup', 'train']);
      for (const job of [...never, 'not-a-job', 'own-data-plan', 'verified-review', '', null]) expect((await run('owner', job)).status, String(job)).toBe(400);
      // Those are the only names the route turns away among the jobs: every other listed job is one it starts.
      const src = readFileSync('app/api/jobs/route.ts', 'utf8');
      expect([...new Set([...src.matchAll(/job === '(\w+)'/g)].map((m) => m[1]!))].sort()).toEqual(never);
      // A pass over every group is never one group's to start.
      for (const j of LIST.jobs) if (j.scope === 'all-groups') expect(j.runNow, j.job).toBe(false);
    }, 120_000);
  });
});
