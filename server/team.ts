// Groups and people: start your own group, switch between groups, invite an
// owner/GM/admin by link, change roles and rooms, remove someone, export
// everything, delete the group.
import { createHash, randomBytes } from 'node:crypto';

import { and, asc, eq, inArray, isNull, ne, notLike, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { emptyRoom } from '../lib/data/empty.js';
import { SEED } from '../lib/data/seed.js';
import type { Db } from './db/client';
import { inGroup } from './db/tenant';
import {
  actions, agentProposals, auditLog, checkpoints, ledgerEntries, testResults, dailyDays, dailyNotes, inputs, invites, invoices, linkedSources, meetingActions, meetingSessions, memberships, notifications,
  orgSecurity, orgs, outbox, posDays, roomData, rooms, securityEvents, serviceLive, sessions, snapshots, staffConnections, taskEvents, tasks, testWindows, forecastIssues, toastConnections, users,
  auditSeals, dataEgress,
} from './db/schema';
import { securityEvent } from './auth-store';
import { handOver } from './handover';
import { MODELS_KIND } from './network';
import { notify } from './notify';
import { InputError } from './org';
import { AuthError, can, allRooms, roleName, type Viewer } from './session';
import { realNow } from '../lib/data/real-now.js';

type V = Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>;
const manage = (v: V) => { if (!can(v.role, 'group.manage')) throw new AuthError(403, 'Only an owner or admin can manage the team.'); };
const ownerOnly = (v: V) => { if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can do this.'); };
const hash = (t: string) => createHash('sha256').update(t).digest('hex');
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'room';

/* ------------------------------------------------------------------ groups */
const newGroup = z.object({
  name: z.string().trim().min(2).max(80),
  rooms: z.array(z.object({ name: z.string().trim().min(1).max(60), seats: z.number().int().min(1).max(2000) })).min(1).max(12),
});

/**
 * Your own group. Each room starts from a sample room's structure, renamed,
 * so every page works on day one; it's marked as waiting for its own data,
 * and loading its Toast exports replaces the numbers with its own.
 *
 * `blank: true` starts each room with nothing in it instead (lib/data/empty.js):
 * no sample structure, address, manager, menu or history, so what the group
 * sees is only ever its own data. It is off until every page has its empty
 * state (docs/release/RELEASE_RECORD.md, B3.1f and B3.1g).
 */
/** A new group's name and rooms, checked. Throws InputError (400) on anything else. The route checks this before it counts the request. */
export function parseNewGroup(input: unknown) {
  const p = newGroup.safeParse(input);
  if (!p.success) throw new InputError(`invalid group: ${p.error.issues[0]?.path.join('.')} ${p.error.issues[0]?.message}`);
  return p.data;
}

export async function createOwnOrg(db: Db, userId: string, input: unknown, { blank = false }: { blank?: boolean } = {}) {
  const p = { data: parseNewGroup(input) };
  const seed = SEED as unknown as { rooms: Record<string, Record<string, unknown>>; locs: { id: string; name: string; short: string }[] } & Record<string, unknown>;
  const { rooms: seedRooms, locs, ...meta } = seed;
  const templates = Object.keys(seedRooms);
  const used = new Set<string>(['all']);
  const ids = p.data.rooms.map((r) => { let id = slug(r.name); while (used.has(id)) id += '-2'; used.add(id); return id; });
  const shortOf = (name: string) => name.split(/\s+/).slice(0, 2).join(' ');
  if (blank) {
    return db.transaction(async (tx) => {
      /* Nothing of the sample's is kept: no matched weeks, vendors, recipe map or original menu. */
      // The real clock, never the sample's pinned Oct 27 (loadBase reads it again on every load).
      const own = { version: meta.version, now: realNow(), own: true, ownBase: true, proof: [], matchedWeeks: [], vendors: [], recipes: {}, weeks: [], ledgerWeeks: [], originals: { menu: [] } };
      const [org] = await tx.insert(orgs).values({ name: p.data.name, sample: false, meta: own }).returning();
      await tx.insert(memberships).values({ orgId: org!.id, userId, role: 'owner', rooms: null });
      const locRows = [
        { id: 'all', name: `All of ${p.data.name}`, short: 'All rooms', seats: p.data.rooms.reduce((n, r) => n + r.seats, 0), addr: p.data.name },
        ...p.data.rooms.map((r, i) => ({ id: ids[i]!, name: r.name, short: shortOf(r.name), seats: r.seats, addr: '', city: '', state: '', gm: '' })),
      ];
      await tx.insert(rooms).values(locRows.map((loc, i) => ({ orgId: org!.id, id: String(loc.id), position: i, loc })));
      const data = p.data.rooms.flatMap((r, i) => {
        const room = emptyRoom({ id: ids[i]!, name: r.name, short: shortOf(r.name), seats: r.seats }) as Record<string, unknown>;
        /* A part the room does not have yet (its service plan, its pilot) is simply not stored. */
        return Object.entries(room).filter(([k, d]) => k !== 'id' && d != null).map(([kind, d]) => ({ orgId: org!.id, roomId: ids[i]!, kind, data: d as object }));
      });
      await tx.insert(roomData).values(data);
      await tx.insert(auditLog).values({ orgId: org!.id, userId, action: 'org.created', detail: { sample: false, blank: true, rooms: ids } });
      return org!;
    });
  }
  return db.transaction(async (tx) => {
    // No verified results yet: the sample's packets belong to the sample's rooms.
    const [org] = await tx.insert(orgs).values({ name: p.data.name, sample: false, meta: { ...meta, proof: [], own: true } }).returning();
    await tx.insert(memberships).values({ orgId: org!.id, userId, role: 'owner', rooms: null });
    const allLoc = locs.find((l) => l.id === 'all');
    const locRows = [
      ...(allLoc ? [{ ...allLoc, name: `All of ${p.data.name}`, short: 'All rooms' }] : []),
      ...p.data.rooms.map((r, i) => ({ ...(locs.find((l) => l.id === templates[i % templates.length]) ?? {}), id: ids[i], name: r.name, short: r.name.split(/\s+/).slice(0, 2).join(' ') })),
    ];
    await tx.insert(rooms).values(locRows.map((loc, i) => ({ orgId: org!.id, id: String(loc.id), position: i, loc })));
    const data = p.data.rooms.flatMap((r, i) => {
      const tpl = seedRooms[templates[i % templates.length]!]!;
      return Object.entries(tpl).filter(([k]) => k !== 'id').map(([kind, d]) => ({
        orgId: org!.id, roomId: ids[i]!, kind,
        data: (kind === 'profile' ? { ...(d as object), id: ids[i], name: r.name, short: r.name.split(/\s+/).slice(0, 2).join(' '), seats: r.seats, gm: '', awaitingData: true } : d) as object,
      }));
    });
    await tx.insert(roomData).values(data);
    await tx.insert(auditLog).values({ orgId: org!.id, userId, action: 'org.created', detail: { sample: false, rooms: ids } });
    return org!;
  });
}

export async function listOrgs(db: Db, userId: string) {
  return db.select({ id: orgs.id, name: orgs.name, sample: orgs.sample, role: memberships.role })
    .from(memberships).innerJoin(orgs, eq(orgs.id, memberships.orgId)).where(eq(memberships.userId, userId)).orderBy(asc(orgs.createdAt));
}

/* ------------------------------------------------------------------ people */
export async function listMembers(db: Db, v: V) {
  const people = await db.select({ userId: memberships.userId, role: memberships.role, rooms: memberships.rooms, name: users.name, email: users.email, guest: users.isAnonymous, since: memberships.createdAt })
    .from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(eq(memberships.orgId, v.orgId)).orderBy(asc(memberships.createdAt));
  const pending = !can(v.role, 'group.manage') ? [] : await db.select({ id: invites.id, role: invites.role, rooms: invites.rooms, email: invites.email, createdAt: invites.createdAt, expiresAt: invites.expiresAt })
    .from(invites).where(and(eq(invites.orgId, v.orgId), isNull(invites.acceptedAt), isNull(invites.revokedAt))).orderBy(asc(invites.createdAt));
  return { people: people.map((p) => ({ ...p, email: p.guest ? null : p.email, you: p.userId === v.userId })), invites: pending.filter((i) => i.expiresAt > new Date()) };
}

const roleBody = z.object({ role: z.enum(['owner', 'gm', 'admin', 'floor', 'accountant', 'regional']), rooms: z.array(z.string().min(1).max(60)).max(50).nullable().optional() });

async function checkRooms(db: Db, orgId: string, role: string, list: string[] | null | undefined) {
  // An accountant keeps the books for the whole group, so has no list either.
  if (allRooms(role)) return null;
  if (!list?.length) throw new InputError(`${role === 'gm' ? 'A GM' : role === 'regional' ? 'A regional manager' : 'A floor manager'} needs at least one room.`);
  const have = (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, orgId))).map((r) => r.id).filter((id) => id !== 'all');
  const bad = list.filter((r) => !have.includes(r));
  if (bad.length) throw new InputError(`no room '${bad[0]}' in this group`);
  return [...new Set(list)];
}

