// Every lane ends in the same reader. A lever figure typed in by the day
// ("Daily sales and labor") may be a week's reading only where the room has no
// register reading for that lever and week: it fills a week, it never replaces
// a series or a register figure. The sample group's series do not move with
// typed lever figures, and a real group's pay rate is never the sample's.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { ownWage, weeklySeries } from '../lib/data/readers.js';
import type { Db } from '../server/db/client';
import { testWindows, users } from '../server/db/schema';
import { loadDataset } from '../server/dataset';
import { commitInput, createSampleOrg } from '../server/org';
import { commitChecked } from '../server/page/inputs';
import { startWindow } from '../server/proof';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { ownDataset, toastSummary } from './helpers/own-rooms.js';

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const at = (d: string) => Date.parse(`${d}T00:00:00Z`);
type Day = Record<string, unknown>;
/** One overtime minute, $2 of voids and comps and 5-minute turns a day: nothing a register would read. */
const day = (date: string, over: Day = {}): Day => ({ date, sales: 1000, covers: 50, labor_cost: 300, labor_hours: 15, overtime_minutes: 1, voids_comps: 2, turn_minutes: 5, ...over });
const week = (from: string, over: Day = {}) => Array.from({ length: 7 }, (_, i) => day(iso(at(from) + i * 864e5), over));
const METRICS = ['otMinutes', 'exceptionDollars', 'turnMinutes'] as const;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const all = (room: any, own: boolean) => Object.fromEntries(METRICS.map((m) => [m, weeklySeries(room, m, { own })]));

describe('a room on the register that also types days in', () => {
  /* The register fixture: 13 weeks ending Sat Oct 24 2026; voids and comps for the last 12 of them. */
  const onRegister = () => ownDataset({ toast: [toastSummary()] }).rooms.oakland;
  const plus = (days: Day[]) => ownDataset({ toast: [toastSummary()], days }).rooms.oakland;

  it('keeps every register reading: a typed week the register already read changes no series', () => {
    const before = all(onRegister(), true);
    expect(before.otMinutes).toHaveLength(13);
    expect(before.exceptionDollars).toHaveLength(12);
    expect(before.turnMinutes).toHaveLength(13);
    // Sun Oct 11 to Sat Oct 17: a week the register read (240 overtime minutes, 68.9-minute turns, $455).
    const after = all(plus(week('2026-10-11')), true);
    expect(after).toEqual(before);
    expect(after.otMinutes.find((p) => p.weekEnd === '2026-10-17')).toMatchObject({ value: 240 });
    expect(after.turnMinutes.find((p) => p.weekEnd === '2026-10-17')).toMatchObject({ value: 68.9 });
    expect(after.exceptionDollars.find((p) => p.weekEnd === '2026-10-17')).toMatchObject({ value: 455 });
  });

  it('a typed week fills only a week the register has no reading for', () => {
    const before = all(onRegister(), true);
    // Sun Jul 26 to Sat Aug 1: the register has overtime and turns for it, and no voids and comps.
    expect(before.exceptionDollars.some((p) => p.weekEnd === '2026-08-01')).toBe(false);
    const after = all(plus(week('2026-07-26')), true);
    expect(after.otMinutes).toEqual(before.otMinutes);
    expect(after.turnMinutes).toEqual(before.turnMinutes);
    expect(after.exceptionDollars).toEqual([{ weekEnd: '2026-08-01', value: 14, services: 7 }, ...before.exceptionDollars]);
  });

  describe('whose register has no voids and comps for one week in the middle', () => {
    /* The register's weeks are numbered 0 (oldest) to 11 (the week ending on the last day of the data, Sat Oct 24). Week 6 ends Sat Sep 19. */
    const GAP = 6, GAP_END = '2026-09-19';
    const gapped = (days: Day[] = []) => {
      const s = JSON.parse(JSON.stringify(toastSummary()));
      s.toast.voidWeeks = s.toast.voidWeeks.filter((r: { week: number }) => r.week !== GAP);
      return ownDataset({ toast: [s], ...(days.length ? { days } : {}) }).rooms.oakland;
    };
    const voids = (room: unknown) => weeklySeries(room, 'exceptionDollars', { own: true });

    it('dates every week from its own number: the weeks before the gap keep their dates and values', () => {
      const whole = voids(onRegister());
      expect(whole.some((p) => p.weekEnd === GAP_END)).toBe(true);
      expect(voids(gapped())).toEqual(whole.filter((p) => p.weekEnd !== GAP_END));
    });

    it('a typed week for the missing week is read', () => {
      const whole = voids(onRegister());
      const after = voids(gapped(week('2026-09-13')));
      expect(after).toHaveLength(whole.length);
      expect(after.find((p) => p.weekEnd === GAP_END)).toEqual({ weekEnd: GAP_END, value: 14, services: 7 });
      expect(after.filter((p) => p.weekEnd !== GAP_END)).toEqual(whole.filter((p) => p.weekEnd !== GAP_END));
    });

    it('a typed week for a week the register did read is not added beside it', () => {
      // Sun Aug 2 to Sat Aug 8: the register's oldest voids week.
      expect(voids(onRegister())[0]!.weekEnd).toBe('2026-08-08');
      expect(voids(gapped(week('2026-08-02')))).toEqual(voids(gapped()));
    });
  });

  it('server-hours weeks are dated from their own number too: a register week with no clock-ins in the middle moves no other week', () => {
    const ends = (room: unknown) => weeklySeries(room, 'idleServerHours', { own: true }).map((p: { weekEnd: string }) => p.weekEnd);
    const whole = ends(onRegister());
    expect(whole).toEqual(['2026-10-03', '2026-10-10', '2026-10-17', '2026-10-24']);
    const s = JSON.parse(JSON.stringify(toastSummary()));
    s.toast.serviceHours = s.toast.serviceHours.filter((h: { week: number }) => h.week !== 1);
    expect(ends(ownDataset({ toast: [s] }).rooms.oakland)).toEqual(whole.filter((e: string) => e !== '2026-10-10'));
  });

  it('is priced at the register’s own wage', () => {
    const wage = (toastSummary() as { toast?: { wage?: number } }).toast?.wage;
    expect(wage).toBeGreaterThan(0);
    expect(ownWage(onRegister())).toBe(wage);
  });
});

