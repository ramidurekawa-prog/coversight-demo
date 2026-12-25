// The brain on the server (docs/BRAIN.md): what GET /api/brain and its three
// sub-routes return. Everything is worked out by the pure modules the browser
// uses too (lib/ai/brain.js and the modules it joins), from the stored dataset,
// the room's saved decisions, its tasks and the group's test windows.
//
//  - brainRoom: one room's learning (kind of place, taps, done or not, which
//    ranking is in use, its alternating-day tests). Counts, no new dollars.
//  - trainingStatus: how close the shared pool is to a set a model could be
//    trained on. Counts only: an example never leaves the server here.
//  - verifiedFor: the group's verified record, for a lender or a buyer.
//  - clientsFor: the groups one person keeps the books of, each held to its
//    own sign-in rules.
//  - keepSwitchback: the one write here. The nightly pass keeps each planned
//    day's reading of an alternating-day test as it lands (snapshot kind
//    'switchback.readings'), so a result does not shrink as the data moves on.
//
// Nothing here starts a test, books or bills.
import { and, asc, desc, eq, inArray } from 'drizzle-orm';

import { brainFor, clientBooks } from '../lib/ai/brain.js';
import { NETWORK } from '../lib/ai/casebook.js';
import { exportDataset, leaks, readinessSay } from '../lib/ai/training.js';
import { GM_BONUS_BASIS, gmBonus, seesBonus, validBonus } from '../lib/data/gm-bonus.js';
import { deriveRoom } from '../lib/data/model.js';
import { beforeReversal } from '../lib/data/billing.js';
import { SWITCHBACK_KEPT_KIND, keepReadings, switchbackTests } from '../lib/data/switchback-room.js';
import { toCsv, toText, verifiedRecord } from '../lib/data/verified-record.js';
import { sampleWindows } from '../lib/data/sample-windows.js';
import { SEED } from '../lib/data/seed.js';
import { loadActions } from './actions';
import { previewInvoices } from './billing';
import { loadDataset } from './dataset';
import type { Db } from './db/client';
import { actions, orgs, rooms, snapshots, testWindows } from './db/schema';
import { loadPool } from './network';
import { InputError } from './org';
import { GATE_MESSAGE, groupGate, type SessionFacts } from './security';
import { AuthError, can, type Viewer } from './session';
import { listTasks } from './tasks';
import { listOrgs } from './team';

type V = Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>;
const today = (now: Date) => now.toISOString().slice(0, 10);

/**
 * One room's learning. Any member with the room in scope, each as their role is given the room
 * (founder, 2026-12-03): the dataset without people for a role that is not given them, the call
 * log without its one-person calls (loadActions) and the tasks as that role is handed them
 * (listTasks: no pay for a floor manager, no name for an accountant), so "done or not" never
 * says a person's name or a figure priced at their rate.
 */
export async function brainRoom(db: Db, v: V, roomRaw: unknown) {
  const loaded = await loadDataset(db, v.orgId, v.rooms, v.role);
  if (!loaded) throw new InputError('Organization not found.');
  const ids = Object.keys(loaded.ds.rooms);
  const roomId = typeof roomRaw === 'string' && roomRaw ? roomRaw : ids[0];
  if (!roomId || !ids.includes(roomId)) throw new InputError('That room is not one of yours.');
  const sample = !!(loaded.org as { sample?: boolean } | undefined)?.sample;
  const [acts, tasks, [keptRow]] = await Promise.all([
    loadActions(db, v.orgId, v.rooms, v.userId, v.role), listTasks(db, v.orgId, v.rooms, v.role),
    db.select({ data: snapshots.data }).from(snapshots).where(and(eq(snapshots.orgId, v.orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, SWITCHBACK_KEPT_KIND))),
  ]);
  const saved = (acts[roomId] ?? {}) as Record<string, unknown>;
  const d = deriveRoom(loaded.ds, roomId);
  return {
    roomId,
    ...brainFor(d, saved, { tasks: tasks.filter((t) => t.roomId === roomId) }),
    // Alternating-day tests a person planned here. A real group reads only its own days; nothing is booked or billed.
    switchback: switchbackTests(loaded.ds.rooms[roomId], saved['brain.switchback'] as unknown[], { own: !sample, seedNow: loaded.ds.now?.iso, kept: (keptRow?.data ?? undefined) as Record<string, unknown[]> | undefined }),
  };
}

/**
 * Keep each planned day's reading of the group's alternating-day tests as it
 * stands in the data now (lib/data/switchback-room.js keepReadings). Run by
 * Mise's pass, which follows every sync, so a day is kept long before its
 * source lets it go. Writes only when a room's kept readings changed.
 */
