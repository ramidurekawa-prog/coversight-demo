// Get help: a person tells Coversight something is wrong, from any page.
//
// The report goes to Coversight's own support inbox (SUPPORT_EMAIL) by account
// mail (server/account-mail.ts): never a group's outbox, so no owner or export
// reads another person's report. It is also kept on the person's own account
// ('support.reports', written only here), so they can see what they sent and the
// reference to quote on the phone. With no mail set up the report is still kept
// and the person is told plainly that it was not emailed, with the phone number
// to call when SUPPORT_PHONE is set.
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from './db/client';
import { orgs, users } from './db/schema';
import { changeAction, storedAction, writeAction } from './action-lock';
import { mailConfigured, sendAccountMail, supportEmail } from './account-mail';
import { ACTION_KEYS } from './actions';
import { InputError } from './org';
import type { Viewer } from './session';
import { roleName } from './session';

/** A phone number people may call or text (SUPPORT_PHONE): digits, spaces, +, -, ( and ) only. */
export const supportPhone = () => {
  const s = process.env.SUPPORT_PHONE?.trim();
  return s && /^\+?[\d\s().-]{7,24}$/.test(s) ? s : null;
};

/** What the help dialog can promise: where a report goes, and the phone to call. */
export function supportReach() {
  const email = supportEmail();
  return { email, phone: supportPhone(), mails: !!email && mailConfigured() };
}

export const reportBody = z.object({
  text: z.string().trim().min(3, 'Say what went wrong in a few words.').max(2000),
  page: z.string().regex(/^[\w-]{1,40}$/),
  room: z.string().max(60).regex(/^[\w-]*$/).optional(),
  urgent: z.boolean().optional(),
});

export type Report = { ref: string; at: string; page: string; room: string | null; urgent: boolean; text: string; sent: 'mailed' | 'kept' };

/** A short reference a person can read out on the phone: no 0/O or 1/I. */
export function reportRef(rand: () => number = Math.random) {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return `CV-${Array.from({ length: 6 }, () => A[Math.floor(rand() * A.length)]).join('')}`;
}

/** The person's own reports, newest first. */
export async function myReports(db: Db, v: Pick<Viewer, 'orgId' | 'userId'>): Promise<Report[]> {
  const row = await storedAction(db, v.orgId, `user:${v.userId}`, 'support.reports');
  return Array.isArray(row?.value) ? (row!.value as Report[]) : [];
}

/**
 * Send a report: mail it to support when mail is set up, then keep it on the person's account. Returns the
 * kept report and what reached whom. A mail that fails is said as kept, never as sent.
 */
export async function sendReport(db: Db, v: Viewer, raw: unknown, now = new Date()) {
  const parsed = reportBody.safeParse(raw);
  if (!parsed.success) throw new InputError(parsed.error.issues[0]?.message || 'That report could not be read.');
  const b = parsed.data;
  // A room the person is not given is not named in the report.
  const room = b.room && (v.rooms === null || v.rooms.includes(b.room)) ? b.room : null;
  const reach = supportReach();
  const ref = reportRef();
  let sent: Report['sent'] = 'kept';
  if (reach.mails && reach.email) {
    const [who] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, v.userId)).limit(1);
    const [org] = await db.select({ name: orgs.name, sample: orgs.sample }).from(orgs).where(eq(orgs.id, v.orgId)).limit(1);
    const r = await sendAccountMail({
      to: reach.email,
      subject: `${b.urgent ? 'URGENT ' : ''}${ref} · ${org?.name ?? 'A group'}${org?.sample ? ' (sample)' : ''} · ${b.page}`,
      text: [
        b.text,
        '',
        `From: ${who?.name || 'A member'} <${who?.email ?? 'no email'}>, ${roleName(v.role)}`,
        `Group: ${org?.name ?? v.orgId} (${v.orgId})${org?.sample ? ', a sample copy' : ''}`,
        `Page: ${b.page}${room ? `, room ${room}` : ''}`,
        `During service: ${b.urgent ? 'yes' : 'no'}`,
        `Sent: ${now.toISOString()}`,
        `Reference: ${ref}`,
      ].join('\n'),
    });
    if (r === 'accepted') sent = 'mailed';
  }
  // Never the words: they can name people or numbers. The reference and the page are enough to find it.
  console.info('[support] report', JSON.stringify({ ref, org: v.orgId, page: b.page, urgent: !!b.urgent, sent }));
  const report: Report = { ref, at: now.toISOString(), page: b.page, room, urgent: !!b.urgent, text: b.text, sent };
  const roomId = `user:${v.userId}`;
  await changeAction(db, v.orgId, roomId, 'support.reports', async (tx) => {
    const cur = await storedAction(tx, v.orgId, roomId, 'support.reports');
    const list = [report, ...(Array.isArray(cur?.value) ? (cur!.value as Report[]) : [])].slice(0, SUPPORT_KEEP);
    const ok = ACTION_KEYS['support.reports'].schema.safeParse(list);
    if (!ok.success) throw new InputError('That report could not be kept.');
    await writeAction(tx, { orgId: v.orgId, roomId, key: 'support.reports', value: ok.data, summary: `Sent a help report (${ref})`, userId: v.userId });
  });
  return { report, ...reach };
}

/** How many of a person's reports are kept on their account. */
export const SUPPORT_KEEP = 20;
