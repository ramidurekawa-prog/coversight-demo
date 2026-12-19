// Invoices: drafted monthly from verified tests, finalized by the owner once
// the accountant has approved that month's package, then delivered to Stripe
// when STRIPE_SECRET_KEY is set.
//
// Finalizing and delivering are separate. Finalizing is ours: one transaction
// freezes the invoice, records the audit and queues delivery. Delivery is
// Stripe's: it resumes from saved progress, sends an Idempotency-Key on every
// call, and retries with backoff from every scheduled job run, so a timeout
// or a refusal never leaves a half-made Stripe invoice or a duplicate one.
// A call whose answer never came is marked uncertain in the saved progress,
// and the next run reads Stripe before it sends anything again.
import { and, desc, eq, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';

import { beforeReversal, booksSplit, buildInvoice, creditSource, DEFAULT_PRICING, isPeriod, packageKey, SHADOW_DAYS, shadowMonth, utcDay } from '../lib/data/billing.js';
import type { Db } from './db/client';
import { postInvoice } from './ledger';
import { actions, auditLog, dailyDays, inputs, invoices, memberships, orgs, posDays, rooms, testWindows, users } from './db/schema';
import { notify } from './notify';
import { InputError } from './org';
import { AuthError, can, type Viewer } from './session';

type Pricing = { perRoomMonthlyCents: number; feePct: number };
type Accrual = { windowId: string; period: string; days: number; from: number; to: number; cents: number; feePct?: number };

export async function latestGroupAction<T>(db: Db, orgId: string, key: string): Promise<T | null> {
  const [row] = await db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, ''), eq(actions.key, key))).orderBy(desc(actions.at)).limit(1);
  return (row?.value as T) ?? null;
}

export async function pricingFor(db: Db, orgId: string): Promise<Pricing> {
  return { ...DEFAULT_PRICING, ...((await latestGroupAction<Pricing>(db, orgId, 'pricing')) ?? {}) };
}

type Line = { kind: string; label: string; cents: number; windowId?: string; sourcePeriod?: string };

/**
 * The UTC day the group's first data arrived: the earliest entry saved on
 * Data, Toast day synced or daily day built. Null while there is none. The
 * subscription starts here (SUBSCRIPTION_FROM in lib/data/billing.js).
 */
export async function firstDataDay(db: Db, orgId: string): Promise<number | null> {
  const [a] = await db.select({ at: sql<Date | string | null>`min(${inputs.createdAt})` }).from(inputs).where(and(eq(inputs.orgId, orgId), eq(inputs.undone, false)));
  const [b] = await db.select({ at: sql<Date | string | null>`min(${posDays.fetchedAt})` }).from(posDays).where(eq(posDays.orgId, orgId));
  const [c] = await db.select({ at: sql<Date | string | null>`min(${dailyDays.builtAt})` }).from(dailyDays).where(eq(dailyDays.orgId, orgId));
  const days = [a?.at, b?.at, c?.at].filter((x) => x != null).map((x) => utcDay(x as Date));
  return days.length ? Math.min(...days) : null;
}

/** What the accountant entered from the books for one month: { [windowId]: cents } (the `billing.books` key). */
export async function booksFor(db: Db, orgId: string, period: string): Promise<Record<string, number>> {
  return (await latestGroupAction<Record<string, Record<string, number>>>(db, orgId, 'billing.books'))?.[period] ?? {};
}

/**
 * Recalculate a month's draft (a final invoice never changes). Credits are
 * worked out against what earlier final invoices billed, at the rate each one
 * charged, less what later final invoices already returned.
 */
