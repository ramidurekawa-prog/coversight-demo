// Emails: the owner's outbox (sent, held, drafts, skipped), and drafting one.
import { getDb } from '../../../server/db/client';
import { inGroup } from '../../../server/db/tenant';
import { deliverOutbox, draftEmail, listOutbox } from '../../../server/notify';
import { limit, RATE, readJson } from '../../../server/http';
import { errorResponse, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json({ outbox: await inGroup(db, v.orgId, (tx) => listOutbox(tx, v)), provider: !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'outbox', RATE.mail, v);
    const row = await draftEmail(db, v, await readJson(req));
    if (row.status === 'queued') await deliverOutbox(db).catch(() => null);
    const [fresh] = (await listOutbox(db, { ...v, role: 'owner' })).filter((m) => m.id === row.id);
    return Response.json({ email: fresh ?? row, provider: !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM) });
  } catch (err) {
    return errorResponse(err);
  }
}
