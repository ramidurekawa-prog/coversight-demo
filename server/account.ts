// A person's own account, apart from any group: finishing a new account
// (their name and their workspace) and clearing old recovery secrets.
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from './db/client';
import { memberships, outbox, snapshots, users, verifications } from './db/schema';
import { LEGAL_KIND, legalTerms } from '../lib/legal.js';
import { InputError } from './org';
import { AuthError } from './session';

const setupBody = z.object({
  name: z.string().trim().min(1).max(80),
  group: z.string().trim().min(2).max(80).nullable().optional(),
  /* The restaurant's seats, asked only when new groups start as the person's own (OWN_DATA_GROUPS=1). */
  seats: z.number().int().min(1).max(2000).nullable().optional(),
  /* The terms version the person ticked (lib/legal.js), asked only once Coversight has set one. */
  agreed: z.string().trim().max(40).nullable().optional(),
});

/** New groups start as the person's own restaurant, empty, instead of a copy of the sample (B3.1g2, decided 2026-12-02). */
export const ownGroups = () => process.env.OWN_DATA_GROUPS === '1';

/**
 * A new account after its address was proved: their name, and one private
 * sample workspace named for their group (or, with OWN_DATA_GROUPS=1, their
 * own empty restaurant, with its seats). A retry (double tap, dropped
 * connection) finds the workspace it already made and returns it. A person who
 * joined by invite already has a group, so no sample is made for them.
 */
export async function setupAccount(db: Db, userId: string, anonymous: boolean, input: unknown) {
  if (anonymous) throw new AuthError(403, 'Create an account first. Sample guests can’t.');
  const p = setupBody.safeParse(input);
  if (!p.success) throw new InputError(p.error.issues[0]?.path[0] === 'name' ? 'Add your name.' : 'Add your restaurant group’s name (2 characters or more).');
  // Once Coversight has published its terms (lib/legal.js), nobody finishes setup without ticking them, and the yes is kept.
  const legal = legalTerms(process.env);
  if (legal && p.data.agreed !== legal.version) throw new InputError('Tick the box to agree to the terms and privacy policy.');
  const agreed = async (tx: Db, orgId: string) => {
    if (!legal) return;
    const data = { version: legal.version, at: new Date().toISOString() };
    await tx.insert(snapshots).values({ orgId, roomId: userId, kind: LEGAL_KIND, data })
      .onConflictDoUpdate({ target: [snapshots.orgId, snapshots.roomId, snapshots.kind], set: { data, at: new Date() } });
  };
  return db.transaction(async (t) => {
    const tx = t as unknown as Db;
    // The same lock the first page load takes (server/session.ts), so the two can never make two workspaces.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}))`);
    await tx.update(users).set({ name: p.data.name, updatedAt: new Date() }).where(eq(users.id, userId));
    const [m] = await tx.select({ orgId: memberships.orgId }).from(memberships).where(eq(memberships.userId, userId)).limit(1);
    if (m) { await agreed(tx, m.orgId); return { orgId: m.orgId, created: false }; }
    if (!p.data.group) throw new InputError('Add your restaurant group’s name (2 characters or more).');
    if (ownGroups()) {
      /* Their own restaurant, named as they typed it, with nothing in it: the first thing they see is where to drop
         their files (Getting started). The sample is still one tap away from the sign-in screen. */
      if (!p.data.seats) throw new InputError('Add how many seats your restaurant has.');
      const { createOwnOrg } = await import('./team');
      const org = await createOwnOrg(tx, userId, { name: p.data.group, rooms: [{ name: p.data.group.slice(0, 60), seats: p.data.seats }] }, { blank: true });
      await agreed(tx, org.id);
      return { orgId: org.id, created: true, own: true };
    }
    const { createSampleOrg } = await import('./org');
    const org = await createSampleOrg(tx, { ownerId: userId, name: p.data.group, inTx: true });
    await agreed(tx, org.id);
    return { orgId: org.id, created: true };
  });
}

const RESET_LINK = /reset-password\/([A-Za-z0-9_-]{10,})/g;
export const SCRUBBED = 'Removed for security: password reset links are sent straight to the person and never kept here.';

/**
 * Reset links used to be queued in a group's outbox, where its owners and
 * admins could read them. This takes every one out, ends any of those links
 * that still work, and stops any not yet sent. Safe to run again.
 */
export async function scrubResetSecrets(db: Db) {
  const rows = await db.select({ id: outbox.id, body: outbox.body, status: outbox.status }).from(outbox).where(and(eq(outbox.kind, 'password-reset'), sql`${outbox.body} <> ${SCRUBBED}`));
  const tokens = [...new Set(rows.flatMap((r) => [...r.body.matchAll(RESET_LINK)].map((m) => m[1]!)))];
  const ended = tokens.length
    ? await db.delete(verifications).where(inArray(verifications.identifier, tokens.map((t) => `reset-password:${t}`))).returning({ id: verifications.id })
    : [];
  for (const r of rows) {
    const unsent = r.status === 'queued' || r.status === 'held';
    await db.update(outbox).set({ body: SCRUBBED, ...(unsent ? { status: 'skipped', error: 'Reset links are no longer sent from the outbox.' } : {}) }).where(eq(outbox.id, r.id));
  }
  return { rows: rows.length, linksEnded: ended.length };
}

/** Any reset link still waiting in Better Auth's store (for tests and the release check). */
export async function openResetLinks(db: Db) {
  return (await db.select({ id: verifications.id }).from(verifications).where(like(verifications.identifier, 'reset-password:%'))).length;
}
