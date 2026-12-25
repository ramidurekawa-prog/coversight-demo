// Contact details Coversight never keeps (docs/PRIVACY.md): a guest's name,
// email, phone, address or card digits, and a staff member's email or phone,
// are dropped before anything is stored, the original payload included, and
// the figures read exactly as they would without them. Plus what leaves a
// group when it is deleted. Every name and number below is invented.
import { gunzipSync } from 'node:zlib';

import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CONTACT_FIELDS, hasContacts, withoutContacts } from '../lib/data/privacy.js';
import { SHARE_TERMS } from '../lib/ai/record.js';
import type { Db } from '../server/db/client';
import { actions, orgs, posDays, rawPayloads, snapshots, stdChecks, stdDays, stdLines, stdPayments, stdShifts, users } from '../server/db/schema';
import { MODELS_KIND, PATTERNS_KIND, forgetPool, sharing } from '../server/network';
import { createSampleOrg } from '../server/org';
import { saveAction } from '../server/actions';
import { syncToast } from '../server/pos-sync';
import { runRecompute } from '../server/recompute';
import { keepRaw } from '../server/storage';
import { deleteOrg } from '../server/team';
import { connectToast } from '../server/toast-conn';
import { freshDb } from './helpers/db';
import { CONTACT_BITS, GUID, fakeToastApi } from './helpers/fake-toast';

describe('withoutContacts', () => {
  it('drops contact fields at any depth, keeps everything else, and is idempotent', () => {
    const order = {
      guid: 'o1', numberOfGuests: 2, deliveryInfo: { address1: '12 Fixture St' },
      checks: [{ amount: 30, tabName: 'Jo', customer: { email: 'a@example.com' }, payments: [{ amount: 30, tipAmount: 5, cardType: 'VISA', last4Digits: '4242' }] }],
      server: { guid: 'e1' },
    };
    const out = withoutContacts(order);
    expect(out).toEqual({ guid: 'o1', numberOfGuests: 2, checks: [{ amount: 30, payments: [{ amount: 30, tipAmount: 5, cardType: 'VISA' }] }], server: { guid: 'e1' } });
    expect(hasContacts(order)).toBe(true);
    expect(hasContacts(out)).toBe(false);
    expect(withoutContacts(out)).toEqual(out);
    expect(order.checks[0]!.customer).toBeTruthy(); // the input is not changed
    // A staff member keeps a name (labor pages show it to the roles allowed); never an email, phone or outside id.
    expect(withoutContacts({ firstName: 'Ana', lastName: 'Ruiz', Email: 'x@example.com', phoneNumber: '1', externalEmployeeId: 'X' })).toEqual({ firstName: 'Ana', lastName: 'Ruiz' });
    // Free text a guest or server typed can hold a phone number; no figure reads it.
    expect(withoutContacts({ amount: 9, specialRequest: 'call Jo 510 555 0123', notes: 'VIP', customerName: 'Jo' })).toEqual({ amount: 9 });
    expect(withoutContacts('Name,Email\nJo,a@example.com')).toBe('Name,Email\nJo,a@example.com'); // a file as sent stays a file
    expect(CONTACT_FIELDS.every((f) => f === f.toLowerCase())).toBe(true);
  });
});

