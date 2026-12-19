// The outside accountant's side of the outside check: no sign-in, only the one-time link. Slowed per address,
// like an invite link, so a token can't be guessed.
import { getDb } from '../../../../server/db/client';
import { decideAttestation, loadAttestation } from '../../../../server/attest';
import { limit, RATE, readJson } from '../../../../server/http';
import { AuthError, errorResponse } from '../../../../server/session';

export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    const db = getDb();
    await limit(db, 'attest', RATE.invite, req.headers);
    const found = await loadAttestation(db, (await params).token);
    if (!found) throw new AuthError(403, 'This link is not open. Ask the restaurant for a new one.');
    return Response.json(found, { headers: NO_STORE });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    const db = getDb();
    await limit(db, 'attest', RATE.invite, req.headers);
    const done = await decideAttestation(db, (await params).token, await readJson(req));
    return Response.json(done, { headers: NO_STORE });
  } catch (err) {
    return errorResponse(err);
  }
}
