// Who counts toward the restaurant network (server/network.ts counts(), data plan hole 2):
// only a group Coversight marked as a pilot or paying account, with a live POS feed.
// Typed, pasted and uploaded days never count, so made-up groups can't shrink a cohort.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';

import { SHARE_TERMS } from '../lib/ai/record.js';
import { actions, orgs, posDays, users } from '../server/db/schema';
import { LIVE_MIN, counts, pools, sharing } from '../server/network';
import { snapshotStore } from '../server/network-layer';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';

const NOW = new Date('2026-12-19T20:00:00Z');
const day = (back: number) => new Date(NOW.getTime() - back * 86_400_000).toISOString().slice(0, 10);

async function group(name = 'Group') {
  const db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'A', email: 'a@example.com' });
  const id = (await createOwnOrg(db, 'u1', { name, rooms: [{ name: 'Room One', seats: 60 }] }, { blank: true })).id;
  await db.insert(actions).values({ orgId: id, roomId: '', key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
  return { db, id };
}
const mark = (db: Awaited<ReturnType<typeof freshDb>>, id: string, account: string) => db.update(orgs).set({ meta: sql`jsonb_set(${orgs.meta}, '{account}', to_jsonb(${account}::text))` }).where(sql`${orgs.id} = ${id}`);
const days = (db: Awaited<ReturnType<typeof freshDb>>, id: string, source: string, n: number, from = 0) =>
  db.insert(posDays).values(Array.from({ length: n }, (_, i) => ({ orgId: id, roomId: 'r1', day: day(from + i), source, items: [], orders: [], time: [], payments: [] })));

describe('server/network.ts counts(): who counts toward the network', () => {
  afterEach(() => { delete process.env.SQUARE_ENV; });

  it('a yes alone does not pool: the group must be marked and have a live feed, and it says which is missing', async () => {
    const { db, id } = await group();
    expect(await sharing(db, id)).toBe(true);
    let c = await counts(db, id, { now: NOW });
    expect(c).toMatchObject({ ok: false, account: null, liveDays: 0 });
    expect(c.why).toMatch(/pilot or paying/);
    expect(await pools(db, id, { now: NOW })).toBe(false);
    await mark(db, id, 'pilot');
    c = await counts(db, id, { now: NOW });
    expect(c.why).toMatch(new RegExp(`${LIVE_MIN.days} days`));
    await days(db, id, 'toast-sftp', LIVE_MIN.days);
    c = await counts(db, id, { now: NOW });
    expect(c).toMatchObject({ ok: true, account: 'pilot', liveDays: LIVE_MIN.days, why: null });
    expect(await pools(db, id, { now: NOW })).toBe(true);
  });

  it('typed, pasted and uploaded days never count; one day short does not count; old days do not count', async () => {
    const { db, id } = await group();
    await mark(db, id, 'paid');
    await days(db, id, 'toast-export', 30);
    expect((await counts(db, id, { now: NOW })).liveDays).toBe(0);
    await db.delete(posDays);
    await days(db, id, 'square-api', LIVE_MIN.days - 1);
    expect((await counts(db, id, { now: NOW })).ok).toBe(false);
    await db.delete(posDays);
    await days(db, id, 'clover-api', LIVE_MIN.days, LIVE_MIN.within + 1);
    expect((await counts(db, id, { now: NOW })).liveDays).toBe(0);
  });

  it('Square sandbox days never count', async () => {
    const { db, id } = await group();
    await mark(db, id, 'pilot');
    await days(db, id, 'square-api', LIVE_MIN.days);
    expect((await counts(db, id, { now: NOW })).ok).toBe(true);
    process.env.SQUARE_ENV = 'sandbox';
    expect((await counts(db, id, { now: NOW })).ok).toBe(false);
  });

  it('a mark that is not pilot or paid does not count, and a no still wins over everything', async () => {
    const { db, id } = await group();
    await mark(db, id, 'friend');
    await days(db, id, 'toast-api', LIVE_MIN.days);
    expect((await counts(db, id, { now: NOW })).account).toBeNull();
    await mark(db, id, 'pilot');
    expect(await pools(db, id, { now: NOW })).toBe(true);
    await db.insert(actions).values({ orgId: id, roomId: '', key: 'network.share', value: { on: false, at: new Date(NOW.getTime() + 1000).toISOString() } });
    expect(await pools(db, id, { now: NOW })).toBe(false);
  });

  it('the store refuses a pattern from a group that said yes but does not count yet', async () => {
    const { db, id } = await group();
    await expect(snapshotStore(db).putPattern(id, 'r1', {})).rejects.toThrow(/does not count yet/);
    expect(await snapshotStore(db).pooling(id)).toBe(false);
  });

  it('a sample group never counts, even marked and fed', async () => {
    const db = await freshDb();
    const [s] = await db.insert(orgs).values({ name: 'Sample copy', sample: true, meta: { account: 'paid' } }).returning({ id: orgs.id });
    await days(db, s!.id, 'toast-api', LIVE_MIN.days);
    expect((await counts(db, s!.id, { now: NOW })).ok).toBe(false);
  });

  it('nothing a customer can call sets the mark: only the staff script writes it', () => {
    const script = readFileSync(new URL('../scripts/network-account.mjs', import.meta.url), 'utf8');
    expect(script).toMatch(/sample/);
    const hits = execSync("grep -rln \"'{account}'\\|\\.account\\b.*meta\\|meta.*account\" app server lib components || true", { encoding: 'utf8' }).split('\n').filter(Boolean);
    expect(hits.filter((f) => !f.endsWith('server/network.ts'))).toEqual([]);
  });
});
