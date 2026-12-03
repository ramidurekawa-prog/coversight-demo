// Join the group an invite is for, then switch to it.
import { getDb } from '../../../../server/db/client';
import { limit, RATE, readJson } from '../../../../server/http';
import { errorResponse, setOrgCookie, signedInFor } from '../../../../server/session';
import { acceptInvite, InviteAccountError } from '../../../../server/team';

export async function POST(req: Request) {
  try {
    const session = await signedInFor(req.headers);
    await limit(getDb(), 'invite-accept', RATE.invite, { userId: session.user.id });
    const { token } = ((await readJson(req)) ?? {}) as { token?: unknown };
    const { orgId } = await acceptInvite(getDb(), session.user.id, !!(session.user as { isAnonymous?: boolean }).isAnonymous, token);
    return Response.json({ orgId }, { headers: { 'set-cookie': setOrgCookie(orgId) } });
  } catch (err) {
    if (err instanceof InviteAccountError) return Response.json({ error: err.message, code: err.reason, invited: err.invited }, { status: 403 });
    return errorResponse(err);
  }
}
