// The weekly meeting's backend. A meeting is a server-side session: started
// with the agenda the person sees (built by lib/data/page/meeting.js, the same
// code everywhere), saved as it goes so a refresh loses nothing, edited by one
// person at a time (a lease other people can see), and finalized in one
// transaction into the room's record plus meeting actions: owner, due date,
// definition of done, one live action per source so nothing duplicates.
import { and, desc, eq, gt, gte, inArray, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import {
  DEFAULT_SCHEDULE, finalizeMeeting as finalizePure, isoDay, MEETING_LIMITS as ML, OUTCOMES, PRIORITIES, SEGMENTS, weekOf,
} from '../../lib/data/page/meeting.js';
import { findingBlocked } from '../../lib/data/findings.js';
import { deriveRoom } from '../../lib/data/model.js';
import { groupPeople, wordsAbout } from '../../lib/data/people.js';
import { lockAction, lockMeetingActions, storedAction, writeAction } from '../action-lock';
import { planFollows } from '../plan-follow';
import { loadDataset } from '../dataset';
import type { Db } from '../db/client';
import { lostAccess, tellUnowned, UNOWNED_WHY } from '../handover';
import { actions, auditLog, meetingActions, meetingSessions, rooms, taskEvents, users } from '../db/schema';
import { notify } from '../notify';
import { ConflictError as StaleError, InputError } from '../org';
import { addAction, historyOf, moveAction, ownerCleared, refuseStaleVersion, sameValue, sentVersion } from '../task-events';
import { tasksForOutcomes } from '../outcome-task';
import { AuthError, can, ROOM_WRITE_REFUSAL, type Viewer } from '../session';

/** How long an editor holds the meeting without saving before someone else may pick it up. */
export const LEASE_MS = 3 * 60_000;

export class ConflictError extends Error {
  override name = 'ConflictError';
  constructor(message: string, public detail: unknown = null) { super(message); }
}

/* ------------------------------------------------------------------ what may be saved */
const isoDate = z.string().max(40);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dates are YYYY-MM-DD');
const text = (n: number) => z.string().trim().max(n);
const key = z.string().min(1).max(160);
const outcomeKind = z.enum(Object.keys(OUTCOMES) as [string, ...string[]]);
const priority = z.enum(PRIORITIES as [string, ...string[]]);

const actionTemplate = z.object({
  sourceKey: key, findingId: z.string().max(120).optional(), title: text(ML.title).min(1), doneWhen: text(ML.doneWhen), approval: text(ML.approval),
  priority, dueDays: z.number().int().min(0).max(60),
});
const agendaItem = z.object({
  id: key, seg: z.enum(Object.keys(SEGMENTS) as [string, ...string[]]), icon: z.string().max(40), title: text(ML.title).min(1), body: text(ML.body),
  mins: z.number().min(0).max(30),
  figures: z.array(z.object({ label: text(80), value: text(60), claim: z.string().max(10).optional() })).max(ML.figures),
  risks: z.array(text(300)).max(4),
  recommend: outcomeKind, options: z.array(outcomeKind).min(1).max(ML.options),
  go: z.string().max(40).optional(), goId: z.string().max(120).optional(), findingId: z.string().max(120).optional(),
  follow: z.string().max(120).optional(), missing: z.boolean().optional(), overdue: z.boolean().optional(),
  action: actionTemplate.optional(),
});
export const agendaSchema = z.object({
  version: z.string().max(40), roomId: z.string().min(1).max(120), week: day, dataThrough: day.nullable(), sample: z.boolean(),
  items: z.array(agendaItem).max(ML.items),
  more: z.object({ issues: z.number().int().min(0).max(999), follow: z.number().int().min(0).max(999) }),
  /* The decisions are the top findings because no manager hours are set for the plan (lib/data/page/meeting.js). */
  noHours: z.boolean().optional(),
});
const actionEdit = z.object({ title: text(ML.title).optional(), owner: text(ML.owner).optional(), due: day.optional(), priority: priority.optional(), doneWhen: text(ML.doneWhen).optional(), approval: text(ML.approval).optional() });
export const stateSchema = z.object({
  i: z.number().int().min(0).max(ML.items),
  itemAt: isoDate,
  outcomes: z.record(key, z.object({ status: outcomeKind, reason: text(ML.reason).optional(), action: actionEdit.optional(), at: isoDate })).refine((o) => Object.keys(o).length <= ML.items, 'too many outcomes'),
  notes: z.record(key, text(ML.note)).refine((o) => Object.keys(o).length <= ML.items, 'too many notes'),
  attendees: z.array(text(ML.owner).min(1)).max(ML.attendees),
  events: z.array(z.object({ at: isoDate, item: key, status: z.string().max(20), reason: text(ML.reason).optional() })).max(ML.events),
});

/** The legacy single-record `meeting` action (before meetings were sessions). */
const legacyMeeting = z.object({ log: z.array(text(ML.logLine)).max(ML.log), at: isoDate });

/** Schemas for the page's ACTION_KEYS entries (server/actions.ts). */
export const meetingSchemas = {
  schedule: z.object({
    day: z.number().int().min(0).max(6),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time must be HH:MM'),
    mins: z.number().int().min(5).max(90).optional(),
    attendees: z.array(text(ML.owner).min(1)).max(ML.attendees).optional(),
  }),
};

function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const p = schema.safeParse(value);
  if (!p.success) throw new InputError(`invalid ${what}: ${p.error.issues[0]?.path.join('.')} ${p.error.issues[0]?.message}`);
  return p.data;
}

/* ------------------------------------------------------------------ scope */
type Who = Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>;
async function roomFor(db: Db, v: Pick<Viewer, 'orgId' | 'rooms'>, roomId: unknown) {
  if (typeof roomId !== 'string' || !roomId || roomId.length > 120) throw new InputError('room is required');
  if (v.rooms && !v.rooms.includes(roomId)) throw new AuthError(403, 'That room is not one of yours.');
  const [r] = await db.select({ id: rooms.id, loc: rooms.loc }).from(rooms).where(and(eq(rooms.orgId, v.orgId), eq(rooms.id, roomId)));
  if (!r) throw new InputError(`no room '${roomId}' in this group`);
  const loc = (r.loc ?? {}) as { name?: string; short?: string };
  return { id: r.id, name: loc.name || loc.short || r.id };
}
async function sessionFor(db: Db, v: Who, id: unknown) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new InputError('meeting id is required');
  const [s] = await db.select().from(meetingSessions).where(and(eq(meetingSessions.id, id), eq(meetingSessions.orgId, v.orgId)));
  if (!s) throw new InputError('no such meeting');
  await roomFor(db, v, s.roomId);
  return s;
}
const nameOf = async (db: Db, userId: string | null) => {
  if (!userId) return null;
  const [u] = await db.select({ name: users.name, anon: users.isAnonymous }).from(users).where(eq(users.id, userId));
  return u ? (u.anon ? 'A guest' : u.name) : null;
};

/**
 * Running a meeting, finishing it and changing its actions is acting on the room's work ('room.write'): never the
 * accountant, who keeps the books and is shown the page as view only (components/screens/states.jsx). Reading stays
 * open to every role given the room.
 */
function mayWrite(v: Pick<Viewer, 'role'>) {
  if (!can(v.role, 'room.write')) throw new AuthError(403, ROOM_WRITE_REFUSAL);
}

