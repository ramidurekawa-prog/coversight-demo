// The first-restaurant lane, end to end, on files the way Toast really writes them: its own date format, a few
// checks with no guest count, sales first and recipe costs beside them. The completion audit of 2026-12-22 found
// each of these broken while every test on tidy data passed, so this one is kept untidy on purpose.
import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { parseCSV } from '../lib/data/ingest.js';
import { deriveRoom } from '../lib/data/model.js';
import { avgCheckLimit, limitsFor } from '../lib/data/pilot.js';
import { weeklySeries } from '../lib/data/readers.js';
import { parseToastDate, stampMin } from '../lib/data/stamp.js';
import { seriesFromOrders } from '../lib/data/forecast/series.js';
import { coversBySlot } from '../lib/data/live.js';
import { BATCH_DAYS, exportDays } from '../lib/data/upload-days.js';
import { cancelsUnknown } from '../lib/data/page/controls.js';
import { buildOwnQueue } from '../lib/data/queue.js';
import { periodPnl, pnlCsv } from '../lib/data/periods.js';
import { shadowHold, shadowMonth } from '../lib/data/billing.js';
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

type Row = Record<string, string>;
const START = Date.UTC(2026, 10, 23, 4); // the change: giveaways stop from here on
const files = () => {
  const f = toastFixture({ weeks: 22, end: Date.UTC(2026, 11, 21) }) as Record<string, string>;
  const rows = (re: RegExp) => parseCSV(f[Object.keys(f).find((k) => re.test(k))!]!).rows as Row[];
  // About one check in a hundred is rung with no guest count, as at a real full-service room.
  const orders = rows(/OrderDetails/).map((o, i) => (i % 101 === 0 ? { ...o, '# of Guests': '' } : o));
  const items = rows(/ItemSelection/).filter((r) => !(r['Void?'] === 'true' && parseToastDate(r['Order Date'])! >= START));
  return { orders, items, time: rows(/TimeEntries/) };
};

describe('a real-format Toast upload, start to finish', () => {
  let db: Db, orgId: string, roomId: string, v: never;
  const set = files();
  const days = (kinds: ('orders' | 'items' | 'time')[]) => exportDays(kinds.map((kind) => ({ kind, name: kind, rows: set[kind] })) as never) as { day: string; orders: Row[] }[];
  const put = async (ds: { day: string }[]) => {
    for (let i = 0; i < ds.length; i += BATCH_DAYS) await keepExportDays(db, v, { roomId, days: ds.slice(i, i + BATCH_DAYS), final: i + BATCH_DAYS >= ds.length, attempt: `real-${ds[i]!.day}` });
  };
  const room = async () => (await loadDataset(db, orgId))!.ds.rooms[roomId];

  beforeAll(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Owner', email: 'o@example.com' });
    orgId = (await createOwnOrg(db, 'u1', { name: 'Real File', rooms: [{ name: 'Real Grill', seats: 60 }] }, { blank: true })).id;
    roomId = (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, orgId))).find((r) => r.id !== 'all')!.id;
    v = { orgId, userId: 'u1', role: 'owner', rooms: null } as never;
    await dataSince(db, orgId, '2026-06-01T00:00:00Z', roomId);
    await put(days(['orders', 'items', 'time']).filter((d) => d.day < '2026-11-23'));
  }, 120_000);

  it('recipe costs load right after the sales, with nothing to confirm', async () => {
    const rows = DISHES.map((d) => ({ dish: d.name, category: 'Food', price: d.price, cost: d.price * 0.3, units: 50 }));
    await expect(commitChecked(db, v, { roomId, kind: 'recipes', rows, attempt: 'recipes-1' } as never)).resolves.toMatchObject({ unchanged: false });
    // A cost a person did enter is still theirs: replacing most of them asks first.
    await expect(commitChecked(db, v, { roomId, kind: 'recipes', rows: rows.map((r) => ({ ...r, cost: r.cost + 1 })), attempt: 'recipes-2' } as never)).rejects.toThrow(/Needs your confirmation/);
  });

  it('every weekly reading a test uses says how many days are behind it, and a few blank guest counts cost no week', async () => {
    const r = await room();
    for (const m of ['idleServerHours', 'exceptionDollars', 'menuMargin', 'otMinutes']) {
      const s = weeklySeries(r, m, { own: true });
      expect(s.length, m).toBeGreaterThan(2);
      expect(s.at(-1), m).toMatchObject({ services: 7 });
    }
    expect(r.history.filter((h: { coversMissing?: number }) => h.coversMissing).length).toBeGreaterThan(5);
    const weeks = r.history.filter((h: { own?: boolean }) => h.own).length;
    expect(weeklySeries(r, 'avgCheck', { own: true })).toHaveLength(weeks);
    expect(weeklySeries(r, 'covers', { own: true })).toHaveLength(weeks);
  });

  it('a giveaways test that worked verifies on it', async () => {
    const w = await startWindow(db, v, { roomId, lever: 'void_comp' } as never);
    expect((w.guard as { avgDropPct?: number }).avgDropPct).toBeGreaterThanOrEqual(5);
    await put(days(['orders', 'items', 'time']).filter((d) => d.day >= '2026-11-23'));
    const now = new Date('2026-12-21T12:00:00Z');
    await runProofLoop(db, orgId, now);
    const [done] = await listWindows(db, orgId, null, now);
    expect(done).toMatchObject({ status: 'verified', method: 'guest_adjusted' });
    expect(done!.bookedCents).toBeGreaterThan(0);
  }, 120_000);

  it('the forecast reads the hour off Toast’s own dates', () => {
    const some = days(['orders']).slice(0, 14);
    expect(some[0]!.orders[0]!.Opened).toMatch(/\d\/\d+\/\d+ \d+:\d\d [AP]M/);
    const iso = some.map((d) => ({ ...d, orders: d.orders.map((o) => ({ ...o, Opened: new Date(parseToastDate(o.Opened)!).toISOString().slice(0, 19).replace('T', ' ') })) }));
    const a = seriesFromOrders(some as never)!, b = seriesFromOrders(iso as never)!;
    expect(a.hours.length).toBeGreaterThan(0);
    expect(a.hours).toEqual(b.hours);
    expect(coversBySlot(some[0]!.orders)).toEqual(coversBySlot(iso[0]!.orders));
  });

  it('what the files don’t hold is unknown, never zero, good or profit', async () => {
    const r = await room();
    const bare = { ...r, menu: [], fromToast: { ...r.fromToast, files: ['orders', 'time'] }, staff: r.staff.map((p: object) => ({ ...p, postVoid: 0 })) };
    expect(cancelsUnknown(bare)).toBe(true);
    expect(cancelsUnknown(r)).toBe(false);
    const weeks = [{ iso: '2026-11-02', label: 'a', net: 100, food: null, labour: 30, earned: null, covers: 5 }, { iso: '2026-11-09', label: 'b', net: 100, food: 30, labour: 30, earned: 40, covers: 5 }];
    const [p] = periodPnl(weeks as never);
    expect(p).toMatchObject({ net: 200, food: null, earned: null, prime: null, labour: 60, labourRate: 0.3 });
    expect(pnlCsv([p] as never)).not.toMatch(/NaN|null/);
  });

  it('no test is offered while the free month refuses one', async () => {
    const ds = (await loadDataset(db, orgId))!.ds;
    const d = deriveRoom(ds, roomId);
    const on = buildOwnQueue(d, { today: '2026-12-22', dataEnd: '2026-12-20' }), off = buildOwnQueue(d, { today: '2026-12-22', dataEnd: '2026-12-20', noTests: true });
    expect(off).toEqual(on.filter((c: { start?: string }) => !c.start));
    expect(shadowHold(shadowMonth(100, 110))).toMatch(/free shadow month runs until/);
    expect(shadowHold(shadowMonth(100, 130))).toBeNull();
    expect(shadowHold(null)).toBeNull();
  });
});

