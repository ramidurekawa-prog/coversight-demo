// The accountant and regional roles (release record D4), held to the one list
// in lib/auth/roles.js:
//   - anything the list does not name is refused,
//   - a regional manager can do what a GM can, in their rooms only,
//   - an accountant sees the books and approves them, and never gets people's
//     names, the team, group settings or a say in the schedule.
import { readFileSync } from 'node:fs';

import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { can, needsRooms, PERMISSIONS, ROLES } from '../lib/auth/roles.js';
import { loadActions, saveAction } from '../server/actions';
import { decide } from '../server/agents/service';
import { getAuth, resetAuth } from '../server/auth';
import { setDb, type Db } from '../server/db/client';
import { agentProposals, memberships } from '../server/db/schema';
import { InputError } from '../server/org';
import { redactStaff, staffSummary } from '../server/page/staff';
import { STAFFING_APPROVERS } from '../server/page/staffing';
import { peopleFor } from '../server/page/today';
import { AuthError, groupWide, viewerFor, type Role, type Viewer } from '../server/session';
import { createInvite, updateMember } from '../server/team';
import { freshDb } from './helpers/db';

type Entry = { route: string; method: string; auth: string; roles: 'any' | string[] | null; scope: string; roomParam?: string };
const MATRIX = (JSON.parse(readFileSync('docs/release/routes.json', 'utf8')) as { routes: Entry[] }).routes.filter((e) => e.auth === 'session');
type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const ID = '00000000-0000-4000-8000-000000000000';
async function call(e: Entry, headers: Headers, query = '') {
  const mod = (await import(`../app${e.route}/route`)) as Record<string, Handler>;
  const req = new Request(`http://localhost${e.route}${query}`, { method: e.method, headers: new Headers([...headers, ['content-type', 'application/json']]), body: e.method === 'GET' ? undefined : '{}' });
  return mod[e.method]!(req, { params: Promise.resolve({ id: ID, userId: 'nobody', token: 'x'.repeat(32), job: 'sync', provider: 'square' }) });
}
const status = async (fn: () => Promise<unknown>) => { try { await fn(); return 200; } catch (e) { return e instanceof AuthError ? e.status : e instanceof InputError ? 400 : 500; } };