/** Who may write: the editor holding the lease, anyone once it lapses, or an owner/admin taking over. */
function mayEdit(s: typeof meetingSessions.$inferSelect, v: Who, now: Date, takeover = false) {
  if (s.status !== 'live') return { ok: false, why: 'This meeting is already closed.' };
  if (!s.editorId || s.editorId === v.userId) return { ok: true };
  if (!s.lockedUntil || s.lockedUntil.getTime() < now.getTime()) return { ok: true };
  if (takeover && can(v.role, 'group.manage')) return { ok: true };
  return { ok: false, why: 'Someone else is running this meeting.' };
}

/* ------------------------------------------------------------------ what a role is given
 * Founder, 2026-12-03: nobody below GM, and no accountant, gets any person's sales, voids, comps or pay; an
 * accountant gets no names. A meeting is frozen from the room as the person who started it was given it, and
 * its notes, reasons and actions are people's own words, so everything here is shaped for the reader, on a read
 * and in every reply. For a role without 'staff.names' (floor manager, accountant):
 *  - an agenda item, a decision, a note, a meeting action or a line of an older record is held back when it is
 *    about one person: its finding is one the room as stored builds and the role's own reduced room does not,
 *    it is a per-person control signal (`issue:signal:…`, `signal:…`), or its words say the name of anyone the
 *    group names, in any capitals (lib/data/people.js wordsAbout; held back too when the names cannot be read);
 *  - a live agenda keeps its length and order (the meeting's place is an index into it): a decision the reduced
 *    room also builds is said in that room's own words ("with someone past their own limit"); any other held
 *    item becomes a plain placeholder with nothing to decide;
 *  - an action's owner is not schedule-level, so a floor manager does not keep it either: an owner who is
 *    someone the group names reads "A team member" (the action itself stays when nothing else names anyone);
 *  - a save by such a role never wipes what it was not given (mergeState): held outcomes, notes, attendees and
 *    events stay as stored, whatever was sent;
 *  - the plain words that stand in for what was held ("A team member", the note's line) are for reading only. Sent
 *    back by such a role they are never stored: an owner sent as "A team member" leaves the named owner in place
 *    (standIn), a follow-up line built from it gets the name back before the agenda is frozen (ownersBack), and
 *    the note's line typed anywhere else is not kept.
 * Deriving the room is needed only to tell a one-person finding that names nobody; it runs once per call, and
 * only when something carries a finding id.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
/** How an owner the group names is said to a role that is not given people. */
export const OWNER_SAYS = 'A team member';
/** What stands in for a note held back from the reader, so they know one is there and that it is kept. */
export const NOTE_SAYS = 'A manager wrote a note here that your role is not shown. It is kept.';
/**
 * What stands in for a decision's reason held back from the reader. A deferral needs a reason before the meeting
 * can be finished (lib/data/page/meeting.js finalizeProblems), so the reader is given this line where the stored
 * reason is; mergeState swaps the stored one back and never stores the line. Short enough to read whole in the
 * page's one-line reason box at phone width.
 */
export const REASON_SAYS = 'A manager’s reason, kept but not shown';
const HELD_ITEM = { icon: 'Lock', title: 'An item for managers', body: 'This item is about one person, so your role is not shown it. A manager sees it in full, and what was decided on it is kept.' };

export type MeetingReader = { says: (value: unknown) => boolean; one: (findingId: unknown) => boolean; cand: (findingId: unknown) => Any | null; room: Any | null };

/**
 * The reader's view of one room's people, or null for a role that is given them (nothing is shaped).
 * `findingIds`: every finding id on what is about to be shaped. `given.seen`: the role's own derived room, when
 * the caller has it (Sous).
 */
export async function meetingReader(db: Db, v: Pick<Viewer, 'orgId' | 'role'>, roomId: string, findingIds: Iterable<unknown> = [], given: { seen?: Any } = {}): Promise<MeetingReader | null> {
  if (can(v.role, 'staff.names')) return null;
  const full = await loadDataset(db, v.orgId);
  const people = full?.ds.rooms[roomId] ? (groupPeople(full.ds) as string[] | null) : null;
  const ids = [...new Set([...findingIds].filter((x): x is string => typeof x === 'string' && !!x))];
  let seenD: Any = given.seen ?? null;
  let stored: Set<string> | null = null;
  if (people && ids.length) {
    if (!seenD) {
      const seen = await loadDataset(db, v.orgId, null, v.role);
      seenD = seen?.ds.rooms[roomId] ? deriveRoom(seen.ds, roomId) : null;
    }
    const mine = new Set<string>(((seenD?.candidates ?? []) as { id: string }[]).map((c) => c.id));
    if (!seenD || ids.some((id) => !mine.has(id))) stored = new Set<string>((deriveRoom(full!.ds, roomId).candidates as { id: string }[]).map((c) => c.id));
  }
  const cand = (id: unknown) => (typeof id === 'string' && seenD ? ((seenD.candidates as Any[]).find((c) => c.id === id) ?? null) : null);
  return {
    says: (value) => wordsAbout(value, people),
    // With no names to read, nothing can be told: held. Otherwise: the room as stored builds it and the reduced room does not.
    one: (id) => typeof id === 'string' && !!id && (!people || (!cand(id) && !!stored?.has(id))),
    cand, room: seenD?.room ?? null,
  };
}

/** The finding an agenda item or a decision is about, from its id (`dec:<finding>`, `blocked:<finding>`). */
const findingOf = (itemId: unknown) => (typeof itemId === 'string' && /^(dec|blocked):/.test(itemId) ? itemId.slice(itemId.indexOf(':') + 1) : null);
const signal = (key: unknown) => typeof key === 'string' && /^(issue:)?signal:/.test(key);
type ActionRow = { id?: string; title?: string | null; owner?: string | null; doneWhen?: string | null; approval?: string | null; reason?: string | null; sourceKey?: string | null; findingId?: string | null };

/** A meeting action as the reader is given it: null when it is about one person, its owner said plainly when they are someone the group names. */
export function seenAction<T extends ActionRow>(a: T, r: MeetingReader | null): T | null {
  if (!r) return a;
  if (signal(a.sourceKey) || r.one(a.findingId) || r.one(findingOf(String(a.sourceKey ?? '').replace(/^finding:/, 'dec:'))) || r.says([a.title, a.doneWhen, a.approval, a.reason])) return null;
  return a.owner && r.says([a.owner]) ? { ...a, owner: OWNER_SAYS } : a;
}

/** Is this owner, as a reduced role sent it, only the stand-in it was handed for the stored owner? Then the stored owner stands. */
const standIn = (sent: unknown, was: string | null | undefined, r: MeetingReader | null) => !!r && sent === OWNER_SAYS && !!was && was !== OWNER_SAYS && r.says([was]);

/**
 * An agenda built in the browser of a role that is not given people says a follow-up's owner as it was handed to
 * them ("A team member · due …"). The agenda is frozen for everyone, so the owner's name goes back in before it
 * is stored; the same role reads it shaped again (seenItem).
 */
