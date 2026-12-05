// The week's improvement plan for one room.
// POST { op: 'commit', roomId, week, items: [{ id, owner, due }], basedOn? } commits (or re-commits) it; `basedOn` is
// the revision on screen (0 for none) and a newer one stored since is refused with 409;
// POST { op: 'status', roomId, week, id, status } moves one action along.
// Both answer with { plan } as GET /api/page/week returns it.
import { handingJson } from '../../../../../server/actions';
import { getDb } from '../../../../../server/db/client';
import { commitWeekPlan, updateWeekPlanItem } from '../../../../../server/page/week';
import { readJson } from '../../../../../server/http';
import { errorResponse, saverFor } from '../../../../../server/session';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    const body = (await readJson(req)) as { op?: unknown; roomId?: unknown; week?: unknown; items?: unknown; id?: unknown; status?: unknown; basedOn?: unknown } | null;
    if (!body) return Response.json({ error: 'A JSON body is required.' }, { status: 400 });
    // The plan's new version goes back with the reply (server/actions.ts handing).
    if (body.op === 'commit') return await handingJson(db, v, () => commitWeekPlan(db, v, body));
    if (body.op === 'status') return await handingJson(db, v, () => updateWeekPlanItem(db, v, body));
    return Response.json({ error: "op must be 'commit' or 'status'" }, { status: 400 });
  } catch (err) {
    return errorResponse(err);
  }
}
