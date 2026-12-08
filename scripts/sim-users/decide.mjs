// How a simulated person picks what to press. Pure: no browser, so it is unit
// tested (tests/sim-users.test.js).
//
// The person does not read the page. They take in a few words (their reading
// budget) in the order the eye goes (top to bottom, left to right; the menu is
// glanced at separately), and press the thing whose words best match what
// they came to do. Nothing here knows the app's page ids: if the app's words
// differ from the person's, they wander, and that is what we measure.

import { JARGON } from './personas.mjs';

/** What counts as "already pressed this": same page, same words, same kind of control (a menu group and its page link can share a name). */
export const triedKey = (url, c) => `${url}|${c.name}|${c.tag}|${c.expanded == null ? '' : 'group'}`;

/** A small seeded random, so a run can be repeated exactly. */
export function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'for', 'on', 'in', 'is', 'my', 'me', 'i', 'we', 'it', 'this', 'that', 'your', 'you', 'at', 'with', 'what', 'how', 'do', 'are', 'be']);

/** Words, lower case, with a light stem (plural s, -ing, -ed) so "prices" meets "price". */
export function words(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .split(/[^a-z0-9&$%-]+/)
    .filter((w) => w && !STOP.has(w))
    .map(stem);
}

export function stem(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/** Jargon words in a label (see personas.mjs JARGON). */
export function jargonIn(text) {
  const t = ` ${String(text || '').toLowerCase()} `;
  return JARGON.filter((j) => new RegExp(`[^a-z]${j.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^a-z]`).test(t));
}

/** How well a label matches the task's words: 2 per whole phrase found, 1 per single word, nothing for an empty label. */
export function matchScore(label, taskWords) {
  const lw = new Set(words(label));
  if (!lw.size) return 0;
  const low = ` ${words(label).join(' ')} `;
  let score = 0;
  for (const tw of taskWords) {
    const t = words(tw);
    if (!t.length) continue;
    if (t.length > 1) { if (low.includes(` ${t.join(' ')} `)) score += 2; }
    else if (lw.has(t[0])) score += 1;
  }
  return score;
}

/**
 * What the person takes in on this screen: menu items and page items, each in
 * reading order, until their word budget runs out. A tired reader stops early,
 * so a control far down the first screen may never be "seen" at all.
 */
export function seenControls(controls, budget) {
  const pick = (list, budget) => {
    const sorted = list.filter((c) => c.view && !c.disabled).sort((a, b) => (Math.abs(a.y - b.y) < 8 ? a.x - b.x : a.y - b.y));
    const out = [];
    let used = 0;
    for (const c of sorted) {
      const n = Math.max(1, words(c.name).length);
      // Big, filled buttons are seen whatever the budget: the eye goes to them first.
      if (used + n > budget && !c.primary) continue;
      used += Math.min(n, 6);
      out.push(c);
    }
    return out;
  };
  // A menu is scanned as a list, so it gets twice the budget (at least 24 words); a long menu still loses its tail.
  return [...pick(controls.filter((c) => c.nav), Math.max(24, budget * 2)), ...pick(controls.filter((c) => !c.nav), budget)];
}

/**
 * The next move. Returns one of:
 *   { kind: 'click', control, score, why }
 *   { kind: 'scroll' } | { kind: 'menu', control } | { kind: 'explore', control }
 *   { kind: 'search', query } | { kind: 'back' } | { kind: 'give-up', why }
 * `memory` holds what this person already tried in this session.
 */
export function decide({ state, task, persona, memory, random }) {
  const seen = seenControls(state.controls, persona.readWords);
  const tried = (c) => memory.clicked.has(triedKey(state.url, c));
  const scored = seen
    .filter((c) => c.name && !tried(c) && !c.current)
    .map((c) => {
      let s = matchScore(c.name, task.words);
      const j = jargonIn(c.name);
      // A word they don't know makes a matching label less convincing, more so for some people.
      if (s > 0 && j.length && random() < persona.jargonAllergy) s -= 0.75;
      // On an action task, the big filled button is where the eye goes.
      if (task.act && c.primary) s += 1.5;
      return { c, s, j };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.c.y - b.c.y);

  // A closer look on the page the task is answered on: only the main button counts for an action task.
  if (task.act && memory.onDonePage) {
    const main = seen.filter((c) => c.primary && !tried(c)).sort((a, b) => a.y - b.y)[0];
    if (main) return { kind: 'click', control: main, score: 3, why: 'the main button' };
  }

  const best = scored[0];
  if (best && (best.s >= 1 || memory.desperate)) {
    return { kind: 'click', control: best.c, score: best.s, why: best.j.length ? `label has jargon: ${best.j.join(', ')}` : 'words match' };
  }

  // Nothing matched. Something open over the page that doesn't help gets closed first.
  if (state.dialogs.length && !memory.closedDialog) return { kind: 'close' };
  // Then the phone menu, scrolling the page, scrolling a menu taller than the screen,
  // opening closed menu groups, search, and finally back or give up.
  const menu = state.controls.find((c) => c.view && /^(open navigation|open menu|menu)$/i.test(c.name) && !memory.menuOpened);
  if (menu) return { kind: 'menu', control: menu };
  if (memory.scrolls < persona.scrolls && state.scrollY < state.scrollMax - 4) return { kind: 'scroll' };
  if (state.navBelow > 0 && !memory.navScrolled) return { kind: 'scroll-nav' };
  const closed = state.controls.filter((c) => c.view && c.nav && c.expanded === 'false' && !tried(c));
  if (closed.length) return { kind: 'explore', control: closed[Math.floor(random() * closed.length)] };
  if (persona.search && !memory.searched) return { kind: 'search', query: task.words[0] };
  if (memory.path.length > 1 && !memory.wentBack) return { kind: 'back' };
  return { kind: 'give-up', why: 'nothing on screen looked like the goal' };
}