async function ownersBack<T extends { items: { follow?: string; body: string }[] }>(db: Db, v: Who, roomId: string, agenda: T, r: MeetingReader | null, now: Date): Promise<T> {
  if (!r || !agenda.items.some((x) => x.follow && x.body.startsWith(`${OWNER_SAYS} · `))) return agenda;
  const rows = new Map((await listActions(db, v.orgId, roomId, now)).map((a) => [a.id, a]));
  return { ...agenda, items: agenda.items.map((x) => {
    const owner = x.follow ? rows.get(x.follow)?.owner : null;
    return x.follow && x.body.startsWith(`${OWNER_SAYS} · `) && standIn(OWNER_SAYS, owner, r) ? { ...x, body: `${owner}${x.body.slice(OWNER_SAYS.length)}`.slice(0, ML.body) } : x;
  }) };
}

/**
 * The room's usual attendees (`meeting.schedule`) that this reader is not shown (server/actions.ts HELD_KEYS). The
 * page starts a meeting with the list it was given, so they are put back first: the meeting counts them as usual.
 */
async function usualHeld(db: Db, orgId: string, roomId: string, r: MeetingReader | null): Promise<string[]> {
  if (!r) return [];
  const [slot] = await db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, 'meeting.schedule'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  const usual = (slot?.value as { attendees?: unknown } | null)?.attendees;
  return (Array.isArray(usual) ? usual : []).filter((a): a is string => typeof a === 'string' && r.says([a]));
}

/** One agenda item for the reader: as stored, in the reduced room's words, or the placeholder. */
function seenItem(item: Any, r: MeetingReader, heldActions: Set<string>, rows: Map<string, ActionRow>): { item: Any; held: boolean } {
  const fid = item.findingId ?? item.action?.findingId ?? findingOf(item.id);
  const about = signal(item.id) || signal(item.action?.sourceKey) || r.one(fid) || (item.follow && heldActions.has(item.follow));
  // The words a person reads, never the ids (a uuid can spell a short name).
  const words = (x: Any) => [x.title, x.body, x.figures, x.risks, x.action?.title, x.action?.doneWhen, x.action?.approval];
  if (!about && !r.says(words(item))) return { item, held: false };
  // A follow-up on an action the reader is given: only its owner is someone the group names, so the owner is said plainly.
  const row = !about && item.follow ? rows.get(item.follow) : null;
  if (row?.owner && r.says([row.owner]) && String(item.body ?? '').startsWith(`${row.owner} · `)) {
    const said = { ...item, body: `${OWNER_SAYS}${String(item.body).slice(String(row.owner).length)}` };
    if (!r.says(words(said))) return { item: said, held: false };
  }
  const c = about ? null : r.cand(fid);
  if (c && (item.id === `dec:${c.id}` || item.id === `blocked:${c.id}`)) {
    const blocked = item.id.startsWith('blocked:');
    const said = { ...item, title: blocked ? `Blocked: ${c.title}` : c.title, body: blocked ? (findingBlocked(c, r.room ?? {}) ?? '') : (c.why || ''), ...(item.action ? { action: { ...item.action, title: blocked ? `Unblock: ${c.title}` : c.title } } : {}) };
    if (!r.says(words(said))) return { item: said, held: false };
  }
  return { item: { id: item.id, seg: item.seg, mins: item.mins, ...HELD_ITEM, figures: [], risks: [], recommend: 'discussed', options: ['discussed'], held: true }, held: true };
}

type State = z.infer<typeof stateSchema>;
type Hold = { items: Set<string>; outcomes: Set<string>; notes: Set<string>; attendees: string[]; events: Map<string, State['events'][number]> };
const eventKey = (e: { at: string; item: string; status: string }) => `${e.at}|${e.item}|${e.status}`;

/** A live meeting's agenda and state for the reader, and what was held back from them (for mergeState). */
function seenLive(agendaIn: unknown, stateIn: unknown, r: MeetingReader, heldActions: Set<string>, rows: ActionRow[]) {
  const agenda = (agendaIn ?? {}) as Any;
  const st = (stateIn ?? {}) as State;
  const hold: Hold = { items: new Set(), outcomes: new Set(), notes: new Set(), attendees: [], events: new Map() };
  const byId = new Map(rows.filter((a) => a.id).map((a) => [a.id!, a]));
  const items = ((agenda.items ?? []) as Any[]).map((x) => { const s = seenItem(x, r, heldActions, byId); if (s.held) hold.items.add(x.id); return s.item; });
  const outcomes: Record<string, unknown> = {};
  for (const [id, o] of Object.entries(st.outcomes ?? {})) {
    if (hold.items.has(id)) continue;
    // A decision whose own words name someone keeps its status; the words stay with the managers.
    if (r.says([o.reason, o.action])) { hold.outcomes.add(id); outcomes[id] = { status: o.status, ...(String(o.reason ?? '').trim() ? { reason: REASON_SAYS } : {}), at: o.at }; } else outcomes[id] = o;
  }
  const notes: Record<string, string> = {};
  for (const [id, n] of Object.entries(st.notes ?? {})) {
    if (!String(n ?? '').trim()) { notes[id] = n; continue; }
    if (hold.items.has(id) || r.says([n])) { hold.notes.add(id); notes[id] = NOTE_SAYS; } else notes[id] = n;
  }
  hold.attendees = (st.attendees ?? []).filter((a) => r.says([a]));
  const events = (st.events ?? []).flatMap((e) => {
    if (hold.items.has(e.item)) { hold.events.set(eventKey(e), e); return []; }
    if (!e.reason || !r.says([e.reason])) return [e];
    hold.events.set(eventKey(e), e);
    const { reason: _reason, ...rest } = e;
    void _reason;
    return [rest];
  });
  return { agenda: { ...agenda, items }, state: { ...st, outcomes, notes, attendees: (st.attendees ?? []).filter((a) => !hold.attendees.includes(a)), events }, hold };
}

/**
 * The state as it is stored when a role that was given the meeting without some of it saves: what was held back
 * stays, whatever was sent. A decision on a held item, and a held note, stand as stored. A decision shown by its
 * status alone (with REASON_SAYS where it has a reason) keeps its stored words while the status is unchanged; a new
 * status is the person's own decision, and the line that stood in for the reason does not ride along with it, there
 * or in the event log. Attendees and events held back are put back; everything else is what was sent. Pure.
 */
export function mergeState(stored: State, sent: State, hold: Hold): State {
  const outcomes: State['outcomes'] = {};
  const own = <T extends { reason?: string }>(x: T): T => { if (x.reason !== REASON_SAYS) return x; const { reason: _standIn, ...rest } = x; void _standIn; return rest as T; };
  for (const [id, o] of Object.entries(sent.outcomes)) if (!hold.items.has(id)) outcomes[id] = own(o);
  for (const id of hold.items) if (stored.outcomes?.[id]) outcomes[id] = stored.outcomes[id]!;
  for (const id of hold.outcomes) if (outcomes[id] && stored.outcomes?.[id] && outcomes[id]!.status === stored.outcomes[id]!.status) outcomes[id] = stored.outcomes[id]!;
  const notes: State['notes'] = {};
  // The line that stands in for a held note is never a note of its own: sent on another item, what is stored there stays.
  for (const [id, n] of Object.entries(sent.notes)) if (!hold.notes.has(id)) { if (n !== NOTE_SAYS) notes[id] = n; else if (stored.notes?.[id]) notes[id] = stored.notes[id]!; }
  for (const id of hold.notes) notes[id] = stored.notes[id]!;
  const attendees = [...hold.attendees, ...sent.attendees.filter((a) => !hold.attendees.includes(a))].slice(0, ML.attendees);
  const back = new Set<string>();
  const mine = sent.events.filter((e) => !hold.items.has(e.item)).map((e) => { const k = eventKey(e); const was = hold.events.get(k); if (was) back.add(k); return was ?? own(e); });
  const rest = [...hold.events].filter(([k]) => !back.has(k)).map(([, e]) => e);
  const events = [...rest, ...mine].map((e, i) => ({ e, i })).sort((a, b) => a.e.at.localeCompare(b.e.at) || a.i - b.i).map((x) => x.e).slice(-ML.events);
  return { ...sent, outcomes, notes, attendees, events };
}

