'use client';

import * as React from 'react';

import { authClient } from '../../lib/client/auth';
import { Icon } from '../kit';
import { Morph } from '../motion';
import { CodeInput } from './CodeInput';

const NO_LINE = 'Couldn’t reach Coversight. Check your connection and try again.';
import s from './auth.module.css';

/*
 * Turning on two-step sign-in: scan a code with an authenticator app, type the
 * six digits it shows, then keep the backup codes. Used on the sign-in screen
 * (when a group requires it) and on the Security page. The server holds every
 * rule; a wrong code or an old session is refused there.
 */

const WHY = {
  INVALID_PASSWORD: 'That password isn’t right. Try again.',
  INVALID_CODE: 'That code didn’t match. Check the app and type the newest code.',
  ACCOUNT_TEMPORARILY_LOCKED: 'Too many wrong codes. Wait 15 minutes, then try again.',
};

const groups = (key) => key.replace(/(.{4})/g, '$1 ').trim();

/**
 * @param {{ onDone: () => void, onCancel?: (() => void) | null, onConfirm?: (() => void) | null, idPrefix?: string }} props
 * `onConfirm` is offered when the server wants a fresh sign-in first.
 */
export function TwoStepSetup({ onDone, onCancel = null, onConfirm = null, idPrefix = 'cv-2s' }) {
  const [stage, setStage] = React.useState('start');
  const [needPw, setNeedPw] = React.useState(false);
  const [password, setPassword] = React.useState('');
  const [uri, setUri] = React.useState('');
  const [qr, setQr] = React.useState('');
  const [codes, setCodes] = React.useState([]);
  const [code, setCode] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState(null);
  const [stale, setStale] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const head = React.useRef(null);
  const first = React.useRef(true);

  React.useEffect(() => { if (first.current) { first.current = false; return; } head.current?.focus(); }, [stage]);
  React.useEffect(() => {
    if (!uri) return undefined;
    let live = true;
    import('qrcode').then((m) => (m.default ?? m).toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })).then((svg) => { if (live) setQr(svg); }).catch(() => { if (live) setQr(''); });
    return () => { live = false; };
  }, [uri]);

  const start = async (e) => {
    e?.preventDefault();
    if (busy) return;
    setErr(null);
    if (needPw && !password) { setErr('Enter your password.'); return; }
    setBusy(true);
    const r = await authClient.twoFactor.enable(needPw ? { password } : {}).catch(() => ({ error: { status: 0 } }));
    setBusy(false);
    if (r.error) {
      if (r.error.code === 'INVALID_PASSWORD' && !needPw) { setNeedPw(true); return; }
      if (r.error.code === 'CONFIRM_IDENTITY') { setStale(true); return; }
      setErr(r.error.status === 0 ? NO_LINE : WHY[r.error.code] || r.error.message || 'That didn’t work. Try again.');
      return;
    }
    setUri(r.data.totpURI);
    setCodes(r.data.backupCodes || []);
    setPassword('');
    setStage('scan');
  };

  const verify = async (value = code) => {
    if (busy) return;
    setErr(null);
    if (value.length !== 6) { setErr('Enter all 6 digits.'); return; }
    setBusy(true);
    const r = await authClient.twoFactor.verifyTotp({ code: value }).catch(() => ({ error: { status: 0 } }));
    setBusy(false);
    if (r.error) { setCode(''); setErr(r.error.status === 0 ? NO_LINE : WHY[r.error.code] || 'That code didn’t match. Check the app and type the newest code.'); return; }
    setStage('codes');
  };

  const text = codes.join('\n');
  const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); } catch { setCopied(false); } };
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`Coversight backup codes\nEach code works once.\n\n${text}\n`], { type: 'text/plain' }));
    a.download = 'coversight-backup-codes.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (stale) {
    return (
      <div className={s.form}>
        <div className={s.status} role="status"><Icon name="Lock" size={16} /><span>To set this up, sign in again first. It keeps someone who picks up an unlocked device from changing how you sign in.</span></div>
        {onConfirm && <button className={s.primary} type="button" onClick={onConfirm}>Sign in again</button>}
        {onCancel && <button className={s.link} type="button" onClick={onCancel}>Not now</button>}
      </div>
    );
  }

  if (stage === 'scan') {
    const secret = (() => { try { return new URL(uri).searchParams.get('secret') || ''; } catch { return ''; } })();
    return (
      <form className={s.form} onSubmit={(e) => { e.preventDefault(); verify(); }} noValidate>
        <h2 className={s.subhead} ref={head} tabIndex={-1}>Scan this with your authenticator app</h2>
        <p className={s.small}>Open Google Authenticator, Microsoft Authenticator, 1Password or any authenticator app, and add an account by scanning.</p>
        <div className={s.qrRow}>
          {qr ? <div className={s.qr} role="img" aria-label="QR code to add Coversight to your authenticator app" dangerouslySetInnerHTML={{ __html: qr }} /> : <div className={s.qr} aria-hidden="true" />}
          <div className={s.field}>
            <span className={s.label}>Can’t scan? Type this key</span>
            <code className={s.secret}>{groups(secret)}</code>
          </div>
        </div>
        <div className={s.field}>
          <label className={s.label} htmlFor={`${idPrefix}-code`}>6-digit code from the app</label>
          <CodeInput id={`${idPrefix}-code`} value={code} onChange={setCode} onComplete={(v) => verify(v)} invalid={!!err} describedBy={err ? `${idPrefix}-err` : undefined} disabled={busy} />
          {err && <p id={`${idPrefix}-err`} className={s.fieldError} role="alert"><Icon name="CircleAlert" size={14} />{err}</p>}
        </div>
        <button className={s.primary} type="submit" disabled={busy}><Morph>{busy ? 'Checking the code…' : 'Turn on two-step sign-in'}</Morph></button>
        {onCancel && <button className={`${s.link} ${s.quiet}`} type="button" onClick={onCancel}>Cancel</button>}
      </form>
    );
  }

  if (stage === 'codes') {
    return (
      <div className={s.form}>
        <h2 className={s.subhead} ref={head} tabIndex={-1}>Two-step sign-in is on. Save your backup codes</h2>
        <p className={s.small}>If you lose your phone, one of these gets you in. Each works once. Keep them somewhere safe, not on this device. They won’t be shown again.</p>
        <ul className={s.codes} aria-label="Backup codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
        <div className={s.links}>
          <button className={s.link} type="button" onClick={copy}><Icon name={copied ? 'Check' : 'Copy'} size={16} />{copied ? 'Copied' : 'Copy codes'}</button>
          <button className={s.link} type="button" onClick={download}><Icon name="Download" size={16} />Download</button>
        </div>
        <button className={s.primary} type="button" onClick={onDone}>I saved them</button>
      </div>
    );
  }

  return (
    <form className={s.form} onSubmit={start} noValidate>
      <p className={s.small}>After your code or password, Coversight asks for a 6-digit code from an app on your phone. Someone who gets your email or password still can’t get in.</p>
      {needPw && (
        <div className={s.field}>
          <label className={s.label} htmlFor={`${idPrefix}-pw`}>Your password, to confirm it’s you</label>
          <input id={`${idPrefix}-pw`} className={s.input} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={err ? 'true' : 'false'} autoFocus />
        </div>
      )}
      {err && <p className={s.fieldError} role="alert"><Icon name="CircleAlert" size={14} />{err}</p>}
      <button className={s.primary} type="submit" disabled={busy}><Morph>{busy ? 'Getting it ready…' : 'Set up with an authenticator app'}</Morph></button>
      {onCancel && <button className={`${s.link} ${s.quiet}`} type="button" onClick={onCancel}>Not now</button>}
    </form>
  );
}
