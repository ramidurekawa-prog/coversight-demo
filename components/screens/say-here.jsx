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

/** The mic in the top bar, and its panel. Nothing on pages that take no figures, or for a role that can't enter them. */
export function SayHere({ page }) {
  const eng = useEngine();
  const role = useRole();
  const may = role != null && can(role, 'room.write');
  const [open, setOpen] = React.useState(false);
  const [seed, setSeed] = React.useState(/** @type {any} */ (null));
  const kinds = CV_SAY[page];
  if (!kinds || !may) return null;
  const close = () => { setOpen(false); setSeed(null); };
  const label = `Say it: enter ${kinds.map((k) => WHAT[k]).join(' or ')} by talking`;
  return (
    <>
      <button type="button" className="cv-say-btn" onClick={() => setOpen(true)} aria-label={label} title={label}>
        <Icon name="Mic" size={17} keep />
      </button>
      {open && createPortal(<>{!seed && (
        <SidePanel over={CV_ROOM.short} title="Say it" onClose={close} wide>
          <SayIt server={eng.mode === 'server'} kinds={kinds} start={kinds[0]} onReview={setSeed} />
        </SidePanel>
      )}
      {seed && (
        <SidePanel workspace over={CV_ROOM.short} title="Check what you said" onClose={close}>
          <Editor key={seed.id} kind={seed.kind} seed={seed} startMode="grid" />
        </SidePanel>
      )}</>, document.body)}
    </>
  );
}
