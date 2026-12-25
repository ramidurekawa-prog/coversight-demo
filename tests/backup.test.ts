// The nightly copy (server/backup*.{js,ts}): what goes out is locked, only changes are sent, a practice restore
// checks every row, and a lost database or a lost group comes back exactly.
import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { copySet, daysToKeep, manifests, PLATFORM, pruneSet, restoreSet } from '../server/backup-core.js';
import { backupMissing, lockWith, memoryStore, s3Store, signS3 } from '../server/backup-store.js';
import { backupGroup, backupPlatform, practiceSet, queryOn, setBackup } from '../server/backup';
import type { Db } from '../server/db/client';
import { auditLog, dataEgress, memberships, orgs, posDays, rooms, stdChecks, users } from '../server/db/schema';
import { jobTargets, runUnit } from '../server/jobs';
import { runRecompute } from '../server/recompute';
import { verifySeals, sealGroup } from '../server/seal';
import { exportOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { realGroup } from './helpers/real-group';

const lock = lockWith('a-test-key-that-is-long-enough-to-use');
const day1 = new Date('2026-12-16T13:20:00Z'), day2 = new Date('2026-12-17T13:20:00Z');
const later = () => new Date(Date.now() + 2 * 36e5);

describe('the lock', () => {
  it('opens only with the key, under its own name, unchanged', () => {
    const x = lock.lock('a/b', 'Ben K. sold 40 covers');
    expect(x.toString('latin1')).not.toContain('Ben');
    expect(lock.unlock('a/b', x).toString()).toBe('Ben K. sold 40 covers');
    expect(() => lock.unlock('a/c', x)).toThrow(/did not open/);
    expect(() => lockWith('another-key-that-is-long-enough-too!').unlock('a/b', x)).toThrow(/did not open/);
    const bent = Buffer.from(x); bent[bent.length - 1]! ^= 1;
    expect(() => lock.unlock('a/b', bent)).toThrow(/did not open/);
    expect(() => lockWith('short')).toThrow(/32/);
  });
});

describe('the storage calls', () => {
  // Amazon's published examples: "Signature Calculations for the Authorization Header" (S3 API reference).
  const aws = { keyId: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', now: new Date('2013-05-24T00:00:00Z') };
  it('are signed the way Amazon’s own examples are', () => {
    const get = signS3({ ...aws, method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' } });
    expect(get.authorization).toContain('Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
    const list = signS3({ ...aws, method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J' });
    expect(list.authorization).toContain('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
    const put = signS3({ ...aws, method: 'PUT', url: 'https://examplebucket.s3.amazonaws.com/test%24file.text', body: 'Welcome to Amazon S3.', headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' } });
    expect(put.authorization).toContain('Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd');
  });

  it('try again when storage is down, page through a long list, and never repeat what storage said', async () => {
    const calls: string[] = [];
    let n = 0;
    const store = s3Store({ endpoint: 'https://s3.example.com/', bucket: 'b', keyId: 'k', secret: 'SECRET', waitMs: 1, fetchImpl: (async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`);
      if (n++ === 0) return new Response('SECRET detail', { status: 503 });
      if (/continuation-token/.test(url)) return new Response('<R><Key>v1/c&amp;d</Key><IsTruncated>false</IsTruncated></R>');
      if (/list-type/.test(url)) return new Response('<R><Key>v1/a</Key><IsTruncated>true</IsTruncated><NextContinuationToken>t+1/=</NextContinuationToken></R>');
      return new Response('no', { status: init.method === 'GET' ? 404 : 403 });
    }) as never });
    expect(await store.list('v1/')).toEqual(['v1/a', 'v1/c&d']);
    expect(calls).toHaveLength(3);
    expect(await store.get('v1/none')).toBeNull();
    await expect(store.put('v1/x', Buffer.from('x'))).rejects.toThrow('Backup storage answered 403 (PUT).');
  });
});

describe('how long copies are kept', () => {
  it('is 7 days, then Sundays to 35 days, and always the newest one of a group that still exists', () => {
    const days = Array.from({ length: 50 }, (_, i) => new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10));
    const now = new Date('2026-12-20T14:00:00Z');
    const keep = daysToKeep(days, now);
    expect(keep.slice(-7)).toEqual(days.slice(-7));
    expect(keep.slice(0, -7)).toEqual(['2026-11-15', '2026-11-22', '2026-11-29', '2026-12-06', '2026-12-13']);
    expect(daysToKeep(['2026-01-04'], now)).toEqual(['2026-01-04']);
    expect(daysToKeep(['2026-01-04'], now, { exists: false })).toEqual([]);
  });
});

describe('a copy of a real group', () => {
  let db: Db;
  let a: Awaited<ReturnType<typeof realGroup>>;
  let store: ReturnType<typeof memoryStore>;
  const sent = () => store.files.size;
  afterEach(() => setBackup(null));

  beforeAll(async () => {
    db = await freshDb();
    a = await realGroup(db, 'ua', 'Harbor');
    await realGroup(db, 'ub', 'Pier', { days: false });
    await sealGroup(db, a.orgId, later());
    store = memoryStore();
    setBackup({ store: store as never, lock });
    expect(await backupPlatform(db, { now: day1 })).toMatchObject({ ok: true });
    expect(await backupGroup(db, a.orgId, { now: day1 })).toMatchObject({ ok: true, keptParts: 0, copies: 1 });
  }, 120_000);

  it('holds nothing readable, and logs that it was sent', async () => {
    for (const [k, v] of store.files) { expect(v.toString('latin1'), k).not.toMatch(/Ben K\.|example\.com|Harbor/); expect(k).not.toMatch(/Harbor/); }
    expect(await db.select().from(dataEgress).where(eq(dataEgress.orgId, a.orgId))).toMatchObject([{ provider: 'backup', ok: true }]);
  });

  it('the next night sends only what changed', async () => {
    setBackup({ store: store as never, lock });
    const files = sent();
    await db.insert(auditLog).values({ orgId: a.orgId, action: 'one.more', at: new Date(Date.now() + 3 * 36e5) });
    const r = await backupGroup(db, a.orgId, { now: day2 }) as { sentParts: number; keptParts: number };
    expect(r.sentParts).toBeLessThanOrEqual(3); // the log, and what the first copy itself wrote down
    expect(r.keptParts).toBeGreaterThan(10);
    expect(sent()).toBe(files + r.sentParts + 1);
  });

  it('a practice restore checks every row, changes nothing, and finds a copy that is damaged', async () => {
    const b = { store: store as never, lock };
    const good = await practiceSet(db, b, a.orgId);
    expect(good).toMatchObject({ day: '2026-12-17', wrong: [] });
    expect(good!.rows).toBeGreaterThan(500);
    const bad = memoryStore();
    for (const [k, v] of store.files) bad.files.set(k, v);
    const part = [...bad.files.keys()].find((k) => k.includes('/std_checks/'))!;
    bad.files.delete(part);
    await expect(practiceSet(db, { store: bad as never, lock }, a.orgId)).rejects.toThrow(/missing/);
    // A file that opens but holds other rows.
    bad.files.set(part, lock.lock(part, JSON.stringify([])));
    expect((await practiceSet(db, { store: bad as never, lock }, a.orgId))!.wrong).toEqual(['std_checks']);
  });

  it('a lost database comes back: every row, the same export, the same figures, the seals still hold', async () => {
    const wants = await db.select().from(stdChecks).where(eq(stdChecks.orgId, a.orgId)).orderBy(asc(stdChecks.day), asc(stdChecks.checkId));
    const fresh = await freshDb();
    await fresh.transaction(async (t) => {
      const q = queryOn(t as unknown as Db);
      await restoreSet(q, store, lock, PLATFORM, '2026-12-16');
      expect(await restoreSet(q, store, lock, a.orgId, '2026-12-17')).toMatchObject({ wrong: [], left: {} });
    });
    expect(await fresh.select().from(stdChecks).where(eq(stdChecks.orgId, a.orgId)).orderBy(asc(stdChecks.day), asc(stdChecks.checkId))).toEqual(wants);
    expect(await fresh.select().from(memberships).where(eq(memberships.orgId, a.orgId))).toHaveLength(1);
    expect(await verifySeals(fresh, a.orgId)).toMatchObject({ seals: 1, checked: 1, broken: [] });
    expect(await runRecompute(fresh, a.orgId)).toMatchObject({ differ: 0, cannot: 0 });
    const v = { orgId: a.orgId, userId: 'ua', role: 'owner', rooms: null } as never;
    const out = await exportOrg(fresh, v) as Record<string, unknown>;
    expect((out.posDays as unknown[]).length).toBe(7);
  }, 60_000);

  it('one group goes back to a day on its own, and a person who left since stays gone', async () => {
    const fresh = await freshDb();
    const g = await realGroup(fresh, 'ua', 'Harbor');
    const other = await realGroup(fresh, 'ub', 'Pier');
    await fresh.insert(users).values({ id: 'left', name: 'L', email: 'l@example.com' });
    await fresh.insert(memberships).values({ orgId: g.orgId, userId: 'left', role: 'gm' });
    await fresh.insert(auditLog).values({ orgId: g.orgId, userId: 'left', action: 'by.left' });
    const s = memoryStore();
    await fresh.transaction((t) => copySet(queryOn(t as unknown as Db), s, lock, g.orgId, { now: day1 }));
    await fresh.delete(users).where(eq(users.id, 'left'));
    await fresh.delete(posDays).where(eq(posDays.orgId, g.orgId)); // the mistake
    await fresh.transaction(async (t) => {
      await t.delete(orgs).where(eq(orgs.id, g.orgId));
      const r = await restoreSet(queryOn(t as unknown as Db), s, lock, g.orgId, '2026-12-16');
      expect(r.left).toEqual({ memberships: 1 });
      expect(r.wrong).toEqual(['audit_log']); // the one row that lost its person, as deleting the account does
    });
    expect((await fresh.select().from(posDays).where(eq(posDays.orgId, g.orgId))).length).toBe(7);
    expect((await fresh.select().from(posDays).where(eq(posDays.orgId, other.orgId))).length).toBe(7);
    expect(await fresh.select({ u: auditLog.userId }).from(auditLog).where(eq(auditLog.action, 'by.left'))).toEqual([{ u: null }]);
    expect(await fresh.select().from(rooms).where(eq(rooms.orgId, g.orgId))).not.toEqual([]);
  }, 60_000);

  it('a deleted group is gone from the copies after 35 days, and its unused parts with it', async () => {
    const s = memoryStore();
    for (const [k, v] of store.files) s.files.set(k, v);
    await pruneSet(s, lock, a.orgId, { now: new Date('2027-01-10T00:00:00Z'), exists: false });
    expect((await manifests(s, a.orgId)).length).toBeLessThanOrEqual(1);
    await pruneSet(s, lock, a.orgId, { now: new Date('2027-01-25T00:00:00Z'), exists: false });
    expect([...s.files.keys()].filter((k) => k.includes(a.orgId))).toEqual([]);
  });

  it('runs from the schedule for the platform and every real group, and says so when it is off', async () => {
    expect((await jobTargets(db, 'backup')).slice(0, 1)).toEqual([null]);
    expect(await jobTargets(db, 'backup')).toHaveLength(3);
    expect(backupMissing({} as never)).toHaveLength(5);
    const off = await runUnit(db, 'backup', a.orgId);
    expect(off).toMatchObject({ ok: true, detail: { skipped: expect.stringContaining('not switched on') } });
    setBackup({ store: store as never, lock });
    const sunday = await runUnit(db, 'backup', a.orgId, { now: new Date('2026-12-20T13:20:00Z') });
    expect(sunday).toMatchObject({ ok: true, detail: { practice: { ok: true } } });
  });
});
