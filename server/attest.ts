// The outside check (lib/data/attest.js holds the rules and the words): the group asks an accountant outside
// it to sign off on an approved month's savings statement, through a one-time link it passes on itself.
// Coversight sends nothing to anyone. Kept in `snapshots` (kind `attest.<period>`, room ''), so no migration:
// the request with its frozen statement and the hash of its link, and every earlier request of that month.
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, inArray, like, sql } from 'drizzle-orm';

import { ATTEST_DAYS, attestState, buildStatement, canonical, readDecision, statementCode } from '../lib/data/attest.js';
import { isPeriod, packageKey } from '../lib/data/billing.js';
import { draftInvoice, latestGroupAction, type PackageApproval } from './billing';
import type { Db } from './db/client';
import { auditLog, orgs, rooms, snapshots, testWindows } from './db/schema';
import { notify } from './notify';
import { InputError } from './org';
import { AuthError, can, type Viewer } from './session';

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const KIND = (period: string) => `attest.${period}`;

type Decision = { kind: 'signed' | 'declined'; name: string; firm: string | null; credential: string | null; note: string | null; checks: string[]; at: string };
export type AttestRequest = {
  period: string; tokenHash: string; hash: string; statement: ReturnType<typeof buildStatement>;
  requestedBy: string; requestedAt: string; expiresAt: string; decision?: Decision;
};
type Stored = { current: AttestRequest; history: AttestRequest[] };

/** The month's statement as it is approved now, and its hash; null when no approval of that month stands or the package moved since. */
async function approvedStatement(db: Db, orgId: string, period: string) {
  const pkg = await latestGroupAction<PackageApproval & { at?: string }>(db, orgId, 'billing');
  if (pkg?.status !== 'approved' || pkg.period !== period || !pkg.accruals || !pkg.lines) return null;
  const draft = await draftInvoice(db, orgId, period);
  // Approved, and still these lines: a correction after the approval needs a fresh approval first.
  if (pkg.totalCents !== draft.totalCents || pkg.reconciledCents !== draft.reconciledCents) return null;
  if (packageKey({ lines: pkg.lines, accruals: pkg.accruals }) !== packageKey({ lines: draft.lines as never, accruals: draft.accruals as never })) return null;
  const [org] = await db.select({ name: orgs.name, sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
  const roomRows = await db.select({ id: rooms.id, loc: rooms.loc }).from(rooms).where(eq(rooms.orgId, orgId));
  const names = new Map(roomRows.map((r) => [r.id, String((r.loc as { name?: string; short?: string })?.name ?? (r.loc as { short?: string })?.short ?? r.id)]));
  const ids = pkg.accruals.map((a) => a.windowId);
  const ws = ids.length ? await db.select({ id: testWindows.id, method: testWindows.method }).from(testWindows).where(and(eq(testWindows.orgId, orgId), inArray(testWindows.id, ids))) : [];
  const methods = new Map(ws.map((w) => [w.id, w.method]));
  const statement = buildStatement({ group: org?.name ?? '', period, approval: pkg, roomName: (id) => names.get(id) ?? id, methodOf: (id) => methods.get(id) ?? null });
  return { statement, hash: sha(canonical(statement)), sample: !!org?.sample };
}

async function stored(db: Db, orgId: string, period: string): Promise<Stored | null> {
  const [row] = await db.select({ data: snapshots.data }).from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, ''), eq(snapshots.kind, KIND(period))));
  return (row?.data as Stored | undefined) ?? null;
}
async function write(db: Db, orgId: string, period: string, data: Stored) {
  await db.insert(snapshots).values({ orgId, roomId: '', kind: KIND(period), data }).onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: new Date() } });
}

/** What the group's own screen shows: each month's request, where it stands, never a token or its hash. */
const forGroup = (r: AttestRequest, state: string | null) => ({
  period: r.period, state, code: statementCode(r.hash), requestedAt: r.requestedAt, expiresAt: r.expiresAt,
  decision: r.decision ?? null, totals: r.statement.totals, lines: r.statement.lines.length,
});

