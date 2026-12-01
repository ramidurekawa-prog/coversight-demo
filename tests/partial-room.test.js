// A room on its own data with only some of it entered (lib/data/empty.js +
// lib/data/apply.js). Every figure is computed from the rows that were
// entered, or is null. Nothing is the sample's, nothing is a default, nothing
// is NaN. The hand-checked numbers below are worked out in the comments.
import { describe, expect, it } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveGroup, deriveRoom, known, ratio } from '../lib/data/model.js';
import { provenance } from '../lib/data/own.js';
import { buildSeed } from '../lib/data/seed.js';
import { readToastExports } from '../lib/data/toast.js';
import { toastFixture } from './helpers/toast-fixture.js';

const entry = (rows, opts) => ({ rows, opts, n: rows.length, date: '2026-11-30', label: 'test' });
/** The sample group with Oakland swapped for a room on its own data, then the given inputs. */
const own = (kinds) => {
  const ds = buildSeed();
  ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  ds.proof = ds.proof.filter((p) => p.loc !== 'oakland');
  return applyInputs(ds, { oakland: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, Array.isArray(v) ? entry(v) : v])) });
};
const room = (kinds) => deriveRoom(own(kinds), 'oakland');

function numbers(x, path = 'd', out = [], seen = new Set(), depth = 0) {
  if (depth > 8 || (x && typeof x === 'object' && seen.has(x))) return out;
  if (typeof x === 'number') out.push([path, x]);
  else if (Array.isArray(x)) { seen.add(x); x.forEach((y, i) => numbers(y, `${path}[${i}]`, out, seen, depth + 1)); }
  else if (x && typeof x === 'object') { seen.add(x); for (const [k, y] of Object.entries(x)) numbers(y, `${path}.${k}`, out, seen, depth + 1); }
  return out;
}
const notFinite = (d) => numbers(d).filter(([, n]) => !Number.isFinite(n)).map(([p]) => p);

/* Two full weeks, Mon Nov 16 to Sun Nov 29 2026. $1,000 a day in week one, $1,200 in week two; 50 guests a day; $300 labor a day. */
const day = (date, sales, extra = {}) => ({ date, sales, covers: 50, labor_cost: 300, ...extra });
const WEEK1 = ['16', '17', '18', '19', '20', '21', '22'].map((d) => day(`2026-11-${d}`, 1000));
const WEEK2 = ['23', '24', '25', '26', '27', '28', '29'].map((d) => day(`2026-11-${d}`, 1200));
const DAYS = [...WEEK1, ...WEEK2];
/* Menu: 100 burgers at $20 (cost $6) and 50 salads at $12 (cost $3). Sales 2,600, food 750, rate 750/2600. */
const MENU = [
  { dish: 'Burger', category: 'Food', price: 20, cost: 6, units: 100 },
  { dish: 'Salad', category: 'Food', price: 12, cost: 3, units: 50 },
];
const MENU_RATE = 750 / 2600;
const TEAM = [
  { employee: 'Ana', role: 'Server', sales: 6000, post_send_voids: 30, comps: 60, discounts: 40, hours: 30, rate: 18 },
  { employee: 'Ben', role: 'Server', sales: 4000, post_send_voids: 20, comps: 20, discounts: 20, hours: 20, rate: 18 },
];
const INVOICES = [{ item: 'Ground beef', unit: 'lb', vendor: 'Metro Meats', unit_price: 5.5, qty: 40 }];
const COUNTS = [{ item: 'Ground beef', unit: 'lb', open: 20, received: 40, close: 15, unit_cost: 5.5, expected: 40 }];
const CHANNELS = [
  { channel: 'Dine-in', sales: 7000, orders: 140, refunds: 0 },
  { channel: 'DoorDash', sales: 1400, orders: 35, refunds: 20 },
];

