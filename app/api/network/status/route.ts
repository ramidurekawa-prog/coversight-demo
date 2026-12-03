// Restaurants like yours, for the people who run the group: GET /api/network/status
// → whether this group shares, how big the pool is against the floor (other
// groups only, coarse counts), and each model's state in plain words
// (server/network-layer.ts shownSummary: never params, ids, examples or exact counts).
// Owner and admin only (can(role, 'group.manage')). A sample group gets the off form.
import { NETWORK } from '../../../../lib/ai/casebook.js';
import { can } from '../../../../lib/auth/roles.js';
import { getDb } from '../../../../server/db/client';
import { modelSummaries, poolOffSay, poolSize, shownPool, shownSummary, snapshotStore } from '../../../../server/network-layer';
import { orgs } from '../../../../server/db/schema';
import { AuthError, errorResponse, viewerFor } from '../../../../server/session';
import { eq } from 'drizzle-orm';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    if (!can(v.role, 'group.manage')) throw new AuthError(403, 'Only an owner or admin can see the network status.');
    const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, v.orgId));
    const need = { restaurants: NETWORK.locations, groups: NETWORK.groups };
    if (!org || org.sample) {
      return Response.json({ sample: true, sharing: false, on: false, need, pool: { patterns: { restaurants: 0, groups: 0 }, records: { restaurants: 0, groups: 0 } }, models: null, say: 'Sample data never joins restaurants like yours.' });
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
    return Response.json({
      sample: false, sharing, on, need, pool, models: shown,
      say: on ? `On: at least ${big.restaurants} restaurants like yours from ${big.groups} groups share.` : poolOffSay(have),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
