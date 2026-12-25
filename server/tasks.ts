// Guided write-back tasks: created when a change is approved, ticked off by the
// manager, confirmed by the next data upload where the data can show it.
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { findingBlocked } from '../lib/data/findings.js';
import { approvalFor } from '../lib/agents/crew.js';
import { deriveRoom } from '../lib/data/model.js';
import { groupPeople, namesAnyone, peopleOf, shapeTask } from '../lib/data/people.js';
import { checkExpect, expectFor, markupTask, stepChanges, stepsFor, VOID_TASK } from '../lib/data/writebacks.js';
import { checkMade, madeExpect } from '../lib/data/made.js';
import { MARKUP, markupOffered } from '../lib/data/page/channels.js';
import { kitchenPage } from '../lib/data/page/kitchen.js';
import { staffPage } from '../lib/data/page/staff.js';
import { tablesModel, tablesMove } from '../lib/data/page/throughput.js';
import { trendsCtx, trendsFor, trendsMove } from '../lib/data/page/trends.js';
import { findingBehind, findingTaskIds } from '../lib/data/page/week.js';
import { lockMeetingActions } from './action-lock';
import { planFollows } from './plan-follow';
import { DEFAULT_TZ, localDay, todayCards } from '../lib/data/page/today.js';
import { shiftCheck, staffingOutcome } from '../lib/data/page/staffing.js';
import type { Db } from './db/client';
import { actions, auditLog, meetingActions, memberships, rooms, tasks, users } from './db/schema';
import { loadDataset } from './dataset';
import { TASK_ACTIONS, taskMove } from '../lib/data/task-state.js';
import { ConflictError, InputError } from './org';
import { startWindow } from './proof';
import { notify } from './notify';
import { AuthError, can, ROOM_WRITE_REFUSAL, type Viewer } from './session';
import { bump, dueOnOf, findingOfTask, historyOf, moveAction, ownerDue, ownerDueAtStart, ownersDue, recordEvents, refuseStaleVersion, sameValue, sentVersion, TEAM_MEMBER_SAYS, type Change } from './task-events';

type V = Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>;

const cell = z.string().trim().max(120);
const body = z.object({
  roomId: z.string().min(1).max(60),
  approvalId: z.string().min(1).max(120).regex(/^[\w:.-]+$/),
  title: z.string().trim().min(1).max(200),
  system: z.string().trim().min(1).max(60),
  diff: z.array(z.tuple([cell, cell, cell])).max(12),
});

/**
 * A price change is checked here, not only on screen: refused when the dish's
 * cost is only estimated, when the move is past the room's price fence, or
 * when the dish moved inside the fence's gap. No screen or API call skips it.
 */
async function refusePrice(db: Db, orgId: string, roomId: string, approvalId: string) {
  const m = /^price:([\w-]+):([\d.]+)$/.exec(approvalId);
  if (!m) return null;
  const to = Number(m[2]);
  if (!Number.isFinite(to) || to <= 0) throw new InputError('That isn’t a price.');
  const loaded = await loadDataset(db, orgId);
  const room = loaded?.ds.rooms[roomId];
  const item = room?.menu.find((x: { key: string }) => x.key === m[1]);
  if (!room || !item) throw new InputError(`no dish '${m[1]}' in this room`);
  if (!Number.isFinite(item.price) || item.price <= 0) throw new InputError(`${item.name} has no price on file yet. Add it on the Data page first.`);
  if (Math.abs(to - item.price) < 0.005) throw new InputError(`${item.name} is already $${item.price.toFixed(2)}.`);
  const cand = deriveRoom(loaded!.ds, roomId).candidates.find((c: { kind: string; item?: string }) => c.kind === 'price' && c.item === m[1]);
  const why = findingBlocked(cand ?? { kind: 'price', item: m[1] }, room);
  if (why) throw new InputError(why);
  const [fr] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, 'fences'))).orderBy(desc(actions.at)).limit(1);
  const f = (fr?.value as { f?: { maxPrice?: number; priceGap?: number } } | null)?.f ?? {};
  const maxPrice = f.maxPrice ?? 8, gap = f.priceGap ?? 6;
  const pct = ((to - item.price) / item.price) * 100;
  if (Math.abs(pct) > maxPrice + 1e-9) throw new InputError(`A ${pct.toFixed(1)}% move is past this room's fence of ${maxPrice}%.`);
  const last = (await db.select({ at: tasks.createdAt, approvalId: tasks.approvalId }).from(tasks)
    .where(and(eq(tasks.orgId, orgId), eq(tasks.roomId, roomId), inArray(tasks.status, ['open', 'done', 'verified', 'mismatch']))).orderBy(desc(tasks.createdAt)))
    .find((t) => t.approvalId.startsWith(`price:${m[1]}:`));
  if (last && Date.now() - last.at.getTime() < gap * 7 * 864e5) throw new InputError(`This dish was repriced ${Math.round((Date.now() - last.at.getTime()) / 864e5)} days ago; the fence allows one move every ${gap} weeks.`);
  return { name: item.name as string, from: item.price as number, to };
}

/**
 * An approval that names a finding (`agent:<id>` from the crew, `lever:<id>` from Lever Check) is
 * checked against the room's data as the server has it now. Refused when the finding is no longer
 * there (the data moved on, or the id was made up) and when it is held for missing or stale data,
 * with the same sentence the screens show, which says what to enter. The task's title and first
 * step are then written from the server's own finding; a figure the browser sent is dropped, and
 * a plain note with no money in it is kept.
 */
async function refuseFinding(db: Db, orgId: string, roomId: string, approvalId: string, diff: [string, string, string][]) {
  const m = /^(agent|lever|menu):([\w.-]+)$/.exec(approvalId);
  if (!m) return null;
  const loaded = await loadDataset(db, orgId);
  const room = loaded?.ds.rooms[roomId];
  if (!room) throw new InputError(`no room '${roomId}' in this org`);
  const c = deriveRoom(loaded!.ds, roomId).candidates.find((x: { id: string }) => x.id === m[2]) as { id: string; title: string; kind: string; lever?: string; item?: string } | undefined;
  // menu:<id> is the Menu page's id for a menu finding that is not a price (a price goes by price:<dish>:<price>).
  if (!c || (m[1] === 'menu' && (c.lever !== 'Menu' || c.kind === 'price'))) throw new InputError(FINDING_GONE);
  const why = findingBlocked(c, room);
  if (why) throw new InputError(why);
  // The Menu page files its findings under Menu and sends its own "change X to Y" row, which the server's row replaces.
  const system = m[1] === 'menu' ? 'Menu' : (approvalFor(c, room) as { system: string }).system;
  const notes = m[1] === 'menu' ? plainNotes(diff, [c.title]) : diff.filter((row) => !row.some((cell) => /\$|\d/.test(cell)) && row[0].toLowerCase() !== c.title.toLowerCase());
  // What the data says now, frozen so the nightly check can see the fix made (lib/data/made.js); null where no data can.
  return { title: c.title, system, expect: madeExpect(c, room), diff: [[c.title, '—', 'Done'] as [string, string, string], ...notes] };
}

/** A plain note from the browser that the server keeps beside its own rows: no figure, and never a "change X to Y" of its own. */
const plainNotes = (diff: [string, string, string][], own: string[]) =>
  diff.filter((row) => !row.some((cell) => /[\p{N}\p{Sc}%]/u.test(cell)) && (!row[1] || row[1] === '—') && !own.some((o) => o.toLowerCase() === row[0].toLowerCase())).slice(0, 3);

/**
 * `delivery-markup`: the delivery price rise. Checked against the room's own markup finding as the
 * server has it: refused when the room has none, when it is held, and when the model cannot size
 * it or sizes it at nothing (the rule the Channels page uses to offer it). The text is the one
 * Lever Check shows; the size of the rise is the model's.
 */
async function refuseMarkup(db: Db, orgId: string, roomId: string, approvalId: string, diff: [string, string, string][]) {
  if (approvalId !== 'delivery-markup') return null;
  const loaded = await loadDataset(db, orgId);
  const room = loaded?.ds.rooms[roomId];
  if (!room) throw new InputError(`no room '${roomId}' in this org`);
  const c = deriveRoom(loaded!.ds, roomId).candidates.find((x: { kind: string }) => x.kind === 'markup') as { title: string; kind: string; hi?: number | null } | undefined;
  if (!c) throw new InputError(FINDING_GONE);
  const why = findingBlocked(c, room);
  if (why) throw new InputError(why);
  if (c.hi == null) throw new InputError('Delivery isn’t costed in this room yet, so a price rise can’t be sized. Enter each delivery app’s fee and packaging on the Data page first.');
  if (!markupOffered(c)) throw new InputError('A delivery price rise is worth nothing as the data stands now (no delivery sales to raise). Reload for the latest.');
  const text = markupTask(MARKUP) as { system: string; diff: [string, string, string][] };
  return { title: c.title, system: text.system, expect: madeExpect({ kind: 'markup' }, room), diff: [...text.diff, ...plainNotes(diff, [c.title, ...text.diff.map((r) => r[0])])] };
}

