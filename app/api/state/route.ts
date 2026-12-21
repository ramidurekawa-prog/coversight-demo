// Everything a signed-in viewer's screens need: their org's dataset (seed-shaped,
// so lib/data/model.js computes every figure from it), their hand-entered
// inputs, their saved decisions, and the activity log. Inputs and log are
// scoped like the rest: a GM gets only their own rooms.
import { loadSaved } from '../../../server/actions';
import { googleConfigured } from '../../../server/auth';
import { firstDataDay } from '../../../server/billing';
import { shadowMonth, utcDay } from '../../../lib/data/billing.js';
import { getDb } from '../../../server/db/client';
import { inGroup } from '../../../server/db/tenant';
import { loadBase } from '../../../server/org';
import { scopedView } from '../../../server/page/inputs';
import { errorResponse, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    const got = await inGroup(db, v.orgId, async (tx) => {
      const loaded = await loadBase(tx, v.orgId, v.rooms);
      if (!loaded) return null;
      // A role that may not see people gets the dataset without anyone's rows, room totals kept (server/people.ts).
      const safe = await scopedView(tx, v, loaded.base as { rooms?: Record<string, Record<string, unknown>> });
      return { loaded, safe, saved: await loadSaved(tx, v.orgId, v.rooms, v.userId, v.role), first: await firstDataDay(tx, v.orgId) };
    });
    if (!got) return Response.json({ error: 'Organization not found.' }, { status: 404 });
    const { loaded, safe, saved, first } = got;
    // The free shadow month (lib/data/billing.js SHADOW_DAYS): where the group stands, for Proof and Billing to say. A sample group is never billed.
    const org = loaded.org as { sample?: boolean } | undefined;
    const shadow = org?.sample ? null : shadowMonth(first, utcDay(new Date()));
    // `versions`: beside each saved value, the version it was read at; the browser sends it back with a save (server/actions.ts).
    return Response.json({ ...loaded, org: loaded.org ? { ...loaded.org, shadow } : loaded.org, base: safe.base, inputs: safe.inputs, log: safe.log, actions: saved.actions, versions: saved.versions, viewer: { userId: v.userId, role: v.role, anonymous: v.anonymous, rooms: v.rooms, google: googleConfigured() } });
  } catch (err) {
    return errorResponse(err);
  }
}
