import { counting } from './helpers/network-counts';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { applyFormats, brainFor, brainRank, clientBooks, rankerExamples, savedFormats } from '../lib/ai/brain.js';
import { roomMoves } from '../lib/ai/room-moves.js';
import { formatOf, situationOf, SHARE_TERMS } from '../lib/ai/record.js';
import { addSignal, SIGNALS_BYTES, SIGNALS_MAX } from '../lib/ai/signals.js';
import { sousFacts } from '../lib/ai/sous.js';
import { deriveRoom } from '../lib/data/model.js';
import { METHOD_LABEL } from '../lib/data/pilot.js';
import { dailySeries, weeklySeries } from '../lib/data/readers.js';
import { SEED } from '../lib/data/seed.js';
import { SWITCHBACK_LABEL } from '../lib/data/switchback.js';
import { switchbackTests } from '../lib/data/switchback-room.js';
import { thinkMise } from '../server/ai/mise';
import { loadActions, saveAction } from '../server/actions';
import { getAuth } from '../server/auth';
import { brainRoom, clientsFor, trainingStatus, verifiedFor } from '../server/brain';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { memberships, orgSecurity, orgs, roomData, snapshots, testWindows, users } from '../server/db/schema';
import { NETWORK_KIND, forgetPool } from '../server/network';
import { createSampleOrg } from '../server/org';
import { viewerFor } from '../server/session';
import { freshDb } from './helpers/db';

const NOW = new Date('2026-10-28T03:15:00Z');
const AT = NOW.toISOString();
let db: Db;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ROOMS = SEED.rooms as Record<string, any>;

type Role = 'owner' | 'admin' | 'regional' | 'gm' | 'floor' | 'accountant';
async function person(id: string) {
  await db.insert(users).values({ id, name: `Person ${id}`, email: `${id}@example.com` });
  return id;
}
/** A group holding the sample's data. `real` marks it as a customer's own, as an own-data group would be. */
async function group(ownerId: string, { real = false, name }: { real?: boolean; name?: string } = {}) {
  const org = await createSampleOrg(db, { ownerId });
  if (real || name) await db.update(orgs).set({ ...(real ? { sample: false } : {}), ...(name ? { name } : {}) }).where(eq(orgs.id, org.id));
  return { orgId: org.id, userId: ownerId, role: 'owner' as Role, rooms: null as string[] | null };
}
const join = (orgId: string, userId: string, role: Role, rooms: string[] | null = null) => db.insert(memberships).values({ orgId, userId, role, rooms });
/** A result a test verified some weeks before NOW, as the proof loop leaves it. */
const verified = (orgId: string, bookedCents: number) => db.insert(testWindows).values({
  orgId, roomId: 'oakland', lever: 'menu_margin', metric: 'dishMargin', dish: 'salmon', title: 'Raise salmon', direction: 'up', baseline: 100, centsPerUnitWeek: 100,
  startedAt: '2026-08-01', guard: {}, status: 'verified', method: 'diff_in_diff', bookedCents, lowCents: bookedCents, pointCents: bookedCents + 500, closedAt: new Date('2026-09-15T00:00:00Z'),
});

beforeEach(async () => { db = await freshDb(); forgetPool(); });

