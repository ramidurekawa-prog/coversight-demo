// Toast export uploads, kept day by day. The browser reads the files (they can be 60 MB, more than a request may
// carry) into business days (lib/data/upload-days.js) and sends them here in batches. Each day lands in pos_days with
// source 'toast-export', beside the days the Toast sync pulls; a synced day is never replaced by an uploaded one.
// With the last batch the room's Toast summary is rebuilt from every day it holds, with the same reader the sync and
// the browser use (lib/data/toast.js summarizeToast), and saved as the room's `toast` input in the person's name.
//
// So the next upload can be just this week's files: the weeks before are already kept. And a room on exports alone
// gets a Covercast forecast, which reads pos_days (server/forecast.ts). Nothing here computes a figure differently.
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { z } from 'zod';

import { daysToFiles } from '../lib/data/toast-api.js';
import { summarizeToast } from '../lib/data/toast.js';
import { BATCH_DAYS, DAY_KINDS, KEEP_COLUMNS } from '../lib/data/upload-days.js';
import type { Db } from './db/client';
import { auditLog, inputs, posDays, rooms } from './db/schema';
import { dataChanged } from './invalidate';
import { InputError } from './org';
import { commitChecked } from './page/inputs';
import { seesPeople } from './people';
import { SYNC } from './pos-sync';
import { AuthError, type Viewer } from './session';
import { finishRun, startRun, storeExportDay } from './storage';
import { toastSummary } from './toast-schema';

type V = Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>;

/** Rows a kept day may carry, per export. A very busy night is a few thousand item rows. */
const MAX_ROWS = 20_000;
const cell = z.string().max(300);
// Only the columns the summary reads (partial: an export leaves a blank column out), typed as plain string records.
const rowOf = (kind: (typeof DAY_KINDS)[number]) => z.partialRecord(z.enum(KEEP_COLUMNS[kind] as [string, ...string[]]), cell)
  .transform((r) => r as Record<string, string>);
const day = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  items: z.array(rowOf('items')).max(MAX_ROWS),
  orders: z.array(rowOf('orders')).max(MAX_ROWS),
  time: z.array(rowOf('time')).max(MAX_ROWS),
  payments: z.array(rowOf('payments')).max(MAX_ROWS),
});
const body = z.object({
  roomId: z.string().min(1).max(60),
  days: z.array(day).max(BATCH_DAYS, `At most ${BATCH_DAYS} days at once`),
  /** The last batch: rebuild the room's summary from every kept day and save it. */
  final: z.boolean().default(false),
  /** Kitchen ticket times from the same upload (they have no place in pos_days), already summarised in the browser. */
  tickets: z.unknown().optional(),
  /** What was dropped, for the audit line: names and sizes only. */
  files: z.array(z.object({ name: z.string().max(300), bytes: z.number().int().min(0).max(500 * 1024 * 1024) })).max(50).default([]),
  attempt: z.string().regex(/^[\w-]{8,64}$/).optional(),
});

export type KeepResult = { kept: number; skipped: string[]; saved?: { id: string; version: number | null; label: string; weeks: number; end: string } };

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * Keep one batch of uploaded Toast export days, and with the last batch rebuild and save the room's summary.
 * Request: { roomId, days: [{ day, items, orders, time, payments }], final?, tickets?, files?, attempt? }.
 * Result:  { kept, skipped: days a Toast sync already holds, saved?: the summary saved with the last batch }.
 * Errors:  invalid_input 400 · forbidden 403 (not your room, or a role that does not see people's names: the rows
 *          name who rang up each check and who worked).
 */
