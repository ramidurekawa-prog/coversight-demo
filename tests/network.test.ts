import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { thinkMise } from '../server/ai/mise';
import { saveAction } from '../server/actions';
import type { Db } from '../server/db/client';
import { actions, orgs, roomData, snapshots, users } from '../server/db/schema';
import { NETWORK_KIND, PATTERNS_KIND, forgetPool, loadPatternPool, loadPool, networkFor } from '../server/network';
import { createOwnOrg } from '../server/team';
import { createSampleOrg } from '../server/org';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';
import { freshDb } from './helpers/db';
import { SHARE_TERMS } from '../lib/ai/record.js';
import { counting } from './helpers/network-counts';

const NOW = new Date('2026-10-28T03:15:00Z');
let db: Db;

/**
 * A real group on its own Toast data: the sample's figures stand in for its
 * exports, and each room says its data came from Toast (`fromToast`), as an
 * own-data group's rooms do. Only such rooms may pool (server/network.ts ownsData).
 */
async function realGroup(n: number) {
  const id = `u${n}`;
  await db.insert(users).values({ id, name: `Owner ${n}`, email: `owner${n}@example.com` });
  const org = await createSampleOrg(db, { ownerId: id });
  await db.update(orgs).set({ sample: false }).where(eq(orgs.id, org.id));
  const ids = (await db.select({ roomId: roomData.roomId }).from(roomData).where(eq(roomData.orgId, org.id))).map((r) => r.roomId);
  for (const roomId of new Set(ids)) await db.insert(roomData).values({ orgId: org.id, roomId, kind: 'fromToast', data: { end: '2026-10-27', weeks: 13, files: [] } });
  return { orgId: org.id, userId: id, role: 'owner' as const, rooms: null };
}
const shared = (orgId: string) => db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, NETWORK_KIND)));

beforeEach(async () => { db = await freshDb(); forgetPool(); });

describe('the shared playbook on the server', () => {
  it('shares nothing until the owner says yes, and nothing that names the group', async () => {
    const v = await realGroup(1);
    await thinkMise(db, v.orgId, { now: NOW });
    expect(await shared(v.orgId)).toHaveLength(0);

    await saveAction(db, v, { key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
    await counting(db, v.orgId, { at: [NOW] });
    await thinkMise(db, v.orgId, { now: NOW });
    const rows = await shared(v.orgId);
    expect(rows.length).toBe(3);
    const text = JSON.stringify(rows.map((r) => r.data));
    for (const word of ['Rosewood', 'Oakland', 'Marcus', 'Thursday prep', '$']) expect(text).not.toContain(word);
    // Each record says whether its change was made, as one standard word and nothing else.
    for (const r of rows) for (const rec of (r.data as { records: { exec?: string }[] }).records) expect(['confirmed', 'not_seen', 'contradicted', 'waiting', 'unknown']).toContain(rec.exec);
  }, 60_000);

  it('a no takes the group out at once', async () => {
    const v = await realGroup(1);
    await saveAction(db, v, { key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
    await counting(db, v.orgId, { at: [NOW] });
    await thinkMise(db, v.orgId, { now: NOW });
    await saveAction(db, v, { key: 'network.share', value: { on: false, at: NOW.toISOString() } });
    expect(await shared(v.orgId)).toHaveLength(0);
    expect(await loadPool(db)).toHaveLength(0);
  }, 60_000);

  it('only an owner may choose', async () => {
    const v = await realGroup(1);
    await expect(saveAction(db, { ...v, role: 'admin' }, { key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } })).rejects.toThrow(/owner/);
  });

  it('a sample group never joins, even with a yes', async () => {
    await db.insert(users).values({ id: 's1', name: 'Sam', email: 's@example.com' });
    const org = await createSampleOrg(db, { ownerId: 's1' });
    await saveAction(db, { orgId: org.id, userId: 's1', role: 'owner', rooms: null }, { key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
    await counting(db, org.id, { at: [NOW] });
    await thinkMise(db, org.id, { now: NOW });
    expect(await shared(org.id)).toHaveLength(0);
  }, 60_000);

  it('a real group made from the template pools nothing while its rooms hold the sample’s figures', async () => {
    // POST /api/orgs without blank: sample: false, but every room is a copy of Rosewood's data.
    await db.insert(users).values({ id: 't1', name: 'Tess', email: 't@example.com' });
    const org = await createOwnOrg(db, 't1', { name: 'Template Group', rooms: [{ name: 'Room A', seats: 60 }, { name: 'Room B', seats: 70 }, { name: 'Room C', seats: 80 }] });
    const v = { orgId: org.id, userId: 't1', role: 'owner' as const, rooms: null };
    await saveAction(db, v, { key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
    await counting(db, v.orgId, { at: [NOW] });
    await thinkMise(db, v.orgId, { now: NOW });
    expect(await shared(v.orgId)).toHaveLength(0);
    expect(await db.select().from(snapshots).where(and(eq(snapshots.orgId, v.orgId), eq(snapshots.kind, PATTERNS_KIND)))).toHaveLength(0);
    forgetPool();
    expect(await loadPool(db)).toEqual([]);
    expect(await loadPatternPool(db)).toEqual([]);
  }, 60_000);

  it('a no saved on another server is honoured by a cached read at once', async () => {
    const a = await realGroup(1);
    const b = await realGroup(2);
    for (const v of [a, b]) {
      await saveAction(db, v, { key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
      await counting(db, v.orgId, { at: [NOW] });
      await thinkMise(db, v.orgId, { now: NOW });
    }
    forgetPool();
    expect(new Set((await loadPool(db)).map((p) => p.group))).toEqual(new Set([a.orgId, b.orgId]));
    // Another instance saves A's no: this instance's cache is not cleared, and its rows are not yet deleted here.
    await db.insert(actions).values({ orgId: a.orgId, roomId: '', key: 'network.share', value: { on: false, at: NOW.toISOString() } });
    expect(new Set((await loadPool(db)).map((p) => p.group))).toEqual(new Set([b.orgId]));
  }, 120_000);

  it('pools sharing groups and reads them for a room, leaving out its own group', async () => {
    const groups = [];
    for (let i = 1; i <= 7; i++) groups.push(await realGroup(i));
    for (const v of groups) {
      await saveAction(db, v, { key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
      await counting(db, v.orgId, { at: [NOW] });
      await thinkMise(db, v.orgId, { now: NOW });
    }
    forgetPool();
    const pool = await loadPool(db);
    expect(new Set(pool.map((p) => p.group)).size).toBe(7);
    const net = await networkFor(db, groups[0]!.orgId, deriveRoom(SEED, 'oakland'));
    expect(net.sharing).toBe(true);
    expect(net.playbook.size).toEqual({ locations: 21, groups: 7 });
    expect(net.playbook.on).toBe(true);
    expect(net.playbook.similar.groups).toBeLessThanOrEqual(6);
  }, 120_000);
});
