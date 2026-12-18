// Tick a task off, reopen it, or cancel it.
import { getDb } from '../../../../server/db/client';
import { readJson } from '../../../../server/http';
import { errorResponse, saverFor } from '../../../../server/session';
import { assignTask, listTasks, nudgeTask, updateTask } from '../../../../server/tasks';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const db = getDb();
    const v = await saverFor(req.headers, db);
    const { action, was, version, owner } = ((await readJson(req)) ?? {}) as { action?: unknown; was?: unknown; version?: unknown; owner?: unknown };
    // Give it to someone by a date (`owner`: { ownerId, dueOn }), or remind them (`action: 'nudge'`): Today's action list.
    if (owner !== undefined) {
      const task = await assignTask(db, v, id, owner, { version });
      return Response.json({ task, tasks: await listTasks(db, v.orgId, v.rooms, v.role) });
    }
    if (action === 'nudge') return Response.json(await nudgeTask(db, v, id));
    // `version`: the task's version as the person was shown it. A stale one is refused (409); none is accepted and marked.
    const task = await updateTask(db, v, id, action, { was, version, browser: true });
    return Response.json({ task, tasks: await listTasks(db, v.orgId, v.rooms, v.role) });
  } catch (err) {
    return errorResponse(err);
  }
}