export async function createInvite(db: Db, v: V, input: unknown) {
  manage(v);
  const p = roleBody.extend({ email: z.string().trim().email().max(200).nullable().optional() }).safeParse(input);
  if (!p.success) throw new InputError(`invalid invite: ${p.error.issues[0]?.path.join('.')} ${p.error.issues[0]?.message}`);
  if (p.data.role === 'owner' && !can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can invite another owner.');
  // Owners, admins and accountants see money and billing: their invite is bound to one address, and only that verified address can accept it.
  if (allRooms(p.data.role) && !p.data.email) throw new InputError(`An ${p.data.role === 'accountant' ? 'accountant' : 'owner or admin'} invite needs the person’s email, so only they can accept it.`);
  const roomList = await checkRooms(db, v.orgId, p.data.role, p.data.rooms);
  const token = randomBytes(24).toString('base64url');
  const [row] = await db.insert(invites).values({
    orgId: v.orgId, role: p.data.role, rooms: roomList, email: p.data.email ?? null, tokenHash: hash(token), createdBy: v.userId, expiresAt: new Date(Date.now() + 14 * 864e5),
  }).returning();
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'invite.created', detail: { id: row!.id, role: p.data.role, rooms: roomList } });
  if (p.data.email) {
    const [org] = await db.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, v.orgId));
    await db.insert(outbox).values({ orgId: v.orgId, channel: 'email', kind: 'invite', toAddress: p.data.email, subject: `You're invited to ${org!.name} on Coversight`, body: `Join as ${roleName(p.data.role)}: ${linkFor(token)}\n\nThe link works once and expires in 14 days.`, createdBy: v.userId });
  }
  return { invite: row!, token, link: linkFor(token), mail: !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM) };
}

