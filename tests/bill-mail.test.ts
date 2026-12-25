// Supplier invoices on the server: a photo or a forwarded email becomes a
// draft, a person's yes saves it, and nobody else's mail or room gets in.
import { createHmac } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { billKey } from '../lib/data/bill-rows.js';
import { landEmail, readEmail, readWaiting, signedByResend } from '../server/bill-mail';
import { billDoc, billsOp, billsView, readItem } from '../server/bills';
import type { Db } from '../server/db/client';
import { inputs, notifications, rooms, snapshots, users } from '../server/db/schema';
import { loadInputs } from '../server/org';
import type { Viewer } from '../server/session';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { fakeClaude } from './helpers/fake-claude';

vi.mock('next/server', () => ({ after: () => undefined }));

const BILL = { vendor: 'BAY FISH CO', invoice: '7001', date: '2026-12-20', credit: false, lines: [{ item: 'SALMON FLT', unit: 'lb', qty: '10', price: '12.00', amount: '120.00', unsure: '' }], extras: [{ name: 'Fuel', amount: '5.00' }], total: '125.00', notes: '' };
const photo = { name: 'invoice.jpg', type: 'image/jpeg', data: Buffer.from('a photo').toString('base64') };
const SECRET = `whsec_${Buffer.from('test signing secret').toString('base64')}`;
let db: Db, v: Viewer, room: string, n = 0;

const items = async () => (await billsView(db, v, room)).items;
const saved = async () => (((await loadInputs(db, v.orgId)).inputs[room]?.invoices as { rows?: Record<string, unknown>[] } | undefined)?.rows ?? []);
/** Snap a photo and have it read as `reply`. */
async function snap(reply: unknown) {
  const { read } = await billsOp(db, v, { op: 'add', roomId: room, pages: [photo] });
  await readItem(db, v.orgId, room, read![0]!, { fetchImpl: fakeClaude({ bills: reply }).f });
  return (await items()).find((i) => i.id === read![0])!;
}
const save = (i: { id?: string; draft: unknown }, more = {}) => billsOp(db, v, { op: 'save', roomId: room, id: i.id, attempt: `attempt-${++n}`, draft: { ...(i.draft as object), ...more } });

beforeAll(async () => { db = await freshDb(); }, 120_000);
beforeEach(async () => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'test'); vi.stubEnv('RESEND_API_KEY', 'test'); vi.stubEnv('RESEND_WEBHOOK_SECRET', SECRET); vi.stubEnv('INBOUND_MAIL_DOMAIN', 'in.example.com');
  const userId = `u-${++n}`;
  await db.insert(users).values({ id: userId, name: 'Owner', email: `${userId}@example.com` } as never);
  const { id: orgId } = await createOwnOrg(db, userId, PLACE);
  room = (await db.select().from(rooms).where(eq(rooms.orgId, orgId))).find((r) => r.id !== 'all')!.id;
  v = { userId, anonymous: false, orgId, role: 'owner', rooms: null };
});
afterEach(() => vi.unstubAllEnvs());
const PLACE = { name: 'Harbor Table', rooms: [{ name: 'Pier One', seats: 80 }] };

