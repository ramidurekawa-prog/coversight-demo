// Notifications and the outbox. Something worth knowing becomes an in-app
// notification for everyone who can see that room; anyone whose alert
// settings ask for email gets an email queued. The outbox sends through
// Resend when RESEND_API_KEY and MAIL_FROM are set; otherwise each email is
// kept as "skipped: no provider", visible on the System screen, so turning
// email on later is one setting and nothing is lost silently.
import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, ne, notExists, notInArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from './db/client';
import { actions, auditLog, dailyDays, inputs, memberships, notificationReads, notifications, orgs, outbox, posDays, users } from './db/schema';
import { InputError } from './org';
import { rolesWith } from '../lib/auth/roles.js';
import { AuthError, can, type Viewer } from './session';
import { taskNotesFor } from './tasks';

export type Note = { orgId: string; roomId?: string | null; kind: string; severity?: 'info' | 'good' | 'warn'; title: string; body?: string; link?: string; dedupe?: string; userId?: string | null };

type Alerts = { push: boolean; sms: boolean; email: boolean; onePerService: boolean; quiet: boolean };
const DEFAULT_ALERTS: Alerts = { push: true, sms: true, email: false, onePerService: true, quiet: true };
const TZ = 'America/Los_Angeles';
const appUrl = (path: string) => {
  const base = process.env.BETTER_AUTH_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:3000');
  return new URL(path, base).toString();
};

/** Alert settings for a room (the Fences & alerts screen), newest saved value. */
async function alertsFor(db: Db, orgId: string, roomId: string | null): Promise<Alerts> {
  if (!roomId) return DEFAULT_ALERTS;
  const [row] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, 'fences'))).orderBy(desc(actions.at)).limit(1);
  return { ...DEFAULT_ALERTS, ...((row?.value as { al?: Partial<Alerts> } | null)?.al ?? {}) };
}

/**
 * Kinds that are not for everyone who sees the room. An invoice note carries the invoice's total, so it
 * goes to the roles that may see the books. The weekly group roll-up carries every room's figures, so it
 * goes to people who see every room. An escalation is about one room and is sent with that room, so the
 * room filter decides; one stored before that (no room) is still read as a roll-up. A note about the
 * team (someone joined) is a group line, for the roles that manage the group, as in the activity feed.
 * The bell, read marks and email all use this one rule.
 */
const BOOKS_KIND = 'invoice.';
const TEAM_KIND = 'team.';
const ALL_ROOMS_KINDS = ['portfolio.weekly'];
/** Sent with no room before escalations carried one. */
const ROOMLESS_ROLLUP = 'portfolio.escalation';
const rollUp = (kind: string, roomId: string | null | undefined) => ALL_ROOMS_KINDS.includes(kind) || (kind === ROOMLESS_ROLLUP && !roomId);
/**
 * Open work left with no owner in a room (server/handover.ts) is also for the managers of that room who are given
 * names: its GM and regional manager. Never a floor manager or the accountant (founder decision (c), 2026-12-08).
 */
const UNOWNED_KIND = 'team.unowned';
const roomManager = (who: { role: string; rooms: string[] | null }, roomId: string | null) =>
  !!roomId && can(who.role, 'staff.names') && (who.rooms == null || who.rooms.includes(roomId));
export const seesKind = (kind: string, who: { role: string; rooms: string[] | null }, roomId: string | null = null) =>
  (!kind.startsWith(BOOKS_KIND) || can(who.role, 'books.view'))
  && (!rollUp(kind, roomId) || who.rooms == null)
  && (!kind.startsWith(TEAM_KIND) || can(who.role, 'group.manage') || (kind === UNOWNED_KIND && roomManager(who, roomId)));

/** Members who can see this room and this kind of note, with a real (non-guest) email. */
async function recipients(db: Db, orgId: string, roomId: string | null, kind: string) {
  const rows = await db.select({ userId: memberships.userId, role: memberships.role, rooms: memberships.rooms, email: users.email, anonymous: users.isAnonymous })
    .from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.orgId, orgId));
  return rows.filter((r) => !r.anonymous && (can(r.role, 'group.manage') || !roomId || !r.rooms || r.rooms.includes(roomId)) && seesKind(kind, { role: r.role, rooms: r.rooms ?? null }, roomId));
}

/** Hours 10 pm – 7 am Pacific are quiet when the room asks for it. */
export function isQuiet(now = new Date()) {
  const h = +new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: TZ }).format(now);
  return h >= 22 || h < 7;
}

/**
 * Notes whose words come from a room's figures (what Coversight found, noticed or ranks).
 * A real group's room that has no data of its own yet still stands on sample structure,
 * so nothing found there is the group's: these are held until the room has data.
 * Notes about what people did (a card handed over, a teammate joining, a sync that stopped) always go.
 */
