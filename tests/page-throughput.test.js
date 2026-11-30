// Tables: every figure comes from lib/data/page/throughput.js, the page's
// headline is the Lever Check card's, and the sample's seatings reconcile to
// the same hourly sales Covercast and This week read.
import { describe, expect, it } from 'vitest';
import { SEED } from '../lib/data/seed.js';
import { deriveRoom } from '../lib/data/model.js';
import { densify } from '../lib/data/dense.js';
import { leverSummary } from '../lib/data/page/summary.js';
import { DOWS, FULL_TABLES, sampleFloor, seat, tablesModel, tablesMove, tablesSentence, dineShareOf } from '../lib/data/page/throughput.js';
import { throughputSchemas } from '../server/page/throughput';

const ROOMS = Object.keys(SEED.rooms);
const D = Object.fromEntries(ROOMS.map((id) => [id, deriveRoom(SEED, id)]));
const sum = (a) => a.reduce((s, x) => s + x, 0);

describe('the sample floor and seating', () => {
  it('the floor adds up exactly to the room’s seats', () => {
    for (const n of [40, 64, 72, 84, 120]) expect(sum(sampleFloor(n).map((t) => t.seats))).toBe(n);
  });

  it('a party takes the smallest free table that fits, pushes two together before waiting, and waits only when nothing fits', () => {
    const tables = [{ id: 'a', seats: 2 }, { id: 'b', seats: 4 }, { id: 'c', seats: 2 }];
    const arr = (arrive, guests, dur = 60) => ({ iso: '2026-10-02', arrive, guests, sales: 10, dur });
    const out = seat([arr(0, 2), arr(1, 3), arr(2, 4), arr(3, 2)], tables, () => 0);
    expect(out[0].table).toBe('a');
    expect(out[1].table).toBe('b');
    expect(out[2].wait).toBeGreaterThan(0); // the 4-top is taken and a 2-top alone can't seat four
    expect(out[3].table).toBe('c');
  });
});

describe('one source for every table figure', () => {
  for (const id of ROOMS) {
    const d = D[id];
    const v = d.tables;
    it(`${id}: the sample’s parties add up to the sample’s hourly guests and dine-in sales`, () => {
      expect(v.ready).toBe(true);
      expect(v.source).toBe('sample');
      const dense = densify(d.room);
      const hours = dense.hours.filter((h) => h.iso >= v.from && h.iso <= v.last);
      const model = tablesModel(d.room);
      const usualGuests = sum(DOWS.flatMap((dw) => model.usual[dw].map((h) => h.covers * new Set(hours.filter((x) => x.dow === dw).map((x) => x.iso)).size)));
      expect(usualGuests).toBeCloseTo(sum(hours.map((h) => h.covers)), 6);
      expect(v.kpis.checkGuest).toBeCloseTo((sum(hours.map((h) => h.sales)) * dineShareOf(d.room)) / sum(hours.map((h) => h.covers)), 1);
      expect(sum(v.tables.map((t) => t.seats))).toBe(d.profile.seats);
    });

    it(`${id}: Lever Check’s Tables card shows the page’s own figures`, () => {
      const card = leverSummary(d).levers.find((l) => l.id === 'throughput');
      expect(card.big.value).toBe(String(v.full.lastWeek));
      expect(card.facts.find((f) => f[0] === 'Seats in use, open hours')[1]).toBe(`${v.kpis.seatUse}%`);
      expect(card.facts.find((f) => f[0] === 'Most faster tables could add')[2]).toBe('est');
    });

    it(`${id}: the page with nothing saved reads the derived room’s figures`, () => {
      const page = tablesModel(d.room);
      expect(page.kpis).toEqual(v.kpis);
      expect(page.full).toEqual(v.full);
      expect(page.ceiling).toBe(v.ceiling);
    });

    it(`${id}: money only where the room ran full and someone waited`, () => {
      expect(v.ceiling).toBeGreaterThanOrEqual(0);
      if (!v.full.window || !v.waitedAtFull) expect(v.ceiling).toBe(0);
      const m = tablesMove(v);
      if (m) {
        expect(m.id).toMatch(/^throughput:hold:(Mon|Tue|Wed|Thu|Fri|Sat|Sun):\d+-\d+$/);
        expect(m.worth).toBe(v.ceiling);
        expect(m.goal).toBe(Math.round(v.kpis.goal));
      }
      // Full is 9 in 10 tables seated, and the count never exceeds the slots.
      expect(FULL_TABLES).toBe(0.9);
      expect(v.full.lastWeek).toBeLessThanOrEqual(v.full.lastWeekSlots);
    });

    it(`${id}: every hour has a Now and a Target for each chart, and the plan never makes a wait longer`, () => {
      for (const dw of DOWS) {
        for (const h of v.usual[dw].filter((x) => x.parties > 0)) {
          expect(h.seatUse).toBeGreaterThanOrEqual(0);
          expect(h.seatUse).toBeLessThanOrEqual(100);
          expect(h.bestRevpash).toBeGreaterThanOrEqual(h.revpash - 1e-9);
        }
        if (v.call) expect(sum(v.call[dw].map((h) => h.waiting))).toBeLessThanOrEqual(sum(v.usual[dw].map((h) => h.waiting)) + 0.5);
      }
    });

    it(`${id}: Sous says the page’s own numbers`, () => {
      const said = tablesSentence(v, d.profile.short);
      expect(said).toContain(`${v.kpis.seatUse}%`);
      if (v.full.lastWeek) expect(said).toContain(String(v.full.lastWeek));
    });
  }
});

