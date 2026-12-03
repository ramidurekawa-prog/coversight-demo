// Groups this person belongs to; start their own.
import { getDb } from '../../../server/db/client';
import { limit, RATE, readJson } from '../../../server/http';
import { errorResponse, setOrgCookie, viewerFor } from '../../../server/session';
import { createOwnOrg, listOrgs } from '../../../server/team';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json({ current: v.orgId, orgs: await listOrgs(db, v.userId) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'orgs-create', RATE.group, { userId: v.userId });
    if (v.anonymous) return Response.json({ error: 'Create an account to start your own group. Sample guests can’t.' }, { status: 403 });
    /* OWN_DATA_GROUPS=1 starts new groups with nothing in them instead of a renamed sample room (docs/release/RELEASE_RECORD.md, B3.1g).
       Off unless set, so a deploy changes nothing until the switch is turned on for that environment. */
    const org = await createOwnOrg(db, v.userId, await readJson(req), { blank: process.env.OWN_DATA_GROUPS === '1' });
    return Response.json({ org }, { headers: { 'set-cookie': setOrgCookie(org.id) } });
  } catch (err) {
    return errorResponse(err);
  }
}