const FROM_FIGURES = (kind: string) => kind === 'week' || ['portfolio.', 'trends.', 'agent.'].some((p) => kind.startsWith(p)) || kind === 'sous.noticed' || kind === 'sous.talk';

/** The rooms of a group that hold data of their own. Null for a sample group: every room is the sample's, and says so. */
export async function roomsWithOwnData(db: Db, orgId: string): Promise<Set<string> | null> {
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
  if (!org || org.sample) return null;
  const [a, b, c] = await Promise.all([
    db.selectDistinct({ roomId: inputs.roomId }).from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.undone, false))),
    db.selectDistinct({ roomId: posDays.roomId }).from(posDays).where(eq(posDays.orgId, orgId)),
    db.selectDistinct({ roomId: dailyDays.roomId }).from(dailyDays).where(eq(dailyDays.orgId, orgId)),
  ]);
  return new Set([...a, ...b, ...c].map((r) => r.roomId));
}

export async function notify(db: Db, n: Note) {
  if (FROM_FIGURES(n.kind)) {
    const own = await roomsWithOwnData(db, n.orgId);
    // One room: it needs its own data. The whole group: at least one room does.
    if (own && (n.roomId ? !own.has(n.roomId) : own.size === 0)) return null;
  }
  const [row] = await db.insert(notifications).values({
    orgId: n.orgId, roomId: n.roomId ?? null, userId: n.userId ?? null, kind: n.kind, severity: n.severity ?? 'info', title: n.title.slice(0, 200), body: (n.body ?? '').slice(0, 2000), link: n.link ?? null, dedupe: n.dedupe ?? null,
  }).onConflictDoNothing().returning();
  if (!row) return null; // already told
  const al = await alertsFor(db, n.orgId, n.roomId ?? null);
  if (al.email) {
    // The words each role is mailed: a note about a task is said as that role is given the task, or not sent (taskNotesFor).
    const byRole = new Map<string, { title: string; body: string } | null>();
    const saidTo = async (role: string) => {
      if (!byRole.has(role)) { const changed = await taskNotesFor(db, n.orgId, role, [row]); byRole.set(role, changed.has(row.id) ? changed.get(row.id)! : { title: row.title, body: row.body }); }
      return byRole.get(role)!;
    };
    // A note for one person (a card handed to them) emails only that person.
    for (const r of (await recipients(db, n.orgId, n.roomId ?? null, n.kind)).filter((r) => !n.userId || r.userId === n.userId)) {
      const said = await saidTo(r.role);
      if (!said) continue; // not for this role: it is not in their bell either
      if (al.onePerService && n.roomId && !n.userId) {
        const [recent] = await db.select({ id: outbox.id }).from(outbox).innerJoin(notifications, eq(notifications.id, outbox.notificationId))
          .where(and(eq(outbox.toUserId, r.userId), eq(notifications.roomId, n.roomId), gt(outbox.createdAt, new Date(Date.now() - 4 * 36e5)))).limit(1);
        if (recent) continue; // it's in the bell; no second email within 4 hours
      }
      await db.insert(outbox).values({
        orgId: n.orgId, notificationId: row.id, channel: 'email', kind: n.kind, toAddress: r.email, toUserId: r.userId,
        subject: `Coversight: ${said.title}`, body: `${said.body}${row.link ? `\n\nOpen in Coversight: ${appUrl(row.link)}` : ''}`, status: al.quiet && isQuiet() ? 'held' : 'queued',
      });
    }
  }
  return row;
}

/** Send what's due. Returns counts; never throws for a provider failure. */
export async function deliverOutbox(db: Db, { now = new Date(), fetchImpl = fetch }: { now?: Date; fetchImpl?: typeof fetch } = {}) {
  const key = process.env.RESEND_API_KEY, from = process.env.MAIL_FROM;
  const due = await db.select().from(outbox).where(and(eq(outbox.channel, 'email'), or(eq(outbox.status, 'queued'), isQuiet(now) ? sql`false` : eq(outbox.status, 'held')))).limit(100);
  let sent = 0, skipped = 0, failed = 0;
  for (const m of due) {
    if (!m.toAddress) continue;
    if (!key || !from) {
      await db.update(outbox).set({ status: 'skipped', error: 'No email provider configured (RESEND_API_KEY, MAIL_FROM).' }).where(eq(outbox.id, m.id));
      skipped++;
      continue;
    }
    try {
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from, to: [m.toAddress], subject: m.subject, text: m.body }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!res.ok) throw new Error(body.message || `Resend ${res.status}`);
      await db.update(outbox).set({ status: 'sent', providerId: body.id ?? null, sentAt: new Date(), error: null }).where(eq(outbox.id, m.id));
      sent++;
    } catch (err) {
      await db.update(outbox).set({ status: 'failed', error: (err instanceof Error ? err.message : String(err)).slice(0, 300) }).where(eq(outbox.id, m.id));
      failed++;
    }
  }
  return { due: due.length, sent, skipped, failed };
}

