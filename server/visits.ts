// "Ask for a visit" on the public website (/visit): a restaurant owner leaves a way to reach them and it goes to
// Coversight's own inbox by account mail (server/account-mail.ts). Nothing is stored here: not in a group, not in a
// log. So the form is only offered when the mail can really be sent, and a request that did not go says so.
import { z } from 'zod';

import { mailConfigured, sendAccountMail, supportEmail } from './account-mail';
import { hasDatabase } from './db/client';
import { supportPhone } from './support';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const isPhone = (s: string) => /^\+?[\d\s().-]+$/.test(s) && s.replace(/\D/g, '').length >= 10 && s.replace(/\D/g, '').length <= 15;

/** Where requests go: LEADS_EMAIL, else the support inbox. */
const visitInbox = () => {
  const s = process.env.LEADS_EMAIL?.trim();
  return s && EMAIL.test(s) ? s : supportEmail();
};
/** What the website may offer: the form only when a request would arrive (the database holds its rate limit), and the phone when one is set. */
export const visitReach = () => ({ open: !!visitInbox() && mailConfigured() && hasDatabase(), phone: supportPhone() });

// One line each: a typed line break can never add a line to the mail.
const line = (max: number) => z.string().trim().max(max).transform((s) => s.replace(/\s+/g, ' '));
const tag = line(100).optional();
export const visitBody = z.object({
  name: line(80).pipe(z.string().min(1, 'Add your name.')),
  restaurant: line(120).pipe(z.string().min(1, 'Add your restaurant’s name.')),
  reach: line(160).pipe(z.string().refine((s) => EMAIL.test(s) || isPhone(s), 'Add a phone number or an email we can reach you on.')),
  when: line(200).optional(),
  /** Hidden from people; a script that fills every box fills it too. */
  website: z.string().max(500).optional(),
  from: z.object({ source: tag, campaign: tag, content: tag }).optional(),
});

export type VisitResult = { ok: true } | { ok: false; status: 400 | 502 | 503; error: string };

export async function sendVisit(raw: unknown): Promise<VisitResult> {
  const parsed = visitBody.safeParse(raw);
  if (!parsed.success) return { ok: false, status: 400, error: parsed.error.issues[0]?.message || 'That could not be read. Check the form and try again.' };
  const b = parsed.data;
  if (b.website) return { ok: true };
  const to = visitInbox();
  if (!to || !mailConfigured()) return { ok: false, status: 503, error: 'Visit requests aren’t open yet.' };
  const sent = await sendAccountMail({
    to,
    subject: `Visit request: ${b.restaurant}`,
    text: [
      `Name: ${b.name}`, `Restaurant: ${b.restaurant}`, `Reach: ${b.reach}`, `Good time: ${b.when || 'not said'}`,
      `Came from: ${[b.from?.source, b.from?.campaign, b.from?.content].map((x) => x || '-').join(' / ')} (source / campaign / content)`,
    ].join('\n'),
  });
  return sent === 'accepted' ? { ok: true } : { ok: false, status: 502, error: 'Your request didn’t go through. Try again in a minute.' };
}