export async function keepSwitchback(db: Db, orgId: string, loaded: NonNullable<Awaited<ReturnType<typeof loadDataset>>>, now = new Date()) {
  const rows = await db.selectDistinctOn([actions.roomId], { roomId: actions.roomId, value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.key, 'brain.switchback'))).orderBy(actions.roomId, desc(actions.at), desc(actions.id));
  const sample = !!(loaded.org as { sample?: boolean } | undefined)?.sample;
  let kept = 0;
  for (const r of rows) {
    const room = loaded.ds.rooms[r.roomId];
    if (!room || !Array.isArray(r.value) || !r.value.length) continue;
    const [prev] = await db.select({ data: snapshots.data }).from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, r.roomId), eq(snapshots.kind, SWITCHBACK_KEPT_KIND)));
    const before = (prev?.data ?? {}) as Record<string, { date: string; value: number; services?: number }[]>;
    const data = keepReadings(room, r.value as unknown[], before, { own: !sample, seedNow: loaded.ds.now?.iso });
    if (data === before) continue;
    await db.insert(snapshots).values({ orgId, roomId: r.roomId, kind: SWITCHBACK_KEPT_KIND, data })
      .onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: now } });
    kept++;
  }
  return kept;
}

/**
 * How close the shared pool is to a training set: counts and readiness, never
 * the examples. Below the network's floor (the same one playbook() holds) the
 * pool could be one or two groups, so its record and result counts, what was
 * refused and what looked private would be those groups' own activity: none
 * of them is returned, only how many restaurants and groups share (which
 * /api/network already shows) and what training takes. A sample group sees
 * the pool as empty, as it does everywhere else.
 */
export async function trainingStatus(db: Db, v: Pick<V, 'orgId' | 'role'>) {
  if (!can(v.role, 'group.manage')) throw new AuthError(403, 'Only an owner or admin can see this.');
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, v.orgId));
  const ds = exportDataset(org?.sample ? [] : await loadPool(db));
  const found = leaks(ds).length;
  const open = ds.counts.locations >= NETWORK.locations && ds.counts.groups >= NETWORK.groups;
  // "What it takes" alone: the first sentence of readinessSay, with no count from the pool.
  const takes = `${readinessSay(null).split('. ')[0]}.`;
  return {
    version: ds.version,
    open,
    counts: { records: open ? ds.counts.records : null, outcomes: open ? ds.counts.outcomes : null, locations: ds.counts.locations, groups: ds.counts.groups, byLever: open ? ds.counts.byLever : null },
    // Never "ready" while a single record was refused or anything looks private: nothing is written out until both are zero.
    ready: ds.ready && ds.dropped === 0 && found === 0,
    need: ds.need, dropped: open ? ds.dropped : null, leaks: open ? found : null,
    say: open ? readinessSay(ds.counts) : `${takes} The network is not big enough to count yet: it needs ${NETWORK.locations} restaurants from ${NETWORK.groups} groups.`,
  };
}

type Win = typeof testWindows.$inferSelect;
/** A test window as the verified record and the invoice read it (server/billing.ts computeInvoice), plus its lever. */
const asWindow = (w: Win) => ({ id: w.id, title: w.title, roomId: w.roomId, lever: w.lever, status: w.status, method: w.method, bookedCents: w.bookedCents, bookedCentsBeforeReversal: beforeReversal(w), closedAt: w.closedAt ?? undefined, reversedAt: w.reversedAt });
const roomNames = (rows: { id: string; loc: unknown }[]) => rows.filter((r) => r.id !== 'all').map((r) => ({ id: r.id, name: String((r.loc as { name?: string; short?: string } | null)?.name ?? (r.loc as { short?: string } | null)?.short ?? r.id) }));

async function recordFor(db: Db, orgId: string, asOfReal: string) {
  const [[org], rs, ws] = await Promise.all([
    db.select({ name: orgs.name, sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId)),
    db.select({ id: rooms.id, loc: rooms.loc }).from(rooms).where(eq(rooms.orgId, orgId)).orderBy(asc(rooms.position)),
    db.select().from(testWindows).where(and(eq(testWindows.orgId, orgId), inArray(testWindows.status, ['verified', 'reversed']))),
  ]);
  if (!org) throw new InputError('Organization not found.');
  // A sample group runs on the sample's clock (Oct 27), never the real date (teardown P0-08).
  const asOf = org.sample ? (SEED as { now: { iso: string } }).now.iso : asOfReal;
  // A sample group's record is the sample's own verified results (the ones Proof shows), plus any it ran itself.
  const windows = [...(org.sample ? sampleWindows((SEED as { proof?: unknown[] }).proof ?? [], asOf) : []), ...ws.map(asWindow)];
  return { org, rooms: roomNames(rs), windows, record: verifiedRecord({ group: { name: org.name }, rooms: roomNames(rs), windows, asOf, sample: org.sample }) };
}

