// The daily AI allowance (server/ai/claude.ts aiAllowance): reserved under one lock, so calls at the same
// moment never both take the last place, and one person cannot spend a real group's whole day.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { AI_DAILY, AI_HOLD_MS, AI_PER_PERSON, aiAllowance } from '../server/ai/claude';
import type { Db } from '../server/db/client';
import { auditLog, orgs, users, verifications } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { freshDb } from './helpers/db';

let db: Db;
let orgId: string;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'O', email: 'o@example.com' });
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});

const answered = (n: number, userId = 'u1', action = 'sous.ask') =>
  db.insert(auditLog).values(Array.from({ length: n }, () => ({ orgId, userId, action, detail: { engine: 'ai' } })));

describe('the daily AI allowance', () => {
  it('calls at the same moment never pass the limit: holds not yet logged count', async () => {
    const max = AI_DAILY.ask.sample;
    const holds = await Promise.all(Array.from({ length: max + 10 }, () => aiAllowance(db, orgId, 'ask', 'u1')));
    expect(holds.filter(Boolean)).toHaveLength(max);
    // One more is refused while all of them are still out.
    expect(await aiAllowance(db, orgId, 'ask', 'u1')).toBeNull();
  });

  it('a call that finishes without an AI answer gives its place back', async () => {
    const max = AI_DAILY.ask.sample;
    for (let i = 0; i < max * 2; i++) {
      const h = await aiAllowance(db, orgId, 'ask', 'u1');
      expect(h).not.toBeNull();
      await h!.done();
      await h!.done(); // twice is the same as once
    }
    expect(await db.select().from(verifications).where(eq(verifications.identifier, `aihold:${orgId}:ask`))).toHaveLength(0);
  });

  it('answers already in the audit log count, as before', async () => {
    await answered(AI_DAILY.ask.sample - 1);
    const last = await aiAllowance(db, orgId, 'ask', 'u1');
    expect(last).not.toBeNull();
    expect(await aiAllowance(db, orgId, 'ask', 'u1')).toBeNull();
    await answered(1);
    await last!.done();
    expect(await aiAllowance(db, orgId, 'ask', 'u1')).toBeNull();
    // A built-in answer is not an AI call and never counts.
    expect(await aiAllowance(db, orgId, 'mise')).not.toBeNull();
  });

  it('a hold never given back stops counting once it expires', async () => {
    const max = AI_DAILY.mise.sample;
    for (let i = 0; i < max; i++) expect(await aiAllowance(db, orgId, 'mise')).not.toBeNull();
    expect(await aiAllowance(db, orgId, 'mise')).toBeNull();
    await db.update(verifications).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(verifications.identifier, `aihold:${orgId}:mise`));
    expect(await aiAllowance(db, orgId, 'mise')).not.toBeNull();
    expect(AI_HOLD_MS).toBeGreaterThan(45_000); // longer than askClaude's default timeout
  });

  it('in a real group one person stops at their share; the rest of the team carries on', async () => {
    await db.update(orgs).set({ sample: false }).where(eq(orgs.id, orgId));
    const mine = AI_PER_PERSON.ask!;
    expect(mine).toBeLessThan(AI_DAILY.ask.real);
    await answered(mine - 1, 'u1');
    const last = await aiAllowance(db, orgId, 'ask', 'u1');
    expect(last).not.toBeNull();
    expect(await aiAllowance(db, orgId, 'ask', 'u1')).toBeNull();
    expect(await aiAllowance(db, orgId, 'ask', 'u2')).not.toBeNull();
    // The room's own calls (the brief) have no per-person share.
    expect(await aiAllowance(db, orgId, 'brief')).not.toBeNull();
  });

  it('two groups never share an allowance', async () => {
    const other = (await createSampleOrg(db, { ownerId: 'u1' })).id;
    await answered(AI_DAILY.ask.sample);
    expect(await aiAllowance(db, orgId, 'ask', 'u1')).toBeNull();
    expect(await aiAllowance(db, other, 'ask', 'u1')).not.toBeNull();
  });
});