describe('the brain’s saved keys', () => {
  it('saves the tap log and refuses anything that is not a tap', async () => {
    const v = await group(await person('u1'));
    let log: unknown[] = [];
    log = addSignal(log, { id: 'do:plan:ot', topic: 'labor', title: 'Trim Tuesday close by 6 hours', act: 'shown' }, NOW.getTime());
    log = addSignal(log, { id: 'do:plan:ot', topic: 'labor', title: 'Trim Tuesday close by 6 hours', act: 'approved' }, NOW.getTime() + 36e5);
    const saved = await saveAction(db, { ...v, role: 'floor', rooms: ['oakland'] }, { roomId: 'oakland', key: 'brain.signals', value: log });
    expect(saved.value).toHaveLength(2);
    expect((await loadActions(db, v.orgId))['oakland']!['brain.signals']).toEqual(log);

    const bad = (value: unknown) => expect(saveAction(db, v, { roomId: 'oakland', key: 'brain.signals', value })).rejects.toThrow(/invalid brain\.signals/);
    await bad([{ id: 'x', topic: 'labor', kind: 'cut', act: 'bought', at: AT }]);
    await bad([{ id: 'x', topic: 'labor', kind: 'cut', act: 'shown', at: 'yesterday' }]);
    await bad([{ id: 'x', topic: 'labor', kind: 'cut', act: 'shown', at: AT, note: 'Marcus' }].map(({ note, ...r }) => ({ ...r, topic: `${note} said so` })));
    const row = (i: number) => ({ id: `do:plan:finding-number-${i}`, topic: 'purchasing', kind: 'other', act: 'shown', at: AT });
    await bad(Array.from({ length: SIGNALS_MAX + 1 }, (_, i) => row(i)));
    // A log over the usual size limit is refused like any other saved decision.
    await expect(saveAction(db, v, { roomId: 'oakland', key: 'brain.signals', value: Array.from({ length: SIGNALS_MAX }, (_, i) => row(i)) })).rejects.toThrow(/too large/);
    // A log kept by addSignal is always small enough to save, however many taps went into it.
    let full: unknown[] = [];
    for (let i = 0; i < SIGNALS_MAX + 50; i++) full = addSignal(full, { id: `do:plan:finding-number-${i}`, topic: 'purchasing', title: 'Prices went up', act: i % 2 ? 'aside' : 'approved' }, NOW.getTime() + i * 6e4);
    expect(JSON.stringify(full).length).toBeLessThanOrEqual(SIGNALS_BYTES);
    await expect(saveAction(db, v, { roomId: 'oakland', key: 'brain.signals', value: full })).resolves.toBeTruthy();
    // A room that is not theirs is refused before anything is read.
    await expect(saveAction(db, { ...v, role: 'floor', rooms: ['berkeley'] }, { roomId: 'oakland', key: 'brain.signals', value: log })).rejects.toThrow(/not one of yours/);
  });

  it('lets a manager say what kind of place a room is, never a floor manager', async () => {
    const v = await group(await person('u1'));
    const value = { format: 'bar', at: AT };
    await expect(saveAction(db, { ...v, role: 'floor', rooms: ['oakland'] }, { roomId: 'oakland', key: 'brain.format', value })).rejects.toThrow(/owner, admin, regional manager or GM/);
    await expect(saveAction(db, { ...v, role: 'accountant' }, { roomId: 'oakland', key: 'brain.format', value })).rejects.toThrow(/kind of place/);
    await expect(saveAction(db, v, { roomId: 'oakland', key: 'brain.format', value: { format: 'food_truck', at: AT } })).rejects.toThrow(/invalid brain\.format/);

    const before = await loadDataset(db, v.orgId);
    const was = deriveRoom(before!.ds, 'oakland');
    expect(formatOf(was.profile)).toBe('full_service');
    await saveAction(db, { ...v, role: 'gm', rooms: ['oakland'] }, { roomId: 'oakland', key: 'brain.format', value });
    const after = await loadDataset(db, v.orgId);
    const d = deriveRoom(after!.ds, 'oakland');
    // The one place the server builds a dataset carries it, so every reader sees it.
    expect(formatOf(d.profile)).toBe('bar');
    expect(situationOf(d).format).toBe('bar');
    expect(formatOf(deriveRoom(after!.ds, 'berkeley').profile)).toBe('full_service');
    // No figure depends on the kind of place.
    expect(d.week).toEqual(was.week);
    expect(d.banked.week).toBe(was.banked.week);
    expect((await brainRoom(db, v, 'oakland')).format).toMatchObject({ id: 'bar', chosen: true, hiddenPages: ['channels'] });
  });

  it('keeps the suggested bonus to the owner, and to 25%', async () => {
    const v = await group(await person('u1'));
    const value = { pct: 10, at: AT };
    await expect(saveAction(db, { ...v, role: 'admin' }, { key: 'brain.bonus', value })).rejects.toThrow(/Only an owner can set the suggested bonus/);
    await expect(saveAction(db, { ...v, role: 'accountant' }, { key: 'brain.bonus', value })).rejects.toThrow(/owner/);
    await expect(saveAction(db, { ...v, role: 'gm', rooms: ['oakland'] }, { key: 'brain.bonus', value })).rejects.toThrow(/owner/);
    await expect(saveAction(db, v, { key: 'brain.bonus', value: { pct: 26, at: AT } })).rejects.toThrow(/invalid brain\.bonus/);
    expect((await saveAction(db, v, { key: 'brain.bonus', value })).value).toEqual(value);
    // Who reads the share back: a role that reads the books and is given people's pay (owner, admin).
    // Changed on purpose (2026-12-04): the accountant read it too. The bonus is one person's pay, the GM's, and the
    // founder's rule of 2026-12-03 gives no accountant any person's pay (lib/data/gm-bonus.js BONUS_READERS).
    for (const role of ['owner', 'admin'] as const) expect((await loadActions(db, v.orgId, null, v.userId, role))['']?.['brain.bonus'], role).toEqual(value);
    expect((await loadActions(db, v.orgId, null, v.userId, 'accountant'))['']?.['brain.bonus']).toBeUndefined();
    for (const role of ['gm', 'floor'] as const) expect((await loadActions(db, v.orgId, ['oakland'], v.userId, role))['']?.['brain.bonus'], role).toBeUndefined();
  });

  it('keeps an alternating-day plan to managers, freezes its rules when saved, and books nothing until it finishes', async () => {
    const v = await group(await person('u1'));
    const ahead = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    const plan = [{ id: 'sb1', lever: 'labour', start: ahead, weeks: 4, openDays: [0, 1, 2, 3, 4, 5, 6], seed: 'sb1', at: '2020-01-01T00:00:00.000Z' }];
    await expect(saveAction(db, { ...v, role: 'floor', rooms: ['oakland'] }, { roomId: 'oakland', key: 'brain.switchback', value: plan })).rejects.toThrow(/plan a test/);
    await expect(saveAction(db, v, { roomId: 'oakland', key: 'brain.switchback', value: [{ ...plan[0], weeks: 1 }] })).rejects.toThrow(/invalid brain\.switchback/);
    // A browser's own pace or price for one unit is never taken: the server works both out from the room.
    const saved = (await saveAction(db, v, { roomId: 'oakland', key: 'brain.switchback', value: [{ ...plan[0], pace: 999, unitCents: 1 }] })).value as { at: string; pace?: number; unitCents?: number }[];
    // The server stamps when it was saved, whatever the client sent.
    expect(saved[0]!.at).not.toBe(plan[0]!.at);
    // And freezes the rules the result is read by, before its first day: the pace server-hours are read at and the price of one unit.
    expect(saved[0]!.pace).toBeGreaterThan(0);
    expect(saved[0]!.pace).not.toBe(999);
    expect(saved[0]!.unitCents).toBeGreaterThan(1);
    const [t] = (await brainRoom(db, v, 'oakland')).switchback;
    expect(t).toMatchObject({ id: 'sb1', method: 'switchback', label: SWITCHBACK_LABEL, frozen: true, billable: true, bookableCents: 0, status: 'planned', readable: true, ahead: true, result: null, claim: 'none' });
    // Saving a plan opens no test window: the proof loop and the invoice never see it.
    expect(await db.select().from(testWindows).where(eq(testWindows.orgId, v.orgId))).toHaveLength(0);
  });

  it('never lets a plan be laid over days that already happened, or re-drawn once saved', async () => {
    const v = await group(await person('u1'));
    const put = (value: unknown) => saveAction(db, v, { roomId: 'oakland', key: 'brain.switchback', value });
    const ahead = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    const plan = { id: 'sb1', lever: 'labour', start: ahead, weeks: 4, openDays: [0, 1, 2, 3, 4, 5, 6], seed: 'sb1', at: AT };
    // Back-dated over the room's own data, or simply in the past: refused.
    await expect(put([{ ...plan, start: '2026-09-28' }])).rejects.toThrow(/planned ahead/);
    await expect(put([{ ...plan, start: '2026-11-02' }])).rejects.toThrow(/planned ahead/);
    await expect(put([{ ...plan, stoppedAt: AT }])).rejects.toThrow(/already be stopped/);
    await put([plan]);
    // Once saved, its days are fixed: no new seed, start, length, days or lever, and it is never removed.
    for (const change of [{ seed: 'try-17' }, { start: '2027-06-01' }, { weeks: 6 }, { openDays: [1, 2] }, { lever: 'overtime' }]) {
      await expect(put([{ ...plan, ...change }]), JSON.stringify(change)).rejects.toThrow(/cannot be changed/);
    }
    await expect(put([])).rejects.toThrow(/cannot be removed/);
    // It can be stopped, once; the server stamps when.
    const stopped = (await put([{ ...plan, stoppedAt: '2020-01-01T00:00:00.000Z', stoppedDay: ahead }])).value as { stoppedAt: string; stoppedDay: string }[];
    expect(stopped[0]!.stoppedAt).not.toBe('2020-01-01T00:00:00.000Z');
    expect((await brainRoom(db, v, 'oakland')).switchback[0]).toMatchObject({ status: 'stopped' });
  });
});

