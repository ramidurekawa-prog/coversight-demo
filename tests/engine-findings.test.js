// The engine pass's findings on a real room's own data (lib/data/findings-own.js):
// discounts, waste priced at count-sheet costs, labor share and spend per guest
// over the room's own weeks, delivery refunds, slow dishes and a supplier rise
// joined to the dishes it feeds. Each fires on its own rows, says its numbers
// from them, and never fires on a sample room.
import { describe, expect, test } from 'vitest';
import { buildSeed } from '../lib/data/seed.js';
import { deriveRoom } from '../lib/data/model.js';
import { CHECK_SLIDE_MIN, LABOR_SHARE_MIN, OWN_FINDING_IDS, WIN_BACK } from '../lib/data/findings-own.js';
import { COUNTS, INVOICES, MENU, TEAM, CHANNELS, ownRoom, brokenText, notFinite } from './helpers/own-rooms.js';

const iso = (base, add) => new Date(Date.parse(`${base}T00:00:00Z`) + add * 864e5).toISOString().slice(0, 10);
/** Twelve full weeks from Monday 7 Sep 2026: weeks 1-8 at `a`, weeks 9-12 at `b`. */
const twelveWeeks = (a, b) => Array.from({ length: 84 }, (_, i) => ({ date: iso('2026-09-07', i), sales: 1000, ...(i < 56 ? a : b) }));

const NEW = ['own-disc', 'own-waste', 'own-labor-share', 'own-check', 'own-refunds', 'own-slow', 'own-recost'];
const ids = (d) => d.candidates.filter((c) => OWN_FINDING_IDS.includes(c.id)).map((c) => c.id);
const find = (d, id) => d.candidates.find((c) => c.id === id);

const BIG_MENU = [
  ...MENU,
  ...['Steak', 'Pasta', 'Pizza', 'Tacos', 'Soup', 'Wings', 'Fish', 'Chicken', 'Risotto'].map((dish, i) => ({ dish, category: 'Food', price: 18 + i, cost: 6, units: 80 })),
  { dish: 'Quinoa bowl', category: 'Food', price: 14, cost: 7, units: 3 },
  { dish: 'Liver plate', category: 'Food', price: 15, cost: 8, units: 2 },
  { dish: 'Tofu stir fry', category: 'Food', price: 13, cost: 7, units: 4 },
];

describe('the engine pass finds more in a real room’s own data', () => {
  test('discounts above normal for one person’s sales', () => {
    const team = [...TEAM, ...['Cam', 'Dee', 'Eli', 'Fay'].map((n) => ({ employee: n, role: 'Server', sales: 5000, post_send_voids: 25, comps: 25, discounts: 25, hours: 30, rate: 18 })),
      { employee: 'Gus', role: 'Server', sales: 5000, post_send_voids: 25, comps: 25, discounts: 400, hours: 30, rate: 18 }];
    const d = ownRoom({ exceptions: team });
    const c = find(d, 'own-disc');
    expect(c).toBeTruthy();
    expect(c.value).toBeCloseTo(d.staff.types.disc.excess / 4, 6);
    expect(c.title + c.why).not.toContain('Gus');
    expect(c.draft.body).not.toContain('Gus');
  });

  test('waste priced at the count sheet’s cost, over the days the log spans', () => {
    const waste = [
      { item: 'Ground beef', qty: 3, reason: 'spoiled', date: '2026-11-02' },
      { item: 'Ground beef', qty: 4, reason: 'spoiled', date: '2026-11-10' },
      { item: 'Ground beef', qty: 5, reason: 'dropped', date: '2026-11-20' },
      { item: 'Ground beef', qty: 2, reason: 'spoiled', date: '2026-11-29' },
    ];
    const d = ownRoom({ counts: COUNTS, waste });
    const c = find(d, 'own-waste');
    const perWeek = (14 * 5.5) / (28 / 7);
    expect(c.value).toBeCloseTo(perWeek * WIN_BACK.waste, 6);
    expect(c.why).toMatch(/mostly spoiled/);
    // Undated, or under two weeks, says nothing.
    expect(ids(ownRoom({ counts: COUNTS, waste: waste.map(({ date, ...w }) => w) }))).not.toContain('own-waste');
    expect(ids(ownRoom({ counts: COUNTS, waste: waste.slice(0, 2) }))).not.toContain('own-waste');
  });

  test('labor share creeping up over the room’s own weeks', () => {
    const d = ownRoom({ days: twelveWeeks({ covers: 40, labor_cost: 280 }, { covers: 40, labor_cost: 320 }) });
    const c = find(d, 'own-labor-share');
    expect(c).toBeTruthy();
    expect(c.title).toBe('Bring labor back to 28% of sales');
    expect(c.value).toBeCloseTo((0.32 - 0.28) * 7000, 6);
    expect(c.overlaps).toEqual(['own-trim', 'own-ot-worked']);
    // Under the floor, nothing.
    const flat = ownRoom({ days: twelveWeeks({ covers: 40, labor_cost: 280 }, { covers: 40, labor_cost: 280 + (LABOR_SHARE_MIN * 1000) / 2 }) });
    expect(ids(flat)).not.toContain('own-labor-share');
  });

  test('spend per guest sliding', () => {
    const d = ownRoom({ days: twelveWeeks({ covers: 40, labor_cost: 280 }, { covers: 46, labor_cost: 280 }) });
    const c = find(d, 'own-check');
    const gap = (1000 / 40 - 1000 / 46) * 46 * 7;
    expect(c.value).toBeCloseTo(gap * WIN_BACK.check, 6);
    expect(c.why).toContain('$21.74');
    expect(c.why).toContain('$25.00');
    const steady = ownRoom({ days: twelveWeeks({ covers: 40, labor_cost: 280 }, { covers: 40 * (1 + CHECK_SLIDE_MIN / 2), labor_cost: 280 }) });
    expect(ids(steady)).not.toContain('own-check');
  });

  test('delivery refunds worth disputing come with the dispute drafted', () => {
    const d = ownRoom({ channels: CHANNELS.map((c) => (c.channel === 'DoorDash' ? { ...c, refunds: 70 } : c)) });
    const c = find(d, 'own-refunds');
    expect(c.value).toBeCloseTo(70 * WIN_BACK.refunds, 6);
    expect(c.draft.to).toMatch(/DoorDash/);
    expect(c.draft.body).toContain('$70');
    expect(ids(ownRoom({ channels: CHANNELS }))).not.toContain('own-refunds');
  });

  test('slow dishes, and a supplier rise joined to the dish it feeds', () => {
    const d = ownRoom({ recipes: [...BIG_MENU.filter((m) => m.dish !== 'Burger'), { dish: 'Beef burger', category: 'Food', price: 20, cost: 6, units: 100 }],
      invoices: [...INVOICES, { item: 'Ground beef', unit: 'lb', vendor: 'Metro Meats', unit_price: 6.6, qty: 40 }] });
    const slow = find(d, 'own-slow');
    expect(slow.title).toBe('Take 3 slow dishes off the menu');
    expect(slow.value).toBe(0);
    const re = find(d, 'own-recost');
    expect(re.title).toBe('Re-cost the beef burger now that ground beef is up 20%');
    expect(re.value).toBe(0);
    expect(d.plan.chosen.has('own-slow')).toBe(false);
  });

  test('every new finding reads clean: no broken figure, no NaN', () => {
    const d = ownRoom({ days: twelveWeeks({ covers: 40, labor_cost: 280 }, { covers: 46, labor_cost: 320 }), channels: CHANNELS.map((c) => (c.channel === 'DoorDash' ? { ...c, refunds: 70 } : c)), recipes: BIG_MENU });
    const mine = d.candidates.filter((c) => NEW.includes(c.id));
    expect(mine.length).toBeGreaterThanOrEqual(3);
    expect(notFinite(mine)).toEqual([]);
    expect(brokenText(mine.map(({ title, why }) => ({ title, why })))).toEqual([]);
    for (const c of mine) expect(c.claim).toBe('est');
  });

  test('a sample room gets none of them', () => {
    const ds = buildSeed();
    for (const id of Object.keys(ds.rooms)) expect(deriveRoom(ds, id).candidates.filter((c) => NEW.includes(c.id))).toEqual([]);
  });
});

