// Every table that holds a group's rows has a written storage rule (how long
// it is kept, whether the owner's export carries it), and the rule matches
// the code that enforces it (docs/STORAGE.md).
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it } from 'vitest';

import { CHILD_TABLES, KEEP, STORAGE } from '../lib/data/storage-policy.js';
import { KEEP_DAYS } from '../lib/data/page/daily.js';
import type { Db } from '../server/db/client';
import * as schema from '../server/db/schema';
import { dailyDays, dailyNotes, posDays, securityEvents, serviceLive, staffConnections, toastConnections, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { SYNC } from '../server/pos-sync';
import { exportOrg } from '../server/team';
import { freshDb } from './helpers/db';

const tables = (Object.values(schema) as unknown[])
  .filter((t) => !!t && typeof t === 'object' && Symbol.for('drizzle:IsDrizzleTable') in (t as object))
  .map((t) => getTableConfig(t as PgTable));
const orgTables = tables.filter((c) => c.columns.some((col) => col.name === 'org_id' || col.name === 'organization_id')).map((c) => c.name);

/** Where each exported table lands in the export. */
const EXPORTED_AS: Record<string, string> = {
  rooms: 'rooms', memberships: 'members', room_data: 'roomData', inputs: 'inputs', actions: 'decisions', audit_log: 'auditLog',
  test_windows: 'testWindows', test_results: 'testResults', ledger_entries: 'ledger', snapshots: 'snapshots', tasks: 'tasks', notifications: 'notifications', outbox: 'emails', invoices: 'invoices',
  toast_connections: 'connections', pos_days: 'posDays', linked_sources: 'linkedSources', agent_proposals: 'agentProposals',
  meeting_sessions: 'meetings', meeting_actions: 'meetingActions', daily_days: 'dailyDays', daily_notes: 'dailyNotes', service_live: 'serviceLive',
  staff_connections: 'connections', org_security: 'security', security_events: 'securityLog',
  task_events: 'taskEvents', forecast_issues: 'forecastIssues', data_egress: 'dataSent', audit_seals: 'seals',
};

describe('storage policy', () => {
  it('names every table that holds a group’s rows, and nothing else', () => {
    expect(orgTables.length).toBeGreaterThan(25);
    expect(Object.keys(STORAGE).sort()).toEqual([...orgTables].sort());
    for (const [t, parent] of Object.entries(CHILD_TABLES)) {
      expect(tables.some((c) => c.name === t)).toBe(true);
      expect(STORAGE[parent as keyof typeof STORAGE]).toBeTruthy();
    }
    for (const [t, rule] of Object.entries(STORAGE)) {
      expect(['all', 'some', 'no'], t).toContain(rule.export);
      expect(rule.why.length, t).toBeGreaterThan(10);
      expect(rule.keep === null || rule.by !== null, `${t}: a limit says where it is enforced`).toBe(true);
    }
  });

  it('keeps the limits the code enforces', () => {
    expect(STORAGE.pos_days.keep).toBe(SYNC.keepDays);
    expect(STORAGE.daily_days.keep).toBe(KEEP_DAYS);
    expect(KEEP.originalYears).toBe(7);
  });
});

describe('the owner’s export', () => {
  let db: Db;
  let orgId: string;
  const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });

  beforeEach(async () => {
    db = await freshDb();
    await db.insert(users).values([{ id: 'u1', name: 'Owner', email: 'owner@example.com' }]);
    orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  });

  it('carries every table the policy says it does', async () => {
    const out = (await exportOrg(db, owner())) as unknown as Record<string, unknown>;
    for (const [t, rule] of Object.entries(STORAGE)) {
      if (rule.export === 'no') {
        expect(EXPORTED_AS[t], t).toBeUndefined();
        continue;
      }
      expect(EXPORTED_AS[t], `${t} has a place in the export`).toBeTruthy();
      expect(out, t).toHaveProperty(EXPORTED_AS[t]!);
    }
  });

  it('includes the POS days, summaries, notes and live counts, and leaves out secrets, account ids and IPs', async () => {
    const day = '2026-11-30';
    await db.insert(posDays).values({ orgId, roomId: 'oakland', day, items: [{ Item: 'Salmon' }], orders: [], time: [], payments: [] });
    await db.insert(dailyDays).values({ orgId, roomId: 'oakland', day, source: 'toast-api', summary: { net: 4100 } });
    await db.insert(dailyNotes).values({ orgId, roomId: 'oakland', day, text: 'rain', userId: 'u1', author: 'Owner' });
    await db.insert(serviceLive).values({ orgId, roomId: 'oakland', day, slots: [4, 6] });
    await db.insert(toastConnections).values({ orgId, host: 'https://ws-api.toasttab.com', clientId: 'client-xyz-123', secretSealed: 'sealed-secret-abc', restaurants: [{ guid: 'g1', roomId: 'oakland', name: 'Oakland' }] });
    await db.insert(staffConnections).values({ orgId, companyId: 'company-777', tokenSealed: 'sealed-token-def', locations: [{ locationId: 'l1', roomId: 'oakland', name: 'Oakland' }] });
    await db.insert(securityEvents).values({ orgId, userId: 'u1', action: 'sign-in', device: 'Chrome on Mac', ip: '203.0.113.9' });

    const out = await exportOrg(db, owner());
    expect(out.format).toBe('coversight-export/v5');
    expect(out.posDays).toEqual([expect.objectContaining({ roomId: 'oakland', day, items: [{ Item: 'Salmon' }] })]);
    expect(out.dailyDays).toEqual([expect.objectContaining({ day, summary: { net: 4100 } })]);
    expect(out.dailyNotes).toEqual([expect.objectContaining({ text: 'rain', author: 'Owner' })]);
    expect(out.serviceLive).toEqual([expect.objectContaining({ slots: [4, 6] })]);
    expect(out.connections.toast).toMatchObject({ restaurants: [{ guid: 'g1' }] });
    expect(out.connections.sevenShifts).toMatchObject({ locations: [{ locationId: 'l1' }] });
    expect(out.securityLog).toEqual([expect.objectContaining({ action: 'sign-in', device: 'Chrome on Mac' })]);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/client-xyz-123|sealed-secret-abc|company-777|sealed-token-def|203\.0\.113\.9/);
  });
});
