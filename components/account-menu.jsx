'use client';

import * as React from 'react';

import { authClient } from '../lib/client/auth';
import { engine, useEngine } from './engine';
import { Button, Icon } from './kit';
import { openHelp } from './help';

/* Your account, in the top bar: sign out on this device or everywhere, and
   link Google (only from a signed-in account, only when it is set up). A
   shared device shows Sign out in words and signs out after 30 idle minutes;
   the server enforces both limits on its own (server/auth-store.ts). */

const IDLE_MS = 30 * 60e3;
const sharedDevice = () => typeof document !== 'undefined' && /(?:^|;\s*)cv-shared=1(?:;|$)/.test(document.cookie);

export function AccountMenu() {
  const eng = useEngine();
  const [open, setOpen] = React.useState(false);
  const [shared, setShared] = React.useState(false);
  const [msg, setMsg] = React.useState(null);
  const [busy, setBusy] = React.useState(null);
  const [linked, setLinked] = React.useState(null);
  const box = React.useRef(null);
  const anonymous = !!eng.viewer?.anonymous;

  React.useEffect(() => { setShared(sharedDevice()); }, []);

  // A shared device signs itself out after 30 minutes with no input.
  React.useEffect(() => {
    if (!shared) return undefined;
    let t = setTimeout(() => engine.signOut('shared'), IDLE_MS);
    const poke = () => { clearTimeout(t); t = setTimeout(() => engine.signOut('shared'), IDLE_MS); };
    const evs = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
    evs.forEach((e) => window.addEventListener(e, poke, { passive: true }));
    return () => { clearTimeout(t); evs.forEach((e) => window.removeEventListener(e, poke)); };
  }, [shared]);

  React.useEffect(() => {
    if (!open) return undefined;
    if (eng.viewer?.google && linked === null) {
      authClient.listAccounts().then((r) => setLinked(!!r.data?.some((a) => a.providerId === 'google'))).catch(() => setLinked(false));
    }
    const close = (e) => { if (e.key === 'Escape' || (e.type === 'pointerdown' && box.current && !box.current.contains(e.target))) setOpen(false); };
    window.addEventListener('keydown', close);
    window.addEventListener('pointerdown', close);
    return () => { window.removeEventListener('keydown', close); window.removeEventListener('pointerdown', close); };
  }, [open, eng.viewer?.google, linked]);

  if (eng.mode !== 'server') return null;

  const everywhere = async () => {
    setBusy('all');
    const r = await authClient.revokeSessions();
    setBusy(null);
    if (r.error) { setMsg('Couldn’t sign out everywhere. Try again.'); return; }
    engine.signOut();
  };
  const linkGoogle = async () => {
    setBusy('google');
    const r = await authClient.linkSocial({ provider: 'google', callbackURL: window.location.pathname });
    if (r?.error) { setBusy(null); setMsg(r.error.message || 'Couldn’t link Google. Use the Google account with the same email.'); }
  };

  return (
    <span ref={box} className="cv-row nowrap" style={{ gap: 4, position: 'relative' }}>
      <Button size="sm" variant="ghost" icon="UserRound" onClick={() => { setOpen(!open); setMsg(null); }} aria-expanded={open} aria-haspopup="menu" aria-label="Your account" title="Your account" />
      {shared
        ? <Button size="sm" variant="secondary" icon="LogOut" onClick={() => engine.signOut()}>Sign out</Button>
        : <span className="cv-hide-sm"><Button size="sm" variant="ghost" icon="LogOut" onClick={() => engine.signOut()} aria-label="Sign out" title="Sign out" /></span>}
      {open && (
        <div className="cv-card" role="menu" aria-label="Your account" style={{ position: 'absolute', right: 0, top: '110%', width: 'min(300px, calc(100vw - 24px))', zIndex: 'var(--z-modal)', padding: 12, gap: 8, boxShadow: 'var(--shadow-pop)' }}>
          {shared && <span className="cv-xs cv-muted" role="note"><Icon name="Lock" size={12} /> Shared device: signs out after 30 idle minutes, and within 12 hours.</span>}
          {!anonymous && eng.viewer?.google && linked === false && (
            <Button size="sm" variant="secondary" role="menuitem" disabled={!!busy} onClick={linkGoogle}>{busy === 'google' ? 'Opening Google…' : 'Link your Google account'}</Button>
          )}
          {!anonymous && eng.viewer?.google && linked && <span className="cv-xs cv-muted"><Icon name="ShieldCheck" size={12} /> Google is linked: you can use Continue with Google.</span>}
          {/* On a phone the top bar has no room for its own Sign out button: it is here instead. */}
          {!shared && <span className="cv-show-sm"><Button size="sm" variant="secondary" role="menuitem" onClick={() => engine.signOut()}>Sign out</Button></span>}
          <Button size="sm" variant="secondary" role="menuitem" onClick={() => { setOpen(false); openHelp(); }}>Get help</Button>
          {!anonymous && <a className="btn btn-secondary btn-sm" role="menuitem" href="/security/"><Icon name="ShieldCheck" size={15} />Sign-in security</a>}
          {!anonymous && <Button size="sm" variant="secondary" role="menuitem" icon="LogOut" disabled={!!busy} onClick={everywhere}>{busy === 'all' ? 'Signing out…' : 'Sign out everywhere'}</Button>}
          {!anonymous && <span className="cv-xs cv-faint">Ends every session on every phone, tablet and computer, including this one.</span>}
          {anonymous && <span className="cv-xs cv-muted">You’re looking around the sample as a guest. Sign out to sign in with your own account.</span>}
          {msg && <span className="cv-xs" role="alert" style={{ color: 'var(--error-600)' }}>{msg}</span>}
        </div>
      )}
    </span>
  );
}
