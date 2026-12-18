// The transactional outbox. A write that other work depends on (an input
// saved or undone) records an event in the same transaction, so the follow-up
// (forecasts dropped, Mise re-reading the group) still happens if the server
// that took the save dies before it gets there.
//
// Contract:
//  - emitEvent(tx, …) is called inside the writer's transaction. `key` is the
//    event's stable identity per group: emitting it twice records it once.
//  - drainEvents(db) may run anywhere, any number of times, at once. A worker
//    claims pending events with an expiring lease and a claim token; finishing
//    or failing an event requires that token, so a worker whose lease ran out
//    can't overwrite the one that took over.
//  - Handlers are idempotent: an event can be delivered twice, late, or after
//    a restart. No handler holds a database transaction across network I/O.
//  - After MAX_ATTEMPTS an event is 'dead' and stays on the record for a
//    person to look at (System page; replay is `status = 'pending'`).
import { randomUUID } from 'node:crypto';

import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';

import type { Db } from './db/client';
import { events } from './db/schema';
import { dataChanged } from './invalidate';

export const EVENT_LEASE_MS = 5 * 60_000;
export const MAX_ATTEMPTS = 5;
/** Minutes to wait after the nth failed attempt. */
export const EVENT_BACKOFF_MIN = [1, 5, 15, 60];

export type EventKind = 'input.saved' | 'input.undone' | 'input.reset';
type Emit = { orgId: string; roomId?: string | null; kind: EventKind; key: string; payload?: Record<string, unknown> };

/** Record an event with the write that caused it. Same key twice is one event. */
export async function emitEvent(tx: Db, e: Emit) {
  await tx.insert(events).values({ orgId: e.orgId, roomId: e.roomId ?? null, kind: e.kind, key: e.key, payload: e.payload ?? {} }).onConflictDoNothing({ target: [events.orgId, events.key] });
}

type Row = typeof events.$inferSelect;
export type Handler = (db: Db, batch: Row[], opts: { now: Date; fetchImpl?: typeof fetch }) => Promise<void>;

/** What follows new or corrected data: kept forecasts are dropped, and Mise re-reads the group once for the whole batch. */
const afterData: Handler = async (db, batch, opts) => {
  const orgs = new Set<string>();
  for (const e of batch) { dataChanged(e.orgId, e.roomId ?? undefined); orgs.add(e.orgId); }
  // Invoice, delivery and count entries are also kept as lines, per entry (docs/STORAGE.md).
  const rooms = new Set(batch.filter((e) => e.roomId && LINE_KINDS.has(String((e.payload as { kind?: unknown })?.kind ?? ''))).map((e) => `${e.orgId}\u0000${e.roomId}`));
  const resets = [...new Set(batch.filter((e) => e.kind === 'input.reset').map((e) => e.orgId))];
  if (resets.length) {
    const { roomsWithLines } = await import('./storage');
    for (const o of resets) for (const r of await roomsWithLines(db, o)) rooms.add(`${o}\u0000${r}`);
  }
  if (rooms.size) {
    const { syncLines } = await import('./storage');
    for (const k of rooms) { const [o, r] = k.split('\u0000'); await syncLines(db, o!, r!); }
  }
  const { thinkMise } = await import('./ai/mise');
  for (const orgId of orgs) await thinkMise(db, orgId, { now: opts.now, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) });
  // New or corrected data can confirm, or no longer show, a change marked done: every done task is read again now,
  // not only at the nightly detection run (a failure there is retried by the job, as after a Done: server/tasks.ts verifyAfter).
  const { verifyAfter } = await import('./tasks');
  for (const orgId of orgs) await verifyAfter(db, orgId);
};

const LINE_KINDS = new Set(['deliveries', 'invoices', 'counts']);

const HANDLERS: Record<EventKind, Handler> = { 'input.saved': afterData, 'input.undone': afterData, 'input.reset': afterData };

/**
 * Claim and process due events. Returns what happened; never throws for a
 * handler failure (the event is rescheduled or, after the last try, dead).
 */
