'use client';

import * as React from 'react';

/* The app's few moving moments, in one place (docs/DESIGN_SYSTEM.md "Motion").
 * Each one says something: this button is still the same button, this figure
 * changed because of you, this panel went back where it came from, this job
 * went to Today. None of them delays a tap, and the real text is always in the
 * page: what moves is a copy drawn on top for a moment, hidden from screen
 * readers. Nothing moves when the device asks for reduced motion. */

const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
const MS = 220;

/** Whether to stay still: reduced motion, or a browser that can't animate. */
const still = () => typeof window === 'undefined' || typeof Element.prototype.animate !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const px = (/** @type {number} */ n) => `${n.toFixed(2)}px`;

/**
 * Which old character becomes which new one, as [old index, new index].
 * Words line up from their shared start ("Save" and "Saving…"), then by
 * whatever follows in order; figures line up from the right, by place value.
 * Words with no shared start have nothing to line up.
 * @param {string} from @param {string} to @param {'words' | 'figures'} how
 */
export function pairs(from, to, how) {
  const a = [...from], b = [...to];
  /** @type {[number, number][]} */
  const out = [];
  if (how === 'figures') {
    for (let k = 1; k <= Math.min(a.length, b.length); k += 1) out.push([a.length - k, b.length - k]);
    return out;
  }
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) { out.push([i, i]); i += 1; }
  if (i < 2) return [];
  let j = i;
  for (; i < a.length; i += 1) {
    const at = b.indexOf(a[i], j);
    if (at < 0) continue;
    out.push([i, at]);
    j = at + 1;
  }
  return out;
}

/** The first number in a figure ("$1,240/wk" is 1240), to know if it went up. */
export function amount(/** @type {string} */ s) {
  const m = /[−-]?\s*\$?\s*[\d,]*\.?\d+/.exec(s);
  return m ? Number(m[0].replace('−', '-').replace(/[^\d.-]/g, '')) : NaN;
}

/** Where each character of a text node sits, or null when it wraps. */
function boxes(/** @type {Text} */ node, /** @type {DOMRect} */ box) {
  const r = document.createRange();
  const out = [];
  let at = 0;
  for (const ch of node.data) {
    r.setStart(node, at);
    at += ch.length;
    r.setEnd(node, at);
    const c = r.getBoundingClientRect();
    out.push({ ch, x: c.left - box.left, y: c.top - box.top, w: c.width, h: c.height });
  }
  return out.some((c) => Math.abs(c.y - out[0].y) > 2) ? null : out;
}

/** @type {WeakMap<Element, () => void>} */
const running = new WeakMap();

/**
 * Turn one line of text into another, letter by letter. `host` holds the text
 * node, already saying `to`.
 * @param {HTMLElement} host @param {string} from @param {string} to @param {'words' | 'figures'} how
 */
