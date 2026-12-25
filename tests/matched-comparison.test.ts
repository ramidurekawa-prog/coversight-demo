// Overtime, staffing and giveaways tests read against the rest of the room: the
// other roles, the other days, the other servers. What a test is on is frozen
// with it (guard.treats, never a person's name); the comparison must be big
// enough beside the test to read it on; and the arithmetic takes the season out.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { leverReport, personKey } from '../lib/data/levers.js';
import { MATCHED_MIN_SHARE, controlDeltaAt, controlSeries, dataEnd, matchedOk, servicePace, weeklySeries } from '../lib/data/readers.js';
import { SEED } from '../lib/data/seed.js';
import type { Db } from '../server/db/client';
import { checkpoints, testWindows, users } from '../server/db/schema';
import { loadDataset } from '../server/dataset';
import { createSampleOrg } from '../server/org';
import { runProofLoop, startWindow } from '../server/proof';
import { freshDb } from './helpers/db';

type P = { weekEnd: string; value: number };
const end = '2026-11-29';
const otRoom = (ot: Record<string, number[]>, over: Record<string, unknown> = {}) => ({ fromToast: { end }, menu: [], levers: { ot }, leversOwn: ['ot'], history: [], ...over });

describe('overtime: the other roles', () => {
  it('is the other roles’ minutes on the same weeks as the test', () => {
    const room = otRoom({ boh: [300, 280, 310, 120], foh: [60, 50, 70, 66], bar: [20, 10, 0, 14] });
    const c = controlSeries(room, 'otMinutes', { treats: { role: 'boh' }, own: true }) as P[];
    const t = weeklySeries(room, 'otMinutes', { own: true }) as P[];
    expect(c.map((p) => p.weekEnd)).toEqual(t.map((p) => p.weekEnd));
    expect(c.map((p) => p.value)).toEqual([80, 60, 70, 80]);
  });

  it('does not exist without a role, for a role the room has not got, with no other role, or from weekly totals with no roles', () => {
    const room = otRoom({ boh: [300, 280], foh: [60, 50] });
    expect(controlSeries(room, 'otMinutes', { own: true })).toEqual([]);
    expect(controlSeries(room, 'otMinutes', { treats: {}, own: true })).toEqual([]);
    expect(controlSeries(room, 'otMinutes', { treats: { role: 'bar' }, own: true })).toEqual([]);
    expect(controlSeries(otRoom({ boh: [300, 280] }), 'otMinutes', { treats: { role: 'boh' }, own: true })).toEqual([]);
    // The room's own weeks come from typed or register totals: those carry no roles, so there is nothing to compare with.
    const totals = otRoom({ boh: [300, 280], foh: [60, 50] }, { history: [{ iso: '2026-11-16', own: true, otMin: 400 }, { iso: '2026-11-23', own: true, otMin: 380 }] });
    expect(controlSeries(totals, 'otMinutes', { treats: { role: 'boh' }, own: true })).toEqual([]);
    // Data the room did not supply itself is never read as its own.
    expect(controlSeries(otRoom({ boh: [300, 280], foh: [60, 50] }, { leversOwn: [] }), 'otMinutes', { treats: { role: 'boh' }, own: true })).toEqual([]);
  });

  it('takes the season out: a common rise in every role leaves only the change', () => {
    // Before: kitchen 300, others 100, room 400. A busy month lifts everything 20%; the change cuts the kitchen by 90 minutes.
    const room = otRoom({ boh: [300, 300, 360 - 90], foh: [100, 100, 120] });
    const t = weeklySeries(room, 'otMinutes', { own: true }) as P[];
    const c = controlSeries(room, 'otMinutes', { treats: { role: 'boh' }, own: true }) as P[];
    const season = controlDeltaAt(c, c[2].weekEnd, 400, 100);
    expect(season).toBe(80);
    expect(t[2].value - 400 - season!).toBe(-90);
  });
});

describe('staffing: the other days', () => {
  const hours = (day: string, week: number, servers: number, covers: number) => ({ day, week, hour: 19, servers, covers });
  const room = () => {
    const rows = [];
    for (let w = 0; w < 4; w++) for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) for (let k = 0; k < 4; k++) rows.push(hours(day, w, 4, day === 'Tue' ? 12 : 20 + k));
    return { fromToast: { end }, menu: [], levers: { serviceHours: rows }, leversOwn: ['serviceHours'], history: [] };
  };

  it('is the hours above need on every other day, at the test’s frozen pace, on the same weeks', () => {
    const r = room();
    const pace = servicePace(r, { own: true })!;
    expect(pace).toBeGreaterThan(0);
    const c = controlSeries(r, 'idleServerHours', { treats: { day: 'Tue' }, own: true, pace }) as P[];
    const t = weeklySeries(r, 'idleServerHours', { own: true, pace }) as P[];
    expect(c.map((p) => p.weekEnd)).toEqual(t.map((p) => p.weekEnd));
    for (let i = 0; i < c.length; i++) expect(c[i]!.value).toBeLessThan(t[i]!.value);
    // Tuesday's own spare hours are the difference.
    const tue = (rate: number) => 4 * Math.max(0, 4 - Math.max(1, Math.ceil(12 / rate)));
    expect(Math.round((t[0]!.value - c[0]!.value) * 100) / 100).toBe(tue(pace));
  });

  it('has no reading without a day, a day with no hours, or a test with no frozen pace', () => {
    const r = room();
    expect(controlSeries(r, 'idleServerHours', { own: true, pace: 5 })).toEqual([]);
    expect(controlSeries(r, 'idleServerHours', { treats: { day: 'Holiday' }, own: true, pace: 5 })).toEqual([]);
    expect(controlSeries(r, 'idleServerHours', { treats: { day: 'Tue' }, own: true, pace: null })).toEqual([]);
  });
});

