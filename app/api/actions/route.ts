// Save one operator decision (a cleared card, an approval, fences, the plan's hours…): { roomId, key, value, expected },
// or add lines to one of the room's line lists: { roomId, key, add: [...] } (lib/ai/lines.js).
import { addLinesTo, saveAction } from '../../../server/actions';
import { getDb } from '../../../server/db/client';
import { readJson } from '../../../server/http';
import { errorResponse, saverFor } from '../../../server/session';
import { stepUp } from '../../../server/step-up';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    const body = (await readJson(req)) as { roomId?: unknown; key?: unknown; value?: unknown; summary?: unknown; expected?: unknown; add?: unknown } | null;
    if (!body) return Response.json({ error: 'A JSON body is required.' }, { status: 400 });
    // `add`: lines for one of the room's line lists (a tap, a learn line, a note), added to the list as stored; no version, never stale.
    if (body.add !== undefined) return Response.json(await addLinesTo(db, v, body));
    // The accountant's approval of a month is what lets its invoice be finalized: it needs a recent sign-in.
    const approving = body.key === 'billing' && (body.value as { status?: unknown } | null)?.status === 'approved';
    const done = approving ? await stepUp(db, v, req.headers, 'billing.approve') : null;
    // `expected`: the version this browser read (the id /api/state or its last save gave it). A stale one is refused with 409.
    const saved = await saveAction(db, v, body, undefined, { browser: true });
    await done?.({ period: String((body.value as { period?: unknown }).period ?? '') || null });
    return Response.json(saved);
  } catch (err) {
    return errorResponse(err);
  }
}
