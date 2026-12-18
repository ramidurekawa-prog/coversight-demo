// The activity feed on System: the org's audit log in plain words, newest first.
import { and, desc, eq, inArray, like, ne, not, notLike, or, sql } from 'drizzle-orm';

import type { Db } from './db/client';
import { callAbout, groupPeople, namesAnyone, noteAbout } from '../lib/data/people.js';
import { TITLED_KEYS } from './actions';
import { actions, auditLog, users } from './db/schema';
import { loadDataset } from './dataset';
import { can, type Viewer } from './session';

const WORDS: Record<string, string> = {
  'input.committed': 'entered data', 'input.undone': 'undid an entry', 'input.reset': 'reset every hand-entered row',
  'window.started': 'started a test', 'window.stopped': 'stopped a test', 'window.verified': 'test verified', 'window.rejected': 'test not proven', 'window.reversed': 'verified result reversed',
  'task.created': 'approved a change', 'task.done': 'made an approved change', 'task.verified': 'change confirmed in Toast', 'task.mismatch': 'change not showing in Toast', 'task.reopen': 'reopened a task', 'task.cancel': 'cancelled a task',
  'invite.created': 'created an invite', 'invite.accepted': 'joined the group', 'invite.revoked': 'revoked an invite', 'member.updated': 'changed someone’s role', 'member.removed': 'removed someone',
  'org.created': 'created the group', 'org.exported': 'downloaded the group’s data', 'invoice.finalized': 'finalized an invoice', 'email.drafted': 'drafted an email',
};

/**
 * A saved decision in the key's own plain words, for a line whose summary is not shown (see `held` below).
 * These are the keys Sous writes with a move's title or a note's text in the summary.
 */
const KEY_WORDS: Record<string, string> = {
  'sous.learn': 'acted on a suggestion from Sous', 'brain.signals': 'answered a suggestion from Sous', 'sous.notes': 'told Sous something to remember',
  sous: 'answered something Sous noticed', 'sous.calls': 'logged consultant calls',
};

/** Group decisions that hold the books: the package, prices, GL accounts, the fiscal calendar. */
const BOOKS_ACTIONS = ['action.billing', 'action.pricing', 'action.glmap', 'action.accountant.calendar'];

/**
 * A line's room is the `roomId` in its detail. Every line about a room carries one; a task or test
 * line stored before that is placed by its task's or test's room. A line with no room is a group line.
 *
 * What a viewer's feed holds, beyond the room filter:
 *  - a person's own settings (room `user:<id>`) only for that person;
 *  - invoice lines and decisions about the books only with `books.view`;
 *  - any other line with no room (invites, role changes, removals, the export, sign-in rules)
 *    only with `group.manage`, or when the viewer did it themselves;
 *  - notes about people (`staff.notes`) only with `staff.names`;
 *  - a saved decision's summary is somebody's words or a move's title ("Sous: chose Move 4 hours off Iris’s week
 *    before Sunday", "Sous: remembered: Iris never works Sundays", "Sous: chose Have a private word with the
 *    server"). Without `staff.names` the line stays, so the feed still says that something was decided and by whom,
 *    but in the key's plain words, when:
 *      - its summary says the name of someone the group names (in any room), or the names cannot be read;
 *      - it is a line that carries a call's title (TITLED_KEYS) and was not tied, where it was written, to a call
 *        that is about nobody (`person: false` in its detail, decided by the call's id: server/actions.ts
 *        aboutCall, server/ai/sous.ts talkSous). The title is never matched: one choice keeps its id while its
 *        title changes with whose pattern it is. A line written before lines were tied is said plainly;
 *      - any other line's summary carries the title of a call the room's log holds back from that role.
 *    This reads the dataset for who the group names and the stored call logs; it never derives a room.
 */