/** The group's outside checks, newest month first (owner, admin and accountant: who reads the books). */
export async function listAttestations(db: Db, v: Pick<Viewer, 'orgId' | 'role'>, now = new Date()) {
  if (!can(v.role, 'books.view')) throw new AuthError(403, 'Only an owner, admin or accountant can see the outside checks.');
  const rows = await db.select({ kind: snapshots.kind, data: snapshots.data }).from(snapshots).where(and(eq(snapshots.orgId, v.orgId), eq(snapshots.roomId, ''), like(snapshots.kind, 'attest.%')));
  const out = [];
  for (const row of rows) {
    const s = row.data as Stored;
    const period = s?.current?.period;
    if (!period || !isPeriod(period)) continue;
    const cur = await approvedStatement(db, v.orgId, period);
    out.push({ ...forGroup(s.current, attestState(s.current, { now: now.getTime(), currentHash: cur?.hash ?? null })), earlier: s.history.filter((h) => h.decision).map((h) => forGroup(h, attestState(h, { now: now.getTime(), currentHash: cur?.hash ?? null }))) });
  }
  return out.sort((a, b) => b.period.localeCompare(a.period));
}

/**
 * Open an outside check of an approved month. Returns the one-time link's token: it is shown once and only its
 * hash is kept. A month with a sign-off that still covers it is refused (nothing left to check); an open request
 * for the same month is replaced (the old link stops working) and kept in the month's history.
 */
