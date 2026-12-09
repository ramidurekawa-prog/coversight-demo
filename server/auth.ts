// Logins. Better Auth owns users, sessions and passwords; which org a person
// can see and what they can do there is ours (server/session.ts).
//
// Stage 1 of the sign-in page (docs/SIGN_IN.md): email first, a 6-digit code
// by default, the existing password as the other way in, Google only when it
// is configured and only once linked from a signed-in account, and a shared-
// device mode. Every rule here holds when the API is called directly, not only
// from the page.
//
// Enterprise (same doc): two-step sign-in with an authenticator app and backup
// codes, owed on every way in that isn't already strong; passkeys; a group's
// own company sign-in (OIDC or SAML) on a domain it proved; and the group's
// rules, checked on every protected request (server/security.ts).
import { passkey } from '@better-auth/passkey';
import { sso } from '@better-auth/sso';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx } from 'better-auth/api';
import { anonymous } from 'better-auth/plugins/anonymous';
import { emailOTP } from 'better-auth/plugins/email-otp';
import { haveIBeenPwned } from 'better-auth/plugins/haveibeenpwned';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { MAIL, mailConfigured, sendAccountMail } from './account-mail';
import { checkShared, isSharedRequest, markShared, rateLimitStorage, securityEvent, sessionTokenFrom, sharedCap, SHARED_CAP_MS, type SecurityAction } from './auth-store';
import { getDb } from './db/client';
import { accounts, memberships, orgs, passkeys, sessions, ssoProviders, twoFactors, users, verifications } from './db/schema';
import { companyFor, FRESH_MS, joinFromCompany, twoStepPending, twoStepRequiredFor } from './security';

/** New and reset passwords. Sign-in never checks length, so an existing shorter password still works. */
export const MIN_PASSWORD = 15;
/** A sign-in code: six digits, ten minutes, five guesses, one use. */
export const CODE = { length: 6, seconds: 600, attempts: 5, resendSeconds: 30 } as const;

export const googleConfigured = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

/** The sign-in methods this server offers, decided by its configuration. Passkeys and company sign-in need nothing set up on the server. */
export function authMethods() {
  return { code: mailConfigured(), password: true, google: googleConfigured(), mail: mailConfigured(), passkey: true, company: true };
}

export { FRESH_MS };

const baseURL = () => {
  const raw = process.env.BETTER_AUTH_URL ?? process.env.VERCEL_PROJECT_PRODUCTION_URL ?? 'http://localhost:3000';
  return /^https?:\/\//.test(raw) ? raw : `https://${raw}`;
};

/** Extra origins an identity provider may live on (a local or private one in development); public ones need no entry. */
const ssoTrusted = () => (process.env.SSO_TRUSTED_ORIGINS ?? '').split(',').map((x) => x.trim()).filter(Boolean);

/**
 * A Vercel preview is served on its own address (the branch's and the deploy's), not the production one
 * baseURL names, so sign-in there was refused as coming from another origin. Only on a preview deploy,
 * only the two addresses Vercel itself gives this deploy.
 */
