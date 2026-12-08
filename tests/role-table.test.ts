// Every role against each owner-or-admin check on the server (release record B1.3b2g).
//
// These checks were written through two helpers (`roomLevel`, `groupWide`) that hid which
// permission they asked; they now ask the one list by name: `can(role, 'group.manage')`.
// This table was written and run BEFORE the move and is unchanged after it: the same six
// roles, the same answer at every check. The answers are spelled out as they were (an
// owner and an admin), and then held to the list too.
//
// Not here, because they are held elsewhere for every role: the group-level saved keys
// (tests/action-matrix.test.ts) and "Run now" (same file).
import { readFileSync } from 'node:fs';

import { and, eq, like } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { buildAgenda } from '../lib/data/page/meeting.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';
import { can, ROLES } from '../lib/auth/roles.js';
import { getAuth, resetAuth } from '../server/auth';
import { setDb, type Db } from '../server/db/client';
import { actions, memberships, orgs, orgSecurity, outbox, users, verifications } from '../server/db/schema';
import { listOutbox, notify } from '../server/notify';
import { InputError } from '../server/org';
import { inputHistory } from '../server/page/inputs';
import { loadMeeting, saveMeeting, startMeeting } from '../server/page/meeting';
import { peopleFor } from '../server/page/today';
import { accountSecurity, DEFAULT_POLICY, gateFor, orgSecurityLog, orgSecurityView, resetMemberTwoStep, twoStepRequiredFor } from '../server/security';
import { AuthError, viewerFor, type Role, type Viewer } from '../server/session';
import { createInvite, listMembers, removeMember, revokeInvite, updateMember } from '../server/team';
import { recheckToast } from '../server/toast-conn';
import { freshDb } from './helpers/db';

/** As the checks stood before the move: an owner and an admin, and nobody else. */
const BEFORE = ['owner', 'admin'];
const ID = '00000000-0000-4000-8000-000000000000';
const refused = async (fn: () => Promise<unknown>) => { try { await fn(); return false; } catch (e) { if (e instanceof AuthError && e.status === 403) return true; if (e instanceof InputError) return false; throw e; } };