describe('the sample group', () => {
  let db: Db;
  let v: { orgId: string; userId: string; role: 'owner'; rooms: null };
  const room = async () => (await loadDataset(db, v.orgId))!.ds.rooms.oakland;
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Maria', email: 'maria@example.com' });
    v = { orgId: (await createSampleOrg(db, { ownerId: 'u1' })).id, userId: 'u1', role: 'owner', rooms: null };
  });

  it('reads the same series after a whole week of lever figures is typed in, and its three tests start on the same baselines', async () => {
    const before = all(await room(), false);
    // The sample's last week, Mon Oct 19 to Sun Oct 25 2026.
    await commitChecked(db, v, { roomId: 'oakland', kind: 'days', rows: week('2026-10-19') });
    expect(all(await room(), false)).toEqual(before);
    // Pinned: the sample's baselines, as they were before lever figures could be typed in (e8dcd61).
    expect(await startWindow(db, v, { roomId: 'oakland', lever: 'overtime' })).toMatchObject({ metric: 'otMinutes', baseline: 358.75 });
    expect(await startWindow(db, v, { roomId: 'oakland', lever: 'void_comp' })).toMatchObject({ metric: 'exceptionDollars', baseline: 719.91 });
    expect(await startWindow(db, v, { roomId: 'oakland', lever: 'turns' })).toMatchObject({ metric: 'turnMinutes', baseline: 81.93 });
  });

  it('a typed week that does not line up with the sample’s weeks adds no reading either', async () => {
    const before = all(await room(), false);
    // Wed Oct 14 to Tue Oct 20: a week ending where no sample week ends.
    await commitChecked(db, v, { roomId: 'oakland', kind: 'days', rows: week('2026-10-14') });
    expect(all(await room(), false)).toEqual(before);
  });

  it('keeps its seed wage', async () => {
    const r = await room();
    const w = await startWindow(db, v, { roomId: 'oakland', lever: 'overtime' });
    expect(w.centsPerUnitWeek).toBe(Math.round(((r.levers.wage * 0.5) / 60) * 100));
  });
});

