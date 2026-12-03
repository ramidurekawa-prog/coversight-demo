// An org's dataset as the screens see it: base data plus every live input.
// Jobs and server routes use this so the server never computes a figure
// differently from the browser.
import { and, desc, eq } from 'drizzle-orm';

import { applyFormats } from '../lib/ai/brain.js';
import { applyInputs } from '../lib/data/apply.js';
import type { Db } from './db/client';
import { actions } from './db/schema';
import { loadBase, loadInputs } from './org';

export async function loadDataset(db: Db, orgId: string, roomScope: string[] | null = null) {
  const loaded = await loadBase(db, orgId, roomScope);
  if (!loaded) return null;
  const { inputs } = await loadInputs(db, orgId);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const applied = applyInputs(loaded.base as any, inputs as any) as any;
  // The kind of place a person chose for a room ('brain.format') goes on its profile here, the one place the
  // server builds a dataset, so every reader of the room sees it. No figure depends on it.
  const rows = await db.selectDistinctOn([actions.roomId], { roomId: actions.roomId, value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.key, 'brain.format'))).orderBy(actions.roomId, desc(actions.at), desc(actions.id));
  const ds = applyFormats(applied, Object.fromEntries(rows.map((r) => [r.roomId, (r.value as { format?: string } | null)?.format ?? ''])));
  return { org: loaded.org, ds };
}
