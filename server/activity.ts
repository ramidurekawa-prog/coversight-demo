// The activity feed on System: the org's audit log in plain words, newest first.
import { and, desc, eq, inArray, like, ne, not, notLike, or, sql } from 'drizzle-orm';

import type { Db } from './db/client';
import { auditLog, users } from './db/schema';
import { can, type Viewer } from './session';

const WORDS: Record<string, string> = {
  'input.committed': 'entered data', 'input.undone': 'undid an entry', 'input.reset': 'reset every hand-entered row',
  'window.started': 'started a test', 'window.stopped': 'stopped a test', 'window.verified': 'test verified', 'window.rejected': 'test not proven', 'window.reversed': 'verified result reversed',
  'task.created': 'approved a change', 'task.done': 'made an approved change', 'task.verified': 'change confirmed in Toast', 'task.mismatch': 'change not showing in Toast', 'task.reopen': 'reopened a task', 'task.cancel': 'cancelled a task',
  'invite.created': 'created an invite', 'invite.accepted': 'joined the group', 'invite.revoked': 'revoked an invite', 'member.updated': 'changed someone’s role', 'member.removed': 'removed someone',
  'org.created': 'created the group', 'org.exported': 'downloaded the group’s data', 'invoice.finalized': 'finalized an invoice', 'email.drafted': 'drafted an email',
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
 *  - notes about people (`staff.notes`) only with `staff.names`.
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
  return rows
    .map((r) => {
      const d = r.detail as { summary?: string };
      const what = r.action.startsWith('action.') ? `decided: ${d.summary || r.action.slice(7)}` : WORDS[r.action] ?? r.action;
      return { at: r.at, who: r.who ? (r.guest ? 'You (guest)' : r.who) : 'Coversight', what, room: r.room || null };
    });
}
