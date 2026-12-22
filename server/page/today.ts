// The Today page on the server. One decision at a time, checked against the
// room's real queue for the day (same rules as the browser:
// lib/data/page/today.js), merged into the latest saved value under a
// per-room lock so two managers acting at once both stick. Approvals and
// prepared changes are the guided tasks themselves (server/tasks.ts), so an
// action approved on Service or Meeting shows as the same action here. Also:
// who did what today, and what changed since the queue was last built.
//
// A card about one person (a server's overtime, with what it is worth) is not built for a role without
// 'staff.names', so a decision on it is not that role's to read, take back or clear. Card ids carry no words, so
// each decided card is marked here, where the room is in hand: about one person when the room as stored builds
// the card and the room without its people does not (`about`, below; lib/data/people.js queueMarks). Such a
// role's page is worked out on the decisions it is given (queueSeen), and saveAction keeps the rest as stored.
import { and, asc, desc, eq, gte, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';

import { deriveRoom } from '../../lib/data/model.js';
import { dataEnd } from '../../lib/data/readers.js';
import { roomNow } from '../../lib/data/room-clock.js';
import { queueMarks, queueSeen, queueUnmarked } from '../../lib/data/people.js';
import { isStaffingCardId, staffingCards } from '../../lib/data/page/staffing.js';
import { applyOp, ASSIGNEES, assigneeLabel, cardState, DECLINE, DEFAULT_TZ, localDay, OPS, queueChanges, queueHistory, queueSummary, queueView, PERSON, todayCards } from '../../lib/data/page/today.js';
import { lockAction, storedAction, writeAction } from '../action-lock';
import { saveAction } from '../actions';
import { covercastFor } from './service';
import { firstDataDay } from '../billing';
import { shadowMonth, utcDay } from '../../lib/data/billing.js';
import type { Db } from '../db/client';
import { actions, memberships, snapshots, tasks, testWindows, users } from '../db/schema';
import { notify } from '../notify';
import { loadDataset } from '../dataset';
import { peopleView } from '../people-view';
import { InputError } from '../org';
import { ROLE_WITH_ARTICLE } from '../../lib/auth/roles.js';
import { AuthError, allRooms, can, roleName, type Viewer } from '../session';

type V = Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>;
type QueueValue = { person?: Record<string, boolean>; done?: Record<string, string>; refused?: Record<string, string>; snoozed?: Record<string, string>; assigned?: Record<string, { to: string; at: string; name?: string; from?: string; ack?: { at: string; by?: string } }>; meta?: Record<string, unknown> };
type Card = { id: string; title: string; [k: string]: unknown };

const roomId = z.string().min(1).max(60);
const body = z.object({
  roomId,
  op: z.enum(OPS as [string, ...string[]]),
  cardId: z.string().min(1).max(120).regex(/^[\w:.\- ]+$/).optional(),
  reason: z.enum(Object.keys(DECLINE) as [string, ...string[]]).optional(),
  to: z.union([z.enum(Object.keys(ASSIGNEES) as [string, ...string[]]), z.string().regex(PERSON)]).optional(),
});

const OP_SUMMARY: Record<string, string> = { assign: 'assigned', ack: 'seen', done: 'done', refuse: 'not for us', snooze: 'snoozed until tomorrow', undo: 'back on the queue', reset: 'today’s cards shown again' };

/** Everything the queue rules need for one room, read on the server. */
async function context(db: Db, v: V, room: string, now: Date) {
  if (v.rooms && !v.rooms.includes(room)) throw new AuthError(403, 'That room is not one of yours.');
  const loaded = await loadDataset(db, v.orgId, v.rooms, v.role);
  if (!loaded?.ds.rooms[room]) throw new InputError(`no room '${room}' in this group`);
  const d = deriveRoom(loaded.ds, room);
  const tz: string = d.room.tz || DEFAULT_TZ;
  const today = localDay(now, tz, d.room.dayStartsAt);
  const latest = async (key: string) => {
    const [r] = await db.select({ value: actions.value }).from(actions)
      .where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, room), eq(actions.key, key))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
    return r?.value ?? null;
  };
  const [raw, dismissed, running, roomTasks, fences] = await Promise.all([
    latest('queue') as Promise<QueueValue | null>,
    latest('findings') as Promise<Record<string, string> | null>,
    db.select({ lever: testWindows.lever }).from(testWindows)
      .where(and(eq(testWindows.orgId, v.orgId), eq(testWindows.roomId, room), inArray(testWindows.status, ['running', 'waiting']))),
    db.select({ approvalId: tasks.approvalId, status: tasks.status, roomId: tasks.roomId, title: tasks.title }).from(tasks)
      .where(and(eq(tasks.orgId, v.orgId), eq(tasks.roomId, room))),
    latest('fences'),
  ]);
  // The pre-shift staffing cards, by the same rules (and the same Covercast read) as the browser and the approval check.
  const r = d.room as { fromToast?: boolean; serviceOwn?: unknown; shifts?: unknown[] };
  const wantsCast = !r.serviceOwn && (r.fromToast || (r.shifts ?? []).length > 0);
  const cc = wantsCast ? await covercastFor(db, v, room, today, now, fetch) : null;
  // The staffing call reads the room's clock, or the sample's moment, as the browser and the approval check do.
  const at = roomNow(d.room, now, tz);
  const staffing = staffingCards(d.room, { today: at.date, nowMin: at.minutes, fences, cc, tasks: roomTasks, entries: loaded.ds.inputs?.[room] ?? {} });
  const noTests = !loaded.org.sample && shadowMonth(await firstDataDay(db, v.orgId), utcDay(now)).status === 'active';
  const built = { today, noTests, testing: running.map((w) => w.lever), dismissed: dismissed ?? {}, tasks: roomTasks };
  const cards: Card[] = todayCards(d, { ...built, staffing });
  const full = can(v.role, 'staff.names');
  /**
   * Which of these card ids are about one person: the room as stored builds the card and the room without its
   * people does not, by the same rules and the same day. A staffing call is the schedule's own card for a
   * service, never one person's. A card the stored room does not build cannot be told apart, so it is held.
   * One more read of the room (two for a role that is not given people); only asked for an id with no mark yet.
   */
  const about = async (ids: string[]): Promise<Record<string, boolean>> => {
    const out: Record<string, boolean> = {};
    const rest = ids.filter((id) => !isStaffingCardId(id));
    for (const id of ids) if (!rest.includes(id)) out[id] = false;
    if (!rest.length) return out;
    const sets = (await peopleView(db, v.orgId, '', full ? { full: loaded } : {})).cards(room, (r) => todayCards(r, built));
    for (const id of rest) out[id] = !sets || !sets.full.has(id) || !sets.seen.has(id);
    return out;
  };
  // Decisions saved before they were marked (or saved whole by a browser) are told apart now, for this read.
  const unmarked = queueUnmarked(raw) as string[];
  const heal = unmarked.length ? await about(unmarked) : null;
  const marked = (heal ? queueMarks(raw, raw, heal) : raw) as QueueValue | null;
  const stored = (full ? marked : queueSeen(marked)) as QueueValue | null;
  return { own: !!(d.room.fromToast || d.room.ownBase), sample: !!loaded.org.sample, tz, today, through: dataEnd(d.room) as string, stored, cards, full, about, heal, marks: marked?.person ?? {} };
}

