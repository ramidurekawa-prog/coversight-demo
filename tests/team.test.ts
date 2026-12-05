import { readFileSync } from 'node:fs';

import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import * as core from '../components/screens/core.jsx';
import { deriveRoom } from '../lib/data/model.js';
import { getAuth } from '../server/auth';
import type { Db } from '../server/db/client';
import { auditLog, inputs, invites, memberships, orgs, outbox, roomData, securityEvents, sessions, users } from '../server/db/schema';
import { loadDataset } from '../server/dataset';
import { commitInput, createSampleOrg } from '../server/org';
import { errorResponse, orgCookie, setOrgCookie, viewerAndGate, viewerFor } from '../server/session';
import { POST as switchGroup } from '../app/api/orgs/switch/route';
import { acceptInvite, createInvite, createOwnOrg, deleteOrg, exportOrg, listMembers, listOrgs, peekInvite, removeMember, revokeInvite, updateMember } from '../server/team';
import { freshDb } from './helpers/db';

let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'owner@example.com' }, { id: 'u2', name: 'Gina', email: 'gina@example.com' }, { id: 'u3', name: 'Al', email: 'al@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});
const group = { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }, { name: 'Pier 9 Café', seats: 40 }] };

describe('your own group', () => {
  it('creates rooms from your names, works on every figure today, and holds no sample verifications', async () => {
    const org = await createOwnOrg(db, 'u1', group);
    expect(org.sample).toBe(false);
    const { ds } = (await loadDataset(db, org.id))!;
    expect(Object.keys(ds.rooms)).toEqual(['harbor-grill', 'pier-9-caf']);
    expect(ds.rooms['harbor-grill'].profile).toMatchObject({ name: 'Harbor Grill', seats: 90, awaitingData: true });
    expect(ds.proof).toEqual([]);
    expect(deriveRoom(ds, 'pier-9-caf').week.net).toBeGreaterThan(0);
    // The screens' loader runs on it too.
    core.cvLoad(ds, 'harbor-grill');
    const c = core as unknown as { CV_D: { profile: { name: string } }; CV_GROUP: unknown };
    expect(c.CV_D.profile.name).toBe('Harbor Grill');
    expect(c.CV_GROUP).toBeTruthy();
    expect((await listOrgs(db, 'u1')).map((o) => o.name)).toEqual(['Rosewood Restaurant Group (sample)', 'Harbor Hospitality']);
  });

  it('refuses a group with no rooms or junk names', async () => {
    await expect(createOwnOrg(db, 'u1', { name: 'X', rooms: [] })).rejects.toThrow(/invalid group/);
    await expect(createOwnOrg(db, 'u1', { name: 'Fine', rooms: Array.from({ length: 13 }, (_, i) => ({ name: `R${i}`, seats: 10 })) })).rejects.toThrow(/invalid group/);
  });

  it('the switcher cookie picks which group you see, and only yours', async () => {
    const own = await createOwnOrg(db, 'u1', group);
    const res = await getAuth().api.signUpEmail({ body: { email: 'z@example.com', password: 'correct horse battery', name: 'Z' }, asResponse: true });
    const session = res.headers.get('set-cookie')!.split(';')[0]!;
    const first = await viewerFor(new Headers({ cookie: session }), db);
    expect(first.orgId).not.toBe(own.id); // Z isn't in Harbor
    expect(orgCookie(new Headers({ cookie: `a=b; cv-org=${own.id}` }))).toBe(own.id);
    expect(setOrgCookie(own.id)).toMatch(/^cv-org=.*HttpOnly; SameSite=Lax/);
    const tricked = await viewerFor(new Headers({ cookie: `${session}; cv-org=${own.id}` }), db);
    expect(tricked.orgId).toBe(first.orgId);
  });

  /* A person in two groups, signed in, with the cookie for each request. */
  const twoGroups = async () => {
    const res = await getAuth().api.signUpEmail({ body: { email: 'z@example.com', password: 'correct horse battery', name: 'Z' }, asResponse: true });
    const session = res.headers.get('set-cookie')!.split(';')[0]!;
    const a = (await viewerFor(new Headers({ cookie: session }), db)).orgId; // Z's own sample group
    const zId = (await db.select().from(users).where(eq(users.email, 'z@example.com')))[0]!.id;
    await db.insert(memberships).values({ orgId, userId: zId, role: 'gm', rooms: null });
    const ask = (cookieOrg: string | null, showing?: string) => new Headers({ cookie: cookieOrg ? `${session}; cv-org=${cookieOrg}` : session, ...(showing ? { 'x-cv-group': showing } : {}) });
    return { session, a, b: orgId, zId, ask };
  };

  it('a tab showing one group is refused once the browser is in another, and nothing is served from the wrong one', async () => {
    const { a, b, zId, ask } = await twoGroups();
    // The tab and the browser agree: served.
    expect((await viewerFor(ask(a, a), db)).orgId).toBe(a);
    expect((await viewerFor(ask(b, b), db)).orgId).toBe(b);
    // The browser moved to B in another tab; this tab still shows A.
    await expect(viewerFor(ask(b, a), db)).rejects.toMatchObject({ name: 'ConflictError', detail: { reason: 'group_switched' } });
    await expect(viewerFor(ask(a, b), db)).rejects.toMatchObject({ name: 'ConflictError', detail: { reason: 'group_switched' } });
    // The reply is a 409 the browser can branch on.
    const refused = errorResponse(await viewerFor(ask(b, a), db).catch((e) => e));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'conflict', reason: 'group_switched' });
    // Taken out of A while the cookie and the tab still say A: refused, not quietly served from B.
    await db.delete(memberships).where(and(eq(memberships.orgId, a), eq(memberships.userId, zId)));
    await expect(viewerFor(ask(a, a), db)).rejects.toMatchObject({ detail: { reason: 'group_switched' } });
    expect((await viewerFor(ask(a), db)).orgId).toBe(b);
  });

  it('a request that names no group is served as before: the first load, the sign-in screens and a sample visitor', async () => {
    const { a, b, ask } = await twoGroups();
    // The first load of a tab (/api/state) names no group, whatever the cookie says.
    expect((await viewerFor(ask(null), db)).orgId).toBe(a);
    expect((await viewerFor(ask(b), db)).orgId).toBe(b);
    // The sign-in screens read the viewer and what is still owed, with no group named.
    expect((await viewerAndGate(ask(b), db)).viewer.orgId).toBe(b);
    // A sample visitor: no group yet on the first request (one is made), then every request names it.
    const guest = await getAuth().api.signInAnonymous({ asResponse: true });
    const cookie = guest.headers.get('set-cookie')!.split(';')[0]!;
    const first = await viewerFor(new Headers({ cookie }), db);
    expect(first.anonymous).toBe(true);
    expect((await viewerFor(new Headers({ cookie, 'x-cv-group': first.orgId }), db)).orgId).toBe(first.orgId);
    // The engine sends the header only once it knows its group, and never on the load itself.
    const src = readFileSync(new URL('../components/engine.js', import.meta.url), 'utf8');
    expect(src).toMatch(/const sentFor = bind && state\.mode === 'server' \? state\.org\?\.id \?\? null : null;/);
    expect(src).toMatch(/api\('\/api\/state', \{ signal: AbortSignal\.timeout\(20_000\) \}, \{ bind: false \}\)/);
  });

  it('switching group works from a tab that still shows the old one, and only to your own groups', async () => {
    const { a, b, ask } = await twoGroups();
    const post = (h: Headers, to: string) => { h.set('content-type', 'application/json'); return switchGroup(new Request('http://localhost/api/orgs/switch', { method: 'POST', headers: h, body: JSON.stringify({ orgId: to }) })); };
    // Cookie already on B (moved in another tab), this tab shows A and asks to go to B, or back to A.
    for (const to of [b, a]) {
      const res = await post(ask(b, a), to);
      expect(res.status).toBe(200);
      expect(res.headers.get('set-cookie')).toContain(`cv-org=${to}`);
    }
    const other = await createOwnOrg(db, 'u1', group);
    expect((await post(ask(a, a), other.id)).status).toBe(403);
  });

  it('removing someone ends every session they have and says so in the security log; leaving keeps yours', async () => {
    const { session, b, zId, ask } = await twoGroups();
    // A second device, signed in as the same person.
    await getAuth().api.signInEmail({ body: { email: 'z@example.com', password: 'correct horse battery' }, asResponse: true });
    expect(await db.select().from(sessions).where(eq(sessions.userId, zId))).toHaveLength(2);
    expect((await viewerFor(ask(b), db)).orgId).toBe(b);
    // The owner's own session is not touched by removing someone else.
    const mine = await getAuth().api.signUpEmail({ body: { email: 'boss@example.com', password: 'correct horse battery', name: 'Boss' }, asResponse: true });
    const bossId = (await db.select().from(users).where(eq(users.email, 'boss@example.com')))[0]!.id;
    await db.insert(memberships).values({ orgId, userId: bossId, role: 'owner', rooms: null });
    const boss = { orgId, userId: bossId, role: 'owner' as const, rooms: null };

    await removeMember(db, boss, zId);
    expect(await db.select().from(sessions).where(eq(sessions.userId, zId))).toHaveLength(0);
    await expect(viewerFor(new Headers({ cookie: session }), db)).rejects.toMatchObject({ status: 401 });
    await expect(viewerFor(ask(b, b), db)).rejects.toMatchObject({ status: 401 });
    expect(await db.select().from(sessions).where(eq(sessions.userId, bossId))).toHaveLength(1);
    const log = await db.select().from(securityEvents).where(and(eq(securityEvents.userId, zId), eq(securityEvents.action, 'sessions.revoked')));
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ orgId, detail: { by: bossId, reason: 'removed' } });
    // Their login stays: they can sign in again, and land in a group of their own.
    const back = await getAuth().api.signInEmail({ body: { email: 'z@example.com', password: 'correct horse battery' }, asResponse: true });
    expect((await viewerFor(new Headers({ cookie: back.headers.get('set-cookie')!.split(';')[0]! }), db)).orgId).not.toBe(b);

    // Leaving on your own: out of the group, still signed in.
    const bossCookie = mine.headers.get('set-cookie')!.split(';')[0]!;
    await removeMember(db, boss, bossId);
    expect(await db.select().from(sessions).where(eq(sessions.userId, bossId))).toHaveLength(1);
    expect((await viewerFor(new Headers({ cookie: bossCookie }), db)).orgId).not.toBe(orgId);
    expect(await db.select().from(securityEvents).where(and(eq(securityEvents.userId, bossId), eq(securityEvents.action, 'sessions.revoked')))).toHaveLength(0);
  });
});

