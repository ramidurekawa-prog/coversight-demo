// The weekly meeting for one room: the live meeting, the record and the actions
// (GET ?room=; one action's history with ?history=<action id>), and every change to them (POST { op }). The room's slot goes
// through /api/actions (`meeting.schedule`).
import { handingJson } from '../../../../server/actions';
import { getDb } from '../../../../server/db/client';
import { actionHistory, ConflictError, discardMeeting, finalizeMeeting, loadMeeting, saveMeeting, startMeeting, updateAction } from '../../../../server/page/meeting';
import { BODY, readJson } from '../../../../server/http';
import { AuthError, can, errorResponse, ROOM_WRITE_REFUSAL, saverFor, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

function fail(err: unknown) {
  if (err instanceof ConflictError) return Response.json({ error: err.message, detail: err.detail }, { status: 409 });
  return errorResponse(err);
}

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    const q = new URL(req.url).searchParams;
    // One action's history, for a person who may see that action (server/page/meeting.ts actionHistory).
    if (q.get('history') !== null) return Response.json({ history: await actionHistory(db, v, q.get('history')) });
    return Response.json(await loadMeeting(db, v, q.get('room')));
  } catch (err) {
    return fail(err);
  }
}

const OPS = { start: startMeeting, save: saveMeeting, finalize: finalizeMeeting, discard: discardMeeting, action: updateAction } as const;

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    // Every op is the room's work: refused by role before the body is read (server/page/meeting.ts mayWrite says the same).
    if (!can(v.role, 'room.write')) throw new AuthError(403, ROOM_WRITE_REFUSAL);
    const body = (await readJson(req, BODY.meeting)) as ({ op?: string } & Record<string, unknown>) | null;
    if (!body || typeof body.op !== 'string' || !(body.op in OPS)) return Response.json({ error: 'Unknown meeting operation.' }, { status: 400 });
    // A finalized meeting sets findings aside: their new version goes back with the reply (server/actions.ts handing).
    return await handingJson(db, v, () => OPS[body.op as keyof typeof OPS](db, v, body as never) as Promise<object>);
  } catch (err) {
    return fail(err);
  }
}
