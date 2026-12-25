// The three tests read against a frozen basket: a supplier price, delivery prices and a quiet stretch. Each is run
// with the change made, with nothing changed, and with the trick that would fool a careless version of it.
import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { parseCSV } from '../lib/data/ingest.js';
import { measureEffect } from '../lib/data/pilot.js';
import { plateCosts, baselineOf, controlDeltaAt, controlSeries, dueCheckpoints, testBasket, weeklySeries } from '../lib/data/readers.js';
import { parseToastDate } from '../lib/data/stamp.js';
import { supplierItems } from '../lib/data/supplier-test.js';
import { testGap } from '../lib/data/testable.js';
import { BATCH_DAYS, exportDays } from '../lib/data/upload-days.js';
import type { Db } from '../server/db/client';
import { rooms, users } from '../server/db/schema';
import { loadDataset } from '../server/dataset';
import { commitChecked } from '../server/page/inputs';
import { listWindows, runProofLoop, startWindow } from '../server/proof';
import { createOwnOrg } from '../server/team';
import { keepExportDays } from '../server/uploads';
import { dataSince } from './helpers/billing';
import { freshDb } from './helpers/db';
import { DISHES, toastFixture } from './helpers/toast-fixture.js';

const day = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const START = '2026-11-01';
type Room = never;
/** A 28-day test read by hand: freeze at START, read four weeks after it. */
function run(at: (end: string) => object, metric: string, dish?: string) {
  const before = at(START) as Room, after = at(day(START, 28)) as Room;
  const o = { dish, own: true };
  const basket = testBasket(before, metric, o);
  const baseline = baselineOf(weeklySeries(before, metric, { ...o, basket }), START)!;
  const controlBase = baselineOf(controlSeries(before, metric, { ...o, basket }), START);
  const control = controlSeries(after, metric, { ...o, basket });
  const cps = dueCheckpoints(weeklySeries(after, metric, { ...o, basket }), START);
  const up = metric !== 'supplierCost';
  return { baseline, cps, ...measureEffect({ baselineValue: baseline, targetDirection: up ? 'up' : 'down', centsPerUnitWeek: 100, comparison: 'matched', checkpoints: cps.map((c) => ({ observedValue: c.observed, controlDelta: controlDeltaAt(control, c.weekEnd, baseline, controlBase as number) })) }) };
}

describe('a supplier price', () => {
  // Nine items from two suppliers, delivered weekly for 8 weeks; `price` says what an item costs on a date.
  const ITEMS: [string, string, number, number][] = [['Chicken breast', 'Hollis', 4, 100], ['Ground beef', 'Hollis', 5, 60], ['Pork loin', 'Hollis', 4.5, 40], ['Romaine', 'Valley', 30, 6], ['Tomatoes', 'Valley', 25, 5], ['Lemons', 'Valley', 40, 2], ['Butter', 'Valley', 3, 50]];
  const room = (price: (item: string, date: string, base: number) => number) => (end: string) => ({
    ownBase: true, fromToast: { end }, history: [], levers: {}, leversOwn: [], deliveriesOwn: true,
    deliveries: Array.from({ length: 12 }, (_, w) => day('2026-09-10', 7 * w)).filter((d) => d <= end).flatMap((date, w) => ITEMS.map(([item, vendor, base, qty]) => ({ date, invoice: `${vendor}-${w}`, vendor, item, unit: 'lb', billed: qty, received: qty, price: price(item, date, base) }))),
  });
  it('is proven at the usual amount when the invoices show it', () => {
    const r = run(room((i, d, b) => (i === 'Chicken breast' && d > START ? b * 0.85 : b)), 'supplierCost', 'Chicken breast');
    expect(r).toMatchObject({ baseline: 400, method: 'diff_in_diff', n: 4, bookableWeeklyCents: 6000 });
    expect(r.cps.every((c) => (c.services ?? 0) >= 1)).toBe(true);
  });
  it('nothing changed proves nothing', () => {
    expect(run(room((_i, _d, b) => b), 'supplierCost', 'Chicken breast').bookableWeeklyCents).toBe(0);
  });
  it('a discount paid for by the supplier’s other items is taken back off', () => {
    const r = run(room((i, d, b) => (d <= START ? b : i === 'Chicken breast' ? b * 0.85 : i === 'Ground beef' ? b * 1.2 : b)), 'supplierCost', 'Chicken breast');
    expect(r.bookableWeeklyCents).toBe(0); // $60 saved on chicken, $60 more on beef
  });
  it('a market that fell everywhere is not the supplier’s discount, and one that rose is never credited', () => {
    const fell = run(room((_i, d, b) => (d > START ? b * 0.85 : b)), 'supplierCost', 'Chicken breast');
    expect(fell.bookableWeeklyCents).toBe(0);
    const rose = run(room((i, d, b) => (d > START && i !== 'Chicken breast' ? b * 1.2 : b)), 'supplierCost', 'Chicken breast');
    expect(rose.bookableWeeklyCents).toBe(0);
  });
  it('a week with no invoice is no reading, and an item bought every other week keeps its price', () => {
    const gone = (end: string) => { const r = room((_i, _d, b) => b)(end); return { ...r, deliveries: r.deliveries.filter((x) => x.date <= day(START, 14)) }; };
    expect(run(gone, 'supplierCost', 'Chicken breast').cps).toHaveLength(2);
    const alternate = (end: string) => { const r = room((_i, _d, b) => b)(end); return { ...r, deliveries: r.deliveries.filter((x) => x.item !== 'Butter' || Number(x.invoice.split('-')[1]) % 2 === 0) }; };
    expect(run(alternate, 'supplierCost', 'Butter').cps).toHaveLength(4);
  });
  it('a price in another unit is another item, and several items are read together', () => {
    const cases = (end: string) => { const r = room((_i, _d, b) => b)(end); return { ...r, deliveries: r.deliveries.map((x) => (x.item === 'Chicken breast' && x.date > START ? { ...x, unit: 'case', price: 1 } : x)) }; };
    expect(run(cases, 'supplierCost', 'Chicken breast').cps.length).toBeLessThan(4);
    const both = run(room((i, d, b) => (d > START && (i === 'Chicken breast' || i === 'Pork loin') ? b * 0.9 : b)), 'supplierCost', 'Chicken breast; Pork loin');
    expect(both).toMatchObject({ baseline: 580, bookableWeeklyCents: 5800 });
  });
  it('is offered by what each item costs, and says what is missing', () => {
    const r = room((_i, _d, b) => b)(START) as Room;
    expect(supplierItems(r, START, { own: true })[0]).toMatchObject({ item: 'Chicken breast', weekly: 400, compared: true });
    expect(testGap({ lever: 'supplier', dish: 'Chicken breast' }, r, { own: true })).toBeNull();
    expect(testGap({ lever: 'supplier', dish: 'Veal' }, r, { own: true })).toMatch(/two weeks of deliveries/);
  });
});