describe('invites and roles', () => {
  it('a GM invite link works once, joins with the right rooms, and only a hash is stored', async () => {
    const { token, link } = await createInvite(db, owner(), { role: 'gm', rooms: ['berkeley'], email: 'gina@example.com' });
    expect(link).toBe(`/join/${token}/`);
    const [row] = await db.select().from(invites);
    expect(row!.tokenHash).not.toContain(token);
    expect(await peekInvite(db, token)).toEqual({ org: 'Rosewood Restaurant Group (sample)', role: 'gm', rooms: ['berkeley'], email: 'gina@example.com' });
    expect((await db.select().from(outbox).where(eq(outbox.kind, 'invite')))[0]!.toAddress).toBe('gina@example.com');
    await expect(acceptInvite(db, 'u2', true, token)).rejects.toThrow(/Create an account/);
    // Bound to its address: another account can't use it, and the right one must have proved its email.
    await expect(acceptInvite(db, 'u3', false, token)).rejects.toMatchObject({ reason: 'wrong_account', invited: 'gina@example.com' });
    await expect(acceptInvite(db, 'u2', false, token)).rejects.toMatchObject({ reason: 'verify_email' });
    expect(await db.select().from(memberships).where(eq(memberships.userId, 'u2'))).toHaveLength(0);
    await db.update(users).set({ emailVerified: true }).where(eq(users.id, 'u2'));
    expect(await acceptInvite(db, 'u2', false, token)).toEqual({ orgId });
    await expect(acceptInvite(db, 'u3', false, token)).rejects.toThrow(/expired or was already used/);
    expect(await peekInvite(db, token)).toEqual({ ended: 'used', org: 'Rosewood Restaurant Group (sample)' });
    const m = (await listMembers(db, owner())).people.find((p) => p.userId === 'u2')!;
    expect(m).toMatchObject({ role: 'gm', rooms: ['berkeley'] });
    // The GM sees only Berkeley.
    const { ds } = (await loadDataset(db, orgId, ['berkeley']))!;
    expect(Object.keys(ds.rooms)).toEqual(['berkeley']);
  });

  it('who can invite and change what', async () => {
    const gm = { orgId, userId: 'u2', role: 'gm' as const, rooms: ['berkeley'] };
    const admin = { orgId, userId: 'u3', role: 'admin' as const, rooms: null };
    await expect(createInvite(db, gm, { role: 'gm', rooms: ['berkeley'] })).rejects.toThrow(/owner or admin/);
    await expect(createInvite(db, admin, { role: 'owner' })).rejects.toThrow(/Only an owner can invite another owner/);
    await expect(createInvite(db, owner(), { role: 'gm', rooms: [] })).rejects.toThrow(/at least one room/);
    await expect(createInvite(db, owner(), { role: 'gm', rooms: ['paris'] })).rejects.toThrow(/no room 'paris'/);
    // Owners and admins see money: their invite must name the person.
    await expect(createInvite(db, admin, { role: 'admin' })).rejects.toThrow(/needs the person’s email/);
    const { invite } = await createInvite(db, admin, { role: 'admin', email: 'new-admin@example.com' });
    await revokeInvite(db, admin, invite.id);
    expect((await listMembers(db, owner())).invites).toEqual([]);
  });

  it('a link-only GM invite still works for whoever signs in with it', async () => {
    const { token } = await createInvite(db, owner(), { role: 'floor', rooms: ['oakland'] });
    expect(await acceptInvite(db, 'u3', false, token)).toEqual({ orgId });
  });

  it('a revoked or expired invite says which', async () => {
    const a = await createInvite(db, owner(), { role: 'gm', rooms: ['oakland'] });
    await revokeInvite(db, owner(), a.invite.id);
    expect(await peekInvite(db, a.token)).toMatchObject({ ended: 'revoked' });
    const b = await createInvite(db, owner(), { role: 'gm', rooms: ['oakland'] });
    await db.update(invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invites.id, b.invite.id));
    expect(await peekInvite(db, b.token)).toMatchObject({ ended: 'expired' });
  });

  it('roles change, the last owner can’t be demoted or removed, and removing keeps the login', async () => {
    await db.insert(memberships).values({ orgId, userId: 'u2', role: 'admin', rooms: null });
    await updateMember(db, owner(), 'u2', { role: 'gm', rooms: ['walnut'] });
    expect((await listMembers(db, owner())).people.find((p) => p.userId === 'u2')).toMatchObject({ role: 'gm', rooms: ['walnut'] });
    await expect(updateMember(db, owner(), 'u1', { role: 'admin' })).rejects.toThrow(/at least one owner/);
    await expect(removeMember(db, owner(), 'u1')).rejects.toThrow(/at least one owner/);
    await expect(updateMember(db, { orgId, userId: 'u2', role: 'gm', rooms: ['walnut'] }, 'u1', { role: 'gm', rooms: ['walnut'] })).rejects.toThrow(/owner or admin/);
    await removeMember(db, owner(), 'u2');
    expect((await listMembers(db, owner())).people.map((p) => p.userId)).toEqual(['u1']);
    expect(await db.select().from(users).where(eq(users.id, 'u2'))).toHaveLength(1);
  });
});

