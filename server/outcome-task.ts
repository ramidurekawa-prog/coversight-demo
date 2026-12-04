// One action per outcome (release record B4.4). A finding accepted in the weekly meeting and the same
// finding committed to This Week's plan are one piece of work, so they are one task on Today: the
// `tasks` row for that finding, made through createTask like every other approval. Whichever of the two
// comes first makes it; the other finds it there. A task another screen already made for the finding
// (Lever Check's `lever:<id>`, the Menu page's `menu:<id>`) is that one task too.
//
// What is made here is only what the server can write by itself: the finding as the room's data has it
// now (createTask's refuseFinding writes the title, the system and the first step). Left alone:
//  - a change that waits on someone's approval (a price, a delivery price, a schedule: approvalNeeded).
//    Agreeing it in a meeting or putting it in the plan is not that approval; once it is approved the
//    usual way, the plan shows that task (lib/data/page/week.js planState);
//  - a finding the data no longer builds, one held for missing data, one the acting person's role is
//    not given, and a person who may not act on the room's work: createTask refuses each as it does
//    anywhere else, and the outcome itself (the meeting action, the plan item) is still saved.
import { and, eq, inArray } from 'drizzle-orm';

import { approvalFor } from '../lib/agents/crew.js';
import { deriveRoom } from '../lib/data/model.js';
import { approvalNeeded } from '../lib/data/page/meeting.js';
import { findingTaskIds } from '../lib/data/page/week.js';
import { loadDataset } from './dataset';
import type { Db } from './db/client';
import { tasks } from './db/schema';
import { ConflictError, InputError } from './org';
import { AuthError, type Viewer } from './session';
import { createTask } from './tasks';

type V = Pick<Viewer, 'orgId' | 'userId' | 'rooms'> & { role?: Viewer['role'] };
type Wanted = { findingId: string; /** The words the outcome was agreed in: only the finding as the server has it becomes its task. */ title?: string };
export type OutcomeTask = { findingId: string; taskId: string | null; why?: 'gone' | 'other words' | 'needs approval' | 'refused' };

/**
 * The task for each finding an outcome names, made when it is not there yet. Never throws for a refusal:
 * the meeting is already finalized, or the plan committed, when this runs.
 */
export async function tasksForOutcomes(db: Db, v: V, roomId: string, wanted: Wanted[], from: 'meeting' | 'week'): Promise<OutcomeTask[]> {
  if (!wanted.length) return [];
  const loaded = await loadDataset(db, v.orgId);
  const room = loaded?.ds.rooms[roomId];
  if (!room) return wanted.map((w) => ({ findingId: w.findingId, taskId: null, why: 'gone' as const }));
  const candidates = deriveRoom(loaded!.ds, roomId).candidates as { id: string; title: string; kind: string; lever?: string }[];
  const out: OutcomeTask[] = [];
  for (const w of wanted) {
    const c = candidates.find((x) => x.id === w.findingId);
    if (!c) { out.push({ findingId: w.findingId, taskId: null, why: 'gone' }); continue; }
    if (w.title !== undefined && w.title.trim() !== c.title) { out.push({ findingId: c.id, taskId: null, why: 'other words' }); continue; }
    if (approvalNeeded(c)) { out.push({ findingId: c.id, taskId: null, why: 'needs approval' }); continue; }
    try {
      // The one already there under another screen's id is handed back as the person's role is given it, by asking for that id.
      const [there] = await db.select({ approvalId: tasks.approvalId }).from(tasks)
        .where(and(eq(tasks.orgId, v.orgId), eq(tasks.roomId, roomId), inArray(tasks.approvalId, findingTaskIds(c.id)), inArray(tasks.status, ['open', 'done'])));
      const approvalId = there?.approvalId ?? `agent:${c.id}`;
      const task = await createTask(db, v as Parameters<typeof createTask>[1], { roomId, approvalId, title: c.title, system: (approvalFor(c, room) as { system: string }).system, diff: [] }, { from });
      out.push({ findingId: c.id, taskId: task.id });
    } catch (err) {
      if (!(err instanceof InputError || err instanceof AuthError || err instanceof ConflictError)) console.error(`outcome task for ${from} not made`, (err as Error)?.message);
      out.push({ findingId: c.id, taskId: null, why: 'refused' });
    }
  }
  return out;
}
