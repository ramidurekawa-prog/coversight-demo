// Resend tells us a supplier's email arrived. No session: the signature is the
// key (server/bill-mail.ts), and without the secrets the route is off.
import { after } from 'next/server';

import { landEmail, readEmail, roomForEmail, signedByResend } from '../../../../server/bill-mail';
import { mailConfigured } from '../../../../server/bills';
import { getDb, hasDatabase } from '../../../../server/db/client';
import { BODY, limit, RATE, readText } from '../../../../server/http';
import { errorResponse } from '../../../../server/session';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(req: Request) {
  try {
    if (!mailConfigured() || !hasDatabase()) return Response.json({ error: 'Invoice email is not switched on.' }, { status: 503 });
    const text = await readText(req, BODY.standard);
    if (!signedByResend(req.headers, text)) return Response.json({ error: 'Not signed.' }, { status: 401 });
    const db = getDb();
    let raw: unknown = null;
    try { raw = JSON.parse(text); } catch { /* signed but not JSON: nothing to file */ }
    const room = await roomForEmail(db, raw);
    // Counted per restaurant, so one flooded address never slows another. Refused with 429: Resend tries again later.
    if (room) await limit(db, 'bill-mail', RATE.billMail, { group: `${room.orgId}:${room.roomId}` });
    const landed = room ? await landEmail(db, raw) : null;
    if (landed) after(() => readEmail(db, landed).catch(() => null));
    // The same answer whether or not the address is one of ours.
    return Response.json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