describe('the alternating-day test, read for a room', () => {
  const room = ROOMS.oakland;
  it('reads a lever by the day so that a week of days adds up to the week', () => {
    const days = dailySeries(room, 'idleServerHours');
    const weeks = weeklySeries(room, 'idleServerHours');
    expect(days.length).toBe(28);
    for (const w of weeks) {
      const from = new Date(Date.parse(`${w.weekEnd}T00:00:00Z`) - 6 * 864e5).toISOString().slice(0, 10);
      const sum = days.filter((x) => x.date >= from && x.date <= w.weekEnd).reduce((s, x) => s + x.value, 0);
      expect(sum).toBeCloseTo(w.value, 6);
    }
    expect(dailySeries(room, 'otMinutes')).toEqual([]);
  });

  it('is named beside the other methods and never booked', () => {
    expect(METHOD_LABEL.switchback).toBe(SWITCHBACK_LABEL);
    const first = dailySeries(room, 'idleServerHours')[0]!.date;
    // Saved the day before its first day, as the server would have stamped it.
    const plan = { id: 'a', lever: 'labour', start: first, weeks: 4, openDays: [0, 1, 2, 3, 4, 5, 6], seed: 'a', at: new Date(Date.parse(`${first}T12:00:00Z`) - 864e5).toISOString() };
    const [t] = switchbackTests(room, [plan, { ...plan, id: 'b', lever: 'overtime' }, { ...plan, id: 'c', lever: 'nope' }]);
    expect(t!.result.n).toBe(14);
    expect(t!.result.missing).toEqual([]);
    expect(t!.bookableCents).toBe(0);
    expect(t!.billable).toBe(false);
    expect(['cau', 'none']).toContain(t!.claim);
    if (t!.claim === 'none') expect(t!.weekly).toBeNull();
    // A lever that is not kept by the day says so, with no result.
    const all = switchbackTests(room, [plan, { ...plan, id: 'b', lever: 'overtime' }, { ...plan, id: 'c', lever: 'nope' }]);
    expect(all.map((x) => x.id)).toEqual(['a', 'b']);
    expect(all[1]).toMatchObject({ readable: false, result: null, weekly: null, claim: 'none' });
    expect(all[1]!.need).toMatch(/not kept by the day/);
    // A plan in the future has nothing to read.
    expect(switchbackTests(room, [{ ...plan, start: '2027-03-01' }])[0]).toMatchObject({ status: 'planned', result: null });
    // A plan saved after its first day was not picked ahead of time: no result and no claim, ever.
    const late = switchbackTests(room, [{ ...plan, at: AT }])[0]!;
    expect(late).toMatchObject({ ahead: false, result: null, weekly: null, claim: 'none', daysRead: 0 });
    expect(late.need).toMatch(/saved after its first day/);
  });
});

