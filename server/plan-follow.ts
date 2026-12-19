// This week's plan follows the action it holds (one state for the work, loop audit stage 4).
//
// A finding committed to the plan is also a task on Today and, once agreed, an action in the weekly meeting. When
// the work ends on Today or in the meeting (done, declined, replaced), the plan's item for that finding takes the
// same step in the same transaction, so This week never says "planned" about work Today calls done, and a failure
// anywhere undoes all of it.
//
// Lock order (server/action-lock.ts): the caller already holds the room's meeting-actions lock and the rows it
// changed; the plan's key lock comes last (step 5).
import { auditLog } from './db/schema';
import { PLAN_KEY, setItemStatus } from '../lib/data/page/week.js';
import { lockAction, storedAction, writeAction } from './action-lock';
import type { Db } from './db/client';

type Item = { id: string; title: string; status: string };
type Plan = { week: string; items: Item[] };

/**
 * Move the plan item for `findingId` to `to`, in the transaction `tx` is in. Only a live item moves: one already
 * done stays done, one dropped is not reopened by a later Done. Returns whether the plan was written.
 */
export async function planFollows(tx: Db, a: { orgId: string; roomId: string; findingId: string; to: 'done' | 'dropped'; userId: string | null; where: string }): Promise<boolean> {
  await lockAction(tx, a.orgId, a.roomId, PLAN_KEY);
  const plan = (await storedAction(tx, a.orgId, a.roomId, PLAN_KEY))?.value as Plan | null | undefined;
  const item = plan?.items?.find((i) => i.id === a.findingId);
  if (!plan || !item || item.status === a.to || item.status === 'done' || item.status === 'dropped') return false;
  const next = setItemStatus(plan, item.id, a.to);
  const summary = `status: ${item.title} → ${a.to} (${a.where})`;
  await writeAction(tx, { orgId: a.orgId, roomId: a.roomId, key: PLAN_KEY, value: next, summary, userId: a.userId });
  await tx.insert(auditLog).values({ orgId: a.orgId, userId: a.userId, action: `action.${PLAN_KEY}`, detail: { roomId: a.roomId, summary } });
  return true;
}