describe('delivery prices', () => {
  const room = (week: (after: boolean) => { orders?: number; each?: number; dine?: number }) => (end: string) => ({
    ownBase: true, fromToast: { end }, history: [], leversOwn: ['channelWeeks'], menu: [{ name: 'Burger', price: 20, cost: 6, units: 100 }],
    channels: [{ name: 'DoorDash', fee: 0.25, feeEntered: true, perOrderFee: 0 }, { name: 'Dine-in', fee: 0.03 }],
    levers: { channelWeeks: Array.from({ length: 8 }, (_, ago) => { const { orders = 50, each = 40, dine = 60 } = week(day(end, -7 * ago) > START); return [{ ago, channel: 'DoorDash', net: orders * each, orders, plates: orders * 2, dishes: [['Burger', orders * 2]] }, { ago, channel: 'Dine-in', net: 300 * dine, orders: 300 }]; }).flat() },
  });
  it('a 10% rise is proven after the app’s cut, with food at its old cost', () => {
    const r = run(room((a) => (a ? { each: 44 } : {})), 'deliveryKept');
    expect(r).toMatchObject({ baseline: 900, bookableWeeklyCents: 15000 }); // 50 orders x $4 x 75%
  });
  it('more orders earn it nothing, lost orders cost it in full, and everyone spending more is taken out', () => {
    expect(run(room((a) => (a ? { orders: 80 } : {})), 'deliveryKept').bookableWeeklyCents).toBe(0);
    expect(run(room((a) => (a ? { each: 44, orders: 40 } : {})), 'deliveryKept').bookableWeeklyCents).toBe(0);
    expect(run(room((a) => (a ? { each: 44, dine: 72 } : {})), 'deliveryKept').bookableWeeklyCents).toBe(0);
  });
  it('waits for the app’s fee and the food costs, never assuming either', () => {
    const r = room(() => ({}))(START);
    expect(testGap({ lever: 'delivery' }, { ...r, channels: [{ name: 'DoorDash', fee: 0.25 }] }, { own: true })).toMatch(/what DoorDash charges you/);
    expect(testGap({ lever: 'delivery' }, { ...r, menu: [] }, { own: true })).toMatch(/food cost/);
    expect(testGap({ lever: 'delivery' }, r, { own: true })).toBeNull();
  });
});