const SETS = {
  'days only': { days: DAYS },
  'menu only': { recipes: MENU },
  'team only': { exceptions: TEAM },
  'invoices only': { invoices: INVOICES },
  'counts only': { counts: COUNTS },
  'channels only': { channels: CHANNELS },
  'profile only': { profile: [{ name: 'Harbor Grill', seats: 90, covers: 400 }] },
  'days and menu': { days: DAYS, recipes: MENU },
  everything: { days: DAYS, recipes: MENU, exceptions: TEAM, invoices: INVOICES, counts: COUNTS, channels: CHANNELS, profile: [{ name: 'Harbor Grill', seats: 90, covers: 400 }] },
};

describe('a room on its own data, partly entered', () => {
  for (const [name, kinds] of Object.entries(SETS)) {
    it(`${name}: derives alone and in its group with no NaN, and borrows no sample figure`, () => {
      const ds = own(kinds);
      const d = deriveRoom(ds, 'oakland');
      expect(notFinite(d)).toEqual([]);
      expect(d.blank).toBe(false);
      expect(d.room.ownBase).toBe(true);
      expect(() => deriveGroup(ds)).not.toThrow();
      const sample = deriveRoom(buildSeed(), 'oakland');
      const theirs = new Set([...numbers(sample.week), ...numbers(sample.hist.rows.slice(-4))].map(([, n]) => Math.round(n)).filter((n) => Math.abs(n) > 1500));
      expect(numbers({ week: d.week, hist: d.hist, chan: d.chan }).filter(([p, n]) => !/\.year$/.test(p) && theirs.has(Math.round(n)))).toEqual([]);
      // No sample dish, person, vendor item, count item or channel is in the room.
      const names = (r) => [...r.menu.map((m) => m.name), ...r.staff.map((p) => p.name), ...r.invoices.map((i) => i.item), ...r.counts.map((c) => c.item)];
      const sampleNames = new Set(names(buildSeed().rooms.oakland));
      expect(names(d.room).filter((n) => sampleNames.has(n))).toEqual([]);
    });
  }

  it('days only: the weeks are the weeks entered, sales and labor are theirs, food and earned are unknown', () => {
    const d = room({ days: DAYS });
    expect(d.hist.rows.map((r) => [r.iso, r.net, r.covers, r.labour, r.food, r.earned])).toEqual([
      ['2026-11-16', 7000, 350, 2100, null, null],
      ['2026-11-23', 8400, 350, 2100, null, null],
    ]);
    expect(d.hist.rows.every((r) => r.own && r.byHand && r.days === 7)).toBe(true);
    expect(d.week).toMatchObject({ net: 8400, labour: 2100, food: null, earned: null, covers: 350, foodRate: null, marginPerCover: null });
    expect(d.week.labourRate).toBeCloseTo(2100 / 8400, 10);
    expect(d.hist.rows[1]).toMatchObject({ prime: null, foodRate: null, labourRate: 0.25, check: 24 });
    // Nothing to compare against yet, so nothing is claimed.
    expect(d.hist).toMatchObject({ matchedMean: null, marginMove: null });
    expect(d.candidates).toEqual([]);
    expect(d.menu.menu).toEqual([]);
  });

  it('days only: a week with too few days in is not a week, and a missing week is not a row', () => {
    // Week one has 4 days (below the 5 needed); week of Nov 9 is not entered at all; week of Nov 2 is full.
    const early = ['02', '03', '04', '05', '06', '07', '08'].map((x) => day(`2026-11-${x}`, 900));
    const d = room({ days: [...early, ...WEEK1.slice(0, 4), ...WEEK2] });
    expect(d.hist.rows.map((r) => [r.iso, r.net])).toEqual([['2026-11-02', 6300], ['2026-11-23', 8400]]);
  });

  it('days with no labor entered: labor is unknown, not zero', () => {
    const d = room({ days: DAYS.map(({ labor_cost, ...r }) => r) });
    expect(d.week).toMatchObject({ net: 8400, labour: null, labourRate: null, earned: null });
    expect(d.hist.rows.every((r) => r.labour === null && r.labourRate === null)).toBe(true);
  });

  it('menu only: the week is the menu’s plates at its prices; food is its plate costs; labor is unknown', () => {
    const d = room({ recipes: MENU });
    expect(d.menu).toMatchObject({ gross: 2600, food: 750, units: 150, uncosted: 0 });
    expect(d.menu.cmWeighted).toBeCloseTo((14 * 100 + 9 * 50) / 150, 10);
    expect(d.week.net).toBe(2600);
    expect(d.week.food).toBeCloseTo(750, 8);
    expect(d.week).toMatchObject({ labour: null, earned: null, covers: null, marginPerCover: null });
    expect(d.hist.rows).toEqual([]);
  });

  it('a dish with no plate cost: no margin for it, and no food cost for the menu', () => {
    const d = room({ days: DAYS, recipes: [MENU[0], { dish: 'Soup', category: 'Food', price: 9, units: 40 }] });
    expect(d.menu.uncosted).toBe(1);
    expect(d.menu.food).toBeNull();
    expect(d.menu.menu.find((m) => m.name === 'Soup').cm).toBeNull();
    expect(d.menu.cmWeighted).toBe(14);
    expect(d.week).toMatchObject({ food: null, foodRate: null, earned: null });
    expect(d.hist.rows.every((r) => r.food === null && r.earned === null)).toBe(true);
  });

  it('days and menu: food is each week’s sales at the menu’s own rate, and earned closes', () => {
    const d = room({ days: DAYS, recipes: MENU });
    const food = (net) => Math.round(net * MENU_RATE);
    expect(d.hist.rows.map((r) => [r.net, r.food, r.labour, r.earned])).toEqual([
      [7000, food(7000), 2100, 7000 - food(7000) - 2100],
      [8400, food(8400), 2100, 8400 - food(8400) - 2100],
    ]);
    expect(d.week.net).toBe(8400);
    expect(d.week.food).toBeCloseTo(8400 * MENU_RATE, 8);
    expect(d.week.earned).toBeCloseTo(8400 - 8400 * MENU_RATE - 2100, 8);
    expect(d.week.foodRate).toBeCloseTo(MENU_RATE, 10);
    for (const r of d.hist.rows) expect(r.net - r.food - r.labour).toBe(r.earned);
  });

  it('team only: giveaways are theirs; labor is hours x the rates entered; a person with no rate gets none', () => {
    const d = room({ exceptions: TEAM });
    expect(d.staff.sales).toBe(10000);
    expect(d.staff.types.comps.total).toBe(80);
    expect(d.week.labour).toBe(30 * 18 + 20 * 18);
    const noRate = room({ exceptions: TEAM.map(({ rate, hours, ...p }) => p) });
    expect(noRate.room.staff.every((p) => p.rate === null)).toBe(true);
    expect(noRate.week.labour).toBeNull();
  });

  it('channels only: sales and share are theirs; contribution and the markup are unknown until costs are', () => {
    const d = room({ channels: CHANNELS });
    expect(d.chan.channels.map((c) => [c.k, c.sales, c.orders, c.contrib, c.per100])).toEqual([['dine', 7000, 140, null, null], ['dd', 1400, 35, null, null]]);
    expect(d.chan.total).toBe(8400);
    expect(d.chan.deliveryShare).toBeCloseTo(1400 / 8400, 10);
    expect(d.chan).toMatchObject({ markupHi: null, markupLo: null, deliveryRefunds: 20 });
    expect(d.tokens.markupRange).toBe('no estimate');
  });

  it('invoices and counts: only the lines entered, and a first invoice is not a price rise', () => {
    const d = room({ invoices: INVOICES, counts: COUNTS });
    expect(d.room.invoices).toHaveLength(1);
    expect(d.inv.priceLeg).toBe(0);
    // Used 20 + 40 - 15 = 45 against 40 expected: 5 lb over, 12.5%, at $5.50.
    expect(d.usage.rows).toHaveLength(1);
    expect(d.usage.rows[0]).toMatchObject({ actual: 45, theo: 40, unexplained: 5, dollars: 27.5, flag: true });
  });

  it('areas speak only from what was entered; the rest need data', () => {
    const d = room({ recipes: MENU, counts: COUNTS });
    const by = Object.fromEntries(d.areas.map((a) => [a.id, a]));
    expect(by.inventory.stage).not.toBe('none');
    expect(by.menu.stage).not.toBe('none');
    for (const id of ['purchasing', 'controls', 'labour', 'channels'].filter((x) => by[x])) expect(by[id], id).toMatchObject({ stage: 'none', fig: 'No data yet' });
    // Only the feeds for what was entered are on.
    expect(d.feeds.filter((f) => f.state !== 'off').map((f) => f.name).sort()).toEqual(['Inventory counts', 'Recipe costs']);
  });

  it('nothing is rescaled: entering a bigger menu never changes the team, invoices or weeks entered', () => {
    const small = room({ days: DAYS, exceptions: TEAM, invoices: INVOICES, recipes: MENU });
    const big = room({ days: DAYS, exceptions: TEAM, invoices: INVOICES, recipes: entry(MENU.map((m) => ({ ...m, units: m.units * 10 })), { replace: true }) });
    expect(big.room.scale).toBeUndefined();
    expect(big.room.staff).toEqual(small.room.staff);
    expect(big.room.invoices).toEqual(small.room.invoices);
    expect(big.hist.rows.map((r) => r.net)).toEqual(small.hist.rows.map((r) => r.net));
  });

  it('says whose numbers they are: empty, then the room’s own, never "sample"', () => {
    expect(provenance(room({}), { sample: false })).toMatchObject({ state: 'empty', label: 'No data yet' });
    const p = provenance(room({ days: DAYS, recipes: MENU }), { sample: false });
    expect(p).toMatchObject({ state: 'own', label: 'Your data' });
    expect(p.why).toMatch(/Daily sales and labor/);
    expect(p.why).not.toMatch(/sample/i);
  });

  it('ratio and known: an unknown part makes the whole unknown', () => {
    expect(ratio(null, 5)).toBeNull();
    expect(ratio(0, 5)).toBe(0);
    expect(known(1, 2)).toBe(3);
    expect(known(1, null)).toBeNull();
  });
});

