// Restaurants like yours, as benchmarks: GET /api/network/benchmarks?room=<id>
// → where this room sits among restaurants like it in other groups, as a fifth
// (lib/ai/benchmarks.js). Bands only: never another restaurant's value, a cut
// point, an id or a dollar. Off below the floors, for a sample group, and for
// anything Simulated (server/network-layer.ts benchmarksFor).
import { deriveRoom } from '../../../../lib/data/model.js';
import { localDay } from '../../../../lib/data/page/today.js';
import { loadDataset } from '../../../../server/dataset';
import { getDb } from '../../../../server/db/client';
import { loadSeries } from '../../../../server/forecast';
import { benchmarksFor, ownPattern, snapshotStore } from '../../../../server/network-layer';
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
    const store = snapshotStore(db);
    if (sample) return Response.json({ benchmarks: await benchmarksFor(store, v.orgId, null, { sample }) });
    const room = loaded.ds.rooms[roomId] as { tz?: string; fromToast?: unknown; ownBase?: unknown };
    const now = new Date();
    const series = await loadSeries(db, v.orgId, roomId, room, now).catch(() => null);
    // A room made from the template still reads the sample's days until its own land: never compared as if its own.
    const own = series && series.source !== 'sample' ? ownPattern(deriveRoom(loaded.ds, roomId), series, localDay(now, room.tz || 'America/Los_Angeles')).pattern : null;
    return Response.json({ benchmarks: await benchmarksFor(store, v.orgId, own, { sample }) });
  } catch (err) {
    return errorResponse(err);
  }
}