/** What one month's invoice comes to right now. Reads only: nothing is stored. A final invoice is returned as it was finalized. */
async function computeInvoice(db: Db, orgId: string, period: string, untilDay = Infinity) {
  if (!isPeriod(period)) throw new InputError('period must be YYYY-MM');
  const [existing] = await db.select().from(invoices).where(and(eq(invoices.orgId, orgId), eq(invoices.period, period)));
  if (existing?.status === 'final') return { existing, values: null, extra: null };
  const roomCount = (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.orgId, orgId))).filter((r) => r.id !== 'all').length;
  const ws = await db.select().from(testWindows).where(and(eq(testWindows.orgId, orgId), inArray(testWindows.status, ['verified', 'reversed'])));
  const finals = await db.select({ period: invoices.period, accruals: invoices.accruals, lines: invoices.lines, pricing: invoices.pricing }).from(invoices)
    .where(and(eq(invoices.orgId, orgId), eq(invoices.status, 'final'), ne(invoices.period, period)));
  const pricing = await pricingFor(db, orgId);
  const inv = buildInvoice({
    period, rooms: roomCount, pricing, books: await booksFor(db, orgId, period), dataFrom: await firstDataDay(db, orgId), untilDay,
    windows: ws.map((w) => ({ id: w.id, title: w.title, roomId: w.roomId, status: w.status, method: w.method, bookedCents: w.bookedCents, bookedCentsBeforeReversal: beforeReversal(w), closedAt: w.closedAt ?? undefined, reversedAt: w.reversedAt, accrualPauses: (w.guard as { accrualPauses?: unknown } | null)?.accrualPauses ?? [] })),
    // Each billed accrual keeps the fee rate its own invoice charged.
    billed: finals.flatMap((f) => (f.accruals as Accrual[]).map((a) => ({ ...a, feePct: (a as Accrual & { feePct?: number }).feePct ?? (f.pricing as Pricing).feePct }))),
    credited: finals.flatMap((f) => (f.lines as Line[]).filter((l) => l.kind === 'credit' && l.windowId).map((l) => ({ windowId: l.windowId!, sourcePeriod: creditSource(l), cents: -l.cents }))),
  });
  // Shown beside the invoice, never stored on it: what accrued, what can't reach a fee, and what the books cut (lib/data/billing.js ledgerSplit).
  const extra = { ledger: inv.ledger, shownOnly: inv.shownOnly, books: booksSplit(inv.accruals) };
  return { existing: existing ?? null, values: { lines: inv.lines, accruals: inv.accruals, pricing, reconciledCents: inv.reconciledCents, totalCents: inv.totalCents }, extra };
}

/**
 * The invoices to show, with this month so far worked out fresh. A look at
 * Billing stores nothing: the month's draft row is written by the monthly
 * job, by "Recalculate" and by finalizing, never by a read.
 */
export async function previewInvoices(db: Db, orgId: string, period: string, now = new Date()) {
  const list = await listInvoices(db, orgId);
  // A month still under way is worked out to today (savings accrue by day), never ahead of it.
  const { existing, values, extra } = await computeInvoice(db, orgId, period, utcDay(now) + 1);
  if (!values) return list; // already final
  if (existing) return list.map((i) => (i.id === existing.id ? { ...i, ...values, ...extra } : i));
  // Not stored yet: shown as a draft that exists only in this reply.
  return [{ id: `preview:${period}`, orgId, period, status: 'draft' as const, ...values, ...extra, unsaved: true }, ...list].sort((a, b) => (a.period < b.period ? 1 : -1));
}

export async function draftInvoice(db: Db, orgId: string, period: string) {
  const { existing, values: computed } = await computeInvoice(db, orgId, period);
  if (!computed) return existing!;
  const values = { ...computed, updatedAt: new Date() };
  if (existing) {
    // Only a draft is rewritten: a look at Billing racing a finalize can never change a final invoice.
    const [row] = await db.update(invoices).set(values).where(and(eq(invoices.id, existing.id), eq(invoices.status, 'draft'))).returning();
    if (row) return row;
  } else {
    const [row] = await db.insert(invoices).values({ orgId, period, ...values }).onConflictDoNothing({ target: [invoices.orgId, invoices.period] }).returning();
    if (row) return row;
  }
  const [now] = await db.select().from(invoices).where(and(eq(invoices.orgId, orgId), eq(invoices.period, period)));
  return now!;
}

/**
 * The accountant's approval of one month's package. It names the month and
 * carries the totals the server calculated when it was given, so it can't be
 * used for another month or for an invoice that changed afterwards.
 */
export type FrozenLine = { windowId: string; title: string; roomId: string; days: number; opCents: number; booksCents: number | null; cents: number };
export type PackageApproval = {
  status: string; period?: string; totalCents?: number; reconciledCents?: number;
  /** Set by the server: who decided, which approval of this month it is, and the package exactly as approved. */
  by?: { userId: string; name: string }; version?: number; lines?: { label: string; cents: number }[]; accruals?: FrozenLine[];
};