describe('a room on its own data, from Toast exports', () => {
  const s = readToastExports(Object.entries(toastFixture()).map(([name, text]) => ({ name, text })));
  const d = room({ toast: [s] });

  it('derives with no NaN; its weeks are Toast’s weeks, dated and in order', () => {
    expect(notFinite(d)).toEqual([]);
    expect(d.hist.rows.length).toBe(s.toast.history.length);
    expect(d.hist.rows.map((r) => r.iso)).toEqual([...d.hist.rows.map((r) => r.iso)].sort());
    const byAgo = Object.fromEntries(s.toast.history.map((h) => [h.ago, h]));
    const n = d.hist.rows.length;
    d.hist.rows.forEach((r, i) => expect(r.net, r.iso).toBe(byAgo[n - 1 - i]?.net ?? r.net));
    expect(d.hist.rows.at(-1).net).toBe(byAgo[0].net);
    expect(d.hist.rows.every((r) => r.own)).toBe(true);
  });

  it('dishes Toast sold but nobody costed have no plate cost: never the sample’s food rate', () => {
    expect(d.menu.menu.length).toBeGreaterThan(0);
    expect(d.menu.menu.every((m) => m.cost == null && m.cm === null && !m.costEstimated)).toBe(true);
    expect(d.menu.food).toBeNull();
    expect(d.week).toMatchObject({ food: null, foodRate: null, earned: null });
    expect(d.hist.rows.every((r) => r.food === null && r.earned === null)).toBe(true);
  });

  it('then recipe costs for every dish close the weeks', () => {
    const costs = s.rows.recipes.map((r) => ({ dish: r.dish, cost: Math.round(r.price * 30) / 100 }));
    const full = room({ toast: [s], recipes: costs });
    expect(full.menu.uncosted).toBe(0);
    expect(full.week.foodRate).toBeGreaterThan(0.29);
    expect(full.week.foodRate).toBeLessThan(0.31);
    for (const r of full.hist.rows.filter((x) => x.labour != null)) expect(r.earned).toBe(r.net - r.food - r.labour);
  });
});
