// A supplier's email, forwarded to a room's own address, as invoices waiting
// to be checked. Resend receives the mail and calls /api/bills/mail with what
// arrived (no content); the message and its files are then fetched from
// Resend's own API. Switched on by INBOUND_MAIL_DOMAIN, RESEND_WEBHOOK_SECRET
// and RESEND_API_KEY; without them the screen says "Coming soon".
//
// Anyone who has the address can send to it, so an email only ever becomes a
// draft: it saves nothing, follows no link, and is read as data.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';

import { gmailCode, toDraft } from '../lib/data/bills.js';
import { SHEET, sheetBills } from '../lib/data/bill-files.js';
import { addItems, changeInbox, loadInbox, MAIL_KIND, MEDIA_TYPES, readItem, TOKEN_IN, type Doc, type Draft, type Item } from './bills';
import type { Db } from './db/client';
import { snapshots } from './db/schema';
import { notify } from './notify';
import { keepRaw } from './storage';

const API = 'https://api.resend.com/emails/receiving';
/** Attachments are only ever fetched from Resend's own hosts. */
const FILE_HOST = /(^|\.)resend\.com$/;
const MAX_FILE = 10 * 1024 * 1024, MAX_ALL = 20 * 1024 * 1024;

/** Svix signature (what Resend signs webhooks with): over id.timestamp.body, five minutes old at most. */
export function signedByResend(headers: Headers, body: string, secret = process.env.RESEND_WEBHOOK_SECRET ?? '', now = Date.now()) {
  const id = headers.get('svix-id'), ts = headers.get('svix-timestamp'), sig = headers.get('svix-signature');
  if (!secret || !id || !ts || !sig || !/^\d+$/.test(ts) || Math.abs(now / 1000 - Number(ts)) > 300) return false;
  const want = createHmac('sha256', Buffer.from(secret.replace(/^whsec_/, ''), 'base64')).update(`${id}.${ts}.${body}`).digest();
  return sig.split(' ').some((s) => {
    const [v, b64 = ''] = s.split(',');
    const got = Buffer.from(b64, 'base64');
    return v === 'v1' && got.length === want.length && timingSafeEqual(got, want);
  });
}

type Received = { type?: string; data?: { email_id?: string; from?: string; to?: string[]; cc?: string[]; received_for?: string[]; subject?: string } };
export type Landed = { orgId: string; roomId: string; itemId: string; emailId: string };

/** The address a message was sent to → the room it belongs to. */
async function roomOf(db: Db, to: string[]) {
  const domain = `@${process.env.INBOUND_MAIL_DOMAIN}`.toLowerCase();
  for (const a of to) {
    const t = String(a).toLowerCase();
    const token = t.replace(/[<>]/g, '').trim().endsWith(domain) ? t.match(TOKEN_IN)?.[1] : null;
    if (!token) continue;
    const [row] = await db.select({ orgId: snapshots.orgId, roomId: snapshots.roomId }).from(snapshots).where(and(eq(snapshots.kind, MAIL_KIND), sql`${snapshots.data}->>'token' = ${token}`));
    if (row) return row;
  }
  return null;
}

/** The room an arrived email is for, or null when it is not ours. */
export async function roomForEmail(db: Db, raw: unknown) {
  const d = (raw as Received | null)?.data;
  return roomOf(db, [d?.received_for, d?.to, d?.cc].flatMap((x) => (Array.isArray(x) ? x.slice(0, 50) : [])));
}

/** File one arrived email as waiting, once (Resend may tell us twice). Null when it is not for a room we know. */
export async function landEmail(db: Db, raw: unknown): Promise<Landed | null> {
  const e = raw as Received | null;
  const d = e?.data;
  if (e?.type !== 'email.received' || !d || typeof d.email_id !== 'string' || !/^[\w-]{8,80}$/.test(d.email_id)) return null;
  const room = await roomForEmail(db, raw);
  if (!room) return null;
  const item: Item = { id: `em-${d.email_id.replace(/[^\w-]/g, '').slice(0, 36)}`, status: 'reading', via: 'email', at: new Date().toISOString(), by: null, docs: [], draft: null, from: String(d.from ?? '').slice(0, 200), subject: String(d.subject ?? '').slice(0, 200), emailId: d.email_id };
  const fresh = await changeInbox(db, room.orgId, room.roomId, (box) => {
    if (box.seen.includes(d.email_id!)) return false;
    addItems(box, [item]); // full: refused, so Resend tries again later and it lands once there is room
    box.seen.push(d.email_id!);
    return true;
  });
  return fresh ? { ...room, itemId: item.id, emailId: d.email_id } : null;
}

const plain = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<\/(p|div|tr|li|h\d)>|<br\s*\/?>/gi, '\n').replace(/<\/t[dh]>/gi, '\t').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#36;/g, '$').replace(/[ ]{2,}/g, ' ').replace(/\n\s*\n+/g, '\n');

type Attachment = { filename?: string | null; size?: number; content_type?: string; content_disposition?: string | null; content_id?: string | null; download_url?: string };

