// What Coversight holds for this group, where it can go, what learns from it, and whether every guard is up
// (server/governance.ts). Owners and admins. Read-only.
import { can } from '../../../lib/auth/roles.js';
import { getDb } from '../../../server/db/client';
import { governance } from '../../../server/governance';
import { AuthError, errorResponse, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    if (!can(v.role, 'group.manage')) throw new AuthError(403, 'Only an owner or admin can see how the group’s data is held.');
    return Response.json(await governance(db, v.orgId), { headers: { 'cache-control': 'no-store' } });
  } catch (err) {
    return errorResponse(err);
  }
}