type Reader = Pick<Viewer, 'orgId' | 'userId' | 'rooms' | 'role'>;
/** What a viewer may see: room notes for the rooms they see, person notes only for that person, and each kind only for the roles it is for (seesKind, in SQL). */
function scopeFor(v: Reader) {
  const mine = or(isNull(notifications.userId), eq(notifications.userId, v.userId));
  const rooms = !v.rooms ? undefined : v.rooms.length ? or(isNull(notifications.roomId), inArray(notifications.roomId, v.rooms)) : isNull(notifications.roomId);
  const books = can(v.role, 'books.view') ? undefined : sql`${notifications.kind} not like ${`${BOOKS_KIND}%`}`;
  const rollup = v.rooms == null ? undefined : and(notInArray(notifications.kind, ALL_ROOMS_KINDS), or(ne(notifications.kind, ROOMLESS_ROLLUP), isNotNull(notifications.roomId)));
  // A room's GM or regional manager also reads the work-left-without-an-owner note of their own rooms (seesKind; rooms above).
  const team = can(v.role, 'group.manage') ? undefined
    : can(v.role, 'staff.names') ? and(or(sql`${notifications.kind} not like ${`${TEAM_KIND}%`}`, and(eq(notifications.kind, UNOWNED_KIND), isNotNull(notifications.roomId))))
      : sql`${notifications.kind} not like ${`${TEAM_KIND}%`}`;
  return and(eq(notifications.orgId, v.orgId), mine, rooms, books, rollup, team);
}
const unreadBy = (db: Db, userId: string) => notExists(db.select().from(notificationReads).where(and(eq(notificationReads.notificationId, notifications.id), eq(notificationReads.userId, userId))));

/** The kinds whose words are written from a stored task (server/tasks.ts verifyTasks). */
const TASK_KINDS = ['task.verified', 'task.mismatch', 'task.held'];

/**
 * A viewer's scope with the task notes this role is not handed taken out, and the words of the ones it is
 * handed differently (server/tasks.ts taskNotesFor: no name for a role without `schedule.names`, no pay for one
 * without `staff.names`). A note is stored once for the room, so this is worked out per reader. The bell's
 * list, its unread count and the read marks all take this one scope, so a note a role is not shown is not
 * counted for it and cannot be marked by it. A role with `staff.names` reads nothing extra.
 */
async function readerScope(db: Db, v: Reader) {
  const scope = scopeFor(v);
  if (can(v.role, 'staff.names')) return { scope, said: new Map<string, { title: string; body: string } | null>() };
  const notes = await db.select({ id: notifications.id, kind: notifications.kind, dedupe: notifications.dedupe, title: notifications.title, body: notifications.body })
    .from(notifications).where(and(scope, inArray(notifications.kind, TASK_KINDS)));
  const said = notes.length ? await taskNotesFor(db, v.orgId, v.role, notes) : new Map<string, { title: string; body: string } | null>();
  const hidden = [...said].filter(([, x]) => x === null).map(([id]) => id);
  return { scope: hidden.length ? and(scope, notInArray(notifications.id, hidden)) : scope, said };
}

/** A viewer's notifications for the bell: newest first, with read state. */
export async function listNotifications(db: Db, v: Reader, limit = 30) {
  const { scope, said } = await readerScope(db, v);
  const rows = await db.select().from(notifications).where(scope).orderBy(desc(notifications.createdAt)).limit(limit);
  const reads = rows.length ? await db.select({ id: notificationReads.notificationId }).from(notificationReads).where(and(eq(notificationReads.userId, v.userId), inArray(notificationReads.notificationId, rows.map((r) => r.id)))) : [];
  const read = new Set(reads.map((r) => r.id));
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(notifications).where(and(scope, unreadBy(db, v.userId)));
  return { items: rows.map((r) => ({ ...r, ...(said.get(r.id) ?? {}), read: read.has(r.id) })), unread: n };
}

/** Ids marked read in one statement, and the most ids one request may name. */
const READ_BATCH = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Mark notifications read. Only ids the viewer may see are accepted, checked
 * in SQL by id (no list of notifications is loaded, beyond the task notes a
 * role without people is read: readerScope). 'all' clears every unread
 * one in scope, in batches, so the count reaches zero however many there are.
 */
