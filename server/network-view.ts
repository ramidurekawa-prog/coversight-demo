// Restaurants like yours, as one viewer is given it: what GET /api/network and its three
// sub-routes return (docs/NETWORK.md, docs/NETWORK_LAYER.md). The routes only read the session.
//
// Each reply is about the room as a whole (counts, shares of sales, bands, public indexes), never
// about a person. The room is still read as the viewer's role is given it (loadDataset with the
// role: server/people.ts), so a floor manager or an accountant's reply is never built from a
// dataset that holds a person's sales, voids, comps or pay (founder, 2026-12-03). The room's
// totals are the same reduced or not, so the answer does not change with the role
// (tests/people-by-role.test.ts).
import { eq } from 'drizzle-orm';

import { NETWORK } from '../lib/ai/casebook.js';
import { deriveRoom } from '../lib/data/model.js';
import { localDay } from '../lib/data/page/today.js';
import { loadDataset } from './dataset';
import type { Db } from './db/client';
import { orgs } from './db/schema';
import { loadSeries } from './forecast';
import { networkFor } from './network';
import { benchmarksFor, industryFor, invoiceCategories, modelSummaries, ownPattern, poolOffSay, poolSize, shownPool, shownSummary, snapshotStore } from './network-layer';
import { InputError } from './org';
import { AuthError, can, type Viewer } from './session';

type V = Pick<Viewer, 'orgId' | 'role' | 'rooms'>;

/** The viewer's dataset, as their role is given it, and the room asked for (their first when none is named). */
async function roomFor(db: Db, v: V, roomRaw: unknown) {
  const loaded = await loadDataset(db, v.orgId, v.rooms, v.role);
  if (!loaded) throw new InputError('Organization not found.');
  const ids = Object.keys(loaded.ds.rooms);
  const roomId = typeof roomRaw === 'string' && roomRaw ? roomRaw : ids[0];
  if (!roomId || !ids.includes(roomId)) throw new InputError('That room is not one of yours.');
  return { loaded, roomId, sample: !!(loaded.org as { sample?: boolean } | undefined)?.sample };
}

/** GET /api/network: whether this group shares, and what restaurants like this room in other groups learned. */
export async function networkRoom(db: Db, v: V, roomRaw: unknown) {
  const { loaded, roomId, sample } = await roomFor(db, v, roomRaw);
  return { roomId, ...(await networkFor(db, v.orgId, deriveRoom(loaded.ds, roomId), { sample })) };
}

/** GET /api/network/industry: the public industry points on file for one room, each feed's state, and what is missing. */
export async function industryRoom(db: Db, v: V, roomRaw: unknown, now = new Date()) {
  const { loaded, roomId, sample } = await roomFor(db, v, roomRaw);
  const room = loaded.ds.rooms[roomId] as { tz?: string; profile?: { state?: string; city?: string } };
  const today = localDay(now, room.tz || 'America/Los_Angeles');
  // The food indexes asked for are the ones Sous asks for: the categories on the room's own invoices.
  const categories = sample ? [] : invoiceCategories(deriveRoom(loaded.ds, roomId));
  return { ...(await industryFor(db, v.orgId, room, { sample, today, categories })) };
}

/** GET /api/network/benchmarks: where this room sits among restaurants like it in other groups, as a fifth. */
export async function benchmarksRoom(db: Db, v: V, roomRaw: unknown, now = new Date()) {
  const { loaded, roomId, sample } = await roomFor(db, v, roomRaw);
  const store = snapshotStore(db);
  if (sample) return { benchmarks: await benchmarksFor(store, v.orgId, null, { sample }) };
  const room = loaded.ds.rooms[roomId] as { tz?: string; fromToast?: unknown; ownBase?: unknown };
  const series = await loadSeries(db, v.orgId, roomId, room, now).catch(() => null);
  // A room made from the template still reads the sample's days until its own land: never compared as if its own.
  const own = series && series.source !== 'sample' ? ownPattern(deriveRoom(loaded.ds, roomId), series, localDay(now, room.tz || 'America/Los_Angeles')).pattern : null;
  return { benchmarks: await benchmarksFor(store, v.orgId, own, { sample, roomId }) };
}

/** GET /api/network/status: for the people who run the group (group.manage). Coarse counts and each model's state in plain words. */
export async function networkStatus(db: Db, v: Pick<V, 'orgId' | 'role'>) {
  if (!can(v.role, 'group.manage')) throw new AuthError(403, 'Only an owner or admin can see the network status.');
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, v.orgId));
  const need = { restaurants: NETWORK.locations, groups: NETWORK.groups };
  if (!org || org.sample) {
    return { sample: true, sharing: false, on: false, need, pool: { patterns: { restaurants: 0, groups: 0 }, records: { restaurants: 0, groups: 0 } }, models: null, say: 'Sample data never joins restaurants like yours.' };
  }
  const store = snapshotStore(db);
  const [sharing, size, models] = await Promise.all([store.pooling(v.orgId), poolSize(store, v.orgId), modelSummaries(store)]);
  const have = size.patterns.restaurants >= size.records.restaurants ? size.patterns : size.records;
  const on = have.restaurants >= need.restaurants && have.groups >= need.groups;
  // A Simulated summary is never shown as real; counts are coarse (steps of 5, 0 below K_ANON) so two
  // readings never show one group joining or leaving; the trainer's own reasons are not shown.
  const shown = { prior: shownSummary('prior', models.prior), ranker: shownSummary('ranker', models.ranker) };
  const pool = { patterns: shownPool(size.patterns), records: shownPool(size.records) };
  const big = shownPool(have);
  return { sample: false, sharing, on, need, pool, models: shown, say: on ? `On: at least ${big.restaurants} restaurants like yours from ${big.groups} groups share.` : poolOffSay(have) };
}
