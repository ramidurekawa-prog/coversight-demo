'use client';
// "On this page": a small floating bar that appears once you scroll a long page, names each part
// of it, shows where you are and jumps to any part (Ramidu, 2026-12-18: "the amount of scrolling on
// some pages is a little too much... things get so lost"; no folds: "to find it u have to click
// through"; then "cleaned up, more professional and fitting, spaced properly"). Nothing is hidden:
// every part stays open on the page.
//
// A page opts in by putting `data-jump="Short name"` on its main parts. The bar shows only when the
// page is long (about 1.6 screens or more), has three or more parts, and you have scrolled past its
// top. It takes no room on the page: it floats, lined up with the page's own column.
import * as React from 'react';

import { Icon } from './kit';

/** How much taller than the screen a page must be before it gets a bar. */
const LONG = 1.6;
/** How far down the page the bar appears, in px. */
const SHOW_AFTER = 240;
/** Gap between the top of the page area and the bar, in px (matches .cv-jump-dock). */
const DOCK = 12;

const drawn = (el) => el.getClientRects().length > 0;

/** The parts to name: one per row, so two cards side by side get one chip (the first), never two that land on the same spot. */
const partsOf = (main) => {
  const out = [];
  let lastTop = -Infinity;
  for (const el of main.querySelectorAll('[data-jump]')) {
    if (!drawn(el)) continue;
    const label = el.getAttribute('data-jump') || '';
    const top = Math.round(el.getBoundingClientRect().top);
    if (!label || out.some((x) => x.label === label) || Math.abs(top - lastTop) < 8) continue;
    out.push({ label, el });
    lastTop = top;
  }
  return out;
};

const readParts = (main) => {
  if (main.scrollHeight < main.clientHeight * LONG) return [];
  const parts = partsOf(main).map((x) => x.label);
  return parts.length < 3 ? [] : parts;
};

/** The page's own column inside the scroll area, so the bar starts where the page's content starts. */
const readColumn = (main) => {
  const pg = main.querySelector('.cv-page');
  if (!pg) return null;
  const m = main.getBoundingClientRect(), r = pg.getBoundingClientRect(), cs = getComputedStyle(pg);
  const pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0;
  return { left: Math.round(r.left - m.left + pl), width: Math.round(r.width - pl - pr) };
};

const find = (main, label) => partsOf(main).find((x) => x.label === label)?.el;

export function JumpBar({ page }) {
  const [parts, setParts] = React.useState(/** @type {string[]} */ ([]));
  const [col, setCol] = React.useState(/** @type {{ left: number, width: number } | null} */ (null));
  const [here, setHere] = React.useState(/** @type {string | null} */ (null));
  const [shown, setShown] = React.useState(false);
  const bar = React.useRef(/** @type {HTMLElement | null} */ (null));
  const lock = React.useRef(0);

  React.useEffect(() => {
    const main = document.getElementById('cv-main');
    if (!main) return undefined;
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = readParts(main);
        setParts((prev) => (prev.length === next.length && prev.every((x, i) => x === next[i]) ? prev : next));
        const c = readColumn(main);
        setCol((prev) => (prev && c && prev.left === c.left && prev.width === c.width ? prev : c));
      });
    };
    // Where you are: the last part whose top has passed under the bar.
    const where = () => {
      setShown(main.scrollTop > SHOW_AFTER);
      // Just after a tap the part tapped stays lit while the page glides to it.
      if (Date.now() < lock.current) return;
      const line = main.getBoundingClientRect().top + DOCK + (bar.current?.offsetHeight ?? 0) + 40;
      const all = partsOf(main);
      let at = null;
      for (const p of all) if (p.el.getBoundingClientRect().top <= line) at = p.label;
      // At the very bottom the last part is where you are, even if it is short.
      if (main.scrollTop + main.clientHeight >= main.scrollHeight - 4) at = all.at(-1)?.label ?? at;
      setHere(at);
    };
    read();
    where();
    const mo = new MutationObserver(read);
    mo.observe(main, { childList: true, subtree: true });
    const ro = new ResizeObserver(read);
    ro.observe(main);
    main.addEventListener('scroll', where, { passive: true });
    return () => { cancelAnimationFrame(frame); mo.disconnect(); ro.disconnect(); main.removeEventListener('scroll', where); };
  }, [page]);

  // Keep the part you are in visible when the bar scrolls sideways (phones, many parts).
  React.useEffect(() => {
    const b = bar.current, chip = b?.querySelector('[aria-current="true"]');
    if (!b || !(chip instanceof HTMLElement) || b.scrollWidth <= b.clientWidth) return;
    const l = chip.offsetLeft, r = l + chip.offsetWidth;
    if (l < b.scrollLeft || r > b.scrollLeft + b.clientWidth) b.scrollTo({ left: Math.max(0, l - 40) });
  }, [here]);

  if (parts.length < 3) return null;
  const jump = (label) => {
    const main = document.getElementById('cv-main');
    const el = main && find(main, label);
    if (!main || !el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const room = DOCK + (bar.current?.offsetHeight ?? 44) + 16;
    const y = el.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop - room;
    lock.current = Date.now() + 900;
    main.scrollTo({ top: Math.max(0, y), behavior: reduce ? 'auto' : 'smooth' });
    setHere(label);
  };
  const toTop = () => {
    const main = document.getElementById('cv-main');
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    lock.current = Date.now() + 900;
    main?.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    setHere(null);
  };
  return (
    <div className="cv-jump-dock">
      <nav ref={bar} className={`cv-jump${shown ? ' on' : ''}`} aria-label="On this page" inert={!shown || undefined}
        style={col ? { left: col.left, maxWidth: col.width } : undefined}>
        <span className="cv-jump-k" aria-hidden="true">On this page</span>
        {parts.map((p) => (
          <button key={p} type="button" className="cv-jump-b" aria-current={here === p ? 'true' : undefined} onClick={() => jump(p)}>{p}</button>
        ))}
        <button type="button" className="cv-jump-top" aria-label="Back to the top" title="Back to the top" onClick={toTop}><Icon name="ArrowUp" size={16} keep /></button>
      </nav>
    </div>
  );
}
