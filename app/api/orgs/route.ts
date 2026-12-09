// Groups this person belongs to; start their own.
import { getDb } from '../../../server/db/client';
import { limit, RATE, readJson } from '../../../server/http';
import { errorResponse, setOrgCookie, viewerFor } from '../../../server/session';
import { createOwnOrg, listOrgs, parseNewGroup } from '../../../server/team';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    /* `blank`: a group made here starts with nothing in it (OWN_DATA_GROUPS=1, as POST below), so the form says what a new room starts on. */
    return Response.json({ current: v.orgId, orgs: await listOrgs(db, v.userId), blank: process.env.OWN_DATA_GROUPS === '1' });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    if (v.anonymous) return Response.json({ error: 'Create an account to start your own group. Sample guests can’t.' }, { status: 403 });
    /* Checked before it is counted: a sample guest's refusal and a form sent with a mistake in it do not use up the
       five groups an hour, so a person is never locked out of making their first group by typing it wrong. */
    const input = parseNewGroup(await readJson(req));
    await limit(db, 'orgs-create', RATE.group, { userId: v.userId });
    /* OWN_DATA_GROUPS=1 starts new groups with nothing in them instead of a renamed sample room (docs/release/RELEASE_RECORD.md, B3.1g).
       Off unless set, so a deploy changes nothing until the switch is turned on for that environment. */
    const org = await createOwnOrg(db, v.userId, input, { blank: process.env.OWN_DATA_GROUPS === '1' });
    return Response.json({ org }, { headers: { 'set-cookie': setOrgCookie(org.id) } });
  } catch (err) {
    return errorResponse(err);
  }
}
