// The staff schedule (7shifts, Homebase, Toast Scheduling/Sling, HotSchedules, Square Shifts): GET status (never a
// token); POST { action: 'check' | 'connect' | 'disconnect', provider?, token? | creds?, companyId?, locations?,
// serverRoles? }. No provider means 7shifts.
import { getDb } from '../../../server/db/client';
import { limit, RATE, readJson } from '../../../server/http';
import { switchedOn } from '../../../server/pos-feeds';
import { AuthError, can, errorResponse, viewerFor } from '../../../server/session';
import { checkScheduleTool, checkSevenShifts, connectScheduleTool, connectSevenShifts, disconnectSevenShifts, staffStatus } from '../../../server/sevenshifts';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json({ connection: await staffStatus(db, v.orgId), canStore: !!process.env.CREDENTIALS_KEY && process.env.CREDENTIALS_KEY.length >= 32, squareOn: switchedOn().square });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'sevenshifts', RATE.toast, v);
    // Every action here is the owner's: checked before the body is read.
    if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can connect 7shifts.');
    const body = (await readJson(req)) as { action?: string; provider?: string } | null;
    const other = !!body?.provider && body.provider !== '7shifts';
    if (other && body?.action === 'check') return Response.json(await checkScheduleTool(db, v, body));
    if (other && body?.action === 'connect') return Response.json(await connectScheduleTool(db, v, body));
    if (body?.action === 'check') return Response.json(await checkSevenShifts(body));
    if (body?.action === 'connect') return Response.json(await connectSevenShifts(db, v, body));
    if (body?.action === 'disconnect') { await disconnectSevenShifts(db, v); return Response.json({ ok: true }); }
    return Response.json({ error: 'unknown action' }, { status: 400 });
  } catch (err) {
    return errorResponse(err);
  }
}