describe('chosen hours: an offer or faster tables', () => {
  // Every day 3 pm to 8 pm, five parties an hour of two at $30 each; Tuesday 3 to 4 pm sits one.
  const room = (more: (d: string, dow: number, hour: number) => number) => (end: string) => ({
    ownBase: true, fromToast: { end }, history: [], leversOwn: ['seatings'], menu: [{ name: 'Burger', price: 20, cost: 5, units: 100 }],
    levers: { seatings: { tables: ['1'], rows: Array.from({ length: 28 }, (_, k) => day(end, -k)).flatMap((d) => { const dow = new Date(`${d}T00:00:00Z`).getUTCDay(); return [15, 16, 17, 18, 19].flatMap((h) => Array.from({ length: Math.max(0, (dow === 2 && h < 17 ? 1 : 5) + more(d, dow, h)) }, () => [d, h * 60 + 5, 60, 2, 60, 0])); }) } },
  });
  const quiet = (d: string, dow: number, h: number) => d > START && dow === 2 && h < 17;
  it('new guests in it are proven after their food', () => {
    expect(run(room((d, w, h) => (quiet(d, w, h) ? 3 : 0)), 'hoursKept', 'Tue 15-16')).toMatchObject({ baseline: 90, bookableWeeklyCents: 27000 });
  });
  it('guests who only moved from dinner, or a busier month everywhere, are not', () => {
    expect(run(room((d, w, h) => (quiet(d, w, h) ? 3 : d > START && w === 2 ? -2 : 0)), 'hoursKept', 'Tue 15-16').bookableWeeklyCents).toBe(0);
    expect(run(room((d, w, h) => (quiet(d, w, h) ? 1 : d > START && h < 17 ? 5 : 0)), 'hoursKept', 'Tue 15-16').bookableWeeklyCents).toBe(0);
  });
});