/**
 * Stamp a package decision on the server (never trusted from the browser):
 * every decision names the signed-in person who made it; an approval also
 * carries the month's draft as it stands now (totals, lines and each test's
 * lower bound against the books), and its version, the count of approvals of
 * that month so far. Every test on it needs a figure from the books first.
 */
export async function stampApproval(db: Db, v: Pick<Viewer, 'orgId' | 'userId'>, value: PackageApproval): Promise<PackageApproval> {
  const { totalCents: _t, reconciledCents: _r, by: _b, version: _v, lines: _l, accruals: _a, ...clean } = value;
  const [who] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, v.userId));
  const by = { userId: v.userId, name: (who?.name || who?.email || 'Signed-in user').slice(0, 80) };
  if (clean.status !== 'approved') return { ...clean, by };
  if (!isPeriod(clean.period)) throw new InputError('An approval must name the month it approves.');
  const draft = await draftInvoice(db, v.orgId, clean.period);
  if (draft.status === 'final') throw new InputError(`The ${clean.period} invoice is already final.`);
  const acc = draft.accruals as (Accrual & { title: string; roomId: string; opCents?: number; booksCents?: number | null })[];
  const missing = acc.filter((a) => a.booksCents == null).length;
  if (missing) throw new InputError(`Enter what your books show for ${missing === 1 ? 'the 1 saving' : `all ${missing} savings`} in ${clean.period} before approving.`);
  const earlier = await db.select({ value: actions.value }).from(actions).where(and(eq(actions.orgId, v.orgId), eq(actions.roomId, ''), eq(actions.key, 'billing')));
  const version = earlier.filter((r) => { const x = r.value as PackageApproval | null; return x?.status === 'approved' && x.period === clean.period; }).length + 1;
  return {
    ...clean, by, version, totalCents: draft.totalCents, reconciledCents: draft.reconciledCents,
    lines: (draft.lines as Line[]).map((l) => ({ label: l.label, cents: l.cents })),
    accruals: acc.map((a) => ({ windowId: a.windowId, title: a.title, roomId: a.roomId, days: a.days, opCents: a.opCents ?? a.cents, booksCents: a.booksCents ?? null, cents: a.cents })),
  };
}

/**
 * The invoices as a screen sees them. `deliveryProgress` (Stripe ids and
 * step marks) stays on the server; what it says a person needs is
 * `deliveryUncertain`: a call to Stripe went unanswered and the next run
 * checks Stripe before it sends anything again (B6.4).
 */
export const shown = ({ deliveryProgress, ...r }: InvoiceRow) => ({
  ...r, deliveryUncertain: !!(deliveryProgress as Progress | null)?.uncertain,
  // What the books support, from the invoice's own lines: a final invoice's are frozen, so its split is too (lib/data/billing.js booksSplit).
  books: booksSplit((r.accruals ?? []) as { opCents?: number; booksCents?: number | null; cents: number }[]),
});
export async function listInvoices(db: Db, orgId: string) {
  return (await db.select().from(invoices).where(eq(invoices.orgId, orgId)).orderBy(desc(invoices.period)).limit(36)).map(shown);
}

