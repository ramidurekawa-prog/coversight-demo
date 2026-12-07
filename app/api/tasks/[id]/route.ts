// Tick a task off, reopen it, or cancel it.
import { getDb } from '../../../../server/db/client';
import { readJson } from '../../../../server/http';
import { errorResponse, saverFor } from '../../../../server/session';
import { listTasks, updateTask } from '../../../../server/tasks';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const db = getDb();
    const v = await saverFor(req.headers, db);
    const { action, was, version } = ((await readJson(req)) ?? {}) as { action?: unknown; was?: unknown; version?: unknown };
    // `version`: the task's version as the person was shown it. A stale one is refused (409); none is accepted and marked.
    const task = await updateTask(db, v, id, action, { was, version, browser: true });
    return Response.json({ task, tasks: await listTasks(db, v.orgId, v.rooms, v.role) });
  } catch (err) {
    return errorResponse(err);
  }
}
