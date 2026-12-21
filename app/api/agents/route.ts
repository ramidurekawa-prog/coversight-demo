// The crew on System: who they are, what the last cycle did, what waits on a person.
import { agentStatus } from '../../../server/agents/service';
import { getDb } from '../../../server/db/client';
import { inGroup } from '../../../server/db/tenant';
import { errorResponse, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await inGroup(db, v.orgId, (tx) => agentStatus(tx, v.orgId, v.rooms, v.role)));
  } catch (err) {
    return errorResponse(err);
  }
}