const form = (o: Record<string, string | number | undefined>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString();

type Step = 'customer' | 'invoice' | `item:${number}` | 'finalize';
/**
 * Where a delivery stands, kept in `delivery_progress`. `inflight` is written
 * before each call that makes something at Stripe and removed when the answer
 * is saved, so a run that died mid-call leaves it behind. `uncertain` means a
 * call left and we do not know whether Stripe acted on it: the next run reads
 * Stripe first and sends nothing until that read has answered.
 */
type Progress = {
  customer?: string; invoice?: string; items?: Record<string, string>; finalized?: boolean; url?: string | null;
  inflight?: { step: Step; at: string };
  uncertain?: { step: Step; at: string; why: string };
};
type StripeObject = { id?: string; status?: string; hosted_invoice_url?: string | null; amount?: number; description?: string | null; metadata?: Record<string, string> | null };
type StripeBody = StripeObject & { error?: { message?: string; type?: string } };
type StripeList = { data?: StripeObject[]; has_more?: boolean; error?: { message?: string } };

class StripeError extends Error {
  /**
   * @param retryable worth trying again without a person
   * @param uncertain the request may have reached Stripe and been acted on
   */
  constructor(message: string, readonly retryable: boolean, readonly uncertain = false) { super(message); }
}

const STRIPE_TIMEOUT_MS = 20_000;
const stripeHeaders = () => ({ authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}` });

/** A call that makes or changes something at Stripe. */
async function stripe(path: string, body: Record<string, string | number | undefined>, idempotencyKey: string, fetchImpl: typeof fetch): Promise<StripeBody & { id: string }> {
  let res: Response;
  try {
    res = await fetchImpl(`https://api.stripe.com/v1/${path}`, { method: 'POST', headers: { ...stripeHeaders(), 'content-type': 'application/x-www-form-urlencoded', 'idempotency-key': idempotencyKey }, body: form(body), signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS) });
  } catch (err) {
    // No answer: the request may still have arrived.
    throw new StripeError(`Couldn’t reach Stripe: ${err instanceof Error ? err.message : String(err)}`, true, true);
  }
  const json = (await res.json().catch(() => ({}))) as StripeBody;
  if (!res.ok) {
    // 5xx and 409 (the same key is still in flight) may have gone through; 429 was turned away and clears up on its own; other 4xx needs a person.
    const unsure = res.status === 409 || res.status >= 500;
    throw new StripeError(json.error?.message || `Stripe ${res.status}`, unsure || res.status === 429, unsure);
  }
  // Accepted, but the answer can't be read: something was made and we don't have its id.
  if (!json.id) throw new StripeError('Stripe’s answer could not be read.', true, true);
  return json as StripeBody & { id: string };
}

/** A read from Stripe. It makes nothing, so it carries no Idempotency-Key and a failure is never "uncertain". */
async function stripeGet<T>(path: string, fetchImpl: typeof fetch): Promise<T> {
  let res: Response;
  try {
    res = await fetchImpl(`https://api.stripe.com/v1/${path}`, { headers: stripeHeaders(), signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS) });
  } catch (err) {
    throw new StripeError(`Couldn’t reach Stripe: ${err instanceof Error ? err.message : String(err)}`, true);
  }
  const json = (await res.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!res.ok) throw new StripeError(json?.error?.message || `Stripe ${res.status}`, res.status === 409 || res.status === 429 || res.status >= 500);
  if (!json) throw new StripeError('Stripe’s answer could not be read.', true);
  return json;
}

const LIST_PAGES = 20;
/** Every row of a Stripe list, page by page. Stops with an error instead of guessing when there are too many to read. */
async function stripeList(path: string, params: Record<string, string | undefined>, fetchImpl: typeof fetch): Promise<StripeObject[]> {
  const out: StripeObject[] = [];
  let after: string | undefined;
  for (let page = 0; page < LIST_PAGES; page++) {
    const body = await stripeGet<StripeList>(`${path}?${form({ ...params, limit: 100, starting_after: after })}`, fetchImpl);
    if (!Array.isArray(body.data)) throw new StripeError('Stripe’s answer could not be read.', true);
    out.push(...body.data);
    after = body.data.at(-1)?.id;
    if (!body.has_more || !after) return out;
  }
  throw new StripeError('Stripe has more records than could be checked.', false);
}

/** Hours to wait after the nth failed attempt; after the last, delivery is marked failed. */
export const DELIVERY_BACKOFF_HOURS = [1, 4, 12, 24, 24];
const LEASE_MS = 10 * 60_000;

type InvoiceRow = typeof invoices.$inferSelect;
type InvoiceLine = { label: string; cents: number };
const itemText = (inv: InvoiceRow, l: InvoiceLine) => `${inv.period}: ${l.label}`;
const ownerEmail = async (db: Db, orgId: string) =>
  (await db.select({ email: users.email }).from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(and(eq(memberships.orgId, orgId), eq(memberships.role, 'owner'))).limit(1))[0]?.email;

/**
 * A call left and we don't know what Stripe did with it. Read Stripe and take
 * what it already has into `progress`, so the run that follows skips it
 * instead of sending it again. Reads only: it throws if Stripe can't be read,
 * and then nothing is sent.
 */
