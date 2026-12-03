// The way inputs were read before B9.1, kept as the reference the SQL reads
// are held to (tests/input-reads.test.ts). It loads a group's whole history
// and picks in memory, which is the thing the server no longer does. Do not
// "fix" or speed this up: it is only useful while it stays the old rule.
//   - the newest live entry per room and kind, by time;
//   - except where a pointer (input_heads) names a live entry: then that one.
// With `scope`, the same rule runs on those rooms' rows only.
import { desc, eq } from 'drizzle-orm';

import { KIND_LABEL } from '../../lib/data/apply.js';
import type { Db } from '../../server/db/client';
import { inputHeads, inputs } from '../../server/db/schema';

type Json = Record<string, unknown>;
const dateLabel = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Los_Angeles' });
const stampLabel = (d: Date) => d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });
const entryOf = (r: typeof inputs.$inferSelect, version: number | null): Json => ({ rows: r.rows, date: dateLabel(r.createdAt), at: r.createdAt.toISOString(), label: KIND_LABEL[r.kind as keyof typeof KIND_LABEL], n: (r.rows as unknown[]).length, id: r.id, version, ...(r.opts ? { opts: r.opts } : {}) });

export async function loadInputsReference(db: Db, orgId: string, scope: string[] | null = null) {
  const every = await db.select().from(inputs).where(eq(inputs.orgId, orgId)).orderBy(desc(inputs.createdAt));
  const rows = every.filter((r) => !scope || scope.includes(r.roomId));
  const heads = (await db.select().from(inputHeads).where(eq(inputHeads.orgId, orgId))).filter((h) => !scope || scope.includes(h.roomId));
  const versions = new Map(heads.map((h) => [`${h.roomId}|${h.kind}`, h.version]));
  const current: Record<string, Record<string, Json>> = {};
  for (const r of [...rows].reverse()) {
    if (r.undone) continue;
    current[r.roomId] ??= {};
    current[r.roomId]![r.kind] = entryOf(r, versions.get(`${r.roomId}|${r.kind}`) ?? null);
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const h of heads) {
    const r = h.inputId ? byId.get(h.inputId) : undefined;
    if (!r || r.undone) continue;
    current[r.roomId] ??= {};
    current[r.roomId]![r.kind] = entryOf(r, h.version);
  }
  const log = rows.slice(0, 50).map((r) => ({ id: r.id, kind: r.kind, room: r.roomId, at: stampLabel(r.createdAt), rows: (r.rows as unknown[]).length, summary: r.summary, undone: r.undone }));
  return { inputs: current, log };
}
