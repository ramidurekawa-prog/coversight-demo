// A fake Stripe for billing tests (moved from tests/billing.test.ts so the end-to-end run can use it too).
import { expect } from 'vitest';

/**
 * A fake Stripe that remembers idempotency keys and what it made, like the
 * real one, and answers reads from that. `fail` may answer a status, drop
 * the connection before the request arrives ('network'), or act on the
 * request and then lose the answer ('lost'). `calls` are the calls that
 * make something; `reads` are the GETs. `forget()` stands for the day after,
 * when Stripe no longer knows the keys.
 */
export type Made = { id: string; kind: string; status?: string; hosted_invoice_url?: string | null; customer?: string; invoice?: string; email?: string; amount?: number; description?: string; metadata: Record<string, string> };
export function fakeStripe(fail: (path: string, n: number) => number | 'network' | 'lost' | null = () => null, { pageSize = 100 }: { pageSize?: number } = {}) {
  const calls: { path: string; key: string; body: string }[] = [];
  const reads: string[] = [];
  const seen = new Map<string, unknown>();
  const made: Made[] = [];
  let n = 0;
  const ids: Record<string, number> = {};
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const path = url.replace('https://api.stripe.com/v1/', '');
    const f = fail(path, n++);
    if (f === 'network') throw new Error('socket hang up');
    if (typeof f === 'number') return json({ error: { message: `Stripe says ${f}` } }, f);
    if ((init.method ?? 'GET') === 'GET') {
      expect((init.headers as Record<string, string>)['idempotency-key']).toBeUndefined();
      reads.push(path);
      const [name, query = ''] = path.split('?');
      const q = new URLSearchParams(query);
      if (name!.startsWith('invoices/')) {
        const inv = made.find((m) => m.kind === 'in' && m.id === name!.slice('invoices/'.length));
        return inv ? json(inv) : json({ error: { message: 'No such invoice' } }, 404);
      }
      const kind = name === 'customers' ? 'cus' : name === 'invoices' ? 'in' : 'ii';
      let rows = made.filter((m) => m.kind === kind && ['email', 'customer', 'invoice'].every((k) => !q.has(k) || m[k as 'email'] === q.get(k)));
      const after = q.get('starting_after');
      if (after) rows = rows.slice(rows.findIndex((m) => m.id === after) + 1);
      const size = Math.min(Number(q.get('limit') ?? 10), pageSize);
      return json({ object: 'list', data: rows.slice(0, size), has_more: rows.length > size });
    }
    const key = (init.headers as Record<string, string>)['idempotency-key']!;
    calls.push({ path, key, body: String(init.body) });
    if (!seen.has(key)) {
      const b = new URLSearchParams(String(init.body));
      const metadata = Object.fromEntries([...b].filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v]));
      if (path.endsWith('/finalize')) {
        const id = path.split('/')[1]!;
        ids.fin = (ids.fin ?? 0) + 1;
        let inv = made.find((m) => m.kind === 'in' && m.id === id);
        if (!inv) made.push((inv = { id, kind: 'in', metadata: {} }));
        Object.assign(inv, { status: 'open', hosted_invoice_url: `https://pay.stripe.com/i/${id.slice(3)}` });
        seen.set(key, { id, status: 'open', hosted_invoice_url: inv.hosted_invoice_url });
      } else {
        const kind = path === 'customers' ? 'cus' : path === 'invoices' ? 'in' : 'ii';
        ids[kind] = (ids[kind] ?? 0) + 1;
        const row: Made = { id: `${kind}_${ids[kind]}`, kind, metadata, ...(kind === 'in' ? { status: 'draft' } : {}), customer: b.get('customer') ?? undefined, invoice: b.get('invoice') ?? undefined, email: b.get('email') ?? undefined, amount: b.has('amount') ? Number(b.get('amount')) : undefined, description: b.get('description') ?? undefined };
        made.push(row);
        seen.set(key, row);
      }
    }
    if (f === 'lost') throw new Error('timed out');
    return json(seen.get(key));
  }) as unknown as typeof fetch;
  return { calls, reads, made, fetchImpl, created: () => ids, forget: () => seen.clear() };
}