/**
 * `void-reason`: a manager PIN and a reason on voids after an order is sent. It stands while
 * someone in the room is past their own limit on those voids, which is exactly when the Giveaways
 * page offers it, and it reads the register exceptions the room entered (a room on its own data
 * has no written finding, so the finding is not required). Held findings are refused as elsewhere.
 */
async function refuseVoidRule(db: Db, orgId: string, roomId: string, approvalId: string, diff: [string, string, string][]) {
  if (approvalId !== 'void-reason') return null;
  const loaded = await loadDataset(db, orgId);
  const room = loaded?.ds.rooms[roomId];
  if (!room) throw new InputError(`no room '${roomId}' in this org`);
  const d = deriveRoom(loaded!.ds, roomId);
  const c = d.candidates.find((x: { kind: string }) => x.kind === 'voids');
  const why = c ? findingBlocked(c, room) : null;
  if (why) throw new InputError(why);
  if (!(d.staff?.types?.postVoid?.signals?.length > 0)) throw new InputError('Nobody in this room is past their limit on voids after an order is sent, as the data stands now. Enter the latest register exceptions on the Data page, or reload for the latest.');
  const text = VOID_TASK as { title: string; system: string; diff: [string, string, string][] };
  return { title: text.title, system: text.system, diff: [...text.diff, ...plainNotes(diff, [text.title, ...text.diff.map((r) => r[0])])] };
}

type Move = { title: string; system: string; diff: [string, string, string][] };
const GONE = 'That is no longer what this room’s data calls for. Reload for the latest.';

/**
 * The three approvals a page builds from the room's own figures: the kitchen's weekend trial
 * (`kitchen:…`), the Tables hold (`throughput:hold:…`) and a Today card that becomes steps in
 * another system (`today:<card>`). Each is rebuilt here by the same code the page runs, on the data
 * and saved floor the server holds. The id carries the day and hours, so an id the server would not
 * build now (the data moved on, or the id was made up) is refused; the title and steps are the
 * server's, and of what the browser sent only a figure-free note is kept.
 */
async function refusePageMove(db: Db, orgId: string, roomId: string, approvalId: string, diff: [string, string, string][], now = new Date()): Promise<Move | null> {
  const family = /^(kitchen|throughput:hold|today|trends):/.exec(approvalId)?.[1];
  if (!family) return null;
  const loaded = await loadDataset(db, orgId);
  const room = loaded?.ds.rooms[roomId];
  if (!room) throw new InputError(`no room '${roomId}' in this org`);
  const d = deriveRoom(loaded!.ds, roomId);
  const latest = async (key: string) => {
    const [r] = await db.select({ value: actions.value }).from(actions)
      .where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, key))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
    return r?.value ?? null;
  };
  let move: Move | null = null;
  if (family === 'kitchen') {
    const feed = (d.feeds as { name: string; state: string }[]).find((f) => f.name === 'Kitchen display') ?? null;
    const p = kitchenPage(d.room, { proofs: d.proofs, feed, roomId }) as { locked: boolean; move?: { id: string; title: string; task: { system: string; diff: [string, string, string][] } } | null };
    if (p.locked) throw new InputError('Kitchen times aren’t connected for this room, so there is no trial to add yet.');
    if (p.move?.id === approvalId) move = { title: p.move.title, system: p.move.task.system, diff: p.move.task.diff };
  } else if (family === 'trends') {
    /* A change on Over time that is still costing money: rebuilt from the room's weeks as they are now. */
    const m = trendsMove(trendsFor(d.hist.rows), approvalId, trendsCtx(d)) as Move | null;
    if (m) move = { title: m.title, system: m.system, diff: m.diff };
  } else if (family === 'throughput:hold') {
    const [floor, waits] = (await Promise.all([latest('throughput.floor'), latest('throughput.waits')])) as [any[] | null, any[] | null];
    const v = floor?.length || waits?.length ? tablesModel(d.room, { floor: floor ?? [], waits: waits ?? [] }) : d.tables;
    const m = tablesMove(v) as { id: string; title: string; diff: [string, string, string][] } | null;
    if (m?.id === approvalId) move = { title: m.title, system: 'The floor', diff: m.diff };
  } else {
    const dismissed = ((await latest('findings')) ?? {}) as Record<string, string>;
    const cards = todayCards(d, { today: localDay(now, d.room.tz || DEFAULT_TZ, d.room.dayStartsAt), dismissed }) as { id: string; title: string; blocked?: string | null; task?: { system: string; diff: [string, string, string][] } }[];
    const c = cards.find((x) => `today:${x.id}` === approvalId && x.task);
    if (c?.blocked) throw new InputError(c.blocked);
    if (c) move = { title: c.title, system: c.task!.system, diff: c.task!.diff };
  }
  if (!move) throw new InputError(GONE);
  return { ...move, diff: [...move.diff, ...plainNotes(diff, [move.title, ...move.diff.map((r) => r[0])])] };
}

/** A task about a person (`staff:…`): coaching, a private word, a schedule ask. Only roles that may see names see or touch these. */
export const isStaffTask = (approvalId: string) => approvalId.startsWith('staff:');
const seesStaffTasks = (role: string | null | undefined) => can(role, 'staff.names');

/** Approvals that name a finding or a Today card. One of these can be about one person without being `staff:…` (an overtime call names whose hours to move). */
const FINDING_FAMILY = /^(agent|lever|menu|today):/;
const FINDING_GONE = 'That finding is no longer in this room’s data. Reload for the latest.';

/** The finding and Today-card approvals a room's data builds now: each id with the title the room gives it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function builtIds(ds: any, roomId: string, now: Date) {
  const ids = new Map<string, string>();
  if (!ds?.rooms?.[roomId]) return ids;
  const d = deriveRoom(ds, roomId);
  for (const c of (d.candidates ?? []) as { id: string; title?: string }[]) for (const family of ['agent', 'lever', 'menu']) ids.set(`${family}:${c.id}`, String(c.title ?? ''));
  for (const c of todayCards(d, { today: localDay(now, d.room.tz || DEFAULT_TZ, d.room.dayStartsAt) }) as { id: string; title?: string; task?: unknown }[]) if (c.task) ids.set(`today:${c.id}`, String(c.title ?? ''));
  return ids;
}

/**
 * The finding an approval is the task of, whichever screen's id it came under: one finding is one piece of work, so
 * createTask looks for its task, and takes its lock, by the finding. `agent:`, `lever:` and `menu:` name the finding;
 * `void-reason`, `delivery-markup` and `today:ot` are the same work as one of the room's findings where the room has
 * it (findingBehind, lib/data/page/week.js), read from the room's data as the server has it now.
 * `ids`: every approval id that work's task can carry. `menuOk`: false when the id is `menu:<id>` and the finding is
 * not one the Menu page files (refuseFinding's own rule), so it is never handed another screen's task.
 */
type Finding = { id: string; kind: string; lever?: string };
async function workOf(db: Db, orgId: string, roomId: string, approvalId: string): Promise<{ finding: string | null; ids: string[]; menuOk: boolean }> {
  const m = /^(agent|lever|menu):([\w.-]+)$/.exec(approvalId);
  if (!m && !OTHER_FINDING_IDS.includes(approvalId)) return { finding: null, ids: [approvalId], menuOk: true };
  const loaded = await loadDataset(db, orgId);
  const candidates = (loaded?.ds.rooms[roomId] ? deriveRoom(loaded.ds, roomId).candidates ?? [] : []) as Finding[];
  if (m) {
    const c = candidates.find((x) => x.id === m[2]);
    return { finding: m[2]!, ids: findingTaskIds(m[2], candidates) as string[], menuOk: m[1] !== 'menu' || (!!c && c.lever === 'Menu' && c.kind !== 'price') };
  }
  const c = findingBehind(approvalId, candidates) as Finding | null;
  return c ? { finding: c.id, ids: findingTaskIds(c.id, candidates) as string[], menuOk: true } : { finding: null, ids: [approvalId], menuOk: true };
}
const OTHER_FINDING_IDS = ['void-reason', 'delivery-markup', 'today:ot'];

