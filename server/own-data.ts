// The dry run for moving real groups onto only their own data
// (docs/release/RELEASE_RECORD.md, B3.1g). It reads, and writes nothing.
//
// A real group created before the change was stored as a copy of a sample
// room under its own name (finding F28). For each such group and room this
// says what it shows today, what it would show built on nothing but what it
// entered, and what else is stored against the sample-based numbers (tasks,
// tests, saved decisions, invoices), so the change can be judged before any
// row moves. Both sides are computed by the same model the screens use.
import { eq, sql } from 'drizzle-orm';

import { applyInputs } from '../lib/data/apply.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveRoom } from '../lib/data/model.js';
import type { Db } from './db/client';
import { actions, invoices, orgs, posDays, tasks, testWindows } from './db/schema';
import { loadBase, loadInputs } from './org';
import { realNow } from '../lib/data/real-now.js';

type Json = Record<string, unknown>;
type Loc = { id: string; name?: string; short?: string; seats?: number };

/** What an org's own metadata is when nothing of the sample's is kept (the same as a group created blank). */
// A real group never carries the sample's pinned moment: its `now` is the real clock (and is read again on every load, server/org.ts loadBase).
export const ownMeta = (meta: Json) => ({ version: meta.version, now: realNow(), own: true, ownBase: true, proof: [], matchedWeeks: [], vendors: [], recipes: {}, weeks: [], ledgerWeeks: [], originals: { menu: [] } });

/** The room rebuilt on nothing: its own name and seats, and no address, manager or data of the sample's. */
export function ownBaseFor(base: Json) {
  const locs = (base.locs as Loc[]).map((l) => (l.id === 'all' ? { id: 'all', name: l.name, short: l.short, seats: l.seats } : { id: l.id, name: l.name, short: l.short, seats: l.seats, addr: '', city: '', state: '', gm: '' }));
  const rooms: Record<string, Json> = {};
  for (const [id, room] of Object.entries(base.rooms as Record<string, { profile?: Loc }>)) {
    const p: Partial<Loc> = room.profile ?? {};
    rooms[id] = emptyRoom({ id, name: p.name ?? id, short: p.short ?? p.name ?? id, seats: p.seats ?? 0 }) as Json;
  }
  return { ...ownMeta(base), locs, rooms };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const shown = (d: any) => ({
  weeks: d.hist.rows.length as number,
  weekSales: d.blank ? null : (d.week.net as number | null),
  weekFood: (d.week.food ?? null) as number | null,
  weekLabor: (d.week.labour ?? null) as number | null,
  dishes: d.menu.menu.length as number,
  team: d.room.staff.length as number,
  invoiceItems: d.room.invoices.length as number,
});

const count = async (db: Db, table: typeof tasks | typeof testWindows | typeof actions | typeof invoices | typeof posDays, orgId: string) => {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(table).where(eq(table.orgId, orgId));
  return r?.n ?? 0;
};

export async function ownDataPlan(db: Db) {
  const real = await db.select().from(orgs).where(eq(orgs.sample, false));
  const groups = [];
  for (const org of real) {
    const loaded = await loadBase(db, org.id);
    if (!loaded) continue;
    const base = loaded.base as Json;
    const { inputs } = await loadInputs(db, org.id);
    const already = base.ownBase === true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const before = applyInputs(base as any, inputs as any) as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const after = already ? before : (applyInputs(ownBaseFor(base) as any, inputs as any) as any);
    const rooms = Object.keys(base.rooms as Json).map((id) => {
      const entered = Object.fromEntries(Object.entries((inputs as Record<string, Record<string, { n?: number }>>)[id] ?? {}).map(([kind, e]) => [kind, e.n ?? 0]));
      let now: ReturnType<typeof shown> | null = null;
      let then: ReturnType<typeof shown> | null = null;
      let error: string | null = null;
      try { now = shown(deriveRoom(before, id)); then = shown(deriveRoom(after, id)); } catch (err) { error = err instanceof Error ? err.message : String(err); }
      const profile = ((base.rooms as Record<string, { profile?: Json }>)[id]?.profile ?? {}) as Json;
      return {
        id, name: profile.name ?? id,
        entered,
        /** What the screens show today (sample-based where nothing was entered), and built on only what was entered. */
        showsNow: now, wouldShow: then,
        /** True when nothing was entered: every figure this room shows today is the sample's. */
        nothingEntered: Object.keys(entered).length === 0,
        error,
      };
    });
    const [nTasks, nWindows, nActions, nInvoices, nPosDays] = await Promise.all([count(db, tasks, org.id), count(db, testWindows, org.id), count(db, actions, org.id), count(db, invoices, org.id), count(db, posDays, org.id)]);
    groups.push({
      id: org.id, name: org.name,
      alreadyOnOwnData: already,
      rooms,
      /** Stored against today's numbers. Each needs a decision before the base changes: keep, or clear. */
      storedAgainstIt: { tasks: nTasks, testWindows: nWindows, savedDecisions: nActions, invoices: nInvoices, posDays: nPosDays },
    });
  }
  const toChange = groups.filter((g) => !g.alreadyOnOwnData);
  return {
    dryRun: true as const,
    wrote: 0 as const,
    realGroups: groups.length,
    toChange: toChange.length,
    withTestsOrInvoices: toChange.filter((g) => g.storedAgainstIt.testWindows || g.storedAgainstIt.invoices).length,
    groups,
  };
}