describe('ranking and facts, the same in the browser and on the server', () => {
  const d = deriveRoom(SEED, 'oakland');
  const taps = (n: number, act: 'approved' | 'aside', topic = 'labor', title = 'Trim Tuesday close by 6 hours', from = 0) => {
    let log: unknown[] = [];
    for (let i = 0; i < n; i++) {
      const t = NOW.getTime() + (from + i) * 864e5;
      log = addSignal(log, { id: `c:${topic}:${act}:${i}`, topic, title, act: 'shown' }, t);
      log = addSignal(log, { id: `c:${topic}:${act}:${i}`, topic, title, act }, t + 36e5);
    }
    return log;
  };

  it('leaves a full-service room’s moves as they were until it has been taught something', () => {
    const base = roomMoves(d, {}, { now: NOW.getTime() });
    expect(roomMoves(d, { 'brain.signals': [] }, { now: NOW.getTime() })).toEqual(base);
    expect(brainRank(base, d)).toEqual(base);
  });

  it('never moves anything urgent, whatever the taps say', () => {
    const moves = [
      { id: 'a', topic: 'labor', title: 'Trim Tuesday close by 6 hours', source: 'plan' },
      { id: 'loop', topic: 'today', title: 'Approved and never made', loop: true, source: 'loop' },
      { id: 'n', topic: 'purchasing', title: 'Prices went up', source: 'noticed' },
      { id: 'b', topic: 'stock', title: 'Raise the par on salmon', source: 'plan' },
    ];
    const out = brainRank(moves, d, { signals: [...taps(4, 'aside'), ...taps(4, 'approved', 'stock', 'Raise the par on salmon')] });
    // The loop and the noticed move keep their exact places; only the two suggestions swap.
    expect(out.map((m: { id: string }) => m.id)).toEqual(['b', 'loop', 'n', 'a']);
    expect(out.find((m: { id: string }) => m.id === 'loop')).toBe(moves[1]);
    expect(out.find((m: { id: string }) => m.id === 'b').learnedTap.kind).toBe('trusted');
    expect(out.find((m: { id: string }) => m.id === 'n').learnedTap).toBeUndefined();
  });

  it('builds the ranking’s rows from answered calls only, with trust as it stood before each answer', () => {
    const log = [...taps(3, 'approved'), ...taps(2, 'aside', 'labor', 'Trim Tuesday close by 6 hours', 3)];
    const rows = rankerExamples(d, { signals: log, calls: [{ id: 'c:labor:approved:0', topic: 'labor', title: 'x', value: '$130', claim: 'est', at: AT }] });
    expect(rows.map((r: { label: number }) => r.label)).toEqual([1, 1, 1, 0, 0]);
    expect(rows.map((r: { trust: number }) => r.trust)).toEqual([1 / 2, 2 / 3, 3 / 4, 4 / 5, 4 / 6]);
    expect(rows[0].est).toBeCloseTo(130 / d.week.net, 8);
    expect(rows[1].est).toBeNull();
    // Shown and never answered is not a row.
    expect(rankerExamples(d, { signals: addSignal([], { id: 'z', topic: 'labor', title: 'Cut', act: 'shown' }, NOW.getTime()) })).toEqual([]);
    expect(brainFor(d, { 'brain.signals': log }).ranker).toMatchObject({ n: 5, use: false });
  });

  it('gives Sous the new records, each with something to say, and no figure of their own', () => {
    const log = taps(4, 'approved');
    const tasks = [{ id: 't1', roomId: 'oakland', approvalId: 'price:salmon:31', title: 'Raise salmon', status: 'verified', expect: { type: 'price' }, createdAt: AT, checkedAt: AT }];
    const facts = sousFacts(d, { signals: log, calls: [], day: { tasks } }) as { id: string; say?: string; todo?: string; text: string; claim?: string }[];
    for (const id of ['know:format', 'learn:signals', 'learn:ranking', 'done']) {
      const f = facts.find((x) => x.id === id)!;
      expect(f, id).toBeTruthy();
      expect(f.say, id).toBeTruthy();
      expect(typeof f.todo, id).toBe('string');
      expect(f.text, id).not.toMatch(/\$|—/);
      expect(f.claim, id).toBeUndefined();
    }
    // What was learned is never filed under what was saved.
    expect(facts.filter((f) => f.id.startsWith('learn:')).map((f) => (f as unknown as { topic: string }).topic)).toEqual(['track', 'track']);
    // With nothing passed in, only the kind of place is said.
    const bare = (sousFacts(d) as { id: string }[]).map((f) => f.id);
    expect(bare).toContain('know:format');
    for (const id of ['learn:signals', 'learn:ranking', 'done', 'shadow']) expect(bare).not.toContain(id);
  });

  it('puts a chosen kind of place on the profile and leaves everything else alone', () => {
    expect(applyFormats(SEED, {})).toBe(SEED);
    expect(applyFormats(SEED, { oakland: 'food_truck', nowhere: 'bar' })).toBe(SEED);
    const ds = applyFormats(SEED, savedFormats({ oakland: { 'brain.format': { format: 'cafe', at: AT } }, berkeley: { 'brain.format': { format: 'nope' } } }));
    expect(ds.rooms.oakland.profile.format).toBe('cafe');
    expect(ds.rooms.berkeley).toBe(ROOMS.berkeley);
    expect(ROOMS.oakland.profile.format).toBeUndefined();
    expect(deriveRoom(ds, 'oakland').week).toEqual(deriveRoom(SEED, 'oakland').week);
  });
});

