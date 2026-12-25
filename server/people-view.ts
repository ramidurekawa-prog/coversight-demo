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
//
// Working that out runs the model twice for a room, which is seconds. So the call log carries the
// answer: each call is marked `person` when it is logged (`mark`, below: the nightly job and a save
// by someone who is given people), and a read of the log looks at the mark (server/actions.ts,
// lib/data/people.js callAbout). Nothing here runs the model until a caller asks about a finding
// or marks a log; asking who a room names (`people`, `says`) only loads the dataset.
import { eq } from 'drizzle-orm';

import { roomMoves } from '../lib/ai/room-moves.js';
import { deriveRoom } from '../lib/data/model.js';
import { groupPeople, markCalls, namesAnyone, peopleOf } from '../lib/data/people.js';
import type { Db } from './db/client';
import { tasks, testWindows } from './db/schema';
import { loadDataset } from './dataset';

export type Call = { id: string; title: string; at: string; person?: boolean; [k: string]: unknown };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Loaded = NonNullable<Awaited<ReturnType<typeof loadDataset>>>;
/** What decides which moves a room offers besides its data: the group's tasks and tests, and the moment. */
type Ctx = { noTests?: boolean; tasks: Any[]; windows: Any[]; now?: number; network?: Any };

/**
 * Everyone the group names, from the dataset as stored (lib/data/people.js groupPeople): what hand-typed words are
 * read against for a role that is not given people. Null when there is no dataset, which holds the words back.
 * A dataset load and no more: this never derives a room.
 */
export async function groupNames(db: Db, orgId: string): Promise<string[] | null> {
  return groupPeople((await loadDataset(db, orgId))?.ds) as string[] | null;
}

/**
 * `role`: the reader's. An empty role is read as the most reduced one (no people, no schedule names), which is
 * what a mark on the call log is decided against, so one mark serves every role that is not given people.
 * `given.full`: the dataset as stored, when the caller has just loaded it.
 */
export async function peopleView(db: Db, orgId: string, role: string | null | undefined, given: { full?: Loaded | null } = {}) {
  const [full, seen] = await Promise.all([given.full !== undefined ? given.full : loadDataset(db, orgId), loadDataset(db, orgId, null, role ?? '')]);
  type Room = { people: string[]; full: () => Any; seen: () => Any; ids: () => { full: Set<string>; seen: Set<string> } };
  const rooms = new Map<string, Room | null>();
  const of = (roomId: string) => {
    if (!rooms.has(roomId)) {
      const ok = !!full?.ds.rooms[roomId] && !!seen?.ds.rooms[roomId];
      // Each room is derived at most once per view, and only when a finding or a log is asked about.
      let f: Any, s: Any, ids: { full: Set<string>; seen: Set<string> } | null = null;
      const set = (d: Any) => new Set<string>(((d?.candidates ?? []) as { id: string }[]).map((c) => c.id));
      const room: Room = {
        people: ok ? (peopleOf(full!.ds.rooms[roomId]) as string[]) : [],
        full: () => (f ??= deriveRoom(full!.ds, roomId)),
        seen: () => (s ??= deriveRoom(seen!.ds, roomId)),
        ids: () => (ids ??= { full: set(room.full()), seen: set(room.seen()) }),
      };
      rooms.set(roomId, ok ? room : null);
    }
    return rooms.get(roomId) ?? null;
  };
  let everyone: string[] | null = null;
  /** Everyone a room names; with no room, everyone the group names. */
  const people = (roomId: string | null | undefined) => (roomId ? of(roomId)?.people ?? [] : (everyone ??= [...new Set(Object.keys(full?.ds.rooms ?? {}).flatMap((id) => of(id)?.people ?? []))]));
  let work: Promise<Ctx> | null = null;
  const context = () => (work ??= Promise.all([db.select().from(tasks).where(eq(tasks.orgId, orgId)), db.select().from(testWindows).where(eq(testWindows.orgId, orgId))]).then(([t, w]) => ({ tasks: t, windows: w })));
  return {
    people,
    /** A finding id only the room as stored builds: it is about one person. */
    finding: (roomId: string | null | undefined, id: unknown) => { const r = roomId ? of(roomId) : null; if (!r || typeof id !== 'string') return false; const ids = r.ids(); return ids.full.has(id) && !ids.seen.has(id); },
    /**
     * A room's cards as stored and without its people, built the same way from each (`build`: the caller's own
     * rules, so only the people make the difference). A card id the first holds and the second does not is about
     * one person. Null for a room the dataset does not hold. Derives each room once, like `finding`.
     */
    cards(roomId: string, build: (d: Any) => { id: string }[]): { full: Set<string>; seen: Set<string> } | null {
      const r = of(roomId);
      const set = (d: Any) => new Set<string>(build(d).map((c) => c.id));
      return r ? { full: set(r.full()), seen: set(r.seen()) } : null;
    },
    /** Does this say the name of someone the room (or, with no room, the group) names? */
    says: (roomId: string | null | undefined, value: unknown) => namesAnyone(value, people(roomId)),
    /**
     * A room's call log with each call marked `person` (lib/data/people.js markCalls): its move is one the full
     * room offers and the reduced room does not (both worked out on the same saved decisions, tasks and tests,
     * so only the people make the difference), or its title names someone. This is the one place that runs the
     * model for the log, and it is called where a call is logged, never where the log is read.
     * `opts.derived`: the room as stored, already derived by the caller. `opts.ctx`: the tasks, tests and moment
     * the caller worked its own moves out on. `opts.only`: mark these ids and leave the rest.
     * A room the dataset does not hold comes back unmarked, which a read holds back from a role without people.
     */
    async mark<T extends Call>(roomId: string, log: T[], saved: Record<string, unknown> = {}, opts: { derived?: Any; ctx?: Ctx; only?: Set<string> } = {}): Promise<T[]> {
      const r = of(roomId);
      if (!r || !Array.isArray(log) || !log.length) return log;
      const ctx: Ctx = opts.ctx ?? (await context());
      const ids = (d: Any) => new Set<string>((roomMoves(d, saved, { ...ctx, network: ctx.network ?? null }) as { id: string }[]).map((m) => m.id));
      // A title is read against everyone the group names: a call in one room can name someone on another room's team.
      return markCalls(log, { fullIds: ids(opts.derived ?? r.full()), seenIds: ids(r.seen()), people: people(null), only: opts.only ?? null }) as T[];
    },
  };
}
export type PeopleView = Awaited<ReturnType<typeof peopleView>>;
