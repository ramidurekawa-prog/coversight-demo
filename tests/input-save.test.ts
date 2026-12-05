// One save path for manual data. A save is all or nothing; a retry after a
// lost reply commits one version, one audit entry and one outbox event; two
// managers never silently lose each other's rows; undo is a new revision; and
// the follow-up work survives a server that dies after the commit.
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../server/db/client';
import { auditLog, events, inputHeads, inputRequests, inputs, users } from '../server/db/schema';
import { drainEvents, eventBacklog, EVENT_LEASE_MS, MAX_ATTEMPTS, type Handler } from '../server/events';
import { ConflictError, commitInput, createSampleOrg, loadInputs, resetInputs, undoInput } from '../server/org';
import { commitChecked, undoChecked } from '../server/page/inputs';
import { errorResponse } from '../server/session';
import { freshDb } from './helpers/db';

let db: Db;
let orgId: string;
let otherOrg: string;
const owner = (o = orgId, userId = 'u1') => ({ orgId: o, userId, role: 'owner' as const, rooms: null });
const gm = (rooms: string[], userId = 'u2') => ({ orgId, userId, role: 'gm' as const, rooms });
const ITEM: Record<string, string> = { Salmon: 'Salmon fillet', Lettuce: 'Romaine hearts', Tuna: 'Ribeye, choice', Cod: 'Chicken, whole' };
const waste = (item: string, qty = 1) => ({ item: ITEM[item] ?? item, qty, reason: 'trim', date: '2026-10-20' });
const body = (rows: unknown[], extra: Record<string, unknown> = {}) => ({ roomId: 'oakland', kind: 'waste', rows, ...extra });
const count = async (table: any, where: any) => (await db.select().from(table).where(where)).length;
const head = async (o = orgId, kind = 'waste') => (await db.select().from(inputHeads).where(and(eq(inputHeads.orgId, o), eq(inputHeads.roomId, 'oakland'), eq(inputHeads.kind, kind))))[0];

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'u1@x.co' }, { id: 'u2', name: 'GM', email: 'u2@x.co' }, { id: 'u9', name: 'Other', email: 'u9@x.co' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  otherOrg = (await createSampleOrg(db, { ownerId: 'u9' })).id; // same room slugs, another tenant
});