/** A finished meeting's record for the reader: every list without its entries about one person. */
function seenRecord<T extends Record<string, unknown>>(rec: T, r: MeetingReader | null, heldActions: Set<string> = new Set()): T {
  if (!r) return rec;
  const list = (k: string) => (Array.isArray(rec[k]) ? (rec[k] as Any[]) : null);
  const about = (itemId: unknown) => signal(itemId) || r.one(findingOf(itemId)) || (typeof itemId === 'string' && itemId.startsWith('follow:') && heldActions.has(itemId.slice(7)));
  const out: Record<string, unknown> = { ...rec };
  const keep = (k: string, held: (x: Any) => boolean) => { const l = list(k); if (l) out[k] = l.filter((x) => !held(x)); };
  keep('attendees', (x) => r.says([x]));
  keep('observations', (x) => r.says([x]));
  keep('decisions', (x) => about(x?.item) || r.says([x?.title, x?.reason]));
  keep('deferred', (x) => r.says(x));
  keep('evidence', (x) => r.says(x));
  keep('notes', (x) => about(x?.item) || r.says([x?.title, x?.note]));
  keep('log', (x) => r.says([x]));
  const acts = list('actions');
  if (acts) out.actions = acts.flatMap((a) => { const s = seenAction(a as ActionRow, r); return s ? [s] : []; });
  return out as T;
}

/** The finding ids on a session, its record and the room's actions: what a reader may need the room derived for. */
const findingIdsOf = (agenda: unknown, records: unknown[], acts: ActionRow[]) => [
  ...(((agenda as Any)?.items ?? []) as Any[]).flatMap((x) => [x.findingId, x.action?.findingId, findingOf(x.id)]),
  ...records.flatMap((rec) => [...(((rec as Any)?.actions ?? []) as Any[]).map((a) => a?.findingId), ...(((rec as Any)?.decisions ?? []) as Any[]).map((x) => findingOf(x?.item)), ...(((rec as Any)?.notes ?? []) as Any[]).map((x) => findingOf(x?.item))]),
  ...acts.flatMap((a) => [a.findingId, typeof a.sourceKey === 'string' && a.sourceKey.startsWith('finding:') ? a.sourceKey.slice(8) : null]),
];

/* ------------------------------------------------------------------ reading */
function shapeSession(s: typeof meetingSessions.$inferSelect, editor: string | null, v: Who, now: Date, seen: { agenda: unknown; state: unknown } | null = null) {
  return {
    id: s.id, roomId: s.roomId, week: s.week, status: s.status, version: s.version, agenda: withoutRead(seen ? seen.agenda : s.agenda), state: seen ? seen.state : s.state,
    startedAt: s.startedAt.toISOString(), editor, editorIsMe: !s.editorId || s.editorId === v.userId,
    lockedUntil: s.lockedUntil?.toISOString() ?? null, canEdit: mayEdit(s, v, now).ok && can(v.role, 'room.write'), canTakeOver: can(v.role, 'group.manage'),
  };
}

/** Everything the page needs for one room: the live meeting, the record, and the actions, as the reader's role is given them. */
export async function loadMeeting(db: Db, v: Who, roomId: unknown, now = new Date()) {
  const room = await roomFor(db, v, roomId);
  const [live] = await db.select().from(meetingSessions).where(and(eq(meetingSessions.orgId, v.orgId), eq(meetingSessions.roomId, room.id), eq(meetingSessions.status, 'live')));
  const past = await db.select({ id: meetingSessions.id, record: meetingSessions.record, endedAt: meetingSessions.endedAt, by: users.name, anon: users.isAnonymous })
    .from(meetingSessions).leftJoin(users, eq(users.id, meetingSessions.startedBy))
    .where(and(eq(meetingSessions.orgId, v.orgId), eq(meetingSessions.roomId, room.id), eq(meetingSessions.status, 'finalized')))
    .orderBy(desc(meetingSessions.endedAt)).limit(ML.history);
  const stored = [
    ...past.filter((p) => p.record).map((p) => ({ id: p.id, by: p.anon ? null : (p.by ?? null), ...(p.record as object) })),
    ...(await legacyHistory(db, v.orgId, room.id)),
  ].slice(0, ML.history) as unknown as { id: string; at: string }[];
  const rows = await listActions(db, v.orgId, room.id, now);
  const r = await meetingReader(db, v, room.id, findingIdsOf(live?.agenda, stored, rows));
  const { acts, held } = seenActions(rows, r);
  const history = stored.map((rec) => seenRecord(rec, r, held));
  return {
    live: live ? shapeSession(live, await nameOf(db, live.editorId), v, now, r ? seenLive(live.agenda, live.state, r, held, rows) : null) : null, history, actions: acts,
    /* Whether email goes out at all (server/notify.ts delivers the outbox only with both set): the page says plainly when it does not. */
    mail: !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM),
  };
}

/** The room's actions as the reader is given them, and the ids of the ones held back. */
function seenActions<T extends ActionRow>(rows: T[], r: MeetingReader | null) {
  const held = new Set<string>();
  const acts = rows.flatMap((a) => { const s = seenAction(a, r); if (!s && a.id) held.add(a.id); return s ? [s] : []; });
  return { acts, held };
}

/** What a live session holds back from this reader, for a save: null for a role that is given people. */
async function holdFor(db: Db, v: Who, s: typeof meetingSessions.$inferSelect, now: Date): Promise<Hold | null> {
  if (can(v.role, 'staff.names')) return null;
  const rows = await listActions(db, v.orgId, s.roomId, now);
  const r = (await meetingReader(db, v, s.roomId, findingIdsOf(s.agenda, [], rows)))!;
  return seenLive(s.agenda, s.state, r, seenActions(rows, r).held, rows).hold;
}

/** Meetings saved before sessions existed: the `meeting` action entries, back to the last clear. */
async function legacyHistory(db: Db, orgId: string, roomId: string) {
  const rows = await db.select({ id: actions.id, at: actions.at, value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, 'meeting'))).orderBy(desc(actions.at)).limit(60);
  const out = [];
  for (const r of rows) {
    if (r.value === null) break;
    const p = legacyMeeting.safeParse(r.value);
    if (p.success) out.push({ id: r.id, by: null, at: p.data.at, log: p.data.log, legacy: true });
  }
  return out;
}

