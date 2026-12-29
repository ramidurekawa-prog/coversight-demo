'use client';

import * as React from 'react';

import { authClient } from '../../lib/client/auth';
import { Icon } from '../kit';
import { Morph } from '../motion';
import s from './auth.module.css';

/* Better Auth sends people here from the reset email with ?token=… (or ?error=INVALID_TOKEN).
   Saving uses the link once and signs the account out everywhere (server/auth.ts). */
export function ResetFlow() {
  const [token, setToken] = React.useState(undefined);
  const [pw, setPw] = React.useState('');
  const [show, setShow] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState(null);
  const [status, setStatus] = React.useState(null);
  const [expired, setExpired] = React.useState(false);
  React.useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setToken(q.get('token'));
    setExpired(!!q.get('error') || !q.get('token'));
  }, []);
  const submit = async (e) => {
    e.preventDefault();
    if (busy || !token) return;
    setErr(null); setStatus(null);
    if (pw.length < 15) { setErr('Use at least 15 characters. A short phrase you’ll remember works well.'); return; }
    setBusy(true);
    const r = await authClient.resetPassword({ newPassword: pw, token }).catch(() => ({ error: { status: 0 } }));
    if (r.error) {
      setBusy(false);
      if (r.error.code === 'INVALID_TOKEN' || r.error.status === 400 && /token/i.test(r.error.message || '')) { setExpired(true); return; }
      if (r.error.status === 429) { setStatus('Too many tries. Wait a minute, then try again.'); return; }
      if (!r.error.status || r.error.status >= 500) { setStatus('Coversight can’t save passwords right now. Try again in a minute.'); return; }
      setErr(r.error.message || 'That password can’t be used. Try another.');
      return;
    }
    window.location.assign('/login/?reason=reset');
  };
  if (token === undefined) return <div><h1 className={s.heading}>Choose a new password</h1></div>;
  if (expired) {
    return (
      <>
        <div>
          <h1 className={s.heading}>This link has expired</h1>
          <p className={s.lede}>Reset links work once, for an hour. Ask for a new one and use the newest email.</p>
        </div>
        <a className={s.primary} href="/login/?step=forgot" style={{ textDecoration: 'none' }}>Request a new link</a>
        <div className={s.links}><a className={`${s.link} ${s.quiet}`} href="/login/"><Icon name="ArrowLeft" size={16} />Back to sign in</a></div>
      </>
    );
  }
  return (
    <form className={s.form} onSubmit={submit} noValidate>
      <div>
        <h1 className={s.heading}>Choose a new password</h1>
        <p className={s.lede}>Saving it signs you out on every other device.</p>
      </div>
      <div className={s.field}>
        <label className={s.label} htmlFor="cv-reset-pw">New password</label>
        <div className={s.pwWrap}>
          <input id="cv-reset-pw" className={s.input} type={show ? 'text' : 'password'} autoComplete="new-password" minLength={15} required value={pw} onChange={(e) => setPw(e.target.value)} aria-invalid={err ? 'true' : 'false'} aria-describedby={`cv-reset-hint${err ? ' cv-reset-err' : ''}`} autoFocus />
          <button className={s.pwToggle} type="button" onClick={() => setShow(!show)} aria-pressed={show} aria-controls="cv-reset-pw"><Icon name={show ? 'EyeOff' : 'Eye'} size={16} />{show ? 'Hide' : 'Show'}</button>
        </div>
        <span id="cv-reset-hint" className={s.hint}>15 or more characters. A short phrase you’ll remember works well. Passwords seen in data breaches are refused.</span>
        {err && <p id="cv-reset-err" className={s.fieldError} role="alert"><Icon name="CircleAlert" size={14} />{err}</p>}
      </div>
      {status && <div className={`${s.status} ${s.bad}`} role="alert"><Icon name="CircleAlert" size={16} /><span>{status}</span></div>}
      <button className={s.primary} type="submit" disabled={busy}><Morph>{busy ? 'Saving…' : 'Save password'}</Morph></button>
    </form>
  );
}
