// What leaves Coversight for an outside service (docs/GOVERNANCE.md, "Where data goes").
//
//   aiAllowed()   the owner's yes or no to AI reading this group's data (`data.ai`; yes until an owner says no)
//   noteEgress()  one locked line per send: who got it, what for, its size and a fingerprint, never the content
//
// Every AI call passes both, inside askClaude() (server/ai/claude.ts) and hearAudio() (server/hear.ts), so no caller
// can forget. The line is written after the send; if it can't be, the answer still goes back and the server log says so.
import { createHash } from 'node:crypto';

import { and, desc, eq } from 'drizzle-orm';

import { aiAllowedBy, PROVIDERS } from '../lib/data/governance.js';
import type { Db } from './db/client';
import { actions, dataEgress } from './db/schema';

export type ProviderId = keyof typeof PROVIDERS;
/** Whose data a call carries. Required on every AI call. */
export type ForGroup = { db: Db; orgId: string };

/** The owner's saved choice, or null when they never made one (AI is on). */
export async function aiChoice(db: Db, orgId: string): Promise<unknown> {
  const [row] = await db.select({ value: actions.value }).from(actions)
    .where(and(eq(actions.orgId, orgId), eq(actions.roomId, ''), eq(actions.key, 'data.ai'))).orderBy(desc(actions.at), desc(actions.id)).limit(1);
  return row?.value ?? null;
}
export const aiAllowed = async (db: Db, orgId: string) => aiAllowedBy(await aiChoice(db, orgId));

export async function noteEgress({ db, orgId }: ForGroup, provider: ProviderId, purpose: string, sent: string | Uint8Array, ok: boolean, size?: number) {
  const bytes = size ?? (typeof sent === 'string' ? Buffer.byteLength(sent) : sent.byteLength);
  await db.insert(dataEgress).values({ orgId, provider, purpose, bytes, sha256: createHash('sha256').update(sent).digest('hex'), ok })
    .catch((e: unknown) => console.error(`[egress] a send to ${provider} (${purpose}) could not be logged:`, e instanceof Error ? e.message : e));
}
