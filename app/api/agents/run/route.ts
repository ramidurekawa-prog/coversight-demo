// Run the crew now for this group (owner or admin).
import { handingJson } from '../../../../server/actions';
import { agentStatus, runAgents } from '../../../../server/agents/service';
import { getDb } from '../../../../server/db/client';
import { limit, RATE } from '../../../../server/http';
import { AuthError, can, errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'agents-run', RATE.run, v);
    if (!can(v.role, 'group.manage')) throw new AuthError(403, 'An owner or admin runs the crew; it covers every room.');
    // The crew run by this person can lower a lever's level (the guardrail): the key's new version goes back (server/actions.ts handing).
    return await handingJson(db, v, async () => ({ result: await runAgents(db, v.orgId, { trigger: 'manual' }), status: await agentStatus(db, v.orgId, v.rooms, v.role) }), (out) => (out.result.ok ? 200 : 409));
  } catch (err) {
    return errorResponse(err);
  }
}
