// Data inputs page, server side. Every commit is checked again here with the
// same rules the review panel used (lib/data/page/inputs.js), against the room
// as the group's own data has it now, so a request that skips the screen
// can't land rows the screen would refuse. Then (spec 8.4):
//  - Confirm: replacing a list, overriding Toast, look-alike names or changed
//    units need `confirm: true`, re-derived here, not trusted from the client.
//  - Process: idempotent. Rows identical to what's in use, or waste rows
//    already logged, add nothing, so a retry or a repeat upload can't double.
//    A save carries an `attempt` id: the same id sent again (a retry after
//    the answer was lost, a double tap) returns the first save's result, and
//    two at once wait for each other.
//  - Verify: the stored rows are read back and fingerprinted against what was
//    checked; a mismatch is reported, never hidden.
//  - Provenance: one `inputs.import` audit row per commit (source, file print,
//    mapping, counts, effects, the entry it replaced).
//  - Propagation: running tests on a lever this kind feeds get a notification.
// Undo and the history are scoped to the viewer's rooms.
import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';

import { analyze as analyzeJs, appendsKind, checkRows, cleanOpts, commitSummary, fingerprint, roomFor } from '../../lib/data/page/inputs.js';
import { INPUT_KINDS } from '../../lib/data/apply.js';
import type { Db } from '../db/client';
import { auditLog, inputRequests, inputs, testWindows, users } from '../db/schema';
import { notify } from '../notify';
import { ConflictError, InputError, commitInput, headOf, loadBase, loadInputs, lockInput, rowCount, undoInput } from '../org';
import { AuthError, can, type Viewer } from '../session';
import { hiddenKinds, keepRates, peoplePatch, reduceFor, seesPeople } from '../people';
import { verifyTasks } from '../tasks';

type V = Pick<Viewer, 'orgId' | 'userId' | 'role' | 'rooms'>;
type Json = Record<string, unknown>;

/** A whole request body is capped well under the serverless limit. */
const MAX_JSON = 2_000_000;
export const SOURCES = ['grid', 'csv', 'file', 'paste', 'link', 'photo', 'toast'] as const;

const provenance = z.object({
  source: z.enum(SOURCES).default('grid'),
  file: z.string().max(300).optional(),
  filePrint: z.string().regex(/^[0-9a-f]{16}$/).optional(),
  mapping: z.record(z.string().max(120), z.string().max(40)).optional(),
  rejected: z.number().int().min(0).max(100_000).optional(),
}).partial().optional();

const commitBody = z.object({
  roomId: z.string().min(1).max(60),
  kind: z.enum(INPUT_KINDS as [string, ...string[]]),
  rows: z.array(z.record(z.string(), z.unknown())).min(1, 'No rows to commit').max(5_000, 'At most 5,000 rows'),
  opts: z.unknown().optional(),
  summary: z.string().max(2_000).optional(),
  confirm: z.boolean().optional(),
  mappingConfirmed: z.boolean().optional(),
  provenance,
  attempt: z.string().regex(/^[\w-]{8,64}$/).optional(),
  /** The version of this room's list the person was looking at. A replace made against an older version is refused with 409. */
  expectedVersion: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  /** The screen showed this list as never saved, so it has no version to send. A replace is refused with 409 once the list holds an entry. */
  expectedEmpty: z.boolean().optional(),
});

type Analysis = {
  rows: unknown[]; duplicates: number; unchanged: boolean; fingerprint: string;
  moves: { label: string; before: string; after: string; changed: boolean }[];
  diff: { matched: number; added: number; updated: number; unchanged: number; removed: string[] };
  findings: { unblocked: { title: string }[] };
  tests: { id: string; title: string }[];
  confirm: string[];
};
const analyze = analyzeJs as unknown as (a: Record<string, unknown>) => Analysis;

const canSee = (v: V, roomId: string) => !v.rooms || v.rooms.includes(roomId);