describe('through the whole product, on Toast’s own files', () => {
  let db: Db, orgId: string, roomId: string, v: never;
  type Row = Record<string, string>;
  const NOW = new Date('2026-12-21T12:00:00Z'), CHANGE = Date.UTC(2026, 10, 23, 4);
  const f = toastFixture({ weeks: 16, end: Date.UTC(2026, 11, 21) }) as Record<string, string>;
  const rows = (re: RegExp) => parseCSV(f[Object.keys(f).find((k) => re.test(k))!]!).rows as Row[];
  const dash = (x?: string) => (x === 'Take Out' ? 'DoorDash - Delivery' : x!);
  const up = (r: Row, k: string) => (/DoorDash/.test(r['Dining Option']!) && parseToastDate(r['Order Date'])! >= CHANGE ? `$${(Number(r[k]!.slice(1)) * 1.25).toFixed(2)}` : r[k]!);
  const set = {
    orders: rows(/OrderDetails/).map((o) => ({ ...o, 'Dining Options': dash(o['Dining Options']) })),
    items: rows(/ItemSelection/).map((r) => ({ ...r, 'Dining Option': dash(r['Dining Option']) }) as Row).map((r) => ({ ...r, 'Net Price': up(r, 'Net Price'), 'Gross Price': up(r, 'Gross Price') })),
    time: rows(/TimeEntries/),
  };
  const days = exportDays((['orders', 'items', 'time'] as const).map((kind) => ({ kind, name: kind, rows: set[kind] })) as never) as { day: string }[];
  const put = async (ds: { day: string }[]) => { for (let i = 0; i < ds.length; i += BATCH_DAYS) await keepExportDays(db, v, { roomId, days: ds.slice(i, i + BATCH_DAYS), final: i + BATCH_DAYS >= ds.length, attempt: `np-${ds[i]!.day}` }); };
  const save = (kind: string, rs: object[], attempt: string) => commitChecked(db, v, { roomId, kind, rows: rs, attempt, confirm: true } as never);
  const bills = (from: string, to: string) => {
    const out: object[] = [];
    for (let d = '2026-09-10', n = 0; d <= to; d = day(d, 7), n++) if (d >= from) for (const [item, vendor, price, qty] of [['Chicken breast', 'Hollis', 4, 100], ['Romaine', 'Valley', 30, 6], ['Tomatoes', 'Valley', 25, 5], ['Lemons', 'Valley', 40, 2]] as const) out.push({ date: d, invoice: `${vendor}-${n}`, vendor, item, unit: 'lb', billed: qty, received: qty, unit_price: item === 'Chicken breast' && d >= '2026-11-23' ? 3.4 : price });
    return out;
  };
  beforeAll(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Owner', email: 'o@example.com' });
    orgId = (await createOwnOrg(db, 'u1', { name: 'New Proofs', rooms: [{ name: 'Proof Grill', seats: 60 }] }, { blank: true })).id;
    roomId = (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, orgId))).find((r) => r.id !== 'all')!.id;
    v = { orgId, userId: 'u1', role: 'owner', rooms: null } as never;
    await dataSince(db, orgId, '2026-06-01T00:00:00Z', roomId);
    await put(days.filter((d) => d.day < '2026-11-23'));
  }, 120_000);

  it('refuses each test until its data is there, in words that say what to add', async () => {
    await expect(startWindow(db, v, { roomId, lever: 'supplier' } as never)).rejects.toThrow(/Pick the item/);
    await expect(startWindow(db, v, { roomId, lever: 'supplier', dish: 'Chicken breast' } as never)).rejects.toThrow(/invoices with their dates/);
    await expect(startWindow(db, v, { roomId, lever: 'delivery' } as never)).rejects.toThrow(/what DoorDash charges you/);
    await expect(startWindow(db, v, { roomId, lever: 'hours', dish: 'soon' } as never)).rejects.toThrow(/hours it is about/);
  });

  it('proves both, and books the cautious end', async () => {
    await save('recipes', DISHES.map((d) => ({ dish: d.name, category: 'Food', price: d.price, cost: d.price * 0.3, units: 50 })), 'np-recipes');
    await save('channels', [{ channel: 'DoorDash', sales: 1500, orders: 25, refunds: 0, fee_pct: 25 }], 'np-channels');
    await save('deliveries', bills('2026-09-10', '2026-11-22'), 'np-bills-1');
    const supplier = await startWindow(db, v, { roomId, lever: 'supplier', dish: 'Chicken breast' } as never);
    expect(supplier).toMatchObject({ dish: 'Chicken breast', baseline: 400, title: 'Supplier price: Chicken breast' });
    await startWindow(db, v, { roomId, lever: 'delivery' } as never);
    await put(days.filter((d) => d.day >= '2026-11-23'));
    await save('deliveries', bills('2026-11-23', '2026-12-20'), 'np-bills-2');
    await runProofLoop(db, orgId, NOW);
    const ws = await listWindows(db, orgId, null, NOW, { basket: true });
    // The frozen basket holds supplier prices and app fees: only a caller that asks (the agents' store) gets it, never a page.
    expect((await listWindows(db, orgId, null, NOW)).some((w) => 'basket' in (w.guard as object))).toBe(false);
    expect(ws.find((w) => w.lever === 'supplier')).toMatchObject({ status: 'verified', method: 'diff_in_diff', bookedCents: 6000 });
    const del = ws.find((w) => w.lever === 'delivery')!;
    expect(del).toMatchObject({ status: 'verified', method: 'diff_in_diff' });
    expect(del.bookedCents).toBeGreaterThan(0);
    expect(del.bookedCents!).toBeLessThan(del.pointCents!);
    // What it froze stays frozen: a fee entered later changes the page, never the test.
    await save('channels', [{ channel: 'DoorDash', sales: 1500, orders: 25, refunds: 0, fee_pct: 5 }], 'np-channels-2');
    const r = (await loadDataset(db, orgId))!.ds.rooms[roomId];
    const g = del.guard as { basket: { apps: { fee: number }[] } };
    expect(g.basket.apps[0]!.fee).toBe(0.25);
    expect(weeklySeries(r, 'deliveryKept', { own: true, basket: g.basket }).at(-1)!.value).toBe(del.checkpoints.at(-1)!.observed);
  }, 120_000);
});

describe('a price test is read at the plate costs its baseline was read at', () => {
  const ph = Array.from({ length: 6 }, () => ({ price: 10, units: 20 }));
  const room = (menu: object[]) => ({ ownBase: true, fromToast: { end: '2026-12-20' }, history: [], leversOwn: ['priceHistory'], menu, levers: { priceHistory: { a: ph, b: ph, c: ph } } });
  const last = (r: object, metric: string, o: object = {}) => weeklySeries(r as never, metric, { own: true, ...o }).at(-1)?.value;
  const before = room([{ key: 'a', cost: 4 }, { key: 'b', cost: 3 }, { key: 'c', cost: null }]);
  const later = room([{ key: 'a', cost: 1 }, { key: 'b', cost: 3 }, { key: 'c', cost: 2 }]);
  const costs = plateCosts(before);
  it('a recipe cost corrected while it runs never reads as money the price made', () => {
    expect(last(before, 'dishMargin', { dish: 'a' })).toBe(120);
    expect(last(later, 'dishMargin', { dish: 'a', costs })).toBe(120);
    expect(last(later, 'menuMargin', { costs })).toBe(last(before, 'menuMargin'));
    expect(controlSeries(later as never, 'dishMargin', { dish: 'a', own: true, costs }).at(-1)!.value).toBe(140);
  });
  it('a dish nobody costed has no margin: never its whole price', () => {
    expect(last(before, 'dishMargin', { dish: 'c' })).toBeUndefined();
    expect(last(before, 'menuMargin')).toBe(260);
  });
});