export const linkFor = (token: string) => `/join/${token}/`;

export async function revokeInvite(db: Db, v: V, id: string) {
  manage(v);
  const res = await db.update(invites).set({ revokedAt: new Date() }).where(and(eq(invites.orgId, v.orgId), eq(invites.id, id), isNull(invites.acceptedAt))).returning({ id: invites.id });
  if (!res.length) throw new InputError('no such open invite');
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'invite.revoked', detail: { id } });
}

/** What an invite link is for, before accepting (shown on /join). */
export async function peekInvite(db: Db, token: string) {
  const [i] = await db.select({ role: invites.role, rooms: invites.rooms, email: invites.email, expiresAt: invites.expiresAt, acceptedAt: invites.acceptedAt, revokedAt: invites.revokedAt, org: orgs.name })
    .from(invites).innerJoin(orgs, eq(orgs.id, invites.orgId)).where(eq(invites.tokenHash, hash(token)));
  if (!i) return null;
  // Why a link no longer works, so the page can say what to do next.
  const ended = i.revokedAt ? 'revoked' : i.acceptedAt ? 'used' : i.expiresAt < new Date() ? 'expired' : null;
  if (ended) return { ended, org: i.org };
  return { org: i.org, role: i.role, rooms: i.rooms, email: i.email ?? null };
}

