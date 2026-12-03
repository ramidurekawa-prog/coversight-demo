// Tick a task off, reopen it, or cancel it.
import { getDb } from '../../../../server/db/client';
import { readJson } from '../../../../server/http';
import { errorResponse, viewerFor } from '../../../../server/session';
import { listTasks, updateTask } from '../../../../server/tasks';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    const { action, was } = ((await readJson(req)) ?? {}) as { action?: unknown; was?: unknown };
    const task = await updateTask(db, v, id, action, { was });
    return Response.json({ task, tasks: await listTasks(db, v.orgId, v.rooms, v.role) });
  } catch (err) {
    return errorResponse(err);
  }
}
