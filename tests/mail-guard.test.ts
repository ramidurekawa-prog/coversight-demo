// Email to an outside address leaves Coversight only for a named owner, admin
// or GM of a real group, under a daily limit. Before this, any signed-in
// visitor (a "try the sample" guest included) could queue mail to any address.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../server/db/client';
import { orgs, outbox, users } from '../server/db/schema';
import { MAIL_DAILY, draftEmail, notify, roomsWithOwnData } from '../server/notify';
import { commitInput, createSampleOrg } from '../server/org';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';

let db: Db;
let sampleId: string;
let realId: string;
const mail = { kind: 'vendor', toAddress: 'rep@vendor.example', subject: 'Credit request', body: 'Please credit the short case.' };

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'owner@example.com' }, { id: 'u2', name: 'Other', email: 'other@example.com' }]);
  sampleId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  realId = (await createSampleOrg(db, { ownerId: 'u2' })).id;
  await db.update(orgs).set({ sample: false }).where(eq(orgs.id, realId));
});

describe('email to an outside address', () => {
  it('is never queued from a sample group, whoever asks', async () => {
    const d = await draftEmail(db, { orgId: sampleId, userId: 'u1', role: 'owner', anonymous: false }, mail);
    expect(d.status).toBe('draft');
    expect(d.error).toMatch(/sample group never sends/);
  });

  it('is never queued for a guest, even in a real group', async () => {
    const d = await draftEmail(db, { orgId: realId, userId: 'u2', role: 'owner', anonymous: true }, mail);
    expect(d.status).toBe('draft');
  });

  it('is a draft for a floor manager and for a caller with no role', async () => {
    expect((await draftEmail(db, { orgId: realId, userId: 'u2', role: 'floor', anonymous: false }, mail)).status).toBe('draft');
    expect((await draftEmail(db, { orgId: realId, userId: 'u2' }, mail)).status).toBe('draft');
  });

  it('is queued for an owner, admin or GM of a real group', async () => {
    for (const role of ['owner', 'admin', 'gm'] as const) {
      const d = await draftEmail(db, { orgId: realId, userId: 'u2', role, anonymous: false }, mail);
      expect(d.status).toBe('queued');
      expect(d.error).toBeNull();
    }
  });

  it('stops at the daily limit, per group, and starts again a day later', async () => {
    const who = { orgId: realId, userId: 'u2', role: 'owner' as const, anonymous: false };
    const now = new Date('2026-11-10T20:00:00Z');
    for (let i = 0; i < MAIL_DAILY; i++) expect((await draftEmail(db, who, mail, now)).status).toBe('queued');
    const over = await draftEmail(db, who, mail, now);
    expect(over.status).toBe('draft');
    expect(over.error).toMatch(/Kept as a draft/);
    expect((await db.select().from(outbox).where(eq(outbox.status, 'queued'))).length).toBe(MAIL_DAILY);
    // The rows above were stamped with the database's clock; two days on they no longer count.
    expect((await draftEmail(db, who, mail, new Date(Date.now() + 2 * 864e5))).status).toBe('queued');
  });

  it('a draft with no address is still just a draft for anyone', async () => {
    const d = await draftEmail(db, { orgId: sampleId, userId: 'u1' }, { kind: 'vendor', subject: 's', body: 'b' });
    expect(d.status).toBe('draft');
    expect(d.error).toBeNull();
  });
});

describe('what Coversight found is only sent about a room\u2019s own data', () => {
  it('holds findings for a real group\u2019s room until it has data of its own, and lets people\u2019s notes through', async () => {
    const org = await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }, { name: 'Pier Nine', seats: 60 }] });
    const [grill, pier] = ['harbor-grill', 'pier-nine'];
    expect([...(await roomsWithOwnData(db, org.id))!]).toEqual([]);
    for (const kind of ['sous.noticed', 'trends.signal', 'week', 'portfolio.issue', 'agent.margin']) {
      expect(await notify(db, { orgId: org.id, roomId: grill, kind, title: 'Salmon is priced low' }), kind).toBeNull();
    }
    expect(await notify(db, { orgId: org.id, roomId: null, kind: 'portfolio.weekly', title: 'The week across your rooms' })).toBeNull();
    // What a person did is not a finding: it always goes.
    expect(await notify(db, { orgId: org.id, roomId: grill, kind: 'today.assigned', title: 'For you' })).not.toBeNull();
    expect(await notify(db, { orgId: org.id, kind: 'team.joined', title: 'Someone joined' })).not.toBeNull();

    await commitInput(db, { orgId: org.id, userId: 'u1', roomId: grill, kind: 'waste', rows: [{ date: '2026-11-02', item: 'Salmon fillet', qty: 2, unit: 'lb', reason: 'trim' }] });
    expect([...(await roomsWithOwnData(db, org.id))!]).toEqual([grill]);
    expect(await notify(db, { orgId: org.id, roomId: grill, kind: 'sous.noticed', title: 'Salmon is priced low' })).not.toBeNull();
    expect(await notify(db, { orgId: org.id, roomId: pier, kind: 'sous.noticed', title: 'Salmon is priced low' })).toBeNull();
    expect(await notify(db, { orgId: org.id, roomId: null, kind: 'portfolio.weekly', title: 'The week across your rooms' })).not.toBeNull();
  });

  it('changes nothing for a sample group', async () => {
    expect(await roomsWithOwnData(db, sampleId)).toBeNull();
    expect(await notify(db, { orgId: sampleId, roomId: 'oakland', kind: 'sous.noticed', title: 'Salmon is priced low' })).not.toBeNull();
  });
});