describe('every role against each owner-or-admin check', () => {
  let db: Db;
  let me: Headers;
  let base: Viewer;
  /** The one signed-in member, as each role in turn. A role that is given rooms gets Berkeley. */
  const as = async (role: string, rooms: string[] | null = can(role, 'rooms.all') ? null : ['berkeley']) => {
    await db.update(memberships).set({ role: role as Role, rooms }).where(eq(memberships.userId, base.userId));
    await db.delete(verifications).where(like(verifications.identifier, 'rate:api:%'));
    return { ...base, role: role as Role, rooms } as Viewer;
  };
  /** The roles a probe says yes to, in the list's order. */
  const who = async (probe: (v: Viewer, role: string) => Promise<boolean> | boolean) => {
    const yes: string[] = [];
    for (const role of ROLES as string[]) if (await probe(await as(role), role)) yes.push(role);
    return yes;
  };
  const route = async (path: string, method: 'GET' | 'POST') => {
    const mod = (await import(`../app${path}/route`)) as Record<string, (req: Request) => Promise<Response>>;
    return mod[method]!(new Request(`http://localhost${path}`, { method, headers: new Headers([...me, ['content-type', 'application/json']]), body: method === 'GET' ? undefined : '{}' }));
  };

  beforeAll(async () => {
    db = await freshDb();
    setDb(db);
    resetAuth();
    const res = await getAuth().api.signUpEmail({ body: { email: 'table@example.com', password: 'correct horse battery', name: 'Table' }, asResponse: true });
    me = new Headers({ cookie: res.headers.get('set-cookie')!.split(';')[0]! });
    base = await viewerFor(me, db);
  }, 120_000);

  it('the list says the same as the checks did', () => {
    expect((ROLES as string[]).filter((r) => can(r, 'group.manage'))).toEqual(BEFORE);
  });

  it('the routes: run a job, run the crew, recalculate an invoice, reset the group, the group’s security log', async () => {
    for (const [method, path] of [['POST', '/api/jobs'], ['POST', '/api/agents/run'], ['POST', '/api/billing/draft'], ['POST', '/api/inputs/reset'], ['GET', '/api/org/security']] as const) {
      const past = await who(async (_v, role) => {
        const res = await route(path, method);
        if (res.status === 403) expect(await res.json(), `${role} ${path}`).toMatchObject({ code: 'forbidden' });
        return res.status !== 403;
      });
      expect(past, `${method} ${path}`).toEqual(BEFORE);
    }
  }, 240_000);

  it('the outbox, the Toast re-check and the security log', async () => {
    expect(await who(async (v) => !(await refused(() => listOutbox(db, v))))).toEqual(BEFORE);
    expect(await who(async (v) => !(await refused(() => recheckToast(db, v))))).toEqual(BEFORE);
    expect(await who(async (v) => !(await refused(() => orgSecurityLog(db, v))))).toEqual(BEFORE);
  });

  it('the team: invite, revoke, change or remove someone, and see the invites that are waiting', async () => {
    await createInvite(db, await as('owner'), { role: 'gm', rooms: ['berkeley'] });
    expect(await who(async (v) => !(await refused(() => createInvite(db, v, {}))))).toEqual(BEFORE);
    expect(await who(async (v) => !(await refused(() => revokeInvite(db, v, ID))))).toEqual(BEFORE);
    expect(await who(async (v) => !(await refused(() => updateMember(db, v, 'nobody', {}))))).toEqual(BEFORE);
    expect(await who(async (v) => !(await refused(() => removeMember(db, v, 'nobody'))))).toEqual(BEFORE);
    expect(await who(async (v) => (await listMembers(db, v)).invites.length > 0)).toEqual(BEFORE);
  });

  it('Data inputs offers the reset only to those who may use it', async () => {
    expect(await who(async (v) => (await inputHistory(db, v, {})).canReset)).toEqual(BEFORE);
  }, 120_000);

  it('a meeting someone else is running: who is offered the takeover, and who gets it', async () => {
    await db.insert(users).values({ id: 'chair', name: 'Chair', email: 'chair@example.com' });
    const chair = { orgId: base.orgId, userId: 'chair', role: 'owner' as const, rooms: null };
    const now = new Date('2026-11-12T16:00:00Z');
    const agenda = buildAgenda(deriveRoom(SEED, 'berkeley'), { sample: true, now });
    const started = await startMeeting(db, chair, { roomId: 'berkeley', agenda, attendees: [] }, now);
    const id = started.live!.id;
    const offered: string[] = [];
    const took: string[] = [];
    for (const role of ROLES as string[]) {
      const v = await as(role);
      const seen = (await loadMeeting(db, v, 'berkeley', now)).live!;
      expect(seen.canEdit, role).toBe(false);
      if (seen.canTakeOver) offered.push(role);
      try {
        await saveMeeting(db, v, { id, version: seen.version, takeover: true }, now);
        took.push(role);
        // The chair takes it back, so the next role meets the same held meeting.
        const mine = (await loadMeeting(db, chair, 'berkeley', now)).live!;
        await saveMeeting(db, chair, { id, version: mine.version, takeover: true }, now);
      // Changed on purpose (finish-meeting, 2026-12-08): the accountant may not run a meeting at all, so it is refused by role.
      } catch (e) { expect((e as Error).message, role).toMatch(role === 'accountant' ? /Only an owner, admin, regional manager, GM or floor manager/ : /Someone else/); }
    }
    expect(offered).toEqual(BEFORE);
    expect(took).toEqual(BEFORE);
  }, 120_000);

  it('“owners and admins need two-step”: who it holds, at the gate and on every screen that says so', async () => {
    const policy = { ...DEFAULT_POLICY, twoStep: 'admins' as const };
    const session = { createdAt: new Date(), authMethod: 'password', authProvider: null, twoStepAt: null };
    expect(await who((_v, role) => gateFor({ user: { twoFactorEnabled: false }, session, role: role as Role, policy, providers: [] }) === 'enroll')).toEqual(BEFORE);
    // With the rule off nobody is held, and with "everyone" every role is: the role only matters for "admins".
    expect(await who((_v, role) => gateFor({ user: { twoFactorEnabled: false }, session, role: role as Role, policy: DEFAULT_POLICY, providers: [] }) !== null)).toEqual([]);
    expect(await who((_v, role) => gateFor({ user: { twoFactorEnabled: false }, session, role: role as Role, policy: { ...policy, twoStep: 'everyone' }, providers: [] }) === 'enroll')).toEqual(ROLES);
    await db.insert(orgSecurity).values({ orgId: base.orgId, twoStep: 'admins' }).onConflictDoUpdate({ target: orgSecurity.orgId, set: { twoStep: 'admins' } });
    try {
      expect(await who(() => twoStepRequiredFor(db, base.userId))).toEqual(BEFORE);
      expect(await who(async (v) => (await accountSecurity(db, v, null)).required)).toEqual(BEFORE);
      expect(await who(async (v) => (await orgSecurityView(db, v)).people.find((p) => p.you)!.must)).toEqual(BEFORE);
    } finally { await db.delete(orgSecurity).where(eq(orgSecurity.orgId, base.orgId)); }
  });

  it('an owner cannot reset the two-step of someone who runs another group', async () => {
    // The person being reset is in this group and, in another real group, holds each role in turn.
    await db.insert(users).values({ id: 'two', name: 'Two', email: 'two@example.com', twoFactorEnabled: true });
    await db.insert(memberships).values({ orgId: base.orgId, userId: 'two', role: 'gm', rooms: ['berkeley'] });
    const [other] = await db.insert(orgs).values({ name: 'Elsewhere', sample: false }).returning({ id: orgs.id });
    await db.insert(memberships).values({ orgId: other!.id, userId: 'two', role: 'floor', rooms: ['x'] });
    const owner = await as('owner');
    const fresh = { createdAt: new Date(), authMethod: 'password', authProvider: null, twoStepAt: null };
    const held: string[] = [];
    for (const role of ROLES as string[]) {
      await db.update(users).set({ twoFactorEnabled: true }).where(eq(users.id, 'two'));
      await db.update(memberships).set({ role: role as Role }).where(and(eq(memberships.orgId, other!.id), eq(memberships.userId, 'two')));
      try { await resetMemberTwoStep(db, owner, { userId: 'two' }, fresh, new Headers()); } catch (e) {
        expect(e, role).toBeInstanceOf(InputError);
        expect((e as Error).message, role).toMatch(/also runs another group/);
        held.push(role);
      }
    }
    expect(held).toEqual(BEFORE);
    await db.delete(memberships).where(eq(memberships.userId, 'two'));
  }, 120_000);

  it('a note about a room, and a card to hand over: one who runs the group is included whatever rooms they hold', async () => {
    // Only a role that runs the group is counted in for a room outside its list. Everyone is given Berkeley here
    // (an owner too, which the app never does) so the answer is the role's alone; the room asked about is Oakland.
    await db.insert(actions).values({ orgId: base.orgId, roomId: 'oakland', key: 'fences', value: { al: { email: true, quiet: false, onePerService: false } } });
    const mailed: string[] = [];
    const offered: string[] = [];
    for (const role of ROLES as string[]) {
      await as(role, ['berkeley']);
      await notify(db, { orgId: base.orgId, roomId: 'oakland', kind: 'sync.test', title: `A note for ${role}`, dedupe: `role-table:${role}` });
      if ((await db.select({ id: outbox.id }).from(outbox).where(and(eq(outbox.toUserId, base.userId), eq(outbox.subject, `Coversight: A note for ${role}`)))).length) mailed.push(role);
      if ((await peopleFor(db, base.orgId, 'oakland')).some((p) => p.userId === base.userId)) offered.push(role);
    }
    expect(mailed).toEqual(BEFORE);
    expect(offered).toEqual(BEFORE);
  }, 120_000);

  it('who is recorded as an action’s owner when a meeting closes without one is decided by the same permission', () => {
    // The one check with no table above (a closed meeting needs an owner on every action, so the stand-in is rarely
    // reached): its line is pinned as it reads on either side of the move.
    const src = readFileSync('server/page/meeting.ts', 'utf8');
    expect(/defaultOwner: roomLevel\(v\.role\) \? by : 'Owner'/.test(src) || /defaultOwner: can\(v\.role, 'group\.manage'\) \? 'Owner' : by/.test(src)).toBe(true);
  });
});