describe('a save is one transaction', () => {
  it('stores the entry, its version and lineage, the audit rows and one outbox event together', async () => {
    const r = await commitChecked(db, owner(), body([waste('Salmon', 2)], { attempt: 'attempt-0001' }));
    expect(r).toMatchObject({ unchanged: false, version: 1, verify: { ok: true, rows: 1 } });
    const [row] = await db.select().from(inputs).where(eq(inputs.id, r.id));
    expect(row).toMatchObject({ version: 1, replacesId: null, undone: false });
    expect(await head()).toMatchObject({ version: 1, inputId: r.id });
    expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'input.committed')))).toBe(1);
    expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'inputs.import')))).toBe(1);
    const evs = await db.select().from(events).where(eq(events.orgId, orgId));
    expect(evs.map((e) => [e.kind, e.key, e.status])).toEqual([['input.saved', `input:${r.id}:saved`, 'pending']]);
    // The browser gets the version back with the room's inputs, to send on its next replace.
    expect((await loadInputs(db, orgId)).inputs.oakland!.waste).toMatchObject({ id: r.id, version: 1 });
  });

  it('a retry after the reply was lost returns the first result: one version, one audit entry, one event', async () => {
    const first = await commitChecked(db, owner(), body([waste('Salmon', 2)], { attempt: 'attempt-0002' }));
    const again = await commitChecked(db, owner(), body([waste('Salmon', 2)], { attempt: 'attempt-0002' }));
    expect(again).toMatchObject({ id: first.id, version: 1, replayed: true });
    // Sent twice at once (a double tap): still one.
    const both = await Promise.all([1, 2].map(() => commitChecked(db, owner(), body([waste('Lettuce', 1)], { attempt: 'attempt-0003' }))));
    expect(new Set(both.map((b) => b.id)).size).toBe(1);
    expect(await count(inputs, eq(inputs.orgId, orgId))).toBe(2);
    expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'input.committed')))).toBe(2);
    expect(await count(events, eq(events.orgId, orgId))).toBe(2);
    expect(await count(inputRequests, eq(inputRequests.orgId, orgId))).toBe(2);
    expect((await head())!.version).toBe(2);
  });

  it('the same attempt id with different rows is a conflict, and stores nothing', async () => {
    await commitChecked(db, owner(), body([waste('Salmon', 2)], { attempt: 'attempt-0004' }));
    await expect(commitChecked(db, owner(), body([waste('Tuna', 9)], { attempt: 'attempt-0004' }))).rejects.toMatchObject({ name: 'ConflictError', detail: { reason: 'key_reused' } });
    expect(await count(inputs, eq(inputs.orgId, orgId))).toBe(1);
  });

  it('an attempt id is per person and per group: someone else’s is not a replay', async () => {
    const mine = await commitChecked(db, owner(), body([waste('Salmon', 2)], { attempt: 'attempt-0005' }));
    const theirs = await commitChecked(db, owner(otherOrg, 'u9'), body([waste('Salmon', 2)], { attempt: 'attempt-0005' }));
    expect(theirs.replayed).toBeUndefined();
    expect(theirs.id).not.toBe(mine.id);
    expect(await count(inputs, eq(inputs.orgId, otherOrg))).toBe(1);
    // And a person who lost the room can't read a stored result back through a replay.
    await commitChecked(db, gm(['oakland']), body([waste('Lettuce', 1)], { attempt: 'attempt-0006' }));
    await expect(commitChecked(db, gm(['berkeley']), body([waste('Lettuce', 1)], { attempt: 'attempt-0006' }))).rejects.toMatchObject({ status: 403 });
  });

  it('a refused save leaves nothing behind: no entry, no pointer move, no event, no attempt row', async () => {
    await commitChecked(db, owner(), body([waste('Salmon', 2)]));
    const before = { n: await count(inputs, eq(inputs.orgId, orgId)), v: (await head())!.version, e: await count(events, eq(events.orgId, orgId)) };
    await expect(commitChecked(db, owner(), body([{ item: 'Not a counted item', qty: 4, reason: 'trim', date: '2026-10-20' }], { attempt: 'attempt-0007' }))).rejects.toThrow(/Not saved/);
    expect({ n: await count(inputs, eq(inputs.orgId, orgId)), v: (await head())!.version, e: await count(events, eq(events.orgId, orgId)) }).toEqual(before);
    expect(await count(inputRequests, eq(inputRequests.orgId, orgId))).toBe(0);
    // The refusal itself is on the record.
    expect(await count(auditLog, and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'inputs.failed')))).toBe(1);
    // The same attempt can be sent again once the rows are fixed.
    const fixed = await commitChecked(db, owner(), body([waste('Tuna', 4)], { attempt: 'attempt-0007' }));
    expect(fixed.unchanged).toBe(false);
  });
});

