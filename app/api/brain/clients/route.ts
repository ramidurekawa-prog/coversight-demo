// An accountant's clients: GET /api/brain/clients → each group the signed-in
// person belongs to whose books their role there may read, with its verified
// weekly total and this month's accrual. Never a group they are not in
// (server/brain.ts clientsFor reads their own memberships only). A group whose
// sign-in rules this session has not met is listed by name, with no figures.
import { clientsFor } from '../../../../server/brain';
import { getDb } from '../../../../server/db/client';
import { errorResponse, viewerWithSession } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    // The request is held to the group in view; clientsFor holds every other group to its own sign-in rules.
    const { viewer: v, user, session } = await viewerWithSession(req.headers, db);
    return Response.json(await clientsFor(db, v.userId, { access: { inView: v.orgId, user, session } }));
  } catch (err) {
    return errorResponse(err);
  }
}