/**
 * Keep the marks a read just worked out (`heal`) with the room's latest saved queue, so /api/state can tell the
 * decisions apart without running the model. Under the room's lock, on the latest value; a mark already stored
 * stands. The decisions themselves are untouched: no audit line, and nothing new in the day's history.
 */
async function keepMarks(db: Db, orgId: string, room: string, heal: Record<string, boolean>) {
  await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    await lockAction(t, orgId, room, 'queue');
    const cur = await storedAction(t, orgId, room, 'queue');
    const q = cur?.value as QueueValue | null | undefined;
    if (!q || !(queueUnmarked(q) as string[]).some((id) => id in heal)) return;
    await writeAction(t, { orgId, roomId: room, key: 'queue', value: queueMarks(q, q, { ...heal, ...(q.person ?? {}) }), userId: null });
  });
}

/** Who did what on this room's queue since the start of its day, oldest first. */
async function history(db: Db, v: V, room: string, ctx: { today: string; tz: string; own: boolean; cards: Card[]; full: boolean; marks: Record<string, boolean> }, now: Date) {
  // A local day starts at most 14 hours either side of UTC midnight; read a little wide and keep today's.
  const from = new Date(Date.parse(`${ctx.today}T00:00:00Z`) - 15 * 36e5);
  const where = and(eq(actions.orgId, v.orgId), eq(actions.roomId, room), eq(actions.key, 'queue'));
  const rows = (await db.select({ value: actions.value, at: actions.at, userId: actions.userId, name: users.name, anonymous: users.isAnonymous })
    .from(actions).leftJoin(users, eq(users.id, actions.userId))
    .where(and(where, gte(actions.at, from))).orderBy(asc(actions.at), asc(actions.id)))
    .filter((r) => localDay(r.at, ctx.tz) === ctx.today);
  const first = rows[0]?.at ?? now;
  const [before] = await db.select({ value: actions.value }).from(actions).where(and(where, lt(actions.at, first))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  // Seen as of today, so yesterday's done cards and lapsed snoozes don't read as undone.
  // A role that is not given people reads each row as it reads the latest one: without the decisions on one-person
  // cards. A row saved before decisions were marked is read by the marks the room has now.
  const seen = (value: unknown) => (ctx.full ? value : queueSeen(value, ctx.marks)) as QueueValue | null;
  const start = queueView(seen(before?.value), { today: ctx.today, own: ctx.own, now: now.getTime(), tz: ctx.tz, cards: ctx.cards });
  const by = (r: (typeof rows)[number]) => ({ you: r.userId === v.userId, name: r.anonymous ? null : (r.name ?? null) });
  return queueHistory(rows.map((r) => ({ value: seen(r.value), at: r.at.toISOString(), by: by(r) })), start);
}

/**
 * What changed since the queue was last built for this room: kept as a
 * snapshot of today's card ids, replaced when the cards change. Decisions
 * are never touched by a rebuild; this only explains it.
 */
async function changes(db: Db, orgId: string, room: string, ctx: { today: string; cards: Card[]; full: boolean }, view: ReturnType<typeof queueView>, now: Date) {
  type Built = { day: string; ids: string[]; since: string; changed?: { added: string[]; gone: string[] } };
  const [snap] = await db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, room), eq(snapshots.kind, 'today')));
  // Two lists in the one snapshot: the room's cards as stored, and (`seen`) as a role that is not given people is
  // given them. Each reader is compared with its own, so a one-person card is never "gone" for one or "added" for the other.
  const all = snap?.data as (Partial<Built> & { seen?: Built }) | undefined;
  const prev = (ctx.full ? (all?.day ? all : undefined) : all?.seen) as Built | undefined;
  const ids = ctx.cards.map((c) => c.id);
  const same = prev && prev.day === ctx.today && prev.ids.length === ids.length && prev.ids.every((x, i) => x === ids[i]);
  if (same) return { builtAt: prev.since, ...(prev.changed ?? { added: [], gone: [] }) };
  const diff = prev && prev.day === ctx.today ? queueChanges(prev.ids, ctx.cards, view) : { added: [], gone: [] };
  const mine: Built = { day: ctx.today, ids, since: now.toISOString(), changed: diff };
  const { seen: theirs, ...stored } = all ?? {};
  const data = ctx.full ? { ...mine, ...(theirs ? { seen: theirs } : {}) } : { ...stored, seen: mine };
  await db.insert(snapshots).values({ orgId, roomId: room, kind: 'today', data })
    .onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: now } });
  return { builtAt: mine.since, ...diff };
}

