'use client';

// "Confirm it's you" (server/step-up.ts). A sensitive change made more than 30
// minutes after signing in is refused with reason "confirm". Rather than every
// page handling that, this sheet watches the app's own API replies: on such a
// refusal it asks the person to confirm (their authenticator code, else their
// password, else signing in again), then sends the very same request once
// more. Cancel hands the page the refusal, which it shows as any other error.
// Mounted once, from the root layout, so page files stay untouched.
import * as React from 'react';

import { CONFIRM_REASON } from '../lib/auth/step-up.js';
import { authClient } from '../lib/client/auth';
import { CodeInput } from './auth/CodeInput';
import { useDialogFocus } from './dialog';
import { Button, Icon } from './kit';

/** One question at a time: requests refused while the sheet is open wait for the same answer. */
let open = null;
let show = null;

function ask(message) {
  if (open) return open;
  if (!show) return Promise.resolve(false);
  open = new Promise((resolve) => show({ message, resolve })).finally(() => { open = null; });
  return open;
}

/** Only the app's own API, never the sign-in library's routes (they answer for themselves). */
const ours = (input) => {
  if (typeof input !== 'string') return false;
  try {
    const u = new URL(input, window.location.href);
    return u.origin === window.location.origin && u.pathname.startsWith('/api/') && !u.pathname.startsWith('/api/auth/') && !u.pathname.startsWith('/api/account/confirm');
  } catch { return false; }
};

/** Wrap fetch once per page load. A body that can't be sent twice (a stream) is never retried. */
function watchFetch() {
  if (typeof window === 'undefined' || window.__cvConfirm) return;
  window.__cvConfirm = true;
  const send = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const res = await send(input, init);
    if (res.status !== 403 || !ours(input) || (init?.body && typeof init.body !== 'string' && !(init.body instanceof FormData))) return res;
    const body = await res.clone().json().catch(() => null);
    if (body?.reason !== CONFIRM_REASON) return res;
    return (await ask(body.error)) ? send(input, init) : res;
  };
}

const field = { height: 40, padding: '0 12px', borderRadius: 'var(--r-ctl)', border: '1px solid var(--border-strong)', background: 'var(--surface)', color: 'var(--fg-1)', font: 'inherit', fontSize: 'var(--text-sm)', width: '100%', maxWidth: 320 };

function Sheet({ message, done }) {
  const ref = React.useRef(null);
  const [way, setWay] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const [value, setValue] = React.useState('');
  const [err, setErr] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  useDialogFocus(ref, () => done(false));

  React.useEffect(() => {
    let live = true;
    fetch('/api/account/confirm', { credentials: 'same-origin' }).then((r) => r.json()).then((j) => { if (live) { if (j?.fresh) done(true); else setWay(j?.way ?? 'sign-in'); } }).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [done]);

  const code = async (v = value) => {
    if (v.length !== 6 || busy) return;
    setBusy(true); setErr(null);
    const r = await authClient.twoFactor.verifyTotp({ code: v }).catch(() => ({ error: true }));
    setBusy(false);
    if (r?.error) { setValue(''); setErr('That code didn’t match. Type the newest one.'); return; }
    done(true);
  };
  const password = async (e) => {
    e.preventDefault();
    if (!value || busy) return;
    setBusy(true); setErr(null);
    const r = await fetch('/api/account/confirm', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: value }) }).catch(() => null);
    const j = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) { setValue(''); setErr(j?.error || 'That didn’t work. Try again.'); return; }
    done(true);
  };
  const again = async () => {
    try { await authClient.signOut(); } catch { /* either way */ }
    window.location.assign(`/login/?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  };

  return (
    <>
      <div className="cv-scrim" style={{ zIndex: 'var(--z-modal)' }} onClick={() => done(false)} />
      <div ref={ref} className="cv-modal" role="dialog" aria-modal="true" aria-labelledby="cv-confirm-title" aria-describedby="cv-confirm-why" style={{ width: 'min(440px, calc(100% - 32px))' }}>
        <div className="hd">
          <span className="cv-h3" id="cv-confirm-title" tabIndex={-1} data-autofocus={way === 'sign-in' || way === null ? true : undefined}>Confirm it’s you</span>
          <button className="iconbtn" onClick={() => done(false)} aria-label="Close"><Icon name="X" size={18} keep /></button>
        </div>
        <div className="bd">
          <span id="cv-confirm-why" className="cv-small">{message || 'This change needs a recent sign-in.'} It stays confirmed for 30 minutes.</span>
          {failed && <span className="cv-small" role="alert">We couldn’t check how you sign in. Close this and try again.</span>}
          {way === 'authenticator' && (
            <span className="cv-col" style={{ gap: 8 }}>
              <label className="cv-small" htmlFor="cv-step-up-code">The 6-digit code from your authenticator app</label>
              <span style={{ maxWidth: 320 }}><CodeInput id="cv-step-up-code" value={value} onChange={setValue} onComplete={code} invalid={!!err} disabled={busy} /></span>
            </span>
          )}
          {way === 'password' && (
            <form id="cv-step-up-form" className="cv-col" style={{ gap: 8 }} onSubmit={password}>
              <label className="cv-small" htmlFor="cv-step-up-password">Your password</label>
              <input id="cv-step-up-password" data-autofocus style={field} type="password" autoComplete="current-password" value={value} onChange={(e) => setValue(e.target.value)} required />
            </form>
          )}
          {way === 'sign-in' && <span className="cv-small">Sign in again, then make the change. You’ll come back to this page.</span>}
          {err && <span className="cv-small" role="alert" style={{ color: 'var(--error-600)' }}>{err}</span>}
        </div>
        <div className="ft">
          <Button variant="ghost" onClick={() => done(false)}>Cancel</Button>
          {way === 'password' && <Button type="submit" form="cv-step-up-form" disabled={busy || !value}>{busy ? 'Checking…' : 'Confirm'}</Button>}
          {way === 'authenticator' && <Button onClick={() => code()} disabled={busy || value.length !== 6}>{busy ? 'Checking…' : 'Confirm'}</Button>}
          {way === 'sign-in' && <Button onClick={again}>Sign in again</Button>}
        </div>
      </div>
    </>
  );
}

export function ConfirmIdentity() {
  const [q, setQ] = React.useState(null);
  const cur = React.useRef(null);
  React.useEffect(() => {
    watchFetch();
    const open = (next) => { cur.current = next; setQ(next); };
    show = open;
    return () => { if (show === open) show = null; };
  }, []);
  const done = React.useCallback((ok) => { const was = cur.current; cur.current = null; setQ(null); was?.resolve(ok); }, []);
  return q ? <Sheet message={q.message} done={done} /> : null;
}