/**
 * The group's verified record: only results a test verified, with reversed
 * ones listed and no longer counted. A sample group's is stamped 'Sample data'
 * on every line. As JSON it also carries the suggested GM bonus per room for
 * the month so far, when the owner has set a share: a suggestion, never paid here.
 * The bonus is pay about one person, a room's GM, so it goes only to a role that
 * reads the books and is given people's pay (seesBonus: owner and admin). The
 * accountant gets the record with `bonus: null`, as if no share were set.
 */
export async function verifiedFor(db: Db, v: Pick<V, 'orgId' | 'role'>, { format = 'json', now = new Date() }: { format?: string; now?: Date } = {}) {
  if (!can(v.role, 'books.view')) throw new AuthError(403, 'Only an owner, admin or accountant can see the verified record.');
  if (!['json', 'csv', 'text'].includes(format)) throw new InputError('format must be json, csv or text');
  const asOf = today(now);
  const { rooms: names, windows, record } = await recordFor(db, v.orgId, asOf);
  if (format === 'csv') return { kind: 'csv' as const, body: toCsv(record) };
  if (format === 'text') return { kind: 'text' as const, body: toText(record) };
  if (!seesBonus(v.role)) return { kind: 'json' as const, body: { record, bonus: null } };
  const [row] = await db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, ''), eq(actions.key, 'brain.bonus'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  const setting = validBonus(row?.value) ? (row!.value as { pct: number; at: string }) : null;
  let bonus: { pct: number; at: string; period: string; basis: string; rooms: unknown[] } | null = null;
  if (setting) {
    const period = asOf.slice(0, 7);
    const invoice = (await previewInvoices(db, v.orgId, period)).find((i) => i.period === period) ?? null;
    // The preview accrues to the end of the month; gmBonus cuts it at asOf, as the verified record does.
    // Credits are turned back into savings at the rate that month charged.
    const fee = Number((invoice?.pricing as { feePct?: number } | undefined)?.feePct);
    bonus = { pct: setting.pct, at: setting.at, period, basis: GM_BONUS_BASIS, rooms: invoice ? names.map((r) => ({ room: r.name, ...gmBonus({ invoice: { period: invoice.period, accruals: invoice.accruals as unknown[], lines: invoice.lines as unknown[] }, windows, pct: setting!.pct, roomId: r.id, asOf, ...(Number.isFinite(fee) ? { feePct: fee } : {}) }) })) : [] };
  }
  return { kind: 'json' as const, body: { record, bonus } };
}

/** Who is asking, as the sign-in gate reads them (server/security.ts): passed by the route from the session. */
export type Access = { inView?: string | null; user: { twoFactorEnabled?: boolean | null; anonymous?: boolean }; session: SessionFacts };

/**
 * The groups this person keeps the books of: only their own memberships, and
 * only where their role there may read the books. Each with its verified
 * weekly total and what has accrued this month so far.
 *
 * The request was held to the sign-in rules of the group in view only, so
 * every other group is checked against its own rules here (groupGate, the
 * same gate viewerFor runs). A group this session could not open is listed by
 * name with what it still owes (`locked`) and none of its figures. With no
 * session facts passed, nothing but the group in view is opened.
 */
export async function clientsFor(db: Db, userId: string, { now = new Date(), access = null }: { now?: Date; access?: Access | null } = {}) {
  const asOf = today(now);
  const mine = (await listOrgs(db, userId)).filter((o) => can(o.role, 'books.view'));
  const groups = [];
  const locked: { id: string; name: string; role: string; sample: boolean; locked: true; gate: string; say: string }[] = [];
  for (const o of mine) {
    const gate = o.id === access?.inView ? null : access ? await groupGate(db, { orgId: o.id, role: o.role, user: access.user, session: access.session, now: now.getTime() }) : 'two_step';
    if (gate) { locked.push({ id: o.id, name: o.name, role: o.role, sample: !!o.sample, locked: true, gate, say: access ? GATE_MESSAGE[gate] : 'Open this group to see its record.' }); continue; }
    const { rooms: names, windows } = await recordFor(db, o.id, asOf);
    groups.push({ id: o.id, name: o.name, role: o.role, sample: o.sample, rooms: names, windows });
  }
  return { asOf, clients: [...clientBooks(groups, asOf), ...locked] };
}