/** Inputs and log as stored, trimmed to the viewer's rooms. */
async function storedInputs(db: Db, v: V) {
  // Scoped in SQL; the filter below is a second check.
  const { inputs: all, log } = await loadInputs(db, v.orgId, v.rooms);
  const mine = Object.fromEntries(Object.entries(all).filter(([room]) => canSee(v, room)));
  return { inputs: mine, log: log.filter((e) => canSee(v, e.room)) };
}

/**
 * The viewer's dataset, inputs and log (GET /api/state). A role that may not see people gets
 * both halves without anyone's rows and with the room's totals kept (server/people.ts).
 */
export async function scopedView<T extends { rooms?: Record<string, Record<string, unknown>> }>(db: Db, v: V, base: T) {
  const { inputs: mine, log } = await storedInputs(db, v);
  const seen = reduceFor(base, mine as Record<string, Record<string, unknown>>, v.role);
  return { base: seen.base, inputs: seen.inputs, log };
}

/**
 * Inputs and log as the engine wants them, trimmed to the viewer's rooms: the reply to a save,
 * an undo and a reset. For a role that may not see people the inputs come without anyone's rows,
 * with `people`: each room's team totals as they stand now, which the browser puts on the base it holds.
 */
export async function scopedInputs(db: Db, v: V) {
  const stored = await storedInputs(db, v);
  if (seesPeople(v.role)) return stored;
  const loaded = await loadBase(db, v.orgId, v.rooms);
  if (!loaded) return { inputs: {}, log: stored.log };
  const seen = reduceFor(loaded.base as { rooms?: Record<string, Record<string, unknown>> }, stored.inputs as Record<string, Record<string, unknown>>, v.role);
  return { inputs: seen.inputs, log: stored.log, people: peoplePatch(seen.base) };
}

/** Refuse a write to a kind this role holds without its people: it cannot see what it would replace. */
function refuseHidden(v: V, kind: string, rows?: unknown[]) {
  if (hiddenKinds(v.role).includes(kind)) {
    throw new AuthError(403, kind === 'shifts'
      ? 'The schedule lists people by name, which your role does not see. Ask a manager to save it.'
      : 'This list holds each person’s sales and pay, which your role does not see. Ask an owner, admin, regional manager or GM to save it.');
  }
  // A Toast summary handed back without its people would replace the stored one and lose them.
  if (!seesPeople(v.role) && kind === 'toast' && (rows || []).some((r) => !!(r as Json | null)?.peopleHidden)) {
    throw new AuthError(403, 'This Toast data came to you without people’s rows, so saving it back would remove them. Upload the Toast files again, or ask a manager.');
  }
}

export type CommitResult = {
  id: string;
  /** The room-and-kind version after this save (send it back as expectedVersion on the next replace). Null for saves from before versions. */
  version: number | null;
  unchanged: boolean;
  duplicates: number;
  verify: { ok: boolean; rows: number; fingerprint: string; expected: string };
  effects: { moved: number; unblocked: string[]; tests: string[] };
  /** The same attempt was already saved: this is that save's result, and nothing new was stored. */
  replayed?: boolean;
};

/** Kinds whose new rows are added to what the room holds (so two people adding at once both keep their rows) unless the save says replace. */
const appends = (kind: string, opts: unknown) => appendsKind(kind, opts as { replace?: boolean } | null | undefined);

/**
 * Check a commit like the screen does, then save it: one transaction.
 *
 * Request: { roomId, kind, rows, opts?, confirm?, attempt?, expectedVersion?, expectedEmpty?, provenance? }.
 * Result:  CommitResult (the stored entry's id and version, the read-back check, what moved).
 * Errors:  invalid_input 400 (rows refused, or a confirmation is needed) · forbidden 403 (not your room) ·
 *          conflict 409 { reason: 'stale_version', currentVersion } when the list changed since
 *          `expectedVersion`, or { reason: 'key_reused' } when `attempt` was already used for other rows.
 * Retry:   send the same `attempt` again after a lost reply, a timeout or a double tap: the first
 *          save's result comes back (replayed: true) and nothing new is stored. The attempt row, the
 *          entry, the pointer, the audit rows and the outbox event commit together or not at all.
 * Locks:   the attempt's key, then the room's kind (server/org.ts lockInput). Always in that order.
 */
