// Change someone's role and rooms.
import { handingJson } from '../../../../../server/actions';
import { getDb } from '../../../../../server/db/client';
import { readJson } from '../../../../../server/http';
import { errorResponse, saverFor } from '../../../../../server/session';
import { listMembers, updateMember } from '../../../../../server/team';

export async function POST(req: Request, ctx: { params: Promise<{ userId: string }> }) {
  try {
    const { userId } = await ctx.params;
    const db = getDb();
    const v = await saverFor(req.headers, db);
    const body = await readJson(req);
    // Taking a room from someone can clear their name from This Week's plan there: the plan's new version goes back (server/actions.ts handing).
    return await handingJson(db, v, async () => { await updateMember(db, v, userId, body); return listMembers(db, v); });
  } catch (err) {
    return errorResponse(err);
  }
}
