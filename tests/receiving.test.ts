// Deliveries on the server: rows add up across saves, and credit marks are checked before they are kept.
import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../server/db/client';
import { users } from '../server/db/schema';
import { createSampleOrg, loadBase, loadInputs } from '../server/org';
import { commitChecked } from '../server/page/inputs';
import { saveAction } from '../server/actions';
import { applyInputs } from '../lib/data/apply.js';
import { deriveRoom } from '../lib/data/model.js';
import { creditBook } from '../lib/data/receiving.js';
import { freshDb } from './helpers/db';

let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
const today = new Date().toISOString().slice(0, 10);
const row = (o: Record<string, unknown> = {}) => ({ date: today, invoice: 'A-1', vendor: 'Hollis Meats', item: 'Pork chop', unit: 'lb', billed: 20, received: 18.5, unit_price: 6.1, ...o });

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Maria', email: 'm@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});

async function room() {
  const loaded = await loadBase(db, orgId);
  const { inputs: live } = await loadInputs(db, orgId);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return deriveRoom(applyInputs(loaded!.base as any, live as any), 'oakland');
}

describe('deliveries on the server', () => {
  it('two saves keep both deliveries, and a line saved again replaces itself', async () => {
    await commitChecked(db, owner(), { roomId: 'oakland', kind: 'deliveries', rows: [row()] });
    await commitChecked(db, owner(), { roomId: 'oakland', kind: 'deliveries', rows: [row({ invoice: 'B-2', vendor: 'Valley Greens', item: 'Avocados', unit: 'case', billed: 2, received: 1, unit_price: 66 })] });
    let d = await room();
    expect(d.recv.invoices).toHaveLength(2);
    expect(d.recv.owedCents).toBe(915 + 6600);
    await commitChecked(db, owner(), { roomId: 'oakland', kind: 'deliveries', rows: [row({ received: 20 })] });
    d = await room();
    expect(d.recv.lines).toHaveLength(2);
    expect(d.recv.owedCents).toBe(6600);
  });

  it('credit marks are kept when they fit the schema and refused when they do not', async () => {
    await commitChecked(db, owner(), { roomId: 'oakland', kind: 'deliveries', rows: [row()] });
    const d = await room();
    const key = d.recv.short[0].key;
    await saveAction(db, owner(), { roomId: 'oakland', key: 'receiving.credits', value: { [key]: { state: 'received', at: new Date().toISOString(), cents: 900 } } });
    expect(creditBook(d.recv, { [key]: { state: 'received', cents: 900 } }).creditedCents).toBe(900);
    await expect(saveAction(db, owner(), { roomId: 'oakland', key: 'receiving.credits', value: { [key]: { state: 'paid', at: 'x' } } })).rejects.toThrow();
    await expect(saveAction(db, owner(), { roomId: 'oakland', key: 'receiving.credits', value: { [key]: { state: 'received', at: 'x', cents: -5 } } })).rejects.toThrow();
  });
});
