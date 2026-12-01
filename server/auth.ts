// Logins. Better Auth owns users, sessions and passwords; which org a person
// can see and what they can do there is ours (server/session.ts).
//
// Stage 1 of the sign-in page (docs/SIGN_IN.md): email first, a 6-digit code
// by default, the existing password as the other way in, Google only when it
// is configured and only once linked from a signed-in account, and a shared-
// device mode. Every rule here holds when the API is called directly, not only
// from the page. None of it needs a schema change (tests/auth-schema.test.ts).
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { anonymous } from 'better-auth/plugins/anonymous';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { haveIBeenPwned } from 'better-auth/plugins/haveibeenpwned';
import { and, eq } from 'drizzle-orm';

import { MAIL, mailConfigured, sendAccountMail } from './account-mail';
import { checkShared, isSharedRequest, markShared, rateLimitStorage, securityEvent, sessionTokenFrom, sharedCap, SHARED_CAP_MS, type SecurityAction } from './auth-store';
import { getDb } from './db/client';
import { accounts, memberships, orgs, sessions, users, verifications } from './db/schema';

/** New and reset passwords. Sign-in never checks length, so an existing shorter password still works. */
export const MIN_PASSWORD = 15;
/** A sign-in code: six digits, ten minutes, five guesses, one use. */
export const CODE = { length: 6, seconds: 600, attempts: 5, resendSeconds: 30 } as const;

export const googleConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

/** The sign-in methods this server offers, decided by its configuration. */
export function authMethods() {
  return { code: mailConfigured(), password: true, google: googleConfigured(), mail: mailConfigured() };
}

async function userByEmail(email: string) {
  const [u] = await getDb().select().from(users).where(eq(users.email, email.trim().toLowerCase())).limit(1);
  return u ?? null;
}

/**
 * Does this account run a real restaurant group? An unverified address that
 * does gets no reset link and no code: if the address was typed wrong when the
 * account was made, the stranger who owns that mailbox must not inherit the
 * workspace. Those people recover with help (sign in with the password, or support).
 */
export async function ownsRealGroup(userId: string) {
  const [m] = await getDb().select({ id: memberships.orgId }).from(memberships).innerJoin(orgs, eq(orgs.id, memberships.orgId)).where(and(eq(memberships.userId, userId), eq(orgs.sample, false))).limit(1);
  return !!m;
}

const log = (userId: string | null | undefined, action: SecurityAction, method?: string, detail?: Record<string, string | number | boolean | null>) =>
  securityEvent(getDb(), { userId, action, method, detail });

const bodyEmail = (ctx: { body?: unknown }) => {
  const e = (ctx.body as { email?: unknown } | undefined)?.email;
  return typeof e === 'string' ? e.trim().toLowerCase() : '';
};

let cached: ReturnType<typeof makeAuth> | null = null;