type Told = { roomId: string; approvalId: string; title: string; steps: unknown };
/**
 * Which finding and Today-card tasks a role without `staff.names` may hold (release record B1.7b).
 * The room is read twice, as stored and as that role is given it (loadDataset with the role, the one
 * place that removes people), each room once per call:
 *  - `offered`: the id is one the reduced room builds. Anything else may not be made by this role.
 *  - `hidden`: a stored task is about one person. The ids decide it first: the full room builds the
 *    id and the reduced one does not. Otherwise (a task made before the data moved on, or a stored
 *    task under an id the reduced room builds) it is hidden when what was written for it says the
 *    name of someone on the room's team or schedule, as a whole word with its capitals. What is read
 *    for that is the title and the task's own change lines: never the wording every checklist
 *    carries ("…tap Done"), and never the title the reduced room itself gives that id, which this
 *    role is shown anyway. So a server called Don hides nothing that says "Done".
 * No column says "about a person", so this is worked out from the data each time.
 */
async function personRule(db: Db, orgId: string, role: string | null | undefined, { now = new Date(), findings = true }: { now?: Date; findings?: boolean } = {}) {
  // The reduced room is only ever read to see which findings it builds: a caller with no finding to ask about skips it.
  const [full, seen] = await Promise.all([loadDataset(db, orgId), findings ? loadDataset(db, orgId, null, role ?? '') : null]);
  // Who a room names is read off the stored room. The ids are the model's work (two derives a room), done on first ask only.
  const ids = new Map<string, { full: Map<string, string>; seen: Map<string, string> }>();
  const built = (roomId: string) => {
    let r = ids.get(roomId);
    if (!r) ids.set(roomId, (r = { full: builtIds(full?.ds, roomId, now), seen: builtIds(seen?.ds, roomId, now) }));
    return r;
  };
  const names = new Map<string, string[]>();
  const people = (roomId: string) => {
    let p = names.get(roomId);
    if (!p) names.set(roomId, (p = peopleOf(full?.ds.rooms[roomId]) as string[]));
    return p;
  };
  return {
    offered: (roomId: string, approvalId: string) => built(roomId).seen.has(approvalId),
    hidden: (t: Told) => {
      if (!FINDING_FAMILY.test(t.approvalId)) return false;
      const r = built(t.roomId);
      const own = r.seen.get(t.approvalId);
      if (own === undefined && r.full.has(t.approvalId)) return true;
      const said = [t.title, ...(stepChanges(t.steps) as string[])].map((line) => (own ? String(line).split(own).join('') : line));
      return namesAnyone(said, people(t.roomId));
    },
    people,
  };
}

type PersonRule = Awaited<ReturnType<typeof personRule>>;
type Handed = { roomId: string; approvalId: string; title: string; steps: unknown; evidence?: unknown; outcome?: unknown; note?: string | null };

/** Only these roles approve a change to who works when (lib/auth/roles.js `staffing.approve`). */
export const STAFFING_APPROVAL_REFUSAL = 'A floor manager can review this and record what happened. The GM or the owner approves a schedule change.';
export const PRICE_APPROVAL_REFUSAL = 'A floor manager can review this and ask the GM. The GM or the owner approves a menu price change.';

/**
 * Task rows as one role is given them. Every path that hands a task to a person comes here: the list,
 * the answer to making one (a new one, or the one already there) and to ticking one off, Staffing's
 * read of the room's tasks and Today's. Founder, 2026-12-03: nobody below GM, and no accountant, gets
 * a person's pay; an accountant gets no names.
 *  - `staff.names`: the rows as stored.
 *  - without it: no `staff:…` task, no finding or Today-card task about one person (personRule), and
 *    every other row through shapeTask (lib/data/people.js): no pay rate and no dollar figure priced at
 *    one person's rate; without `schedule.names` no name either, or the row is left out.
 * `role` undefined is the system's own read (jobs, the crew) and gets the rows as stored; null or an
 * unknown role is read as the most reduced one.
 */
export async function tasksFor<T extends Handed>(db: Db, orgId: string, role: string | null | undefined, rows: T[], rule: PersonRule | null = null): Promise<T[]> {
  if (role === undefined || seesStaffTasks(role)) return rows;
  const schedule = can(role, 'schedule.names');
  const mine = rows.filter((t) => !isStaffTask(t.approvalId));
  // The data is read only when there is a task it could hide.
  const findings = mine.some((t) => FINDING_FAMILY.test(t.approvalId));
  const needs = findings || mine.some((t) => !schedule && t.approvalId.startsWith('shift:'));
  const people = needs ? rule ?? (await personRule(db, orgId, role, { findings })) : null;
  return mine.flatMap((t) => {
    if (people?.hidden(t)) return [];
    const shaped = (shapeTask as (task: T, opts: { pay: boolean; schedule: boolean; people: string[] }) => T | null)(t, { pay: false, schedule, people: people?.people(t.roomId) ?? [] });
    return shaped ? [shaped] : [];
  });
}

/**
 * `staff:…`: refused for a role that may not see people's names, then rebuilt from the Staff page's
 * own read of the room (lib/data/page/staff.js) as the server has it: the page's one action, or the
 * coaching or private word the page offers for that person. A person the read does not single out,
 * a habit that is not theirs, and anything made up are refused; the words and figures are the server's.
 */