/** Fetch what arrived, keep the originals, read them, and tell the room once something is ready to check. */
export async function readEmail(db: Db, { orgId, roomId, itemId, emailId }: Landed, { fetchImpl = fetch, ai }: { fetchImpl?: typeof fetch; ai?: typeof fetch } = {}) {
  const patch = (p: Partial<Item>) => changeInbox(db, orgId, roomId, (box) => { box.items = box.items.map((i) => (i.id === itemId ? { ...i, ...p } : i)); });
  try {
    const auth = { headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(20_000) };
    const get = async (url: string) => { const r = await fetchImpl(url, auth); if (!r.ok) throw new Error(`mail ${r.status}`); return r.json() as Promise<Record<string, unknown>>; };
    const mail = await get(`${API}/${encodeURIComponent(emailId)}`);
    const from = String(mail.from ?? ''), subject = String(mail.subject ?? '');
    const words = String(mail.text || '') || plain(String(mail.html || ''));
    const unproved = (mail.authentication as { dmarc?: unknown } | undefined)?.dmarc === 'fail';

    // Gmail asks the address itself to agree to forwarding, with a code: shown to the person setting it up, never clicked for them.
    const code = gmailCode({ from, subject, text: words });
    if (code && !unproved) {
      await db.update(snapshots).set({ data: sql`${snapshots.data} || ${JSON.stringify({ code, codeAt: new Date().toISOString() })}::jsonb` }).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, MAIL_KIND)));
      await changeInbox(db, orgId, roomId, (box) => { box.items = box.items.filter((i) => i.id !== itemId); });
      return { code: true, ready: 0 };
    }

    const list = ((await get(`${API}/${encodeURIComponent(emailId)}/attachments`)).data ?? []) as Attachment[];
    const typeOf = (a: Attachment) => { const t = String(a.content_type ?? '').split(';')[0]!.trim().toLowerCase(); return t === 'image/jpg' ? 'image/jpeg' : (t === 'application/octet-stream' || !t) && /\.pdf$/i.test(a.filename ?? '') ? 'application/pdf' : t; };
    const readable = list.filter((a) => (MEDIA_TYPES as readonly string[]).includes(typeOf(a)) || SHEET.test(a.filename ?? ''));
    // A logo in a signature is inline and small: only used when it is big enough to be a photo and nothing else came.
    const inline = (a: Attachment) => a.content_disposition === 'inline' && typeOf(a).startsWith('image/');
    const real = readable.filter((a) => !inline(a));
    const take = (real.length ? real : readable.filter((a) => (a.size ?? 0) > 40_000)).slice(0, 10);
    const docs: Doc[] = [];
    const sheets: { name: string; bytes: Uint8Array }[] = [];
    let all = 0, big = 0;
    for (const a of take) {
      const url = new URL(String(a.download_url));
      if (url.protocol !== 'https:' || !FILE_HOST.test(url.hostname)) continue;
      const r = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(30_000), redirect: 'error' });
      if (!r.ok) throw new Error(`file ${r.status}`);
      if (Number(r.headers.get('content-length') ?? a.size ?? 0) > MAX_FILE) { big++; await r.body?.cancel().catch(() => null); continue; }
      const bytes = Buffer.from(await r.arrayBuffer());
      if (bytes.length > MAX_FILE || (all += bytes.length) > MAX_ALL) { big++; continue; }
      const name = String(a.filename || 'attachment').slice(0, 200);
      if (SHEET.test(name)) sheets.push({ name, bytes: new Uint8Array(bytes) });
      else docs.push({ id: (await keepRaw(db, { orgId, roomId, source: 'bill', kind: 'page', body: bytes.toString('base64'), contentType: typeOf(a) })).id, name, type: typeOf(a) });
    }
    if (big && !docs.length && !sheets.length) { await patch({ status: 'failed', unproved, error: 'The file on this email is too large to read here. Add a photo of the invoice instead.' }); return { ready: 0 }; }
    const read = sheets.length ? sheetBills(sheets) : { bills: [], loose: 0 };
    if (read.bills.length) {
      await changeInbox(db, orgId, roomId, (box) => {
        const i = box.items.findIndex((x) => x.id === itemId);
        if (i < 0) return;
        const it = box.items[i]!;
        const drafts = read.bills.slice(0, 20).map((b, k): Item => ({ ...it, id: `${itemId.slice(0, 36)}-s${k}`, status: 'check', docs: [], unproved, error: null, draft: toDraft(b, { names: box.names }) as Draft }));
        // A PDF beside the spreadsheet is the same invoice: kept with it to look at, not read a second time.
        if (docs.length && drafts.length === 1) drafts[0]!.docs = docs;
        box.items.splice(i, 1, ...drafts);
      });
    } else {
      await patch({ docs, unproved });
      await readItem(db, orgId, roomId, itemId, { fetchImpl: ai, words: docs.length ? '' : `${subject}\n${words}` });
    }
    await db.update(snapshots).set({ data: sql`${snapshots.data} || ${JSON.stringify({ lastAt: new Date().toISOString() })}::jsonb` }).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, roomId), eq(snapshots.kind, MAIL_KIND)));
  } catch {
    await patch({ status: 'failed', error: 'This email arrived but could not be opened. Try again in a minute.' }).catch(() => null);
  }
  const ready = await changeInbox(db, orgId, roomId, (box) => box.items.filter((i) => i.emailId === emailId && i.status === 'check').map((i) => i.draft?.vendor || 'A supplier'));
  if (ready.length) await notify(db, { orgId, roomId, kind: 'bills.ready', severity: 'info', title: ready.length === 1 ? `${ready[0]} invoice ready to check` : `${ready.length} invoices ready to check`, body: 'It came by email and is filled in. Give it a quick look and save it.', link: '/purchasing', dedupe: `bills:${emailId}` }).catch(() => null);
  return { ready: ready.length };
}

/** Read a waiting item (again): an email whose files never arrived is fetched first. */
export async function readWaiting(db: Db, orgId: string, roomId: string, id: string, o: { fetchImpl?: typeof fetch; ai?: typeof fetch } = {}) {
  const item = (await loadInbox(db, orgId, roomId)).items.find((i) => i.id === id);
  if (item?.emailId && !item.docs.length) return readEmail(db, { orgId, roomId, itemId: id, emailId: item.emailId }, o);
  return readItem(db, orgId, roomId, id, { fetchImpl: o.ai });
}