describe('the brain’s read-only routes', () => {
  it('an accountant sees each client they keep books for, and never another group', async () => {
    const [a, b, c] = [await person('a'), await person('b'), await person('c')];
    const own = await group(a, { real: true, name: 'Alder' });
    const client = await group(b, { real: true, name: 'Birch' });
    const floored = await group(b, { real: true, name: 'Cedar' });
    const stranger = await group(c, { real: true, name: 'Dogwood' });
    await join(client.orgId, a, 'accountant');
    await join(floored.orgId, a, 'floor', ['oakland']);
    await verified(client.orgId, 12_300);
    await verified(floored.orgId, 45_600);
    await verified(stranger.orgId, 78_900);

    // Signed in with a password and no second step, looking at their own group.
    const access = { inView: own.orgId, user: { twoFactorEnabled: false }, session: { authMethod: 'password', createdAt: NOW } };
    const out = await clientsFor(db, a, { now: NOW, access });
    expect(out.clients.map((x: { name: string }) => x.name).sort()).toEqual(['Alder', 'Birch']);
    const birch = out.clients.find((x: { name: string }) => x.name === 'Birch') as unknown as { monthCents: number };
    expect(birch).toMatchObject({ role: 'accountant', weeklyCents: 12_300, sample: false, stamp: null, claim: 'book', month: '2026-10' });
    // 27 days of October so far at $123 a week.
    expect(birch.monthCents).toBeGreaterThan(0);
    expect(birch.monthCents).toBeLessThan(12_300 * 5);
    expect(out.clients.find((x: { name: string }) => x.name === 'Alder')).toMatchObject({ weeklyCents: 0, monthCents: 0 });
    const text = JSON.stringify(out);
    for (const word of ['Cedar', 'Dogwood', floored.orgId, stranger.orgId, '45600', '78900']) expect(text).not.toContain(word);
    // Someone in no group that lets them read the books gets an empty list, not an error.
    const mineOnly = { ...access, inView: stranger.orgId };
    expect((await clientsFor(db, c, { now: NOW, access: mineOnly })).clients.map((x: { name: string }) => x.name)).toEqual(['Dogwood']);
    await db.update(memberships).set({ role: 'gm' }).where(and(eq(memberships.orgId, stranger.orgId), eq(memberships.userId, c)));
    expect((await clientsFor(db, c, { now: NOW, access: mineOnly })).clients).toEqual([]);
    // The pure helper holds the same line on its own.
    expect(clientBooks([{ id: 'x', name: 'X', role: 'gm' }, { id: 'y', name: 'Y', role: 'floor' }], '2026-10-28')).toEqual([]);
  });

  it('holds every other group to its own sign-in rules before showing its books', async () => {
    const [a, b] = [await person('a'), await person('b')];
    const own = await group(a, { real: true, name: 'Alder' });
    const strict = await group(b, { real: true, name: 'Elm' });
    await join(strict.orgId, a, 'accountant');
    await verified(strict.orgId, 34_500);
    await db.insert(orgSecurity).values({ orgId: strict.orgId, twoStep: 'everyone' });
    const password = { inView: own.orgId, user: { twoFactorEnabled: false }, session: { authMethod: 'password', createdAt: NOW } };
    const out = await clientsFor(db, a, { now: NOW, access: password });
    const elm = out.clients.find((x: { name: string }) => x.name === 'Elm')!;
    expect(elm).toMatchObject({ locked: true, gate: 'enroll' });
    expect(JSON.stringify(elm)).not.toMatch(/34500|weeklyCents|monthCents|toDateCents/);
    // The same person with two-step done this session sees it.
    const twoStep = { inView: own.orgId, user: { twoFactorEnabled: true }, session: { authMethod: 'password', twoStepAt: NOW, createdAt: NOW } };
    expect((await clientsFor(db, a, { now: NOW, access: twoStep })).clients.find((x: { name: string }) => x.name === 'Elm')).toMatchObject({ weeklyCents: 34_500 });
    // With no session facts passed, nothing is opened at all.
    expect((await clientsFor(db, a, { now: NOW })).clients.every((x) => 'locked' in x && x.locked)).toBe(true);
  });

  it('the routes refuse a GM the training counts and the verified record', async () => {
    const res = await getAuth().api.signUpEmail({ body: { email: 'gm@example.com', password: 'correct horse battery', name: 'GM' }, asResponse: true });
    const headers = new Headers({ cookie: res.headers.get('set-cookie')!.split(';')[0]! });
    const v = await viewerFor(headers, db);
    const call = async (path: string, query = '') => ((await import(`../app/api/${path}/route`)) as { GET: (r: Request) => Promise<Response> }).GET(new Request(`http://localhost/api/${path}${query}`, { headers }));

    // As the owner of their sample group: counts, and never an example.
    const training = await call('brain/training');
    expect(training.status).toBe(200);
    const body = await training.json();
    // Below the network's floor no count of the pool's own activity is returned.
    expect(body).toMatchObject({ ready: false, open: false, counts: { records: null, outcomes: null, byLever: null }, dropped: null, leaks: null, need: { outcomes: 10000 } });
    expect(body.say).not.toMatch(/\d+ (records|results)/);
    expect(body.examples).toBeUndefined();
    const csv = await call('brain/verified', '?format=csv');
    expect(csv.headers.get('content-type')).toMatch(/text\/csv/);
    expect(await csv.text()).toContain('Sample data');
    expect((await (await call('brain/verified')).json()).record).toMatchObject({ sample: true, stamp: 'Sample data', claim: 'book' });
    expect((await call('brain/verified', '?format=xlsx')).status).toBe(400);

    await db.update(memberships).set({ role: 'gm', rooms: ['oakland'] }).where(eq(memberships.userId, v.userId));
    for (const path of ['brain/training', 'brain/verified']) {
      const r = await call(path);
      expect(r.status, path).toBe(403);
      expect(await r.json(), path).toMatchObject({ code: 'forbidden' });
    }
    await expect(trainingStatus(db, { orgId: v.orgId, role: 'gm' })).rejects.toThrow(/owner or admin/);
    await expect(verifiedFor(db, { orgId: v.orgId, role: 'gm' })).rejects.toThrow(/owner, admin or accountant/);
    // Their own room's learning is theirs to read; another room is not.
    expect((await call('brain', '?room=oakland')).status).toBe(200);
    expect([400, 403]).toContain((await call('brain', '?room=berkeley')).status);
    expect((await (await call('brain/clients')).json()).clients).toEqual([]);
  }, 60_000);

  it('carries the suggested bonus on the verified record once the owner sets a share', async () => {
    const v = await group(await person('u1'), { real: true });
    await verified(v.orgId, 20_000);
    expect((await verifiedFor(db, v, { now: NOW })).body).toMatchObject({ bonus: null });
    await saveAction(db, v, { key: 'brain.bonus', value: { pct: 10, at: AT } });
    // Changed on purpose (2026-12-04): this read the bonus as the accountant. The accountant gets the same record and no
    // bonus (one person's pay); the owner and an admin get both.
    const books = (await verifiedFor(db, { ...v, role: 'accountant' }, { now: NOW })).body as { record: unknown; bonus: unknown };
    expect(books.bonus).toBeNull();
    const out = await verifiedFor(db, { ...v, role: 'admin' }, { now: NOW });
    expect(books.record).toEqual((out.body as { record: unknown }).record);
    const body = out.body as { record: { totals: { weeklyCents: number } }; bonus: { pct: number; basis: string; rooms: { roomId: string; accruedCents: number; bonusCents: number; claim: string }[] } };
    expect(body.record.totals.weeklyCents).toBe(20_000);
    expect(body.bonus).toMatchObject({ pct: 10, period: '2026-10', basis: 'A suggested bonus. You decide and you pay it.' });
    const oak = body.bonus.rooms.find((r) => r.roomId === 'oakland')!;
    expect(oak.accruedCents).toBeGreaterThan(0);
    expect(oak.bonusCents).toBe(Math.round(oak.accruedCents * 0.1));
    expect(oak.claim).toBe('book');
    expect(body.bonus.rooms.filter((r) => r.roomId !== 'oakland').every((r) => r.bonusCents === 0)).toBe(true);
    // The month is not over on Oct 28: the bonus counts the days so far, the same cents as the verified record, never the whole month.
    const rec = (out.body as { record: { totals: { months: { period: string; cents: number }[] } } }).record;
    const soFar = rec.totals.months.find((m) => m.period === '2026-10')!.cents;
    expect((oak as unknown as { monthCents: number; soFar: boolean })).toMatchObject({ monthCents: soFar, soFar: true });
    expect(soFar).toBeLessThan(Math.round((20_000 / 7) * 31));
  });
});

