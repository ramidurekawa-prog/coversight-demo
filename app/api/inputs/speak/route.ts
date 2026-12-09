// Read what someone said into rows for review (never saved from here).
import { getDb } from '../../../../server/db/client';
import { BODY, limit, RATE, readJson } from '../../../../server/http';
import { errorResponse, viewerFor } from '../../../../server/session';
import { readSpeech, speakConfigured } from '../../../../server/speak';
import { hearConfigured } from '../../../../server/hear';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: Request) {
  try {
    await viewerFor(req.headers, getDb());
    return Response.json({ ai: speakConfigured(), hear: hearConfigured() });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'speak', RATE.extract, v);
    return Response.json(await readSpeech(db, v, await readJson(req, BODY.standard)));
  } catch (err) {
    return errorResponse(err);
  }
}
