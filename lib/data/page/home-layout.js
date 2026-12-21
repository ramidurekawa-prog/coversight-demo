// Home's widgets and the order one person keeps them in. Pure: which widgets exist, the starting page, and every
// change a person can make to it (move, resize, hide, add, pick quick links). A layout holds ids only, never a figure,
// and is saved for the person (`home.layout`), so it follows them to any device and changes nobody else's page.
import { CV_NAV, CV_PAGES } from '../../pages.js';

/** Every widget: its name, the page it opens, how wide it starts, and what the "add" list says about it. */
export const HOME_WIDGETS = Object.freeze({
  problems: { title: 'Problems Coversight is fixing', to: 'plan', size: 'wide', about: 'Each problem and what fixing it is worth' },
  profit: { title: 'Profit', to: 'week', size: 'wide', about: 'What you kept each week' },
  saved: { title: 'Coversight saved you', to: 'proof', size: 'small', about: 'Proven savings so far' },
  check: { title: 'Everything in check', to: 'summary', size: 'small', about: 'What is good and what to fix' },
  possible: { title: 'You could still add', to: 'plan', size: 'small', about: 'The biggest fixes waiting' },
  ahead: { title: 'The week ahead', to: 'service', size: 'wide', about: 'Sales expected each day' },
  tests: { title: 'Being tested', to: 'windows', size: 'small', about: 'Changes and when you’ll know' },
  sales: { title: 'Sales', to: 'daily', size: 'small', about: 'Last week’s sales and the trend' },
  food: { title: 'Food cost', to: 'inventory', size: 'small', about: 'Food’s share of each $1' },
  staff: { title: 'Staff pay', to: 'labour', size: 'small', about: 'Staff pay’s share of each $1' },
  dollar: { title: 'Where each $1 went', to: 'week', size: 'small', about: 'Food, staff and what you kept' },
});
export const SIZES = Object.freeze(['small', 'wide']);
export const MAX_LINKS = 8;

/** Pages a quick link can open: everything in the sidebar but Home. */
export const LINK_PAGES = Object.freeze(CV_NAV.flatMap((g) => g.items).filter((id) => id !== 'home').map((id) => ({ id, title: CV_PAGES[id].title })));

export const DEFAULT_LAYOUT = Object.freeze({
  items: ['problems', 'saved', 'profit', 'tests', 'ahead', 'check'].map((id) => ({ id, size: HOME_WIDGETS[id].size })),
  links: ['today', 'service', 'labour', 'menu', 'proof', 'inputs'],
});

const known = (id) => typeof id === 'string' && Object.hasOwn(HOME_WIDGETS, id);

/** A saved layout made safe to draw: unknown or repeated ids dropped. Nothing saved is the starting page; an emptied one stays empty. */
export function cleanLayout(saved) {
  if (!saved || typeof saved !== 'object' || !Array.isArray(saved.items)) return DEFAULT_LAYOUT;
  const seen = new Set();
  const items = [];
  for (const it of saved.items) {
    if (!known(it?.id) || seen.has(it.id)) continue;
    seen.add(it.id);
    items.push({ id: it.id, size: SIZES.includes(it.size) ? it.size : HOME_WIDGETS[it.id].size });
  }
  const pages = new Set(LINK_PAGES.map((p) => p.id));
  const links = Array.isArray(saved.links) ? [...new Set(saved.links)].filter((id) => pages.has(id)).slice(0, MAX_LINKS) : DEFAULT_LAYOUT.links;
  return { items, links };
}

/** Put a widget where another one is. */
export function placeWidget(l, id, overId) {
  const from = l.items.findIndex((x) => x.id === id), to = l.items.findIndex((x) => x.id === overId);
  if (from < 0 || to < 0 || from === to) return l;
  const items = [...l.items];
  items.splice(to, 0, ...items.splice(from, 1));
  return { ...l, items };
}
/** Move a widget one place earlier (-1) or later (1). */
export const moveWidget = (l, id, by) => {
  const at = l.items.findIndex((x) => x.id === id);
  return at < 0 || !l.items[at + by] ? l : placeWidget(l, id, l.items[at + by].id);
};
export const resizeWidget = (l, id) => ({ ...l, items: l.items.map((x) => (x.id === id ? { ...x, size: x.size === 'wide' ? 'small' : 'wide' } : x)) });
export const hideWidget = (l, id) => ({ ...l, items: l.items.filter((x) => x.id !== id) });
export const addWidget = (l, id) => (!known(id) || l.items.some((x) => x.id === id) ? l : { ...l, items: [...l.items, { id, size: HOME_WIDGETS[id].size }] });
/** Widgets not on the page, for the "add" list. */
export const hiddenWidgets = (l) => Object.keys(HOME_WIDGETS).filter((id) => !l.items.some((x) => x.id === id));
/** Turn one quick link on or off, kept in the sidebar's order; a full row takes no more. */
export function toggleLink(l, id) {
  if (l.links.includes(id)) return { ...l, links: l.links.filter((x) => x !== id) };
  if (l.links.length >= MAX_LINKS) return l;
  return { ...l, links: LINK_PAGES.map((p) => p.id).filter((x) => x === id || l.links.includes(x)) };
}