export async function commitChecked(db: Db, v: V, raw: unknown): Promise<CommitResult> {
  if (JSON.stringify(raw ?? null).length > MAX_JSON) throw new InputError('That is too much to commit at once. Split it into smaller files.');
  const p = commitBody.safeParse(raw);
  if (!p.success) throw new InputError(p.error.issues[0]?.message ?? 'invalid input');
  const { roomId, kind, attempt } = p.data;
  if (!canSee(v, roomId)) throw new AuthError(403, 'That room is not one of yours.');
  refuseHidden(v, kind, p.data.rows);
  // What makes two requests "the same save": the target and the content, not the wording around it.
  const print = fingerprint({ roomId, kind, rows: p.data.rows, opts: p.data.opts ?? null });
  try {
    const result = await db.transaction(async (t) => {
      const tx = t as unknown as Db;
      if (attempt) {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`inreq:${v.orgId}:${v.userId}:${attempt}`}))`);
        const [prior] = await tx.select().from(inputRequests).where(and(eq(inputRequests.orgId, v.orgId), eq(inputRequests.userId, v.userId), eq(inputRequests.operation, 'input.commit'), eq(inputRequests.key, attempt)));
        if (prior) {
          if (prior.fingerprint !== print) throw new ConflictError('This save was already sent with different rows. Check what was saved, then save again.', { reason: 'key_reused', roomId: prior.roomId });
          // The stored result is only handed back to someone who may still see that room.
          if (!canSee(v, prior.roomId)) throw new AuthError(403, 'That room is not one of yours.');
          return { ...(prior.result as CommitResult), replayed: true };
        }
        // Saves made before the request table kept their attempt on the audit row.
        const legacy = await replayOf(tx, v.orgId, attempt);
        if (legacy) return legacy;
      }
      await lockInput(tx, v.orgId, roomId, kind);
      const saved = await commitOnce(tx, v, p.data);
      if (attempt) await tx.insert(inputRequests).values({ orgId: v.orgId, userId: v.userId, operation: 'input.commit', key: attempt, fingerprint: print, roomId, result: saved });
      return saved;
    });
    // A schedule with clock-ins, or the guests of a service, can confirm a staffing change already approved. Best effort, after the save is safely in.
    if (!result.replayed && !result.unchanged && (kind === 'shifts' || kind === 'services')) await verifyTasks(db, v.orgId).catch(() => null);
    return result;
  } catch (err) {
    // A refused save is kept on the record with its reason; what was saved before stays in use.
    await db.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'inputs.failed', detail: { roomId, kind, attempt: attempt ?? null, rows: p.data.rows.length, error: String((err as Error)?.message ?? err).slice(0, 300) } }).catch(() => null);
    throw err;
  }
}

/** The result of a save already made under this attempt id, read back from its audit row. */
async function replayOf(db: Db, orgId: string, attempt: string): Promise<CommitResult | null> {
  const [row] = await db.select({ detail: auditLog.detail }).from(auditLog)
    .where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'inputs.import'), sql`${auditLog.detail}->>'attempt' = ${attempt}`)).limit(1);
  const d = row?.detail as { inputId?: string; verify?: CommitResult['verify']; result?: Partial<CommitResult> } | undefined;
  if (!d?.inputId) return null;
  return { id: d.inputId, version: null, unchanged: false, duplicates: d.result?.duplicates ?? 0, verify: d.verify!, effects: d.result?.effects ?? { moved: 0, unblocked: [], tests: [] }, replayed: true };
}

async function commitOnce(db: Db, v: V, data: z.infer<typeof commitBody>): Promise<CommitResult> {
  const p = { data };
  const { roomId, kind } = data;
  let rows = data.rows;
  // Read under the room's lock: the version this save is made against, and what the room holds now.
  const head = await headOf(db, v.orgId, roomId, kind);
  // A list that is replaced whole must be replaced from the version the person was looking at. Rows that are added are merged below instead.
  const guard = !appends(kind, data.opts) && data.expectedVersion != null ? data.expectedVersion : null;
  if (guard != null && guard !== head.version) {
    throw new ConflictError('Someone else saved this list since you opened it. Check their change, then save yours again.', { reason: 'stale_version', currentVersion: head.version, expectedVersion: guard, roomId, kind });
  }
  // The screen saw nothing saved and has no version to name: a colleague's entry since then is not replaced unseen.
  if (guard == null && data.expectedVersion == null && data.expectedEmpty && !appends(kind, data.opts) && head.inputId) {
    throw new ConflictError('Someone else saved this list since you opened it. Check their change, then save yours again.', { reason: 'stale_version', currentVersion: head.version, roomId, kind });
  }
  // Every room's current entries (the checks below read the group's data as the pages do); no history is loaded.
  const { inputs: live } = await loadInputs(db, v.orgId);
  const prior = (live[roomId]?.[kind] as { rows?: unknown[] } | undefined);
  // A floor manager is given the schedule without pay rates: the rates the room holds stay on the shifts they save back.
  if (kind === 'shifts' && !seesPeople(v.role)) rows = keepRates(rows, prior?.rows ?? []) as typeof rows;
  const [priorEntry] = await db.select({ id: inputs.id }).from(inputs).where(and(eq(inputs.orgId, v.orgId), eq(inputs.roomId, roomId), eq(inputs.kind, kind), eq(inputs.undone, false))).orderBy(desc(inputs.createdAt)).limit(1);

  if (kind === 'toast') {
    // Shape-checked by commitInput (server/toast-schema.ts); the summary is the screen's one line.
    if (prior?.rows && fingerprint(prior.rows) === fingerprint(rows)) return unchangedResult(priorEntry!.id, rows, head.version);
    const { id, version } = await commitInput(db, { orgId: v.orgId, userId: v.userId, roomId, kind, rows, summary: String(p.data.summary ?? '').slice(0, 400) });
    return { id, version, unchanged: false, duplicates: 0, verify: await verifyStored(db, id, rows), effects: { moved: 0, unblocked: [], tests: [] } };
  }

  const loaded = await loadBase(db, v.orgId);
  if (!loaded) throw new InputError('Organization not found.');
  const base = loaded.base as Json & { rooms: Record<string, Json> };
  if (!base.rooms[roomId]) throw new InputError(`no room '${roomId}' in this group`);
  const opts = cleanOpts(kind, p.data.opts);
  // Waste rows are checked as the new rows; what's already logged was checked when it came in.
  const checked = checkRows(kind, rows, roomFor(base, live, roomId), opts);
  if (!checked.ok) throw new InputError(`Not saved: ${checked.error}`);
  const windows = await db.select({ id: testWindows.id, roomId: testWindows.roomId, lever: testWindows.lever, status: testWindows.status, title: testWindows.title, dish: testWindows.dish, startedAt: testWindows.startedAt })
    .from(testWindows).where(and(eq(testWindows.orgId, v.orgId), eq(testWindows.roomId, roomId)));
  const a = analyze({ base, inputs: live, roomId, kind, rows: checked.rows, opts, windows, issues: checked.issues, mappingNeedsConfirm: !!p.data.provenance?.mapping && p.data.mappingConfirmed === false });
  if (a.confirm.length && p.data.confirm !== true) throw new InputError(`Needs your confirmation: ${a.confirm.join(' ')}`);
  if (a.unchanged) return { ...unchangedResult(priorEntry!.id, a.rows, head.version), duplicates: a.duplicates };

  const summary = `${commitSummary(base, live, roomId, kind, a.rows, opts)}${a.duplicates ? ` (${a.duplicates} already logged, skipped)` : ''}`.slice(0, 400);
  const { id, version } = await commitInput(db, { orgId: v.orgId, userId: v.userId, roomId, kind, rows: a.rows, opts, summary });
  const verify = await verifyStored(db, id, a.rows);
  const effects = { moved: a.moves.filter((m) => m.changed).length, unblocked: a.findings.unblocked.map((f) => f.title), tests: a.tests.map((t) => t.title) };
  const pv = p.data.provenance ?? {};
  // Timed when it is written, as the entry is (commitInput): history looks for this line among those written since
  // the entry (gteAt), and the default, the moment this save began, is before a save that waited its turn was made.
  await db.insert(auditLog).values({
    orgId: v.orgId, userId: v.userId, action: 'inputs.import', at: sql`clock_timestamp()`,
    detail: {
      inputId: id, roomId, kind, source: pv.source ?? 'grid', file: pv.file ?? null, filePrint: pv.filePrint ?? null, rowsPrint: a.fingerprint,
      mapping: pv.mapping ?? null, mappingVersion: 1, confirmed: a.confirm,
      validation: { warnings: checked.warnings, rejected: pv.rejected ?? 0 },
      counts: { accepted: checked.rows.length, matched: a.diff.matched, added: a.diff.added, updated: a.diff.updated, unchanged: a.diff.unchanged, removed: a.diff.removed.length, duplicates: a.duplicates },
      effects: { moves: a.moves.filter((m) => m.changed).map((m) => `${m.label}: ${m.before} → ${m.after}`), ...effects },
      prior: priorEntry?.id ?? null, version, verify, attempt: p.data.attempt ?? null, result: { duplicates: a.duplicates, effects },
    },
  });
  for (const t of a.tests) {
    await notify(db, { orgId: v.orgId, roomId, kind: 'inputs.test-data', severity: 'warn', title: `New ${kind === 'exceptions' ? 'register' : kind} data under a running test`, body: `“${t.title}” reads data that just changed on Data inputs. Its readout uses the new data from here on; check it on Windows.`, link: '/windows', dedupe: `inputs-test:${t.id}:${id}` }).catch(() => null);
  }
  return { id, version, unchanged: false, duplicates: a.duplicates, verify, effects };
}

function unchangedResult(id: string, rows: unknown, version: number | null): CommitResult {
  const f = fingerprint(rows);
  return { id, version, unchanged: true, duplicates: 0, verify: { ok: true, rows: Array.isArray(rows) ? rows.length : 0, fingerprint: f, expected: f }, effects: { moved: 0, unblocked: [], tests: [] } };
}

/** Read the stored entry back and compare it with what was checked. */
async function verifyStored(db: Db, id: string, expectedRows: unknown) {
  const [row] = await db.select({ rows: inputs.rows }).from(inputs).where(eq(inputs.id, id));
  const expected = fingerprint(expectedRows);
  const got = row ? fingerprint(row.rows) : '';
  return { ok: got === expected, rows: Array.isArray(row?.rows) ? row.rows.length : 0, fingerprint: got, expected };
}

/** Undo one entry: only one in the viewer's rooms, still live, and still what the room holds. */
export async function undoChecked(db: Db, v: V, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new InputError('no such entry');
  const [row] = await db.select({ id: inputs.id, roomId: inputs.roomId, kind: inputs.kind, undone: inputs.undone }).from(inputs).where(and(eq(inputs.orgId, v.orgId), eq(inputs.id, id)));
  if (!row) throw new InputError('no such entry');
  if (!canSee(v, row.roomId)) throw new AuthError(403, 'That room is not one of yours.');
  refuseHidden(v, row.kind);
  if (row.undone) throw new InputError('Already undone.');
  const [latest] = await db.select({ id: inputs.id }).from(inputs)
    .where(and(eq(inputs.orgId, v.orgId), eq(inputs.roomId, row.roomId), eq(inputs.kind, row.kind), eq(inputs.undone, false)))
    .orderBy(desc(inputs.createdAt)).limit(1);
  if (latest?.id !== row.id) throw new InputError('A later entry already replaced this one. Undo that one first.');
  // Checked again under the room's lock, so a save landing in between is never undone by mistake.
  await undoInput(db, { orgId: v.orgId, userId: v.userId, id, onlyCurrent: true });
}

const historyQuery = z.object({
  roomId: z.string().min(1).max(60).optional(),
  kind: z.enum(INPUT_KINDS as [string, ...string[]]).optional(),
  before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const stamp = (d: Date) => d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });

/**
 * The page's history: every commit in the viewer's rooms, newest first, with
 * who made it (a person, or a linked sheet's morning read), where it came
 * from, and whether it is what the room holds now. Paged by `before`.
 */
export async function inputHistory(db: Db, v: V, raw: Record<string, string | undefined>) {
  const p = historyQuery.safeParse(raw);
  if (!p.success) throw new InputError(p.error.issues[0]?.message ?? 'invalid query');
  const { roomId, kind, before, limit } = p.data;
  if (roomId && !canSee(v, roomId)) throw new AuthError(403, 'That room is not one of yours.');
  const rooms = roomId ? [roomId] : v.rooms;
  if (rooms && !rooms.length) return { entries: [], more: false, canReset: false };
  const where = and(
    eq(inputs.orgId, v.orgId),
    rooms ? inArray(inputs.roomId, rooms) : undefined,
    kind ? eq(inputs.kind, kind) : undefined,
    before ? lt(inputs.createdAt, new Date(before)) : undefined,
  );
  const rows = await db.select({ id: inputs.id, roomId: inputs.roomId, kind: inputs.kind, n: rowCount, summary: inputs.summary, undone: inputs.undone, userId: inputs.userId, createdAt: inputs.createdAt, name: users.name, anonymous: users.isAnonymous })
    .from(inputs).leftJoin(users, eq(users.id, inputs.userId)).where(where).orderBy(desc(inputs.createdAt)).limit(limit + 1);
  const page = rows.slice(0, limit);
  // "Current" needs the newest live entry per room and kind, which may sit on an earlier page.
  // One id per room and kind, picked in SQL, however long the history is.
  const live = await db.selectDistinctOn([inputs.roomId, inputs.kind], { id: inputs.id }).from(inputs)
    .where(and(eq(inputs.orgId, v.orgId), eq(inputs.undone, false), rooms ? inArray(inputs.roomId, rooms) : undefined)).orderBy(asc(inputs.roomId), asc(inputs.kind), desc(inputs.createdAt));
  const current = new Set(live.map((r) => r.id));
  // Provenance rows for this page's entries.
  const ids = new Set(page.map((r) => r.id));
  const prov = page.length ? await db.select({ detail: auditLog.detail }).from(auditLog).where(and(eq(auditLog.orgId, v.orgId), eq(auditLog.action, 'inputs.import'), gteAt(page[page.length - 1]!.createdAt), inArray(sql<string>`${auditLog.detail}->>'inputId'`, [...ids]))) : [];
  const byId = new Map<string, Json>();
  for (const pr of prov) { const d = pr.detail as Json; if (typeof d.inputId === 'string' && ids.has(d.inputId)) byId.set(d.inputId, d); }
  const quiet = seesPeople(v.role) ? [] : [...hiddenKinds(v.role), 'toast'];
  return {
    entries: page.map((r) => {
      const d = byId.get(r.id);
      return {
        id: r.id,
        kind: r.kind,
        room: r.roomId,
        at: stamp(r.createdAt),
        createdAt: r.createdAt.toISOString(),
        rows: r.n,
        summary: r.summary,
        undone: r.undone,
        current: current.has(r.id),
        by: r.userId == null ? { kind: 'link' as const, name: 'Linked sheet' } : r.userId === v.userId ? { kind: 'you' as const, name: 'You' } : { kind: 'person' as const, name: r.anonymous ? 'A sample visitor' : (r.name || 'A teammate') },
        source: r.userId == null ? 'link' : ((d?.source as string | undefined) ?? null),
        file: (d?.file as string | null | undefined) ?? null,
        counts: (d?.counts as Json | undefined) ?? null,
        mapping: (d?.mapping as Json | undefined) ?? null,
        // Warnings on a list of people can quote a name.
        validation: quiet.includes(r.kind) ? null : ((d?.validation as Json | undefined) ?? null),
        effects: (d?.effects as Json | undefined) ?? null,
        verified: d ? !!(d.verify as { ok?: boolean } | undefined)?.ok : null,
        replaces: (d?.prior as string | null | undefined) ?? null,
      };
    }),
    more: rows.length > limit,
    canReset: can(v.role, 'group.manage'),
  };
}

const gteAt = (d: Date) => gte(auditLog.at, new Date(d.getTime() - 60_000));