export async function activity(db: Db, v: Pick<Viewer, 'orgId' | 'rooms' | 'role' | 'userId'>, limit = 40) {
  // Every filter runs in SQL, before the limit: a busy room next door, or lines hidden from this role, can't empty a reader's feed.
  // A line about a task or a test written before its room was put in the detail is placed by looking the task or test up by its id.
  const room = sql<string>`coalesce(${auditLog.detail}->>'roomId', case
    when ${auditLog.action} like 'task.%' then (select t.room_id from tasks t where t.org_id = ${auditLog.orgId} and t.id::text = ${auditLog.detail}->>'id')
    when ${auditLog.action} like 'window.%' then (select w.room_id from test_windows w where w.org_id = ${auditLog.orgId} and w.id::text = ${auditLog.detail}->>'id')
    when ${auditLog.action} = 'meeting.taken_over' then (select m.room_id from meeting_sessions m where m.org_id = ${auditLog.orgId} and m.id::text = ${auditLog.detail}->>'meetingId')
  end, '')`;
  const scope = !v.rooms ? undefined : v.rooms.length ? or(eq(room, ''), inArray(room, v.rooms)) : eq(room, '');
  const person = or(notLike(room, 'user:%'), eq(room, `user:${v.userId}`));
  const booksLine = or(like(auditLog.action, 'invoice.%'), inArray(auditLog.action, BOOKS_ACTIONS))!;
  const books = can(v.role, 'books.view') ? undefined : not(booksLine);
  const group = can(v.role, 'group.manage') ? undefined : or(ne(room, ''), booksLine, eq(auditLog.userId, v.userId));
  const people = can(v.role, 'staff.names') ? undefined : ne(auditLog.action, 'action.staff.notes');
  const rows = await db.select({ action: auditLog.action, detail: auditLog.detail, at: auditLog.at, who: users.name, guest: users.isAnonymous, room })
    .from(auditLog).leftJoin(users, eq(users.id, auditLog.userId)).where(and(eq(auditLog.orgId, v.orgId), scope, person, books, group, people)).orderBy(desc(auditLog.at)).limit(limit);
  const held = can(v.role, 'staff.names') ? null : await heldSummaries(db, v.orgId, rows.filter((r) => r.action.startsWith('action.') && (r.detail as { summary?: string })?.summary).map((r) => r.room));
  return rows
    .map((r) => {
      const d = r.detail as { summary?: string; person?: unknown };
      const key = r.action.slice(7);
      const plain = r.action.startsWith('action.') && d.summary && held?.(r.room, key, d.summary, d.person);
      const what = plain ? KEY_WORDS[key] ?? 'made a decision' : r.action.startsWith('action.') ? (d.summary ? `decided: ${d.summary}` : KEY_WORDS[key] ?? 'changed a setting') : WORDS[r.action] ?? r.action;
      return { at: r.at, who: r.who ? (r.guest ? 'You (guest)' : r.who) : 'Coversight', what, room: r.room || null };
    });
}

/**
 * For a role that is not given people: is this decision's line held to plain words? Asked per line as
 * (room, key, summary, the `person` answer kept in its detail). The rules are the three in activity()'s note.
 * Null when no line has a summary, so nothing is loaded.
 */
async function heldSummaries(db: Db, orgId: string, rooms: string[]) {
  if (!rooms.length) return null;
  const ids = [...new Set(rooms.filter((r) => r && !r.startsWith('user:')))];
  const [full, logs] = await Promise.all([
    loadDataset(db, orgId),
    ids.length ? db.selectDistinctOn([actions.roomId], { roomId: actions.roomId, value: actions.value }).from(actions)
      .where(and(eq(actions.orgId, orgId), eq(actions.key, 'sous.calls'), inArray(actions.roomId, ids))).orderBy(actions.roomId, desc(actions.at), desc(actions.id)) : Promise.resolve([]),
  ]);
  // Everyone the group names, in every room (a full read, for the names only): a line in one room can name someone on another room's team.
  const everyone = groupPeople(full?.ds) as string[] | null;
  // A group line (no room) is read against everyone too; a room the dataset does not hold cannot be read, so its lines are held.
  const of = (room: string): string[] | null => (!room || full?.ds.rooms[room] ? everyone : null);
  const titles = new Map<string, string[]>();
  for (const l of logs) titles.set(l.roomId, (Array.isArray(l.value) ? (l.value as { title?: unknown }[]) : []).filter((c) => callAbout(c, of(l.roomId))).map((c) => String(c.title ?? '')).filter((t) => t.length >= 8));
  return (room: string, key: string, summary: string, person?: unknown) => {
    if (room.startsWith('user:')) return false;
    const who = of(room);
    if (!who) return true;
    if (key === 'sous.notes' ? noteAbout({ text: summary }, who) : namesAnyone([summary], who)) return true;
    // A line that carries a call's title is given its words only when it was tied, where it was written, to a call
    // that is not about one person. One with no answer (written before lines were tied, or about a call the log
    // did not hold then) cannot be told apart from a one-person choice by its words, so it is said plainly.
    if (TITLED_KEYS.includes(key)) return person !== false;
    return (titles.get(room) ?? []).some((t) => summary.includes(t));
  };
}
