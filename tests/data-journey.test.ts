// One restaurant's data, end to end (docs/PRIVACY.md, docs/STORAGE.md): a real
// group connects Toast with contact details in what Toast sends, syncs 13
// weeks, says yes to sharing, and Mise runs its nightly pass. Checks each stop:
// the original is kept without contact details, the standard rows replay, the
// location's own figures come from its own data, Mise reads it, and what
// leaves the group passes the allow-lists and names nobody.
// Every name and number below is invented.
import { gunzipSync } from 'node:zlib';

import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SHARE_TERMS } from '../lib/ai/record.js';
import { shareablePattern } from '../lib/ai/patterns.js';
import { thinkMise } from '../server/ai/mise';
import type { Db } from '../server/db/client';
import { actions, orgs, posDays, rawPayloads, snapshots, stdDays, users } from '../server/db/schema';
import { loadDataset } from '../server/dataset';
import { NETWORK_KIND, PATTERNS_KIND, forgetPool, loadPool } from '../server/network';
import { createSampleOrg } from '../server/org';
import { syncToast } from '../server/pos-sync';
import { runRecompute } from '../server/recompute';
import { connectToast } from '../server/toast-conn';
import { freshDb } from './helpers/db';
import { CONTACT_BITS, GUID, fakeToastApi } from './helpers/fake-toast';
import { counting } from './helpers/network-counts';

let db: Db;
let orgId: string;
const NOW = new Date('2026-11-30T18:00:00Z');
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });

beforeEach(async () => {
  db = await freshDb();
  forgetPool();
  process.env.CREDENTIALS_KEY = 'k'.repeat(40);
  await db.insert(users).values([{ id: 'u1', name: 'O', email: 'o@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  await db.update(orgs).set({ sample: false }).where(eq(orgs.id, orgId));
});
afterEach(() => { delete process.env.CREDENTIALS_KEY; });

describe('one restaurant’s data, end to end', () => {
  it('lands safely, feeds its own figures and Mise, and leaves the group only as allowed shares', async () => {
    const api = fakeToastApi({ contacts: true });
    await connectToast(db, owner(), { host: 'ws-api.toasttab.com', clientId: 'client-abcdef', secret: 'super-secret-value', restaurants: [{ guid: GUID, roomId: 'oakland' }] }, api.f);
    // 13 weeks over three nights, as the nightly sync does it.
    for (let i = 0; i < 3; i++) expect(await syncToast(db, orgId, { fetchImpl: api.f, now: NOW, sleep: async () => {}, maxDays: 35 })).toMatchObject({ ok: true });

    // 1. Stored: originals and standard rows, no contact details anywhere, and they replay to the same rows.
    const days = await db.select({ day: posDays.day }).from(posDays).where(eq(posDays.orgId, orgId));
    expect(days.length).toBeGreaterThanOrEqual(90);
    expect((await db.select().from(stdDays).where(eq(stdDays.orgId, orgId))).length).toBe(days.length);
    const raw = (await db.select().from(rawPayloads).where(eq(rawPayloads.orgId, orgId))).map((r) => gunzipSync(r.body).toString('utf8')).join('\n');
    for (const bit of CONTACT_BITS) expect(raw, bit).not.toContain(bit);
    expect(await runRecompute(db, orgId)).toMatchObject({ differ: 0, cannot: 0 });

    // 2. The location's own figures come from its own Toast data, not the sample's.
    const loaded = await loadDataset(db, orgId);
    const room = loaded!.ds.rooms.oakland as { fromToast?: { end?: string; weeks?: number } };
    expect(room.fromToast).toBeTruthy();
    expect(room.fromToast!.weeks).toBeGreaterThanOrEqual(12);

    // 3. The owner says yes; Mise's nightly pass reads the room and keeps its state.
    await db.insert(actions).values({ orgId, roomId: '', key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: NOW.toISOString() } });
    await counting(db, orgId, { at: [NOW] });
    await thinkMise(db, orgId, { now: NOW });
    const [state] = await db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, 'oakland'), eq(snapshots.kind, 'mise.state')));
    expect(state).toBeTruthy();

    // 4. What leaves the group: the shareable record and the pattern, each passing its allow-list, naming nobody.
    const pooled = await db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, 'oakland')));
    const rec = pooled.find((r) => r.kind === NETWORK_KIND);
    const pat = pooled.find((r) => r.kind === PATTERNS_KIND);
    expect(rec).toBeTruthy();
    expect(pat).toBeTruthy();
    expect(shareablePattern(pat!.data).ok).toBe(true);
    const out = JSON.stringify([rec!.data, pat!.data]);
    for (const word of [...CONTACT_BITS, 'Ana Ruiz', 'Fixture Bistro', 'Salmon', 'Ribeye', 'Oakland', '$']) expect(out, word).not.toContain(word);
    forgetPool();
    expect((await loadPool(db)).map((p) => p.group)).toEqual([orgId]);

    // 5. A no takes it all out again.
    await db.insert(actions).values({ orgId, roomId: '', key: 'network.share', value: { on: false, at: new Date(NOW.getTime() + 1000).toISOString() } });
    await thinkMise(db, orgId, { now: new Date(NOW.getTime() + 2000) });
    const left = await db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, 'oakland')));
    expect(left.filter((r) => r.kind === NETWORK_KIND || r.kind === PATTERNS_KIND)).toEqual([]);
  }, 300_000);
});