async function listActions(db: Db, orgId: string, roomId: string, now: Date) {
  const since = new Date(now.getTime() - 30 * 864e5);
  const rows = await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.roomId, roomId),
    or(inArray(meetingActions.status, ['open', 'deferred']), gte(meetingActions.updatedAt, since)))).orderBy(meetingActions.due, meetingActions.createdAt).limit(200);
  return rows.map(actionOut);
}
/** A meeting action as it is listed: never its stored history (which says names), and with the version a change to it sends back. */
const actionOut = (a: typeof meetingActions.$inferSelect) => ({ id: a.id, roomId: a.roomId, meetingId: a.meetingId, sourceKey: a.sourceKey, findingId: a.findingId, title: a.title, owner: a.owner, due: a.due, priority: a.priority, doneWhen: a.doneWhen, approval: a.approval, status: a.status, reason: a.reason, closedAt: a.closedAt?.toISOString() ?? null, updatedAt: a.updatedAt.toISOString(), version: a.version });

/**
 * One meeting action's history for a person who may see the action: who changed what, when, from what to what,
 * oldest first (server/task-events.ts). An action held back from the reader's role (about one person: seenAction)
 * is "no such action", as it is when they try to change it. Without `staff.names` an owner the group's data names
 * reads "A team member", and the action's earlier words are said to have changed but not shown.
 */
export async function actionHistory(db: Db, v: Who, id: unknown) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new InputError('no such action');
  const [cur] = await db.select().from(meetingActions).where(and(eq(meetingActions.id, id), eq(meetingActions.orgId, v.orgId)));
  if (!cur) throw new InputError('no such action');
  await roomFor(db, v, cur.roomId);
  const r = await meetingReader(db, v, cur.roomId, [cur.findingId, cur.sourceKey.startsWith('finding:') ? cur.sourceKey.slice(8) : null]);
  const mine = seenAction(actionOut(cur), r);
  if (!mine) throw new InputError('no such action');
  return { id: cur.id, version: cur.version, status: cur.status, owner: mine.owner || null, due: cur.dueOn ?? cur.due, history: await historyOf(db, v.orgId, { meetingActionId: cur.id }, { name: (n) => (r?.says([n]) ? OWNER_SAYS : n), evidence: !r }) };
}

/* ------------------------------------------------------------------ what the meeting read of the room's actions
 * Founder, 2026-12-04: a save made on an older version is refused and the person asked to reload; never merged,
 * never last save wins. A meeting is a long save: it is started on the actions as they stood, and finalizing it
 * writes to them (a follow-up closed or handed on, a live action for a finding updated). So the meeting keeps the
 * version of each action as it read it, and finalizing refuses to write to one that someone has changed since.
 *
 * Kept with the frozen agenda under `actionsRead`, the server's own note: never taken from a request (the agenda
 * schema drops it) and never handed to a page (`withoutRead`). No schema change. A meeting started before this
 * has none and finishes as it did.
 *  - `at`: action id -> its version when the meeting started.
 *  - `told`: action id -> what a refused finalize told the person: the action's version then, the agenda item,
 *    and the decision that was refused. Deciding that item again (any decision other than the refused one) is the
 *    person's change made again on what they were shown, so the told version becomes the one read. Sending the
 *    same decision again is refused again.
 * Every change from the list counts. One kind of step does not: a hand-over clearing the owner because that
 * person lost the room (server/handover.ts), which nobody typed into this action and which finalizing already
 * carries (`lostAccess`): a meeting open while someone is removed still finishes, as it did. An action the meeting
 * did not read at all (not live and not on the list when it started) and now would write to has changed since too.
 */
type Told = { version: number; item: string; outcome: unknown };
type ActionsRead = { at: Record<string, number>; told: Record<string, Told> };
const readOf = (agenda: unknown): ActionsRead | null => {
  const r = (agenda as { actionsRead?: Partial<ActionsRead> } | null)?.actionsRead;
  return r && typeof r === 'object' && r.at && typeof r.at === 'object' ? { at: r.at, told: r.told && typeof r.told === 'object' ? r.told : {} } : null;
};
const withoutRead = (agenda: unknown) => {
  if (!agenda || typeof agenda !== 'object' || !('actionsRead' in agenda)) return agenda;
  const { actionsRead: _server, ...rest } = agenda as Record<string, unknown>;
  void _server;
  return rest;
};
/** The versions of the room's actions a meeting starting now reads: every live one, and those changed in the days the list shows. */
async function versionsRead(db: Db, orgId: string, roomId: string, now: Date): Promise<Record<string, number>> {
  const since = new Date(now.getTime() - 30 * 864e5);
  const rows = await db.select({ id: meetingActions.id, version: meetingActions.version }).from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.roomId, roomId),
    or(inArray(meetingActions.status, ['open', 'deferred']), gte(meetingActions.updatedAt, since))));
  return Object.fromEntries(rows.map((r) => [r.id, r.version]));
}
/** What was read, once the decisions in `state` are counted: an item decided again after its refusal reads the action as the person was told it. */
function readAfter(read: ActionsRead, state: State): { read: ActionsRead; moved: boolean } {
  const at = { ...read.at };
  const told = { ...read.told };
  let moved = false;
  for (const [id, t] of Object.entries(read.told)) {
    const o = state.outcomes[t.item];
    if (!o || sameValue(o, t.outcome)) continue;
    at[id] = t.version;
    delete told[id];
    moved = true;
  }
  return { read: { at, told }, moved };
}

/* ------------------------------------------------------------------ the meeting */
/** Start this week's meeting, or pick up the one already running (nothing is duplicated by starting twice). */
export async function startMeeting(db: Db, v: Who, body: { roomId?: unknown; agenda?: unknown; attendees?: unknown }, now = new Date()) {
  mayWrite(v);
  const room = await roomFor(db, v, body.roomId);
  const sentAgenda = parse(agendaSchema, body.agenda, 'agenda');
  if (sentAgenda.roomId !== room.id) throw new InputError('the agenda is for another room');
  const r = await meetingReader(db, v, room.id);
  const agenda = await ownersBack(db, v, room.id, sentAgenda, r, now);
  const sentAttendees = parse(z.array(text(ML.owner).min(1)).max(ML.attendees), body.attendees ?? [], 'attendees');
  const usual = await usualHeld(db, v.orgId, room.id, r);
  const attendees = [...usual, ...sentAttendees.filter((a) => !usual.includes(a))].slice(0, ML.attendees);
  const state = { i: 0, itemAt: now.toISOString(), outcomes: {}, notes: {}, attendees, events: [] };
  // The actions as this meeting reads them (see "what the meeting read" above).
  const actionsRead: ActionsRead = { at: await versionsRead(db, v.orgId, room.id, now), told: {} };
  const [row] = await db.insert(meetingSessions).values({
    orgId: v.orgId, roomId: room.id, week: weekOf(now), agendaVersion: agenda.version, dataThrough: agenda.dataThrough, agenda: { ...agenda, actionsRead }, state,
    editorId: v.userId, lockedUntil: new Date(now.getTime() + LEASE_MS), startedBy: v.userId, startedAt: now,
  }).onConflictDoNothing().returning();
  if (row) await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'meeting.started', detail: { roomId: room.id, meetingId: row.id, items: agenda.items.length } });
  return loadMeeting(db, v, room.id, now);
}