async function refuseStaff(db: Db, v: V, roomId: string, approvalId: string, diff: [string, string, string][]): Promise<Move | null> {
  if (!isStaffTask(approvalId)) return null;
  if (!seesStaffTasks(v.role)) throw new AuthError(403, 'Only an owner, admin, regional manager or GM can plan coaching.');
  const loaded = await loadDataset(db, v.orgId);
  if (!loaded?.ds.rooms[roomId]) throw new InputError(`no room '${roomId}' in this org`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const page = staffPage(loaded.ds, roomId) as any;
  const act = page?.team?.action;
  let move: Move | null = act?.approvalId === approvalId ? { title: act.task.title, system: act.task.system, diff: act.task.diff } : null;
  const m = /^staff:([\w.-]+):([\w.-]+)$/.exec(approvalId);
  const p = m && !move ? (page?.people ?? []).find((x: { id: string }) => x.id === m[1]) : null;
  const r = p?.read;
  if (r?.kind === 'closer' && m![2] === 'talk') move = { title: `A private word with ${p.name}`, system: 'Coaching', diff: [[`${p.name}: ${r.habit}`, 'Not yet', 'Talk before their next shift']] };
  else if (r?.habitKey && m![2] === r.habitKey) move = { title: `Coach ${p.name} on ${r.habitKey}`, system: 'Coaching', diff: [[`${r.habitKey} per 100 guests`, String(r.now), String(r.goal)]] };
  if (!move) throw new InputError(GONE);
  return { ...move, diff: [...move.diff, ...plainNotes(diff, [move.title, ...move.diff.map((row) => row[0])])] };
}

const usd = (n: number) => `$${n.toFixed(2)}`;
/**
 * What a price task tells the person to do is written here, from the price on file and the price in the
 * approval id. The browser's title and any dollar figure it sent are dropped (its screen may be showing an
 * older price, or anything at all); a note with no money in it, such as which menus to reprint, is kept.
 */
function priceText(p: { name: string; from: number; to: number }, diff: [string, string, string][]) {
  const notes = diff.filter((row) => !row.some((c) => /\$|\d+\.\d{2}/.test(c)) && !row[0].toLowerCase().includes(p.name.toLowerCase()));
  return { title: `Change the ${p.name.toLowerCase()} from ${usd(p.from)} to ${usd(p.to)}`, system: 'Toast menu', diff: [[p.name, usd(p.from), usd(p.to)] as [string, string, string], ...notes] };
}

type CreateOpts = { now?: Date; fetchImpl?: typeof fetch; checked?: boolean; /** What a caller that ran the check itself kept (approveCut: which kind of call was approved, live or plan). */ evidence?: unknown; /** Where the approval came from when it was not a screen's own button (server/outcome-task.ts): kept on the log line. */ from?: 'meeting' | 'week' };

/**
 * One approval becomes one task. Every path that creates one comes here, so
 * the server's checks can't be skipped by calling /api/tasks directly:
 *  - price:<dish>:<price>  refusePrice (estimated cost, the room's price fence); the title and the dollar
 *    figures in the steps are written by the server from the price on file (priceText)
 *  - cut:<date>:<hh:mm>    refuseCut (tonight's live call or plan, the fences)
 *  - shift:<date>:<meal>:… refuseShift (the staffing call as the data has it
 *    now, who may approve). The title, steps and evidence come from the
 *    server's own decision; what the browser sent is ignored.
 *  - delivery-markup, void-reason  refuseMarkup, refuseVoidRule (the rule still stands in the room's
 *    data); one server text each, shared with Lever Check.
 *  - agent:<id>, lever:<id>, menu:<id>  refuseFinding (the finding still stands in the room's data and is not
 *    held); the title and first step are the server's finding.
 *  - kitchen:…, throughput:hold:…, today:<card>, trends:<week>:<metric>  refusePageMove (the page's own move, rebuilt on the
 *    server's data; the id must be the one the server would build now).
 *  - staff:…  refuseStaff (a role that may see names; the Staff page's own read of that person).
 * A finding accepted in the weekly meeting or committed to This Week's plan comes here too, as `agent:<id>`
 * (server/outcome-task.ts), so both are the one task. A finding has one task whichever of `agent:`, `lever:` and
 * `menu:` it was asked under, and under `void-reason`, `delivery-markup` or `today:ot` where that is the same work: the lookup and the lock are by the finding (workOf), for every caller. For an
 * outcome (`from`) a verified or mismatch task of the finding is that task too, so agreeing or committing the same
 * finding again never opens a second one.
 * Whatever the id, the caller needs `room.write` (lib/auth/roles.js), as for any other decision on a room's work.
 * `checked` is for a caller that has just run the same check (approveCut).
 */
export async function createTask(db: Db, v: V, input: unknown, opts: CreateOpts = {}) {
  // Approving a change is acting on a room's work: not for a role that keeps the books only (the accountant, D4).
  if (!can(v.role, 'room.write')) throw new AuthError(403, ROOM_WRITE_REFUSAL);
  const p = body.safeParse(input);
  if (!p.success) throw new InputError(`invalid task: ${p.error.issues[0]?.path.join('.')} ${p.error.issues[0]?.message}`);
  const { roomId, approvalId } = p.data;
  let { title, system, diff } = p.data;
  if (v.rooms && !v.rooms.includes(roomId)) throw new AuthError(403, 'That room is not one of yours.');
  const [room] = await db.select({ id: rooms.id }).from(rooms).where(and(eq(rooms.orgId, v.orgId), eq(rooms.id, roomId)));
  if (!room) throw new InputError(`no room '${roomId}' in this org`);
  // The task already there for this approval. A finding is one piece of work under every screen's id (`agent:`,
  // `lever:`, `menu:`), so its task is looked for under all three: the one asked for first, then the newest.
  // So is the id outside those families that is the same work (`void-reason`, `delivery-markup`, `today:ot`): workOf.
  const { finding, ids: sameWork, menuOk } = await workOf(db, v.orgId, roomId, approvalId);
  // A finding's task the data has since confirmed, or has not shown, is still the finding's task, whoever asks: the
  // meeting agreeing it, the plan committing it, or a person approving it again on a screen. The one under way first,
  // else the newest of those. A confirmed fix is not approved twice, and one the data did not show is reopened or
  // redone from its own task on Today, never started over as a second (founder decision (j), 2026-12-08).
  const settled = finding ? (['verified', 'mismatch'] as const) : [];
  const live = async (t: Db = db) => {
    const rows = await t.select().from(tasks).where(and(eq(tasks.orgId, v.orgId), eq(tasks.roomId, roomId), inArray(tasks.approvalId, sameWork), inArray(tasks.status, ['open', 'done', ...settled]))).orderBy(desc(tasks.createdAt));
    const under = rows.filter((r) => r.status === 'open' || r.status === 'done');
    const among = under.length ? under : rows;
    return among.find((r) => r.approvalId === approvalId) ?? among[0] ?? null;
  };
  // A retry, a double tap or a second manager on the same change resolves to the task already there.
  if (isStaffTask(approvalId) && !seesStaffTasks(v.role)) throw new AuthError(403, 'Only an owner, admin, regional manager or GM can plan coaching.');
  // A finding or a Today card about one person is not in the room this role is given: refused with the words a made-up id gets, before anything is read back.
  const people = !seesStaffTasks(v.role) && FINDING_FAMILY.test(approvalId) ? await personRule(db, v.orgId, v.role) : null;
  const gone = () => new InputError(approvalId.startsWith('today:') ? GONE : FINDING_GONE);
  if (people && !people.offered(roomId, approvalId)) throw gone();
  // A staffing change (a shift change or a same-night send-home) is approved by a GM or above: asked before the task already there is read back, so a floor manager is not handed it.
  if (/^(shift|cut):/.test(approvalId) && !can(v.role, 'staffing.approve')) throw new AuthError(403, STAFFING_APPROVAL_REFUSAL);
  // So is a menu price change (Ramidu's call, 2026-12-08: owner or GM only, as the card says): the same managers who approve staffing.
  if (/^price:/.test(approvalId) && !can(v.role, 'staffing.approve')) throw new AuthError(403, PRICE_APPROVAL_REFUSAL);
  // Whatever comes back, new or already there, is the row as this role is given it (tasksFor).
  const hand = async (row: typeof tasks.$inferSelect) => (await tasksFor(db, v.orgId, v.role, [row], people))[0] ?? null;
  // menu:<id> is handed another screen's task only for a finding the Menu page files: asked for any other finding it is
  // refused as refuseFinding refuses it, whether or not that finding has a task (a retry of its own task is as before).
  const handable = (row: typeof tasks.$inferSelect) => { if (!menuOk && row.approvalId !== approvalId) throw gone(); return row; };
  const early = await live();
  if (early) {
    const mine = await hand(handable(early));
    if (!mine) throw gone();
    return mine;
  }
  let evidence: unknown = opts.checked ? opts.evidence ?? null : null;
  if (/^shift:/.test(approvalId)) {
    const { refuseShift } = await import('./page/staffing');
    const ok = await refuseShift(db, v, { roomId, approvalId }, opts);
    ({ title, system, diff } = ok);
    evidence = ok.evidence;
  } else if (/^cut:/.test(approvalId) && !opts.checked) {
    const m = /^cut:(\d{4}-\d{2}-\d{2}):(\d{2}:\d{2})$/.exec(approvalId);
    if (!m) throw new InputError('That isn’t a send-home approval.');
    const { refuseCut } = await import('./page/service');
    const ok = await refuseCut(db, v, { roomId, date: m[1]!, at: m[2]! }, opts);
    evidence = ok.evidence;
  }
  // One open task per approval per room: approving twice, or from two screens at once
  // (the approval sheet and Today both ask), doesn't duplicate the work.
  const made = await db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    // Keyed on the finding, not on the id it came under: the plan's `agent:<id>` and Lever Check's `lever:<id>` at
    // the same moment take turns here, and the second is handed the first one's task.
    // A finding's task starts from its meeting action (ownerDueAtStart below). Taking the room's meeting-actions lock
    // first means a writer of that action either finished before this reads it, or runs tasksFollow after this task is
    // committed and so finds it: the two never end out of step (lock order: server/action-lock.ts).
    if (finding) await lockMeetingActions(t, v.orgId, roomId);
    await t.execute(sql`select pg_advisory_xact_lock(hashtext(${`task:${v.orgId}:${roomId}:${finding ? `finding:${finding}` : approvalId}`}))`);
    const dup = await live(t);
    if (dup) return { row: handable(dup), fresh: false };
    // One staffing change per service: a second manager approving a different change at the same moment waits here and is refused.
    const sh = /^shift:(\d{4}-\d{2}-\d{2}):(lunch|dinner):/.exec(approvalId);
    if (sh) {
      await t.execute(sql`select pg_advisory_xact_lock(hashtext(${`shift:${v.orgId}:${roomId}:${sh[1]}:${sh[2]}`}))`);
      const other = (await t.select({ approvalId: tasks.approvalId, title: tasks.title }).from(tasks).where(and(eq(tasks.orgId, v.orgId), eq(tasks.roomId, roomId), inArray(tasks.status, ['open', 'done', 'verified', 'mismatch']))))
        .find((x) => x.approvalId.startsWith(sh[0]) && x.approvalId !== approvalId);
      if (other) throw new InputError(`This service already has an approved staffing change: “${other.title}”.`);
    }
    const price = await refusePrice(t, v.orgId, roomId, approvalId);
    if (price) ({ title, system, diff } = priceText(price, diff));
    const found = await refuseFinding(t, v.orgId, roomId, approvalId, diff);
    if (found) ({ title, system, diff } = found);
    const rule = (await refuseMarkup(t, v.orgId, roomId, approvalId, diff)) ?? (await refuseVoidRule(t, v.orgId, roomId, approvalId, diff));
    if (rule) ({ title, system, diff } = rule);
    // A fix the data can show (a supplier credit, less waste, a closed count gap, higher delivery prices, a faster rush):
    // what the data says now, from the server's own read of the room, never the browser's text.
    const made = (found?.expect ?? (rule && 'expect' in rule ? rule.expect : null)) as Record<string, unknown> | null;
    const move = await refusePageMove(t, v.orgId, roomId, approvalId, diff);
    if (move) ({ title, system, diff } = move);
    const person = await refuseStaff(t, v, roomId, approvalId, diff);
    if (person) ({ title, system, diff } = person);
    // Its owner and date are those of the meeting action agreed for the same finding, when there is one (server/task-events.ts).
    // The finding is stored on the task (`finding_id`), so that action's later changes find it under whatever id it was filed.
    const start = await ownerDueAtStart(t, v.orgId, roomId, finding);
    const [row] = await t.insert(tasks).values({ orgId: v.orgId, roomId, approvalId, title, system, steps: stepsFor(system, diff), expect: made ?? expectFor(approvalId), createdBy: v.userId, evidence, ownerId: start.ownerId, dueOn: start.dueOn, findingId: finding }).returning();
    await recordEvents(t, { orgId: v.orgId, roomId, taskId: row!.id }, row!.version, [
      { event: 'created', to: { status: row!.status, ...(opts.from ? { from: opts.from } : {}) } },
      ...(start.ownerId ? [{ event: 'owner' as const, from: { ownerId: null }, to: { ownerId: start.ownerId, ...(start.owner.trim() ? { owner: start.owner.trim() } : {}) } }] : []),
      ...(start.dueOn ? [{ event: 'due' as const, from: null, to: start.dueOn }] : []),
    ], { userId: v.userId });
    await t.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'task.created', detail: { id: row!.id, roomId, approvalId, ...(opts.from ? { from: opts.from } : {}), ...(evidence ? { evidence: true, version: (evidence as { version?: string }).version } : {}) } });
    return { row: row!, fresh: true };
  });
  const mine = await hand(made.row);
  // One that someone else made in the same moment is handed back like any task already there; the person's own new task is theirs.
  if (!mine && !made.fresh) throw gone();
  return mine ?? made.row;
}

