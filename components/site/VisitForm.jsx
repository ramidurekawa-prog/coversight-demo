'use client';

import { useRef, useState } from 'react';

import s from './site.module.css';

/** Where the visitor came from, read from the link's campaign tags when the form is sent. */
function cameFrom() {
  const q = new URLSearchParams(window.location.search);
  const one = (k) => q.get(k)?.slice(0, 100) || undefined;
  return { source: one('utm_source'), campaign: one('utm_campaign'), content: one('utm_content') };
}

/** Ask for a visit: four boxes, mailed to Coversight (server/visits.ts). */
export function VisitForm() {
  const [state, setState] = useState(/** @type {'idle' | 'sending' | 'sent'} */ ('idle'));
  const [error, setError] = useState('');
  const done = useRef(/** @type {HTMLHeadingElement | null} */ (null));

  async function send(e) {
    e.preventDefault();
    if (state === 'sending') return;
    const f = new FormData(e.currentTarget);
    const text = (k) => String(f.get(k) || '');
    setState('sending'); setError('');
    try {
      const res = await fetch('/api/visit', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: text('name'), restaurant: text('restaurant'), reach: text('reach'), when: text('when'), website: text('website'), from: cameFrom() }),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => null);
        setError(b?.error || 'Your request didn’t go through. Try again in a minute.'); setState('idle');
        return;
      }
      setState('sent');
      requestAnimationFrame(() => done.current?.focus());
    } catch {
      setError('Your request didn’t go through. Check your connection and try again.'); setState('idle');
    }
  }

  if (state === 'sent') {
    return (
      <div className={`${s.panel} ${s.form}`}>
        <h2 className={s.h3} ref={done} tabIndex={-1}>We have your request</h2>
        <p className={s.p}>We’ll get in touch to set a time. While you wait, you can look around the sample restaurant.</p>
        <div className={s.acts}><a className="btn btn-secondary" href="/login/?step=look">Try the sample restaurant</a></div>
      </div>
    );
  }
  return (
    <form className={`${s.panel} ${s.form}`} onSubmit={send} aria-describedby={error ? 'visit-error' : undefined}>
      <label className={s.field}>Your name<input className="input" name="name" required maxLength={80} autoComplete="name" /></label>
      <label className={s.field}>Restaurant<input className="input" name="restaurant" required maxLength={120} autoComplete="organization" /></label>
      <label className={s.field}>Phone or email<input className="input" name="reach" required maxLength={160} autoComplete="tel" /></label>
      <label className={s.field}>A good time to stop by<input className="input" name="when" maxLength={200} placeholder="Tuesday after 2 pm" /></label>
      <div className={s.trap} aria-hidden="true"><label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label></div>
      {error && <p id="visit-error" role="alert" className={s.error}>{error}</p>}
      <div className={s.acts}><button type="submit" className="btn btn-primary" disabled={state === 'sending'} aria-busy={state === 'sending'}>{state === 'sending' ? 'Sending…' : 'Ask for a visit'}</button></div>
      <p className={s.small}>We use this only to arrange your visit.</p>
    </form>
  );
}
