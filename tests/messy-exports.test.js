// Real exports are messy: late files, corrections, overlapping uploads,
// orders and shifts past midnight, holidays, the night the clocks change.
// These tests feed exactly that in (tests/helpers/messy-exports.js) and check
// every figure against the ledger the files were written from, to the
// dollar, then check the pages that show those figures agree with it.
import { describe, expect, it } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { emptyRoom } from '../lib/data/empty.js';
import { parseCSV, mapColumns, validate } from '../lib/data/ingest.js';
import { deriveGroup, deriveRoom } from '../lib/data/model.js';
import { portfolioView } from '../lib/data/page/portfolio.js';
import { weekView } from '../lib/data/page/week.js';
import { buildSeed, SEED } from '../lib/data/seed.js';
import { minutes, readToastExports } from '../lib/data/toast.js';
import { CLOSED, CORRECTED_NIGHT, DST_NIGHT, LATE_NIGHT, messyRestaurant, sevenShiftsSchedule } from './helpers/messy-exports.js';

const M = messyRestaurant();
const dollars = (c) => Math.round(c / 100);
const read = (files) => readToastExports(files);
const messy = read(M.uploads);
const clean = read(M.clean);
const weekOfNight = (iso) => Math.floor((Date.parse(`${M.truth.end}T00:00:00Z`) - Date.parse(`${iso}T00:00:00Z`)) / (7 * 864e5));

describe('Toast exports as they really arrive', () => {
  it('reads to the same summary as one clean export of the same weeks', () => {
    expect(messy.ok).toBe(true);
    expect(messy.end).toBe(clean.end);
    expect(messy.toast.history).toEqual(clean.toast.history);
    expect(messy.toast.serviceHours).toEqual(clean.toast.serviceHours);
    expect(messy.rows.exceptions).toEqual(clean.rows.exceptions);
    expect(messy.rows.recipes).toEqual(clean.rows.recipes);
  });

  it('every week’s sales, labor and guests match the ledger to the dollar', () => {
    expect(messy.end).toBe(M.truth.end);
    expect(messy.toast.history.map((h) => h.ago)).toEqual(M.truth.weeks.map((w) => w.ago));
    for (const w of M.truth.weeks) {
      const h = messy.toast.history.find((x) => x.ago === w.ago);
      expect(h.net, `week ${w.ago} sales`).toBe(dollars(w.net));
      expect(h.labour, `week ${w.ago} labor`).toBe(dollars(w.pay));
      expect(h.covers, `week ${w.ago} guests`).toBe(w.guests);
      expect(h.days, `week ${w.ago} open days`).toBe(w.days);
    }
  });

  it('a corrected night replaces the first export, never adds to it', () => {
    const w = weekOfNight(CORRECTED_NIGHT);
    const first = read(M.early).toast.history.find((x) => x.ago === w);
    const fixed = messy.toast.history.find((x) => x.ago === w);
    const t = M.truth.weeks.find((x) => x.ago === w);
    expect(fixed.net).toBe(dollars(t.net));
    expect(fixed.net).toBeLessThan(first.net); // the $10 comp and the voided dish came off
    expect(fixed.labour).toBeLessThan(first.labour); // the bartender's hour came off
  });

  it('a night that comes in late is missing until it lands, then counted once', () => {
    const w = weekOfNight(LATE_NIGHT);
    const before = read(M.early).toast.history.find((x) => x.ago === w);
    const night = M.truth.days.get(LATE_NIGHT);
    const t = M.truth.weeks.find((x) => x.ago === w);
    expect(before.days).toBe(t.days - 1);
    expect(before.net).toBe(dollars(t.net - night.net));
    expect(messy.toast.history.find((x) => x.ago === w).net).toBe(dollars(t.net));
  });

  it('orders and shifts past midnight belong to the night before (4 am cutoff)', () => {
    const small = messy.toast.serviceHours.filter((h) => h.hour < 4);
    expect(small.length).toBeGreaterThan(0);
    expect(new Set(small.map((h) => h.day))).toEqual(new Set(['Fri', 'Sat']));
    // No business day is counted twice: a late Saturday adds no Sunday.
    for (const h of messy.toast.history) expect(h.days).toBeLessThanOrEqual(7);
  });

  it('a holiday closure is a closed day, not a missing weekday', () => {
    const w = weekOfNight([...CLOSED][0]);
    expect(messy.toast.history.find((x) => x.ago === w).days).toBe(6);
    expect(messy.toast.openWeekdays).toContain(1); // Mondays are open days
  });

  it('kitchen tickets: spelled-out times read in full, and one check’s tickets at two stations both count', () => {
    expect(minutes('14 minutes and 30 seconds')).toBeCloseTo(14.5, 6);
    expect(minutes('2 weeks, 1 day, 22 hours, 1 minute and 6 seconds')).toBeCloseTo(((14 + 1) * 24 + 22) * 60 + 1.1, 6);
    const grill = messy.toast.tickets.byStation.find((x) => x.name === 'Grill');
    const bar = messy.toast.tickets.byStation.find((x) => x.name === 'Bar');
    const orders = [...M.truth.days.values()].reduce((a, x) => a + x.orders, 0);
    const n = (st) => st.h.reduce((a, x) => a + x, 0);
    expect(n(grill)).toBe(orders);
    expect(n(bar)).toBe(orders);
    const grillMin = [...M.truth.days.values()].reduce((a, x) => a + x.grillMin, 0);
    expect(grill.sum).toBeCloseTo(grillMin, 0);
    expect(messy.toast.tickets).toEqual(clean.toast.tickets);
  });

  it('the night the clocks fall back pays the extra hour Toast recorded', () => {
    const w = weekOfNight(DST_NIGHT);
    const t = M.truth.weeks.find((x) => x.ago === w);
    expect(messy.toast.history.find((x) => x.ago === w).labour).toBe(dollars(t.pay));
  });
});