describe('two managers', () => {
  it('adding rows at the same time: both keep their rows', async () => {
    const [a, b] = await Promise.all([
      commitChecked(db, owner(), body([waste('Salmon', 2)], { attempt: 'attempt-a001', expectedVersion: 0 })),
      commitChecked(db, gm(['oakland']), body([waste('Lettuce', 1)], { attempt: 'attempt-b001', expectedVersion: 0 })),
    ]);
    expect([a.version, b.version].sort()).toEqual([1, 2]);
    const rows = (await loadInputs(db, orgId)).inputs.oakland!.waste!.rows as { item: string }[];
    expect(rows.map((r) => r.item).sort()).toEqual(['Romaine hearts', 'Salmon fillet']);
  });

  it('replacing a list from an old version is refused with what the current version is', async () => {
    const lineage = async () => (await db.select().from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.kind, 'days')))).length;
    const day = (date: string, sales: number) => ({ date, sales, covers: 100, labor_hours: 40 });
    const first = await commitChecked(db, owner(), { roomId: 'oakland', kind: 'days', rows: [day('2026-10-20', 4000)], opts: { replace: true }, confirm: true, expectedVersion: 0 });
    expect(first.version).toBe(1);
    // The GM still has version 0 on screen and replaces the list.
    const stale = commitChecked(db, gm(['oakland']), { roomId: 'oakland', kind: 'days', rows: [day('2026-10-21', 5000)], opts: { replace: true }, confirm: true, expectedVersion: 0 });
    await expect(stale).rejects.toBeInstanceOf(ConflictError);
    await expect(stale).rejects.toMatchObject({ detail: { reason: 'stale_version', currentVersion: 1, expectedVersion: 0 } });
    expect(await lineage()).toBe(1);
    // Over the wire that is a 409 with a stable code and the version to re-read.
    const res = errorResponse(await stale.catch((e) => e));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'conflict', reason: 'stale_version', currentVersion: 1 });
    // Having seen the owner's rows, the GM saves against version 1.
    const ok = await commitChecked(db, gm(['oakland']), { roomId: 'oakland', kind: 'days', rows: [day('2026-10-21', 5000)], opts: { replace: true }, confirm: true, expectedVersion: 1 });
    expect(ok.version).toBe(2);
    const [row] = await db.select().from(inputs).where(eq(inputs.id, ok.id));
    expect(row!.replacesId).toBe(first.id);
  });

  // B3.3e: a list nobody had saved has no version on the screen to send. The screen says "I saw nothing saved" instead
  // (Menu's plate cost is always this case: the fix is offered while the room has no recipe costs of its own).
  it('replacing a list the screen saw as empty is refused once a colleague has saved it, and goes in when it is still empty', async () => {
    const day = (date: string, sales: number) => ({ date, sales, covers: 100, labor_hours: 40 });
    const send = (who: ReturnType<typeof owner> | ReturnType<typeof gm>, date: string, extra: Record<string, unknown>) => commitChecked(db, who, { roomId: 'oakland', kind: 'days', rows: [day(date, 4000)], opts: { replace: true }, confirm: true, ...extra });
    const first = await send(owner(), '2026-10-20', { expectedEmpty: true });
    expect(first.version).toBe(1);
    // The GM's tab still shows the list as never saved.
    const stale = send(gm(['oakland']), '2026-10-21', { expectedEmpty: true });
    await expect(stale).rejects.toBeInstanceOf(ConflictError);
    await expect(stale).rejects.toMatchObject({ detail: { reason: 'stale_version', currentVersion: 1 } });
    expect((await loadInputs(db, orgId)).inputs.oakland!.days).toMatchObject({ id: first.id, version: 1 });
    // Undone, the list is empty again: what the GM saw is true once more, so the save goes in.
    await undoChecked(db, owner(), first.id);
    const ok = await send(gm(['oakland']), '2026-10-21', { expectedEmpty: true });
    expect(ok.unchanged).toBe(false);
    // A version, when the screen has one, is the check; rows that are added are never refused as stale.
    await expect(send(owner(), '2026-10-22', { expectedEmpty: true, expectedVersion: ok.version })).resolves.toMatchObject({ unchanged: false });
    await expect(commitChecked(db, owner(), body([waste('Salmon', 2)], { expectedEmpty: true }))).resolves.toMatchObject({ version: 1 });
    await expect(commitChecked(db, gm(['oakland']), body([waste('Lettuce', 1)], { expectedEmpty: true }))).resolves.toMatchObject({ version: 2 });
  });
});

describe('undo and reset are new revisions', () => {
  it('undo keeps the entry, moves the pointer back with a new version and records the lineage', async () => {
    const a = await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [waste('Salmon', 2)] });
    const b = await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [waste('Salmon', 2), waste('Tuna', 1)] });
    await undoChecked(db, owner(), b.id);
    expect(await head()).toMatchObject({ version: 3, inputId: a.id });
    expect(await count(inputs, eq(inputs.orgId, orgId))).toBe(2); // nothing erased
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'input.undone')));
    expect(audit!.detail).toMatchObject({ id: b.id, version: 3, restored: a.id });
    // Counted, not ordered: a select with no order by promises no order.
    expect((await db.select().from(events).where(eq(events.orgId, orgId))).map((e) => e.kind).sort()).toEqual(['input.saved', 'input.saved', 'input.undone']);
    await expect(undoChecked(db, owner(), b.id)).rejects.toThrow(/Already undone/);
    // A replace made against the version before the undo is stale too.
    await expect(commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [waste('Cod', 1)], expectedVersion: 2 })).rejects.toBeInstanceOf(ConflictError);
  });

  it('an undo that lost a race with a newer save does not undo the wrong thing', async () => {
    const a = await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [waste('Salmon', 2)] });
    const b = await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [waste('Tuna', 2)] });
    await expect(undoInput(db, { orgId, userId: 'u1', id: a.id, onlyCurrent: true })).rejects.toBeInstanceOf(ConflictError);
    expect((await head())!.inputId).toBe(b.id);
  });

  it('reset bumps every pointer and stays inside one tenant', async () => {
    await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [waste('Salmon', 2)] });
    const theirs = await commitInput(db, { orgId: otherOrg, userId: 'u9', roomId: 'oakland', kind: 'waste', rows: [waste('Salmon', 2)] });
    await resetInputs(db, { orgId, userId: 'u1' });
    expect(await head()).toMatchObject({ version: 2, inputId: null });
    expect((await loadInputs(db, orgId)).inputs.oakland?.waste).toBeUndefined();
    // The other group, with the same room name, is untouched.
    expect(await head(otherOrg)).toMatchObject({ version: 1, inputId: theirs.id });
    expect((await loadInputs(db, otherOrg)).inputs.oakland!.waste).toMatchObject({ id: theirs.id });
  });

  it('a room saved to before pointers existed gets one made from its history', async () => {
    // An entry as old code wrote it: no version, no pointer.
    const [old] = await db.insert(inputs).values({ orgId, roomId: 'oakland', kind: 'waste', rows: [waste('Salmon', 2)], userId: 'u1' }).returning();
    expect(await head()).toBeUndefined();
    const next = await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [waste('Tuna', 1)], expectedVersion: 1 });
    expect(next.version).toBe(2);
    expect((await db.select().from(inputs).where(eq(inputs.id, next.id)))[0]!.replacesId).toBe(old!.id);
  });
});

