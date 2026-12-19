// The ledger (release record B6.1): every line of every final invoice as one locked row, written when the invoice
// is finalized. A credit is applied once per reversed result and month (the database refuses a second), and a
// group's balances come from ledgerBalance alone.
import { and, asc, eq } from 'drizzle-orm';

import type { Db } from './db/client';
import { ledgerEntries } from './db/schema';

type Line = { kind: string; label: string; cents: number; windowId?: string; sourcePeriod?: string };

/** Write a final invoice's lines into the ledger, inside the transaction that finalizes it. A credit already applied throws. */
export async function postInvoice(tx: Db, inv: { id: string; orgId: string; period: string; lines: unknown }) {
  const lines = (Array.isArray(inv.lines) ? inv.lines : []) as Line[];
  if (!lines.length) return 0;
  await tx.insert(ledgerEntries).values(lines.map((l, i) => ({
    orgId: inv.orgId, invoiceId: inv.id, period: inv.period, kind: l.kind, line: i, label: l.label ?? '', cents: l.cents,
    windowId: l.windowId ?? null, sourcePeriod: l.kind === 'credit' ? l.sourcePeriod ?? null : null,
  })));
  return lines.length;
}

/** What a group has been billed and credited, from the ledger alone. */
export async function ledgerBalance(db: Db, orgId: string, { through }: { through?: string } = {}) {
  const rows = await db.select().from(ledgerEntries).where(eq(ledgerEntries.orgId, orgId)).orderBy(asc(ledgerEntries.period), asc(ledgerEntries.line));
  const upto = rows.filter((r) => !through || r.period <= through);
  const sum = (k?: string) => upto.filter((r) => !k || r.kind === k).reduce((s, r) => s + r.cents, 0);
  return { subscriptionCents: sum('subscription'), feeCents: sum('fee'), creditCents: sum('credit'), netCents: sum(), entries: upto.length };
}

/** The credits already applied for one result, by the month whose fee each returned. */
export async function creditsApplied(db: Db, orgId: string, windowId: string) {
  return db.select({ sourcePeriod: ledgerEntries.sourcePeriod, period: ledgerEntries.period, cents: ledgerEntries.cents })
    .from(ledgerEntries).where(and(eq(ledgerEntries.orgId, orgId), eq(ledgerEntries.windowId, windowId), eq(ledgerEntries.kind, 'credit')));
}