/** Save progress. Version-checked, so two people can't overwrite each other. */
export async function saveMeeting(db: Db, v: Who, body: { id?: unknown; version?: unknown; state?: unknown; takeover?: unknown }, now = new Date()) {
  mayWrite(v);
  const s = await sessionFor(db, v, body.id);
  const takeover = body.takeover === true;
  const may = mayEdit(s, v, now, takeover);
  if (!may.ok) throw new ConflictError(may.why!, { editor: await nameOf(db, s.editorId) });
  const sent = body.state === undefined ? null : parse(stateSchema, body.state, 'meeting');
  if (body.version !== s.version && !(takeover && body.state === undefined)) throw new ConflictError('This meeting changed somewhere else. Reload to see the latest.');
  // A role that was given the meeting without some of it saves around what was held back (mergeState). A save with no state only keeps the lease.
  const hold = sent ? await holdFor(db, v, s, now) : null;
  const state = !sent ? s.state : hold ? mergeState(s.state as State, sent, hold) : sent;
  // An item decided again after a refused finish: the action is read as the person was told it.
  const was = sent ? readOf(s.agenda) : null;
  const reread = was ? readAfter(was, state as State) : null;
  const [row] = await db.update(meetingSessions)
    .set({ state, ...(reread?.moved ? { agenda: { ...(s.agenda as object), actionsRead: reread.read } } : {}), version: s.version + 1, editorId: v.userId, lockedUntil: new Date(now.getTime() + LEASE_MS), updatedAt: now })
    .where(and(eq(meetingSessions.id, s.id), eq(meetingSessions.version, s.version), eq(meetingSessions.status, 'live'))).returning();
  if (!row) throw new ConflictError('This meeting changed somewhere else. Reload to see the latest.');
  if (s.editorId && s.editorId !== v.userId) await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'meeting.taken_over', detail: { meetingId: s.id, roomId: s.roomId, from: s.editorId } });
  return { version: row.version, lockedUntil: row.lockedUntil?.toISOString() ?? null };
}

export async function discardMeeting(db: Db, v: Who, body: { id?: unknown }, now = new Date()) {
  mayWrite(v);
  const s = await sessionFor(db, v, body.id);
  const may = mayEdit(s, v, now, true);
  if (!may.ok) throw new ConflictError(may.why!);
  await db.update(meetingSessions).set({ status: 'discarded', endedAt: now, editorId: null, updatedAt: now }).where(and(eq(meetingSessions.id, s.id), eq(meetingSessions.status, 'live')));
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'meeting.discarded', detail: { meetingId: s.id, roomId: s.roomId } });
  return loadMeeting(db, v, s.roomId, now);
}

/** What a person finishing a meeting is told when an action it would write to was changed meanwhile. A title is said only as their role is given it. */
const staleInMeeting = (title: string | null | undefined) => `${title ? `“${title}”` : 'An earlier action'} was changed by someone else while this meeting was open, so the meeting was not finished and nothing was saved over their change. Reload to see it, decide that item again, then finish.`;

type History = { at: string; by: string; event: string; detail?: string }[];
type Upsert = { sourceKey: string; findingId?: string; title: string; owner: string; due: string; priority: string; doneWhen: string; approval: string; status: 'open' | 'deferred'; reason?: string };
type Finalized = { record: Record<string, unknown>; upserts: Upsert[]; updates: { id: string; status?: 'done' | 'cancelled'; owner?: string; due?: string }[]; dismiss: Record<string, string> };
const event = (h: unknown, e: History[number]) => [...((h as History) ?? []), e].slice(-50);

