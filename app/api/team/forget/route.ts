// A staff member's deletion request: their name, replaced everywhere the group keeps it (server/forget-person.ts).
// Owner only, after "confirm it's you".
import { can } from '../../../../lib/auth/roles.js';
import { getDb } from '../../../../server/db/client';
import { forgetPerson } from '../../../../server/forget-person';
import { readJson } from '../../../../server/http';
import { AuthError, errorResponse, viewerFor } from '../../../../server/session';
import { stepUp } from '../../../../server/step-up';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can remove a person’s name from the group’s data.');
    const body = (await readJson(req)) as { name?: unknown };
    const done = await stepUp(db, v, req.headers, 'data.forget');
    const out = await forgetPerson(db, v.orgId, body?.name);
    await done({ places: out.posDays + out.standard + out.originals + out.entries + out.builtData });
    return Response.json(out, { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err);
  }
}
