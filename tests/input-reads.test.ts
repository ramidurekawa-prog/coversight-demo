// B9.1: reads are picked in SQL. The current entry per room and kind comes
// from the pointer and a newest-live lookup, not from loading a group's whole
// history; a scoped reader's rooms are filtered in the database. The first
// block holds the new input read to the old one (tests/helpers/load-inputs-reference.ts) on every fixture, so
// no figure can move because of how its inputs were fetched.
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { auditLog, inputHeads, inputs, users } from '../server/db/schema';
import { INPUT_LOG_LIMIT, commitInput, createSampleOrg, currentInput, loadBase, loadInputs, resetInputs, undoInput } from '../server/org';
import { commitChecked, inputHistory, scopedInputs } from '../server/page/inputs';
import { freshDb } from './helpers/db';
import { loadInputsReference } from './helpers/load-inputs-reference';

let db: Db;
let orgId: string;
let otherOrg: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
const gm = (rooms: string[]) => ({ orgId, userId: 'u2', role: 'gm' as const, rooms });
const waste = (qty: number, item = 'Salmon fillet') => ({ item, qty, reason: 'trim', date: '2026-10-20' });
const save = (roomId: string, kind: string, rows: unknown[], o = orgId, opts?: unknown) => commitInput(db, { orgId: o, userId: 'u1', roomId, kind, rows, opts, summary: `${kind} ${rows.length}` });
const SCOPES: (string[] | null)[] = [null, ['oakland'], ['berkeley'], ['oakland', 'berkeley'], ['walnut'], ['no-such-room'], []];

/** The new read equals the old one: every scope, the whole result, and one entry at a time. */
async function sameAsBefore(label: string) {
  for (const o of [orgId, otherOrg]) {
    for (const scope of SCOPES) {
      const now = await loadInputs(db, o, scope);
      const was = await loadInputsReference(db, o, scope);
      expect(now, `${label}, scope ${JSON.stringify(scope)}`).toEqual(was);
    }
    const all = await loadInputsReference(db, o);
    for (const roomId of ['oakland', 'berkeley', 'walnut']) {
      for (const kind of ['waste', 'days', 'counts', 'profile', 'deliveries', 'shifts', 'services']) {
        expect(await currentInput(db, o, roomId, kind), `${label}, ${roomId}/${kind}`).toEqual(all.inputs[roomId]?.[kind] ?? null);
      }
    }
  }
}

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'u1@x.co' }, { id: 'u2', name: 'GM', email: 'u2@x.co' }, { id: 'u9', name: 'Other', email: 'u9@x.co' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  otherOrg = (await createSampleOrg(db, { ownerId: 'u9' })).id; // same room slugs, another tenant
});

