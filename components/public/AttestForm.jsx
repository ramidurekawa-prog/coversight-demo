'use client';

import * as React from 'react';

import { ATTEST_CHECKS } from '../../lib/data/attest.js';
import s from './public.module.css';

/** The outside accountant's answer: sign off with each check ticked, or decline with a reason. Sent once. */
export function AttestForm({ token }) {
  const [mode, setMode] = React.useState('signed');
  const [f, setF] = React.useState({ name: '', firm: '', credential: '', note: '' });
  const [checks, setChecks] = React.useState({});
  const [state, setState] = React.useState({ busy: false, error: null, done: null });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const send = async (e) => {
    e.preventDefault();
    setState({ busy: true, error: null, done: null });
    try {
      const r = await fetch(`/api/attest/${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: mode, ...f, checks }) });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) { setState({ busy: false, error: b.error || 'That did not go through. Try again.', done: null }); return; }
      setState({ busy: false, error: null, done: b });
    } catch {
      setState({ busy: false, error: 'No connection. Nothing was sent. Try again.', done: null });
    }
  };
  if (state.done) {
    const signed = state.done.decision?.kind === 'signed';
    return (
      <div className="cv-card" role="status" data-attest-done={signed ? 'signed' : 'declined'}>
        <span className="cv-h4">{signed ? 'Signed. Thank you.' : 'Declined. The restaurant has your reason.'}</span>
        <p className="cv-small" style={{ margin: 0 }}>{signed ? `Your sign-off is on file with statement ${state.done.code}. The restaurant has been told.` : 'They can fix what you found and send you a new statement.'} You can close this page.</p>
      </div>
    );
  }
  return (
    <form className={`cv-card ${s.form}`} onSubmit={send} aria-labelledby="attest-form">
      <span id="attest-form" className="cv-h4">Your answer</span>
      <div className="cv-row" role="radiogroup" aria-label="Sign off or decline">
        <label className={s.check}><input type="radio" name="decision" checked={mode === 'signed'} onChange={() => setMode('signed')} />Sign off</label>
        <label className={s.check}><input type="radio" name="decision" checked={mode === 'declined'} onChange={() => setMode('declined')} />Decline</label>
      </div>
      {mode === 'signed' && (
        <fieldset className="cv-col" style={{ border: 0, padding: 0, margin: 0, gap: 10 }}>
          <legend className="cv-small" style={{ fontWeight: 600, marginBottom: 6 }}>Tick each thing you checked</legend>
          {ATTEST_CHECKS.map((c) => (
            <label key={c.key} className={s.check}><input type="checkbox" checked={!!checks[c.key]} onChange={(e) => setChecks({ ...checks, [c.key]: e.target.checked })} />{c.say}</label>
          ))}
        </fieldset>
      )}
      <label className={s.field}>Your full name<input className="input" value={f.name} onChange={set('name')} autoComplete="name" maxLength={80} required /></label>
      <label className={s.field}>Firm{mode === 'declined' ? ' (optional)' : ''}<input className="input" value={f.firm} onChange={set('firm')} autoComplete="organization" maxLength={120} placeholder="Or “Independent”" /></label>
      <label className={s.field}>License or credential (optional)<input className="input" value={f.credential} onChange={set('credential')} maxLength={80} placeholder="For example CPA, California, 123456" /></label>
      <label className={s.field}>{mode === 'declined' ? 'What could you not confirm?' : 'Note (optional)'}<textarea className="input" rows={3} value={f.note} onChange={set('note')} maxLength={2000} style={{ padding: 10 }} /></label>
      {state.error && <p className="cv-small" role="alert" style={{ margin: 0, color: 'var(--danger-700, var(--fg-1))' }}>{state.error}</p>}
      <div className="cv-row"><button type="submit" className="btn btn-primary" disabled={state.busy}>{state.busy ? 'Sending…' : mode === 'signed' ? 'Sign off on this statement' : 'Send my decline'}</button></div>
      <p className={s.note}>Your name, firm and answer are kept with this statement and shown to the restaurant. Nothing else about you is kept.</p>
    </form>
  );
}
