// Everything a signed-in viewer's screens need: their org's dataset (seed-shaped,
// so lib/data/model.js computes every figure from it), their hand-entered
// inputs, their saved decisions, and the activity log. Inputs and log are
// scoped like the rest: a GM gets only their own rooms.
import { loadSaved } from '../../../server/actions';
import { googleConfigured } from '../../../server/auth';
import { getDb } from '../../../server/db/client';
import { loadBase } from '../../../server/org';
import { scopedView } from '../../../server/page/inputs';
import { errorResponse, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    const loaded = await loadBase(db, v.orgId, v.rooms);
    if (!loaded) return Response.json({ error: 'Organization not found.' }, { status: 404 });
    // A role that may not see people gets the dataset without anyone's rows, room totals kept (server/people.ts).
    const [safe, saved] = await Promise.all([scopedView(db, v, loaded.base as { rooms?: Record<string, Record<string, unknown>> }), loadSaved(db, v.orgId, v.rooms, v.userId, v.role)]);
    // `versions`: beside each saved value, the version it was read at; the browser sends it back with a save (server/actions.ts).
    return Response.json({ ...loaded, base: safe.base, inputs: safe.inputs, log: safe.log, actions: saved.actions, versions: saved.versions, viewer: { userId: v.userId, role: v.role, anonymous: v.anonymous, rooms: v.rooms, google: googleConfigured() } });
  } catch (err) {
    return errorResponse(err);
  }
}