describe('Mise carries the brain', () => {
  it('re-reads a room when its taps change, shares whether changes were made, and never the taps', async () => {
    const v = await group(await person('u1'), { real: true });
    // A real group on its own Toast data (only a room's own data pools: server/network.ts ownsData).
    for (const roomId of ['oakland', 'berkeley', 'walnut']) await db.insert(roomData).values({ orgId: v.orgId, roomId, kind: 'fromToast', data: { end: '2026-10-27', weeks: 13, files: [] } });
    await saveAction(db, v, { key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: AT } });
    await counting(db, v.orgId, { at: [NOW] });
    expect((await thinkMise(db, v.orgId, { now: NOW })).changed).toBe(3);
    expect((await thinkMise(db, v.orgId, { now: NOW })).changed).toBe(0);

    let log: unknown[] = [];
    for (let i = 0; i < 4; i++) {
      log = addSignal(log, { id: `do:secret-finding-${i}`, topic: 'labor', title: 'Trim Tuesday close by 6 hours', act: 'shown' }, NOW.getTime() + i * 864e5);
      log = addSignal(log, { id: `do:secret-finding-${i}`, topic: 'labor', title: 'Trim Tuesday close by 6 hours', act: 'approved' }, NOW.getTime() + i * 864e5 + 36e5);
    }
    await saveAction(db, v, { roomId: 'oakland', key: 'brain.signals', value: log });
    // Only the room whose taps changed is thought about again.
    expect((await thinkMise(db, v.orgId, { now: NOW })).changed).toBe(1);
    expect((await thinkMise(db, v.orgId, { now: NOW })).changed).toBe(0);

    const rows = await db.select().from(snapshots).where(and(eq(snapshots.orgId, v.orgId), eq(snapshots.kind, NETWORK_KIND)));
    expect(rows).toHaveLength(3);
    const text = JSON.stringify(rows.map((r) => r.data));
    for (const word of ['secret-finding', 'approved', 'shown', 'Trim Tuesday']) expect(text).not.toContain(word);
    for (const r of rows) for (const rec of (r.data as { records: { exec: string }[] }).records) expect(['confirmed', 'not_seen', 'contradicted', 'waiting', 'unknown']).toContain(rec.exec);
  }, 120_000);
});
