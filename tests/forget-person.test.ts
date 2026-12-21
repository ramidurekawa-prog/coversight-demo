// A staff member's name is removed everywhere Coversight keeps it (server/forget-person.ts), and nothing a figure
// reads changes: the POS days, the standard rows, the originals and the weekly replay all still agree.
import { gunzipSync } from 'node:zlib';

import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { toastFixture } from './helpers/toast-fixture.js';
import { parseCSV } from '../lib/data/ingest.js';
import { detectToastFile } from '../lib/data/toast.js';
import { exportDays } from '../lib/data/upload-days.js';
import { personRef } from '../lib/data/pos/toast-export.js';
import type { Db } from '../server/db/client';
import { orgs, posDays, rawPayloads, rooms, stdChecks, stdDays, stdShifts, users } from '../server/db/schema';
import { forgetPerson, scrub, standIn } from '../server/forget-person';
import { runRecompute } from '../server/recompute';
import { createOwnOrg } from '../server/team';
import { keepExportDays } from '../server/uploads';
import { freshDb } from './helpers/db';

const files = Object.entries(toastFixture({ weeks: 1 }))
  .map(([name, csv]) => { const t = parseCSV(csv); return { kind: detectToastFile(t.headers), name, rows: t.rows }; })
  .filter((x) => x.kind !== 'kitchen') as { kind: string; name: string; rows: Record<string, string>[] }[];
const week = exportDays(files).slice(-7);
const NAME = 'Ben K.';

describe('removing a staff member’s name', () => {
  let db: Db; let orgId: string; let roomId: string;
  const all = async () => {
    const pos = await db.select({ i: posDays.items, o: posDays.orders, t: posDays.time, p: posDays.payments }).from(posDays).where(eq(posDays.orgId, orgId));
    const std = await db.select({ people: stdDays.people }).from(stdDays).where(eq(stdDays.orgId, orgId));
    const raw = await db.select({ body: rawPayloads.body }).from(rawPayloads).where(eq(rawPayloads.orgId, orgId));
    return JSON.stringify(pos) + JSON.stringify(std) + raw.map((r) => gunzipSync(r.body as Buffer).toString('utf8')).join('');
  };

  beforeAll(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Owner', email: 'o@example.com' });
    orgId = (await createOwnOrg(db, 'u1', { name: 'Harbor', rooms: [{ name: 'Harbor Grill', seats: 80 }] }, { blank: true })).id;
    roomId = (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, orgId))).find((r) => r.id !== 'all')!.id;
    await keepExportDays(db, { orgId, userId: 'u1', role: 'owner', rooms: null } as never, { roomId, days: week, final: true, attempt: 'forget-attempt' });
  }, 120_000);

  it('a stand-in replaces the name in every store, and the replay still reads every day the same', async () => {
    expect(await all()).toContain(NAME);
    const before = await db.select({ day: stdDays.day, sales: stdDays.totals }).from(stdDays).where(eq(stdDays.orgId, orgId));
    const out = await forgetPerson(db, orgId, NAME);
    expect(out.alias).toBe(standIn(orgId, NAME));
    expect(out.posDays).toBeGreaterThan(0);
    expect(out.originals).toBeGreaterThan(0);
    expect(out.standard).toBeGreaterThan(0);
    const after = await all();
    expect(after).not.toContain(NAME);
    expect(after).toContain(out.alias);
    // The reference made from the name is gone from the rows too.
    const refs = [
      ...(await db.select({ r: stdChecks.serverRef }).from(stdChecks).where(eq(stdChecks.orgId, orgId))).map((x) => x.r),
      ...(await db.select({ r: stdShifts.employeeRef }).from(stdShifts).where(eq(stdShifts.orgId, orgId))).map((x) => x.r),
    ];
    expect(refs).not.toContain(personRef(NAME));
    expect(refs).toContain(personRef(out.alias));
    const now = await db.select({ day: stdDays.day, sales: stdDays.totals }).from(stdDays).where(eq(stdDays.orgId, orgId));
    expect(now.sort((a, b) => a.day.localeCompare(b.day))).toEqual(before.sort((a, b) => a.day.localeCompare(b.day)));
    const replay = await runRecompute(db, orgId, { roomId });
    expect(replay.rooms[roomId]).toMatchObject({ checked: week.length, same: week.length, differ: [], cannot: [] });
    // Running it again finds nothing left.
    expect(await forgetPerson(db, orgId, NAME)).toMatchObject({ posDays: 0, standard: 0, originals: 0 });
  }, 60_000);

  it('refuses a sample group and a name too short to be safe', async () => {
    await expect(forgetPerson(db, orgId, 'Al')).rejects.toThrow();
    await db.update(orgs).set({ sample: true }).where(eq(orgs.id, orgId));
    await expect(forgetPerson(db, orgId, 'Ana P.')).rejects.toThrow();
    await db.update(orgs).set({ sample: false }).where(eq(orgs.id, orgId));
  });

  it('scrub changes whole names and person records, never part of a longer word', () => {
    const r = scrub({ a: 'Ben K.', b: 'Ben K. Jr', c: [{ firstName: 'Ben', lastName: 'K.', email: 'b@x.com' }] }, NAME, 'Former staff 0000');
    expect(r.changed).toBe(2);
    expect(r.value).toEqual({ a: 'Former staff 0000', b: 'Ben K. Jr', c: [{ firstName: 'Former staff 0000', lastName: '' }] });
  });
});
