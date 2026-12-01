'use client';

import * as React from 'react';

import { safeNext } from '../../lib/auth/next.js';
import { authClient } from '../../lib/client/auth';
import { Icon } from '../kit';
import { CodeInput } from './CodeInput';
import s from './auth.module.css';

/*
 * The one sign-in flow (docs/SIGN_IN.md): email first, then a 6-digit code by
 * default, the password as the other way in, Google when it is set up, and
 * the sample in one tap. /login, /join/<invite> and the "forgot" link all run
 * here, so they look and behave the same. The server decides which methods
 * exist (`methods`) and enforces every rule; this only draws the next step.
 */

const ROLE = { owner: 'an owner', admin: 'an admin', gm: 'a GM', floor: 'a floor manager' };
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
 *   methods: { code: boolean, password: boolean, google: boolean, mail: boolean },
 *   database?: boolean, next?: string | null,
 *   invite?: { token: string, org: string, role: string, rooms: string[] | null, email: string | null } | null,
 *   notice?: string | null, support?: string | null, initialStep?: string,
 *   signedIn?: { email: string, name: string, emailVerified: boolean } | null, guest?: boolean,
 * }} props
 */
export function LoginFlow({ methods, database = true, next: nextRaw = null, invite = null, notice = null, support = null, initialStep = 'email', signedIn = null, guest = false }) {
  const next = safeNext(nextRaw);
  const [step, setStep] = React.useState(initialStep);
  const [email, setEmail] = React.useState(invite?.email || '');
  const [password, setPassword] = React.useState('');
  const [showPw, setShowPw] = React.useState(false);
  const [code, setCode] = React.useState('');
  const [name, setName] = React.useState('');
  const [group, setGroup] = React.useState('');
  const [shared, setSharedState] = React.useState(false);
  const [busy, setBusy] = React.useState(null);
  const [fieldErr, setFieldErr] = React.useState(null);
  const [status, setStatus] = React.useState(notice ? { tone: notice === 'reset' ? 'good' : 'info', text: NOTICE[notice] || null } : null);
  const [resendIn, setResendIn] = React.useState(0);
  const [who, setWho] = React.useState(signedIn);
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
  const fail = (error) => {
    const e = explain(error);
    if (e.where === 'field') setFieldErr(e.text); else setStatus({ tone: 'bad', text: e.text });
  };
  const to = (st) => { clear(); setStep(st); };
  const toggleShared = (on) => { setShared(on); setSharedState(on); };
  const validEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

  /* After any sign-in: join the invite first (never a sample before it), then finish a new account, then go. */
  async function afterSignIn(user) {
    setWho({ email: user.email, name: user.name, anonymous: false, emailVerified: user.emailVerified });
    if (invite) {
      const r = await fetch('/api/invites/accept', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: invite.token }) });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) {
        if (b.code === 'verify_email') { await startVerify(user.email); return; }
        if (b.code === 'wrong_account') { setStep('wrong'); setStatus(null); setFieldErr(null); return; }
        setBusy(null);
        setStatus({ tone: 'bad', text: b.error || 'Couldn’t join. Try again.' });
        return;
      }
      if (!user.name) { setBusy(null); to('setup'); return; }
      go('/today/');
      return;
    }
    if (!user.name) { setBusy(null); to('setup'); return; }
    if (methods.mail && user.emailVerified === false) { await startVerify(user.email); return; }
    go();
  }

  async function sendCode(e) {
    e?.preventDefault();
    if (busy) return;
    clear();
    if (!validEmail(email)) { setFieldErr('Enter your email address, like name@restaurant.com.'); return; }
    setBusy('code');
    const r = await authClient.emailOtp.sendVerificationOtp({ email: email.trim(), type: 'sign-in' });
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
    const r = await authClient.signIn.emailOtp({ email: email.trim(), otp: value });
    if (r.error) { setBusy(null); setCode(''); fail(r.error); return; }
    await afterSignIn(r.data.user);
  }

  async function signInPassword(e) {
    e.preventDefault();
    if (busy) return;
    clear();
    if (!password) { setFieldErr('Enter your password.'); return; }
    setBusy('password');
    const r = await authClient.signIn.email({ email: email.trim(), password });
    if (r.error) { setBusy(null); fail(r.error); return; }
    await afterSignIn(r.data.user);
  }

  async function createWithPassword(e) {
    e.preventDefault();
    if (busy) return;
    clear();
    if (password.length < 15) { setFieldErr('Use at least 15 characters. A short phrase you’ll remember works well.'); return; }
    setBusy('create');
    const r = await authClient.signUp.email({ email: email.trim(), password, name: '' });
    if (r.error) { setBusy(null); fail(r.error); return; }
    await afterSignIn(r.data.user);
  }

  async function startVerify(address) {
    setBusy('verify-send');
    const r = await authClient.emailOtp.sendVerificationOtp({ email: address, type: 'email-verification' });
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
    const r = await authClient.emailOtp.verifyEmail({ email: address, otp: value });
    if (r.error) { setBusy(null); setCode(''); fail(r.error); return; }
    await afterSignIn({ email: address, name: who?.name ?? '', emailVerified: true });
  }

  async function sendReset(e) {
    e.preventDefault();
    if (busy) return;
    clear();
    if (!validEmail(email)) { setFieldErr('Enter your email address, like name@restaurant.com.'); return; }
    setBusy('reset');
    const r = await authClient.requestPasswordReset({ email: email.trim(), redirectTo: '/reset-password/' });
    setBusy(null);
    if (r.error && (r.error.status === 429 || r.error.status >= 500)) { fail(r.error); return; }
    to('reset-sent');
  }

  async function finishSetup(e) {
    e.preventDefault();
    if (busy) return;
    clear();
    if (!name.trim()) { setFieldErr({ name: 'Add your name.' }); return; }
    if (!invite && group.trim().length < 2) { setFieldErr({ group: 'Add your restaurant group’s name.' }); return; }
    setBusy('setup');
    const r = await fetch('/api/account/setup', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name.trim(), group: invite ? null : group.trim() }) });
    const b = await r.json().catch(() => ({}));
    if (!r.ok) { setBusy(null); setStatus({ tone: 'bad', text: r.status >= 500 ? 'Coversight can’t finish setting up right now. Try again, your details are kept.' : b.error || 'That didn’t work. Try again.' }); return; }
    go(invite ? '/today/' : next);
  }

  async function google() {
    if (busy) return;
    clear();
    setBusy('google');
    const back = invite ? `/join/${invite.token}/` : next;
    const r = await authClient.signIn.social({ provider: 'google', callbackURL: back, newUserCallbackURL: back, errorCallbackURL: `/login/?error=google${invite ? `&invite=${encodeURIComponent(invite.token)}` : ''}` });
    if (r?.error) { setBusy(null); fail(r.error); }
  }

  async function sample() {
    if (busy) return;
    clear();
    setBusy('sample');
    setStep('sample');
    if (!database) { go('/today/'); return; }
    const r = await authClient.signIn.anonymous();
    if (r.error) { setBusy(null); setStatus({ tone: 'bad', text: 'The sample didn’t open. Try again.' }); return; }
    go('/today/');
  }

  async function switchAccount() {
    setBusy('switch');
    try { await authClient.signOut(); } catch { /* signed out either way */ }
    setBusy(null);
    setWho(null);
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
    <>You’re invited as {ROLE[invite.role] || 'a member'}{invite.rooms?.length && invite.role !== 'owner' && invite.role !== 'admin' ? ` for ${invite.rooms.length} room${invite.rooms.length === 1 ? '' : 's'}` : ''}{invite.email ? <> with <strong>{invite.email}</strong></> : null}.</>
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
          {!invite && <button className={`${s.link} ${s.quiet}`} type="button" onClick={() => go()}>Not now</button>}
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
        <Head lede={invite ? `You’re in ${invite.org}. One last thing.` : 'Two quick things, then you’re in. You’ll start on a private copy of our sample restaurant until your own data is connected.'}>Set up your account</Head>
        <div className={s.field}>
          <label className={s.label} htmlFor="cv-name">Your name</label>
          <input id="cv-name" className={s.input} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={err.name ? 'true' : 'false'} aria-describedby={err.name ? 'cv-name-err' : undefined} autoFocus />
          <FieldError id="cv-name-err">{err.name}</FieldError>
        </div>
        {!invite && (
          <div className={s.field}>
            <label className={s.label} htmlFor="cv-group">Restaurant group name</label>
            <input id="cv-group" className={s.input} autoComplete="organization" value={group} onChange={(e) => setGroup(e.target.value)} aria-invalid={err.group ? 'true' : 'false'} aria-describedby={`cv-group-hint${err.group ? ' cv-group-err' : ''}`} />
            <span id="cv-group-hint" className={s.hint}>One restaurant? Use its name.</span>
            <FieldError id="cv-group-err">{err.group}</FieldError>
          </div>
        )}
        <Status tone={status?.tone}>{status?.text}</Status>
        <button className={s.primary} type="submit" disabled={!!busy}>{busy === 'setup' ? 'Getting things ready…' : 'Get started'}</button>
      </form>
    );
  }

  /* email (the first screen) */
  return (
    <>
      <form className={s.form} onSubmit={methods.code ? sendCode : (e) => { e.preventDefault(); clear(); if (!validEmail(email)) { setFieldErr('Enter your email address, like name@restaurant.com.'); return; } to('password'); }} noValidate>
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
        <button className={s.primary} type="submit" disabled={!!busy}>{busy === 'code' ? 'Sending your code…' : 'Continue'}</button>
      </form>
      {(methods.code || methods.google) && (
        <div className={s.form}>
          {methods.code && <div className={s.links}><button className={s.link} type="button" onClick={() => { clear(); if (!validEmail(email)) { setFieldErr('Enter your email address first, like name@restaurant.com.'); return; } to('password'); }}>Use password</button></div>}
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
