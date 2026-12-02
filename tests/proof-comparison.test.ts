// A test result is billable only when it was measured against a comparison
// (decision D3). These tests hold the measurement to its rules: the comparison
// comes from the room's own data, its baseline is frozen when the test starts,
// a lever with no honest comparison stays before/after, and nothing stands in
// for a missing reading.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { controlDeltaAt, controlSeries, dataEnd, weeklySeries } from '../lib/data/readers.js';
import type { Db } from '../server/db/client';
import { checkpoints, testWindows, users } from '../server/db/schema';
import { loadDataset } from '../server/dataset';
import { createSampleOrg } from '../server/org';
import { runProofLoop, startWindow } from '../server/proof';
import { freshDb } from './helpers/db';

const room = (over: Record<string, unknown> = {}) => ({
  fromToast: { end: '2026-11-29' },
  menu: [{ key: 'burger', cost: 6 }, { key: 'salad', cost: 3 }, { key: 'soup', cost: 2 }],
  levers: {
    priceHistory: {
      burger: [{ price: 20, units: 100 }, { price: 20, units: 100 }, { price: 22, units: 95 }],
      salad: [{ price: 12, units: 50 }, { price: 12, units: 50 }, { price: 12, units: 55 }],
      soup: [{ price: 8, units: 40 }, { price: 8, units: 40 }, { price: 8, units: 44 }],
    },
  },
  leversOwn: ['priceHistory'],
  history: [],
  ...over,
});

describe('the comparison a price test is read against', () => {
  it('is the weekly margin of the other dishes, on the same weeks as the dish', () => {
    const c = controlSeries(room(), 'dishMargin', { dish: 'burger', own: true });
    const d = weeklySeries(room(), 'dishMargin', { dish: 'burger', own: true });
    expect(c.map((p: { weekEnd: string }) => p.weekEnd)).toEqual(d.map((p: { weekEnd: string }) => p.weekEnd));
    expect(c.map((p: { value: number }) => p.value)).toEqual([9 * 50 + 6 * 40, 9 * 50 + 6 * 40, 9 * 55 + 6 * 44]);
  });

  it('does not exist without other dishes, without a dish, for other levers, or from data the room did not supply', () => {
    const one = room({ menu: [{ key: 'burger', cost: 6 }] });
    expect(controlSeries(one, 'dishMargin', { dish: 'burger', own: true })).toEqual([]);
    expect(controlSeries(room(), 'dishMargin', { own: true })).toEqual([]);
    for (const m of ['otMinutes', 'idleServerHours', 'exceptionDollars', 'menuMargin', 'turnMinutes']) expect(controlSeries(room(), m, { own: true })).toEqual([]);
    expect(controlSeries(room({ leversOwn: [] }), 'dishMargin', { dish: 'burger', own: true })).toEqual([]);
  });

  it('what the season did is the comparison’s move as a share, on the dish’s scale; a missing reading is null, never zero', () => {
    const c = controlSeries(room(), 'dishMargin', { dish: 'burger', own: true });
    // Comparison baseline 690, now 759: up 10%. On a dish baseline of 1,400 that is 140.
    expect(controlDeltaAt(c, c[2].weekEnd, 1400, 690)).toBe(140);
    expect(controlDeltaAt(c, '2030-01-01', 1400, 690)).toBeNull();
    expect(controlDeltaAt(c, c[2].weekEnd, 1400, 0)).toBeNull();
    expect(controlDeltaAt([], c[2].weekEnd, 1400, 690)).toBeNull();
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
  /** Start a test, then move its start back four weeks of data so its checkpoints are due. */
  async function ranFor(lever: string, dish?: string) {
    const w = await startWindow(db, v(), { roomId: 'oakland', lever, dish });
    const loaded = await loadDataset(db, orgId);
    const started = back(dataEnd(loaded!.ds.rooms.oakland), 28);
    await db.update(testWindows).set({ startedAt: started }).where(eq(testWindows.id, w.id));
    await runProofLoop(db, orgId);
    const [win] = await db.select().from(testWindows).where(eq(testWindows.id, w.id));
    const cps = await db.select().from(checkpoints).where(eq(checkpoints.windowId, w.id));
    return { win: win!, cps };
  }

  it('a price test freezes the comparison’s baseline at the start and reads it at every checkpoint', async () => {
    const { win, cps } = await ranFor('menu_margin', 'ribeye');
    expect((win.guard as { controlBase: number }).controlBase).toBeGreaterThan(0);
    expect(cps.length).toBe(4);
    for (const c of cps) expect(c.controlDelta).not.toBeNull();
    expect(win.method).toBe('diff_in_diff');
  });

  it('a lever with no measured comparison stays before/after: no baseline, no readings', async () => {
    const { win, cps } = await ranFor('overtime');
    expect((win.guard as { controlBase: number | null }).controlBase).toBeNull();
    expect(cps.length).toBeGreaterThan(0);
    for (const c of cps) expect(c.controlDelta).toBeNull();
    expect(win.method).toBe('before_after');
  });

  it('one checkpoint without its comparison and the whole result is before/after', async () => {
    const { win } = await ranFor('menu_margin', 'ribeye');
    await db.update(checkpoints).set({ controlDelta: null }).where(eq(checkpoints.windowId, win.id));
    await db.update(testWindows).set({ status: 'running' }).where(eq(testWindows.id, win.id));
    await runProofLoop(db, orgId);
    const [again] = await db.select().from(testWindows).where(eq(testWindows.id, win.id));
    expect(again!.method).toBe('before_after');
  });
});
