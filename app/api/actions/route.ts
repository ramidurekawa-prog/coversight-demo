// Save one operator decision (a cleared card, an approval, fences, the plan's hours…): { roomId, key, value, expected },
// or add lines to one of the room's line lists: { roomId, key, add: [...] } (lib/ai/lines.js).
import { addLinesTo, saveAction } from '../../../server/actions';
import { getDb } from '../../../server/db/client';
import { readJson } from '../../../server/http';
import { errorResponse, saverFor } from '../../../server/session';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    const body = (await readJson(req)) as { roomId?: unknown; key?: unknown; value?: unknown; summary?: unknown; expected?: unknown; add?: unknown } | null;
    if (!body) return Response.json({ error: 'A JSON body is required.' }, { status: 400 });
    // `add`: lines for one of the room's line lists (a tap, a learn line, a note), added to the list as stored; no version, never stale.
    if (body.add !== undefined) return Response.json(await addLinesTo(db, v, body));
    // `expected`: the version this browser read (the id /api/state or its last save gave it). A stale one is refused with 409.
    return Response.json(await saveAction(db, v, body, undefined, { browser: true }));
  } catch (err) {
    return errorResponse(err);
  }
}