describe('the outbox', () => {
  const seen: string[] = [];
  const record: Handler = async (_db, batch) => { for (const e of batch) seen.push(e.key); };
  const handlers = { 'input.saved': record, 'input.undone': record, 'input.reset': record };
  beforeEach(() => { seen.length = 0; });

  it('the follow-up runs even when the server that took the save never got to it, and runs once', async () => {
    const r = await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [waste('Salmon', 2)] });
    // (The route's after() never ran: the process is gone. A later job run drains.)
    expect(await eventBacklog(db, orgId)).toMatchObject({ pending: 1, dead: 0 });
    expect(await drainEvents(db, { handlers })).toMatchObject({ claimed: 1, done: 1 });
    expect(await drainEvents(db, { handlers })).toMatchObject({ claimed: 0 });
    expect(seen).toEqual([`input:${r.id}:saved`]);
    expect(await eventBacklog(db, orgId)).toMatchObject({ pending: 0, claimed: 0 });
  });

  it('a worker that died mid-event: its lease runs out, another takes over, and the first can no longer finish it', async () => {
    await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [waste('Salmon', 2)] });
    const t0 = new Date('2026-11-30T12:00:00Z');
    let release!: () => void;
    const stuck: Handler = () => new Promise<void>((res) => { release = res; });
    const slow = drainEvents(db, { now: t0, worker: 'w1', handlers: { 'input.saved': stuck } });
    await new Promise((r) => setTimeout(r, 50));
    // Still inside the lease: nobody else may take it.
    expect(await drainEvents(db, { now: new Date(t0.getTime() + 1000), worker: 'w2', handlers })).toMatchObject({ claimed: 0 });
    // Lease expired: w2 reclaims and completes.
    expect(await drainEvents(db, { now: new Date(t0.getTime() + EVENT_LEASE_MS + 1000), worker: 'w2', handlers })).toMatchObject({ claimed: 1, done: 1 });
    // w1 wakes up late. Its completion needs its own claim token, which is gone.
    release();
    expect(await slow).toMatchObject({ claimed: 1, done: 0 });
    const [e] = await db.select().from(events).where(eq(events.orgId, orgId));
    expect(e).toMatchObject({ status: 'done', claimToken: 'w2', attempts: 2 });
  });

  it('a failing handler is retried with backoff, then parked as dead for a person to see', async () => {
    await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [waste('Salmon', 2)] });
    const boom: Handler = async () => { throw new Error('downstream is down'); };
    let now = new Date('2026-11-30T12:00:00Z');
    expect(await drainEvents(db, { now, handlers: { 'input.saved': boom } })).toMatchObject({ claimed: 1, failed: 1 });
    // Not due yet.
    expect(await drainEvents(db, { now: new Date(now.getTime() + 10_000), handlers: { 'input.saved': boom } })).toMatchObject({ claimed: 0 });
    for (let i = 1; i < MAX_ATTEMPTS; i++) { now = new Date(now.getTime() + 2 * 3_600_000); await drainEvents(db, { now, handlers: { 'input.saved': boom } }); }
    const [e] = await db.select().from(events).where(eq(events.orgId, orgId));
    expect(e).toMatchObject({ status: 'dead', attempts: MAX_ATTEMPTS, error: 'downstream is down' });
    expect(await eventBacklog(db, orgId)).toMatchObject({ dead: 1 });
    expect(await drainEvents(db, { now: new Date(now.getTime() + 864e5), handlers })).toMatchObject({ claimed: 0 });
  });

  it('draining one group never touches another’s events', async () => {
    await commitInput(db, { orgId, userId: 'u1', roomId: 'oakland', kind: 'waste', rows: [waste('Salmon', 2)] });
    await commitInput(db, { orgId: otherOrg, userId: 'u9', roomId: 'oakland', kind: 'waste', rows: [waste('Salmon', 2)] });
    expect(await drainEvents(db, { orgId, handlers })).toMatchObject({ claimed: 1, done: 1 });
    expect(await eventBacklog(db, otherOrg)).toMatchObject({ pending: 1 });
  });
});
