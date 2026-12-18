// Stop a POS feed (owner, after "confirm it's you"). The days it brought stay; its sealed keys and tokens go.
import { disconnectMarginEdge } from '../../../../server/books-feeds';
import { getDb } from '../../../../server/db/client';
import { readJson } from '../../../../server/http';
import { InputError } from '../../../../server/org';
import { disconnectFeed, feedStatus, PROVIDERS, type Provider } from '../../../../server/pos-feeds';
import { AuthError, can, errorResponse, saverFor } from '../../../../server/session';
import { stepUp } from '../../../../server/step-up';

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can disconnect the POS.');
    const done = await stepUp(db, v, req.headers, 'pos.disconnect');
    const { provider } = ((await readJson(req)) ?? {}) as { provider?: string };
    if (provider !== 'marginedge' && !PROVIDERS.includes(provider as Provider)) throw new InputError('Pick a POS.');
    if (provider === 'marginedge') await disconnectMarginEdge(db, v);
    else await disconnectFeed(db, v, provider as Provider);
    await done({ provider: provider as string });
    return Response.json({ status: await feedStatus(db, v.orgId) });
  } catch (err) {
    return errorResponse(err);
  }
}
