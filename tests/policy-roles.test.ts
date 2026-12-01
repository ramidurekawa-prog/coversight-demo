// Being in a room is not enough to change its rules. Limits and alerts, and how
// much each agent may do, belong to owners, admins and GMs; pricing to owners.
// A floor manager can still read the limits they work inside.
import { beforeEach, describe, expect, it } from 'vitest';

import { loadActions, saveAction } from '../server/actions';
import type { Db } from '../server/db/client';
import { users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { freshDb } from './helpers/db';

let db: Db;
let orgId: string;
const as = (role: 'owner' | 'admin' | 'gm' | 'floor', rooms: string[] | null = null) => ({ orgId, userId: 'u1', role, rooms });
const fences = { version: 2, f: { minDinner: 3, minAny: 2, cutBy: '8:30 pm', lockHours: 24, maxPrice: 8, priceGap: 4, maxPar: 20 }, al: { push: true, sms: false, email: true, onePerService: true, quiet: false } };

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'U', email: 'u@x.co' });
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});

describe('who may change policy', () => {
  it('a floor manager in the room cannot change its limits, by any route that saves an action', async () => {
    await expect(saveAction(db, as('floor', ['oakland']), { roomId: 'oakland', key: 'fences', value: fences })).rejects.toMatchObject({ status: 403 });
    await expect(saveAction(db, as('floor', ['oakland']), { roomId: 'oakland', key: 'autonomy', value: { labour: 0 } })).rejects.toMatchObject({ status: 403 });
    expect((await loadActions(db, orgId, ['oakland'], 'u1', 'floor')).oakland?.fences).toBeUndefined();
  });

  it('a GM changes limits in their own room only; the floor manager reads what was set', async () => {
    await saveAction(db, as('gm', ['oakland']), { roomId: 'oakland', key: 'fences', value: fences });
    await expect(saveAction(db, as('gm', ['oakland']), { roomId: 'berkeley', key: 'fences', value: fences })).rejects.toMatchObject({ status: 403 });
    expect((await loadActions(db, orgId, ['oakland'], 'u1', 'floor')).oakland?.fences).toMatchObject({ version: 2 });
  });

  it('pricing is the owner’s alone', async () => {
    const pricing = { perRoomMonthlyCents: 100, feePct: 1 };
    await expect(saveAction(db, as('admin'), { roomId: '', key: 'pricing', value: pricing })).rejects.toMatchObject({ status: 403 });
    await expect(saveAction(db, as('gm', ['oakland']), { roomId: '', key: 'pricing', value: pricing })).rejects.toMatchObject({ status: 403 });
    await saveAction(db, as('owner'), { roomId: '', key: 'pricing', value: pricing });
  });

  it('an unknown key is refused for everyone', async () => {
    await expect(saveAction(db, as('owner'), { roomId: 'oakland', key: 'anything.else', value: {} })).rejects.toThrow(/unknown action/);
  });
});