describe('the average-check limit', () => {
  const s = (xs: number[]) => xs.map((value, i) => ({ weekEnd: `2026-${String(1 + Math.floor(i / 4)).padStart(2, '0')}-${String(1 + (i % 4) * 7).padStart(2, '0')}`, value }));
  it('is 5% for a steady room or a short history, wider for one that swings, and capped', () => {
    expect(avgCheckLimit(s([50, 50.2, 49.9, 50, 50.1, 50, 49.8, 50, 50.2, 50, 50.1, 50]), '2026-12-31')).toBe(5);
    expect(avgCheckLimit(s([50, 70, 50, 70, 50]), '2026-12-31')).toBe(5);
    const swings = avgCheckLimit(s([55, 54.2, 59, 57, 51.5, 53.2, 55.4, 58, 54.8, 53.2, 51.1, 52.1, 51.5]), '2026-12-31');
    expect(swings).toBeGreaterThan(5);
    expect(avgCheckLimit(s([50, 80, 45, 90, 50, 85, 40, 90, 50, 80, 45, 90]), '2026-12-31')).toBe(12);
  });
  it('reads nothing after the start, and a test from before it keeps 5%', () => {
    const calm = [50, 50, 50, 50, 50, 50, 50, 50, 50, 50];
    expect(avgCheckLimit(s([...calm, 80, 30, 90]), s(calm).at(-1)!.weekEnd)).toBe(5);
    expect(limitsFor({}).avgCheck.maxDropPct).toBe(5);
    expect(limitsFor({ avgDropPct: 8.4 }).avgCheck.maxDropPct).toBe(8.4);
  });
  it('the clock is read off both stored forms, and off neither when there is none', () => {
    expect(stampMin('12/20/26 7:11 PM')).toBe(19 * 60 + 11);
    expect(stampMin('2026-12-20 19:11:00')).toBe(19 * 60 + 11);
    expect(stampMin('12/20/26')).toBeNull();
    expect(stampMin('')).toBeNull();
  });
});
