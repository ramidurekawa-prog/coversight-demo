// Toast export days kept on the server (server/uploads.ts): a second upload only needs the new week, a synced day
// is never replaced by an uploaded one, and the saved summary is exactly the browser's for the same days.
import { and, desc, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { toastFixture } from './helpers/toast-fixture.js';
import { parseCSV } from '../lib/data/ingest.js';
import { detectToastFile, summarizeToast } from '../lib/data/toast.js';
import { batches, exportDays } from '../lib/data/upload-days.js';
import type { Db } from '../server/db/client';
import { inputs, memberships, orgs, posDays, rooms, users } from '../server/db/schema';
import { setupAccount } from '../server/account';
import { createOwnOrg } from '../server/team';
import { keepExportDays } from '../server/uploads';
import { freshDb } from './helpers/db';

const files = Object.entries(toastFixture({ weeks: 13 }))
  .map(([name, csv]) => { const t = parseCSV(csv); return { kind: detectToastFile(t.headers), name, rows: t.rows }; })
  .filter((x) => x.kind !== 'kitchen') as { kind: string; name: string; rows: Record<string, string>[] }[];
const days = exportDays(files);
const R = 'harbor-grill';

describe('uploaded Toast days are kept', () => {
  let db: Db;
  let orgId: string;
  const as = (role: string) => ({ orgId, userId: 'u1', role, rooms: null }) as never;

  beforeAll(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Maria', email: 'maria@example.com' });
    orgId = (await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] }, { blank: true })).id;
  }, 120_000);

  it('the first 12 weeks, then only the last week: the room ends with all 13, summarized as the browser would', async () => {
    const first = days.slice(0, -7), last = days.slice(-7);
    const b = batches(first);
    for (const [i, x] of b.entries()) await keepExportDays(db, as('owner'), { roomId: R, days: x, final: i === b.length - 1, attempt: `first-${i}-attempt` });
    const second = await keepExportDays(db, as('owner'), { roomId: R, days: last, final: true, attempt: 'second-attempt' });
    expect(second.kept).toBe(7);
    expect(second.saved?.weeks).toBe((summarizeToast(files) as { weeksCovered: number }).weeksCovered);
    const held = await db.select({ day: posDays.day, source: posDays.source }).from(posDays).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, R)));
    expect(held.length).toBe(91);
    expect(new Set(held.map((h) => h.source))).toEqual(new Set(['toast-export']));
    const [saved] = await db.select({ rows: inputs.rows }).from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.kind, 'toast'), eq(inputs.undone, false))).orderBy(desc(inputs.createdAt)).limit(1);
    const browser = summarizeToast(files) as { end: string; weeksCovered: number };
    expect((saved!.rows as { end: string }[])[0]!.end).toBe(browser.end);
  }, 30_000);

  it('a day the Toast sync pulled stays the sync’s', async () => {
    const d = days[10]!;
    await db.update(posDays).set({ source: 'toast-api' }).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, R), eq(posDays.day, d.day)));
    const r = await keepExportDays(db, as('owner'), { roomId: R, days: [d], final: false });
    expect(r).toEqual({ kept: 0, skipped: [d.day] });
  });

  it('a role that does not see names can’t upload, and only columns the summary reads are taken', async () => {
    await expect(keepExportDays(db, as('accountant'), { roomId: R, days: [days[0]], final: false })).rejects.toMatchObject({ status: 403 });
    const bad = { ...days[0]!, orders: [{ 'Order Id': 'o1', 'Customer Email': 'x@example.com' }] };
    await expect(keepExportDays(db, as('owner'), { roomId: R, days: [bad], final: false })).rejects.toThrow();
  });
});

describe('a new account starts on its own restaurant when new groups are their own', () => {
  it('name and seats make one empty restaurant; no seats is asked for, and a retry makes nothing new', async () => {
    const db = await freshDb();
    await db.insert(users).values({ id: 'u2', name: '', email: 'ana@example.com' });
    const was = process.env.OWN_DATA_GROUPS;
    process.env.OWN_DATA_GROUPS = '1';
    try {
      await expect(setupAccount(db, 'u2', false, { name: 'Ana', group: 'Harbor Grill' })).rejects.toThrow(/seats/);
      const a = await setupAccount(db, 'u2', false, { name: 'Ana', group: 'Harbor Grill', seats: 90 });
      expect(a).toMatchObject({ created: true, own: true });
      expect(await setupAccount(db, 'u2', false, { name: 'Ana', group: 'Harbor Grill', seats: 90 })).toEqual({ orgId: a.orgId, created: false });
      const [o] = await db.select().from(orgs).where(eq(orgs.id, a.orgId));
      expect(o).toMatchObject({ name: 'Harbor Grill', sample: false });
      const locs = await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, a.orgId));
      expect(locs.map((l) => l.id).sort()).toEqual(['all', 'harbor-grill']);
      expect(await db.select().from(memberships).where(eq(memberships.userId, 'u2'))).toHaveLength(1);
    } finally { if (was == null) delete process.env.OWN_DATA_GROUPS; else process.env.OWN_DATA_GROUPS = was; }
  }, 120_000);
});

describe('an uploaded export day is kept like a synced one (docs/STORAGE.md)', () => {
  it('keeps the rows as sent and standard rows that replay the same, without figures changing', async () => {
    const { storeExportDay } = await import('../server/storage');
    const { rawPayloads, stdDays } = await import('../server/db/schema');
    const { runRecompute } = await import('../server/recompute');
    const db2 = await freshDb();
    await db2.insert(users).values({ id: 'u9', name: 'Z', email: 'z@example.com' });
    const org = await createOwnOrg(db2, 'u9', { name: 'Harbor', rooms: [{ name: 'Harbor Grill', seats: 80 }] }, { blank: true });
    const [room] = await db2.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, org.id));
    const week = days.slice(-7);
    await keepExportDays(db2, { orgId: org.id, userId: 'u9', role: 'owner', rooms: null } as never, { roomId: room!.id, days: week, final: true, attempt: 'std-attempt' });
    const std = await db2.select({ day: stdDays.day, source: stdDays.source, revision: stdDays.revision }).from(stdDays).where(eq(stdDays.orgId, org.id));
    expect(std.map((r) => r.day).sort()).toEqual(week.map((d) => d.day).sort());
    expect(new Set(std.map((r) => r.source))).toEqual(new Set(['toast']));
    const raw = await db2.select({ source: rawPayloads.source, kind: rawPayloads.kind }).from(rawPayloads).where(eq(rawPayloads.orgId, org.id));
    expect(raw).toHaveLength(week.length);
    expect(raw.every((r) => r.source === 'toast-export' && r.kind === 'day')).toBe(true);
    // The same day again writes nothing new; the weekly replay rebuilds every day the same.
    const again = await storeExportDay(db2, { orgId: org.id, roomId: room!.id, lane: 'toast-export', day: week[0]!.day, rows: week[0]! });
    expect(again).toMatchObject({ changed: false, revision: 1 });
    const replay = await runRecompute(db2, org.id, { roomId: room!.id });
    expect(replay.rooms[room!.id]).toMatchObject({ checked: week.length, same: week.length, differ: [], cannot: [] });
  }, 30_000);
});
