// The room lists a screen adds one line to at a time: a tap on a call (`brain.signals`), a "what works
// here" line (`sous.learn`), a note (`sous.notes`) and a second choice offered or answered (`brain.explore`). One reducer for the browser (which shows the line at once)
// and the server (which adds it to the list as it is stored, under the key's lock: server/actions.ts addLinesTo),
// so both end with the same list. A line is added, never a list replaced: nothing here can be stale, and two
// people's lines both land. Anything else about these lists (forgetting a note) is a whole save, with its version.
import { addExplore } from './explore.js';
import { addNote } from './learn.js';
import { addSignal } from './signals.js';

/** The lists that take lines. */
export const LINE_KEYS = Object.freeze(['brain.signals', 'sous.learn', 'sous.notes', 'brain.explore']);
/** How many "what works here" lines a room keeps (newest first). */
export const LEARN_MAX = 100;
/** How many "shown" taps a screen holds back until the next real tap (components/sous.jsx), and so the most lines one request adds. */
export const SHOWN_HELD = 40;
export const LINES_MAX = SHOWN_HELD + 1;

/**
 * The list with the lines added, or the very list it was given when nothing was added (a tap already counted
 * today, a note already there).
 * @param {string} key one of LINE_KEYS
 * @param {unknown} cur the list as it stands
 * @param {any[]} lines `brain.signals`: `{ tap, now? }` (lib/ai/signals.js addSignal); `sous.learn`:
 *   `{ topic, id, at }`; `sous.notes`: `{ text, by?, now? }` (lib/ai/learn.js addNote); `brain.explore`:
 *   `{ id, alt, day, act, now? }` (lib/ai/explore.js addExplore: once per id, second choice, day and act)
 * @returns {any[]}
 */
export function addLines(key, cur, lines) {
  let list = Array.isArray(cur) ? cur : [];
  for (const l of Array.isArray(lines) ? lines : []) {
    if (!l || typeof l !== 'object') continue;
    const now = Number.isFinite(l.now) ? l.now : Date.now();
    if (key === 'brain.signals') list = addSignal(list, l.tap && typeof l.tap === 'object' ? l.tap : {}, now);
    else if (key === 'sous.learn') list = [{ topic: l.topic, id: l.id, at: l.at }, ...list].slice(0, LEARN_MAX);
    else if (key === 'sous.notes') list = addNote(list, l.text, { by: typeof l.by === 'string' ? l.by : '', now });
    else if (key === 'brain.explore') list = addExplore(list, { id: l.id, alt: l.alt, day: l.day, act: l.act }, now);
  }
  return list;
}