describe('giveaways: the other servers', () => {
  const rows = (server: string, ex: number[]) => ex.map((exceptions, week) => ({ week, server, checks: 100, sales: 5000, exceptions }));
  const room = () => ({ fromToast: { end }, menu: [], levers: { voidWeeks: [...rows('Kayla P.', [90, 95, 40]), ...rows('Sam R.', [30, 32, 33]), ...rows('Lee T.', [20, 18, 22])] }, leversOwn: ['voidWeeks'], history: [] });

  it('is the other servers’ voids, comps and discounts, matched by key, never by name', () => {
    const c = controlSeries(room(), 'exceptionDollars', { treats: { servers: [personKey('Kayla P.')] }, own: true }) as P[];
    expect(c.map((p) => p.value)).toEqual([50, 50, 55]);
    expect(personKey('  kayla p. ')).toBe(personKey('Kayla P.'));
    expect(personKey('Kayla P.')).not.toContain('Kayla');
  });

  it('does not exist for a whole-room test, or when every server is treated', () => {
    expect(controlSeries(room(), 'exceptionDollars', { treats: { servers: [] }, own: true })).toEqual([]);
    expect(controlSeries(room(), 'exceptionDollars', { treats: { servers: ['Kayla P.', 'Sam R.', 'Lee T.'].map(personKey) }, own: true })).toEqual([]);
  });

  it('the lever report names whom it treats by key only', () => {
    const l = leverReport((SEED.rooms as Record<string, any>).oakland).find((x: { key: string }) => x.key === 'void_comp') as { treats?: { servers: string[] }; scope: string };
    expect(l.treats?.servers.length).toBeGreaterThan(0);
    expect(JSON.stringify(l.treats)).not.toMatch(/[A-Z][a-z]+ [A-Z]\./);
  });
});

describe('a comparison too small to read on', () => {
  it('is refused below its share of the test’s baseline; the rest of the menu always counts', () => {
    expect(matchedOk('otMinutes', 1000, MATCHED_MIN_SHARE * 1000)).toBe(true);
    expect(matchedOk('otMinutes', 1000, MATCHED_MIN_SHARE * 1000 - 1)).toBe(false);
    expect(matchedOk('otMinutes', 1000, 0)).toBe(false);
    expect(matchedOk('dishMargin', 1000, 10)).toBe(true);
  });
});

describe('in the proof loop', () => {
  let db: Db;
  let orgId: string;
  const v = () => ({ orgId, userId: 'u1', rooms: null });
  const back = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) - days * 864e5).toISOString().slice(0, 10);
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Owner', email: 'owner@example.com' });
    orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  });
  async function ranFor(roomId: string, lever: string) {
    const w = await startWindow(db, v(), { roomId, lever });
    const loaded = await loadDataset(db, orgId);
    await db.update(testWindows).set({ startedAt: back(dataEnd(loaded!.ds.rooms[roomId]), 28) }).where(eq(testWindows.id, w.id));
    await runProofLoop(db, orgId);
    const [win] = await db.select().from(testWindows).where(eq(testWindows.id, w.id));
    const cps = await db.select().from(checkpoints).where(eq(checkpoints.windowId, w.id));
    return { started: w, win: win!, cps };
  }
  type G = { controlBase: number | null; treats?: Record<string, unknown>; guests?: unknown };

  it('a staffing test freezes the day it is on and the other days’ baseline, and reads them at every checkpoint', async () => {
    const { started, win, cps } = await ranFor('oakland', 'labour');
    const g = started.guard as G;
    expect(g.treats).toEqual({ day: expect.any(String) });
    expect(g.controlBase).toBeGreaterThan(0);
    expect(g.guests).toBeNull();
    expect(cps.length).toBe(4);
    for (const c of cps) expect(c.controlDelta).not.toBeNull();
    expect(win.method).toBe('diff_in_diff');
  });

  it('a giveaways test keeps servers as keys in its guard, never names', async () => {
    const { started } = await ranFor('oakland', 'void_comp');
    const g = started.guard as G;
    expect(g.controlBase).toBeGreaterThan(0);
    expect((g.treats as { servers: string[] }).servers.length).toBeGreaterThan(0);
    const people = [...new Set(((SEED.rooms as Record<string, any>).oakland.levers.voidWeeks as { server: string }[]).map((r) => r.server))];
    for (const name of people) expect(JSON.stringify(started.guard)).not.toContain(name);
  });

  it('overtime is matched where the other roles are big enough, and read against guests where they are not', async () => {
    const walnut = (await ranFor('walnut', 'overtime')).started.guard as G;
    expect(walnut.treats).toEqual({ role: 'boh' });
    expect(walnut.controlBase).toBeGreaterThan(0);
    // Oakland's other roles work about a tenth of the kitchen's overtime: too small to read the test on.
    const oakland = (await ranFor('oakland', 'overtime')).started.guard as G;
    expect(oakland.controlBase).toBeNull();
    expect(oakland.treats).toBeUndefined();
  });
});
