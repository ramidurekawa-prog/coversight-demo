// Billing test helpers: a group whose data arrived before the months under
// test (so its subscription is charged in full), and the accountant's books
// agreeing with every saving before an approval (B6.2).
import { and, desc, eq } from 'drizzle-orm';

import { draftInvoice } from '../../server/billing';
import { saveAction } from '../../server/actions';
import type { Db } from '../../server/db/client';
import { actions, inputs } from '../../server/db/schema';
import type { Viewer } from '../../server/session';

type Who = Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'> & { anonymous?: boolean };

/** One entry saved on Data at `at`: the group's first data, for the subscription's start. */
export async function dataSince(db: Db, orgId: string, at = '2026-01-01T00:00:00Z', roomId = 'harbor-grill') {
  await db.insert(inputs).values({ orgId, roomId, kind: 'waste', rows: [], summary: 'first data', createdAt: new Date(at), updatedAt: new Date(at) });
}

/** The books show each saving in `period` at exactly its lower bound (merged into what was entered for other months). */
export async function booksAgree(db: Db, v: Who, period: string, override: Record<string, number> = {}) {
  const draft = await draftInvoice(db, v.orgId, period);
  const [cur] = await db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, ''), eq(actions.key, 'billing.books'))).orderBy(desc(actions.at)).limit(1);
  const month = Object.fromEntries((draft.accruals as { windowId: string; opCents?: number; cents: number }[]).map((a) => [a.windowId, a.opCents ?? a.cents]));
  const value = { ...((cur?.value as Record<string, Record<string, number>>) ?? {}), [period]: { ...month, ...override } };
  return saveAction(db, v as Viewer, { roomId: '', key: 'billing.books', value });
}

/** The accountant enters the books and approves the month. */
export async function approveMonth(db: Db, v: Who, period: string) {
  await booksAgree(db, v, period);
  return saveAction(db, v as Viewer, { roomId: '', key: 'billing', value: { status: 'approved', period } });
}