/**
 * Teammates who can see this room (to hand a card to), never guests. A GM or
 * floor manager sees only their rooms, so only people with this room are offered.
 * An accountant keeps the books and is never handed a card from the floor.
 */
export async function peopleFor(db: Db, orgId: string, room: string) {
  const rows = await db.select({ userId: memberships.userId, role: memberships.role, rooms: memberships.rooms, name: users.name, anonymous: users.isAnonymous })
    .from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.orgId, orgId));
  return rows.filter((r) => !r.anonymous && (can(r.role, 'group.manage') || (!allRooms(r.role) && (!r.rooms || r.rooms.includes(room)))))
    .map((r) => ({ id: `user:${r.userId}`, userId: r.userId, name: r.name || 'Teammate', role: r.role, roleLabel: roleName(r.role) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The room's queue as of today: decisions, card states, totals, history and what changed. */
export async function loadToday(db: Db, v: V, room: unknown, now = new Date()) {
  const p = roomId.safeParse(room);
  if (!p.success) throw new InputError('room is required');
  const ctx = await context(db, v, p.data, now);
  if (ctx.heal) await keepMarks(db, v.orgId, p.data, ctx.heal);
  const state = queueView(ctx.stored, { today: ctx.today, own: ctx.own, now: now.getTime(), tz: ctx.tz, cards: ctx.cards });
  return {
    roomId: p.data,
    today: ctx.today,
    tz: ctx.tz,
    dataThrough: ctx.through,
    sample: ctx.sample,
    state,
    cards: ctx.cards.map((c) => ({ id: c.id, state: cardState(c, state), rank: c.rank, category: c.category, blocked: c.blocked ?? null })),
    summary: queueSummary(ctx.cards, state),
    history: await history(db, v, p.data, ctx, now),
    changes: await changes(db, v.orgId, p.data, ctx, state, now),
    people: await peopleFor(db, v.orgId, p.data),
  };
}

/** One decision on one card: checked against today's queue, merged under a per-room lock. */
export async function actOnToday(db: Db, v: V, input: unknown, now = new Date()) {
  const p = body.safeParse(input);
  if (!p.success) throw new InputError(`invalid request: ${p.error.issues[0]?.path.join('.')} ${p.error.issues[0]?.message}`);
  const { roomId: room, op, cardId, reason, to } = p.data;
  if (op !== 'reset' && !cardId) throw new InputError('cardId is required');
  let tell: Parameters<typeof notify>[1] | null = null;
  await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    await lockAction(t, v.orgId, room, 'queue');
    const ctx = await context(t, v, room, now);
    // A card id that holds a decision marked as about one person is not this role's to decide on, even when its
    // own queue builds a card under that id: the held entry stands until someone who is given people clears it.
    // Said only of a card this role is given; any other id is answered as before, as a card with no decision.
    if (cardId && !ctx.full && ctx.marks[cardId] === true && ctx.cards.some((c) => c.id === cardId)) throw new InputError('A manager has to clear this card first. Ask an owner, admin, regional manager or GM to open it on Today.');
    let next;
    try {
      const me = (await t.select({ name: users.name }).from(users).where(eq(users.id, v.userId)))[0]?.name ?? undefined;
      let name: string | undefined;
      if (op === 'assign' && to && PERSON.test(to)) {
        // Only someone who can see this room can be handed its card.
        const who = (await peopleFor(t, v.orgId, room)).find((x) => x.id === to);
        if (!who) throw new Error('That person can’t see this room. Add them to it on the Team page first.');
        name = who.name;
        // A card about one person's hours or pay is not in the queue of a role that does not see people, so it cannot be handed to one.
        if (!can(who.role, 'staff.names') && can(v.role, 'staff.names') && ctx.cards.some((c) => c.id === cardId)) {
          const theirs = await context(t, { ...v, role: who.role, rooms: [room] }, room, now);
          if (!theirs.cards.some((c) => c.id === cardId)) throw new Error(`This card is about one person’s hours or pay, which ${ROLE_WITH_ARTICLE[who.role as keyof typeof ROLE_WITH_ARTICLE] ?? 'that role'} does not see. Hand it to an owner, admin, regional manager or GM.`);
        }
      }
      if (op === 'ack') {
        const a = (ctx.stored?.assigned ?? {})[cardId!];
        if (a && PERSON.test(a.to) && a.to !== `user:${v.userId}`) throw new Error('Only the person it was handed to can mark it seen.');
      }
      next = applyOp(ctx.stored, { op, cardId, reason, to, name, by: me }, { cards: ctx.cards, today: ctx.today, own: ctx.own, now: now.getTime(), tz: ctx.tz });
      if (op === 'assign' && next.assigned?.[cardId!]) next.assigned[cardId!] = { ...next.assigned[cardId!], from: `user:${v.userId}` };
    } catch (err) {
      throw new InputError((err as Error).message);
    }
    const title = ctx.cards.find((c) => c.id === cardId)?.title ?? cardId ?? '';
    const held = next.assigned?.[cardId!];
    const why = op === 'refuse' && reason ? ` (${DECLINE[reason as keyof typeof DECLINE].label.toLowerCase()})`
      : op === 'assign' && to ? (PERSON.test(to) ? ` to ${held?.name ?? 'a teammate'}` : ` to the ${ASSIGNEES[to as keyof typeof ASSIGNEES].toLowerCase()}`) : '';
    // The server's marks: what this read told apart, and the card just decided. A role that is not given people
    // decides only on cards built for it (applyOp checked the card against its own queue), which are about nobody.
    const person: Record<string, boolean> = { ...(ctx.heal ?? {}) };
    // (A held id was refused above; settleQueue also keeps a stored "about one person" against this role's "about nobody".)
    if (cardId && ['done', 'refuse', 'snooze', 'assign'].includes(op)) person[cardId] = ctx.full ? (await ctx.about([cardId]))[cardId]! : false;
    await saveAction(t, v, { roomId: room, key: 'queue', value: next, summary: op === 'reset' ? `Today: ${OP_SUMMARY.reset}` : `${title}: ${OP_SUMMARY[op]}${why}` }, undefined, { person });
    // Tell the person it was handed to, and the person who handed it once it's seen.
    const stamp = held?.at ?? now.toISOString();
    if (op === 'assign' && held && PERSON.test(held.to)) {
      tell = { orgId: v.orgId, roomId: room, userId: held.to.slice(5), kind: 'today.assigned', severity: 'warn', title: `For you: ${title}`, body: `Handed to you on Today. Open it and tap “Got it” so they know you’ve seen it.`, link: `/today/?card=${encodeURIComponent(cardId!)}`, dedupe: `today.assigned:${room}:${cardId}:${stamp}` };
    } else if (op === 'ack' && held?.from && PERSON.test(held.from) && held.from !== `user:${v.userId}`) {
      tell = { orgId: v.orgId, roomId: room, userId: held.from.slice(5), kind: 'today.seen', severity: 'good', title: `Seen: ${title}`, body: `${held.ack?.by ?? assigneeLabel(held.to, null, held.name)} has seen it.`, link: '/today/', dedupe: `today.seen:${room}:${cardId}:${stamp}` };
    }
    if (tell) await notify(t, tell);
  });
  return loadToday(db, v, room, now);
}
