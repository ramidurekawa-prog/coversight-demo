// Finish a new account: the person's name and, unless they joined by invite, their workspace.
import { setupAccount } from '../../../../server/account';
import { getDb } from '../../../../server/db/client';
import { readJson } from '../../../../server/http';
import { errorResponse, setOrgCookie, signedInFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const session = await signedInFor(req.headers);
    const out = await setupAccount(getDb(), session.user.id, !!(session.user as { isAnonymous?: boolean }).isAnonymous, await readJson(req));
    return Response.json(out, { headers: { 'set-cookie': setOrgCookie(out.orgId) } });
  } catch (err) {
    return errorResponse(err);
  }
}