/** Finalize: the record, the actions (created or updated by source, never duplicated), last week's actions updated, findings held or dismissed. */
export async function finalizeMeeting(db: Db, v: Who, body: { id?: unknown; version?: unknown; state?: unknown }, now = new Date()) {
  mayWrite(v);
  const s = await sessionFor(db, v, body.id);
  const may = mayEdit(s, v, now);
  if (!may.ok) throw new ConflictError(may.why!);
  if (body.version !== s.version) throw new ConflictError('This meeting changed somewhere else. Reload to see the latest.');
  const hold = body.state === undefined || body.state === null ? null : await holdFor(db, v, s, now);
  const sentState = parse(stateSchema, body.state ?? s.state, 'meeting');
  // The record is written from the meeting as stored: what a role was not given is still decided, noted and assigned as the managers left it.
  const state = hold ? mergeState(parse(stateSchema, s.state, 'meeting'), sentState, hold) : sentState;
  const agenda = parse(agendaSchema, s.agenda, 'agenda');
  const room = await roomFor(db, v, s.roomId);
  const by = (await nameOf(db, v.userId)) ?? 'Someone';
  const { record, upserts, updates, dismiss } = (finalizePure as unknown as (a: unknown, st: unknown, o: object) => Finalized)(agenda, state, { now, startedAt: s.startedAt.toISOString(), roomName: room.name, defaultOwner: can(v.role, 'group.manage') ? 'Owner' : by });
  const at = now.toISOString();
  // A follow-up handed on with the owner as this role was given it ("A team member") keeps its named owner.
  const plain = !can(v.role, 'staff.names') && updates.some((u) => u.owner === OWNER_SAYS) ? await meetingReader(db, v, room.id) : null;
  // What this meeting read of the room's actions (null: started before that was kept, and finished as it was then).
  const stored = readOf(s.agenda);
  const read = stored ? readAfter(stored, state).read : null;
  const itemOf = (u: { id?: string; sourceKey?: string }) => agenda.items.find((x) => (u.id ? x.follow === u.id : x.action?.sourceKey === u.sourceKey))?.id ?? '';
  let refused: { id: string; told: Told } | null = null;
  const run = () => db.transaction(async (tx) => {
    /**
     * Before the meeting writes to an action: has someone changed it since the meeting read it? Then the whole
     * finalize is refused, with the 409 a stale saved decision gets and the action as this role is given it, and
     * the transaction undoes the claim on the meeting: nothing of it is written. Called under the room's
     * meeting-actions lock, so the row cannot move between this and the write.
     */
    const unchanged = async (cur: typeof meetingActions.$inferSelect, item: string) => {
      if (!read) return;
      const seen = read.at[cur.id] ?? 0;
      if (cur.version <= seen) return;
      // A hand-over's own write (the owner cleared when a person lost the room) is not a person's save of this
      // action, and what it left is carried below (`lostAccess`, `gone`): only if every step since was one, go on.
      const since = await tx.select({ version: taskEvents.version, event: taskEvents.event, to: taskEvents.to }).from(taskEvents).where(and(eq(taskEvents.meetingActionId, cur.id), gt(taskEvents.version, seen)));
      const handed = new Set(since.filter(ownerCleared).map((e) => e.version));
      if (handed.size === cur.version - seen && [...handed].every((n) => n > seen && n <= cur.version)) return;
      const r = await meetingReader(tx as unknown as Db, v, room.id, [cur.findingId, cur.sourceKey.startsWith('finding:') ? cur.sourceKey.slice(8) : null]);
      const mine = seenAction(actionOut(cur), r);
      refused = { id: cur.id, told: { version: cur.version, item, outcome: state.outcomes[item] ?? null } };
      throw new StaleError(staleInMeeting(mine?.title), { reason: 'stale_version', key: `meeting-action:${cur.id}`, currentVersion: cur.version, expectedVersion: seen, current: { id: String(cur.version), value: mine } });
    };
    const [claimed] = await tx.update(meetingSessions).set({ status: 'finalized', state, record, endedAt: now, version: s.version + 1, editorId: null, lockedUntil: null, updatedAt: now })
      .where(and(eq(meetingSessions.id, s.id), eq(meetingSessions.version, s.version), eq(meetingSessions.status, 'live'))).returning({ id: meetingSessions.id });
    if (!claimed) throw new ConflictError('This meeting changed somewhere else. Reload to see the latest.');
    // The room's actions are read and written under their lock (server/action-lock.ts, with the order of locks): after
    // the meeting is claimed, before any action's row and before the findings key. What is read below is what a
    // hand-over (server/handover.ts) or a change from the list left, so its history line is added to, not replaced.
    await lockMeetingActions(tx as unknown as Db, v.orgId, room.id);
    // Someone who lost this room while the meeting was live is still named in its state (the hand-over cleared what
    // was stored then, server/handover.ts): an open action is not written with them as its owner. It is written with
    // no owner and the hand-over's reason, who it was stays in its history, and the managers are told the same way.
    const lost = await lostAccess(tx as unknown as Db, v.orgId, room.id, s.startedAt);
    const cleared = new Map<string, { userId: string; name: string; n: number }>();
    const gone = (owner: unknown, status: unknown) => {
      const p = status === 'open' && typeof owner === 'string' ? lost.get(owner.trim().toLowerCase()) : undefined;
      if (p) cleared.set(p.userId, { ...p, n: (cleared.get(p.userId)?.n ?? 0) + 1 });
      return p ? { at, by: 'Coversight', event: 'owner cleared: no longer has access', detail: (owner as string).trim() } : null;
    };
    for (const u of upserts) {
      const [cur] = await tx.select().from(meetingActions).where(and(eq(meetingActions.orgId, v.orgId), eq(meetingActions.roomId, room.id), eq(meetingActions.sourceKey, u.sourceKey), inArray(meetingActions.status, ['open', 'deferred'])));
      const left = gone(u.owner, u.status);
      if (cur) await unchanged(cur, itemOf({ sourceKey: u.sourceKey }));
      const fields = { title: u.title, owner: left ? '' : u.owner, due: u.due, priority: u.priority, doneWhen: u.doneWhen, approval: u.approval, status: u.status, reason: left ? UNOWNED_WHY : u.reason ?? null, findingId: u.findingId ?? null, meetingId: s.id, updatedAt: now };
      const said = (history: History) => (left ? event(history, left) : history);
      // Written through moveAction and addAction (server/task-events.ts): the version, the history table and the finding's tasks move with the row.
      if (cur) await moveAction(tx as unknown as Db, cur, { ...fields, history: said(event(cur.history, { at, by, event: cur.status === u.status ? 'updated in a meeting' : `${u.status === 'deferred' ? 'deferred' : 'reopened'} in a meeting`, detail: u.reason })) }, { userId: v.userId });
      else await addAction(tx as unknown as Db, { ...fields, orgId: v.orgId, roomId: room.id, sourceKey: u.sourceKey, createdBy: v.userId, history: said([{ at, by, event: u.status === 'deferred' ? 'deferred in a meeting' : 'assigned in a meeting', ...(u.reason ? { detail: u.reason } : {}) }]) }, { userId: v.userId });
    }
    for (const u of updates) {
      const [cur] = await tx.select().from(meetingActions).where(and(eq(meetingActions.id, u.id), eq(meetingActions.orgId, v.orgId), eq(meetingActions.roomId, room.id)));
      if (!cur || cur.status !== 'open') continue;
      await unchanged(cur, itemOf({ id: u.id }));
      const closing = u.status === 'done' || u.status === 'cancelled';
      const named = u.owner && !standIn(u.owner, cur.owner, plain);
      // A follow-up handed on to them and left open is the same; one closed in this meeting keeps who did it.
      const left = named && !closing ? gone(u.owner, 'open') : null;
      const history = event(cur.history, { at, by, event: closing ? `${u.status} (confirmed in a meeting)` : 'owner or date changed in a meeting' });
      await moveAction(tx as unknown as Db, cur, {
        ...(u.status ? { status: u.status } : {}), ...(left ? { owner: '', reason: UNOWNED_WHY } : named ? { owner: u.owner, ...(cur.reason === UNOWNED_WHY ? { reason: null } : {}) } : {}), ...(u.due ? { due: u.due } : {}),
        ...(closing ? { closedAt: now } : {}), updatedAt: now,
        history: left ? event(history, left) : history,
      }, { userId: v.userId });
    }
    for (const p of cleared.values()) await tellUnowned(tx as unknown as Db, { orgId: v.orgId, userId: v.userId }, p, { [room.id]: { actions: p.n, plan: 0 } }, now);
    if (Object.keys(dismiss).length) {
      // The room's set-aside findings are added to as they stand when this is written: the key's lock first
      // (server/action-lock.ts, held to the end of this transaction), then the stored value, then a row timed now.
      // It is taken last, after the meeting is claimed, so a save of the key never waits on a meeting it has no part in.
      await lockAction(tx as unknown as Db, v.orgId, room.id, 'findings');
      const cur = await storedAction(tx as unknown as Db, v.orgId, room.id, 'findings');
      const value = { ...((cur?.value as Record<string, string> | null) ?? {}), ...dismiss };
      await writeAction(tx as unknown as Db, { orgId: v.orgId, roomId: room.id, key: 'findings', value, summary: `Weekly meeting: ${Object.keys(dismiss).join(', ')} not for us`.slice(0, 400), userId: v.userId });
    }
    await tx.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'meeting.finalized', detail: { meetingId: s.id, roomId: room.id, actions: upserts.length, updated: updates.length, dismissed: Object.keys(dismiss) } });
  });
  try {
    await run();
  } catch (err) {
    // Refused over a changed action. The transaction is undone; what the person is now told is noted on the meeting
    // (its own statement, after the rollback), so deciding that item again can go through and the same decision
    // sent again cannot. The meeting's version does not move: the page's copy of it is still the current one.
    const hit = refused as { id: string; told: Told } | null;
    if (hit && stored) {
      await db.update(meetingSessions).set({ agenda: { ...(s.agenda as object), actionsRead: { at: stored.at, told: { ...stored.told, [hit.id]: hit.told } } } })
        .where(and(eq(meetingSessions.id, s.id), eq(meetingSessions.version, s.version), eq(meetingSessions.status, 'live')));
    }
    throw err;
  }
  // One action per outcome (server/outcome-task.ts): a finding accepted as it stands is the finding's task on Today,
  // the same one This Week's plan points at. After the meeting is saved, so nothing about a task can undo it.
  const accepted = upserts.flatMap((u) => {
    const item = agenda.items.find((x) => x.action?.sourceKey === u.sourceKey);
    return u.status === 'open' && u.findingId && u.sourceKey === `finding:${u.findingId}` && item && state.outcomes[item.id]?.status === 'accepted' ? [{ findingId: u.findingId, title: u.title }] : [];
  });
  await tasksForOutcomes(db, v, room.id, accepted, 'meeting');
  const after = await loadMeeting(db, v, room.id, now);
  // For a role that is not given people the reply's record is the one their history now holds (shaped), never the stored one.
  const mine = can(v.role, 'staff.names') ? null : (after.history.find((h) => h.id === s.id) as Record<string, unknown> | undefined);
  return { record: { ...(mine ?? record), id: s.id, by }, ...after };
}

/* ------------------------------------------------------------------ actions between meetings */
const actionPatch = z.object({ status: z.enum(['open', 'done', 'cancelled']).optional(), owner: text(ML.owner).min(1).optional(), due: day.optional(), reason: text(ML.reason).optional() });

