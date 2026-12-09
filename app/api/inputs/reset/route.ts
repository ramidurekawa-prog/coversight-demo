import { getDb } from '../../../../server/db/client';
import { resetInputs } from '../../../../server/org';
import { scopedInputs } from '../../../../server/page/inputs';
import { AuthError, can, errorResponse, saverFor } from '../../../../server/session';
import { stepUp } from '../../../../server/step-up';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    if (!can(v.role, 'group.manage')) throw new AuthError(403, 'Only the owner can reset the whole group.');
    const done = await stepUp(db, v, req.headers, 'data.reset');
    await resetInputs(db, { orgId: v.orgId, userId: v.userId });
    await done();
    return Response.json(await scopedInputs(db, v));
  } catch (err) {
    return errorResponse(err);
  }
}
