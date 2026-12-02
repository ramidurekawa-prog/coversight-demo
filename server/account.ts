// A person's own account, apart from any group: finishing a new account
// (their name and their workspace) and clearing old recovery secrets.
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from './db/client';
import { memberships, outbox, users, verifications } from './db/schema';
import { InputError } from './org';
import { AuthError } from './session';

const setupBody = z.object({
  name: z.string().trim().min(1).max(80),
  group: z.string().trim().min(2).max(80).nullable().optional(),
});

/**
 * A new account after its address was proved: their name, and one private
 * sample workspace named for their group. A retry (double tap, dropped
 * connection) finds the workspace it already made and returns it. A person who
 * joined by invite already has a group, so no sample is made for them.
 */
export async function setupAccount(db: Db, userId: string, anonymous: boolean, input: unknown) {
  if (anonymous) throw new AuthError(403, 'Create an account first. Sample guests can’t.');
  const p = setupBody.safeParse(input);
  if (!p.success) throw new InputError(p.error.issues[0]?.path[0] === 'name' ? 'Add your name.' : 'Add your restaurant group’s name (2 characters or more).');
  return db.transaction(async (t) => {
    const tx = t as unknown as Db;
    // The same lock the first page load takes (server/session.ts), so the two can never make two workspaces.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}))`);
    await tx.update(users).set({ name: p.data.name, updatedAt: new Date() }).where(eq(users.id, userId));
    const [m] = await tx.select({ orgId: memberships.orgId }).from(memberships).where(eq(memberships.userId, userId)).limit(1);
    if (m) return { orgId: m.orgId, created: false };
    if (!p.data.group) throw new InputError('Add your restaurant group’s name (2 characters or more).');
    const { createSampleOrg } = await import('./org');
    const org = await createSampleOrg(tx, { ownerId: userId, name: p.data.group, inTx: true });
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