/** Done, cancelled, reopened, or a new owner or date, from the follow-through list. */
export async function updateAction(outer: Db, v: Who, body: { id?: unknown; patch?: unknown; /** The action's version as the person was shown it. */ version?: unknown }, now = new Date()) {
  mayWrite(v);
  if (typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/.test(body.id)) throw new InputError('action id is required');
  const patch = parse(actionPatch, body.patch, 'action');
  const expected = sentVersion(body.version);
  const [found] = await outer.select({ roomId: meetingActions.roomId }).from(meetingActions).where(and(eq(meetingActions.id, body.id), eq(meetingActions.orgId, v.orgId)));
  if (!found) throw new InputError('no such action');
  await roomFor(outer, v, found.roomId);
  // Read, judged and written as one step under the room's meeting-actions lock (server/action-lock.ts): the action
  // as a meeting or a hand-over left it a moment ago is the one this changes, and its history is added to.
  const { cur, r } = await outer.transaction(async (t) => {
    const db = t as unknown as Db;
    await lockMeetingActions(db, v.orgId, found.roomId);
    const [cur] = await db.select().from(meetingActions).where(and(eq(meetingActions.id, body.id as string), eq(meetingActions.orgId, v.orgId)));
    if (!cur) throw new InputError('no such action');
    // An action held back from the reader's role is not theirs to change: it reads as it does on the list, not there.
    const r = await meetingReader(db, v, cur.roomId, [cur.findingId, cur.sourceKey.startsWith('finding:') ? cur.sourceKey.slice(8) : null]);
    const mine = seenAction(actionOut(cur), r);
    if (!mine) throw new InputError('no such action');
    // The action moved on since they read it: refused as a saved decision is, with the action as their role is given
    // it now (server/task-events.ts). No version sent (a tab from before versions): accepted, and marked.
    refuseStaleVersion(`meeting-action:${cur.id}`, expected, cur.version, mine);
    if (patch.status === 'open' && cur.status !== 'open') {
      const [clash] = await db.select({ id: meetingActions.id }).from(meetingActions).where(and(eq(meetingActions.orgId, v.orgId), eq(meetingActions.roomId, cur.roomId), eq(meetingActions.sourceKey, cur.sourceKey), inArray(meetingActions.status, ['open', 'deferred'])));
      if (clash) throw new ConflictError('There is already a live action for this.');
    }
    const by = (await nameOf(db, v.userId)) ?? 'Someone';
    const closing = patch.status === 'done' || patch.status === 'cancelled';
    // The owner as this role was given it ("A team member"), sent back with the form, is not a new owner: the named one stands.
    const owner = standIn(patch.owner, cur.owner, r) ? undefined : patch.owner;
    const what = patch.status ? (patch.status === 'open' ? 'reopened' : patch.status) : [owner && `owner → ${owner}`, patch.due && `due → ${patch.due}`].filter(Boolean).join(', ');
    // Only the stand-in was sent: nothing changes, so nothing is written.
    if (patch.status || owner || patch.due || patch.reason || !patch.owner) {
      const version = await moveAction(db, cur, {
        ...(patch.status ? { status: patch.status, closedAt: closing ? now : null } : {}), ...(owner ? { owner } : {}), ...(patch.due ? { due: patch.due } : {}),
        // "Its owner no longer has access" (server/handover.ts) stands until a new owner is named.
        ...(owner && cur.reason === UNOWNED_WHY ? { reason: null } : {}),
        updatedAt: now, history: event(cur.history, { at: now.toISOString(), by, event: what || 'updated', ...(patch.reason ? { detail: patch.reason } : {}) }),
      }, { userId: v.userId, unversioned: expected === null });
      await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'meeting.action', detail: { actionId: cur.id, roomId: cur.roomId, change: what, version, ...(expected === null ? { unversioned: true } : {}) } });
      // One state for the work: closed here, the finding's task has followed (moveAction); this week's plan item does
      // too, in this transaction, after the task rows (the lock order in server/action-lock.ts).
      const findingId = cur.sourceKey.startsWith('finding:') ? cur.sourceKey.slice(8) : null;
      if (version != null && closing && cur.status === 'open' && findingId) await planFollows(db, { orgId: v.orgId, roomId: cur.roomId, findingId, to: patch.status === 'done' ? 'done' : 'dropped', userId: v.userId, where: 'in the weekly meeting' });
    }
    return { cur, r };
  });
  const db = outer;
  const rows = await listActions(db, v.orgId, cur.roomId, now);
  return { actions: seenActions(rows, r && (await meetingReader(db, v, cur.roomId, findingIdsOf(null, [], rows)))).acts };
}

/* ------------------------------------------------------------------ reminders (the `meeting` job) */
const TZ = 'America/Los_Angeles';
const localDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const localDow = (d: Date) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(d));

/** Daily: actions due tomorrow or overdue, and the meeting itself on its day. Deduped, so a re-run never repeats one. */
export async function runMeetingReminders(db: Db, orgId: string, now = new Date()) {
  const today = localDay(now);
  const tomorrow = localDay(new Date(now.getTime() + 864e5));
  const due = await db.select().from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.status, 'open'), lte(meetingActions.due, tomorrow)));
  let sent = 0;
  for (const a of due) {
    const overdue = a.due < today;
    const stage = overdue ? `overdue:${weekOf(now)}` : `due:${a.due}`;
    const n = await notify(db, {
      orgId, roomId: a.roomId, kind: 'meeting-action', severity: overdue ? 'warn' : 'info',
      title: `${overdue ? 'Overdue' : a.due === today ? 'Due today' : 'Due tomorrow'}: ${a.title}`,
      body: `Owner: ${a.owner || 'nobody yet'}. Due ${a.due}.${a.doneWhen ? ` Done when: ${a.doneWhen}.` : ''} Agreed in the weekly meeting.`,
      link: '/meeting', dedupe: `meeting-action:${a.id}:${stage}`,
    });
    if (n) sent++;
  }
  const roomRows = await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, orgId));
  const slots = await db.selectDistinctOn([actions.roomId], { roomId: actions.roomId, value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.key, 'meeting.schedule'))).orderBy(actions.roomId, desc(actions.at));
  let meetings = 0;
  for (const r of roomRows) {
    const slot = { ...DEFAULT_SCHEDULE, ...((slots.find((x) => x.roomId === r.id)?.value as object | null) ?? {}) } as typeof DEFAULT_SCHEDULE;
    if (slot.day !== localDow(now)) continue;
    const open = await db.select({ n: sql<number>`count(*)::int` }).from(meetingActions).where(and(eq(meetingActions.orgId, orgId), eq(meetingActions.roomId, r.id), eq(meetingActions.status, 'open')));
    const n = await notify(db, {
      orgId, roomId: r.id, kind: 'meeting-day', title: `Weekly meeting today at ${slot.time}`,
      body: `The agenda is ready in Coversight.${open[0]?.n ? ` ${open[0].n} action${open[0].n === 1 ? '' : 's'} from earlier meetings still open.` : ''}`,
      link: '/meeting', dedupe: `meeting-day:${r.id}:${today}`,
    });
    if (n) meetings++;
  }
  return { reminders: sent, meetings, day: isoDay(now) };
}
