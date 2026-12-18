// Set up a POS feed (owner, after "confirm it's you"):
//   { provider: 'toast-sftp', step: 'key', fresh? }          → the public key to add in Toast Web
//   { provider: 'toast-sftp', step: 'save', username, exports } → saved, then tried against Toast's export server
//   { provider: 'square' | 'clover', step: 'start' }           → where the Connect button goes
//   { provider: 'simphony', step: 'save', authHost, appHost, org, clientId, username, password } → signed in to Oracle
//   { provider: 'square' | 'clover' | 'simphony', step: 'rooms', locations } → each location matched to a room
//   { provider: 'spoton', step: 'save', apiKey, locationIds }   → each location checked with SpotOn, key sealed
//   { provider: 'clover', step: 'pay', rates? }                → the people Clover clocked with no pay; with rates, saved
//   { provider: 'marginedge', step: 'save', apiKey }           → the key tried against MarginEdge, then sealed
//   { provider: 'marginedge', step: 'rooms', units }           → each MarginEdge location matched to a room
import { connectMarginEdge, mapMarginEdge } from '../../../../server/books-feeds';
import { getDb } from '../../../../server/db/client';
import { limit, RATE, readJson } from '../../../../server/http';
import { InputError } from '../../../../server/org';
import { connectSimphony, connectSpotOn, feedStatus, mapLocations, payPeople, savePayRates, saveToastSftp, startOAuth, toastSftpKey } from '../../../../server/pos-feeds';
import { AuthError, can, errorResponse, viewerFor } from '../../../../server/session';
import { stepUp } from '../../../../server/step-up';

export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'pos-connect', RATE.toast, v);
    if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can connect the POS.');
    const done = await stepUp(db, v, req.headers, 'pos.connect');
    const body = ((await readJson(req)) ?? {}) as { provider?: string; step?: string; fresh?: boolean; locations?: unknown; units?: unknown; rates?: unknown };
    const { provider, step } = body;
    if (provider === 'toast-sftp' && step === 'key') {
      const r = await toastSftpKey(db, v, { fresh: body.fresh === true });
      await done({ provider, step });
      return Response.json({ ...r, status: await feedStatus(db, v.orgId) });
    }
    if (provider === 'toast-sftp' && step === 'save') {
      const checked = await saveToastSftp(db, v, body);
      await done({ provider, step });
      return Response.json({ checked, status: await feedStatus(db, v.orgId) });
    }
    if ((provider === 'square' || provider === 'clover') && step === 'start') return Response.json(startOAuth(v, provider));
    if (provider === 'simphony' && step === 'save') {
      const r = await connectSimphony(db, v, body);
      await done({ provider, step });
      return Response.json({ ...r, status: await feedStatus(db, v.orgId) });
    }
    if (provider === 'spoton' && step === 'save') {
      const r = await connectSpotOn(db, v, body);
      await done({ provider, step });
      return Response.json({ ...r, status: await feedStatus(db, v.orgId) });
    }
    if ((provider === 'square' || provider === 'clover' || provider === 'simphony' || provider === 'spoton') && step === 'rooms') {
      await mapLocations(db, v, provider, body.locations);
      await done({ provider, step });
      return Response.json({ status: await feedStatus(db, v.orgId) });
    }
    if (provider === 'clover' && step === 'pay') {
      const people = body.rates === undefined ? await payPeople(db, v) : await savePayRates(db, v, body.rates);
      await done({ provider, step, saved: body.rates !== undefined });
      return Response.json({ people, status: await feedStatus(db, v.orgId) });
    }
    if (provider === 'marginedge' && (step === 'save' || step === 'rooms')) {
      const units = step === 'save' ? (await connectMarginEdge(db, v, body)).units : await mapMarginEdge(db, v, body.units);
      await done({ provider, step });
      return Response.json({ units, status: await feedStatus(db, v.orgId) });
    }
    throw new InputError('Pick a POS and a step.');
  } catch (err) {
    return errorResponse(err);
  }
}
