// An org's dataset as the screens see it: base data plus every live input.
// Jobs and server routes use this so the server never computes a figure
// differently from the browser.
import { and, desc, eq } from 'drizzle-orm';

import { applyFormats } from '../lib/ai/brain.js';
import { applyInputs } from '../lib/data/apply.js';
import { applyOdds } from '../lib/data/odds.js';
import { entriesToPoints, mergePoints } from '../lib/data/industry/index.js';
import type { Db } from './db/client';
import { actions, snapshots, testWindows } from './db/schema';
import { INDUSTRY_KIND } from './network';
import { loadBase, loadInputs } from './org';
import { reduceFor } from './people';

/**
 * `role`: pass the viewer's role whenever what is built from the dataset goes back to that viewer.
 * A role that may not see people then gets the dataset without anyone's rows, room totals kept
 * (server/people.ts). Jobs, checks and writes pass no role and read everything.
 */
export async function loadDataset(db: Db, orgId: string, roomScope: string[] | null = null, role: string | null = null) {
  const loaded = await loadBase(db, orgId, roomScope);
  if (!loaded) return null;
  // A scoped reader loads only its own rooms' entries.
  const { inputs } = await loadInputs(db, orgId, roomScope);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const seen = role == null ? { base: loaded.base, inputs } : reduceFor(loaded.base as any, inputs as any, role);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const applied = applyInputs(seen.base as any, seen.inputs as any) as any;
  // The kind of place a person chose for a room ('brain.format') goes on its profile here, the one place the
  // server builds a dataset, so every reader of the room sees it. No figure depends on it.
  const rows = await db.selectDistinctOn([actions.roomId], { roomId: actions.roomId, value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.key, 'brain.format'))).orderBy(actions.roomId, desc(actions.at), desc(actions.id));
  const formatted = applyFormats(applied, Object.fromEntries(rows.map((r) => [r.roomId, (r.value as { format?: string } | null)?.format ?? ''])));
  // A real room's closed tests move its plan's odds (lib/data/odds.js); the browser does the same with the same windows.
  const wins = await db.select({ roomId: testWindows.roomId, lever: testWindows.lever, status: testWindows.status }).from(testWindows).where(eq(testWindows.orgId, orgId));
  const ds = applyOdds(formatted, wins);
  // The group's market prices on file (fed or entered, never typed; lib/data/industry) go on each room, so a supplier
  // finding is read against the market the same way wherever the room is derived. Never on a sample group.
  if (!(loaded.org as { sample?: boolean } | undefined)?.sample) {
    const market = await industryPoints(db, orgId).catch(() => []);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (market.length) for (const id of Object.keys(ds.rooms)) ds.rooms[id] = { ...(ds.rooms[id] as any), market };
  }
  return { org: loaded.org, ds };
}

/** The group's industry points: the stored feed copy merged with the owner's own entries (an entry wins). */
async function industryPoints(db: Db, orgId: string): Promise<unknown[]> {
  const [kept] = await db.select({ data: snapshots.data }).from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, ''), eq(snapshots.kind, INDUSTRY_KIND)));
  const feed = ((kept?.data as { points?: { from?: string }[] } | undefined)?.points ?? []).filter((p) => p?.from === 'feed');
  const [entered] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, ''), eq(actions.key, 'industry.entries'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  return mergePoints(feed, entriesToPoints(Array.isArray(entered?.value) ? (entered!.value as unknown[]) : []));
}
