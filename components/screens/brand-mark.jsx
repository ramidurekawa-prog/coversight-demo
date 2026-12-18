'use client';

// The mark beside each connection's name on Connect your POS, so a person can tell the cards apart at a glance.
// A real logo is shown only where its file is in public/logos (see the README there for the file names): today
// every connection on the page. A name with no file gets a plain tile with its initials in our own colors, never a
// made-up logo.
// These are other companies' trademarks, shown only to name the product a card connects to.
import * as React from 'react';

/** id → the file in public/logos, and whether it is a wide wordmark. Add a line when a logo file is added. */
export const BRAND_LOGOS = {
  square: { src: '/logos/square.svg' },
  'square-shifts': { src: '/logos/square.svg' },
  simphony: { src: '/logos/oracle.svg', h: 10 },
  clover: { src: '/logos/clover.png', h: 16 },
  aloha: { src: '/logos/aloha.png', h: 20 },
  '7shifts': { src: '/logos/7shifts.png' },
  sling: { src: '/logos/sling.png', h: 16 },
  // Homebase's and HotSchedules' marks are app tiles with their own color, so they fill ours.
  homebase: { src: '/logos/homebase.png', fill: true },
  fourth: { src: '/logos/fourth.png', fill: true },
  // Toast's mark comes on its own orange, so it fills the tile.
  toast: { src: '/logos/toast.png', fill: true },
  'toast-sftp': { src: '/logos/toast.png', fill: true },
};
/** The initials a tile shows when there is no logo file. */
const INITIALS = {};

const tile = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flex: 'none', height: 32, minWidth: 32, borderRadius: 'var(--r-ctl)', border: '1px solid var(--border)', background: 'var(--surface)' };

/** @param {{ id: string, name: string }} props `name` is read out by the card's own heading, so the mark is hidden from screen readers. */
export function BrandMark({ id, name }) {
  const logo = BRAND_LOGOS[id];
  if (logo) {
    const wide = logo.h != null;
    return (
      <span style={{ ...tile, background: '#fff', overflow: 'hidden', padding: logo.fill ? 0 : wide ? '0 8px' : 6 }} aria-hidden="true" data-brand={id}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={logo.src} alt="" style={logo.fill ? { height: 32, width: 'auto', display: 'block' } : wide ? { height: logo.h, width: 'auto' } : { height: 18, width: 18 }} />
      </span>
    );
  }
  return <span style={{ ...tile, padding: '0 6px', background: 'var(--surface-sunken)', color: 'var(--fg-1)', fontSize: 'var(--text-xs)', fontWeight: 700 }} aria-hidden="true" data-brand={id}>{INITIALS[id] ?? String(name || '?').slice(0, 1).toUpperCase()}</span>;
}