describe('every page reads the same dollars', () => {
  const last = M.truth.weeks.find((w) => w.ago === 0);

  it('a sample room on these exports: the week, every week’s row and one food method', () => {
    const ds = applyInputs(SEED, { oakland: { toast: { rows: [messy] } } });
    const d = deriveRoom(ds, 'oakland');
    expect(Math.round(d.week.net)).toBe(dollars(last.net));
    expect(Math.round(d.week.labour)).toBe(dollars(last.pay));
    const own = d.hist.rows.filter((r) => r.own);
    expect(own).toHaveLength(M.truth.weeks.length);
    own.forEach((r, i) => {
      const t = M.truth.weeks[i];
      expect(r.net, r.label).toBe(dollars(t.net));
      expect(r.labour, r.label).toBe(dollars(t.pay));
      expect(r.earned, r.label).toBe(r.net - r.food - r.labour);
    });
    // One food method for every week: the menu's plate-cost rate on that week's own sales.
    const rates = own.map((r) => r.food / r.net);
    for (const x of rates) expect(x).toBeCloseTo(d.week.foodRate, 3);

    // This week (the contribution card) and the Scoreboard show the same week.
    const wv = weekView(d);
    const contribution = wv.metrics?.contribution ?? wv.contribution;
    if (contribution?.value != null) expect(Math.round(contribution.value)).toBe(Math.round(d.week.earned));
    const pv = portfolioView(deriveGroup(ds), { real: true, now: Date.parse(`${M.truth.end}T18:00:00Z`) });
    const room = pv.rooms.find((r) => r.id === 'oakland');
    expect(Math.round(room.money.revenue.value)).toBe(dollars(last.net));
    expect(Math.round(room.money.labour.value)).toBe(dollars(last.pay));
  });

  it('a new restaurant on its own data: the same dollars', () => {
    const ds = buildSeed();
    ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Messy Kitchen', short: 'Messy', seats: 60 });
    ds.proof = [];
    const own = applyInputs(ds, { oakland: { toast: { rows: [messy] } } });
    const d = deriveRoom(own, 'oakland');
    const rows = d.hist.rows;
    expect(rows).toHaveLength(M.truth.weeks.length);
    rows.forEach((r, i) => {
      expect(r.net).toBe(dollars(M.truth.weeks[i].net));
      expect(r.labour).toBe(dollars(M.truth.weeks[i].pay));
    });
    const pv = portfolioView(deriveGroup(own), { real: true, now: Date.parse(`${M.truth.end}T18:00:00Z`) });
    const room = pv.rooms.find((r) => r.id === 'oakland');
    expect(Math.round(room.money.revenue.value)).toBe(dollars(last.net));
    expect(Math.round(room.money.labour.value)).toBe(dollars(last.pay));
  });

  it('with no TimeEntries, labor is missing on every page, never a template', () => {
    const noTime = read(M.uploads.filter((f) => !f.name.endsWith('TimeEntries.csv')));
    const ds = applyInputs(SEED, { oakland: { toast: { rows: [noTime] } } });
    const d = deriveRoom(ds, 'oakland');
    expect(d.week.labour).toBeNull();
    expect(d.week.earned).toBeNull();
    expect(d.week.labourMissing).toBe(true);
    for (const r of d.hist.rows.filter((x) => x.own)) {
      expect(r.labour).toBeNull();
      expect(r.earned).toBeNull();
    }
    const pv = portfolioView(deriveGroup(ds), { real: true, now: Date.parse(`${M.truth.end}T18:00:00Z`) });
    const room = pv.rooms.find((r) => r.id === 'oakland');
    expect(room.money.labour.status).toBe('unavailable');
    expect(room.money.labour.value).toBeNull();
    expect(Math.round(room.money.revenue.value)).toBe(dollars(last.net));
  });
});

