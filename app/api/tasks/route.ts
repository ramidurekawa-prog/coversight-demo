// Guided write-back tasks: list (or one task's history with ?history=<id>), or create one when a change is approved.
import { getDb } from '../../../server/db/client';
import { inGroup } from '../../../server/db/tenant';
import { readJson } from '../../../server/http';
import { errorResponse, saverFor, viewerFor } from '../../../server/session';
import { createTask, listTasks, taskHistory } from '../../../server/tasks';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    // One task's history, for a person who may see that task (server/tasks.ts taskHistory).
    const history = new URL(req.url).searchParams.get('history');
    if (history !== null) return Response.json({ history: await inGroup(db, v.orgId, (tx) => taskHistory(tx, v, history)) });
    return Response.json({ tasks: await inGroup(db, v.orgId, (tx) => listTasks(tx, v.orgId, v.rooms, v.role)) });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await saverFor(req.headers, db);
    const task = await createTask(db, v, await readJson(req));
    return Response.json({ task, tasks: await listTasks(db, v.orgId, v.rooms, v.role) });
  } catch (err) {
    return errorResponse(err);
  }
}
