// What a role without `staff.names` may be told about findings and the calls made from them
// (founder, 2026-12-03: nobody below GM, and no accountant, gets any person's sales, voids, comps
// or pay). The dataset itself is reduced in server/people.ts and tasks in server/tasks.ts; this is
// the same rule for the two places that keep text written from a finding after the fact: the
// consultants' call log (the `sous.calls` action) and the crew's proposals and hand-offs.
//
// The rule, in one place: the room is read as stored and as the role is given it. A finding or a
// move is about one person when the full room builds its id and the reduced room does not. For
// anything the data no longer builds, the words decide: it is held back when it says the name of
// someone on the room's team or schedule, as a whole word (lib/data/people.js namesAnyone).
import { eq } from 'drizzle-orm';

import { roomMoves } from '../lib/ai/room-moves.js';
import { deriveRoom } from '../lib/data/model.js';
import { namesAnyone, peopleOf } from '../lib/data/people.js';
import type { Db } from './db/client';
import { tasks, testWindows } from './db/schema';
import { loadDataset } from './dataset';

export type Call = { id: string; title: string; at: string; [k: string]: unknown };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export async function peopleView(db: Db, orgId: string, role: string | null | undefined) {
  const [full, seen] = await Promise.all([loadDataset(db, orgId), loadDataset(db, orgId, null, role ?? '')]);
  type Room = { full: Any; seen: Any; fullIds: Set<string>; seenIds: Set<string>; people: string[] };
  const rooms = new Map<string, Room | null>();
  const of = (roomId: string) => {
    if (!rooms.has(roomId)) {
      const ok = !!full?.ds.rooms[roomId] && !!seen?.ds.rooms[roomId];
      const f = ok ? deriveRoom(full!.ds, roomId) : null, s = ok ? deriveRoom(seen!.ds, roomId) : null;
      const ids = (d: Any) => new Set<string>(((d?.candidates ?? []) as { id: string }[]).map((c) => c.id));
      rooms.set(roomId, ok ? { full: f, seen: s, fullIds: ids(f), seenIds: ids(s), people: peopleOf(full!.ds.rooms[roomId]) as string[] } : null);
    }
    return rooms.get(roomId) ?? null;
  };
  let everyone: string[] | null = null;
  /** Everyone a room names; with no room, everyone the group names. */
  const people = (roomId: string | null | undefined) => (roomId ? of(roomId)?.people ?? [] : (everyone ??= [...new Set(Object.keys(full?.ds.rooms ?? {}).flatMap((id) => of(id)?.people ?? []))]));
  let work: Promise<{ tasks: Any[]; windows: Any[] }> | null = null;
  const context = () => (work ??= Promise.all([db.select().from(tasks).where(eq(tasks.orgId, orgId)), db.select().from(testWindows).where(eq(testWindows.orgId, orgId))]).then(([t, w]) => ({ tasks: t, windows: w })));
  return {
    people,
    /** A finding id only the room as stored builds: it is about one person. */
    finding: (roomId: string | null | undefined, id: unknown) => { const r = roomId ? of(roomId) : null; return !!r && typeof id === 'string' && r.fullIds.has(id) && !r.seenIds.has(id); },
    /** Does this say the name of someone the room (or, with no room, the group) names? */
    says: (roomId: string | null | undefined, value: unknown) => namesAnyone(value, people(roomId)),
    /**
     * A room's call log in two parts: the calls this role is given and the ones held back. A call is held back
     * when its move is one the full room offers and the reduced room does not (both worked out on the same saved
     * decisions, tasks and tests, so only the people make the difference), or when its title names someone.
     */
    async calls(roomId: string, log: unknown, saved: Record<string, unknown> = {}) {
      const list = (Array.isArray(log) ? log : []) as Call[];
      const r = of(roomId);
      if (!r || !list.length) return { shown: list, hidden: [] as Call[] };
      const ctx = await context();
      const ids = (d: Any) => new Set<string>((roomMoves(d, saved, ctx) as { id: string }[]).map((m) => m.id));
      const fullIds = ids(r.full), seenIds = ids(r.seen);
      const about = (c: Call) => (fullIds.has(c.id) && !seenIds.has(c.id)) || namesAnyone([c.title], r.people);
      return { shown: list.filter((c) => !about(c)), hidden: list.filter(about) };
    },
  };
}
export type PeopleView = Awaited<ReturnType<typeof peopleView>>;
