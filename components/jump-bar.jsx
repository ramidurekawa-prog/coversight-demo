'use client';
// "On this page": a bar that stays at the top of a long page and jumps to each part of it
// (Ramidu, 2026-12-18: "the amount of scrolling on some pages is a little too much... things get
// so lost"; and no folds: "to find it u have to click through"). Nothing is hidden: every part
// stays open on the page, and the bar says what is there and where you are.
//
// A page opts in by putting `data-jump="Short name"` on its main parts; the bar shows only when
// the page is long (more than about 1.6 screens) and has three or more parts. Pages stay untouched
// otherwise, and a part that is not drawn (a role, an empty state) simply has no chip.
import * as React from 'react';

/** How much taller than the screen a page must be before the bar shows. */
const LONG = 1.6;

const readParts = (main) => {
  const els = [...main.querySelectorAll('[data-jump]')].filter((el) => el.getClientRects().length > 0);
  if (els.length < 3 || main.scrollHeight < main.clientHeight * LONG) return [];
  const seen = new Set();
  return els.map((el) => el.getAttribute('data-jump') || '').filter((x) => x && !seen.has(x) && seen.add(x));
};

const find = (main, label) => [...main.querySelectorAll('[data-jump]')].find((el) => el.getAttribute('data-jump') === label && el.getClientRects().length > 0);

export function JumpBar({ page }) {
  const [parts, setParts] = React.useState(/** @type {string[]} */ ([]));
  const [here, setHere] = React.useState(/** @type {string | null} */ (null));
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
      });
    };
    // Where you are: the last part whose top has passed under the bar.
    const where = () => {
      // Just after a tap the part tapped stays lit while the page glides to it.
      if (Date.now() < lock.current) return;
      const top = Math.max(main.getBoundingClientRect().top + (bar.current?.offsetHeight ?? 0), bar.current?.getBoundingClientRect().bottom ?? 0) + 40;
      let at = null;
      for (const el of main.querySelectorAll('[data-jump]')) {
        if (el.getClientRects().length && el.getBoundingClientRect().top <= top) at = el.getAttribute('data-jump');
      }
      // At the very bottom the last part is where you are, even if it is short.
      if (main.scrollTop + main.clientHeight >= main.scrollHeight - 4) {
        const all = [...main.querySelectorAll('[data-jump]')].filter((el) => el.getClientRects().length);
        at = all.at(-1)?.getAttribute('data-jump') ?? at;
      }
      setHere(at);
    };
    read();
    where();
    const mo = new MutationObserver(read);
    mo.observe(main, { childList: true, subtree: true });
    main.addEventListener('scroll', where, { passive: true });
    window.addEventListener('resize', read);
    return () => { cancelAnimationFrame(frame); mo.disconnect(); main.removeEventListener('scroll', where); window.removeEventListener('resize', read); };
  }, [page]);

  // Keep the chip for where you are in view when the bar itself scrolls sideways (phones).
  React.useEffect(() => {
    const chip = bar.current?.querySelector('[aria-current="true"]');
    if (chip && bar.current && bar.current.scrollWidth > bar.current.clientWidth) {
      const b = bar.current, l = chip.offsetLeft, r = l + chip.offsetWidth;
      if (l < b.scrollLeft || r > b.scrollLeft + b.clientWidth) b.scrollTo({ left: Math.max(0, l - 24) });
    }
  }, [here]);

  if (parts.length < 3) return null;
  const jump = (label) => {
    const main = document.getElementById('cv-main');
    const el = main && find(main, label);
    if (!main || !el) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const y = el.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop - (bar.current?.offsetHeight ?? 0) - 12;
    lock.current = Date.now() + 900;
    main.scrollTo({ top: Math.max(0, y), behavior: reduce ? 'auto' : 'smooth' });
    setHere(label);
  };
  return (
    <nav className="cv-jump" ref={bar} aria-label="On this page">
      <span className="cv-jump-k" aria-hidden="true">On this page</span>
      {parts.map((p) => (
        <button key={p} type="button" className="cv-jump-b" aria-current={here === p ? 'true' : undefined} onClick={() => jump(p)}>{p}</button>
      ))}
    </nav>
  );
}
