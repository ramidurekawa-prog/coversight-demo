// The System screen: job status for the signed-in org, and "Run now" for owners and admins.
import { handingJson } from '../../../server/actions';
import { getDb } from '../../../server/db/client';
import { runNow } from '../../../server/job-queue';
import { JOBS, jobStatus, TRAIN_REFUSED, type JobName } from '../../../server/jobs';
import { limit, RATE, readJson } from '../../../server/http';
import { AuthError, can, errorResponse, viewerFor } from '../../../server/session';

export const dynamic = 'force-dynamic';
export const maxDuration = 300; // the Toast sync can take a few minutes on its first runs

export async function GET(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    return Response.json(await jobStatus(db, v.orgId, v.rooms));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: Request) {
  try {
    const db = getDb();
    const v = await viewerFor(req.headers, db);
    await limit(db, 'jobs-run', RATE.run, v);
    if (!can(v.role, 'group.manage')) throw new AuthError(403, 'Only an owner or admin can run jobs.');
    const { job } = ((await readJson(req)) ?? {}) as { job?: string };
    if (job === 'train') return Response.json({ error: TRAIN_REFUSED }, { status: 400 });
    if (!job || !(job in JOBS) || job === 'cleanup') return Response.json({ error: 'Pick one of the jobs listed on System (sync, links, agents, detection, proof, reverify, billing, mise, industry and the rest).' }, { status: 400 });
    // Through the job queue, as a row this request takes and closes (server/job-queue.ts); the reply is the run's result.
    // A job run by this person can write saved keys (the call log, a lever's level): their new versions go back (server/actions.ts handing).
    return await handingJson(db, v, async () => { const result = await runNow(db, job as JobName, { orgId: v.orgId }); return { result, status: await jobStatus(db, v.orgId, v.rooms) }; });
  } catch (err) {
    return errorResponse(err);
  }
}