/**
 * The group's tasks, newest first. `role` is the reader's: a role that may not see people's names
 * gets no task about a person: none of `staff:…`, no finding or Today-card task about one person,
 * and a staffing change without the person's pay (and, for an accountant, without their name): tasksFor.
 * Leave it out only for the system's own reads (jobs, the crew).
 */
export async function listTasks(db: Db, orgId: string, roomScope: string[] | null = null, role?: string | null) {
  const reduced = role !== undefined && !seesStaffTasks(role);
  const hide = reduced ? sql`${tasks.approvalId} not like 'staff:%'` : undefined;
  const rows = await db.select().from(tasks).where(and(eq(tasks.orgId, orgId), roomScope ? inArray(tasks.roomId, roomScope) : undefined, hide)).orderBy(desc(tasks.createdAt)).limit(200);
  const mine = await tasksFor(db, orgId, role, rows);
  if (role === undefined || !mine.length) return mine;
  // For a person: each task's owner by name and its date, read by the one rule (server/task-events.ts ownerDue), so a
  // screen shows them from the typed fields. A name is said as this role is given names (the history's rule).
  const read = await ownersDue(db, mine);
  const name = [...read.values()].some((x) => x.owner) ? await ownerSayer(db, orgId, role) : (n: string) => n;
  return mine.map((t) => { const x = read.get(t.id); return { ...t, owner: x?.owner ? name(x.owner) : null, ownerId: x?.ownerId ?? null, due: x?.due ?? null }; });
}

/**
 * How an owner's name is said to a role: as written for a role given names; for any other, "A team member" when the
 * group's data names that person (in any room), and when that cannot be read, for any name.
 */
async function ownerSayer(db: Db, orgId: string, role: string | null | undefined): Promise<(n: string) => string> {
  if (seesStaffTasks(role)) return (n) => n;
  const people = (await loadDataset(db, orgId).then((l) => (l ? groupPeople(l.ds) : null))) as string[] | null;
  return (n) => (people && !namesAnyone([n], people) ? n : TEAM_MEMBER_SAYS);
}

/**
 * Tick a task off, reopen it or cancel it. The moves allowed are lib/data/task-state.js, and nothing else.
 * The row is locked while it moves, so two people acting at once take turns and the second is judged on
 * what the first left. `was` is the status the person was looking at: when the task has moved on since,
 * the change is refused with a conflict (409) instead of being applied to something they did not see.
 */
export async function updateTask(db: Db, v: V, id: string, action: unknown, { was, version, browser }: { was?: unknown; /** The task's version as the person was shown it. */ version?: unknown; /** Sent by a browser (the route): one with no version is marked `unversioned`. */ browser?: boolean } = {}) {
  if (typeof action !== 'string' || !TASK_ACTIONS.includes(action)) throw new InputError('action must be done, partly, reopen, cancel, decline or supersede');
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new InputError('no such task');
  const expected = sentVersion(version);
  const unversioned = !!browser && expected === null;
  // Which room and finding the task is about never changes, so it is read before any lock: it names the lock to take.
  const [peek] = await db.select({ roomId: tasks.roomId, approvalId: tasks.approvalId, findingId: tasks.findingId }).from(tasks).where(and(eq(tasks.orgId, v.orgId), eq(tasks.id, id)));
  if (!peek) throw new InputError('no such task');
  // One transaction for the work on every page (Today, the weekly meeting, This week): the task, the meeting action
  // for the same finding and the plan's item move together or not at all, and a failure reaches the caller to retry.
  await db.transaction(async (tx) => {
    const x = tx as unknown as Db;
    // Lock order (server/action-lock.ts): the room's meeting-actions lock before the task's row, as createTask and
    // a meeting's own change take them, so Done on Today and a change in the meeting take turns and never deadlock.
    if (findingOfTask(peek)) await lockMeetingActions(x, v.orgId, peek.roomId);
    await moveTask(x, v, id, action, { was, expected, unversioned, plan: true });
  });
  // Did it work, and what did it save? Checked after the work is recorded, and retried on its own: a failed check
  // never undoes the step a person took (the nightly detection job reads every task again too).
  if (action === 'done' || action === 'partly') await verifyAfter(db, v.orgId);
  const [row] = await db.select().from(tasks).where(eq(tasks.id, id));
  const [mine] = await tasksFor(db, v.orgId, v.role, [row!]);
  if (!mine) throw new InputError('no such task');
  return mine;
}

/** Who may be given an approved change in a room: a teammate with the room, never a guest, and never an accountant (they keep the books). */
async function ownersFor(db: Db, orgId: string, roomId: string) {
  const rows = await db.select({ userId: memberships.userId, role: memberships.role, rooms: memberships.rooms, name: users.name, anonymous: users.isAnonymous })
    .from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.orgId, orgId));
  return rows.filter((r) => !r.anonymous && r.role !== 'accountant' && (r.rooms == null || r.rooms.includes(roomId)));
}

/** A task's title as its owner is given it (tasksFor: no name a role may not see), or null when they are not given it. */
async function titleForOwner(db: Db, orgId: string, userId: string, t: typeof tasks.$inferSelect): Promise<string | null> {
  const [m] = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)));
  if (!m) return null;
  const [seen] = await tasksFor(db, orgId, m.role, [t]);
  return seen ? seen.title : null;
}

const ownerBody = z.object({
  /** The account to hand it to; null takes it back. */
  ownerId: z.string().min(1).max(80).nullable(),
  /** The day it is due (YYYY-MM-DD); null for no date. */
  dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});

/**
 * Give an approved change to a person, by a date (Today's action list, 2026-12-10). Only a change that is still
 * under way (open, done, mismatch) moves; the person must have the room and be one this task may be shown to (a
 * coaching task never goes to someone who may not see it). The owner is told once, in the app (and by email when
 * mail is on). Refused when the task changed since it was read, as every task write is.
 */