export async function drainEvents(db: Db, { orgId, limit = 25, now = new Date(), fetchImpl, handlers = HANDLERS, worker = randomUUID() }: { orgId?: string; limit?: number; now?: Date; fetchImpl?: typeof fetch; handlers?: Partial<Record<EventKind, Handler>>; worker?: string } = {}) {
  const due = and(
    orgId ? eq(events.orgId, orgId) : undefined,
    // Pending and due, or claimed by a worker whose lease ran out.
    or(and(eq(events.status, 'pending'), or(isNull(events.nextAt), lte(events.nextAt, now))), and(eq(events.status, 'claimed'), lt(events.leaseUntil, now))),
  );
  const candidates = await db.select({ id: events.id }).from(events).where(due).orderBy(asc(events.createdAt)).limit(limit);
  if (!candidates.length) return { claimed: 0, done: 0, failed: 0, dead: 0 };
  // The claim is one conditional update: of two workers reading the same candidates, each row goes to exactly one.
  const mine = await db.update(events).set({ status: 'claimed', claimToken: worker, leaseUntil: new Date(now.getTime() + EVENT_LEASE_MS), attempts: sql`${events.attempts} + 1` })
    .where(and(inArray(events.id, candidates.map((c) => c.id)), due)).returning();
  let done = 0, failed = 0, dead = 0;
  const byKind = new Map<EventKind, Row[]>();
  for (const e of mine) byKind.set(e.kind as EventKind, [...(byKind.get(e.kind as EventKind) ?? []), e]);
  for (const [kind, batch] of byKind) {
    const ids = batch.map((e) => e.id);
    const held = and(inArray(events.id, ids), eq(events.status, 'claimed'), eq(events.claimToken, worker));
    try {
      const handler = handlers[kind];
      if (!handler) throw new Error(`no handler for ${kind}`);
      await handler(db, batch, { now, ...(fetchImpl ? { fetchImpl } : {}) });
      done += (await db.update(events).set({ status: 'done', doneAt: new Date(), error: null, leaseUntil: null }).where(held).returning({ id: events.id })).length;
    } catch (err) {
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
      for (const e of batch) {
        const wait = EVENT_BACKOFF_MIN[e.attempts - 1];
        const giveUp = e.attempts >= MAX_ATTEMPTS || wait === undefined;
        const [r] = await db.update(events).set({ status: giveUp ? 'dead' : 'pending', error: message, leaseUntil: null, nextAt: giveUp ? null : new Date(now.getTime() + wait! * 60_000) })
          .where(and(eq(events.id, e.id), eq(events.status, 'claimed'), eq(events.claimToken, worker))).returning({ id: events.id });
        if (r) { if (giveUp) dead++; else failed++; }
      }
    }
  }
  return { claimed: mine.length, done, failed, dead };
}

/** Events waiting or stuck, for the System page and alerts: counts and the age of the oldest. */
export async function eventBacklog(db: Db, orgId?: string, now = new Date()) {
  const rows = await db.select({ status: events.status, n: sql<number>`count(*)::int`, oldest: sql<Date | null>`min(${events.createdAt})` }).from(events)
    .where(and(orgId ? eq(events.orgId, orgId) : undefined, inArray(events.status, ['pending', 'claimed', 'dead']))).groupBy(events.status);
  const of = (s: string) => rows.find((r) => r.status === s);
  const oldest = [of('pending')?.oldest, of('claimed')?.oldest].filter(Boolean).map((d) => new Date(d as Date).getTime());
  const dead = of('dead')?.oldest;
  return {
    pending: of('pending')?.n ?? 0, claimed: of('claimed')?.n ?? 0, dead: of('dead')?.n ?? 0, oldestAgeMs: oldest.length ? now.getTime() - Math.min(...oldest) : 0,
    /** How long the oldest dead event has been on record (0 with none). */
    oldestDeadAgeMs: dead ? now.getTime() - new Date(dead).getTime() : 0,
  };
}