export const previewOrigins = (env: Record<string, string | undefined> = process.env) => (env.VERCEL_ENV === 'preview'
  ? [env.VERCEL_BRANCH_URL, env.VERCEL_URL].filter((x): x is string => !!x).map((x) => (/^https?:\/\//.test(x) ? x : `https://${x}`))
  : []);

type SessionRow = { token: string; createdAt: Date | string; authMethod?: string | null; authProvider?: string | null; twoStepAt?: Date | string | null };

/** How a session being created got in, from the endpoint that is creating it. */
function methodFor(path: string, params: Record<string, string> | undefined, prior: SessionRow | null): { authMethod: string | null; authProvider?: string | null; twoStepAt?: Date } {
  if (path === '/sign-in/email' || path === '/sign-up/email') return { authMethod: 'password' };
  if (path === '/sign-in/email-otp') return { authMethod: 'code' };
  if (path === '/sign-in/anonymous') return { authMethod: 'sample' };
  if (path === '/passkey/verify-authentication') return { authMethod: 'passkey' };
  if (path.startsWith('/sso/callback') || path.startsWith('/sso/saml2/sp/acs')) return { authMethod: 'sso', authProvider: params?.providerId ?? null };
  if (path.startsWith('/callback/')) return { authMethod: params?.id ?? 'google' };
  // The second step just passed: either finishing a password sign-in, or turning two-step on from a signed-in session.
  if (path.startsWith('/two-factor/verify-')) return { authMethod: prior?.authMethod ?? 'password', authProvider: prior?.authProvider ?? null, twoStepAt: new Date() };
  return { authMethod: prior?.authMethod ?? null, authProvider: prior?.authProvider ?? null, ...(prior?.twoStepAt ? { twoStepAt: new Date(prior.twoStepAt) } : {}) };
}

/** While the second step is owed, a session may only finish it, sign out, or start over. */
const OPEN_WHILE_PENDING = ['/get-session', '/sign-out', '/sign-in/', '/callback/', '/sso/callback', '/sso/saml2/', '/two-factor/verify-', '/passkey/generate-authenticate-options', '/passkey/verify-authentication', '/request-password-reset', '/reset-password', '/email-otp/send-verification-otp', '/error', '/ok'];
/** Changes to how the account signs in: need a recent sign-in or second step. */
const NEEDS_FRESH = ['/two-factor/enable', '/two-factor/disable', '/two-factor/generate-backup-codes', '/passkey/generate-register-options', '/passkey/verify-registration', '/passkey/delete-passkey', '/change-password', '/set-password', '/link-social', '/unlink-account', '/delete-user'];
/** A group's company sign-in is set up through /api/org/sso (owner only), never by calling the library's endpoints from a browser. */
const SSO_ADMIN = ['/sso/register', '/sso/update-provider', '/sso/delete-provider', '/sso/request-domain-verification', '/sso/verify-domain', '/sso/get-provider', '/sso/providers'];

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

const log = (userId: string | null | undefined, action: SecurityAction, method?: string, detail?: Record<string, string | number | boolean | null>, headers?: Headers | null) =>
  securityEvent(getDb(), { userId, action, method, detail, headers });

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
    baseURL: baseURL(),
    appName: 'Coversight',
    trustedOrigins: [...ssoTrusted(), ...previewOrigins()],
    basePath: '/api/auth',
    database: drizzleAdapter(getDb(), {
      provider: 'pg',
      // Real transactions: company sign-in links an existing account and makes its session in one, or not at all.
      transaction: true,
      schema: { user: users, session: sessions, account: accounts, verification: verifications, twoFactor: twoFactors, passkey: passkeys, ssoProvider: ssoProviders },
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
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      // How the session got in and when it passed the second step; set by the server only.
      additionalFields: {
        authMethod: { type: 'string', required: false, input: false },
        authProvider: { type: 'string', required: false, input: false },
        twoStepAt: { type: 'date', required: false, input: false },
      },
    },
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
        '/two-factor/verify-totp': { window: 60, max: 5 },
        '/two-factor/verify-backup-code': { window: 60, max: 5 },
        '/passkey/verify-authentication': { window: 60, max: 10 },
        '/sign-in/sso': { window: 60, max: 10 },
        '/sign-in/route': { window: 60, max: 20 },
        // Each visit to the sample makes a private copy of the whole sample group.
        '/sign-in/anonymous': { window: 60, max: 10 },
      },
    },
    // Codes reset nothing here: a password reset is the emailed link only.
    disabledPaths: ['/email-otp/request-password-reset', '/forget-password/email-otp', '/email-otp/reset-password', '/email-otp/request-email-change', '/email-otp/change-email', '/change-email'],
    databaseHooks: {
      session: {
        create: {
          // "This is a shared device" applies to every way in: password, code and Google.
          before: async (session, ctx) => {
            const prior = (ctx?.context.session?.session ?? null) as SessionRow | null;
            const how = ctx ? methodFor(ctx.path ?? '', ctx.params as Record<string, string> | undefined, prior) : { authMethod: null };
            const expiresAt = isSharedRequest(ctx?.headers) ? new Date(Math.min(new Date(session.expiresAt).getTime(), Date.now() + SHARED_CAP_MS)) : session.expiresAt;
            return { data: { ...session, ...how, expiresAt } };
          },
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
      user: {
        // Two-step can't be switched off while a group this person belongs to requires it.
        update: {
          before: async (data, ctx) => {
            const userId = ctx?.context.session?.user.id;
            if ((data as { twoFactorEnabled?: boolean }).twoFactorEnabled === false && userId && (await twoStepRequiredFor(getDb(), userId))) {
              throw new APIError('FORBIDDEN', { message: 'Your restaurant group requires two-step sign-in, so it stays on.', code: 'TWO_STEP_REQUIRED_BY_GROUP' });
            }
            return undefined;
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const email = bodyEmail(ctx);
        if (SSO_ADMIN.includes(ctx.path) && ctx.request) throw new APIError('FORBIDDEN', { message: 'Company sign-in is set up from Settings, by an owner.' });
        // A device can't be remembered past the second step: every sign-in owes it.
        if (ctx.path.startsWith('/two-factor/verify-') && (ctx.body as { trustDevice?: boolean } | undefined)?.trustDevice) throw new APIError('FORBIDDEN', { message: 'This device can’t skip two-step sign-in.' });
        if (ctx.path !== '/get-session' && sessionTokenFrom(ctx.headers)) {
          const s = await getSessionFromCtx(ctx);
          if (s) {
            const row = s.session as unknown as SessionRow;
            const open = OPEN_WHILE_PENDING.some((p) => ctx.path.startsWith(p));
            if (twoStepPending(s.user as { twoFactorEnabled?: boolean }, row) && !open) throw new APIError('FORBIDDEN', { message: 'Finish two-step sign-in first.', code: 'TWO_STEP_REQUIRED' });
            if (NEEDS_FRESH.includes(ctx.path)) {
              const last = Math.max(new Date(row.createdAt).getTime(), row.twoStepAt ? new Date(row.twoStepAt).getTime() : 0);
              if (Date.now() - last > FRESH_MS) throw new APIError('FORBIDDEN', { message: 'For your security, confirm it’s you before changing how you sign in.', code: 'CONFIRM_IDENTITY' });
            }
          }
        }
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
            if (twoStepPending(s.user as { twoFactorEnabled?: boolean }, s.session as unknown as SessionRow)) throw new APIError('FORBIDDEN', { message: 'Finish two-step sign-in first.', code: 'TWO_STEP_REQUIRED' });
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
        const h = ctx.headers ?? null;
        const made = ctx.context.newSession?.session as unknown as SessionRow | undefined;
        if (ctx.path.startsWith('/two-factor/verify-')) {
          if (failed) {
            const s = await getSessionFromCtx(ctx).catch(() => null);
            // Mid sign-in there is no session yet: the pending challenge says whose attempt this was.
            let who = s?.user.id ?? null;
            if (!who) {
              const pending = await ctx.getSignedCookie(ctx.context.createAuthCookie('two_factor').name, ctx.context.secret).catch(() => null);
              who = (pending ? await ctx.context.internalAdapter.findVerificationValue(pending).catch(() => null) : null)?.value ?? null;
            }
            await log(who, 'two-step.failed', undefined, undefined, h);
            return;
          }
          // The second step passed. A fresh session (finishing a password sign-in) is stamped as it is
          // made; a session that was already there (code, Google, or turning two-step on) is stamped here.
          const token = made?.token ?? sessionTokenFrom(ctx.headers);
          if (token) await getDb().update(sessions).set({ twoStepAt: new Date() }).where(eq(sessions.token, token));
          const before = ctx.context.session?.user as { id: string; twoFactorEnabled?: boolean } | undefined;
          const userId = signedIn?.id ?? before?.id ?? (await getSessionFromCtx(ctx).catch(() => null))?.user.id ?? null;
          const turnedOn = !!before && !before.twoFactorEnabled && ctx.path === '/two-factor/verify-totp';
          if (signedIn && !before) await log(userId, 'sign-in', made?.authMethod ?? 'password', { shared: isSharedRequest(ctx.headers), twoStep: true }, h);
          else await log(userId, turnedOn ? 'two-step.on' : 'two-step.passed', ctx.path.endsWith('backup-code') ? 'backup-code' : 'authenticator', undefined, h);
          return;
        }
        const method = ctx.path === '/sign-in/email' ? 'password' : ctx.path === '/sign-in/email-otp' ? 'code' : ctx.path.startsWith('/callback/') ? (made?.authMethod ?? 'google') : ctx.path === '/sign-in/anonymous' ? 'sample'
          : ctx.path === '/passkey/verify-authentication' ? 'passkey' : ctx.path.startsWith('/sso/callback') || ctx.path.startsWith('/sso/saml2/sp/acs') ? 'sso' : null;
        if (method && signedIn && !failed) {
          await log(signedIn.id, 'sign-in', method, { shared: isSharedRequest(ctx.headers) }, h);
          return;
        }
        if (!failed) {
          const me = ctx.context.session?.user.id ?? null;
          const done: Record<string, SecurityAction> = { '/two-factor/disable': 'two-step.off', '/two-factor/generate-backup-codes': 'backup-codes.new', '/passkey/verify-registration': 'passkey.added', '/passkey/delete-passkey': 'passkey.removed' };
          if (done[ctx.path]) { await log(me ?? (await getSessionFromCtx(ctx).catch(() => null))?.user.id ?? null, done[ctx.path]!, undefined, undefined, h); return; }
        }
        if ((ctx.path === '/sign-in/email' || ctx.path === '/sign-in/email-otp') && failed) {
          const u = await userByEmail(bodyEmail(ctx));
          await log(u?.id ?? null, 'sign-in.failed', method ?? undefined, undefined, h);
          return;
        }
        if (ctx.path === '/sign-out') await log(ctx.context.session?.user.id ?? null, 'sign-out');
        else if ((ctx.path === '/revoke-sessions' || ctx.path === '/revoke-other-sessions') && !failed) await log(ctx.context.session?.user.id ?? null, 'sessions.revoked');
        else if (ctx.path === '/email-otp/verify-email' && !failed) await log(ctx.context.session?.user.id ?? null, 'email.verified');
      }),
    },
    plugins: [
      // An authenticator app and one-time backup codes. No emailed second step: the mailbox is already a way in.
      twoFactor({ issuer: 'Coversight', allowPasswordless: true, totpOptions: { digits: 6, period: 30 }, backupCodeOptions: { amount: 10, length: 10, storeBackupCodes: 'encrypted' } }),
      // Passkeys always check the person (fingerprint, face or device PIN), so one is a full sign-in on its own.
      passkey({ rpID: process.env.PASSKEY_RP_ID ?? new URL(baseURL()).hostname, rpName: 'Coversight', authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' } }),
      // A group's own identity provider. It signs people in only on a domain the group proved it owns.
      sso({
        domainVerification: { enabled: true, tokenPrefix: 'coversight-verify' },
        organizationProvisioning: { disabled: true },
        // A person who already has a Coversight account at the group's proved domain signs in to that same
        // account through the company, instead of being refused or given a second one. Only when the
        // provider's domain is proved, the address is on it, and the account's own address was proved.
        resolveUser: async ({ providerId, providerUser }, { database }) => {
          const email = String(providerUser.email ?? '').trim().toLowerCase();
          const provider = await database.findOne<{ domain: string; domainVerified?: boolean | null }>({ model: 'ssoProvider', where: [{ field: 'providerId', value: providerId }] });
          const onDomain = !!provider?.domainVerified && provider.domain.toLowerCase().split(',').map((d) => d.trim()).includes(email.split('@')[1] ?? '');
          if (!onDomain) return { action: 'reject', code: 'DOMAIN_NOT_PROVED', message: 'That address isn’t on this company’s proved domain.' };
          const user = await database.findOne<{ id: string; emailVerified: boolean }>({ model: 'user', where: [{ field: 'email', value: email }] });
          return user?.emailVerified ? { action: 'link', userId: user.id, profile: 'preserve' } : { action: 'continue' };
        },
        provisionUserOnEveryLogin: true,
        provisionUser: async ({ user, provider }) => { await joinFromCompany(getDb(), user.id, provider.providerId); },
        // Single logout: a signed sign-out from the provider ends the Coversight session it started.
        saml: { requireTimestamps: true, algorithms: { onDeprecated: 'reject' }, enableSingleLogout: true, wantLogoutRequestSigned: true },
      }),
      {
        id: 'coversight-route',
        endpoints: {
          /** Email first: does this address belong to a company sign-in? The same answer whether or not the address has an account. */
          signInRoute: createAuthEndpoint('/sign-in/route', { method: 'POST', body: z.object({ email: z.string().max(320) }) }, async (ctx) => {
            const hit = await companyFor(getDb(), ctx.body.email);
            return ctx.json({ company: hit ? { name: hit.name } : null });
          }),
        },
      },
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
