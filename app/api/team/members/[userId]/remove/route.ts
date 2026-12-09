import { handingJson } from '../../../../../../server/actions';
import { getDb } from '../../../../../../server/db/client';
import { errorResponse, saverFor, setOrgCookie } from '../../../../../../server/session';
import { listMembers, removeMember } from '../../../../../../server/team';
import { stepUp } from '../../../../../../server/step-up';

export async function POST(req: Request, ctx: { params: Promise<{ userId: string }> }) {
  try {
    const { userId } = await ctx.params;
    const db = getDb();
    const v = await saverFor(req.headers, db);
    if (userId === v.userId) { await removeMember(db, v, userId); return Response.json({ left: true }, { headers: { 'set-cookie': setOrgCookie(null) } }); }
    // Taking someone else out needs a recent sign-in; leaving yourself (above) does not.
    const done = await stepUp(db, v, req.headers, 'team.remove');
    // Removing someone can clear their name from This Week's plan: the plan's new version goes back (server/actions.ts handing).
    return await handingJson(db, v, async () => { await removeMember(db, v, userId); await done({ member: userId }); return listMembers(db, v); });
  } catch (err) {
    return errorResponse(err);
  }
}
