'use client';

/* Say it on every page that takes figures (lib/pages.js CV_SAY). The top
 * bar's mic opens the same Say it as the Data page: talk or type, answer a
 * few questions about anything missing or unclear, then check the rows in
 * the same panel and save them there. The page underneath never changes:
 * nothing navigates away. */

import * as React from 'react';
import { createPortal } from 'react-dom';

import { Icon } from '../kit';
import { useEngine } from '../engine';
import { CV_SAY } from '../../lib/pages';
import { CV_ROOM } from './core';
import { useRole } from './states';
import { can } from '../../lib/auth/roles';
import { SayIt } from './say-it';
import { Editor } from './pages/inputs-editor';
import { SidePanel } from './pages/inputs-panels';

const WHAT = { days: 'sales and labor', invoices: 'an invoice', counts: 'a count', waste: 'waste' };

/** Say it and its review, in one panel. `first`: words already said (to Sous), read as soon as it opens. */
export function SayPanel({ kinds, onClose, first = '', hold = null, onHeard = undefined }) {
  const eng = useEngine();
  const [seed, setSeed] = React.useState(/** @type {any} */ (null));
  return createPortal(<>{!seed && (
    <SidePanel over={CV_ROOM.short} title="Say it" onClose={onClose} wide>
      <SayIt server={eng.mode === 'server'} kinds={kinds} start={kinds.length > 2 ? null : kinds[0]} first={first} hold={hold} onReview={(x) => { onHeard?.(); setSeed(x); }} />
    </SidePanel>
  )}
  {seed && (
    <SidePanel workspace over={CV_ROOM.short} title="Check what you said" onClose={onClose}>
      <Editor key={seed.id} kind={seed.kind} seed={seed} startMode="grid" />
    </SidePanel>
  )}</>, document.body);
}

/** The mic in the top bar, and its panel. Nothing on pages that take no figures, or for a role that can't enter them. */
export function SayHere({ page }) {
  const role = useRole();
  const may = role != null && can(role, 'room.write');
  const [open, setOpen] = React.useState(false);
  const [hold, setHold] = React.useState(/** @type {boolean|null} */ (null));
  const kinds = CV_SAY[page];
  // Hold Alt (Option on a Mac) to talk, let go to read: on any page that takes figures, like holding the mic.
  React.useEffect(() => {
    if (!kinds || !may) return undefined;
    let timer = null, holding = false;
    const kd = (e) => {
      if (e.key !== 'Alt') { if (timer) { clearTimeout(timer); timer = null; } return; }
      if (e.repeat || e.ctrlKey || e.metaKey || e.shiftKey || timer || holding) return;
      timer = setTimeout(() => { timer = null; holding = true; setOpen(true); setHold(true); }, 300);
    };
    const ku = (e) => {
      if (e.key !== 'Alt') return;
      if (timer) { clearTimeout(timer); timer = null; }
      if (holding) { holding = false; e.preventDefault(); setHold(false); }
    };
    const blur = () => { if (timer) { clearTimeout(timer); timer = null; } if (holding) { holding = false; setHold(false); } };
    window.addEventListener('keydown', kd); window.addEventListener('keyup', ku); window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); window.removeEventListener('blur', blur); if (timer) clearTimeout(timer); };
  }, [kinds, may]);
  if (!kinds || !may) return null;
  const close = () => { setOpen(false); setHold(null); };
  const label = `Say it: enter ${kinds.length > 2 ? 'figures' : kinds.map((k) => WHAT[k]).join(' or ')} by talking. Or hold Alt and talk.`;
  return (
    <>
      <button type="button" className="cv-say-btn" onClick={() => setOpen(true)} aria-label={label} title={label}>
        <Icon name="Mic" size={17} keep />
      </button>
      {open && <SayPanel kinds={kinds} hold={hold} onHeard={() => setHold(null)} onClose={close} />}
    </>
  );
}