/**
 * An addressed invite was opened by someone signed in as another address, or
 * as that address before proving it. The link stays usable for the right account.
 */
export class InviteAccountError extends AuthError {
  constructor(public reason: 'wrong_account' | 'verify_email', public invited: string) {
    super(403, reason === 'wrong_account' ? `This invite is for ${invited}. Switch to that account to join.` : `Confirm ${invited} is your email, then join.`);
  }
}

export async function acceptInvite(db: Db, userId: string, anonymous: boolean, token: unknown) {
  if (typeof token !== 'string' || token.length < 20) throw new InputError('invalid invite link');
  if (anonymous) throw new AuthError(403, 'Create an account (or sign in) to join a group. Sample guests can’t.');
  return db.transaction(async (tx) => {
    const [i] = await tx.select().from(invites).where(eq(invites.tokenHash, hash(token))).for('update');
    if (!i || i.revokedAt || i.acceptedAt || i.expiresAt < new Date()) throw new InputError('This invite link has expired or was already used.');
    if (i.email) {
      const [me] = await tx.select({ email: users.email, verified: users.emailVerified }).from(users).where(eq(users.id, userId));
      if (!me || me.email.toLowerCase() !== i.email.toLowerCase()) throw new InviteAccountError('wrong_account', i.email);
      if (!me.verified) throw new InviteAccountError('verify_email', i.email);
    }
    const [existing] = await tx.select().from(memberships).where(and(eq(memberships.orgId, i.orgId), eq(memberships.userId, userId)));
    if (!existing) await tx.insert(memberships).values({ orgId: i.orgId, userId, role: i.role, rooms: i.rooms ?? null });
    await tx.update(invites).set({ acceptedBy: userId, acceptedAt: new Date() }).where(eq(invites.id, i.id));
    await tx.insert(auditLog).values({ orgId: i.orgId, userId, action: 'invite.accepted', detail: { id: i.id, role: i.role, already: !!existing } });
    const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
    await notify(tx as unknown as Db, { orgId: i.orgId, kind: 'team.joined', title: `${u?.name ?? 'Someone'} joined as ${roleName(i.role)}`, link: '/team/', dedupe: `team.joined:${i.id}` });
    return { orgId: i.orgId };
  });
}

async function ownersLeft(db: Db, orgId: string, except: string) {
  const owners = await db.select({ userId: memberships.userId }).from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.role, 'owner')));
  return owners.filter((o) => o.userId !== except).length;
}

/**
 * Every change to who is in a group runs here: one at a time per group, and judged on the acting person's
 * role as it is now, not as their session remembered it. Two owners demoting or removing each other at the
 * same moment then take turns, and the second finds itself the last owner and is refused; a person whose own
 * access was just taken away cannot act on it.
 */