describe('drafted, ready to send', () => {
  test('a supplier rise comes with the email to that supplier, and the plan hands it over as a draft', async () => {
    const { sousMoves } = await import('../lib/ai/moves.js');
    const d = ownRoom({ invoices: [...INVOICES, { item: 'Ground beef', unit: 'lb', vendor: 'Metro Meats', unit_price: 6.6, qty: 40 }] });
    const c = find(d, 'own-vendor');
    expect(c.draft.to).toBe('Metro Meats');
    expect(c.draft.body).toContain('from $5.50 to $6.60 per lb');
    const move = sousMoves(d, { role: 'owner' }).find((m) => m.id === 'do:plan:own-vendor');
    expect(move?.act).toEqual({ kind: 'email', to: 'Metro Meats', subject: c.draft.subject, body: c.draft.body });
  });
});

describe('learning why a fix was set aside', () => {
  test('“Not now” and “Already doing it” are not a no; “Numbers look off” is said apart', async () => {
    const { addSignal, callsFrom, signalStats, signalLessons } = await import('../lib/ai/signals.js');
    let log = [];
    const t0 = Date.parse('2026-12-01T12:00:00Z');
    const tap = (id, act, why, k) => { log = addSignal(log, { id, topic: 'labor', kind: 'cut', act, why, day: '2026-12-01' }, t0 + k * 60e3); };
    tap('a', 'aside', 'later', 1);
    tap('b', 'aside', 'doing', 2);
    tap('c', 'aside', 'numbers', 3);
    tap('d', 'aside', 'numbers', 4);
    tap('e', 'aside', 'cant', 5);
    const calls = Object.fromEntries(callsFrom(log).map((c) => [c.id, c]));
    expect(calls.a.state).toBe('open');
    expect(calls.b.state).toBe('open');
    expect(calls.c).toMatchObject({ state: 'aside', doubted: true });
    expect(calls.e).toMatchObject({ state: 'aside', doubted: false });
    const stats = signalStats(log)['labor:cut'];
    expect(stats).toMatchObject({ aside: 3, doubted: 2, answered: 3 });
    expect(signalLessons(signalStats(log)).find((l) => l.key === 'labor:cut:doubted')?.text).toBe('You set aside 2 labor cuts because the numbers looked off.');
    // A reason is kept only on an aside, and only one of the known reasons.
    expect(addSignal([], { id: 'x', topic: 'labor', kind: 'cut', act: 'approved', why: 'later' }, t0)[0].why).toBeUndefined();
    expect(addSignal([], { id: 'x', topic: 'labor', kind: 'cut', act: 'aside', why: 'because' }, t0)[0].why).toBeUndefined();
  });
});
