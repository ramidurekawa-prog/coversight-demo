'use client';

import * as React from 'react';

import { CV_NAV, CV_PAGES, CV_SETTINGS, CV_TABS, canOpen, pathFor } from '../lib/pages';
import { useDialogFocus } from './dialog';
import { useGrowFrom } from './motion';
import { Icon } from './kit';
import { NavArt } from './nav-art';
import { CV_LOCS } from './screens/core';
import { useRole } from './screens/states';
import { agentFor } from '../lib/ai/agents.js';

/**
 * Search or jump to (⌘K / Ctrl+K): every page, every tab and every location,
 * filtered as you type, picked with the arrow keys. It only moves you around;
 * it never changes anything. A page is also found by what its own agent strip
 * already says on it (the agent's job and the questions it offers), so
 * "saved" finds Proof, not only a word in a page's name.
 */
const pageAbout = (id) => {
  const a = agentFor(id);
  // What the page is about (its agent's lead and topics) ranks a match above a question it merely offers.
  return { about: [a?.job, ...(a?.ask || [])].filter(Boolean).join(' '), job: a?.job, main: [a?.lead, a?.topics?.[0]].filter(Boolean).join(' '), topics: (a?.topics || []).join(' ') };
};
export function entries() {
  const out = [];
  for (const g of CV_NAV) {
    for (const id of g.items) {
      const p = CV_PAGES[id];
      out.push({ key: `page:${id}`, kind: 'page', id, label: p.navTitle || p.title, hint: g.label, icon: p.icon, words: `${p.words || ''} ${p.about || ''}`, ...pageAbout(id) });
      for (const [tab, label] of CV_TABS[id] || []) {
        if (tab !== id) out.push({ key: `page:${tab}`, kind: 'page', id: tab, label: `${p.navTitle || p.title}: ${label}`, hint: g.label, icon: CV_PAGES[tab]?.icon || p.icon, ...pageAbout(tab) });
      }
    }
  }
  out.push({ key: `page:${CV_SETTINGS}`, kind: 'page', id: CV_SETTINGS, label: 'Settings', hint: 'Account', icon: 'Settings' });
  for (const [tab, label] of CV_TABS[CV_SETTINGS]) if (tab !== CV_SETTINGS) out.push({ key: `page:${tab}`, kind: 'page', id: tab, label: `Settings: ${label}`, hint: 'Account', icon: 'Settings' });
  for (const l of CV_LOCS) out.push({ key: `loc:${l.id}`, kind: 'loc', id: l.id, label: `Switch to ${l.short || l.name}`, hint: 'Location', icon: 'MapPin' });
  return out;
}

/**
 * The entries every typed word is found in: by name first, then those found
 * only by what the page says about itself, which show that line as the hint.
 * @param {any[]} all @param {string[]} words lower-case
 */
export function searchEntries(all, words) {
  // A page's own search words (lib/pages.js `words`) count as its name.
  // The page's address counts too, so "labour" or "throughput" finds the page its URL names (teardown P3-02).
  const named = (e) => words.every((w) => `${e.label} ${e.hint} ${e.words || ''} ${e.kind === 'page' ? e.id : ''}`.toLowerCase().includes(w));
  const byName = all.filter(named);
  // What a page leads with counts most, then its other topics, then its agent's job line.
  const hits = (text) => words.filter((w) => (text || '').toLowerCase().includes(w)).length;
  const weight = (e) => hits(e.main) * 3 + hits(e.topics) + hits(e.job);
  const byWhat = words.length
    ? all.filter((e) => !named(e) && e.about && words.every((w) => `${e.label} ${e.hint} ${e.about}`.toLowerCase().includes(w)))
      .map((e, i) => ({ e, i, w: weight(e) })).sort((a, b) => b.w - a.w || a.i - b.i).map(({ e }) => ({ ...e, hint: e.job || e.hint, found: true }))
    : [];
  return [...byName, ...byWhat].slice(0, 12);
}

export function CommandPalette({ onClose, onGo, onLoc }) {
  const ref = React.useRef(null);
  useDialogFocus(ref, onClose, { putAway: false });
  useGrowFrom(ref, '[data-search-button]');
  const [q, setQ] = React.useState('');
  const [at, setAt] = React.useState(0);
  const role = useRole();
  // Only the pages this role may open (lib/pages.js PAGE_ACCESS).
  const all = React.useMemo(() => entries().filter((e) => e.kind !== 'page' || canOpen(role, e.id)), [role]);
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list = searchEntries(all, words);
  const pick = (e) => {
    onClose();
    if (e.kind === 'loc') onLoc(e.id);
    else onGo(e.id);
  };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(list.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter' && list[at]) { e.preventDefault(); pick(list[at]); }
  };
  return (
    <div className="cv-cmd-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className="cv-cmd" role="dialog" aria-modal="true" aria-label="Search or jump to">
        <div className="cv-cmd-field">
          <Icon name="Search" size={16} keep />
          <input data-autofocus value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }} onKeyDown={onKey}
            placeholder="Search pages and locations" aria-label="Search pages and locations"
            role="combobox" aria-expanded="true" aria-controls="cv-cmd-list" aria-activedescendant={list[at] ? `cmd-${list[at].key}` : undefined} />
          <kbd>Esc</kbd>
        </div>
        <ul id="cv-cmd-list" role="listbox" className="cv-cmd-list">
          {list.map((e, i) => (
            <li key={e.key} id={`cmd-${e.key}`} role="option" aria-selected={i === at} className={[i === at && 'on', e.found && 'about'].filter(Boolean).join(' ') || undefined}
              onMouseEnter={() => setAt(i)} onClick={() => pick(e)}>
              <Icon name={e.icon} size={16} />
              <span className="l">{e.label}</span>
              <span className="h">{e.hint}</span>
            </li>
          ))}
          {!list.length && <li className="cv-cmd-none" role="presentation">Nothing matches “{q}”.</li>}
        </ul>
      </div>
    </div>
  );
}

/** The menu's button that opens it, with the shortcut as its tooltip. */
export function SearchButton({ onClick }) {
  const [mac, setMac] = React.useState(true);
  React.useEffect(() => { setMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)); }, []);
  return (
    <button type="button" className="cv-railbtn" data-search-button title={`Search or jump to (${mac ? '⌘K' : 'Ctrl K'})`} onClick={onClick}>
      <NavArt name="search" size={24} />
      <span>Search</span>
    </button>
  );
}

export { pathFor };
