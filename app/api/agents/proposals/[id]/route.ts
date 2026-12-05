// A person accepts or rejects something the crew proposed.
import { handingJson } from '../../../../../server/actions';
import { agentStatus, decide } from '../../../../../server/agents/service';
import { getDb } from '../../../../../server/db/client';
import { readJson } from '../../../../../server/http';
import { errorResponse, saverFor } from '../../../../../server/session';

export const dynamic = 'force-dynamic';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    const { id } = await ctx.params;
    const body = await readJson(req);
    // An accepted proposal can write a saved key (the account map): its new version goes back (server/actions.ts handing).
    return await handingJson(db, v, async () => ({ ...(await decide(db, v, id, body)), status: await agentStatus(db, v.orgId, v.rooms, v.role) }));
  } catch (err) {
    return errorResponse(err);
  }
}
