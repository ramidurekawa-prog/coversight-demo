// The everyday saves share one wide limit per person (release record B9.6d).
// Under it nothing changes; past it a save answers 429 with Retry-After and
// stores nothing; one person's count never holds up another person or group;
// the window ends. Reads and scheduled jobs are never counted. The count is
// one row per person, written with one statement and no lock. The last block
// fails when a writing route in docs/release/routes.json has neither a limit
// nor a stated reason, so a new save route cannot ship without one.
import { readFileSync } from 'node:fs';

import { and, eq, like } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { getAuth, resetAuth } from '../server/auth';
import { countInWindow } from '../server/auth-store';
import { setDb, type Db } from '../server/db/client';
import { actions, rooms, tasks, verifications } from '../server/db/schema';
import { limitSaves, RATE, RateLimitError } from '../server/http';
import { saverFor, viewerFor } from '../server/session';
import { freshDb } from './helpers/db';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const json = (who: Headers) => new Headers([...who, ['content-type', 'application/json']]);

describe('the everyday saves', () => {
  let db: Db;
  let owner: Headers;
  let other: Headers;
  let me: { orgId: string; userId: string };
  let room: string;

  const signUp = async (email: string) => {
    const res = await getAuth().api.signUpEmail({ body: { email, password: 'correct horse battery', name: 'Person' }, asResponse: true });
    return new Headers({ cookie: res.headers.get('set-cookie')!.split(';')[0]! });
  };
  const save = async (who: Headers, value: unknown) => {
    const { POST } = await import('../app/api/actions/route');
    return POST(new Request('http://localhost/api/actions', { method: 'POST', headers: json(who), body: JSON.stringify({ roomId: '', key: 'today.layout', value }) }));
  };
  /** How many times this group's layout choice has been stored (each save adds a row). */
  const stored = async () => (await db.select({ id: actions.id }).from(actions).where(and(eq(actions.orgId, me.orgId), eq(actions.key, 'today.layout')))).length;
  /** Use up what is left of this person's minute but `leave`, without sending hundreds of requests. */
  const useUp = async (who: { orgId: string; userId: string }, leave = 0) => {
    for (let i = 0; i < RATE.save.max - leave; i++) await limitSaves(db, who);
  };

  beforeAll(async () => {
    db = await freshDb();
    setDb(db);
    resetAuth();
    owner = await signUp('owner@example.com');
    other = await signUp('other@example.com');
    const v = await viewerFor(owner, db);
    me = { orgId: v.orgId, userId: v.userId };
    room = (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, v.orgId)))[0]!.id;
  }, 120_000);

  it('the numbers are in the one table, and wide: several saves a second for a whole minute', () => {
    expect(RATE.save.window).toBe(60);
    expect(RATE.save.max / RATE.save.window).toBeGreaterThanOrEqual(5);
  });

  it('under the limit a save is stored and answered as before; over it the save is refused and nothing is stored', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const first = await save(owner, { order: ['a'] });
    expect(first.status).toBe(200);
    expect(await stored()).toBe(1);

    // One left: the last save inside the limit still goes through.
    await useUp(me, 2);
    expect((await save(owner, { order: ['b'] })).status).toBe(200);
    expect(await stored()).toBe(2);

    vi.setSystemTime(Date.now() + 5_000);
    const over = await save(owner, { order: ['c'] });
    expect(over.status).toBe(429);
    const wait = Number(over.headers.get('retry-after'));
    expect(wait).toBe(RATE.save.window - 5);
    expect(await over.json()).toEqual({ error: 'Too many requests. Try again in a moment.', code: 'rate_limited' });
    expect(await stored()).toBe(2);

    // Every other save by this person is held by the same count, and stores nothing.
    const { POST: newTask } = await import('../app/api/tasks/route');
    const task = await newTask(new Request('http://localhost/api/tasks', { method: 'POST', headers: json(owner), body: JSON.stringify({ roomId: room, approvalId: 'limit:test', title: 'Call the fish supplier', system: 'Toast', diff: [] }) }));
    expect(task.status).toBe(429);
    expect(await db.select().from(tasks)).toEqual([]);
    const { POST: markRead } = await import('../app/api/notifications/route');
    expect((await markRead(new Request('http://localhost/api/notifications', { method: 'POST', headers: json(owner), body: JSON.stringify({ ids: 'all' }) }))).status).toBe(429);

    // Reading is never counted: the same person still gets every page.
    const { GET: listTasks } = await import('../app/api/tasks/route');
    const { GET: bell } = await import('../app/api/notifications/route');
    for (let i = 0; i < 3; i++) {
      expect((await listTasks(new Request('http://localhost/api/tasks', { headers: owner }))).status).toBe(200);
      expect((await bell(new Request('http://localhost/api/notifications', { headers: owner }))).status).toBe(200);
    }

    // Someone else, in their own group, is not held up by it.
    expect((await save(other, { order: ['z'] })).status).toBe(200);

    // The window ends and the same person saves again.
    vi.setSystemTime(Date.now() + RATE.save.window * 1000 + 1);
    expect((await save(owner, { order: ['d'] })).status).toBe(200);
    expect(await stored()).toBe(3);
  }, 120_000);

  it('is counted per person and per group, never shared', async () => {
    const a = { orgId: 'g1', userId: 'u1' };
    await useUp(a);
    await expect(limitSaves(db, a)).rejects.toBeInstanceOf(RateLimitError);
    // A colleague in the same group, and the same person in another group.
    await limitSaves(db, { orgId: 'g1', userId: 'u2' });
    await limitSaves(db, { orgId: 'g2', userId: 'u1' });
    // A costly route's own limit is a different count.
    const { limit } = await import('../server/http');
    await limit(db, 'sous', RATE.ai, a);
  }, 60_000);

  it('keeps one row per person however many saves, written in one statement with no lock; a refusal writes nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const rule = { window: 60, max: 5 };
    const rows = () => db.select().from(verifications).where(like(verifications.identifier, 'rate:save:cheap:%'));
    const run = vi.spyOn(db, 'transaction');
    for (let i = 0; i < rule.max; i++) expect(await countInWindow(db, 'save:cheap:p', rule)).toEqual({ allowed: true, retryAfter: null });
    expect(run).not.toHaveBeenCalled();
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({ id: 'rate:save:cheap:p', value: String(rule.max) });

    const started = Date.now();
    vi.setSystemTime(started + 20_000);
    const refused = await countInWindow(db, 'save:cheap:p', rule);
    expect(refused).toEqual({ allowed: false, retryAfter: 40 });
    // Refused again and again: the row is not touched, and the wait counts down.
    vi.setSystemTime(started + 30_000);
    for (let i = 0; i < 20; i++) expect(await countInWindow(db, 'save:cheap:p', rule)).toEqual({ allowed: false, retryAfter: 30 });
    expect((await rows())[0]).toMatchObject({ value: String(rule.max) });

    // Another server instance (it has not seen this person) reads the same answer from the row.
    const elsewhere = Object.create(db) as Db;
    expect(await countInWindow(elsewhere, 'save:cheap:p', rule)).toEqual({ allowed: false, retryAfter: 30 });

    // The window ends: the same row starts again at one, with a new end.
    vi.setSystemTime(started + rule.window * 1000);
    expect(await countInWindow(db, 'save:cheap:p', rule)).toEqual({ allowed: true, retryAfter: null });
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({ value: '1' });
    expect((await rows())[0]!.expiresAt.getTime()).toBe(started + 2 * rule.window * 1000);

    // The cleanup job removes the row once it has expired, like every other count.
    const { pruneAuthStore } = await import('../server/auth-store');
    await pruneAuthStore(db, new Date(started + 3 * rule.window * 1000 + 1));
    expect(await rows()).toEqual([]);
  }, 60_000);

  it('many saves at once are counted exactly: never one more than the limit gets through', async () => {
    // On PGlite these take turns; with PG_FRESH_URL set they run on separate connections of a real PostgreSQL.
    const rule = { window: 60, max: 20 };
    const results = await Promise.all(Array.from({ length: 50 }, () => countInWindow(db, 'save:race:p', rule)));
    expect(results.filter((r) => r.allowed)).toHaveLength(rule.max);
    expect(results.filter((r) => !r.allowed).every((r) => (r.retryAfter ?? 0) > 0 && (r.retryAfter ?? 0) <= rule.window)).toBe(true);
    const [row] = await db.select().from(verifications).where(eq(verifications.id, 'rate:save:race:p'));
    expect(row).toMatchObject({ value: String(rule.max) });
  }, 60_000);

  it('saverFor is viewerFor plus one count: the same person, and a refusal once the minute is used up', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 10 * RATE.save.window * 1000);
    expect(await saverFor(other, db)).toEqual(await viewerFor(other, db));
    const v = await viewerFor(other, db);
    await useUp(v, 1);
    await expect(saverFor(other, db)).rejects.toBeInstanceOf(RateLimitError);
    // Nobody signed in is told to sign in, not to slow down.
    await expect(saverFor(new Headers(), db)).rejects.toMatchObject({ status: 401 });
  }, 60_000);
});

