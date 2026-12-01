// Finish a new account: the person's name and, unless they joined by invite, their workspace.
import { getAuth } from '../../../../server/auth';
import { setupAccount } from '../../../../server/account';
import { getDb } from '../../../../server/db/client';
import { AuthError, errorResponse, setOrgCookie } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const session = await getAuth().api.getSession({ headers: req.headers });
    if (!session) throw new AuthError(401, 'Sign in first.');
    const out = await setupAccount(getDb(), session.user.id, !!(session.user as { isAnonymous?: boolean }).isAnonymous, await req.json().catch(() => null));
    return Response.json(out, { headers: { 'set-cookie': setOrgCookie(out.orgId) } });
  } catch (err) {
    return errorResponse(err);
  }
}