async function reconcile(db: Db, inv: InvoiceRow, progress: Progress, step: Step, fetchImpl: typeof fetch) {
  if (step === 'customer') {
    if (progress.customer) return;
    const [org] = await db.select().from(orgs).where(eq(orgs.id, inv.orgId));
    const meta = (org!.meta ?? {}) as Record<string, unknown>;
    if (meta.stripeCustomerId) return;
    const found = (await stripeList('customers', { email: await ownerEmail(db, inv.orgId) }, fetchImpl)).find((c) => c.id && c.metadata?.orgId === inv.orgId);
    if (!found) return;
    await db.update(orgs).set({ meta: { ...meta, stripeCustomerId: found.id } }).where(eq(orgs.id, inv.orgId));
    progress.customer = found.id;
  } else if (step === 'invoice') {
    if (progress.invoice || !progress.customer) return;
    const found = (await stripeList('invoices', { customer: progress.customer }, fetchImpl)).find((i) => i.id && i.metadata?.invoiceId === inv.id);
    if (found) progress.invoice = found.id;
  } else if (step === 'finalize') {
    if (progress.finalized || !progress.invoice) return;
    const found = await stripeGet<StripeObject>(`invoices/${encodeURIComponent(progress.invoice)}`, fetchImpl);
    if (!found.status) throw new StripeError('Stripe’s answer could not be read.', true);
    if (found.status !== 'draft') { progress.finalized = true; progress.url = found.hosted_invoice_url ?? null; }
  } else {
    if (!progress.invoice) return;
    const there = await stripeList('invoiceitems', { invoice: progress.invoice }, fetchImpl);
    const items = (progress.items ??= {});
    const taken = new Set(Object.values(items));
    for (const [i, l] of (inv.lines as InvoiceLine[]).entries()) {
      if (l.cents === 0 || items[i]) continue;
      // Ours by the line number we sent with it; a line sent before lines carried a number is matched by its text and amount.
      const found = there.find((it) => it.id && !taken.has(it.id) && it.metadata?.invoiceId === inv.id && it.metadata?.line === String(i))
        ?? there.find((it) => it.id && !taken.has(it.id) && !it.metadata?.line && it.description === itemText(inv, l) && it.amount === l.cents);
      if (found?.id) { items[i] = found.id; taken.add(found.id); }
    }
  }
}

/**
 * Deliver one final invoice to Stripe: customer → draft invoice → its items →
 * finalize. Each step is skipped if saved progress shows it done, and carries
 * an Idempotency-Key, so a crash between Stripe answering and us saving
 * replays the same object instead of making a second one. Stripe forgets a key
 * after about a day, so a call whose answer never came is not sent again on
 * the key alone: the next run reads Stripe first (`reconcile`).
 */
