// Get help: where a report goes and the person's own reports (GET); send one (POST). server/support.ts holds every rule.
import { getDb } from '../../../server/db/client';
import { BODY, limit, RATE, readJson } from '../../../server/http';
import { errorResponse, viewerFor } from '../../../server/session';
import { myReports, sendReport, supportReach } from '../../../server/support';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json({ ...supportReach(), reports: (await myReports(db, v)).slice(0, 5) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    // Its own rule: a report can send an email, so it counts with the other mail writes.
    await limit(db, 'support', RATE.mail, v);
    // And per address, so a run of throwaway sample visits cannot fill the support inbox.
    await limit(db, 'support-ip', RATE.support, req.headers);
    const out = await sendReport(db, v, await readJson(req, BODY.standard));
    return Response.json(out);
  } catch (err) {
    return errorResponse(err);
  }
}
