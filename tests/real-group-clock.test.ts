// A real group runs on the real clock and its own data's dates; only the sample keeps its pinned moment
// (Tuesday, Oct 27, 2026). Covercast for a real room starts on its own today.
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';

import { validate } from '../lib/data/ingest.js';
import { realNow } from '../lib/data/real-now.js';
import { NOW } from '../lib/data/seed.js';
import { orgs, toastConnections, users } from '../server/db/schema';
import { loadDataset } from '../server/dataset';
import { loadForecast } from '../server/forecast';
import { commitInput, createSampleOrg } from '../server/org';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';

const AT = new Date('2026-12-09T18:00:00Z'); // Wednesday Dec 9, 10 am Pacific
const add = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

describe('real now', () => {
  it('has the sample moment’s shape, from the real clock', () => {
    expect(realNow(new Date('2026-10-28T02:15:00Z'))).toEqual(NOW_SHAPE);
    expect(realNow(AT)).toEqual({ iso: '2026-12-09', time: '10:00 am', week: 'Week of Nov 30 – Dec 6', label: 'Wednesday, December 9, 2026' });
  });
});
const NOW_SHAPE = { iso: NOW.iso, time: NOW.time, week: NOW.week, label: NOW.label };

describe('a real group’s clock', () => {
  it('a blank group is never stamped with the sample’s moment; the sample keeps it', async () => {
    const db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Pat', email: 'p@example.com' });
    const org = await createOwnOrg(db, 'u1', { name: 'Harbor', rooms: [{ name: 'Harbor Grill', seats: 80 }] }, { blank: true });
    const [row] = await db.select({ meta: orgs.meta }).from(orgs).where(eq(orgs.id, org.id));
    expect((row!.meta as { now: { iso: string } }).now.iso).not.toBe(NOW.iso);
    const real = await loadDataset(db, org.id);
    expect((real!.ds as { now: { iso: string } }).now.iso).toBe(realNow(new Date()).iso);
    const sample = await createSampleOrg(db, { ownerId: 'u1' });
    const s = await loadDataset(db, sample.id);
    expect((s!.ds as { now: { iso: string } }).now).toMatchObject({ iso: NOW.iso, time: NOW.time });
  });

  it("a room connected to Toast reads its restaurant's own time zone and closeout hour", async () => {
    const db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Pat', email: 'p@example.com' });
    const org = await createOwnOrg(db, 'u1', { name: 'Harbor', rooms: [{ name: 'Harbor Grill', seats: 80 }] }, { blank: true });
    const before = await loadDataset(db, org.id);
    const roomId = Object.keys((before!.ds as { rooms: Record<string, unknown> }).rooms)[0]!;
    await db.insert(toastConnections).values({ orgId: org.id, host: 'ws-api.toasttab.com', clientId: 'c', secretSealed: 'x', restaurants: [{ guid: 'g1', roomId, name: 'Harbor', tz: 'America/New_York', closeoutHour: 3 }] });
    const after = await loadDataset(db, org.id);
    expect((after!.ds as { rooms: Record<string, { tz?: string; dayStartsAt?: number }> }).rooms[roomId]).toMatchObject({ tz: 'America/New_York', dayStartsAt: 3 });
    // A failing sync reaches the room, so Today, Service, Connections and Sous say so (lib/data/freshness.js).
    await db.update(toastConnections).set({ syncState: 'failing', syncedAt: new Date('2026-12-09T09:00:00Z') }).where(eq(toastConnections.orgId, org.id));
    const failing = await loadDataset(db, org.id);
    expect((failing!.ds as { rooms: Record<string, { toastSync?: unknown }> }).rooms[roomId]!.toastSync).toEqual({ failing: true, at: '2026-12-09T09:00:00.000Z' });
  });

  it('Covercast for a real room with December data starts on its own today', async () => {
    const db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Pat', email: 'p@example.com' });
    const org = await createOwnOrg(db, 'u1', { name: 'Harbor', rooms: [{ name: 'Harbor Grill', seats: 80 }] }, { blank: true });
    const roomId = 'harbor-grill';
    const rows = Array.from({ length: 56 }, (_, i) => ({ date: add('2026-12-08', -i), sales: 4000 + (i % 7) * 300, covers: 120 + (i % 7) * 10, labor_cost: null, labor_hours: null }));
    await commitInput(db, { orgId: org.id, userId: 'u1', roomId, kind: 'days', rows: validate('days', rows).rows });
    const f = await loadForecast(db, { orgId: org.id, userId: 'u1', role: 'owner', rooms: null } as never, roomId, { now: AT, days: 7 }) as { today: string; forecast: { covers: { days: { iso: string; value: number | null }[] } } };
    expect(f.today).toBe('2026-12-09');
    expect(f.forecast.covers.days[0]!.iso).toBe('2026-12-09');
    expect(f.forecast.covers.days[0]!.value).toBeGreaterThan(0);
  });
});
