// Restaurants like yours: GET /api/network?room=<id> → whether this group shares
// and what restaurants like this room in other groups learned (server/network.ts).
// Counts and shares of sales only; no other group's name, room or figure.
import { deriveRoom } from '../../../lib/data/model.js';
import { loadDataset } from '../../../server/dataset';
import { getDb } from '../../../server/db/client';
import { networkFor } from '../../../server/network';
import { InputError } from '../../../server/org';
import { errorResponse, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    const loaded = await loadDataset(db, v.orgId, v.rooms);
    if (!loaded) throw new InputError('Organization not found.');
    const ids = Object.keys(loaded.ds.rooms);
    const raw = new URL(req.url).searchParams.get('room');
    const roomId = raw || ids[0];
    if (!roomId || !ids.includes(roomId)) throw new InputError('That room is not one of yours.');
    const sample = !!(loaded.org as { sample?: boolean } | undefined)?.sample;
    return Response.json({ roomId, ...(await networkFor(db, v.orgId, deriveRoom(loaded.ds, roomId), { sample })) });
  } catch (err) {
    return errorResponse(err);
  }
}