export async function assignTask(db: Db, v: V, id: string, input: unknown, { version }: { version?: unknown } = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new InputError('no such task');
  const p = ownerBody.safeParse(input);
  if (!p.success) throw new InputError('owner must be a teammate and due a date (YYYY-MM-DD)');
  const dueOn = p.data.dueOn === null ? null : dueOnOf(p.data.dueOn);
  if (p.data.dueOn !== null && !dueOn) throw new InputError('due must be a date');
  const expected = sentVersion(version);
  let told: { userId: string; title: string; roomId: string; dueOn: string | null } | null = null;
  await db.transaction(async (tx) => {
    const [t] = await tx.select().from(tasks).where(and(eq(tasks.orgId, v.orgId), eq(tasks.id, id))).for('update');
    const [handed] = t ? await tasksFor(tx as unknown as Db, v.orgId, v.role, [t]) : [];
    if (!t || !handed) throw new InputError('no such task');
    if (v.rooms && !v.rooms.includes(t.roomId)) throw new AuthError(403, 'That room is not one of yours.');
    if (!can(v.role, 'room.write')) throw new AuthError(403, ROOM_WRITE_REFUSAL);
    if (!['open', 'done', 'mismatch'].includes(t.status)) throw new InputError('This change is finished, so it has no owner to change.');
    refuseStaleVersion(`task:${t.id}`, expected, t.version, handed);
    let owner: { userId: string; role: string } | null = null;
    if (p.data.ownerId) {
      const o = (await ownersFor(tx as unknown as Db, v.orgId, t.roomId)).find((r) => r.userId === p.data.ownerId);
      if (!o) throw new InputError('That person can’t take this: they don’t have this room.');
      const [seen] = await tasksFor(tx as unknown as Db, v.orgId, o.role, [t]);
      if (!seen) throw new InputError('That person can’t see this change, so it can’t be theirs.');
      owner = { userId: o.userId, role: o.role };
    }
    const changes: Change[] = [];
    if ((t.ownerId ?? null) !== (owner?.userId ?? null)) changes.push({ event: 'owner', from: { ownerId: t.ownerId ?? null }, to: { ownerId: owner?.userId ?? null } });
    if ((t.dueOn ?? null) !== dueOn) changes.push({ event: 'due', from: t.dueOn ?? null, to: dueOn });
    if (!changes.length) return;
    const [now] = await tx.update(tasks).set({ ownerId: owner?.userId ?? null, dueOn, version: bump(tasks.version) }).where(eq(tasks.id, id)).returning({ version: tasks.version });
    await recordEvents(tx as unknown as Db, { orgId: v.orgId, roomId: t.roomId, taskId: id }, now!.version, changes, { userId: v.userId, unversioned: expected === null });
    await tx.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'task.owner', detail: { id, roomId: t.roomId, ownerId: owner?.userId ?? null, dueOn, version: now!.version } });
    if (owner && owner.userId !== v.userId && owner.userId !== t.ownerId) told = { userId: owner.userId, title: (await tasksFor(tx as unknown as Db, v.orgId, owner.role, [t]))[0]!.title, roomId: t.roomId, dueOn };
  });
  if (told) {
    const tl = told as { userId: string; title: string; roomId: string; dueOn: string | null };
    await notify(db, { orgId: v.orgId, roomId: tl.roomId, userId: tl.userId, kind: 'task.owner', severity: 'info', link: '/today/', dedupe: `task.owner:${id}:${tl.userId}`,
      title: `Yours to make: ${tl.title}`, body: tl.dueOn ? `Due ${tl.dueOn}. Mark it made on Today once it is done.` : 'Mark it made on Today once it is done.' });
  }
  const [row] = await db.select().from(tasks).where(eq(tasks.id, id));
  const [mine] = await tasksFor(db, v.orgId, v.role, [row!]);
  return mine;
}

/**
 * A reminder to the person who has an approved change that is not made yet: once a day at most, never to yourself.
 * Says whether it was sent now or already today.
 */
export async function nudgeTask(db: Db, v: V, id: string, now = new Date()) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new InputError('no such task');
  if (!can(v.role, 'room.write')) throw new AuthError(403, ROOM_WRITE_REFUSAL);
  const [t] = await db.select().from(tasks).where(and(eq(tasks.orgId, v.orgId), eq(tasks.id, id)));
  const [handed] = t ? await tasksFor(db, v.orgId, v.role, [t]) : [];
  if (!t || !handed) throw new InputError('no such task');
  if (v.rooms && !v.rooms.includes(t.roomId)) throw new AuthError(403, 'That room is not one of yours.');
  if (t.status !== 'open') throw new InputError('Only a change that is not made yet can be nudged.');
  const { ownerId } = await ownerDue(db, t);
  if (!ownerId) throw new InputError('Give it to someone first.');
  if (ownerId === v.userId) throw new InputError('This one is yours.');
  const day = localDay(now.getTime(), DEFAULT_TZ);
  const title = await titleForOwner(db, v.orgId, ownerId, t);
  if (!title) throw new InputError('That person can’t see this change. Give it to someone else.');
  const n = await notify(db, { orgId: v.orgId, roomId: t.roomId, userId: ownerId, kind: 'task.nudge', severity: 'info', link: '/today/', dedupe: `task.nudge:${id}:${day}`,
    title: `Reminder: ${title}`, body: `${t.dueOn ? `Due ${t.dueOn}. ` : ''}Mark it made on Today once it is done.` });
  return { sent: !!n };
}

/**
 * The daily reminder (with the meeting reminders, 7 am): every approved change with its own owner that is due
 * tomorrow or sooner and not made yet. Work agreed in the weekly meeting is reminded there, so a task that leans on
 * a meeting action (no owner of its own) is left to it. One reminder per task per stage.
 */
export async function remindTaskOwners(db: Db, orgId: string, now = new Date()) {
  const today = localDay(now.getTime(), DEFAULT_TZ);
  const tomorrow = localDay(now.getTime() + 864e5, DEFAULT_TZ);
  const rows = await db.select().from(tasks).where(and(eq(tasks.orgId, orgId), eq(tasks.status, 'open'), sql`${tasks.ownerId} is not null`, sql`${tasks.dueOn} is not null`, sql`${tasks.dueOn} <= ${tomorrow}`));
  let sent = 0;
  for (const t of rows) {
    const due = String(t.dueOn);
    const late = due < today;
    const title = await titleForOwner(db, orgId, t.ownerId!, t);
    if (!title) continue;
    const n = await notify(db, { orgId, roomId: t.roomId, userId: t.ownerId, kind: 'task.due', severity: late ? 'warn' : 'info', link: '/today/',
      dedupe: `task.due:${t.id}:${late ? `late:${today}` : due}`,
      title: `${late ? 'Late' : due === today ? 'Due today' : 'Due tomorrow'}: ${title}`, body: 'Mark it made on Today once it is done. Coversight then checks the data shows it.' });
    if (n) sent++;
  }
  return { sent };
}

/** The check that follows a Done. A failure queues the detection job (it runs verifyTasks) for this group instead of failing the step. */
export async function verifyAfter(db: Db, orgId: string) {
  try {
    await verifyTasks(db, orgId);
  } catch (err) {
    console.error('verifyTasks after a task step failed; queued to retry', err instanceof Error ? err.message : err);
    try {
      const { enqueueJob } = await import('./job-queue');
      await enqueueJob(db, 'detection', { orgId });
    } catch { /* the nightly detection job reads every task again */ }
  }
}

/**
 * One task's step inside a transaction the caller holds (with the room's meeting-actions lock taken first when the
 * task is a finding's). Checks the person may act on it and that it has not moved on since they read it, moves it,
 * writes its history and the log, closes the open meeting action for the same finding, and, with `plan`, moves this
 * week's plan item. Anything refused or failing throws, and the caller's transaction undoes every write.
 */
