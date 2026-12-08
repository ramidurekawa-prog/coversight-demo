// Delete the group (owner only, type its name to confirm). Logins stay.
import { getDb } from '../../../../server/db/client';
import { limit, RATE, readJson } from '../../../../server/http';
import { errorResponse, setOrgCookie, viewerFor } from '../../../../server/session';
import { deleteOrg } from '../../../../server/team';
import { stepUp } from '../../../../server/step-up';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'org-delete', RATE.remove, { userId: v.userId });
    const done = await stepUp(db, v, req.headers, 'group.delete');
    const { confirm } = ((await readJson(req)) ?? {}) as { confirm?: unknown };
    const res = await deleteOrg(db, v, confirm);
    // The group is gone, so the line is the person's own (no group to keep it under).
    await done();
    return Response.json(res, { headers: { 'set-cookie': setOrgCookie(null) } });
  } catch (err) {
    return errorResponse(err);
  }
}
