// Public industry data for one room: GET /api/network/industry?room=<id> →
// the points on file (fed with a key, or entered by hand under
// `industry.entries`), each feed's state, and what is missing. Never pooled,
// never a key or a feed's error text. A sample group gets the empty form.
import { deriveRoom } from '../../../../lib/data/model.js';
import { localDay } from '../../../../lib/data/page/today.js';
import { loadDataset } from '../../../../server/dataset';
import { getDb } from '../../../../server/db/client';
import { industryFor, invoiceCategories } from '../../../../server/network-layer';
import { InputError } from '../../../../server/org';
import { errorResponse, viewerFor } from '../../../../server/session';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    const loaded = await loadDataset(db, v.orgId, v.rooms);
    if (!loaded) throw new InputError('Organization not found.');
    const ids = Object.keys(loaded.ds.rooms);
    const roomId = new URL(req.url).searchParams.get('room') || ids[0];
    if (!roomId || !ids.includes(roomId)) throw new InputError('That room is not one of yours.');
    const sample = !!(loaded.org as { sample?: boolean } | undefined)?.sample;
    const room = loaded.ds.rooms[roomId] as { tz?: string; profile?: { state?: string; city?: string } };
    const today = localDay(new Date(), room.tz || 'America/Los_Angeles');
    // The food indexes asked for are the ones Sous asks for: the categories on the room's own invoices.
    const categories = sample ? [] : invoiceCategories(deriveRoom(loaded.ds as any, roomId));
    return Response.json({ ...(await industryFor(db, v.orgId, room, { sample, today, categories })) });
  } catch (err) {
    return errorResponse(err);
  }
}
