// Supplier invoices waiting for a yes, and everything a person does with one
// (server/bills.ts). A photo is kept and read after the reply has gone, so
// nobody waits on it: the screen asks again while something is being read.
import { after } from 'next/server';

import { readWaiting } from '../../../server/bill-mail';
import { billsOp, billsView } from '../../../server/bills';
import { getDb } from '../../../server/db/client';
import { drainEvents } from '../../../server/events';
import { BODY, limit, RATE, readJson } from '../../../server/http';
import { scopedInputs } from '../../../server/page/inputs';
import { errorResponse, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await billsView(db, v, new URL(req.url).searchParams.get('room')));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'bills', RATE.bills, v);
    const body = (await readJson(req, BODY.large)) as { roomId?: string } | null;
    const { read = [], ...r } = await billsOp(db, v, body);
    after(async () => {
      for (const id of read) await readWaiting(db, v.orgId, body!.roomId!, id).catch(() => null);
      if (r.changed) await drainEvents(db, { orgId: v.orgId }).catch(() => null);
    });
    return Response.json({ ...r, view: await billsView(db, v, body?.roomId), ...(r.changed ? await scopedInputs(db, v) : {}) });
  } catch (err) {
    return errorResponse(err);
  }
}