export async function moveTask(tx: Db, v: V, id: string, action: string, { was, expected = null, unversioned = false, plan = true, where = 'on Today' }: { was?: unknown; expected?: number | null; unversioned?: boolean; plan?: boolean; where?: string } = {}) {
  const [t] = await tx.select().from(tasks).where(and(eq(tasks.orgId, v.orgId), eq(tasks.id, id))).for('update');
  // A task this role is not handed (about a person, or one that cannot be said without a name) is not there to act on, as in the list.
  const [handed] = t ? await tasksFor(tx, v.orgId, v.role, [t]) : [];
  if (!t || !handed) throw new InputError('no such task');
  if (v.rooms && !v.rooms.includes(t.roomId)) throw new AuthError(403, 'That room is not one of yours.');
  if (typeof was === 'string' && was !== t.status) throw new ConflictError('This task changed since you opened it. Check it, then try again.', { reason: 'stale_status', status: t.status, was });
  // Anything else about it moved on since they read it (its owner, its date, what the data showed): refused the way a
  // saved decision is, with the task as their role is given it now (server/task-events.ts). No version sent: accepted, and marked.
  refuseStaleVersion(`task:${t.id}`, expected, t.version, handed);
  const move = taskMove(t.status, action);
  if (!move.ok) throw new InputError(action === 'done' || action === 'partly' ? 'Only an open task can be marked done.' : move.why);
  // What the person said happened, kept apart from what the data shows (REPORTED in lib/data/task-state.js).
  const reported = action === 'reopen' ? null : { how: action, by: v.userId, at: new Date().toISOString() };
  const outcome = { ...outcomeOf(t), reported };
  const set =
    action === 'done' || action === 'partly' ? { status: 'done' as const, doneAt: new Date(), doneBy: v.userId, outcome } :
    action === 'reopen' ? { status: 'open' as const, doneAt: null, doneBy: null, note: null, outcome } :
    { status: 'cancelled' as const, outcome };
  const [now] = await tx.update(tasks).set({ ...set, version: bump(tasks.version) }).where(eq(tasks.id, id)).returning({ version: tasks.version });
  await recordEvents(tx, { orgId: v.orgId, roomId: t.roomId, taskId: id }, now!.version, [{ event: 'status', from: t.status, to: move.to }], { userId: v.userId, unversioned });
  await tx.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: `task.${action}`, detail: { id, roomId: t.roomId, from: t.status, to: move.to, version: now!.version, ...(unversioned ? { unversioned: true } : {}) } });
  // One state for the work (loop audit, stage 4): the meeting action for the same finding takes the same step, and so
  // does the plan's item, in this transaction.
  const status = action === 'done' || action === 'partly' ? 'done' : action === 'reopen' ? null : 'cancelled';
  const findingId = findingOfTask(t);
  if (!status || !findingId) return;
  const [a] = await tx.select().from(meetingActions).where(and(eq(meetingActions.orgId, v.orgId), eq(meetingActions.roomId, t.roomId), eq(meetingActions.sourceKey, `finding:${findingId}`), eq(meetingActions.status, 'open')));
  if (a) {
    const at = new Date();
    const history = [...((a.history as unknown[]) ?? []), { at: at.toISOString(), by: 'Coversight', event: status === 'done' ? 'done (ticked off on Today)' : 'cancelled (on Today)', detail: action === 'partly' ? 'partly made' : action === 'decline' ? 'declined' : action === 'supersede' ? 'replaced by another change' : undefined }];
    await moveAction(tx, a, { status, closedAt: at, updatedAt: at, history }, { userId: v.userId, fromTask: true });
  }
  if (plan && (status === 'done' || action === 'decline' || action === 'supersede')) {
    await planFollows(tx, { orgId: v.orgId, roomId: t.roomId, findingId, to: status === 'done' ? 'done' : 'dropped', userId: v.userId, where });
  }
}

/** The notes verifyTasks raises (`task.verified:<task id>`, `task.mismatch:<task id>`): their title and body are written from the stored task. */
const TASK_NOTE = /^task\.(?:verified|mismatch):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
/** A money figure. Nothing on a staffing change is in dollars except pay. */
const MONEY = /\p{Sc}\s?\d/u;
type TaskNote = { id: string; kind: string; dedupe: string | null; title: string; body: string };

/**
 * Notes about a task as one role reads them (review finding 1, 2026-12-04). A note is stored once for the room,
 * with the stored task's words ("Clock-ins match: Start Diana at 5 pm…", "Diana clocked in at 5 pm…"), so it is
 * shaped where it is read and where it is mailed (server/notify.ts), never where it is written.
 *
 * There is no second rule: the note's title and body ride through tasksFor in the task's own title and note, so
 * what a role is told about a task in a note is what it is told on the task (shapeTask in lib/data/people.js).
 *  - `staff.names`: every note as stored (the map is empty).
 *  - without it: a note of a task this role is not handed is not handed either (null); so is one whose task is
 *    gone, and a staffing note that shows a money figure (pay). Without `schedule.names` the person is said by
 *    their job, or the note is left out when it cannot be said without the name.
 * Returns only the notes that change: id → the words to show, or null for "not for this role".
 */
export async function taskNotesFor(db: Db, orgId: string, role: string | null | undefined, notes: TaskNote[]): Promise<Map<string, { title: string; body: string } | null>> {
  const out = new Map<string, { title: string; body: string } | null>();
  if (role === undefined || seesStaffTasks(role)) return out;
  const mine = notes.flatMap((n) => { const m = n.kind.startsWith('task.') ? TASK_NOTE.exec(n.dedupe ?? '') : null; return m ? [{ n, taskId: m[1]!.toLowerCase() }] : []; });
  if (!mine.length) return out;
  const rows = await db.select().from(tasks).where(and(eq(tasks.orgId, orgId), inArray(tasks.id, [...new Set(mine.map((x) => x.taskId))])));
  const byId = new Map(rows.map((t) => [t.id, t]));
  const asTasks = mine.flatMap(({ n, taskId }) => { const t = byId.get(taskId); return t ? [{ ...t, id: n.id, title: n.title, note: n.body }] : []; });
  const handed = new Map((await tasksFor(db, orgId, role, asTasks)).map((t) => [t.id, t]));
  for (const { n, taskId } of mine) {
    const t = byId.get(taskId), said = handed.get(n.id);
    const body = said?.note ?? '';
    if (!t || !said || (t.approvalId.startsWith('shift:') && MONEY.test(`${said.title} ${body}`))) out.set(n.id, null);
    else if (said.title !== n.title || body !== n.body) out.set(n.id, { title: said.title, body });
  }
  return out;
}

const GRACE_DAYS = 7;

const outcomeOf = (t: { outcome?: unknown }) => (t.outcome && typeof t.outcome === 'object' ? (t.outcome as Record<string, unknown>) : {});
/** Whose move it is when a test could not start: the system's (it tries again) or a person's (data to add, a test to stop). */
const PERSON_FIXES = /already running|needs at least|Enter |Pick a dish|reads zero|hourly pay/;
export type MeasureStep = { status: 'started'; windowId: string; at: string } | { status: 'failed'; reason: string; who: 'system' | 'person'; at: string };
/**
 * Start the test a verified change leads to, and say what happened as the task's measurement step. A test already
 * stored on the task is never started again (a retry or a second night returns it). Only a stored test id is "started".
 */
async function measureStep(db: Db, orgId: string, t: typeof tasks.$inferSelect, dish: string): Promise<MeasureStep> {
  const had = outcomeOf(t).measure as MeasureStep | undefined;
  if (had?.status === 'started') return had;
  const at = new Date().toISOString();
  try {
    const w = await startWindow(db, { orgId, userId: t.doneBy ?? t.createdBy ?? null, rooms: null }, { roomId: t.roomId, lever: 'menu_margin', dish });
    return { status: 'started', windowId: w.id, at };
  } catch (err) {
    const reason = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    return { status: 'failed', reason, who: err instanceof InputError && PERSON_FIXES.test(reason) ? 'person' : 'system', at };
  }
}

/** What the data showed, without the time it was read: the nightly check reads it again every night, and the same reading is not a change. */
const shown = (t: { note?: string | null; outcome?: unknown }) => {
  const { at: _at, ...outcome } = (t.outcome && typeof t.outcome === 'object' ? t.outcome : {}) as Record<string, unknown>;
  void _at;
  return { note: t.note ?? null, outcome: t.outcome == null ? null : outcome };
};
type Checked = { status?: 'verified' | 'mismatch'; checkedAt?: Date; note?: string | null; outcome?: unknown };
/**
 * Write what the nightly check found on a task. A new status, or a different reading of the data, is a change: the
 * version moves and the history says what moved, as the system's own line (server/task-events.ts). The same reading
 * again only refreshes the time it was read, and the version stays, so a person's tab is not made stale by it.
 */
async function checked(db: Db, t: typeof tasks.$inferSelect, set: Checked) {
  const changes: Change[] = [];
  if (set.status && set.status !== t.status) changes.push({ event: 'status', from: t.status, to: set.status });
  const [before, after] = [shown(t), shown({ note: 'note' in set ? set.note : t.note, outcome: 'outcome' in set ? set.outcome : t.outcome })];
  if (!sameValue(before, after)) changes.push({ event: 'evidence', from: before, to: after });
  if (!changes.length) { await db.update(tasks).set(set).where(eq(tasks.id, t.id)); return; }
  await db.transaction(async (tx) => {
    const [now] = await tx.update(tasks).set({ ...set, version: bump(tasks.version) }).where(eq(tasks.id, t.id)).returning({ version: tasks.version });
    if (now) await recordEvents(tx as unknown as Db, { orgId: t.orgId, roomId: t.roomId, taskId: t.id }, now.version, changes, { userId: null, system: true });
  });
}