describe('a 7shifts schedule export for the same weeks', () => {
  const from = '2026-10-26', to = '2026-11-08';
  const { headers, rows } = parseCSV(sevenShiftsSchedule(M, { from, to }));
  const { map, missing } = mapColumns(headers, 'shifts');

  it('maps every column the staffing check needs', () => {
    expect(missing).toEqual([]);
    for (const k of ['date', 'role', 'start', 'end', 'name', 'rate']) expect(Object.values(map), k).toContain(k);
  });

  it('keeps closing shifts that run past midnight, the clock-change night included', () => {
    const v = validate('shifts', rows, SEED.rooms.oakland, map, { now: new Date(`${to}T12:00:00Z`) });
    expect(v.issues.filter((x) => x.level === 'error')).toEqual([]);
    expect(v.rows.length).toBe(rows.length);
    expect(v.rows.filter((r) => r.date === DST_NIGHT)).toHaveLength(5);
    // A closer from 4:30 pm to 2 am is 9.5 hours, not a shift that ends before it starts.
    const closer = v.rows.find((r) => r.date === DST_NIGHT && r.role === 'Server');
    expect(closer.end < closer.start).toBe(true);
  });

  it('reads the Scheduled Hours & Wages report, whose one Shift Time cell holds start and end', () => {
    const r = parseCSV(sevenShiftsSchedule(M, { from, to, report: true }));
    const m = mapColumns(r.headers, 'shifts');
    expect(m.missing).toEqual([]);
    const v = validate('shifts', r.rows, SEED.rooms.oakland, m.map, { now: new Date(`${to}T12:00:00Z`) });
    expect(v.issues.filter((x) => x.level === 'error')).toEqual([]);
    const plain = validate('shifts', rows, SEED.rooms.oakland, map, { now: new Date(`${to}T12:00:00Z`) });
    const pick = (x) => x.rows.map((q) => [q.date, q.name, q.role, q.start, q.end, q.rate]);
    expect(pick(v)).toEqual(pick(plain));
  });
});