describe('export and delete', () => {
  it('exports everything the group owns, and nothing secret', async () => {
    await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [{ item: 'Salmon', qty: 2, reason: 'spoiled' }] });
    await createInvite(db, owner(), { role: 'admin', email: 'new-admin@example.com' });
    const out = await exportOrg(db, owner());
    expect(out.format).toBe('coversight-export/v3');
    expect(out.rooms.length).toBe(4);
    expect(out.roomData.length).toBeGreaterThan(50);
    expect(out.inputs).toHaveLength(1);
    expect(out.members).toEqual([expect.objectContaining({ email: 'owner@example.com', role: 'owner' })]);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/token_?hash|password|tokenHash/i);
    await expect(exportOrg(db, { ...owner(), role: 'admin' })).rejects.toThrow(/Only an owner/);
  });

  it('deletes the group and everything in it after typing its name; logins stay', async () => {
    await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [{ item: 'Salmon', qty: 2, reason: 'spoiled' }] });
    await expect(deleteOrg(db, owner(), 'wrong')).rejects.toThrow(/exact name/);
    expect(await deleteOrg(db, owner(), 'Rosewood Restaurant Group (sample)')).toEqual({ deleted: 'Rosewood Restaurant Group (sample)' });
    for (const t of [orgs, memberships, roomData, inputs, auditLog]) expect(await db.select().from(t)).toEqual([]);
    expect((await db.select().from(users)).length).toBe(3);
  });
});
