'use client';

import * as React from 'react';

import { useDialogFocus } from './dialog';
import { useEngine } from './engine';
import { Button, Icon } from './kit';
import { fetchJson, useLoad } from './screens/states';

/* Get help, from any page: call or text Coversight, or send a report that goes
   to Coversight's support inbox (server/support.ts). Opened from the sidebar,
   the account menu and any page that calls openHelp(). The page and room in
   view go with the report, so nobody has to describe where they were. */

const OPEN = 'cv:help';
/** Open Get help, with words already written (a check that did not match, say). */
export function openHelp(prefill = '') {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(OPEN, { detail: { prefill } }));
}

/** Mounted once by the shell: listens for openHelp() and draws the dialog. */
export function HelpHost({ page, room, roomName, pageTitle }) {
  const [open, setOpen] = React.useState(null);
  React.useEffect(() => {
    const on = (e) => setOpen({ prefill: e.detail?.prefill || '' });
    window.addEventListener(OPEN, on);
    return () => window.removeEventListener(OPEN, on);
  }, []);
  if (!open) return null;
  return <HelpDialog key={open.prefill} prefill={open.prefill} page={page} room={room} roomName={roomName} pageTitle={pageTitle} onClose={() => setOpen(null)} />;
}

const when = (s) => new Date(s).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function HelpDialog({ prefill, page, room, roomName, pageTitle, onClose }) {
  const eng = useEngine();
  const ref = React.useRef(null);
  useDialogFocus(ref, onClose);
  const server = eng.mode === 'server';
  const reach = useLoad(server ? () => fetchJson('/api/support') : null, [server]);
  const [text, setText] = React.useState(prefill);
  const [urgent, setUrgent] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState(null);
  const [sent, setSent] = React.useState(null);
  const r = reach.data;
  const phone = sent?.phone ?? r?.phone ?? null;
  const email = sent?.email ?? r?.email ?? null;

  const send = async (e) => {
    e.preventDefault();
    if (text.trim().length < 3 || busy) return;
    setBusy(true); setErr(null);
    try {
      const out = await fetchJson('/api/support', { method: 'POST', body: JSON.stringify({ text: text.trim(), page, room: room || undefined, urgent }) });
      setSent(out);
      reach.retry();
    } catch (x) {
      setErr(x?.message || 'No connection.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="cv-scrim" style={{ zIndex: 'var(--z-modal)' }} onClick={onClose} />
      <div ref={ref} className="cv-modal" role="dialog" aria-modal="true" aria-labelledby="cv-help-title" style={{ width: 'min(480px, calc(100% - 24px))' }}>
        <div className="hd">
          <span className="cv-h3" id="cv-help-title">Get help</span>
          <button className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="X" size={18} keep /></button>
        </div>
        <div className="bd">
          {phone && (
            <div className="cv-col" style={{ gap: 4 }}>
              <span className="cv-small">Something wrong during service? Call or text us.</span>
              <a className="btn btn-secondary" href={`tel:${phone.replace(/[^\d+]/g, '')}`} style={{ justifyContent: 'center' }}>Call {phone}</a>
            </div>
          )}
          {!server ? (
            <span className="cv-small" role="note">This sample runs in your browser only, so a report can’t be sent from here. Sign in to send one.</span>
          ) : sent ? (
            <div className="cv-col" role="status" style={{ gap: 6 }}>
              <span className="cv-h4">{sent.report.sent === 'mailed' ? 'Sent to Coversight' : 'Saved, not emailed'}</span>
              <span className="cv-small">Your reference is <strong className="cv-num">{sent.report.ref}</strong>.</span>
              <span className="cv-small cv-muted">
                {sent.report.sent === 'mailed'
                  ? 'We reply by email to the address you sign in with.'
                  : `Email to Coversight support isn’t switched on yet, so nobody has been told.${phone ? ' Call or text the number above and read out the reference.' : ' It is kept on your account below.'}`}
              </span>
            </div>
          ) : (
            <form id="cv-help-form" className="cv-col" style={{ gap: 10 }} onSubmit={send}>
              <label className="cv-small" htmlFor="cv-help-text" style={{ fontWeight: 600 }}>What went wrong?</label>
              <textarea id="cv-help-text" data-autofocus className="input" rows={4} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)}
                placeholder="A number looks wrong, a page won’t load, something is confusing…" style={{ resize: 'vertical', minHeight: 96 }} />
              <label className="cv-row nowrap cv-small" style={{ gap: 8, minHeight: 44 }}>
                <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} style={{ width: 20, height: 20 }} />
                This is stopping service right now
              </label>
              <span className="cv-xs cv-muted">We’ll see you were on {pageTitle}{roomName ? ` for ${roomName}` : ''}.</span>
              {r && !r.mails && <span className="cv-xs cv-muted" role="note">Email to Coversight support isn’t switched on yet: your report is saved on your account{phone ? ', so call or text as well' : ''}.</span>}
              {err && <span className="cv-small" role="alert" style={{ color: 'var(--error-600)' }}>{err} Nothing was sent; your words are still here.</span>}
            </form>
          )}
          {email && <span className="cv-xs cv-muted">Or email <a href={`mailto:${email}`}>{email}</a>.</span>}
          {r?.reports?.length > 0 && (
            <div className="cv-col" style={{ gap: 4 }}>
              <span className="cv-xs cv-faint">You sent</span>
              {r.reports.map((x) => (
                <span key={x.ref} className="cv-xs" style={{ display: 'flex', gap: 8, minWidth: 0 }}>
                  <span className="cv-num" style={{ flex: 'none' }}>{x.ref}</span>
                  <span className="cv-faint" style={{ flex: 'none' }}>{when(x.at)}</span>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.text}</span>
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="ft">
          <Button variant="ghost" onClick={onClose}>{sent ? 'Done' : 'Cancel'}</Button>
          {server && !sent && <Button type="submit" form="cv-help-form" disabled={busy || text.trim().length < 3}>{busy ? 'Sending…' : 'Send'}</Button>}
        </div>
      </div>
    </>
  );
}