describe('every writing route', () => {
  type Row = { route: string; method: string; auth: string; limit?: string; unlimited?: string };
  const all = (JSON.parse(readFileSync('docs/release/routes.json', 'utf8')) as { routes: Row[] }).routes;
  const writes = all.filter((r) => r.method !== 'GET');
  const source = (r: Row) => readFileSync(`app${r.route}/route.ts`, 'utf8');
  /** The source of one exported method of a route file, up to the next export. */
  const handler = (r: Row, method = r.method) => {
    const src = source(r);
    const at = src.search(new RegExp(`export (async function|const) ${method}\\b`));
    if (at < 0) return '';
    const rest = src.slice(at + 1);
    const end = rest.search(/\nexport /);
    return end < 0 ? rest : rest.slice(0, end);
  };
  const SAVE = /\b(saverFor|limitSaves)\(/;

  it('has a limit from the one table, or says why it has none', () => {
    const missing = writes.filter((r) => !r.limit && !r.unlimited).map((r) => `${r.method} ${r.route}`);
    expect(missing, 'add "limit" (a key of RATE in server/http.ts; "save" for an everyday save) or "unlimited" (the reason) to these in docs/release/routes.json').toEqual([]);
    for (const r of writes) {
      expect(!!r.limit && !!r.unlimited, `${r.method} ${r.route} states both`).toBe(false);
      if (r.limit) for (const key of r.limit.split(', ')) expect(Object.keys(RATE), `${r.method} ${r.route}`).toContain(key);
      if (r.unlimited) expect(r.unlimited.length, `${r.method} ${r.route}`).toBeGreaterThan(20);
    }
  });

  it('counts what it says it counts, in the handler for that method', () => {
    for (const r of writes.filter((w) => w.limit)) {
      const body = handler(r);
      expect(body, `${r.method} ${r.route}`).not.toBe('');
      for (const key of r.limit!.split(', ')) {
        if (key === 'save') expect(body, `${r.method} ${r.route} takes the person through saverFor (server/session.ts)`).toMatch(SAVE);
        // A costly route's own count may sit in a function its methods share (provisioning), so the file is read.
        else expect(source(r), `${r.method} ${r.route}`).toMatch(new RegExp(`await limit\\(\\w+(\\(\\))?, '[\\w-]+', RATE\\.${key}, `));
      }
      // A save is counted before its body is read or anything is stored.
      if (r.limit === 'save' && /readJson\(/.test(body)) expect(body.search(SAVE), `${r.method} ${r.route}`).toBeLessThan(body.search(/readJson\(/));
    }
    // The everyday saves named in the record are all on the wide limit.
    const wide = writes.filter((r) => r.limit === 'save').map((r) => `${r.method} ${r.route}`);
    for (const k of ['POST /api/actions', 'POST /api/inputs', 'POST /api/inputs/[id]/undo', 'POST /api/tasks', 'POST /api/tasks/[id]', 'POST /api/windows', 'POST /api/windows/[id]/stop', 'POST /api/notifications',
      'POST /api/page/daily', 'DELETE /api/page/daily', 'POST /api/page/daily/notes', 'POST /api/page/meeting', 'POST /api/page/service/cut', 'POST /api/page/today', 'POST /api/page/today/live', 'POST /api/page/week/plan']) expect(wide).toContain(k);
  });

  it('never counts a read or a scheduled job against the save limit', () => {
    for (const r of all.filter((x) => x.method === 'GET')) {
      expect(r.limit === 'save', `GET ${r.route}`).toBe(false);
      expect(handler(r), `GET ${r.route}`).not.toMatch(SAVE);
    }
    const cron = readFileSync('app/api/cron/[job]/route.ts', 'utf8');
    expect(cron).not.toMatch(/saverFor|limitSaves|\blimit\(|RATE\b/);
    // Jobs run as the system, with no person to count: nothing in the job runner asks the limiter.
    expect(readFileSync('server/jobs.ts', 'utf8')).not.toMatch(/saverFor|limitSaves|countInWindow/);
  });
});
