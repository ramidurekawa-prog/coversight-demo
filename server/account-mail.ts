// Account mail: sign-in codes, recovery links and account notices. It goes
// straight to the mail provider and is never written to a group's outbox, so
// no owner, admin, export or log ever sees a code or a recovery link, and it
// works for a person who belongs to no group yet.
//
// "Accepted" means the provider took the message, not that it reached the
// inbox; the caller never tells the person more than that.

/**
 * Local development only: MAIL_CAPTURE_FILE writes each account mail to that
 * file instead of sending it, so the code and reset flows can be run end to
 * end on a laptop. Ignored in production, where it could expose codes.
 */
const captureFile = () => (process.env.NODE_ENV !== 'production' ? process.env.MAIL_CAPTURE_FILE || null : null);

/** Mail is set up when the provider key and the sender address both are. */
export const mailConfigured = () => !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM) || !!captureFile();

/** Where a person who is stuck can get help (SUPPORT_EMAIL), if set. */
export const supportEmail = () => {
  const s = process.env.SUPPORT_EMAIL?.trim();
  return s && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
};

export type MailResult = 'accepted' | 'unavailable' | 'failed';

let fetcher: typeof fetch = (...a) => fetch(...a);
/** Tests capture what would have been sent. */
export function setAccountMailFetch(f: typeof fetch | null) {
  fetcher = f ?? ((...a) => fetch(...a));
}

export async function sendAccountMail(m: { to: string; subject: string; text: string }): Promise<MailResult> {
  const file = captureFile();
  if (file) {
    const { appendFile } = await import('node:fs/promises');
    await appendFile(file, `${JSON.stringify({ ...m, at: new Date().toISOString() })}\n`);
    return 'accepted';
  }
  const key = process.env.RESEND_API_KEY, from = process.env.MAIL_FROM;
  if (!key || !from) return 'unavailable';
  try {
    const res = await fetcher('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [m.to], subject: m.subject, text: m.text }),
    });
    if (!res.ok) {
      // Status only: the body could echo the message, which holds a code or link.
      console.error('[account-mail] provider refused', res.status);
      return 'failed';
    }
    return 'accepted';
  } catch {
    console.error('[account-mail] provider unreachable');
    return 'failed';
  }
}

export const MAIL = {
  code: (otp: string) => ({
    subject: `${otp} is your Coversight code`,
    text: `Your Coversight sign-in code is ${otp}\n\nIt works once, for 10 minutes. If you didn't ask for it, you can ignore this email.`,
  }),
  verify: (otp: string) => ({
    subject: `${otp} confirms your email for Coversight`,
    text: `Enter ${otp} in Coversight to confirm this is your email.\n\nIt works once, for 10 minutes. If you didn't ask for it, you can ignore this email.`,
  }),
  passwordFirst: () => ({
    subject: 'Sign in to Coversight with your password',
    text: `Someone asked for a sign-in code for this email. This account still needs its password once: sign in with your password, and Coversight will confirm this email so codes work next time.\n\nIf you didn't ask, you can ignore this email.`,
  }),
  twoStepReset: (group: string) => ({
    subject: 'Your Coversight two-step sign-in was reset',
    text: `An owner of ${group} reset two-step sign-in on your Coversight account, and you were signed out everywhere. Sign in again and set it up with your authenticator app; your old backup codes no longer work.\n\nIf you didn't ask for this, tell that owner right away.`,
  }),
  reset: (url: string) => ({
    subject: 'Reset your Coversight password',
    text: `Choose a new password: ${url}\n\nThe link works once, for an hour. Saving a new password signs you out everywhere else. If you didn't ask for this, ignore this email.`,
  }),
};