describe('the SQL read of inputs equals the old whole-history read', () => {
  it('through saves, undo, a second room, another group, a reset and saves after it', async () => {
    await sameAsBefore('empty');
    const a = await save('oakland', 'waste', [waste(1)]);
    const b = await save('oakland', 'waste', [waste(1), waste(2, 'Romaine hearts')]);
    await save('oakland', 'days', [{ date: '2026-10-20', sales: 5100, covers: null, labor_cost: null, labor_hours: null }], orgId, { note: 'kept' });
    await save('berkeley', 'waste', [waste(3)]);
    await save('berkeley', 'profile', [{ name: 'Berkeley Two', seats: 60, covers: 900 }]);
    await save('oakland', 'waste', [waste(7)], otherOrg);
    await sameAsBefore('several saves');
    expect((await loadInputs(db, orgId)).inputs.oakland!.waste).toMatchObject({ id: b.id, version: 2, n: 2 });

    await undoInput(db, { orgId, userId: 'u1', id: b.id });
    await sameAsBefore('newest undone');
    expect((await loadInputs(db, orgId)).inputs.oakland!.waste).toMatchObject({ id: a.id, version: 3 });

    const c = await save('oakland', 'waste', [waste(4)]);
    await undoInput(db, { orgId, userId: 'u1', id: a.id }); // an older entry undone: the pointer stays on c
    await sameAsBefore('older undone');
    expect((await loadInputs(db, orgId)).inputs.oakland!.waste).toMatchObject({ id: c.id });

    await resetInputs(db, { orgId, userId: 'u1' });
    await sameAsBefore('reset');
    expect((await loadInputs(db, orgId)).inputs).toEqual({});
    expect((await loadInputs(db, otherOrg)).inputs.oakland!.waste).toBeTruthy();

    await save('walnut', 'counts', [{ item: 'Salmon fillet', qty: 4 }]);
    await save('oakland', 'waste', [waste(5)]);
    await sameAsBefore('saves after a reset');
  });

  it('where there is no pointer, a pointer on an undone entry, and a pointer that disagrees with the clock', async () => {
    // Entries from before pointers (and a linked sheet's rows): no input_heads row at all.
    const [old] = await db.insert(inputs).values({ orgId, roomId: 'oakland', kind: 'counts', rows: [{ item: 'x' }], summary: 'old', userId: null, createdAt: new Date('2026-09-01T10:00:00Z') }).returning();
    const [older] = await db.insert(inputs).values({ orgId, roomId: 'oakland', kind: 'counts', rows: [{ item: 'w' }, { item: 'v' }], summary: 'older', userId: null, createdAt: new Date('2026-08-01T10:00:00Z') }).returning();
    await db.insert(inputs).values({ orgId, roomId: 'berkeley', kind: 'counts', rows: [{ item: 'gone' }], summary: 'undone before pointers', userId: null, undone: true });
    await sameAsBefore('no pointer');
    expect((await loadInputs(db, orgId)).inputs.oakland!.counts).toMatchObject({ id: old!.id, version: null });
    expect((await loadInputs(db, orgId)).inputs.berkeley).toBeUndefined();

    // The pointer names an entry that was since marked undone outside the save path: fall back to the newest live one.
    const first = await save('oakland', 'waste', [waste(1)]);
    const second = await save('oakland', 'waste', [waste(2)]);
    await db.update(inputs).set({ undone: true }).where(eq(inputs.id, second.id));
    await sameAsBefore('pointer on an undone entry');
    expect((await loadInputs(db, orgId)).inputs.oakland!.waste).toMatchObject({ id: first.id, version: 2 });

    // The pointer is on an older entry than the newest live row: the pointer wins, whatever the timestamps say.
    await db.insert(inputHeads).values({ orgId, roomId: 'oakland', kind: 'counts', version: 9, inputId: older!.id });
    await sameAsBefore('pointer behind the clock');
    expect((await loadInputs(db, orgId)).inputs.oakland!.counts).toMatchObject({ id: older!.id, version: 9, n: 2 });

    // A pointer with nothing in it, and a newer row written around it.
    await db.insert(inputHeads).values({ orgId, roomId: 'walnut', kind: 'waste', version: 4, inputId: null });
    await db.insert(inputs).values({ orgId, roomId: 'walnut', kind: 'waste', rows: [waste(6)], summary: 'around the pointer', userId: null });
    await sameAsBefore('empty pointer');
    expect((await loadInputs(db, orgId)).inputs.walnut!.waste).toMatchObject({ version: 4 });
  });

  it('with more history than the log shows, and the same figures either way', async () => {
    for (let i = 0; i < INPUT_LOG_LIMIT + 8; i++) await save(i % 3 ? 'oakland' : 'berkeley', 'waste', [waste(i + 1)]);
    await save('oakland', 'recipes', [{ dish: 'Grilled Salmon', cost: 9 }]);
    await sameAsBefore('long history');
    const now = await loadInputs(db, orgId);
    expect(now.log).toHaveLength(INPUT_LOG_LIMIT);
    // The dataset every figure is derived from is the same object either way.
    const base = (await loadBase(db, orgId))!.base;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const apply = (i: unknown) => applyInputs(base as any, i as any);
    expect(apply(now.inputs)).toEqual(apply((await loadInputsReference(db, orgId)).inputs));
    expect((await loadDataset(db, orgId))!.ds).toEqual(apply((await loadInputsReference(db, orgId)).inputs));
  });
});