export async function deliverInvoice(db: Db, invoiceId: string, { fetchImpl = fetch, now = new Date() }: { fetchImpl?: typeof fetch; now?: Date } = {}) {
  if (!process.env.STRIPE_SECRET_KEY) return { skipped: 'stripe not configured' };
  // Claim it: pending, due, and not leased by another run.
  const [inv] = await db.update(invoices).set({ nextDeliveryAt: new Date(now.getTime() + LEASE_MS) })
    .where(and(eq(invoices.id, invoiceId), eq(invoices.status, 'final'), eq(invoices.delivery, 'pending'), or(isNull(invoices.nextDeliveryAt), lte(invoices.nextDeliveryAt, now))))
    .returning();
  if (!inv) return { skipped: 'not due' };
  // A sample copy is never sent anywhere, however its row came to be queued.
  const [group] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, inv.orgId));
  if (!group || group.sample) {
    await db.update(invoices).set({ delivery: 'none', nextDeliveryAt: null, updatedAt: new Date() }).where(eq(invoices.id, inv.id));
    return { skipped: 'sample group' };
  }
  const progress: Progress = { items: {}, ...(inv.deliveryProgress as Progress) };
  const save = () => db.update(invoices).set({ deliveryProgress: progress, updatedAt: new Date() }).where(eq(invoices.id, inv.id));
  /** One call that makes something at Stripe: marked before it leaves, cleared once its answer is in `progress`. */
  const send = async (step: Step, call: () => Promise<StripeBody & { id: string }>, record: (answer: StripeBody & { id: string }) => void | Promise<void>) => {
    progress.inflight = { step, at: now.toISOString() };
    await save();
    await record(await call());
    delete progress.inflight;
    await save();
  };
  // True while Stripe is being read to settle an earlier call: a failure then is a failed check, not a new unknown.
  let checking = false;
  try {
    // A run that died mid-call left its mark behind: treat it like a call whose answer never came.
    if (progress.inflight) {
      progress.uncertain ??= { ...progress.inflight, why: 'The last run stopped before Stripe answered.' };
      delete progress.inflight;
    }
    if (progress.uncertain) {
      checking = true;
      await reconcile(db, inv, progress, progress.uncertain.step, fetchImpl);
      delete progress.uncertain;
      checking = false;
      await save();
    }
    if (!progress.customer) {
      const [org] = await db.select().from(orgs).where(eq(orgs.id, inv.orgId));
      const meta = (org!.meta ?? {}) as Record<string, unknown>;
      const known = meta.stripeCustomerId as string | undefined;
      if (known) { progress.customer = known; await save(); }
      else {
        const email = await ownerEmail(db, inv.orgId);
        await send('customer', () => stripe('customers', { name: org!.name, email, 'metadata[orgId]': inv.orgId }, `cv-customer-${inv.orgId}`, fetchImpl), async (c) => {
          await db.update(orgs).set({ meta: { ...meta, stripeCustomerId: c.id } }).where(eq(orgs.id, inv.orgId));
          progress.customer = c.id;
        });
      }
    }
    if (!progress.invoice) {
      // Items attach to this invoice explicitly; nothing else pending on the customer is swept in.
      await send('invoice', () => stripe('invoices', { customer: progress.customer, collection_method: 'send_invoice', days_until_due: 15, auto_advance: 'false', pending_invoice_items_behavior: 'exclude', 'metadata[period]': inv.period, 'metadata[orgId]': inv.orgId, 'metadata[invoiceId]': inv.id }, `cv-invoice-${inv.id}`, fetchImpl), (i) => { progress.invoice = i.id; });
    }
    for (const [i, l] of (inv.lines as InvoiceLine[]).entries()) {
      if (l.cents === 0 || progress.items![i]) continue;
      // The line number goes with the item so a later read can tell which lines Stripe already has.
      await send(`item:${i}`, () => stripe('invoiceitems', { customer: progress.customer, invoice: progress.invoice, amount: l.cents, currency: 'usd', description: itemText(inv, l), 'metadata[invoiceId]': inv.id, 'metadata[line]': i }, `cv-item-${inv.id}-${i}`, fetchImpl), (it) => { progress.items![i] = it.id; });
    }
    if (!progress.finalized) {
      await send('finalize', () => stripe(`invoices/${progress.invoice}/finalize`, {}, `cv-finalize-${inv.id}`, fetchImpl), (fin) => {
        progress.finalized = true;
        progress.url = fin.hosted_invoice_url ?? null;
      });
    }
    const [row] = await db.update(invoices).set({ delivery: 'sent', deliveryError: null, nextDeliveryAt: null, deliveryProgress: progress, stripeInvoiceId: progress.invoice, stripeUrl: progress.url ?? null, updatedAt: new Date() }).where(eq(invoices.id, inv.id)).returning();
    return { sent: row!.stripeInvoiceId };
  } catch (err) {
    const said = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    // A call was out when this failed. Unless Stripe plainly turned it away, we don't know whether it went through.
    if (progress.inflight) {
      if (!(err instanceof StripeError) || err.uncertain) progress.uncertain = { ...progress.inflight, why: said };
      delete progress.inflight;
    }
    // Still set here means either that call, or an earlier one the read of Stripe could not settle this time.
    const unsure = !!progress.uncertain;
    const message = (checking ? `Couldn’t check what Stripe already has, so nothing was sent again. ${said}` : unsure ? `Not sure Stripe received this; checking before sending again. ${said}` : said).slice(0, 300);
    const attempts = inv.deliveryAttempts + 1;
    const retryable = !(err instanceof StripeError) || err.retryable;
    const wait = DELIVERY_BACKOFF_HOURS[attempts - 1];
    const giveUp = !retryable || wait === undefined;
    await db.update(invoices).set({ deliveryAttempts: attempts, deliveryError: message, deliveryProgress: progress, delivery: giveUp ? 'failed' : 'pending', nextDeliveryAt: giveUp ? null : new Date(now.getTime() + wait! * 3_600_000), updatedAt: new Date() }).where(eq(invoices.id, inv.id));
    await notify(db, {
      orgId: inv.orgId, kind: 'invoice.stripe', severity: 'warn', link: '/billing/',
      title: giveUp ? `${inv.period} invoice is final, but Stripe delivery stopped`
        : unsure ? `${inv.period} invoice is final; not sure Stripe has it yet, delivery will retry after a check`
        : `${inv.period} invoice is final; Stripe delivery will retry`,
      body: giveUp ? (unsure ? `${message} Press Retry on Billing. It checks what Stripe has before it sends anything.` : `${message} Fix it, then press Retry on Billing.`)
        : `${message} Next try in about ${wait} hour${wait === 1 ? '' : 's'}.`,
      dedupe: `invoice.stripe:${inv.id}:${giveUp ? 'failed' : unsure ? 'uncertain' : 'retrying'}`,
    });
    return { error: message, attempts, failed: giveUp, uncertain: unsure };
  }
}