describe('what is stored', () => {
  let db: Db;
  let orgId: string;
  let plainOrg: string;
  const owner = (id: string) => ({ orgId: id, userId: id === orgId ? 'u1' : 'u2', role: 'owner' as const, rooms: null });

  beforeEach(async () => {
    db = await freshDb();
    process.env.CREDENTIALS_KEY = 'k'.repeat(40);
    await db.insert(users).values([{ id: 'u1', name: 'O', email: 'o@example.com' }, { id: 'u2', name: 'P', email: 'p@example.com' }]);
    orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
    plainOrg = (await createSampleOrg(db, { ownerId: 'u2' })).id;
  });
  afterEach(() => { delete process.env.CREDENTIALS_KEY; });

  it('keepRaw never stores a contact field', async () => {
    const r = await keepRaw(db, { orgId, roomId: 'oakland', source: 'toast', kind: 'orders', day: '2026-10-24', body: [{ guid: 'o1', checks: [{ customer: { email: 'guest.lee@example.com' }, amount: 9 }] }] });
    const [row] = await db.select().from(rawPayloads).where(eq(rawPayloads.id, r.id));
    const text = gunzipSync(row!.body).toString('utf8');
    expect(text).not.toContain('guest.lee@example.com');
    expect(JSON.parse(text)).toEqual([{ guid: 'o1', checks: [{ amount: 9 }] }]);
  });

  it('a Toast sync keeps no guest or staff contact detail anywhere, and its figures are the same as without them', async () => {
    const now = new Date('2026-10-26T18:00:00Z');
    const withThem = fakeToastApi({ contacts: true });
    const without = fakeToastApi();
    await connectToast(db, owner(orgId), { host: 'ws-api.toasttab.com', clientId: 'client-abcdef', secret: 'super-secret-value', restaurants: [{ guid: GUID, roomId: 'oakland' }] }, withThem.f);
    await connectToast(db, owner(plainOrg), { host: 'ws-api.toasttab.com', clientId: 'client-abcdef', secret: 'super-secret-value', restaurants: [{ guid: GUID, roomId: 'oakland' }] }, without.f);
    expect(await syncToast(db, orgId, { fetchImpl: withThem.f, now, sleep: async () => {}, maxDays: 3 })).toMatchObject({ ok: true });
    expect(await syncToast(db, plainOrg, { fetchImpl: without.f, now, sleep: async () => {}, maxDays: 3 })).toMatchObject({ ok: true });

    const raws = await db.select().from(rawPayloads).where(eq(rawPayloads.orgId, orgId));
    expect(raws.length).toBeGreaterThan(3);
    const stored = [
      ...raws.map((r) => gunzipSync(r.body).toString('utf8')),
      ...(await Promise.all([stdDays, stdChecks, stdLines, stdPayments, stdShifts, posDays].map((t) => db.select().from(t).where(eq(t.orgId, orgId))))).map((rows) => JSON.stringify(rows)),
    ].join('\n');
    for (const bit of CONTACT_BITS) expect(stored, bit).not.toContain(bit);
    expect(stored).toContain('Ana Ruiz'); // the name the labor pages read is kept

    // The same day with and without contact details reads to the same figures.
    const figures = async (id: string) => (await db.select().from(posDays).where(eq(posDays.orgId, id))).map((d) => ({ day: d.day, items: d.items, orders: d.orders, time: d.time, payments: d.payments })).sort((a, b) => a.day.localeCompare(b.day));
    expect(await figures(orgId)).toEqual(await figures(plainOrg));
    const totals = async (id: string) => (await db.select({ day: stdDays.day, totals: stdDays.totals }).from(stdDays).where(eq(stdDays.orgId, id))).sort((a, b) => a.day.localeCompare(b.day));
    expect(await totals(orgId)).toEqual(await totals(plainOrg));
    // And replays from what was kept to the same rows.
    expect(await runRecompute(db, orgId)).toMatchObject({ differ: 0, cannot: 0 });
  }, 60_000);
});

describe('deleting a group', () => {
  it('takes it out of the network: its rows go, and every model copy that may have learned from it', async () => {
    const db = await freshDb();
    forgetPool();
    await db.insert(users).values([{ id: 'a', name: 'A', email: 'a@example.com' }, { id: 'b', name: 'B', email: 'b@example.com' }]);
    const a = (await createSampleOrg(db, { ownerId: 'a' })).id;
    const b = (await createSampleOrg(db, { ownerId: 'b' })).id;
    await db.update(orgs).set({ sample: false });
    for (const id of [a, b]) {
      await db.insert(actions).values({ orgId: id, roomId: '', key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: '2026-12-01T00:00:00Z' } });
      await db.insert(snapshots).values([{ orgId: id, roomId: '', kind: MODELS_KIND, data: { v: 'models-1' } }, { orgId: id, roomId: 'oakland', kind: PATTERNS_KIND, data: {} }]);
    }
    const [org] = await db.select().from(orgs).where(eq(orgs.id, a));
    await deleteOrg(db, { orgId: a, userId: 'a', role: 'owner', rooms: null }, org!.name);
    expect(await db.select().from(snapshots).where(eq(snapshots.kind, MODELS_KIND))).toHaveLength(0);
    expect(await db.select().from(snapshots).where(eq(snapshots.orgId, a))).toHaveLength(0);
    expect(await db.select().from(snapshots).where(and(eq(snapshots.orgId, b), eq(snapshots.kind, PATTERNS_KIND)))).toHaveLength(1);
  });
});

describe('the owner’s yes', () => {
  it('names the wording it was given to; a yes without it is refused, and a yes to older wording does not count', async () => {
    const db = await freshDb();
    forgetPool();
    await db.insert(users).values([{ id: 'o', name: 'O', email: 'o@example.com' }]);
    const id = (await createSampleOrg(db, { ownerId: 'o' })).id;
    await db.update(orgs).set({ sample: false }).where(eq(orgs.id, id));
    const v = { orgId: id, userId: 'o', role: 'owner' as const, rooms: null };
    await expect(saveAction(db, v, { key: 'network.share', value: { on: true, at: '2026-12-01T00:00:00.000Z' } })).rejects.toThrow(/wording/);
    expect(await sharing(db, id)).toBe(false);
    await db.insert(actions).values({ orgId: id, roomId: '', key: 'network.share', value: { on: true, terms: 'share-terms-0', at: '2026-12-01T00:00:00Z' } });
    expect(await sharing(db, id)).toBe(false);
    await saveAction(db, v, { key: 'network.share', value: { on: true, terms: SHARE_TERMS, at: '2026-12-02T00:00:00.000Z' } });
    expect(await sharing(db, id)).toBe(true);
    await saveAction(db, v, { key: 'network.share', value: { on: false, at: '2026-12-03T00:00:00.000Z' } });
    expect(await sharing(db, id)).toBe(false);
  });
});
