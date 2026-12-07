// One action per outcome (release record B4.4). A finding accepted in the weekly meeting and the same
// finding committed to This Week's plan are one piece of work, so they are one task on Today: the
// `tasks` row for that finding, made through createTask like every other approval. Whichever of the two
// comes first makes it; the other finds it there. A task another screen already made for the finding
// (Lever Check's `lever:<id>`, the Menu page's `menu:<id>`) is that one task too.
// So is one the data has since confirmed or has not shown (verified, mismatch): committing the plan again, or
// agreeing the finding again, points at it and opens nothing. createTask decides all of it, under the finding's lock.
//
// What is made here is only what the server can write by itself: the finding as the room's data has it
// now (createTask's refuseFinding writes the title, the system and the first step). Left alone:
//  - a change that waits on someone's approval (a price, a delivery price, a schedule: approvalNeeded).
//    Agreeing it in a meeting or putting it in the plan is not that approval; once it is approved the
//    usual way, the plan shows that task (lib/data/page/week.js planState);
//  - a finding the data no longer builds, one held for missing data, one the acting person's role is
//    not given, and a person who may not act on the room's work: createTask refuses each as it does
//    anywhere else, and the outcome itself (the meeting action, the plan item) is still saved.
import { approvalFor } from '../lib/agents/crew.js';
import { deriveRoom } from '../lib/data/model.js';
import { approvalNeeded } from '../lib/data/page/meeting.js';
import { loadDataset } from './dataset';
import type { Db } from './db/client';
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
      // One already there under another screen's id is found by createTask, under the finding's lock, and handed back as the person's role is given it.
      const task = await createTask(db, v as Parameters<typeof createTask>[1], { roomId, approvalId: `agent:${c.id}`, title: c.title, system: (approvalFor(c, room) as { system: string }).system, diff: [] }, { from });
      out.push({ findingId: c.id, taskId: task.id });
    } catch (err) {
      if (!(err instanceof InputError || err instanceof AuthError || err instanceof ConflictError)) console.error(`outcome task for ${from} not made`, (err as Error)?.message);
      out.push({ findingId: c.id, taskId: null, why: 'refused' });
    }
  }
  return out;
}