/** Every due delivery; called after each scheduled job run. */
export async function deliverInvoices(db: Db, { fetchImpl = fetch, now = new Date(), orgId }: { fetchImpl?: typeof fetch; now?: Date; orgId?: string } = {}) {
  if (!process.env.STRIPE_SECRET_KEY) return [];
  const due = await db.select({ id: invoices.id }).from(invoices)
    .where(and(eq(invoices.delivery, 'pending'), or(isNull(invoices.nextDeliveryAt), lte(invoices.nextDeliveryAt, now)), orgId ? eq(invoices.orgId, orgId) : undefined));
  const out = [];
  for (const { id } of due) out.push(await deliverInvoice(db, id, { fetchImpl, now }));
  return out;
}

/** An owner's Retry after a delivery stopped: queue it again now. */
export async function retryDelivery(db: Db, v: Pick<Viewer, 'orgId' | 'userId' | 'role'>, period: unknown, { fetchImpl = fetch, now = new Date() }: { fetchImpl?: typeof fetch; now?: Date } = {}) {
  if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can retry an invoice.');
  if (!isPeriod(period)) throw new InputError('period must be YYYY-MM');
  if (!process.env.STRIPE_SECRET_KEY) throw new InputError('Stripe isn’t connected.');
  const [inv] = await db.update(invoices).set({ delivery: 'pending', deliveryAttempts: 0, nextDeliveryAt: null })
    .where(and(eq(invoices.orgId, v.orgId), eq(invoices.period, period as string), eq(invoices.status, 'final'), inArray(invoices.delivery, ['failed', 'pending']))).returning();
  if (!inv) throw new InputError(`No ${period} invoice is waiting on Stripe.`);
  await deliverInvoice(db, inv.id, { fetchImpl, now });
  const [row] = await db.select().from(invoices).where(eq(invoices.id, inv.id));
  return row!;
}

/**
 * Freeze a month's invoice. Needs the accountant's approval of that month's
 * package (Accountant screen); a dispute blocks it. Finalizing never waits on
 * Stripe: the invoice, its audit entry and the queued delivery commit
 * together, then one delivery attempt runs.
 */