/**
 * One task's history for a person who may see the task: who changed what, when, from what to what (created, owner,
 * due, status, steps, evidence), oldest first, with its version, owner and due date as they are read now. A task
 * this role is not handed (a `staff:…` coaching task, a finding about one person: tasksFor) is "no such task", as
 * it is when they try to change it. Without `staff.names`, what the data showed is said to have changed but not
 * shown (a note can name a person, an outcome can carry pay), and an owner the group's data names reads "A team member".
 */
export async function taskHistory(db: Db, v: Pick<Viewer, 'orgId' | 'role' | 'rooms'>, id: unknown) {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new InputError('no such task');
  const [t] = await db.select().from(tasks).where(and(eq(tasks.orgId, v.orgId), eq(tasks.id, id)));
  if (!t || !(await tasksFor(db, v.orgId, v.role, [t])).length) throw new InputError('no such task');
  if (v.rooms && !v.rooms.includes(t.roomId)) throw new AuthError(403, 'That room is not one of yours.');
  const full = seesStaffTasks(v.role);
  // Everyone the group's data names, in any room; when that cannot be read, any name is held back.
  const name = await ownerSayer(db, v.orgId, v.role);
  const now = await ownerDue(db, t);
  return { id: t.id, version: t.version, status: t.status, owner: now.owner ? name(now.owner) : null, due: now.due, history: await historyOf(db, v.orgId, { taskId: t.id }, { name, evidence: full }) };
}

/**
 * Check done tasks against the data (run nightly, and when a task is ticked off).
 * Verified: the data shows the change. Mismatch: a full week of data after Done
 * still doesn't. A verified price change opens a test window on that dish.
 */
export async function verifyTasks(db: Db, orgId: string) {
  // Open staffing changes are read too: clock-ins can show a change was made before anyone ticks it off.
  // Picked in SQL: a group's open price and menu tasks are never loaded here.
  const open = await db.select().from(tasks).where(and(eq(tasks.orgId, orgId), or(inArray(tasks.status, ['done', 'mismatch']), and(eq(tasks.status, 'open'), sql`${tasks.expect}->>'type' = 'shift'`))));
  // A verified price change whose test could not start on the system's side is tried again each night.
  const retry = await db.select().from(tasks).where(and(eq(tasks.orgId, orgId), eq(tasks.status, 'verified'), sql`${tasks.outcome}->'measure'->>'status' = 'failed'`, sql`${tasks.outcome}->'measure'->>'who' = 'system'`));
  for (const t of retry) {
    const e = t.expect as { type: string; dish?: string };
    if (e.type !== 'price' || !e.dish) continue;
    const measure = await measureStep(db, orgId, t, e.dish);
    await checked(db, t, { outcome: { ...outcomeOf(t), measure } });
    if (measure.status === 'started') await notify(db, { orgId, roomId: t.roomId, kind: 'task.measured', severity: 'good', link: '/windows/', dedupe: `task.measured:${t.id}`, title: `Test started: ${t.title}`, body: 'Its 28-day test has started.' });
  }
  if (!open.length) return { checked: 0, verified: [], mismatched: [] };
  const loaded = await loadDataset(db, orgId);
  const verified: string[] = [], mismatched: string[] = [];
  for (const t of open) {
    const room = loaded?.ds.rooms[t.roomId];
    if ((t.expect as { type?: string } | null)?.type === 'shift') {
      // A staffing change is confirmed from the clock-ins entered for that shift, as soon as they're in.
      const outcome = staffingOutcome(t, room);
      const chk = shiftCheck(t, room);
      // What the person said (reported) stays beside what the clock-ins showed.
      const said = outcomeOf(t).reported ? { reported: outcomeOf(t).reported } : {};
      const brief = outcome ? { ...said, result: outcome.result, clock: outcome.clock, observed: outcome.observed, guard: outcome.guard, qualified: outcome.qualified, at: new Date().toISOString() } : null;
      if (!chk) { if (brief) await checked(db, t, { outcome: brief }); continue; }
      const status = chk.ok ? 'verified' as const : 'mismatch' as const;
      if (status === t.status) { await checked(db, t, { outcome: brief, note: chk.note }); continue; }
      (chk.ok ? verified : mismatched).push(t.id);
      await checked(db, t, { status, checkedAt: new Date(), note: chk.note, outcome: brief });
      await db.insert(auditLog).values({ orgId, userId: null, action: `task.${chk.ok ? 'verified' : 'mismatch'}`, detail: { id: t.id, roomId: t.roomId, from: 'clock-ins' } });
      await notify(db, { orgId, roomId: t.roomId, kind: chk.ok ? 'task.verified' : 'task.mismatch', severity: chk.ok ? 'good' : 'warn', link: '/today/', dedupe: `task.${status}:${t.id}`,
        title: chk.ok ? `Clock-ins match: ${t.title}` : `Clock-ins don’t match yet: ${t.title}`, body: chk.note });
      continue;
    }
    if ((t.expect as { type?: string } | null)?.type === 'made') {
      // A supplier, waste, count, delivery or kitchen fix: read from the data that came in after it was marked done.
      const res = t.doneAt ? checkMade(t.expect, room, t.doneAt) : { ok: null, note: '' };
      if (res.ok === null) continue;
      const status = res.ok ? 'verified' as const : 'mismatch' as const;
      if (status === t.status) continue;
      (res.ok ? verified : mismatched).push(t.id);
      await checked(db, t, { status, checkedAt: new Date(), note: res.note });
      await db.insert(auditLog).values({ orgId, userId: null, action: `task.${status}`, detail: { id: t.id, roomId: t.roomId, from: (t.expect as { check?: string }).check } });
      await notify(db, { orgId, roomId: t.roomId, kind: `task.${status}`, severity: res.ok ? 'good' : 'warn', link: '/today/', dedupe: `task.${status}:${t.id}`,
        title: res.ok ? `The data shows it: ${t.title}` : `The data doesn’t show it yet: ${t.title}`, body: res.note });
      continue;
    }
    const ok = checkExpect(t.expect, room);
    if (ok === null) continue;
    const dataEnd = room?.fromToast?.end ? Date.parse(`${room.fromToast.end}T23:59:59Z`) : 0;
    if (ok) {
      verified.push(t.id);
      const e = t.expect as { type: string; dish?: string };
      // The measurement step is durable: "Test started" is said only once the test's id is stored on the task.
      const measure = e.type === 'price' && e.dish ? await measureStep(db, orgId, t, e.dish) : null;
      await checked(db, t, { status: 'verified', checkedAt: new Date(), note: `Toast data to ${room.fromToast.end} shows the new price.`, ...(measure ? { outcome: { ...outcomeOf(t), measure } } : {}) });
      await db.insert(auditLog).values({ orgId, userId: null, action: 'task.verified', detail: { id: t.id, roomId: t.roomId, measure } });
      await notify(db, { orgId, roomId: t.roomId, kind: 'task.verified', severity: 'good', link: '/windows/', dedupe: `task.verified:${t.id}`, title: `Confirmed in Toast: ${t.title}`,
        body: !measure ? 'Guests are paying the new price.' : measure.status === 'started' ? 'Guests are paying the new price. Its 28-day test has started.' : `Guests are paying the new price. Its 28-day test has not started: ${measure.reason} ${measure.who === 'person' ? 'A person needs to fix this.' : 'Coversight tries again tonight.'}` });
    } else if (t.doneAt && dataEnd >= t.doneAt.getTime() + GRACE_DAYS * 864e5 && t.status !== 'mismatch') {
      mismatched.push(t.id);
      await checked(db, t, { status: 'mismatch', checkedAt: new Date(), note: `Toast data to ${room.fromToast.end} still shows the old price. Check it was published.` });
      await db.insert(auditLog).values({ orgId, userId: null, action: 'task.mismatch', detail: { id: t.id, roomId: t.roomId } });
      await notify(db, { orgId, roomId: t.roomId, kind: 'task.mismatch', severity: 'warn', link: '/today/', dedupe: `task.mismatch:${t.id}`, title: `Not showing in Toast yet: ${t.title}`, body: `It was marked done, but a week of Toast data later guests still pay the old price. Check the change was published in ${t.system}.` });
    }
  }
  return { checked: open.length, verified, mismatched };
}
