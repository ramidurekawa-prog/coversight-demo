// Create an invite link (owner/admin). The link is returned once.
import { getDb } from '../../../../server/db/client';
import { deliverOutbox } from '../../../../server/notify';
import { limit, RATE, readJson } from '../../../../server/http';
import { errorResponse, viewerFor } from '../../../../server/session';
import { createInvite, listMembers } from '../../../../server/team';
import { stepUp } from '../../../../server/step-up';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'team-invite', RATE.mail, v);
    const done = await stepUp(db, v, req.headers, 'team.invite');
    const res = await createInvite(db, v, await readJson(req));
    await done();
    await deliverOutbox(db).catch(() => null);
    return Response.json({ link: res.link, ...(await listMembers(db, v)) });
  } catch (err) {
    return errorResponse(err);
  }
}