export async function finalizeInvoice(db: Db, v: Pick<Viewer, 'orgId' | 'userId' | 'role'>, period: unknown, { fetchImpl = fetch, now = new Date() }: { fetchImpl?: typeof fetch; now?: Date } = {}) {
  if (!can(v.role, 'group.own')) throw new AuthError(403, 'Only an owner can finalize an invoice.');
  if (!isPeriod(period)) throw new InputError('period must be YYYY-MM');
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, v.orgId));
  // A sample copy is never sent anywhere: it finalizes here and stays here.
  const deliver = !!process.env.STRIPE_SECRET_KEY && !org?.sample;
  const row = await db.transaction(async (t) => {
    const tx = t as unknown as Db;
    // One finalize at a time per group: a credit worked out for one month can't also land on another month finalized at the same moment.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`billing:${v.orgId}`}))`);
    const pkg = await latestGroupAction<PackageApproval>(tx, v.orgId, 'billing');
    if (pkg?.status === 'disputed' && (!pkg.period || pkg.period === period)) throw new InputError('The accountant has a dispute open on the package. Resolve it first.');
    // The approval must be for this month: one with no month, or another month's, approves nothing here.
    if (pkg?.status !== 'approved' || pkg.period !== period) throw new InputError(`The accountant hasn’t approved the ${period} package yet (Accountant screen).`);
    const draft = await draftInvoice(tx, v.orgId, period as string);
    if (draft.status === 'final') return null;
    // And for these numbers: a correction after the approval needs a fresh look before it can be invoiced.
    if (pkg.totalCents !== draft.totalCents || pkg.reconciledCents !== draft.reconciledCents) {
      throw new InputError(`The ${period} package changed after it was approved. Ask the accountant to review and approve it again.`);
    }
    // And for these lines: the same total can hide a correction that moved one saving up and another down.
    if (pkg.lines && pkg.accruals && packageKey({ lines: pkg.lines, accruals: pkg.accruals }) !== packageKey({ lines: draft.lines as Line[], accruals: draft.accruals as FrozenLine[] })) {
      throw new InputError(`A line in the ${period} package changed after it was approved, though the total did not. Ask the accountant to review and approve it again.`);
    }
    // Only a draft finalizes, so two owners clicking at once finalize it once.
    const [r] = await tx.update(invoices).set({ status: 'final', finalizedAt: now, finalizedBy: v.userId, delivery: deliver ? 'pending' : 'none', nextDeliveryAt: null, updatedAt: now })
      .where(and(eq(invoices.id, draft.id), eq(invoices.status, 'draft'))).returning();
    // The ledger gets every line in this same transaction; a credit applied before makes the database refuse, and nothing is finalized.
    if (r) await postInvoice(tx, r);
    if (r) await tx.insert(auditLog).values({ orgId: v.orgId, userId: v.userId, action: 'invoice.finalized', detail: { period, totalCents: r.totalCents, reconciledCents: r.reconciledCents, credits: (r.lines as Line[]).filter((l) => l.kind === 'credit').map((l) => ({ windowId: l.windowId, sourcePeriod: l.sourcePeriod, cents: l.cents })) } });
    return r ?? null;
  });
  if (row?.delivery === 'pending') await deliverInvoice(db, row.id, { fetchImpl, now });
  const [fresh] = await db.select().from(invoices).where(and(eq(invoices.orgId, v.orgId), eq(invoices.period, period as string)));
  return fresh!;
}

/**
 * The shadow month is for predicting only (Ramidu, 2026-12-10): while it runs, a real group starts no test and
 * plans no alternating-day test, so Coversight's record is on file before it acts or anyone pays. Throws the
 * sentence to show; a sample group, or one whose shadow month is over, passes.
 */
export async function refuseInShadow(db: Db, orgId: string, now = new Date()) {
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
  if (!org || org.sample) return;
  const s = shadowMonth(await firstDataDay(db, orgId), utcDay(now));
  if (s.status !== 'active') return;
  const ends = new Date((s.endsDay as number) * 864e5).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
  throw new InputError(`Your free shadow month runs until ${ends}. Until then Coversight only predicts and scores itself, so tests start after it.`);
}

/** Monthly job: draft last month's invoice for every real group. */
export async function runBilling(db: Db, orgId: string, period: string) {
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
  if (!org || org.sample) return { skipped: 'sample group' };
  // No invoice for a month that ended before the group's first data (SUBSCRIPTION_FROM).
  const first = await firstDataDay(db, orgId);
  const [y, m] = period.split('-').map(Number);
  if (first === null || first >= Date.UTC(y!, m!, 1) / 864e5) return { skipped: 'no data that month' };
  // A month that ends inside the free shadow month has nothing to charge (SHADOW_DAYS): no invoice is drafted.
  if (first + SHADOW_DAYS >= Date.UTC(y!, m!, 1) / 864e5) return { skipped: 'shadow month' };
  const inv = await draftInvoice(db, orgId, period);
  await notify(db, { orgId, kind: 'invoice.draft', title: `${period} invoice drafted: $${(inv.totalCents / 100).toFixed(2)}`, body: 'It finalizes once the accountant approves the month’s package.', link: '/billing/', dedupe: `invoice.draft:${period}` });
  return { period, totalCents: inv.totalCents, reconciledCents: inv.reconciledCents };
}