describe('a photo', () => {
  it('is kept, read into a draft, and saved only on a yes', async () => {
    const i = await snap([BILL]);
    expect(i).toMatchObject({ status: 'check', draft: { vendorPrinted: 'BAY FISH CO', invoice: '7001', total: 125 } });
    expect(await saved()).toEqual([]);
    await save(i, { vendor: 'Bay Fish Co.' });
    expect(await saved()).toMatchObject([{ invoice: '7001', vendor: 'Bay Fish Co.', unit_price: 12, qty: 10, invoice_total: 125, fees: 5 }]);
    const view = await billsView(db, v, room);
    expect(view.items).toEqual([]);
    const kept = view.docs[billKey({ vendor: 'Bay Fish Co.', invoice: '7001' })]!;
    expect((await billDoc(db, v, kept.docs[0]!.id)).bytes.toString()).toBe('a photo');
  });
  it('a second invoice joins the first, a matched name is remembered, and the same one twice stays one', async () => {
    const one = await snap([BILL]);
    await save(one, { lines: [{ ...one.draft!.lines[0]!, item: 'Salmon fillet' }] });
    const two = await snap([{ ...BILL, invoice: '7002', date: '2026-12-21' }]);
    expect(two.draft!.lines[0]).toMatchObject({ item: 'Salmon fillet', settled: true });
    await save(two); await save({ draft: two.draft });
    expect(new Set((await saved()).map((r) => r.invoice))).toEqual(new Set(['7001', '7002']));
    expect(await saved()).toHaveLength(2);
  });
  it('holding several invoices becomes several drafts, and "save all" takes only the ones that add up', async () => {
    const plainName = { ...BILL, lines: [{ ...BILL.lines[0]!, item: 'Dover sole' }] };
    await snap([plainName, { ...plainName, invoice: '7003', total: '999.00' }]);
    const r = await billsOp(db, v, { op: 'save-all', roomId: room, ids: (await items()).map((i) => i.id) });
    expect(r).toMatchObject({ changed: true, left: 1 });
    expect((await items()).map((i) => i.draft!.invoice)).toEqual(['7003']);
  });
  it('with no AI key waits beside blank lines to type; an unreadable one says so', async () => {
    expect(await snap([])).toMatchObject({ status: 'failed', error: expect.stringContaining('No invoice was found') });
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    const { read } = await billsOp(db, v, { op: 'add', roomId: room, pages: [photo] });
    await readItem(db, v.orgId, room, read![0]!);
    expect((await items())[0]).toMatchObject({ status: 'typing', docs: [{ name: 'invoice.jpg' }] });
  });
  it('a saved invoice can be corrected (even its number) or removed, and each is one entry that can be undone', async () => {
    const i = await snap([BILL]);
    await save(i);
    const key = billKey((await saved())[0]!);
    await save({ draft: i.draft }, { invoice: '7009', editing: key });
    expect((await saved()).map((r) => r.invoice)).toEqual(['7009']);
    await billsOp(db, v, { op: 'remove', roomId: room, key: billKey((await saved())[0]!) });
    expect(await saved()).toEqual([]);
    expect(await db.select().from(inputs).where(and(eq(inputs.orgId, v.orgId), eq(inputs.kind, 'invoices')))).toHaveLength(3);
  });
  it('is refused for a room that is not theirs, a role that only reads, and a draft that is not whole', async () => {
    await expect(billsOp(db, { ...v, role: 'gm', rooms: ['other'] }, { op: 'add', roomId: room, pages: [photo] })).rejects.toThrow('not one of yours');
    await expect(billsOp(db, { ...v, role: 'accountant' }, { op: 'add', roomId: room, pages: [photo] })).rejects.toThrow('Only an owner');
    await expect(billsView(db, { ...v, role: 'gm', rooms: ['other'] }, room)).rejects.toThrow('not one of yours');
    const i = await snap([BILL]);
    await expect(billDoc(db, { ...v, role: 'gm', rooms: ['other'] }, i.docs[0]!.id)).rejects.toThrow('not one of yours');
    await expect(save(i, { vendor: '' })).rejects.toThrow('Who is it from?');
    expect(await saved()).toEqual([]);
  });
});