describe('kinds that add to what is there', () => {
  it('deliveries appended through the checked save, then undone, read the same as the old read (review finding H)', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const line = (o: Record<string, unknown> = {}) => ({ date: today, invoice: 'A-1', vendor: 'Hollis Meats', item: 'Pork chop', unit: 'lb', billed: 20, received: 18.5, unit_price: 6.1, ...o });
    const rows = async (roomId = 'oakland') => ((await currentInput(db, orgId, roomId, 'deliveries')) as { id: string; rows: { invoice: string }[] } | null);
    const a = await commitChecked(db, owner(), { roomId: 'oakland', kind: 'deliveries', rows: [line()] });
    await sameAsBefore('one delivery');
    const b = await commitChecked(db, owner(), { roomId: 'oakland', kind: 'deliveries', rows: [line({ invoice: 'B-2', vendor: 'Valley Greens', item: 'Avocados', unit: 'case', billed: 2, received: 1, unit_price: 66 })] });
    await sameAsBefore('a second delivery added');
    // The entry in use is the newest one, and it holds both deliveries.
    expect(await rows()).toMatchObject({ id: b.id });
    expect((await rows())!.rows.map((r) => r.invoice).sort()).toEqual(['A-1', 'B-2']);
    await commitChecked(db, owner(), { roomId: 'berkeley', kind: 'deliveries', rows: [line({ invoice: 'C-3' })] });
    await sameAsBefore('another room');
    await undoInput(db, { orgId, userId: 'u1', id: b.id });
    await sameAsBefore('the second delivery undone');
    expect(await rows()).toMatchObject({ id: a.id });
    expect((await rows())!.rows.map((r) => r.invoice)).toEqual(['A-1']);
    expect((await rows('berkeley'))!.rows.map((r) => r.invoice)).toEqual(['C-3']);
    const c = await commitChecked(db, owner(), { roomId: 'oakland', kind: 'deliveries', rows: [line({ invoice: 'D-4', item: 'Lamb rack' })] });
    await sameAsBefore('a save after the undo');
    expect(await rows()).toMatchObject({ id: c.id });
    expect((await rows())!.rows.map((r) => r.invoice).sort()).toEqual(['A-1', 'D-4']);
    await undoInput(db, { orgId, userId: 'u1', id: c.id });
    await undoInput(db, { orgId, userId: 'u1', id: a.id });
    await sameAsBefore('everything undone');
    expect(await rows()).toBeNull();
    // The other group never held any.
    expect(await currentInput(db, otherOrg, 'oakland', 'deliveries')).toBeNull();
  });
});

describe('a scoped reader is scoped in the database', () => {
  it('loads only its rooms: locations, room data, entries, the log and the dataset', async () => {
    await save('oakland', 'waste', [waste(1)]);
    await save('berkeley', 'waste', [waste(2)]);
    const all = (await loadBase(db, orgId))!.base as { locs: { id: string }[]; rooms: Record<string, unknown> };
    const one = (await loadBase(db, orgId, ['berkeley']))!.base as typeof all;
    expect(Object.keys(one.rooms)).toEqual(['berkeley']);
    expect(one.locs.map((l) => l.id)).toEqual(['berkeley']);
    expect(one.rooms.berkeley).toEqual(all.rooms.berkeley);
    // Group order is kept whatever order the scope lists rooms in.
    expect(Object.keys(((await loadBase(db, orgId, [...Object.keys(all.rooms)].reverse()))!.base as typeof all).rooms)).toEqual(Object.keys(all.rooms));
    expect(((await loadBase(db, orgId, []))!.base as typeof all)).toMatchObject({ locs: [], rooms: {} });

    const scoped = await loadInputs(db, orgId, ['berkeley']);
    expect(Object.keys(scoped.inputs)).toEqual(['berkeley']);
    expect(scoped.log.map((e) => e.room)).toEqual(['berkeley']);
    expect(await loadInputs(db, orgId, [])).toEqual({ inputs: {}, log: [] });

    // A scoped dataset holds no other room's entries, and its own room derives from the same data as the unscoped one.
    const ds = (await loadDataset(db, orgId, ['berkeley']))!.ds;
    expect(Object.keys(ds.inputs)).toEqual(['berkeley']);
    expect(Object.keys(ds.rooms)).toEqual(['berkeley']);
    expect(ds.rooms.berkeley).toEqual((await loadDataset(db, orgId))!.ds.rooms.berkeley);

    const mine = await scopedInputs(db, gm(['berkeley']));
    expect(Object.keys(mine.inputs)).toEqual(['berkeley']);
    expect(mine.log.every((e) => e.room === 'berkeley')).toBe(true);
  });

  it('a busy room next door does not push a scoped reader’s entries out of the log', async () => {
    await save('berkeley', 'waste', [waste(1)]);
    for (let i = 0; i < INPUT_LOG_LIMIT + 2; i++) await save('oakland', 'waste', [waste(i + 1)]);
    const mine = await scopedInputs(db, gm(['berkeley']));
    expect(mine.log.map((e) => e.room)).toEqual(['berkeley']);
  });
});