export async function requestAttestation(db: Db, v: Pick<Viewer, 'orgId' | 'userId' | 'role'>, period: unknown, now = new Date()) {
  if (!can(v.role, 'books.write')) throw new AuthError(403, 'Only an owner, admin or accountant can ask for an outside check.');
  if (!isPeriod(period)) throw new InputError('period must be YYYY-MM');
  return db.transaction(async (t) => {
    const tx = t as unknown as Db;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`attest:${v.orgId}`}))`);
    const [org] = await tx.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, v.orgId));
    if (org?.sample) throw new InputError('The sample group’s figures are not a restaurant’s, so they are never sent for an outside check.');
    const cur = await approvedStatement(tx, v.orgId, period);
    if (!cur) throw new InputError(`Approve the ${period} package on the Accountant screen first. Only an approved month, exactly as approved, goes to an outside accountant.`);
    if (!cur.statement.lines.length) throw new InputError(`There are no proven savings in ${period} to check.`);
    const had = await stored(tx, v.orgId, period);
    if (had && attestState(had.current, { now: now.getTime(), currentHash: cur.hash }) === 'signed') throw new InputError(`${period} is already signed off by ${had.current.decision!.name}, and the statement has not changed since.`);
    const token = randomBytes(24).toString('base64url');
    const req: AttestRequest = {
      period, tokenHash: sha(token), hash: cur.hash, statement: cur.statement,
      requestedBy: v.userId, requestedAt: now.toISOString(), expiresAt: new Date(now.getTime() + ATTEST_DAYS * 864e5).toISOString(),
    };
    await write(tx, v.orgId, period, { current: req, history: had ? [had.current, ...had.history].slice(0, 12) : [] });
    await tx.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'attest.requested', detail: { period, code: statementCode(cur.hash) } });
    return { token, period, code: statementCode(cur.hash), expiresAt: req.expiresAt };
  });
}

async function byToken(db: Db, token: string) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 80) return null;
  const [row] = await db.select({ orgId: snapshots.orgId, data: snapshots.data }).from(snapshots)
    .where(and(eq(snapshots.roomId, ''), like(snapshots.kind, 'attest.%'), sql`${snapshots.data}->'current'->>'tokenHash' = ${sha(token)}`)).limit(1);
  return row ? { orgId: row.orgId, s: row.data as Stored } : null;
}

/** What the public page shows for a link: the frozen statement, its code and where it stands. Nothing else of the group. */
export async function loadAttestation(db: Db, token: string, now = new Date()) {
  const hit = await byToken(db, token);
  if (!hit) return null;
  const r = hit.s.current;
  const cur = await approvedStatement(db, hit.orgId, r.period);
  return { statement: r.statement, code: statementCode(r.hash), state: attestState(r, { now: now.getTime(), currentHash: cur?.hash ?? null }), expiresAt: r.expiresAt, decision: r.decision ?? null };
}

/** The outside reviewer's decision, once. Refused when the link has expired or the month's statement moved since. */
export async function decideAttestation(db: Db, token: string, input: unknown, now = new Date()) {
  const read = readDecision(input);
  if (!read.ok) throw new InputError(read.error);
  return db.transaction(async (t) => {
    const tx = t as unknown as Db;
    const hit = await byToken(tx, token);
    if (!hit) throw new AuthError(403, 'This link is not open. Ask the restaurant for a new one.');
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`attest:${hit.orgId}`}))`);
    const again = await stored(tx, hit.orgId, hit.s.current.period);
    const r = again?.current;
    if (!r || r.tokenHash !== hit.s.current.tokenHash) throw new AuthError(403, 'This link is not open. Ask the restaurant for a new one.');
    const cur = await approvedStatement(tx, hit.orgId, r.period);
    const state = attestState(r, { now: now.getTime(), currentHash: cur?.hash ?? null });
    if (state === 'signed' || state === 'declined') throw new InputError('A decision is already on file for this statement.');
    if (state === 'expired') throw new InputError('This link has expired. Ask the restaurant for a new one.');
    if (state === 'superseded') throw new InputError('The restaurant changed this month’s statement after sending it. Ask them for the new one.');
    const decision = { ...read.decision, at: now.toISOString() } as Decision;
    await write(tx, hit.orgId, r.period, { current: { ...r, decision }, history: again!.history });
    await tx.insert(auditLog).values({ orgId: hit.orgId, userId: null, action: `attest.${decision.kind}`, detail: { period: r.period, code: statementCode(r.hash), name: decision.name, firm: decision.firm } });
    return { orgId: hit.orgId, period: r.period, decision, code: statementCode(r.hash) };
  }).then(async (done) => {
    const signed = done.decision.kind === 'signed';
    await notify(db, {
      orgId: done.orgId, kind: `attest.${done.decision.kind}`, severity: signed ? 'good' : 'warn', link: '/accountant/', dedupe: `attest:${done.period}:${done.code}`,
      title: signed ? `${done.decision.name} signed off on ${done.period}` : `${done.decision.name} declined to sign off on ${done.period}`,
      body: signed ? `${done.decision.name}${done.decision.firm ? ` (${done.decision.firm})` : ''} checked the ${done.period} savings statement against your books and signed it. Statement ${done.code}.` : `Their reason: ${done.decision.note}`,
    });
    return { period: done.period, decision: done.decision, code: done.code };
  });
}

/** Signed statements that still cover their month, across real groups only: for the public scorecard. */
export async function signedStatements(db: Db, now = new Date()) {
  const rows = await db.select({ orgId: snapshots.orgId, data: snapshots.data }).from(snapshots).innerJoin(orgs, eq(orgs.id, snapshots.orgId))
    .where(and(eq(orgs.sample, false), eq(snapshots.roomId, ''), like(snapshots.kind, 'attest.%')));
  let signed = 0, declined = 0;
  const groups = new Set<string>();
  for (const r of rows) {
    const cur = (r.data as Stored)?.current;
    const st = attestState(cur, { now: now.getTime() });
    if (st === 'signed') { signed++; groups.add(r.orgId); } else if (st === 'declined') declined++;
  }
  return { signed, declined, groups: groups.size };
}