describe('a room on its own Toast checks', () => {
  const base = SEED.rooms[ROOMS[0]];
  const rows = [];
  for (let day = 1; day <= 14; day++) {
    const iso = `2026-10-${String(day).padStart(2, '0')}`;
    for (let i = 0; i < 6; i++) rows.push([iso, 18 * 60 + i * 20, 70, 2 + (i % 3), 80, i % 3]);
  }
  const room = { ...base, fromToast: { end: '2026-10-14', weeks: 2, files: ['orders'] }, levers: { ...base.levers, seatings: { tables: ['1', '2', '3'], rows } } };

  it('reads Toast’s seatings, guesses seats from the biggest party, and never models a wait', () => {
    const v = tablesModel(room);
    expect(v.ready).toBe(true);
    expect(v.source).toBe('toast');
    expect(v.floorSource).toBe('guessed');
    expect(v.waitsSource).toBe(null);
    expect(v.kpis.waited).toBe(null);
    expect(v.seatings).toBe(rows.length);
    expect(v.call).toBe(null);
  });

  it('a hand-entered floor and wait count are used and labelled', () => {
    const v = tablesModel(room, { floor: [{ id: 'a', name: '1', seats: 4 }, { id: 'b', name: '2', seats: 4 }, { id: 'c', name: '3', seats: 6 }], waits: [{ date: '2026-10-10', hour: 19, waiting: 3, left: 1, at: 'x' }] });
    expect(v.floorSource).toBe('hand');
    expect(v.seats).toBe(14);
    expect(v.waitsSource).toBe('hand');
    expect(v.kpis.waited).toBe(3);
    expect(v.kpis.left).toBe(1);
  });

  it('a room with no table times is not shown as zero', () => {
    const v = tablesModel({ ...base, fromToast: { end: '2026-10-14', weeks: 2, files: [] }, levers: { ...base.levers, seatings: undefined } });
    expect(v.ready).toBe(false);
    expect(v.why).toMatch(/table/);
  });
});

describe('the server’s bounds', () => {
  it('accepts a floor and counts, refuses nonsense', () => {
    expect(throughputSchemas.floor.safeParse([{ id: 't1', name: 'Table 1', seats: 4 }]).success).toBe(true);
    expect(throughputSchemas.floor.safeParse([{ id: 't1', name: 'Table 1', seats: 0 }]).success).toBe(false);
    expect(throughputSchemas.floor.safeParse([{ id: 't1', name: 'A', seats: 2 }, { id: 't1', name: 'B', seats: 2 }]).success).toBe(false);
    expect(throughputSchemas.waits.safeParse([{ date: '2026-10-10', hour: 19, waiting: 3, left: 1, at: 'now' }]).success).toBe(true);
    expect(throughputSchemas.waits.safeParse([{ date: '2026-10-10', hour: 25, waiting: 3, left: 1, at: 'now' }]).success).toBe(false);
  });
});
