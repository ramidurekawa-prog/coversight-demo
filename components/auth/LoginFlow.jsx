'use client';

import * as React from 'react';

import { HOME_PATH, safeNext } from '../../lib/auth/next.js';
import { authClient } from '../../lib/client/auth';
import { Icon } from '../kit';
import { CodeInput } from './CodeInput';
import { TwoStepSetup } from './TwoStepSetup';
import s from './auth.module.css';
import { needsRooms, ROLE_WITH_ARTICLE } from '../../lib/auth/roles.js';

/*
 * The one sign-in flow (docs/SIGN_IN.md): email first, then a 6-digit code by
 * default, the password as the other way in, Google when it is set up, and
 * the sample in one tap. /login, /join/<invite> and the "forgot" link all run
 * here, so they look and behave the same. The server decides which methods
 * exist (`methods`) and enforces every rule; this only draws the next step.
 *
 * Enterprise steps: a passkey as a way in, the second step (authenticator or
 * backup code) after a code or password, setting two-step up when a group
 * requires it, and a group's own company sign-in for its email domain.
 */

const ROLE = ROLE_WITH_ARTICLE;
const SHARED_COOKIE = 'cv-shared';
const RESEND_SECONDS = 30;

const isShared = () => typeof document !== 'undefined' && /(?:^|;\s*)cv-shared=1(?:;|$)/.test(document.cookie);
function setShared(on) {
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = on ? `${SHARED_COOKIE}=1; Path=/; Max-Age=${12 * 3600}; SameSite=Lax${secure}` : `${SHARED_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
}

/** Better Auth's answer, in words a manager reads; `where` says whether it belongs under a field or above the button. */
function explain(error) {
  const code = error?.code || '';
  const status = error?.status || 0;
  if (status === 429) return { where: 'status', text: error?.message && /Wait \d+ seconds/.test(error.message) ? error.message : 'Too many tries. Wait a minute, then try again.' };
  if (code === 'INVALID_OTP') return { where: 'field', text: 'That code didn’t work. Check the newest email, or get a new code.' };
  if (code === 'OTP_EXPIRED') return { where: 'field', text: 'That code has expired. Get a new one.' };
  if (code === 'TOO_MANY_ATTEMPTS') return { where: 'field', text: 'Too many tries for that code. Get a new one.' };
  if (code === 'INVALID_CODE') return { where: 'field', text: 'That code didn’t match. Check the app and type the newest code.' };
  if (code === 'INVALID_BACKUP_CODE') return { where: 'field', text: 'That backup code didn’t work. Each one works once.' };
  if (code === 'ACCOUNT_TEMPORARILY_LOCKED') return { where: 'status', text: 'Too many wrong codes. Wait 15 minutes, then try again.' };
  if (code === 'INVALID_TWO_FACTOR_COOKIE' || code === 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE') return { where: 'status', text: 'That sign-in took too long or had too many tries. Start again.' };
  if (code === 'AUTH_CANCELLED') return { where: 'status', text: 'Passkey sign-in was cancelled. Try again, or use your email.' };
  if (code === 'PASSKEY_NOT_FOUND' || code === 'AUTHENTICATION_FAILED' || code === 'CHALLENGE_NOT_FOUND') return { where: 'status', text: 'That passkey didn’t work here. Use your email instead.' };
  if (code === 'INVALID_EMAIL_OR_PASSWORD') return { where: 'field', text: 'That email and password don’t match. Try again, or reset your password.' };
  if (code === 'INVALID_EMAIL') return { where: 'field', text: 'Check the email address. It should look like name@restaurant.com.' };
  if (code === 'PASSWORD_TOO_SHORT') return { where: 'field', text: 'Use at least 15 characters. A short phrase you’ll remember works well.' };
  if (code === 'PASSWORD_COMPROMISED') return { where: 'field', text: error.message };
  if (code === 'USER_ALREADY_EXISTS' || code === 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL') return { where: 'field', text: 'That email already has an account. Sign in instead.' };
  if (status >= 500 || status === 0) return { where: 'status', text: 'Coversight can’t reach its sign-in service right now. Try again in a minute.' };
  return { where: status === 403 ? 'status' : 'field', text: error?.message || 'That didn’t work. Try again.' };
}

const NOTICE = {
  expired: 'Your session ended. Sign in to continue.',
  shared: 'You were signed out on this shared device. Sign in to continue.',
  account_not_linked: 'That Google account isn’t linked yet. Sign in with a code or your password, then link Google from the account menu.',
  google: 'Google sign-in didn’t work. Try again, or use your email.',
  company: 'Company sign-in didn’t work. Try again, or ask whoever runs your company accounts.',
  reset: 'Password saved. Sign in with your new password.',
};

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

function Status({ tone = 'info', children }) {
  if (!children) return null;
  return (
    <div className={`${s.status} ${tone === 'bad' ? s.bad : tone === 'good' ? s.good : ''}`} role={tone === 'bad' ? 'alert' : 'status'}>
      <Icon name={tone === 'bad' ? 'CircleAlert' : tone === 'good' ? 'CircleCheck' : 'Info'} size={16} />
      <span>{children}</span>
    </div>
  );
}

function FieldError({ id, children }) {
  if (!children) return null;
  return <p id={id} className={s.fieldError} role="alert"><Icon name="CircleAlert" size={14} />{children}</p>;
}

function Heading({ headingRef, lede, children }) {
  return (
    <div>
      <h1 className={s.heading} ref={headingRef} tabIndex={-1}>{children}</h1>
      {lede && <p className={s.lede}>{lede}</p>}
    </div>
  );
}

/**
 * @param {{
 *   methods: { code: boolean, password: boolean, google: boolean, mail: boolean, passkey?: boolean, company?: boolean },
 *   database?: boolean, next?: string | null,
 *   invite?: { token: string, org: string, role: string, rooms: string[] | null, email: string | null } | null,
 *   notice?: string | null, support?: string | null, initialStep?: string,
 *   signedIn?: { email: string, name: string, emailVerified: boolean } | null, guest?: boolean, ownGroups?: boolean,
 *   legal?: { version: string, terms: string, privacy: string } | null,
 * }} props
 */
export function LoginFlow({ methods, database = true, next: nextRaw = null, invite = null, notice = null, support = null, initialStep = 'email', signedIn = null, guest = false, ownGroups = false, legal = null }) {
  const next = safeNext(nextRaw);
  const [step, setStep] = React.useState(initialStep);
  const [email, setEmail] = React.useState(invite?.email || '');
  const [password, setPassword] = React.useState('');
  const [showPw, setShowPw] = React.useState(false);
  const [code, setCode] = React.useState('');
  const [name, setName] = React.useState('');
  const [group, setGroup] = React.useState('');
  const [seats, setSeats] = React.useState('');
  const [agree, setAgree] = React.useState(false);
  const [shared, setSharedState] = React.useState(false);
  const [busy, setBusy] = React.useState(null);
  const [fieldErr, setFieldErr] = React.useState(null);
  const [status, setStatus] = React.useState(notice ? { tone: notice === 'reset' ? 'good' : 'info', text: NOTICE[notice] || null } : null);
  const [resendIn, setResendIn] = React.useState(0);
  const [who, setWho] = React.useState(signedIn);
  const [company, setCompany] = React.useState(null);
  const [backup, setBackup] = React.useState('');
  const [canPasskey, setCanPasskey] = React.useState(false);

  React.useEffect(() => { setCanPasskey(!!methods.passkey && typeof window !== 'undefined' && !!window.PublicKeyCredential); }, [methods.passkey]);
  const heading = React.useRef(null);
  const firstStep = React.useRef(true);

  React.useEffect(() => { setSharedState(isShared()); }, []);
  // Each new step: focus its heading, so a screen reader says where the person is.
  React.useEffect(() => {
    if (firstStep.current) { firstStep.current = false; return; }
    heading.current?.focus();
  }, [step]);
  React.useEffect(() => {
    if (resendIn <= 0) return undefined;
    const t = setTimeout(() => setResendIn((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  const go = (path = next) => window.location.assign(path);
  const clear = () => { setFieldErr(null); setStatus(null); };
  /* A network failure throws instead of answering: treat it as status 0, which says the service can't be reached. */
  const offline = () => ({ error: { status: 0 } });
  const fail = (error) => {
    const e = explain(error);
    if (e.where === 'field') setFieldErr(e.text); else setStatus({ tone: 'bad', text: e.text });
  };
  const to = (st) => { clear(); setStep(st); };
  const toggleShared = (on) => { setShared(on); setSharedState(on); };
  const validEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

  /* After any sign-in: join the invite first (never a sample before it), then finish a new account, then go. */
  /* The last check before leaving: does this group ask for anything more (set up two-step, or the company sign-in)? */
  async function finish(path = next) {
    try {
      const r = await fetch('/api/account/security', { credentials: 'same-origin' });
      if (r.status === 401 || r.status === 403) {
        const b = await r.json().catch(() => ({}));
        const owed = { two_step: 'two-step', enroll: 'enroll', sso: 'company-required' }[b.reason];
        if (owed) { setBusy(null); to(owed); return; }
      }
    } catch { /* offline: the app says so itself */ }
    go(path);
  }

  /** `passed`: this sign-in already includes its second step (an authenticator code, a passkey, or the company sign-in). */
  async function afterSignIn(user, passed = false) {
    setWho({ email: user.email, name: user.name, anonymous: false, emailVerified: user.emailVerified });
    if (user.twoFactorEnabled && !passed) { setBusy(null); setCode(''); to('two-step'); return; }
    if (invite) {
      // Offline or the server down: say so and free the button, never leave "Joining…" up for good.
      const r = await fetch('/api/invites/accept', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: invite.token }) }).catch(() => null);
      if (!r) { setBusy(null); setStatus({ tone: 'bad', text: 'Couldn’t reach Coversight to join. Check your connection and try again.' }); return; }
      const b = await r.json().catch(() => ({}));
      if (!r.ok) {
        if (b.code === 'verify_email') { await startVerify(user.email); return; }
        if (b.code === 'wrong_account') { setStep('wrong'); setStatus(null); setFieldErr(null); return; }
        setBusy(null);
        setStatus({ tone: 'bad', text: b.error || 'Couldn’t join. Try again.' });
        return;
      }
      if (!user.name) { setBusy(null); to('setup'); return; }
      await finish('/today/');
      return;
    }
    if (!user.name) { setBusy(null); to('setup'); return; }
    if (methods.mail && user.emailVerified === false) { await startVerify(user.email); return; }
    await finish();
  }

  /* Email first: an address on a group's proved domain goes to that group's company sign-in. */
  async function continueEmail(e) {
    e?.preventDefault();
    if (busy) return;
    clear();
    if (!validEmail(email)) { setFieldErr('Enter your email address, like name@restaurant.com.'); return; }
    if (methods.company) {
      setBusy('route');
      const r = await authClient.$fetch('/sign-in/route', { method: 'POST', body: { email: email.trim() } }).catch(() => null);
      setBusy(null);
      if (r?.data?.company) { setCompany(r.data.company); to('company'); return; }
    }
    if (methods.code) await sendCode(); else to('password');
  }

  async function companySignIn(address = email.trim()) {
    if (busy) return;
    clear();
    setBusy('company');
    const back = invite ? `/join/${invite.token}/` : next;
    const r = await authClient.signIn.sso({ email: address, callbackURL: back, newUserCallbackURL: back, errorCallbackURL: `/login/?error=company${invite ? `&invite=${encodeURIComponent(invite.token)}` : ''}` }).catch(offline);
    if (r?.error) { setBusy(null); setStatus({ tone: 'bad', text: 'Company sign-in isn’t available for that address right now. Use a code or your password.' }); }
  }

  async function passkey() {
    if (busy) return;
    clear();
    setBusy('passkey');
    const r = await authClient.signIn.passkey().catch(offline);
    if (!r || r.error) { setBusy(null); if (r?.error) fail(r.error); return; }
    await afterSignIn(r.data.user, true);
  }

  /* The second step: six digits from the authenticator app, or one backup code. */
  async function verifySecond(value = code) {
    if (busy) return;
    clear();
    if (value.length !== 6) { setFieldErr('Enter all 6 digits.'); return; }
    setBusy('verify');
    const r = await authClient.twoFactor.verifyTotp({ code: value }).catch(offline);
    if (r.error) { setBusy(null); setCode(''); fail(r.error); return; }
    await afterSignIn({ ...(who || {}), ...(r.data?.user || {}) }, true);
  }

  async function verifyBackup(e) {
    e.preventDefault();
    if (busy) return;
    clear();
    if (backup.trim().length < 6) { setFieldErr('Enter one of your backup codes.'); return; }
    setBusy('verify');
    const r = await authClient.twoFactor.verifyBackupCode({ code: backup.trim() }).catch(offline);
    if (r.error) { setBusy(null); fail(r.error); return; }
    await afterSignIn({ ...(who || {}), ...(r.data?.user || {}) }, true);
  }

  async function sendCode(e) {
    e?.preventDefault();
    if (busy) return;
    clear();
    if (!validEmail(email)) { setFieldErr('Enter your email address, like name@restaurant.com.'); return; }
    setBusy('code');
    const r = await authClient.emailOtp.sendVerificationOtp({ email: email.trim(), type: 'sign-in' }).catch(offline);
    setBusy(null);
    if (r.error) { fail(r.error); return; }
    setCode('');
    setResendIn(RESEND_SECONDS);
    to('code');
  }

  async function verifyCode(value = code) {
    if (busy) return;
    clear();
    if (value.length !== 6) { setFieldErr('Enter all 6 digits.'); return; }
    setBusy('verify');
    const r = await authClient.signIn.emailOtp({ email: email.trim(), otp: value }).catch(offline);
    if (r.error) { setBusy(null); setCode(''); fail(r.error); return; }
    await afterSignIn(r.data.user);
  }

  async function signInPassword(e) {
    e.preventDefault();
    if (busy) return;
    clear();
    if (!password) { setFieldErr('Enter your password.'); return; }
    setBusy('password');
    const r = await authClient.signIn.email({ email: email.trim(), password }).catch(offline);
    if (r.error) { setBusy(null); fail(r.error); return; }
    // Two-step is on: no session yet, the code from the app comes next.
    if (r.data.twoFactorRedirect) { setBusy(null); setPassword(''); setCode(''); setWho({ email: email.trim(), name: '', emailVerified: true }); to('two-step'); return; }
    await afterSignIn(r.data.user);
  }

  async function createWithPassword(e) {
    e.preventDefault();
    if (busy) return;
    clear();
    if (password.length < 15) { setFieldErr('Use at least 15 characters. A short phrase you’ll remember works well.'); return; }
    setBusy('create');
    const r = await authClient.signUp.email({ email: email.trim(), password, name: '' }).catch(offline);
    if (r.error) { setBusy(null); fail(r.error); return; }
    await afterSignIn(r.data.user);
  }

  async function startVerify(address) {
    setBusy('verify-send');
    const r = await authClient.emailOtp.sendVerificationOtp({ email: address, type: 'email-verification' }).catch(offline);
    setBusy(null);
    setCode('');
    to('verify');
    if (r.error) fail(r.error); else setResendIn(RESEND_SECONDS);
  }

  async function verifyEmail(value = code) {
    if (busy) return;
    clear();
    if (value.length !== 6) { setFieldErr('Enter all 6 digits.'); return; }
    setBusy('verify');
    const address = who?.email || email.trim();
    const r = await authClient.emailOtp.verifyEmail({ email: address, otp: value }).catch(offline);
    if (r.error) { setBusy(null); setCode(''); fail(r.error); return; }
    await afterSignIn({ email: address, name: who?.name ?? '', emailVerified: true });
  }

  async function sendReset(e) {
    e.preventDefault();
    if (busy) return;
    clear();
    if (!validEmail(email)) { setFieldErr('Enter your email address, like name@restaurant.com.'); return; }
    setBusy('reset');
    const r = await authClient.requestPasswordReset({ email: email.trim(), redirectTo: '/reset-password/' }).catch(offline);
    setBusy(null);
    if (r.error && (r.error.status === 429 || r.error.status >= 500)) { fail(r.error); return; }
    to('reset-sent');
  }

  async function finishSetup(e) {
    e.preventDefault();
    if (busy) return;
    clear();
    if (!name.trim()) { setFieldErr({ name: 'Add your name.' }); return; }
    if (!invite && group.trim().length < 2) { setFieldErr({ group: ownGroups ? 'Add your restaurant’s name.' : 'Add your restaurant group’s name.' }); return; }
    const own = ownGroups && !invite;
    const n = Number(String(seats).replace(/[^\d]/g, ''));
    if (own && !(n >= 1 && n <= 2000)) { setFieldErr({ seats: 'Add how many seats, like 80.' }); return; }
    if (legal && !agree) { setFieldErr({ agree: 'Tick the box to agree to the terms and privacy policy.' }); return; }
    setBusy('setup');
    const r = await fetch('/api/account/setup', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name.trim(), group: invite ? null : group.trim(), ...(own ? { seats: n } : {}), ...(legal ? { agreed: legal.version } : {}) }) }).catch(() => null);
    if (!r) { setBusy(null); setStatus({ tone: 'bad', text: 'Couldn’t reach Coversight. Check your connection and try again, your details are kept.' }); return; }
    const b = await r.json().catch(() => ({}));
    if (!r.ok) { setBusy(null); setStatus({ tone: 'bad', text: r.status >= 500 ? 'Coversight can’t finish setting up right now. Try again, your details are kept.' : b.error || 'That didn’t work. Try again.' }); return; }
    // Their own empty restaurant opens on Getting started, where the files go, unless they were headed somewhere.
    await finish(invite ? '/today/' : b.own && next === HOME_PATH ? '/start/' : next);
  }

  async function google() {
    if (busy) return;
    clear();
    setBusy('google');
    const back = invite ? `/join/${invite.token}/` : next;
    const r = await authClient.signIn.social({ provider: 'google', callbackURL: back, newUserCallbackURL: back, errorCallbackURL: `/login/?error=google${invite ? `&invite=${encodeURIComponent(invite.token)}` : ''}` }).catch(offline);
    if (r?.error) { setBusy(null); fail(r.error); }
  }

  async function sample() {
    if (busy) return;
    clear();
    setBusy('sample');
    setStep('sample');
    if (!database) { go('/today/'); return; }
    const r = await authClient.signIn.anonymous().catch(() => ({ error: true }));
    if (r.error) { setBusy(null); setStatus({ tone: 'bad', text: 'The sample didn’t open. Try again.' }); return; }
    go('/today/');
  }

  async function switchAccount() {
    setBusy('switch');
    try { await authClient.signOut(); } catch { /* signed out either way */ }
    setBusy(null);
    setWho(null);
    setCompany(null);
    setBackup('');
    setPassword('');
    setEmail(invite?.email || '');
    to('email');
  }

  async function joinSignedIn() {
    if (busy) return;
    clear();
    setBusy('join');
    await afterSignIn({ email: who.email, name: who.name, emailVerified: who.emailVerified });
  }

  const errId = 'cv-auth-error';
  const invitedLine = invite && (
    <>You’re invited as {ROLE[invite.role] || 'a member'}{invite.rooms?.length && needsRooms(invite.role) ? ` for ${invite.rooms.length} room${invite.rooms.length === 1 ? '' : 's'}` : ''}{invite.email ? <> with <strong>{invite.email}</strong></> : null}.</>
  );
  const Head = React.useCallback(({ children, lede }) => <Heading headingRef={heading} lede={lede}>{children}</Heading>, []);
  const fe = typeof fieldErr === 'string' ? fieldErr : null;
  const codeScreen = (title, lede, onVerify, label) => (
    <form className={s.form} onSubmit={(e) => { e.preventDefault(); onVerify(); }} noValidate>
      <Head lede={lede}>{title}</Head>
      <div className={s.field}>
        <label className={s.label} htmlFor="cv-code">{label}</label>
        <CodeInput value={code} onChange={setCode} onComplete={(v) => onVerify(v)} invalid={!!fe} describedBy={fe ? errId : undefined} disabled={busy === 'verify'} />
        <FieldError id={errId}>{fe}</FieldError>
      </div>
      <Status tone={status?.tone}>{status?.text}</Status>
      <button className={s.primary} type="submit" disabled={!!busy}>{busy === 'verify' ? 'Checking the code…' : 'Verify code'}</button>
    </form>
  );

  /* ------------------------------------------------------------------ steps */

  if (!database && step === 'email') {
    return (
      <>
        <Head lede="This copy of Coversight runs in your browser only, so there are no accounts to sign in to.">Sign in to Coversight</Head>
        <Status>Sign-in needs the Coversight server. You can still look around the sample restaurant.</Status>
        <button className={s.primary} type="button" onClick={sample}>Open the sample restaurant</button>
      </>
    );
  }

  if (step === 'sample') {
    return (
      <>
        <Head lede="A private copy of the Rosewood sample group, a made-up restaurant. Nothing you change is seen by anyone else.">Opening the sample…</Head>
        <Status tone={status?.tone}>{status?.text}</Status>
        {status?.tone === 'bad' && <button className={s.primary} type="button" onClick={sample}>Try again</button>}
        {status?.tone === 'bad' && <button className={s.link} type="button" onClick={() => to('email')}><Icon name="ArrowLeft" size={16} />Back to sign in</button>}
      </>
    );
  }

  if (step === 'join' && who) {
    return (
      <>
        <Head lede={invitedLine}>Join {invite.org}</Head>
        <p className={s.small}>Signed in as <strong>{who.email}</strong>.</p>
        <Status tone={status?.tone}>{status?.text}</Status>
        <button className={s.primary} type="button" onClick={joinSignedIn} disabled={!!busy}>{busy === 'join' ? 'Joining…' : `Join ${invite.org}`}</button>
        <div className={s.links}><button className={s.link} type="button" onClick={switchAccount} disabled={!!busy}>Use a different account</button></div>
      </>
    );
  }

  if (step === 'wrong') {
    return (
      <>
        <Head lede={<>This invite to {invite.org} is for <strong>{invite.email}</strong>, and you’re signed in as <strong>{who?.email}</strong>.</>}>Switch accounts to join</Head>
        <p className={s.small}>The invite still works. Sign in with {invite.email} to use it.</p>
        <button className={s.primary} type="button" onClick={switchAccount} disabled={!!busy}>{busy === 'switch' ? 'Signing out…' : `Sign in as ${invite.email}`}</button>
      </>
    );
  }

  if (step === 'company') {
    return (
      <>
        <Head lede={<>{company?.name || 'Your company'} signs in to Coversight with its own company accounts. You’ll use the same sign-in you use for work email.</>}>Sign in with your company</Head>
        <p className={s.small}>Signing in as <strong>{email.trim()}</strong>.</p>
        <Status tone={status?.tone}>{status?.text}</Status>
        <button className={s.primary} type="button" onClick={() => companySignIn()} disabled={!!busy}>{busy === 'company' ? 'Opening your company sign-in…' : 'Continue to company sign-in'}</button>
        <div className={s.links}>
          <button className={s.link} type="button" onClick={() => (methods.code ? sendCode() : to('password'))} disabled={!!busy}>{methods.code ? 'Email me a code instead' : 'Use password instead'}</button>
          <button className={`${s.link} ${s.quiet}`} type="button" onClick={() => to('email')}>Change email</button>
        </div>
        <p className={s.small}>If your group allows only company sign-in, a code or password will bring you back here.</p>
      </>
    );
  }

  if (step === 'company-required') {
    return (
      <>
        <Head lede="Your restaurant group lets people in through its company sign-in only.">Use your company sign-in</Head>
        {who?.email && <p className={s.small}>Signed in as <strong>{who.email}</strong>.</p>}
        <Status tone={status?.tone}>{status?.text}</Status>
        <button className={s.primary} type="button" onClick={() => companySignIn(who?.email || email.trim())} disabled={!!busy}>{busy === 'company' ? 'Opening your company sign-in…' : 'Continue to company sign-in'}</button>
        <div className={s.links}><button className={`${s.link} ${s.quiet}`} type="button" onClick={switchAccount} disabled={!!busy}>Use a different account</button></div>
      </>
    );
  }

  if (step === 'two-step') {
    return (
      <>
        {codeScreen('Enter your authenticator code', 'Open the authenticator app on your phone and type the 6-digit code it shows for Coversight.', verifySecond, '6-digit code from the app')}
        <div className={s.links}>
          <button className={s.link} type="button" onClick={() => { setBackup(''); to('backup'); }}>Use a backup code</button>
          <button className={`${s.link} ${s.quiet}`} type="button" onClick={switchAccount} disabled={!!busy}>Start again</button>
        </div>
      </>
    );
  }

  if (step === 'backup') {
    return (
      <>
        <form className={s.form} onSubmit={verifyBackup} noValidate>
          <Head lede="One of the codes you saved when you turned on two-step sign-in. Each works once.">Enter a backup code</Head>
          <div className={s.field}>
            <label className={s.label} htmlFor="cv-backup">Backup code</label>
            <input id="cv-backup" className={`${s.input} ${s.textInput}`} autoComplete="off" autoCapitalize="none" spellCheck={false} value={backup} onChange={(e) => setBackup(e.target.value)} aria-invalid={fe ? 'true' : 'false'} aria-describedby={fe ? errId : undefined} autoFocus />
            <FieldError id={errId}>{fe}</FieldError>
          </div>
          <Status tone={status?.tone}>{status?.text}</Status>
          <button className={s.primary} type="submit" disabled={!!busy}>{busy === 'verify' ? 'Checking…' : 'Sign in'}</button>
        </form>
        <div className={s.links}>
          <button className={s.link} type="button" onClick={() => { setCode(''); to('two-step'); }}>Use the app instead</button>
          {support && <a className={`${s.link} ${s.quiet}`} href={`mailto:${support}?subject=${encodeURIComponent('Locked out of Coversight')}`}>No codes left? Email support</a>}
        </div>
      </>
    );
  }

  if (step === 'enroll') {
    return (
      <>
        <Head lede="Your restaurant group requires it for your role. It takes about a minute, once.">Set up two-step sign-in</Head>
        <TwoStepSetup onDone={() => go()} onConfirm={switchAccount} />
        <div className={s.links}><button className={`${s.link} ${s.quiet}`} type="button" onClick={switchAccount} disabled={!!busy}>Use a different account</button></div>
      </>
    );
  }

  if (step === 'code') {
    return (
      <>
        {codeScreen('Check your email', <>We sent a 6-digit code to <strong>{email.trim()}</strong>. It works for 10 minutes.</>, verifyCode, '6-digit code')}
        <div className={s.links}>
          <button className={s.link} type="button" onClick={() => sendCode()} disabled={!!busy || resendIn > 0}>{resendIn > 0 ? `Resend code in ${resendIn}s` : 'Resend code'}</button>
          <button className={s.link} type="button" onClick={() => to('password')}>Use password</button>
          <button className={`${s.link} ${s.quiet}`} type="button" onClick={() => to('email')}>Change email</button>
        </div>
        <p className={s.small}>No email after a minute? Check spam, or use your password. If your account was made with a password, sign in with it once and codes will work after that.</p>
      </>
    );
  }

  if (step === 'verify') {
    return (
      <>
        {codeScreen('Confirm your email', <>We sent a 6-digit code to <strong>{who?.email || email.trim()}</strong>, so we know it’s yours. After this, you can sign in with a code.</>, verifyEmail, '6-digit code')}
        <div className={s.links}>
          <button className={s.link} type="button" onClick={() => startVerify(who?.email || email.trim())} disabled={!!busy || resendIn > 0}>{resendIn > 0 ? `Resend code in ${resendIn}s` : 'Resend code'}</button>
          {!invite && <button className={`${s.link} ${s.quiet}`} type="button" onClick={() => finish()}>Not now</button>}
        </div>
      </>
    );
  }

  if (step === 'password') {
    return (
      <>
        <form className={s.form} onSubmit={signInPassword} noValidate>
          <Head lede={<>Signing in as <strong>{email.trim()}</strong>.</>}>Enter your password</Head>
          <div className={s.field}>
            <label className={s.label} htmlFor="cv-pw">Password</label>
            <div className={s.pwWrap}>
              <input id="cv-pw" className={s.input} type={showPw ? 'text' : 'password'} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={fe ? 'true' : 'false'} aria-describedby={fe ? errId : undefined} autoFocus />
              <button className={s.pwToggle} type="button" onClick={() => setShowPw(!showPw)} aria-pressed={showPw} aria-controls="cv-pw">
                <Icon name={showPw ? 'EyeOff' : 'Eye'} size={16} />{showPw ? 'Hide' : 'Show'}
              </button>
            </div>
            <FieldError id={errId}>{fe}</FieldError>
          </div>
          <Status tone={status?.tone}>{status?.text}</Status>
          <button className={s.primary} type="submit" disabled={!!busy}>{busy === 'password' ? 'Signing in…' : 'Sign in'}</button>
        </form>
        <div className={s.links}>
          <button className={s.link} type="button" onClick={() => to('forgot')}>Forgot password?</button>
          {methods.code && <button className={s.link} type="button" onClick={() => sendCode()}>Email me a code</button>}
          {!methods.mail && !invite?.email && <button className={s.link} type="button" onClick={() => { setPassword(''); to('create'); }}>New here? Create an account</button>}
          <button className={`${s.link} ${s.quiet}`} type="button" onClick={() => to('email')}>Change email</button>
        </div>
      </>
    );
  }

  if (step === 'create') {
    return (
      <>
        <form className={s.form} onSubmit={createWithPassword} noValidate>
          <Head lede={<>For <strong>{email.trim()}</strong>.</>}>Create your account</Head>
          <div className={s.field}>
            <label className={s.label} htmlFor="cv-newpw">Choose a password</label>
            <div className={s.pwWrap}>
              <input id="cv-newpw" className={s.input} type={showPw ? 'text' : 'password'} autoComplete="new-password" minLength={15} value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={fe ? 'true' : 'false'} aria-describedby={`cv-pw-hint${fe ? ` ${errId}` : ''}`} autoFocus />
              <button className={s.pwToggle} type="button" onClick={() => setShowPw(!showPw)} aria-pressed={showPw} aria-controls="cv-newpw"><Icon name={showPw ? 'EyeOff' : 'Eye'} size={16} />{showPw ? 'Hide' : 'Show'}</button>
            </div>
            <span id="cv-pw-hint" className={s.hint}>15 or more characters. A short phrase you’ll remember works well.</span>
            <FieldError id={errId}>{fe}</FieldError>
          </div>
          <Status tone={status?.tone}>{status?.text}</Status>
          <button className={s.primary} type="submit" disabled={!!busy}>{busy === 'create' ? 'Creating your account…' : 'Create account'}</button>
        </form>
        <div className={s.links}><button className={`${s.link} ${s.quiet}`} type="button" onClick={() => to('password')}><Icon name="ArrowLeft" size={16} />Back</button></div>
      </>
    );
  }

  if (step === 'forgot') {
    if (!methods.mail) {
      return (
        <>
          <Head>Reset your password</Head>
          <Status>Email isn’t set up for Coversight right now, so we can’t send a reset link.</Status>
          <div className={s.form}>
            {methods.google && <button className={`${s.secondary} ${s.google}`} type="button" onClick={google}><GoogleMark />Continue with Google</button>}
            {support ? <a className={s.secondary} href={`mailto:${support}?subject=${encodeURIComponent('Help signing in to Coversight')}`}><Icon name="Mail" size={16} />Email Coversight support</a>
              : <p className={s.small}>Ask your restaurant’s owner or admin to send you a new invite.</p>}
          </div>
          <div className={s.links}><button className={`${s.link} ${s.quiet}`} type="button" onClick={() => to('password')}><Icon name="ArrowLeft" size={16} />Back to sign in</button></div>
        </>
      );
    }
    return (
      <>
        <form className={s.form} onSubmit={sendReset} noValidate>
          <Head lede="We’ll email you a link to choose a new one.">Reset your password</Head>
          <div className={s.field}>
            <label className={s.label} htmlFor="cv-email">Email address</label>
            <input id="cv-email" className={s.input} type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={fe ? 'true' : 'false'} aria-describedby={fe ? errId : undefined} />
            <FieldError id={errId}>{fe}</FieldError>
          </div>
          <Status tone={status?.tone}>{status?.text}</Status>
          <button className={s.primary} type="submit" disabled={!!busy}>{busy === 'reset' ? 'Sending…' : 'Send reset link'}</button>
        </form>
        <div className={s.links}><button className={`${s.link} ${s.quiet}`} type="button" onClick={() => to(email ? 'password' : 'email')}><Icon name="ArrowLeft" size={16} />Back to sign in</button></div>
      </>
    );
  }

  if (step === 'reset-sent') {
    return (
      <>
        <Head lede={<>If <strong>{email.trim()}</strong> has a Coversight account, a reset link is on its way. It works once, for an hour.</>}>Check your email</Head>
        <p className={s.small}>Saving a new password signs you out on every other device. No email after a few minutes? Check spam{support ? <>, or <a className={s.link} href={`mailto:${support}`}>email support</a></> : ''}.</p>
        <div className={s.links}><button className={s.link} type="button" onClick={() => to('email')}><Icon name="ArrowLeft" size={16} />Back to sign in</button></div>
      </>
    );
  }

  if (step === 'setup') {
    const err = fieldErr && typeof fieldErr === 'object' ? fieldErr : {};
    return (
      <form className={s.form} onSubmit={finishSetup} noValidate>
        <Head lede={invite ? `You’re in ${invite.org}. One last thing.` : ownGroups ? 'Three quick things, then you drop in your files. Most restaurants are loaded in under 10 minutes.' : 'Two quick things, then you’re in. You’ll start on a private copy of our sample restaurant until your own data is connected.'}>Set up your account</Head>
        <div className={s.field}>
          <label className={s.label} htmlFor="cv-name">Your name</label>
          <input id="cv-name" className={s.input} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={err.name ? 'true' : 'false'} aria-describedby={err.name ? 'cv-name-err' : undefined} autoFocus />
          <FieldError id="cv-name-err">{err.name}</FieldError>
        </div>
        {!invite && (
          <div className={s.field}>
            <label className={s.label} htmlFor="cv-group">{ownGroups ? 'Restaurant name' : 'Restaurant group name'}</label>
            <input id="cv-group" className={s.input} autoComplete="organization" value={group} onChange={(e) => setGroup(e.target.value)} aria-invalid={err.group ? 'true' : 'false'} aria-describedby={`cv-group-hint${err.group ? ' cv-group-err' : ''}`} />
            <span id="cv-group-hint" className={s.hint}>{ownGroups ? 'As your guests know it.' : 'One restaurant? Use its name.'}</span>
            <FieldError id="cv-group-err">{err.group}</FieldError>
          </div>
        )}
        {!invite && ownGroups && (
          <div className={s.field}>
            <label className={s.label} htmlFor="cv-seats">Seats</label>
            <input id="cv-seats" className={s.input} inputMode="numeric" autoComplete="off" value={seats} onChange={(e) => setSeats(e.target.value)} aria-invalid={err.seats ? 'true' : 'false'} aria-describedby={`cv-seats-hint${err.seats ? ' cv-seats-err' : ''}`} />
            <span id="cv-seats-hint" className={s.hint}>Dining room and bar together. A rough count is fine.</span>
            <FieldError id="cv-seats-err">{err.seats}</FieldError>
          </div>
        )}
        {legal && (
          <div className={s.field}>
            <label className={s.check}>
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} aria-invalid={err.agree ? 'true' : 'false'} aria-describedby={err.agree ? 'cv-agree-err' : undefined} />
              <span>I agree to the <a href={legal.terms} target="_blank" rel="noopener noreferrer">terms</a> and the <a href={legal.privacy} target="_blank" rel="noopener noreferrer">privacy policy</a><span>Sharing with restaurants like yours stays off until your owner turns it on.</span></span>
            </label>
            <FieldError id="cv-agree-err">{err.agree}</FieldError>
          </div>
        )}
        <Status tone={status?.tone}>{status?.text}</Status>
        <button className={s.primary} type="submit" disabled={!!busy}>{busy === 'setup' ? 'Getting things ready…' : 'Set up my restaurant'}</button>
      </form>
    );
  }

  /* email (the first screen) */
  return (
    <>
      <form className={s.form} onSubmit={continueEmail} noValidate>
        <Head lede={invitedLine}>{invite ? `Join ${invite.org}` : 'Sign in to Coversight'}</Head>
        <div className={s.field}>
          <label className={s.label} htmlFor="cv-email">Email address</label>
          <input id="cv-email" className={s.input} type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={fe ? 'true' : 'false'} aria-describedby={fe ? errId : undefined} autoFocus={!notice} />
          <FieldError id={errId}>{fe}</FieldError>
        </div>
        {guest && <p className={s.small}>You’re looking around the sample as a guest. Signing in leaves the sample.</p>}
        <label className={s.check}>
          <input type="checkbox" checked={shared} onChange={(e) => toggleShared(e.target.checked)} />
          <span>This is a shared device<span>Like the host-stand tablet. Signs out after 30 idle minutes, and always within 12 hours.</span></span>
        </label>
        <Status tone={status?.tone}>{status?.text}</Status>
        <button className={s.primary} type="submit" disabled={!!busy}>{busy === 'code' ? 'Sending your code…' : busy === 'route' ? 'Checking…' : 'Continue'}</button>
      </form>
      {(methods.code || methods.google || canPasskey) && (
        <div className={s.form}>
          {methods.code && <div className={s.links}><button className={s.link} type="button" onClick={() => { clear(); if (!validEmail(email)) { setFieldErr('Enter your email address first, like name@restaurant.com.'); return; } to('password'); }}>Use password</button></div>}
          {canPasskey && <button className={s.secondary} type="button" onClick={passkey} disabled={!!busy}><Icon name="Fingerprint" size={18} />{busy === 'passkey' ? 'Waiting for your passkey…' : 'Sign in with a passkey'}</button>}
          {methods.google && <button className={`${s.secondary} ${s.google}`} type="button" onClick={google} disabled={!!busy}><GoogleMark />Continue with Google</button>}
        </div>
      )}
      {!invite && (
        <div className={s.bottom}>
          <hr className={s.divider} />
          <div className={s.links}><button className={`${s.link} ${s.quiet}`} type="button" onClick={sample} disabled={!!busy}>Just looking? Try the sample restaurant</button></div>
        </div>
      )}
    </>
  );
}