function makeAuth() {
  const google = googleConfigured()
    ? { google: { clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET!, prompt: 'select_account' as const } }
    : undefined;
  return betterAuth({
    secret: process.env.BETTER_AUTH_SECRET ?? (process.env.NODE_ENV === 'production' ? undefined : 'dev-only-secret-change-me-0123456789'),
    baseURL: process.env.BETTER_AUTH_URL ?? process.env.VERCEL_PROJECT_PRODUCTION_URL ?? 'http://localhost:3000',
    basePath: '/api/auth',
    database: drizzleAdapter(getDb(), {
      provider: 'pg',
      schema: { user: users, session: sessions, account: accounts, verification: verifications },
    }),
    advanced: { database: { generateId: () => crypto.randomUUID() } },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD,
      autoSignIn: true,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 3600,
      // Account mail, never a group's outbox: works with no group, and no owner can read the link.
      sendResetPassword: async ({ user, url }) => {
        if ((user as { isAnonymous?: boolean }).isAnonymous) return;
        if (!user.emailVerified && (await ownsRealGroup(user.id))) { await log(user.id, 'recovery.held'); return; }
        const sent = await sendAccountMail({ to: user.email, ...MAIL.reset(url) });
        await log(user.id, sent === 'accepted' ? 'recovery.sent' : 'recovery.held', undefined, { mail: sent });
      },
      onPasswordReset: async ({ user }) => { await log(user.id, 'password.reset'); },
    },
    socialProviders: google,
    // Google joins an existing account only when the person links it while signed in.
    account: { accountLinking: { enabled: true, disableImplicitLinking: true, trustedProviders: [], allowDifferentEmails: false } },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    // Shared across every instance: the counts live in Postgres (server/auth-store.ts).
    rateLimit: {
      window: 60,
      max: 100,
      customStorage: rateLimitStorage(getDb),
      customRules: {
        '/sign-in/email': { window: 60, max: 5 },
        '/sign-in/email-otp': { window: 60, max: 5 },
        '/email-otp/send-verification-otp': { window: 60, max: 3 },
        '/email-otp/verify-email': { window: 60, max: 5 },
        '/request-password-reset': { window: 60, max: 3 },
        '/reset-password': { window: 60, max: 5 },
        '/sign-up/email': { window: 60, max: 3 },
      },
    },
    // Codes reset nothing here: a password reset is the emailed link only.
    disabledPaths: ['/email-otp/request-password-reset', '/forget-password/email-otp', '/email-otp/reset-password', '/email-otp/request-email-change', '/email-otp/change-email', '/change-email'],
    databaseHooks: {
      session: {
        create: {
          // "This is a shared device" applies to every way in: password, code and Google.
          before: async (session, ctx) => (isSharedRequest(ctx?.headers) ? { data: { ...session, expiresAt: new Date(Math.min(new Date(session.expiresAt).getTime(), Date.now() + SHARED_CAP_MS)) } } : undefined),
          after: async (session, ctx) => { if (isSharedRequest(ctx?.headers)) await markShared(getDb(), session.token); },
        },
        update: {
          // A shared session is never refreshed past its 12-hour cap.
          before: async (data, ctx) => {
            const token = sessionTokenFrom(ctx?.headers);
            if (!token || !data.expiresAt) return undefined;
            const cap = await sharedCap(getDb(), token);
            return cap && new Date(data.expiresAt).getTime() > cap ? { data: { ...data, expiresAt: new Date(cap) } } : undefined;
          },
        },
      },
      account: {
        create: { after: async (account) => { if (account.providerId === 'google') await log(account.userId, 'google.linked', 'google'); } },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const email = bodyEmail(ctx);
        if (ctx.path === '/get-session') {
          // An idle or expired shared-device session ends here too, so no page sees it as signed in.
          const token = sessionTokenFrom(ctx.headers);
          if (token && (await checkShared(getDb(), token)) === 'ended') await log(null, 'shared.ended');
          return;
        }
        if (ctx.path === '/email-otp/send-verification-otp') {
          const type = (ctx.body as { type?: string } | undefined)?.type;
          if (type !== 'sign-in' && type !== 'email-verification') throw new APIError('FORBIDDEN', { message: 'That kind of code isn’t used here.' });
          // Confirming an address is for the signed-in owner of that address only.
          if (type === 'email-verification') {
            const s = await getSessionFromCtx(ctx);
            if (!s || s.user.email.toLowerCase() !== email) throw new APIError('FORBIDDEN', { message: 'Sign in first, then confirm your email.' });
          }
          // A short wait between codes, the same for every address.
          const { coolingDown } = await import('./auth-store');
          if (email && (await coolingDown(getDb(), `code:${type}`, email, CODE.resendSeconds))) {
            throw new APIError('TOO_MANY_REQUESTS', { message: `Wait ${CODE.resendSeconds} seconds before asking for another code.` });
          }
          return;
        }
        if (ctx.path === '/email-otp/verify-email') {
          const s = await getSessionFromCtx(ctx);
          if (!s || s.user.email.toLowerCase() !== email) throw new APIError('FORBIDDEN', { message: 'Sign in first, then confirm your email.' });
          return;
        }
        if (ctx.path === '/sign-in/email-otp') {
          // A code never signs in to an account whose address was never proved (Better Auth would strip
          // its password and sessions and hand it to whoever holds the mailbox). Prove it with the password first.
          const u = email ? await userByEmail(email) : null;
          if (u && !u.emailVerified) {
            await log(u.id, 'sign-in.failed', 'code', { reason: 'unverified' });
            throw new APIError('BAD_REQUEST', { message: 'That code didn’t work. Check the newest email, or get a new code.', code: 'INVALID_OTP' });
          }
          return;
        }
        if (ctx.path === '/sign-up/email' && mailConfigured()) {
          // With mail set up, a new account starts from a code, so its address is proved.
          throw new APIError('FORBIDDEN', { message: 'Use the code we email you to create your account.' });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const failed = ctx.context.returned instanceof Error || (ctx.context.returned as { status?: number } | undefined)?.status === 400;
        const signedIn = ctx.context.newSession?.user;
        const method = ctx.path === '/sign-in/email' ? 'password' : ctx.path === '/sign-in/email-otp' ? 'code' : ctx.path.startsWith('/callback/') ? ctx.path.slice(10) : ctx.path === '/sign-in/anonymous' ? 'sample' : null;
        if (method && signedIn && !failed) {
          await log(signedIn.id, 'sign-in', method, { shared: isSharedRequest(ctx.headers) });
          return;
        }
        if ((ctx.path === '/sign-in/email' || ctx.path === '/sign-in/email-otp') && failed) {
          const u = await userByEmail(bodyEmail(ctx));
          await log(u?.id ?? null, 'sign-in.failed', method ?? undefined);
          return;
        }
        if (ctx.path === '/sign-out') await log(ctx.context.session?.user.id ?? null, 'sign-out');
        else if ((ctx.path === '/revoke-sessions' || ctx.path === '/revoke-other-sessions') && !failed) await log(ctx.context.session?.user.id ?? null, 'sessions.revoked');
        else if (ctx.path === '/email-otp/verify-email' && !failed) await log(ctx.context.session?.user.id ?? null, 'email.verified');
      }),
    },
    plugins: [
      emailOTP({
        otpLength: CODE.length,
        expiresIn: CODE.seconds,
        allowedAttempts: CODE.attempts,
        storeOTP: 'hashed',
        resendStrategy: 'rotate',
        overrideDefaultEmailVerification: true,
        sendVerificationOTP: async ({ email, otp, type }) => {
          const u = await userByEmail(email);
          if (u?.isAnonymous) return;
          if (type === 'email-verification') {
            await sendAccountMail({ to: email, ...MAIL.verify(otp) });
            return;
          }
          // A known address that was never proved gets no code, only a note to use its password.
          if (u && !u.emailVerified) {
            await sendAccountMail({ to: email, ...MAIL.passwordFirst() });
            await log(u.id, 'code.held');
            return;
          }
          const sent = await sendAccountMail({ to: email, ...MAIL.code(otp) });
          if (u) await log(u.id, 'code.sent', undefined, { mail: sent });
        },
      }),
      // New and reset passwords that appear in known breaches are refused (only a hash prefix leaves).
      haveIBeenPwned({ enabled: process.env.NODE_ENV !== 'test' && process.env.PASSWORD_BREACH_CHECK !== 'off', customPasswordCompromisedMessage: 'That password has shown up in a data breach. Choose a different one.' }),
      // "Try the sample": a visitor with no password gets a session and, on first
      // load, a private copy of the sample group (server/session.ts).
      anonymous({ emailDomainName: 'sample.coversight.local' }),
    ],
  });
}

export function getAuth() {
  cached ??= makeAuth();
  return cached;
}

/** Tests build a fresh instance against their database. */
export function resetAuth() {
  cached = null;
}