function swapText(host, from, to, how) {
  running.get(host)?.();
  if (still() || from.length > 40 || to.length > 40) return;
  const node = /** @type {Text | undefined} */ ([...host.childNodes].find((n) => n.nodeType === 3 && /** @type {Text} */ (n).data === to));
  if (!node || !host.offsetParent) return;
  node.data = from;
  const was = host.getBoundingClientRect();
  const a = boxes(node, was);
  node.data = to;
  const now = host.getBoundingClientRect();
  const b = boxes(node, now);
  if (!a || !b) return;

  const over = document.createElement('span');
  over.className = `cv-morph${how === 'figures' ? ' figures' : ''}`;
  over.setAttribute('aria-hidden', 'true');
  const letter = (/** @type {{ ch: string, x: number, y: number }} */ c) => {
    const el = document.createElement('i');
    // Drawn by CSS, so the page's own text (and anything that reads it) never says the word twice.
    el.dataset.ch = c.ch;
    el.style.left = px(c.x - host.clientLeft);
    el.style.top = px(c.y - host.clientTop);
    over.append(el);
    return el;
  };
  const met = pairs(from, to, how);
  const opts = { duration: MS, easing: EASE, fill: /** @type {const} */ ('both') };
  const up = how === 'figures' && amount(to) < amount(from) ? -1 : 1;
  const roll = how === 'figures' ? 0.7 : 0;
  const oldOf = new Map(met.filter(([i, j]) => a[i].ch === b[j].ch).map(([i, j]) => [j, i]));
  const kept = new Set(oldOf.values());
  a.forEach((c, i) => {
    if (kept.has(i)) return;
    letter(c).animate([{ opacity: 1, transform: 'none', filter: 'blur(0)' }, { opacity: 0, transform: `translateY(${px(-up * roll * c.h)})`, filter: 'blur(3px)' }], { ...opts, duration: MS * 0.8 });
  });
  b.forEach((c, j) => {
    const i = oldOf.get(j);
    if (i !== undefined) letter(c).animate([{ transform: `translateX(${px(a[i].x - c.x)})` }, { transform: 'none' }], opts);
    else letter(c).animate([{ opacity: 0, transform: `translateY(${px(up * roll * c.h)})`, filter: 'blur(3px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], opts);
  });

  const { position, webkitTextFillColor } = host.style;
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  host.style.webkitTextFillColor = 'transparent';
  host.append(over);
  // A button grows or shrinks to its new word rather than jumping.
  const size = how === 'words' && Math.abs(was.width - now.width) > 1 ? host.animate([{ width: px(was.width) }, { width: px(now.width) }], { duration: MS, easing: EASE }) : null;
  const end = () => {
    clearTimeout(timer);
    size?.cancel();
    over.remove();
    host.style.position = position;
    host.style.webkitTextFillColor = webkitTextFillColor;
    running.delete(host);
  };
  const timer = setTimeout(end, MS);
  running.set(host, end);
}

/**
 * Play the change when `text` changes on an element already in view.
 * @param {React.RefObject<HTMLElement | null>} ref
 * @param {string | null} text null: not plain text, nothing to play
 * @param {'words' | 'figures'} how
 */
export function useTextSwap(ref, text, how = 'words') {
  const last = React.useRef(text);
  React.useLayoutEffect(() => {
    const from = last.current;
    last.current = text;
    if (ref.current && from && text && from !== text) swapText(ref.current, from, text, how);
  }, [ref, text, how]);
}

/** A label that changes in place, on a button the kit's `Button` does not draw. @param {{ children: string }} props */
export function Morph({ children }) {
  const ref = React.useRef(/** @type {HTMLSpanElement | null} */ (null));
  useTextSwap(ref, children);
  return <span ref={ref}>{children}</span>;
}

/**
 * A figure the person is changing (a slider, a stepper, a tick): the digits
 * that changed roll to their new value. Never counts up from zero, and never
 * shows a figure in between: only the old one leaving and the new one arriving.
 * @param {{ children: string | number }} props
 */
export function Roll({ children }) {
  const ref = React.useRef(/** @type {HTMLSpanElement | null} */ (null));
  const text = String(children);
  useTextSwap(ref, text, 'figures');
  return <span ref={ref}>{text}</span>;
}

/** An icon that stands for a state: the old one blurs out as the new one comes in. @param {{ name: string, children: React.ReactNode }} props */
export function IconSwap({ name, children }) {
  const ref = React.useRef(/** @type {HTMLSpanElement | null} */ (null));
  const last = React.useRef(/** @type {{ name: string, svg: Node | null }} */ ({ name, svg: null }));
  React.useLayoutEffect(() => {
    const host = ref.current;
    const svg = host?.querySelector('svg');
    const before = last.current;
    last.current = { name, svg: svg ? svg.cloneNode(true) : null };
    if (!host || !svg || !before.svg || before.name === name || still()) return;
    const gone = /** @type {SVGElement} */ (before.svg);
    const away = { opacity: 0, transform: 'scale(0.6)', filter: 'blur(4px)' };
    const here = { opacity: 1, transform: 'none', filter: 'blur(0)' };
    host.append(gone);
    gone.animate([here, away], { duration: MS, easing: EASE }).finished.catch(() => {}).then(() => gone.remove());
    svg.animate([away, here], { duration: MS, easing: EASE });
  }, [name]);
  return <span ref={ref} className="cv-iconswap">{children}</span>;
}

/** Where on `box` the middle of `to` falls, as CSS pixels from its corner. */
const aim = (/** @type {DOMRect} */ box, /** @type {DOMRect} */ to) => ({ x: to.left + to.width / 2 - box.left, y: to.top + to.height / 2 - box.top });
const seen = (/** @type {DOMRect} */ r) => r.width > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;

/**
 * A panel put away goes back into the button that opened it, so the person
 * sees where to find it again. The panel itself is already gone (nothing waits
 * for this); a lifeless copy makes the trip.
 * @param {HTMLElement} el the panel, just taken off the page
 * @param {{ box: DOMRect, parent: Node | null, scrolled: [number, number][] }} at where it was
 * @param {HTMLElement} opener
 */
function putAway(el, at, opener) {
  const to = opener.getBoundingClientRect();
  if (still() || !opener.isConnected || !seen(to) || !at.box.width) return;
  const { box } = at;
  const shell = document.createElement('div');
  shell.className = 'cv-ghost';
  shell.setAttribute('aria-hidden', 'true');
  shell.inert = true;
  Object.assign(shell.style, { left: px(box.left), top: px(box.top), width: px(box.width), height: px(box.height) });
  const copy = /** @type {HTMLElement} */ (el.cloneNode(true));
  for (const n of [copy, .../** @type {NodeListOf<HTMLElement>} */ (copy.querySelectorAll('*'))]) for (const k of ['id', 'role', 'name', 'data-agent-here', 'data-jump']) n.removeAttribute(k);
  shell.append(copy);
  (at.parent?.isConnected ? /** @type {Element} */ (at.parent) : document.body).append(shell);
  const all = copy.querySelectorAll('*');
  for (const [i, top] of at.scrolled) if (all[i]) all[i].scrollTop = top;
  const p = aim(box, to);
  // It narrows toward the button first, like paper drawn through a slot, then follows.
  const down = p.y > box.height / 2;
  const pct = Math.max(0, Math.min(100, (p.x / box.width) * 100));
  const l = `${Math.max(0, pct - 12)}%`, r = `${Math.min(100, pct + 12)}%`;
  const mouth = down ? `polygon(0% 0%, 100% 0%, ${r} 100%, ${l} 100%)` : `polygon(${l} 0%, ${r} 0%, 100% 100%, 0% 100%)`;
  shell.style.transformOrigin = `${px(p.x)} ${px(p.y)}`;
  shell.animate([
    { clipPath: 'polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%)', transform: 'none', opacity: 1 },
    { clipPath: mouth, transform: 'scale(0.7)', opacity: 0.9, offset: 0.45 },
    { clipPath: mouth, transform: 'scale(0.04)', opacity: 0 },
  ], { duration: 280, easing: 'cubic-bezier(0.4, 0, 0.6, 1)', fill: 'both' }).finished.catch(() => {}).then(() => shell.remove());
}

/**
 * Send a dialog back to what opened it when it closes. One closed by its own
 * main button (approve, send, save) simply goes: that work moved on, it did
 * not go back.
 * @param {React.RefObject<HTMLElement | null>} ref @param {boolean} on
 */
export function usePutAway(ref, on = true) {
  React.useLayoutEffect(() => {
    const el = ref.current;
    const opener = /** @type {HTMLElement | null} */ (document.activeElement);
    if (!on || !el || !opener || opener === document.body || el.contains(opener)) return undefined;
    return () => {
      if (still() || !el.isConnected || document.activeElement?.closest('.btn-primary, a')) return;
      const scrolled = /** @type {[number, number][]} */ ([...el.querySelectorAll('*')].map((n, i) => [i, n.scrollTop]).filter(([, t]) => t > 0));
      const at = { box: el.getBoundingClientRect(), parent: el.parentNode, scrolled };
      // After React has taken it off the page; still there means it never closed.
      queueMicrotask(() => { if (!el.isConnected) putAway(el, at, opener); });
    };
  }, [ref, on]);
}

/**
 * The search box opens out of the Search button: the glass travels, the bar
 * widens from it, the list follows. The field takes typing from the first moment.
 * @param {React.RefObject<HTMLElement | null>} ref the box; its first child is the bar
 * @param {string} from what to grow out of
 */
export function useGrowFrom(ref, from) {
  React.useLayoutEffect(() => {
    const el = ref.current;
    const src = document.querySelector(from)?.getBoundingClientRect();
    if (!el || !src || still() || !seen(src)) return;
    const box = el.getBoundingClientRect();
    const bar = 52;
    const go = `translate(${px(src.left + src.width / 2 - box.left - bar / 2)}, ${px(src.top + src.height / 2 - box.top - bar / 2)})`;
    const h = Math.max(0, box.height - bar);
    el.animate([
      { transform: go, clipPath: `inset(0 ${px(box.width - bar)} ${px(h)} 0 round 26px)`, opacity: 0.4 },
      { transform: 'none', clipPath: `inset(0 ${px(box.width * 0.35)} ${px(h)} 0 round 20px)`, opacity: 1, offset: 0.55 },
      { transform: 'none', clipPath: 'inset(0 0 0 0 round 12px)', opacity: 1 },
    ], { duration: 280, easing: EASE });
  }, [ref, from]);
}

/** The last press, so a job can set off from the button that made it. */
let press = { x: 0, y: 0, at: 0 };
export const JOB_ADDED = 'cv:job-added';

/**
 * A job added to Today travels there: a dot leaves the button that was pressed
 * and arcs to the menu's Today, which answers with a small bump. It is how a
 * person learns where "Add to Today" puts things.
 * @param {string[]} targets where Today lives, first one in view wins
 */
export function useJobArc(targets) {
  const list = targets.join('|');
  React.useEffect(() => {
    const onPress = (/** @type {PointerEvent} */ e) => { press = { x: e.clientX, y: e.clientY, at: Date.now() }; };
    const onJob = () => {
      if (still() || Date.now() - press.at > 8000) return;
      const to = list.split('|').map((q) => /** @type {HTMLElement | null} */ (document.querySelector(q))).find((n) => n && seen(n.getBoundingClientRect()));
      if (!to) return;
      const r = to.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const dx = x - press.x, dy = y - press.y;
      const lift = Math.min(160, 40 + Math.hypot(dx, dy) * 0.2);
      const dot = document.createElement('span');
      dot.className = 'cv-jobdot';
      dot.setAttribute('aria-hidden', 'true');
      dot.style.left = px(press.x);
      dot.style.top = px(press.y);
      document.body.append(dot);
      const steps = 16;
      const path = Array.from({ length: steps + 1 }, (_, i) => {
        const t = i / steps;
        return { transform: `translate(${px(dx * t)}, ${px(dy * t - lift * 4 * t * (1 - t))}) scale(${(1 - 0.4 * t).toFixed(3)})`, opacity: t > 0.9 ? 0.4 : 1 };
      });
      dot.animate(path, { duration: 520, easing: 'cubic-bezier(0.45, 0, 0.55, 1)', fill: 'both' }).finished.catch(() => {}).then(() => {
        dot.remove();
        // Squash and stretch, small: the button takes the weight and settles.
        to.animate([{ transform: 'none' }, { transform: 'scale(1.06, 0.92)' }, { transform: 'scale(0.98, 1.03)' }, { transform: 'none' }], { duration: 260, easing: 'ease-out' });
      });
    };
    document.addEventListener('pointerdown', onPress, true);
    window.addEventListener(JOB_ADDED, onJob);
    return () => { document.removeEventListener('pointerdown', onPress, true); window.removeEventListener(JOB_ADDED, onJob); };
  }, [list]);
}