describe('a real group that started as a renamed sample room (not blank)', () => {
  let db: Db;
  let v: { orgId: string; userId: string; role: 'owner'; rooms: null };
  const R = 'harbor-grill';
  const room = async () => (await loadDataset(db, v.orgId))!.ds.rooms[R];
  const BEFORE = ['2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19'].flatMap((d) => week(d, { overtime_minutes: 60 }));
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Maria', email: 'maria@example.com' });
    const org = await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] });
    v = { orgId: org.id, userId: 'u1', role: 'owner', rooms: null };
  });

  it('has no pay rate of its own until it types hours in: the sample’s wage is not its wage, and the overtime test does not start', async () => {
    await commitChecked(db, v, { roomId: R, kind: 'days', rows: BEFORE.map(({ labor_hours: _h, ...r }) => r) });
    const r = await room();
    // The copy still carries the sample's wage; the room did not supply it.
    expect(r.levers.wage).toBeGreaterThan(0);
    expect(ownWage(r)).toBeNull();
    await expect(startWindow(db, v, { roomId: R, lever: 'overtime' })).rejects.toThrow(/hourly pay/);
    expect(await db.select().from(testWindows).where(eq(testWindows.orgId, v.orgId))).toEqual([]);
  });

  it('is priced at labor cost over labor hours on the days it typed in', async () => {
    await commitChecked(db, v, { roomId: R, kind: 'days', rows: BEFORE });
    expect(ownWage(await room())).toBe(300 / 15);
    const w = await startWindow(db, v, { roomId: R, lever: 'overtime' });
    expect(w).toMatchObject({ metric: 'otMinutes', baseline: 420 });
    expect(w.centsPerUnitWeek).toBe(Math.round((((300 / 15) * 0.5) / 60) * 100));
  });

  /* The register feed: clock-ins (servers on the floor by hour) with or without pay rates on them. */
  const register = (rates: boolean) => {
    const s = JSON.parse(JSON.stringify(toastSummary()));
    if (!rates) { delete s.toast.wage; delete s.toast.serverWage; }
    return s;
  };
  const load = (s: unknown) => commitInput(db, { orgId: v.orgId, userId: 'u1', roomId: R, kind: 'toast', rows: [s] });

  it('a register with clock-ins and no pay rates: the server-hours test is not priced at the sample’s server wage, it is refused like the overtime test', async () => {
    await load(register(false));
    const r = await room();
    expect(r.leversOwn).toContain('serviceHours');
    expect(r.leversOwn).not.toContain('wage');
    // The copy still carries the sample's server wage; the room did not supply it.
    expect(r.levers.serverWage).toBeGreaterThan(0);
    expect(weeklySeries(r, 'idleServerHours', { own: true }).length).toBeGreaterThanOrEqual(2);
    await expect(startWindow(db, v, { roomId: R, lever: 'overtime' })).rejects.toThrow(/hourly pay/);
    await expect(startWindow(db, v, { roomId: R, lever: 'labour' })).rejects.toThrow(/hourly pay/);
    expect(await db.select().from(testWindows).where(eq(testWindows.orgId, v.orgId))).toEqual([]);
  });

  it('a register with pay rates: the server-hours test is priced at the register’s own server wage', async () => {
    const s = register(true);
    await load(s);
    expect(s.toast.serverWage).toBeGreaterThan(0);
    const w = await startWindow(db, v, { roomId: R, lever: 'labour' });
    expect(w.metric).toBe('idleServerHours');
    expect(w.centsPerUnitWeek).toBe(Math.round(s.toast.serverWage * 100));
  });

  it('a register with no pay rates and days typed in with labor cost and hours: priced at the room’s own hourly pay', async () => {
    await load(register(false));
    await commitChecked(db, v, { roomId: R, kind: 'days', rows: BEFORE });
    const r = await room();
    expect(ownWage(r)).toBe(300 / 15);
    expect(weeklySeries(r, 'idleServerHours', { own: true }).length).toBeGreaterThanOrEqual(2);
    const w = await startWindow(db, v, { roomId: R, lever: 'labour' });
    expect(w.centsPerUnitWeek).toBe(Math.round((300 / 15) * 100));
  });
});