describe('the list of roles', () => {
  it('the migration only adds the two role names', () => {
    const sqlText = readFileSync('server/db/migrations/0019_lively_magdalene.sql', 'utf8');
    expect(sqlText.split('--> statement-breakpoint').map((x) => x.trim())).toEqual([
      `ALTER TYPE "public"."member_role" ADD VALUE 'accountant';`,
      `ALTER TYPE "public"."member_role" ADD VALUE 'regional';`,
    ]);
  });

  it('refuses anything it does not name', () => {
    for (const p of Object.keys(PERMISSIONS)) for (const r of ['', 'viewer', 'OWNER', 'manager', undefined, null, 7]) expect(can(r as never, p), `${String(r)} ${p}`).toBe(false);
    for (const r of ROLES) for (const p of ['', 'everything', 'toString', '__proto__', 'constructor']) expect(can(r, p), `${r} ${p}`).toBe(false);
  });

  it('keeps what owner, admin, GM and floor manager could already do', () => {
    const held = (p: string) => ROLES.filter((r: string) => can(r, p) && !['accountant', 'regional'].includes(r)).sort();
    expect(held('group.manage')).toEqual(['admin', 'owner']);
    expect(held('rooms.all')).toEqual(['admin', 'owner']);
    for (const p of ['policy.write', 'staffing.approve', 'staff.names', 'mail.send']) expect(held(p), p).toEqual(['admin', 'gm', 'owner']);
    expect(ROLES.filter((r: string) => groupWide(r))).toEqual(['owner', 'admin']);
  });

  it('keeps the owner-only things with the owner, checked from the list (B1.3b2)', async () => {
    expect(ROLES.filter((r: string) => can(r, 'group.own'))).toEqual(['owner']);
    // No server file or route decides "is this person an owner?" for itself any more. What may stay is a
    // question about the member being acted on (m.role), and the owner's way in past company sign-in.
    const { readdirSync } = await import('node:fs');
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));
    const typed = [...files('server'), ...files('app/api')].flatMap((f) => readFileSync(f, 'utf8').split('\n')
      .filter((line) => /\brole\s*[!=]==?\s*['"](owner|admin)['"]|['"](owner|admin)['"]\s*[!=]==?\s*[\w.?]*role\b|\[[^\]]*['"](owner|admin)['"][^\]]*\]\.includes\([\w.?]*role\)/.test(line))
      // What may stay asks about the member being acted on, never about the person asking.
      .filter((line) => !/\b(m|p\.data|u)\??\.role\b/.test(line.replace(/!can\([^)]*\)/g, '')) || /\b(v|actor|viewer)\.role\s*[!=]==/.test(line))
      .map((line) => `${f}: ${line.trim()}`));
    // Changed on purpose (review finding H): there is no exception left. The owner's way in past company sign-in asks the list too (`group.own`).
    expect(typed).toEqual([]);
    const { gateFor, DEFAULT_POLICY } = await import('../server/security');
    const companyOnly = (role: string, session: object = {}) => gateFor({ user: { twoFactorEnabled: false }, session: { createdAt: new Date(), authMethod: 'password', ...session } as never, role: role as never, policy: { ...DEFAULT_POLICY, ssoOnly: true, twoStep: 'off' }, providers: ['acme'] });
    for (const role of ROLES) expect(companyOnly(role), role).toBe(can(role, 'group.own') ? null : 'sso');
    expect(ROLES.filter((r: string) => companyOnly(r) === null)).toEqual(['owner']);
    // An unknown role is held like everyone else, and coming in through the company's provider passes for any role.
    expect(companyOnly('viewer')).toBe('sso');
    for (const role of ROLES) expect(companyOnly(role, { authMethod: 'sso', authProvider: 'acme' }), role).toBeNull();
    // The same for the setup screens that show or hide owner and admin controls: they ask the list, with no exception.
    const screens = ['security', 'data', 'connect'].map((p) => `components/screens/pages/${p}.jsx`);
    const byHand = screens.flatMap((f) => readFileSync(f, 'utf8').split('\n')
      .filter((line) => /['"](owner|admin)['"]/.test(line) && /role/i.test(line) && /[!=]==?|\.includes\(/.test(line))
      .map((line) => `${f}: ${line.trim()}`));
    expect(byHand).toEqual([]);
    for (const f of screens) expect(readFileSync(f, 'utf8'), f).toMatch(/\bcan\([\w.?]*role, 'group\.(own|manage)'\)/);
  });

  it('every owner-or-admin check on the server names its permission: no helper stands between it and the list (B1.3b2g)', async () => {
    // `roomLevel(role)` and `groupWide(role)` asked the one list, but did not say what they asked. The files that used
    // them now write `can(role, 'group.manage')`; tests/role-table.test.ts walks every role through each of them.
    const { readdirSync } = await import('node:fs');
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));
    const all = [...files('server'), ...files('app/api')];
    const lines = (test: (line: string) => boolean, skip: string[] = []) => all.filter((f) => !skip.includes(f)).flatMap((f) => readFileSync(f, 'utf8').split('\n').filter(test).map((line) => `${f}: ${line.trim().slice(0, 120)}`));
    // The two helpers are gone from every service and route. `groupWide` stays in server/session.ts for the tests that read it.
    expect(lines((line) => /\b(roomLevel|groupWide)\b/.test(line), ['server/session.ts'])).toEqual([]);
    expect(readFileSync('server/session.ts', 'utf8')).not.toMatch(/\broomLevel\b/);
    // No saved key, and nothing else, keeps its own list of role names to test a role against: a list comes from rolesWith().
    expect(lines((line) => /\b(writers|readers|roles|only|allowed|may)\s*[:=]\s*\[\s*['"](owner|admin|regional|gm|floor|accountant)['"]/.test(line))).toEqual([]);
    expect(lines((line) => /\[[^\]]*['"](owner|admin|regional|gm|floor|accountant)['"][^\]]*\]\.(includes|indexOf|some)\([\w.?!]*role\b/.test(line))).toEqual([]);
    // The files that were moved each ask the list by name.
    const moved = ['server/actions.ts', 'server/notify.ts', 'server/security.ts', 'server/team.ts', 'server/toast-conn.ts', 'server/page/inputs.ts', 'server/page/meeting.ts', 'server/page/today.ts',
      'app/api/jobs/route.ts', 'app/api/agents/run/route.ts', 'app/api/billing/draft/route.ts', 'app/api/inputs/reset/route.ts', 'app/api/org/security/route.ts'];
    for (const f of moved) expect(readFileSync(f, 'utf8'), f).toMatch(/\bcan\([\w.?]*role, 'group\.manage'\)/);
  });

  it('Staff, Today, Service, Billing and Accountant ask the one list, with the same answer for every role', async () => {
    const { pageVoice } = await import('../lib/auth/roles.js');
    // Today and Service speak three ways. What the pages wrote by hand, for every role and for nobody signed in:
    const byHandVoice = (role: string | undefined) => (['gm', 'floor'].includes(role as string) ? role : role === 'regional' ? 'gm' : null);
    for (const role of [...ROLES, undefined, 'viewer']) expect(pageVoice(role), String(role)).toBe(byHandVoice(role));
    // Staff hid names from the demo's accountant view by name; the demo's views are owner, GM and accountant.
    const { CV_ROLES } = await import('../lib/pages.js');
    for (const role of Object.keys(CV_ROLES)) expect(!can(role, 'staff.names'), role).toBe(role === 'accountant');
    // Billing: the owner's controls were `role === 'owner'`.
    for (const role of ROLES) expect(can(role, 'group.own'), role).toBe(role === 'owner');
    // Billing and Accountant showed a real group's books to everyone but a GM and a floor manager. The list says who
    // reads the books; the one role that changes is the regional manager, whom the server refused the books anyway
    // (GET /api/billing needs books.view), so they now get the sample's story like a GM instead of an error.
    expect(ROLES.filter((r: string) => !['gm', 'floor'].includes(r) && !can(r, 'books.view'))).toEqual(['regional']);
    expect(ROLES.filter((r: string) => ['gm', 'floor'].includes(r) && can(r, 'books.view'))).toEqual([]);
    const pages = ['staff', 'today', 'service', 'billing', 'accountant', 'how'].map((p) => `components/screens/pages/${p}.jsx`);
    // No line asks who the signed-in person is by a role's name, and none hides something from "the accountant" by name.
    const byHand = pages.flatMap((f) => readFileSync(f, 'utf8').split('\n')
      .filter((line) => /viewer\??\.role\s*[!=]==?\s*['"]|['"]\s*[!=]==?\s*[\w.?]*viewer\??\.role\b|\]\.includes\([\w.?]*role\)|\bcv\.role\s*[!=]==?\s*['"](accountant|owner|admin|floor|regional)['"]/.test(line))
      .map((line) => `${f}: ${line.trim().slice(0, 120)}`));
    expect(byHand).toEqual([]);
    const src = (p: string) => readFileSync(`components/screens/pages/${p}.jsx`, 'utf8');
    expect(src('staff')).toMatch(/if \(!can\(cv\.role, 'staff\.names'\)\) return false;/);
    for (const p of ['today', 'service']) expect(src(p), p).toMatch(/pageVoice\(eng\.viewer\?\.role\) \?\? \(cv\.role === 'gm' \? 'gm' : 'owner'\)/);
    expect(src('billing')).toMatch(/const isOwner = can\(eng\.viewer\?\.role, 'group\.own'\);/);
    for (const p of ['billing', 'accountant']) expect(src(p), p).toMatch(/!eng\.org\.sample && can\(eng\.viewer\?\.role, 'books\.view'\)/);
  });

  it('gives a regional manager exactly what a GM has', () => {
    for (const p of Object.keys(PERMISSIONS)) expect(can('regional', p), p).toBe(can('gm', p));
    expect(needsRooms('regional')).toBe(true);
  });

  it('gives an accountant the books and nothing else', () => {
    expect(Object.keys(PERMISSIONS).filter((p) => can('accountant', p)).sort()).toEqual(['books.view', 'books.write', 'rooms.all']);
    expect(needsRooms('accountant')).toBe(false);
  });
});

describe('the two roles, on the server', () => {
  let db: Db;
  let me: Headers;
  let base: Viewer;
  const as = async (role: Role, rooms: string[] | null) => {
    await db.update(memberships).set({ role, rooms }).where(eq(memberships.userId, base.userId));
    return { ...base, role, rooms } as Viewer;
  };

  beforeAll(async () => {
    db = await freshDb();
    setDb(db);
    resetAuth();
    const res = await getAuth().api.signUpEmail({ body: { email: 'books@example.com', password: 'correct horse battery', name: 'Books' }, asResponse: true });
    me = new Headers({ cookie: res.headers.get('set-cookie')!.split(';')[0]! });
    base = await viewerFor(me, db);
  }, 120_000);

  for (const [role, rooms] of [['accountant', null], ['regional', ['berkeley']]] as [Role, string[] | null][]) {
    it(`${role}: refused on every route the list keeps from them`, async () => {
      await as(role, rooms);
      expect((await viewerFor(me, db)).role).toBe(role);
      const kept = MATRIX.filter((x) => Array.isArray(x.roles) && !x.roles.includes(role));
      expect(kept.length).toBeGreaterThan(20);
      for (const e of kept) {
        const res = await call(e, me);
        expect(res.status, `${e.method} ${e.route}`).toBe(403);
        expect(await res.json(), `${e.method} ${e.route}`).toMatchObject({ code: 'forbidden' });
      }
    }, 120_000);
  }

  it('an accountant never runs the team, the group or billing’s last step', async () => {
    await as('accountant', null);
    for (const [method, route] of [['POST', '/api/team/invites'], ['POST', '/api/team/members/[userId]'], ['POST', '/api/jobs'], ['POST', '/api/agents/run'], ['POST', '/api/inputs/reset'], ['GET', '/api/outbox'], ['GET', '/api/export'], ['POST', '/api/org/delete'], ['GET', '/api/org/security'], ['POST', '/api/billing/draft'], ['POST', '/api/billing/finalize'], ['POST', '/api/billing/retry'], ['POST', '/api/page/staff/coach']]) {
      const e = MATRIX.find((x) => x.route === route && x.method === method);
      expect(e, route).toBeTruthy();
      expect((await call(e!, me)).status, `${method} ${route}`).toBe(403);
    }
  }, 120_000);

  it('an accountant sees invoices and keeps the books', async () => {
    const v = await as('accountant', null);
    const res = await call(MATRIX.find((x) => x.route === '/api/billing' && x.method === 'GET')!, me);
    expect(res.status).toBe(200);
    expect(Object.keys(await res.json())).toContain('invoices');
    expect(await status(() => saveAction(db, v, { key: 'accountant.calendar', value: { calendar: '445' } }))).toBe(200);
    expect(await status(() => saveAction(db, v, { key: 'glmap', value: { labour: { account: '6100 Wages', by: 'Books', at: new Date().toISOString() } } }))).toBe(200);
    // The approval itself gets past the role check (an empty one is then refused for its shape).
    expect(await status(() => saveAction(db, v, { key: 'billing', value: null }))).not.toBe(403);
    // Every other group setting stays closed.
    expect(await status(() => saveAction(db, v, { key: 'pricing', value: {} }))).toBe(403);
  });

  it('an accountant confirms an account mapping; a GM, regional or floor manager cannot', async () => {
    const [p] = await db.insert(agentProposals).values({ orgId: base.orgId, key: 'map:test', agent: 'ledger', kind: 'mapping', title: 'Map labor savings', payload: { lever: 'labour', account: '6100 Wages' } }).returning({ id: agentProposals.id });
    for (const role of ['gm', 'regional', 'floor'] as Role[]) expect(await status(async () => decide(db, await as(role, ['berkeley']), p!.id, { decision: 'accept' })), role).toBe(403);
    expect(await status(async () => decide(db, await as('accountant', null), p!.id, { decision: 'accept' }))).toBe(200);
  });

  it('an accountant gets no names, notes, limits or schedule approvals, and is never handed a card', async () => {
    const v = await as('accountant', null);
    expect((await staffSummary(db, v, 'berkeley')).names).toBe(false);
    const stripped = redactStaff({ rooms: { berkeley: { staffShifts: [{ name: 'A' }], other: 1 } } }, {}, 'accountant');
    // Changed on purpose (B1.7b): a room reduced for a role without names also says so and holds the team as totals, not only without staffShifts.
    expect(stripped.base.rooms.berkeley).not.toHaveProperty('staffShifts');
    expect(stripped.base.rooms.berkeley).toMatchObject({ other: 1, peopleHidden: true, staff: [] });
    expect(await status(() => saveAction(db, v, { roomId: 'berkeley', key: 'staff.notes', value: {} }))).toBe(403);
    expect(await status(() => saveAction(db, v, { roomId: 'berkeley', key: 'fences', value: {} }))).toBe(403);
    expect(await status(() => saveAction(db, v, { roomId: 'berkeley', key: 'autonomy', value: {} }))).toBe(403);
    expect(STAFFING_APPROVERS).not.toContain('accountant');
    // People notes written by a manager are never loaded for an accountant.
    await saveAction(db, await as('gm', ['berkeley']), { roomId: 'berkeley', key: 'staff.notes', value: {} });
    expect(Object.values(await loadActions(db, base.orgId, null, base.userId, 'accountant')).some((k) => 'staff.notes' in k)).toBe(false);
    expect(Object.values(await loadActions(db, base.orgId, ['berkeley'], base.userId, 'regional')).some((k) => 'staff.notes' in k)).toBe(true);
    await db.update(memberships).set({ role: 'accountant', rooms: null }).where(eq(memberships.userId, base.userId));
    // And is never offered as the person to hand a card to.
    expect(await peopleFor(db, base.orgId, 'berkeley')).toEqual([]);
    await as('regional', ['berkeley']);
    expect((await peopleFor(db, base.orgId, 'berkeley')).map((x) => x.role)).toEqual(['regional']);
    expect(await peopleFor(db, base.orgId, 'oakland')).toEqual([]);
  });

  it('a regional manager acts like a GM, in their rooms only', async () => {
    const v = await as('regional', ['berkeley']);
    expect((await staffSummary(db, v, 'berkeley')).names).toBe(true);
    expect(STAFFING_APPROVERS).toContain('regional');
    // Past the role check: an empty value is refused for its shape, not for who is asking.
    for (const key of ['fences', 'autonomy', 'staff.notes']) expect(await status(() => saveAction(db, v, { roomId: 'berkeley', key, value: 'x' })), key).toBe(400);
    expect(await status(() => saveAction(db, v, { roomId: 'oakland', key: 'staff.notes', value: {} }))).toBe(403);
    expect(await status(() => staffSummary(db, v, 'oakland'))).toBe(403);
    expect(await status(() => saveAction(db, v, { key: 'glmap', value: {} }))).toBe(403);
    for (const e of MATRIX.filter((x) => x.roomParam)) expect([400, 403], `${e.method} ${e.route}`).toContain((await call(e, me, `?${e.roomParam}=oakland`)).status);
  }, 120_000);

  it('invites: an accountant is bound to an email and has no room list; a regional manager needs rooms', async () => {
    const owner = await as('owner', null);
    expect(await status(() => createInvite(db, owner, { role: 'accountant' }))).toBe(400);
    expect(await status(() => createInvite(db, owner, { role: 'regional' }))).toBe(400);
    expect(await status(() => createInvite(db, owner, { role: 'regional', rooms: ['nowhere'] }))).toBe(400);
    expect(await status(() => createInvite(db, owner, { role: 'viewer', rooms: ['berkeley'] }))).toBe(400);
    await createInvite(db, owner, { role: 'accountant', email: 'cpa@example.com', rooms: ['berkeley'] });
    await createInvite(db, owner, { role: 'regional', rooms: ['berkeley', 'oakland'] });
    const rows = await db.query.invites.findMany();
    expect(rows.find((r) => r.role === 'accountant')).toMatchObject({ rooms: null, email: 'cpa@example.com' });
    expect(rows.find((r) => r.role === 'regional')!.rooms!.sort()).toEqual(['berkeley', 'oakland']);
    // Neither role can invite or change anyone.
    for (const [role, rooms] of [['accountant', null], ['regional', ['berkeley']]] as [Role, string[] | null][]) {
      const v = await as(role, rooms);
      expect(await status(() => createInvite(db, v, { role: 'floor', rooms: ['berkeley'] })), role).toBe(403);
      expect(await status(() => updateMember(db, v, base.userId, { role: 'owner' })), role).toBe(403);
    }
  });
});