export async function markRead(db: Db, v: Reader, ids: unknown) {
  const { scope } = await readerScope(db, v);
  const mark = async (allowed: string[]) => { if (allowed.length) await db.insert(notificationReads).values(allowed.map((id) => ({ notificationId: id, userId: v.userId }))).onConflictDoNothing(); };
  if (ids === 'all') {
    let done = 0;
    // Bounded, so a statement that marked nothing could never spin here.
    for (let i = 0; i < 400; i++) {
      const batch = await db.select({ id: notifications.id }).from(notifications).where(and(scope, unreadBy(db, v.userId))).limit(READ_BATCH);
      await mark(batch.map((r) => r.id));
      done += batch.length;
      if (batch.length < READ_BATCH) break;
    }
    return done;
  }
  const want = Array.isArray(ids) ? [...new Set(ids.filter((x): x is string => typeof x === 'string' && UUID.test(x)))].slice(0, READ_BATCH) : [];
  if (!want.length) return 0;
  const allowed = (await db.select({ id: notifications.id }).from(notifications).where(and(scope, inArray(notifications.id, want)))).map((r) => r.id);
  await mark(allowed);
  return allowed.length;
}

/** A join link in an email body, with the token taken out. */
export const maskJoinLinks = (body: string) => body.replace(/\/join\/[^/\s?#]+/g, '/join/…');

/**
 * Owner/admin: what's been sent, drafted or held. An invite email's join link is the invite itself,
 * and it is shown once, when the invite is made: here the link is masked. The stored row and the
 * email that is sent are unchanged.
 */
export async function listOutbox(db: Db, v: Pick<Viewer, 'orgId' | 'role'>) {
  if (!can(v.role, 'group.manage')) throw new AuthError(403, 'Only an owner or admin can see the outbox.');
  const rows = await db.select({ id: outbox.id, channel: outbox.channel, kind: outbox.kind, toAddress: outbox.toAddress, subject: outbox.subject, body: outbox.body, status: outbox.status, error: outbox.error, createdAt: outbox.createdAt, sentAt: outbox.sentAt })
    .from(outbox).where(eq(outbox.orgId, v.orgId)).orderBy(desc(outbox.createdAt)).limit(100);
  return rows.map((m) => (m.kind === 'invite' ? { ...m, body: maskJoinLinks(m.body) } : m));
}

const draftBody = z.object({
  kind: z.enum(['vendor', 'gm-note']),
  toAddress: z.string().trim().email().max(200).nullable().optional(),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(5000),
});

/**
 * An email the operator wrote with Coversight's help (a vendor credit request,
 * talking points for a GM). With an address and a provider it's queued; with
 * no address it's saved as a draft to send from their own mail app.
 */
/** Emails a group may send to an outside address in one day. Past it they are kept as drafts. */
export const MAIL_DAILY = 20;
/** Roles that may send an email to an outside address from Coversight. Everyone else gets a draft for their own mail app. */
const MAIL_SENDERS: string[] = rolesWith('mail.send');

export async function draftEmail(db: Db, v: Pick<Viewer, 'orgId' | 'userId'> & Partial<Pick<Viewer, 'role' | 'anonymous'>>, input: unknown, now = new Date()) {
  const p = draftBody.safeParse(input);
  if (!p.success) throw new InputError(`invalid email: ${p.error.issues[0]?.path.join('.')} ${p.error.issues[0]?.message}`);
  const { kind, toAddress, subject, body } = p.data;
  // Sending to an outside address is denied unless everything says yes: a named person with a
  // sending role, in a real group, under the day's limit. Otherwise it stays a draft and says why.
  let held: string | null = null;
  if (toAddress) {
    const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, v.orgId));
    if (v.anonymous || org?.sample !== false) held = 'The sample group never sends email. Kept as a draft.';
    else if (!v.role || !MAIL_SENDERS.includes(v.role)) held = 'Only an owner, admin, regional manager or GM can send email from Coversight. Kept as a draft.';
    else {
      const since = new Date(now.getTime() - 864e5);
      const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(outbox).where(and(eq(outbox.orgId, v.orgId), isNotNull(outbox.createdBy), isNotNull(outbox.toAddress), ne(outbox.status, 'draft'), gte(outbox.createdAt, since)));
      if (n >= MAIL_DAILY) held = `This group has sent ${MAIL_DAILY} emails in the last day. Kept as a draft.`;
    }
  }
  const status = toAddress && !held ? 'queued' : 'draft';
  const [row] = await db.insert(outbox).values({ orgId: v.orgId, channel: 'email', kind, toAddress: toAddress ?? null, subject, body, status, error: held, createdBy: v.userId }).returning();
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'email.drafted', detail: { id: row!.id, kind, to: toAddress ? (held ? 'address given, kept as a draft' : 'address given') : 'draft' } });
  return row!;
}