export async function keepExportDays(db: Db, v: V, raw: unknown): Promise<KeepResult> {
  const p = body.safeParse(raw);
  if (!p.success) throw new InputError(p.error.issues[0]?.message ?? 'invalid input');
  const { roomId, days, final } = p.data;
  if (v.rooms && !v.rooms.includes(roomId)) throw new AuthError(403, 'That room is not one of yours.');
  if (!seesPeople(v.role)) throw new AuthError(403, 'Toast files name who rang up each check and who worked, which your role does not see. Ask an owner, admin, regional manager or GM to upload them.');
  const [room] = await db.select({ id: rooms.id }).from(rooms).where(and(eq(rooms.orgId, v.orgId), eq(rooms.id, roomId)));
  if (!room) throw new InputError(`no room '${roomId}' in this group`);
  const dates = days.map((d) => d.day);
  const twice = dates.find((d, i) => dates.indexOf(d) !== i);
  if (twice) throw new InputError(`${twice} is in this upload twice`);

  // A day the Toast sync already pulled stays the sync's: the API is the better copy.
  const synced = dates.length ? new Set((await db.select({ day: posDays.day }).from(posDays)
    .where(and(eq(posDays.orgId, v.orgId), eq(posDays.roomId, roomId), inArray(posDays.day, dates), eq(posDays.source, 'toast-api')))).map((r) => r.day)) : new Set<string>();
  let kept = 0;
  // The batch is one run, so every original says which upload brought it in, who did it and what was refused.
  const runId = days.some((d) => !synced.has(d.day)) ? await startRun(db, { orgId: v.orgId, roomId, lane: 'toast-export', userId: v.userId }).catch(() => null) : null;
  const stored: string[] = [], rejected: { day: string; reason: string }[] = [];
  for (const d of days) {
    if (synced.has(d.day)) continue;
    const row = { orgId: v.orgId, roomId, day: d.day, source: 'toast-export', items: d.items, orders: d.orders, time: d.time, payments: d.payments, fetchedAt: new Date() };
    await db.insert(posDays).values(row).onConflictDoUpdate({ target: [posDays.orgId, posDays.roomId, posDays.day], set: row });
    // Kept like a synced day too: the rows as sent and the standard rows (docs/STORAGE.md). A failure there never loses the upload.
    const s = await storeExportDay(db, { orgId: v.orgId, roomId, lane: 'toast-export', day: d.day, rows: d, runId });
    if ('failed' in s) rejected.push({ day: d.day, reason: 'The day’s totals were kept, but its original could not be.' }); else stored.push(d.day);
    kept++;
  }
  if (runId) await finishRun(db, runId, { ok: !rejected.length, days: stored, counts: { days: stored.length }, rejected }).catch(() => null);
  if (!final) return { kept, skipped: [...synced] };

  // The summary from every day the room holds, newest day back 53 weeks (the sync keeps the same window).
  const [newest] = await db.select({ day: posDays.day }).from(posDays).where(and(eq(posDays.orgId, v.orgId), eq(posDays.roomId, roomId))).orderBy(desc(posDays.day)).limit(1);
  if (!newest) throw new InputError('No days with dated rows were found in these files.');
  const held = await db.select().from(posDays).where(and(eq(posDays.orgId, v.orgId), eq(posDays.roomId, roomId), gte(posDays.day, addDays(newest.day, -SYNC.keepDays)))).orderBy(posDays.day);
  const summary = summarizeToast(daysToFiles(held)) as { ok: boolean; error?: string; files?: string[]; toast?: Record<string, unknown> };
  if (!summary.ok) throw new InputError(summary.error ?? 'Nothing in these files could be summarised.');
  // Kitchen times: this upload's, or else the ones the room already had (an upload without KitchenTimings keeps them).
  let tickets = p.data.tickets;
  if (tickets == null) {
    const [prior] = await db.select({ rows: inputs.rows }).from(inputs).where(and(eq(inputs.orgId, v.orgId), eq(inputs.roomId, roomId), eq(inputs.kind, 'toast'), eq(inputs.undone, false))).orderBy(desc(inputs.createdAt)).limit(1);
    tickets = (prior?.rows as { toast?: { tickets?: unknown } }[] | undefined)?.[0]?.toast?.tickets;
  }
  if (tickets != null) {
    summary.toast = { ...(summary.toast || {}), tickets };
    summary.files = [...new Set([...(summary.files || []), 'kitchen'])];
  }
  const parsed = toastSummary.safeParse(summary);
  if (!parsed.success) throw new InputError(`The summary didn’t pass its checks: ${parsed.error.issues[0]?.path.join('.')}: ${parsed.error.issues[0]?.message}`);
  const s = parsed.data;
  const label = `${s.weeksCovered} weeks to ${s.end} from Toast files: ${s.counted?.recipes ?? 0} dishes, ${s.counted?.employees ?? 0} people`;
  // Saved the way any other save is: checked, versioned, undoable, and once per attempt.
  const r = await commitChecked(db, v, { roomId, kind: 'toast', rows: [s], summary: label, ...(p.data.attempt ? { attempt: p.data.attempt } : {}), provenance: { source: 'toast' } });
  await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'inputs.export-days', detail: { roomId, days: held.length, first: held[0]?.day ?? null, last: newest.day, files: p.data.files } });
  dataChanged(v.orgId, roomId);
  return { kept, skipped: [...synced], saved: { id: r.id, version: r.version, label, weeks: s.weeksCovered, end: s.end } };
}
