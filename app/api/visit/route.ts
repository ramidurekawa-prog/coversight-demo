// "Ask for a visit" from the public website. No sign-in; slowed per address. server/visits.ts holds every rule.
import { getDb } from '../../../server/db/client';
import { limit, RATE, readJson } from '../../../server/http';
import { errorResponse } from '../../../server/session';
import { sendVisit } from '../../../server/visits';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    await limit(getDb(), 'visit', RATE.visit, req.headers);
    const r = await sendVisit(await readJson(req, 8 * 1024));
    return r.ok ? Response.json({ ok: true }) : Response.json({ error: r.error }, { status: r.status });
  } catch (err) {
    return errorResponse(err);
  }
}