async function changingMembers<T>(db: Db, v: V, fn: (tx: Db, actor: V) => Promise<T>): Promise<T> {
  return db.transaction(async (t) => {
    const tx = t as unknown as Db;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`members:${v.orgId}`}))`);
    const [me] = await tx.select().from(memberships).where(and(eq(memberships.orgId, v.orgId), eq(memberships.userId, v.userId)));
    if (!me) throw new AuthError(403, 'You are no longer a member of this group.');
    return fn(tx, { ...v, role: me.role, rooms: me.rooms ?? null } as V);
  });
}

/**
 * The time on a line that says someone's access changed: the moment the line is written, as the last thing the change
 * does, not the moment its transaction began (the column's default, now()). A meeting that is finalized reads who lost
 * the room "since it started" by this time (server/handover.ts lostAccess); a change that began before the meeting
 * started and was made after it (it waited for the members' lock, or for a room's meeting actions) would otherwise be
 * dated before the meeting and never be read. What is left: a meeting started between this line and the commit that
 * follows it at once, with nothing to wait for in between.
 */
const WRITTEN = sql`clock_timestamp()`;

export async function updateMember(db: Db, v: V, userId: string, input: unknown) {
  manage(v);
  const p = roleBody.safeParse(input);
  if (!p.success) throw new InputError(`invalid role: ${p.error.issues[0]?.message}`);
  await changingMembers(db, v, async (tx, actor) => {
    manage(actor);
    const [m] = await tx.select().from(memberships).where(and(eq(memberships.orgId, v.orgId), eq(memberships.userId, userId)));
    if (!m) throw new InputError('not a member of this group');
    if ((m.role === 'owner' || p.data.role === 'owner') && !can(actor.role, 'group.own')) throw new AuthError(403, 'Only an owner can change an owner.');
    if (m.role === 'owner' && p.data.role !== 'owner' && !(await ownersLeft(tx, v.orgId, userId))) throw new InputError('A group needs at least one owner.');
    const roomList = await checkRooms(tx, v.orgId, p.data.role, p.data.rooms);
    await tx.update(memberships).set({ role: p.data.role, rooms: roomList }).where(and(eq(memberships.orgId, v.orgId), eq(memberships.userId, userId)));
    // The rooms they had and no longer have: open work there that names them reads "no owner" (server/handover.ts).
    if (roomList) {
      const had = m.rooms ?? (await tx.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, v.orgId))).map((r) => r.id);
      await handOver(tx, { orgId: v.orgId, userId: v.userId }, userId, had.filter((r) => !roomList.includes(r)));
    }
    // `was` and `had`: the role and rooms before this change (null: every room), so a later reader can tell a room taken away from a change that never touched it (server/handover.ts lostAccess).
    await tx.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'member.updated', detail: { userId, role: p.data.role, rooms: roomList, was: m.role, had: m.rooms ?? null }, at: WRITTEN });
  });
}

/** Take someone out of the group (or leave it yourself). Someone removed by another person is signed out everywhere. */
export async function removeMember(db: Db, v: V, userId: string) {
  if (userId !== v.userId) manage(v);
  await changingMembers(db, v, async (tx, actor) => {
    if (userId !== v.userId) manage(actor);
    const [m] = await tx.select().from(memberships).where(and(eq(memberships.orgId, v.orgId), eq(memberships.userId, userId)));
    if (!m) throw new InputError('not a member of this group');
    if (m.role === 'owner' && !can(actor.role, 'group.own')) throw new AuthError(403, 'Only an owner can remove an owner.');
    if (m.role === 'owner' && !(await ownersLeft(tx, v.orgId, userId))) throw new InputError('A group needs at least one owner. Delete the group instead.');
    await tx.delete(memberships).where(and(eq(memberships.orgId, v.orgId), eq(memberships.userId, userId)));
    /* Removed by someone else: every session they have ends in the same transaction (as a removal by the group's
       identity provider does, server/scim.ts), so no open tab carries on in another group or a new sample.
       Leaving on your own keeps you signed in. */
    if (userId !== v.userId) await tx.delete(sessions).where(eq(sessions.userId, userId));
    // Open work that names them is not left with someone who cannot act on it (server/handover.ts).
    await handOver(tx, { orgId: v.orgId, userId: v.userId }, userId, null);
    await tx.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'member.removed', detail: { userId }, at: WRITTEN });
  });
  if (userId !== v.userId) await securityEvent(db, { userId, orgId: v.orgId, action: 'sessions.revoked', detail: { by: v.userId, reason: 'removed' } });
}

/* ------------------------------------------------------------------ export / delete */
/**
 * Everything the group owns, as plain JSON. Never: password hashes, sessions,
 * invite tokens (only their existence), email bodies, other groups' data,
 * provider keys or ids, or another person's own settings (rows under `user:<id>`
 * that are not the exporting owner's).
 *
 * Every table is read inside one read-only repeatable-read transaction, so the
 * file is the group at one moment: an invoice in it always matches the test
 * windows and decisions beside it, whatever was being saved while it was read.
 */
export async function exportOrg(db: Db, v: V) {
  ownerOnly(v);
  const out = await inGroup(db, v.orgId, async (tx) => {
    const [org] = await tx.select().from(orgs).where(eq(orgs.id, v.orgId));
    const w = await tx.select().from(testWindows).where(eq(testWindows.orgId, v.orgId));
    const wIds = w.map((x) => x.id);
    return {
      // v5 adds what was sent outside and the history's seals. v4 added task and meeting-action history and Covercast's issued forecasts. v3 added the POS days, daily summaries and notes, meetings, live service counts, agent proposals,
      // connections (never their secrets or account ids), linked files and the security log (no IPs).
      // What each table carries and why anything is left out: lib/data/storage-policy.js, docs/STORAGE.md.
      format: 'coversight-export/v5',
      exportedAt: new Date().toISOString(),
      org: { id: org!.id, name: org!.name, sample: org!.sample, createdAt: org!.createdAt },
      members: (await listMembers(tx, { ...v, role: 'owner' })).people.map(({ name, email, role, rooms: r, since }) => ({ name, email, role, rooms: r, since })),
      rooms: await tx.select({ id: rooms.id, position: rooms.position, loc: rooms.loc }).from(rooms).where(eq(rooms.orgId, v.orgId)).orderBy(asc(rooms.position)),
      roomData: await tx.select({ roomId: roomData.roomId, kind: roomData.kind, data: roomData.data }).from(roomData).where(eq(roomData.orgId, v.orgId)),
      inputs: await tx.select({ id: inputs.id, roomId: inputs.roomId, kind: inputs.kind, rows: inputs.rows, opts: inputs.opts, summary: inputs.summary, undone: inputs.undone, createdAt: inputs.createdAt }).from(inputs).where(eq(inputs.orgId, v.orgId)),
      decisions: await tx.select({ roomId: actions.roomId, key: actions.key, value: actions.value, summary: actions.summary, at: actions.at }).from(actions)
        .where(and(eq(actions.orgId, v.orgId), or(notLike(actions.roomId, 'user:%'), eq(actions.roomId, `user:${v.userId}`)))),
      testWindows: w,
      checkpoints: wIds.length ? await tx.select().from(checkpoints).where(inArray(checkpoints.windowId, wIds)) : [],
      // Every locked version a test result reached (server/results.ts).
      testResults: await tx.select().from(testResults).where(eq(testResults.orgId, v.orgId)).orderBy(asc(testResults.createdAt)),
      // Each invoice with its lines (credits are lines of kind 'credit') and the daily accruals they were built from.
      invoices: await tx.select({ period: invoices.period, status: invoices.status, lines: invoices.lines, accruals: invoices.accruals, pricing: invoices.pricing, reconciledCents: invoices.reconciledCents, totalCents: invoices.totalCents, delivery: invoices.delivery, createdAt: invoices.createdAt, updatedAt: invoices.updatedAt })
        .from(invoices).where(eq(invoices.orgId, v.orgId)).orderBy(asc(invoices.period)),
      // The ledger: every final invoice line, locked (server/ledger.ts).
      ledger: await tx.select({ period: ledgerEntries.period, kind: ledgerEntries.kind, line: ledgerEntries.line, windowId: ledgerEntries.windowId, sourcePeriod: ledgerEntries.sourcePeriod, cents: ledgerEntries.cents, label: ledgerEntries.label, createdAt: ledgerEntries.createdAt })
        .from(ledgerEntries).where(eq(ledgerEntries.orgId, v.orgId)).orderBy(asc(ledgerEntries.period), asc(ledgerEntries.line)),
      tasks: await tx.select().from(tasks).where(eq(tasks.orgId, v.orgId)),
      // Each move of a task or meeting action (v4): what changed and when, by a person or the system; never who.
      taskEvents: await tx.select({ roomId: taskEvents.roomId, taskId: taskEvents.taskId, meetingActionId: taskEvents.meetingActionId, version: taskEvents.version, event: taskEvents.event, from: taskEvents.from, to: taskEvents.to, actor: taskEvents.actor, at: taskEvents.at })
        .from(taskEvents).where(eq(taskEvents.orgId, v.orgId)).orderBy(asc(taskEvents.at)),
      // What Covercast forecast for each day as issued, and how the day turned out (v4): the live accuracy record.
      forecastIssues: await tx.select().from(forecastIssues).where(eq(forecastIssues.orgId, v.orgId)).orderBy(asc(forecastIssues.roomId), asc(forecastIssues.targetDay)),
      // The network's model copy is kept per pooling group only because a snapshot needs one, and a room's benchmark members (network.held, hashed) say who else shares: neither is the group's data.
      snapshots: await tx.select().from(snapshots).where(and(eq(snapshots.orgId, v.orgId), ne(snapshots.kind, MODELS_KIND), ne(snapshots.kind, 'network.held'), notLike(snapshots.kind, 'conn.%'))),
      notifications: await tx.select().from(notifications).where(eq(notifications.orgId, v.orgId)),
      emails: await tx.select({ kind: outbox.kind, toAddress: outbox.toAddress, subject: outbox.subject, status: outbox.status, createdAt: outbox.createdAt, sentAt: outbox.sentAt }).from(outbox).where(eq(outbox.orgId, v.orgId)),
      auditLog: await tx.select({ action: auditLog.action, detail: auditLog.detail, at: auditLog.at }).from(auditLog).where(eq(auditLog.orgId, v.orgId)).orderBy(asc(auditLog.at)),
      posDays: await tx.select({ roomId: posDays.roomId, day: posDays.day, source: posDays.source, items: posDays.items, orders: posDays.orders, time: posDays.time, payments: posDays.payments, fetchedAt: posDays.fetchedAt })
        .from(posDays).where(eq(posDays.orgId, v.orgId)).orderBy(asc(posDays.roomId), asc(posDays.day)),
      dailyDays: await tx.select({ roomId: dailyDays.roomId, day: dailyDays.day, source: dailyDays.source, summary: dailyDays.summary, complete: dailyDays.complete, checks: dailyDays.checks, version: dailyDays.version, builtAt: dailyDays.builtAt })
        .from(dailyDays).where(eq(dailyDays.orgId, v.orgId)).orderBy(asc(dailyDays.roomId), asc(dailyDays.day)),
      dailyNotes: await tx.select({ roomId: dailyNotes.roomId, day: dailyNotes.day, text: dailyNotes.text, author: dailyNotes.author, updatedAt: dailyNotes.updatedAt })
        .from(dailyNotes).where(eq(dailyNotes.orgId, v.orgId)).orderBy(asc(dailyNotes.roomId), asc(dailyNotes.day)),
      meetings: await tx.select().from(meetingSessions).where(eq(meetingSessions.orgId, v.orgId)).orderBy(asc(meetingSessions.startedAt)),
      meetingActions: await tx.select().from(meetingActions).where(eq(meetingActions.orgId, v.orgId)),
      serviceLive: await tx.select().from(serviceLive).where(eq(serviceLive.orgId, v.orgId)).orderBy(asc(serviceLive.roomId), asc(serviceLive.day)),
      agentProposals: await tx.select().from(agentProposals).where(eq(agentProposals.orgId, v.orgId)).orderBy(asc(agentProposals.createdAt)),
      linkedSources: await tx.select({ id: linkedSources.id, roomId: linkedSources.roomId, url: linkedSources.url, picks: linkedSources.picks, pulledAt: linkedSources.pulledAt, lastError: linkedSources.lastError, lastResult: linkedSources.lastResult, createdAt: linkedSources.createdAt })
        .from(linkedSources).where(eq(linkedSources.orgId, v.orgId)),
      connections: {
        toast: (await tx.select({ host: toastConnections.host, restaurants: toastConnections.restaurants, status: toastConnections.status, syncState: toastConnections.syncState, syncedAt: toastConnections.syncedAt, syncDetail: toastConnections.syncDetail, createdAt: toastConnections.createdAt })
          .from(toastConnections).where(eq(toastConnections.orgId, v.orgId)))[0] ?? null,
        sevenShifts: (await tx.select({ provider: staffConnections.provider, locations: staffConnections.locations, serverRoles: staffConnections.serverRoles, status: staffConnections.status, checkedAt: staffConnections.checkedAt, createdAt: staffConnections.createdAt })
          .from(staffConnections).where(eq(staffConnections.orgId, v.orgId)))[0] ?? null,
        // Toast's nightly export, Square and Clover: status only (server/pos-feeds.ts never returns a sealed secret).
        pos: await (await import('./pos-feeds')).feedStatus(tx as unknown as Db, v.orgId),
      },
      security: (await tx.select().from(orgSecurity).where(eq(orgSecurity.orgId, v.orgId)))[0] ?? null,
      // What went to outside services, and the seals over the history (v5): keep this file and a later change to the history can be shown.
      dataSent: await tx.select({ provider: dataEgress.provider, purpose: dataEgress.purpose, bytes: dataEgress.bytes, sha256: dataEgress.sha256, ok: dataEgress.ok, at: dataEgress.at })
        .from(dataEgress).where(eq(dataEgress.orgId, v.orgId)).orderBy(asc(dataEgress.at)),
      seals: await tx.select({ seq: auditSeals.seq, fromAt: auditSeals.fromAt, upTo: auditSeals.upTo, counts: auditSeals.counts, sha256: auditSeals.sha256, prevSha256: auditSeals.prevSha256, madeAt: auditSeals.madeAt })
        .from(auditSeals).where(eq(auditSeals.orgId, v.orgId)).orderBy(asc(auditSeals.seq)),
      securityLog: await tx.select({ action: securityEvents.action, method: securityEvents.method, device: securityEvents.device, detail: securityEvents.detail, createdAt: securityEvents.createdAt })
        .from(securityEvents).where(eq(securityEvents.orgId, v.orgId)).orderBy(asc(securityEvents.createdAt)),
    };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'org.exported', detail: {} });
  return out;
}

/** Deletes the group and everything it owns (one statement; children cascade). Logins stay. */
export async function deleteOrg(db: Db, v: V, confirm: unknown) {
  ownerOnly(v);
  const [org] = await db.select().from(orgs).where(eq(orgs.id, v.orgId));
  if (!org) throw new InputError('no such group');
  if (confirm !== org.name) throw new InputError('Type the group’s exact name to confirm.');
  // Out of restaurants like yours first (docs/PRIVACY.md): the group's own pooled rows go with the cascade, but a
  // model copy held by another group may have learned from this one, so every copy goes and the next pass retrains.
  await (await import('./network')).withdraw(db, v.orgId);
  await db.delete(orgs).where(eq(orgs.id, v.orgId));
  await (await import('./scim')).forgetScim(db, v.orgId);
  return { deleted: org.name };
}
