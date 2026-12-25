// A month-end close on a dedicated staging database, end to end, for two restaurants (handoff of 2026-12-18, part 3).
// Runs only when STAGING_URL names a scratch Postgres that is not production (it migrates it and writes two groups).
//   STAGING_URL=postgres://… STAGING_PHASE=scenario pnpm exec vitest run tests/staging-month-end.test.ts
//     issue detected → action committed and assigned → done on Today → result measured → books reconciled →
//     accountant approval → finalized invoice; then a corrected source record and its recheck. Writes the state
//     every page should show to STAGING_MANIFEST (default /tmp/staging-manifest.json).
//   STAGING_URL=<the restored database> STAGING_PHASE=verify pnpm exec vitest run tests/staging-month-end.test.ts
//     after a restore to the named point: every record, the savings evidence and the invoices read as the manifest says.
// The restore itself is the runbook in docs/STORAGE.md ("Backups and restore"); the rehearsal record is there too.
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

import { and, asc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { periodOf } from '../lib/data/billing.js';
import { readToastExports } from '../lib/data/toast.js';
import { saveAction } from '../server/actions';
import { draftInvoice, finalizeInvoice, listInvoices } from '../server/billing';
import { setDb, type Db } from '../server/db/client';
import { auditLog, checkpoints, events, inputs, invoices, meetingActions, schema, taskEvents, tasks, testResults, testWindows, users } from '../server/db/schema';
import { drainEvents } from '../server/events';
import { runDetection } from '../server/jobs';
import { commitChecked } from '../server/page/inputs';
import { commitWeekPlan, weekSummary } from '../server/page/week';
import { listWindows, runProofLoop, runReverify, startWindow } from '../server/proof';
import { createTask, listTasks, updateTask } from '../server/tasks';
import { createOwnOrg } from '../server/team';
import { toastFixture } from './helpers/toast-fixture.js';
import { unlocked } from './helpers/unlocked';

const url = process.env.STAGING_URL;
const phase = process.env.STAGING_PHASE ?? 'scenario';
const MANIFEST = process.env.STAGING_MANIFEST ?? '/tmp/staging-manifest.json';
// The data's own calendar: 17 weeks of Toast to Nov 22, the overtime cut from Oct 25, the test read on Nov 23.
const CUT = Date.UTC(2026, 9, 25);
const NOW = new Date('2026-11-23T12:00:00Z');
// The month the result accrues in: a test closes at the moment the loop runs, so its first accrued day is the next one.
let PERIOD = '';

const summary = (opts: Parameters<typeof toastFixture>[0]) => {
  const { unknown: _u, ...s } = readToastExports(Object.entries(toastFixture(opts)).map(([name, text]) => ({ name, text })));
  return JSON.parse(JSON.stringify(s));
};

/** What one group's records read: the state every page shows, and the evidence behind the money. */
async function snapshot(db: Db, orgId: string) {
  const ws = await db.select().from(testWindows).where(eq(testWindows.orgId, orgId)).orderBy(asc(testWindows.id));
  const cps = ws.length ? await db.select().from(checkpoints).where(inArray(checkpoints.windowId, ws.map((w) => w.id))).orderBy(asc(checkpoints.windowId), asc(checkpoints.day)) : [];
  const results = await db.select().from(testResults).where(eq(testResults.orgId, orgId)).orderBy(asc(testResults.windowId), asc(testResults.version));
  const inv = await db.select().from(invoices).where(eq(invoices.orgId, orgId)).orderBy(asc(invoices.period));
  const ts = await db.select().from(tasks).where(eq(tasks.orgId, orgId)).orderBy(asc(tasks.id));
  const acts = await db.select().from(meetingActions).where(eq(meetingActions.orgId, orgId)).orderBy(asc(meetingActions.id));
  const lines = await db.select().from(taskEvents).where(eq(taskEvents.orgId, orgId));
  const ins = await db.select({ id: inputs.id, kind: inputs.kind, undone: inputs.undone }).from(inputs).where(eq(inputs.orgId, orgId)).orderBy(asc(inputs.id));
  return {
    windows: ws.map((w) => ({ id: w.id, lever: w.lever, status: w.status, method: w.method, bookedCents: w.bookedCents, lowCents: w.lowCents, closedAt: w.closedAt?.toISOString() ?? null })),
    checkpoints: cps.map((c) => ({ windowId: c.windowId, day: c.day, weekEnd: c.weekEnd, observed: c.observed, controlDelta: c.controlDelta })),
    results: results.map((r) => ({ windowId: r.windowId, version: r.version, status: r.status })),
    invoices: inv.map((i) => ({ period: i.period, status: i.status, totalCents: i.totalCents, reconciledCents: i.reconciledCents, accruals: i.accruals, lines: i.lines })),
    tasks: ts.map((t) => ({ id: t.id, approvalId: t.approvalId, status: t.status, version: t.version })),
    actions: acts.map((a) => ({ id: a.id, status: a.status, version: a.version })),
    historyLines: lines.length,
    inputs: ins,
  };
}

describe.skipIf(!url)(`staging month-end (${phase})`, () => {
  let sql: ReturnType<typeof postgres>;
  let db: Db;
  beforeAll(async () => {
    sql = postgres(url!, { max: 8, onnotice: () => {} });
    db = drizzle(sql, { schema }) as unknown as Db;
    if (phase === 'scenario') await migrate(db as never, { migrationsFolder: new URL('../server/db/migrations', import.meta.url).pathname });
    setDb(db);
  }, 120_000);
  afterAll(async () => { setDb(null); await sql?.end(); });

  it.runIf(phase === 'scenario')('two restaurants close the month, and a corrected record is rechecked', async () => {
    const manifest: Record<string, unknown> = { at: new Date().toISOString(), groups: {} };
    for (const [name, booksShare] of [['Harbor Grill', 1], ['Bayview Kitchen', 0.6]] as const) {
      const ownerId = `staging-${randomUUID()}`;
      await db.insert(users).values({ id: ownerId, name: `${name} owner`, email: `${ownerId}@example.com`, emailVerified: true });
      const org = await createOwnOrg(db, ownerId, { name: `${name} group`, rooms: [{ name, seats: 80 }] });
      const v = { orgId: org.id, userId: ownerId, role: 'owner' as const, rooms: null };
      const roomId = name.toLowerCase().replace(/\s+/g, '-');
      // The group's first data, well before the month (the shadow month is long over by November).
      await db.insert(inputs).values({ orgId: org.id, roomId, kind: 'waste', rows: [], summary: 'first data', createdAt: new Date('2026-01-01T00:00:00Z'), updatedAt: new Date('2026-01-01T00:00:00Z') });
      // 1. Issue detected: 13 weeks of Toast through the route's own commit, then the nightly detection.
      await commitChecked(db, v, { roomId, kind: 'toast', rows: [summary({})], attempt: `seed-${randomUUID().slice(0, 8)}` });
      const det = await runDetection(db, org.id);
      expect(det.rooms, name).toBeGreaterThan(0);
      // 2. Action committed to This week's plan and assigned: one task on Today.
      const week = await weekSummary(db, v, roomId, NOW);
      // A finding that is its own task (a price change goes through its approval sheet instead).
      const pick = (week.view.plan.proposal as { id: string; title: string; blocked?: unknown; approvalId?: string | null }[]).find((p) => !p.blocked && !p.approvalId);
      expect(pick, `${name}: a finding to act on`).toBeTruthy();
      const committed = await commitWeekPlan(db, v, { roomId, week: week.view.period!.start, items: [{ id: pick!.id, owner: `${name} GM`, due: '2026-10-30' }] }, NOW);
      // A change made outside the room (here, the delivery apps) is approved on its sheet, which makes its task on Today.
      let item = committed.plan.items.find((i: { id: string }) => i.id === pick!.id) as { task: { id: string } | null };
      if (!item.task) {
        await createTask(db, v, { roomId, approvalId: `agent:${pick!.id}`, title: pick!.title, system: 'Toast delivery menus', diff: [] });
        item = (await weekSummary(db, v, roomId, NOW)).plan.items.find((i: { id: string }) => i.id === pick!.id) as typeof item;
      }
      expect(item.task, `${name}: its task on Today`).toBeTruthy();
      // 3. Completed on Today: the task, This week's item (and a meeting action, had there been one) all say done.
      const t = (await listTasks(db, org.id, [roomId], 'owner')).find((x) => x.id === item.task!.id)!;
      await updateTask(db, v, t.id, 'done', { version: t.version });
      const after = await weekSummary(db, v, roomId, NOW);
      const planItem = after.plan.items.find((i: { id: string }) => i.id === pick!.id) as { status: string; task: { status: string } };
      const todayTask = (await listTasks(db, org.id, [roomId], 'owner')).find((x) => x.id === t.id)!;
      expect([todayTask.status, planItem.task.status, planItem.status], `${name}: Today and This week agree`).toEqual(['done', 'done', 'done']);
      // 4. Results measured: the overtime test, four weeks of data after the change, closed by the proof loop.
      const w = await startWindow(db, v, { roomId, lever: 'overtime' });
      await commitChecked(db, v, { roomId, kind: 'toast', rows: [summary({ weeks: 17, end: Date.UTC(2026, 10, 22), otCut: CUT })], attempt: `weeks-${randomUUID().slice(0, 8)}` });
      await runProofLoop(db, org.id, NOW);
      const [closed] = (await listWindows(db, org.id, null, NOW)).filter((x) => x.id === w.id);
      expect(closed!.status, `${name}: the test verified`).toBe('verified');
      PERIOD = periodOf(new Date(new Date(closed!.closedAt!).getTime() + 864e5));
      // Realized and projected stay apart: the verified run-rate is banked; the plan's next estimate is never added to it.
      const realized = await weekSummary(db, v, roomId, NOW);
      expect(realized.view.banked.liveCount, name).toBe(1);
      expect(realized.view.banked.week, name).toBeGreaterThan(0);
      // 5. Books: before they arrive, the month awaits them; then the accountant's figures (Bayview's books show 60%).
      const draft = await draftInvoice(db, org.id, PERIOD);
      const [shown] = (await listInvoices(db, org.id)).filter((i) => i.period === PERIOD);
      expect(shown!.books, `${name}: awaiting books, nothing reconciled yet`).toMatchObject({ pendingLines: 1, confirmedReconciledCents: 0 });
      await expect(saveAction(db, v, { roomId: '', key: 'billing', value: { status: 'approved', period: PERIOD } }), `${name}: approval waits for the books`).rejects.toThrow(/Enter what your books show/);
      const acc = (draft.accruals as { windowId: string; opCents: number }[])[0]!;
      const booksCents = Math.round(acc.opCents * booksShare);
      await saveAction(db, v, { roomId: '', key: 'billing.books', value: { [PERIOD]: { [acc.windowId]: booksCents } } });
      await draftInvoice(db, org.id, PERIOD); // "Recalculate": the stored draft reads the books
      const [checked] = (await listInvoices(db, org.id)).filter((i) => i.period === PERIOD);
      expect(checked!.books, name).toMatchObject({ pendingLines: 0, confirmedReconciledCents: booksCents, unsupportedByBooksCents: acc.opCents - booksCents });
      // 6. Accountant approval, then the owner finalizes.
      await saveAction(db, v, { roomId: '', key: 'billing', value: { status: 'approved', period: PERIOD } });
      const fin = await finalizeInvoice(db, v, PERIOD);
      expect([fin.status, fin.reconciledCents], name).toEqual(['final', booksCents]);
      // 7. A corrected source record (the latest Toast week re-sent with a lower guest spend) is rechecked: the event is
      //    handled (Mise re-reads the group, tasks are checked again) and the guardrail check reads the corrected data.
      const before = await db.select().from(events).where(eq(events.orgId, org.id));
      await commitChecked(db, v, { roomId, kind: 'toast', rows: [summary({ weeks: 17, end: Date.UTC(2026, 10, 22), otCut: CUT, seed: 8 })], attempt: `fix-${randomUUID().slice(0, 8)}` });
      await drainEvents(db, { orgId: org.id, now: NOW });
      const evs = await db.select().from(events).where(eq(events.orgId, org.id));
      expect(evs.length, `${name}: the correction raised an event`).toBeGreaterThan(before.length);
      expect(evs.every((e) => e.status === 'done'), `${name}: every event handled`).toBe(true);
      const re = await runReverify(db, org.id, NOW);
      expect(re.checked, `${name}: the guardrails were read again`).toBeGreaterThan(0);
      // The finalized invoice never moves.
      const [still] = (await listInvoices(db, org.id)).filter((i) => i.period === PERIOD);
      expect([still!.status, still!.totalCents, still!.reconciledCents], name).toEqual(['final', fin.totalCents, fin.reconciledCents]);
      (manifest.groups as Record<string, unknown>)[org.id] = { name, snapshot: await snapshot(db, org.id), reverify: re };
    }
    // The known point to restore to.
    const [{ lsn }] = await sql`select pg_create_restore_point('month_end_closed')::text as lsn`;
    manifest.restorePoint = { name: 'month_end_closed', lsn };
    manifest.period = PERIOD;
    await sql`select pg_switch_wal()`;
    writeFileSync(MANIFEST, JSON.stringify(manifest, null, 1));
    // After the known point: damage the kind a bad write or deploy does (one group's invoice and test edited, the other's task deleted).
    const ids = Object.keys(manifest.groups as object);
    await db.update(invoices).set({ status: 'draft', totalCents: 0 }).where(eq(invoices.orgId, ids[0]!));
    await db.update(testWindows).set({ status: 'reversed', bookedCents: 0 }).where(eq(testWindows.orgId, ids[0]!));
    await unlocked(db, taskEvents, () => db.delete(taskEvents).where(eq(taskEvents.orgId, ids[1]!)));
    await db.delete(tasks).where(eq(tasks.orgId, ids[1]!));
    await db.insert(auditLog).values({ orgId: ids[1]!, userId: null, action: 'staging.damage', detail: { after: 'month_end_closed' } });
    await sql`select pg_switch_wal()`;
  }, 600_000);

  it.runIf(phase === 'verify')('after the restore, both restaurants read exactly as they did at the known point', async () => {
    const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8')) as { period: string; groups: Record<string, { name: string; snapshot: unknown }> };
    PERIOD = manifest.period;
    for (const [orgId, g] of Object.entries(manifest.groups)) {
      expect(JSON.parse(JSON.stringify(await snapshot(db, orgId))), g.name).toEqual(g.snapshot);
      // Nothing written after the point survived.
      expect(await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'staging.damage'))), g.name).toHaveLength(0);
      // The pages read it back: the invoice final with its books split, the verified test, the done task.
      const [inv] = (await listInvoices(db, orgId)).filter((i) => i.period === PERIOD);
      expect([inv!.status, inv!.books.pendingLines], g.name).toEqual(['final', 0]);
      expect((await listWindows(db, orgId, null, NOW)).some((w) => w.status === 'verified'), g.name).toBe(true);
    }
  }, 300_000);
});

void vi;