describe('a forwarded email', () => {
  const PDF = Buffer.from('%PDF-1.4 invoice');
  /** Resend's API: the message, its files, and the file itself. */
  const resend = (o: { mail?: object; files?: object[]; bytes?: Buffer; status?: number } = {}) => {
    const calls: string[] = [];
    const f = (async (url: string) => {
      calls.push(String(url));
      if (o.status) return new Response('no', { status: o.status });
      if (String(url).endsWith('/attachments')) return Response.json({ data: o.files ?? [{ filename: 'inv.pdf', size: PDF.length, content_type: 'application/pdf', content_disposition: 'attachment', download_url: 'https://inbound-cdn.resend.com/x' }] });
      if (String(url).startsWith('https://api.resend.com/')) return Response.json({ from: 'Bay Fish <ar@bayfish.example>', subject: 'Invoice 7001', text: 'Attached.', ...o.mail });
      return new Response(new Uint8Array(o.bytes ?? PDF));
    }) as unknown as typeof fetch;
    return { f, calls };
  };
  const arrive = (address: string, id = `mail-${++n}-abcdef`) => landEmail(db, { type: 'email.received', data: { email_id: id, from: 'ar@bayfish.example', to: [address], subject: 'Invoice' } });
  const address = async () => (await billsOp(db, v, { op: 'address', roomId: room })).address!;

  it('lands once at the room’s own address, is read, and tells the room it is ready', async () => {
    const to = await address();
    expect(to).toMatch(/^pierone-[a-z2-9]{12}@in\.example\.com$/);
    expect(await address()).toBe(to);
    const got = (await arrive(to, 'mail-once-abcdef'))!;
    expect(got.roomId).toBe(room);
    expect(await arrive(to, 'mail-once-abcdef')).toBe(null);
    expect(await readEmail(db, got, { fetchImpl: resend().f, ai: fakeClaude({ bills: [BILL] }).f })).toEqual({ ready: 1 });
    expect((await items())[0]).toMatchObject({ status: 'check', via: 'email', from: 'ar@bayfish.example', docs: [{ name: 'inv.pdf' }] });
    expect(await saved()).toEqual([]);
    expect(await db.select().from(notifications).where(and(eq(notifications.orgId, v.orgId), eq(notifications.kind, 'bills.ready')))).toHaveLength(1);
  });
  it('to an unknown, retired or look-alike address goes nowhere', async () => {
    const old = await address();
    const fresh = (await billsOp(db, v, { op: 'address', roomId: room, fresh: true })).address!;
    expect(fresh).not.toBe(old);
    expect(await arrive(old)).toBe(null);
    expect(await arrive(fresh.replace('in.example.com', 'in.example.com.evil.com'))).toBe(null);
    expect(await arrive('pierone-aaaaaaaaaaaa@in.example.com')).toBe(null);
    expect(await items()).toEqual([]);
  });
  it('a spreadsheet needs no AI; words in the message are read when there is no file; a bare link says what to do', async () => {
    const to = await address();
    const csv = Buffer.from('Invoice #,Vendor,Date,Description,Unit,Qty,Unit price\n77,Bay Fish Co.,12/20/2026,Salmon,lb,10,12.00\n');
    await readEmail(db, (await arrive(to))!, { fetchImpl: resend({ files: [{ filename: 'inv.csv', content_type: 'text/csv', download_url: 'https://inbound-cdn.resend.com/x' }], bytes: csv }).f });
    expect((await items())[0]!.draft).toMatchObject({ invoice: '77' });
    const ai = fakeClaude({ bills: [] });
    await readEmail(db, (await arrive(to))!, { fetchImpl: resend({ files: [], mail: { text: '', html: '<p>View your invoice <a href="https://x.example">here</a></p>' } }).f, ai: ai.f });
    expect(JSON.stringify(ai.calls[0]!.body)).toContain('View your invoice');
    expect((await items())[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('links to one') });
  });
  it('fetches files only from Resend, skips a signature logo, and marks a sender that could not be proved', async () => {
    const to = await address();
    const r = resend({ mail: { authentication: { dmarc: 'fail' } }, files: [{ filename: 'inv.pdf', content_type: 'application/pdf', download_url: 'https://evil.example/x' }, { filename: 'logo.png', size: 900, content_type: 'image/png', content_disposition: 'inline', download_url: 'https://inbound-cdn.resend.com/logo' }] });
    await readEmail(db, (await arrive(to))!, { fetchImpl: r.f, ai: fakeClaude({ bills: [BILL] }).f });
    expect(r.calls.filter((u) => !u.startsWith('https://api.resend.com/'))).toEqual([]);
    expect((await items())[0]!.unproved).toBe(true);
  });
  it('Gmail’s code is shown to the person setting it up, and the email is not kept as an invoice', async () => {
    const to = await address();
    await readEmail(db, (await arrive(to))!, { fetchImpl: resend({ mail: { from: 'forwarding-noreply@google.com', subject: '(#123456789) Gmail Forwarding Confirmation' } }).f });
    const view = await billsView(db, v, room);
    expect(view.mail.code).toBe('123456789');
    expect(view.items).toEqual([]);
    expect((await billsView(db, { ...v, role: 'accountant' }, room)).mail).toMatchObject({ code: null, address: null });
  });
  it('that could not be opened can be tried again', async () => {
    const to = await address();
    const got = (await arrive(to))!;
    await readEmail(db, got, { fetchImpl: resend({ status: 500 }).f });
    expect((await items())[0]).toMatchObject({ status: 'failed' });
    const { read } = await billsOp(db, v, { op: 'reread', roomId: room, id: got.itemId });
    await readWaiting(db, v.orgId, room, read![0]!, { fetchImpl: resend().f, ai: fakeClaude({ bills: [BILL] }).f });
    expect((await items())[0]).toMatchObject({ status: 'check' });
  });
  it('the address is a secret: a conn.* row, which exports and agents leave out', async () => {
    await address();
    const rows = await db.select().from(snapshots).where(eq(snapshots.orgId, v.orgId));
    expect(rows.filter((r) => JSON.stringify(r.data).includes('"token"')).map((r) => r.kind)).toEqual(['conn.billmail']);
  });
});

describe('the webhook', () => {
  const sign = (body: string, ts = Math.floor(Date.now() / 1000), secret = SECRET) => new Headers({ 'svix-id': 'msg_1', 'svix-timestamp': String(ts), 'svix-signature': `v1,${createHmac('sha256', Buffer.from(secret.slice(6), 'base64')).update(`msg_1.${ts}.${body}`).digest('base64')}` });
  it('believes only what Resend signed, lately', () => {
    expect(signedByResend(sign('{}'), '{}')).toBe(true);
    expect(signedByResend(sign('{}'), '{"a":1}')).toBe(false);
    expect(signedByResend(sign('{}', 1000), '{}')).toBe(false);
    expect(signedByResend(sign('{}', undefined, `whsec_${Buffer.from('other').toString('base64')}`), '{}')).toBe(false);
    expect(signedByResend(sign('{}'), '{}', '')).toBe(false);
    expect(signedByResend(new Headers(), '{}')).toBe(false);
  });
  it('is off without its secrets, and answers the same for an address that is not ours', async () => {
    const { POST } = await import('../app/api/bills/mail/route');
    const body = JSON.stringify({ type: 'email.received', data: { email_id: 'mail-x-abcdef', to: ['x-aaaaaaaaaaaa@in.example.com'] } });
    const send = (h: Headers) => POST(new Request('http://localhost/api/bills/mail', { method: 'POST', headers: h, body }));
    expect((await send(new Headers())).status).toBe(401);
    expect((await send(sign(body))).status).toBe(200);
    vi.stubEnv('RESEND_WEBHOOK_SECRET', '');
    expect((await send(sign(body))).status).toBe(503);
  });
});