describe('history', () => {
  it('marks the entry in use, counts rows and finds provenance across pages', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await commitChecked(db, owner(), { roomId: 'oakland', kind: 'waste', rows: [waste(i + 1), waste(i + 2, 'Romaine hearts')], provenance: { source: 'file', file: `w${i}.csv` } })).id);
    const b = await commitChecked(db, owner(), { roomId: 'berkeley', kind: 'waste', rows: [waste(1)] });
    await undoInput(db, { orgId, userId: 'u1', id: ids[4]! });
    const first = await inputHistory(db, owner(), { limit: '3' });
    const second = await inputHistory(db, owner(), { limit: '3', before: first.entries[2]!.createdAt });
    const entries = [...first.entries, ...second.entries];
    expect(first.more).toBe(true);
    expect(entries.map((e) => e.id)).toEqual([b.id, ...[...ids].reverse()]);
    // In use: Berkeley's one entry, and Oakland's newest that is not undone (it sits on the second page).
    expect(entries.filter((e) => e.current).map((e) => e.id)).toEqual([b.id, ids[3]]);
    expect(entries.find((e) => e.id === ids[4])).toMatchObject({ undone: true, current: false });
    const fromFile = entries.filter((e) => e.room === 'oakland');
    expect(fromFile.map((e) => e.file)).toEqual(['w4.csv', 'w3.csv', 'w2.csv', 'w1.csv', 'w0.csv']);
    expect(fromFile.every((e) => e.source === 'file' && e.verified === true)).toBe(true);
    const stored = await db.select().from(inputs).where(eq(inputs.orgId, orgId));
    for (const e of entries) expect(e.rows).toBe((stored.find((s) => s.id === e.id)!.rows as unknown[]).length);
  });

  // B3.3d: history finds an entry's "where it came from" line among the lines written since the page's oldest entry.
  // The entry is timed when it is written (F26); its line took the moment the save's transaction began, so it was
  // always dated before its own entry, and a save that waited longer for the room's turn than the read allows for
  // would have been shown with no source. The line is written after the entry and is never dated before it.
  it('an entry’s provenance line is never dated before the entry it describes', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await commitChecked(db, owner(), { roomId: 'oakland', kind: 'waste', rows: [waste(i + 1)], provenance: { source: 'file', file: `w${i}.csv` } })).id);
    const stored = await db.select({ id: inputs.id, createdAt: inputs.createdAt }).from(inputs).where(eq(inputs.orgId, orgId));
    const lines = (await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'inputs.import')))).filter((l) => ids.includes((l.detail as { inputId: string }).inputId));
    expect(lines).toHaveLength(3);
    for (const l of lines) expect(l.at.getTime(), 'the line is dated at or after its entry').toBeGreaterThanOrEqual(stored.find((s) => s.id === (l.detail as { inputId: string }).inputId)!.createdAt.getTime());
  });
});
