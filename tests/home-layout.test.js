// Home's widgets (lib/data/page/home-layout.js): what a person can change about their own page, and what a saved
// layout is worth when it is old, broken or empty. Also that the server takes exactly what the page saves.
import { describe, expect, test } from 'vitest';

import {
  addWidget, cleanLayout, DEFAULT_LAYOUT, hiddenWidgets, hideWidget, HOME_WIDGETS, LINK_PAGES, MAX_LINKS, moveWidget, placeWidget, resizeWidget, toggleLink,
} from '../lib/data/page/home-layout.js';
import { CV_PAGES } from '../lib/pages.js';
import { ACTION_KEYS } from '../server/actions.ts';

const ids = (l) => l.items.map((x) => x.id);

test('every widget opens a real page, and every quick link is one', () => {
  for (const [id, w] of Object.entries(HOME_WIDGETS)) expect(CV_PAGES[w.to], id).toBeTruthy();
  for (const id of DEFAULT_LAYOUT.links) expect(LINK_PAGES.some((p) => p.id === id), id).toBe(true);
  expect(LINK_PAGES.some((p) => p.id === 'home')).toBe(false);
});

describe('a saved layout', () => {
  test('nothing saved, or something unreadable, is the starting page', () => {
    for (const x of [null, undefined, 'x', {}, { items: 'no' }]) expect(cleanLayout(x)).toBe(DEFAULT_LAYOUT);
  });
  test('unknown and repeated widgets are dropped, a bad size falls back, and links are held to real pages', () => {
    const l = cleanLayout({ items: [{ id: 'profit', size: 'huge' }, { id: 'gone', size: 'wide' }, { id: 'profit', size: 'small' }, { id: 'toString' }, null], links: ['menu', 'menu', 'home', 'nope'] });
    expect(l).toEqual({ items: [{ id: 'profit', size: 'wide' }], links: ['menu'] });
  });
  test('a page emptied on purpose stays empty', () => {
    expect(cleanLayout({ items: [], links: [] })).toEqual({ items: [], links: [] });
  });
});

describe('changing it', () => {
  const full = { items: ['problems', 'saved', 'profit', 'tests', 'ahead', 'check'].map((id) => ({ id, size: HOME_WIDGETS[id].size })), links: ['today', 'service', 'menu'] };
  test('the starting page is the restaurant part by part and the week ahead, nothing more', () => {
    expect(ids(DEFAULT_LAYOUT)).toEqual(['check', 'ahead']);
    expect(DEFAULT_LAYOUT.links).toEqual([]);
  });
  test('move, place, resize, hide and add', () => {
    const l = full;
    expect(ids(moveWidget(l, 'saved', -1)).slice(0, 2)).toEqual(['saved', 'problems']);
    expect(moveWidget(l, 'problems', -1)).toBe(l);
    expect(moveWidget(l, 'check', 1)).toBe(l);
    expect(ids(placeWidget(l, 'check', 'problems'))[0]).toBe('check');
    expect(ids(placeWidget(l, 'problems', 'check')).at(-1)).toBe('problems');
    expect(resizeWidget(l, 'problems').items[0].size).toBe('small');
    const hid = hideWidget(l, 'check');
    expect(hiddenWidgets(hid)).toContain('check');
    expect(ids(addWidget(hid, 'check')).at(-1)).toBe('check');
    expect(addWidget(l, 'check')).toBe(l);
  });
  test('quick links keep the sidebar’s order and stop at the limit', () => {
    let l = toggleLink(full, 'today');
    expect(l.links).not.toContain('today');
    expect(toggleLink(l, 'today').links[0]).toBe('today');
    for (const p of LINK_PAGES) if (!l.links.includes(p.id)) l = toggleLink(l, p.id);
    expect(l.links).toHaveLength(MAX_LINKS);
  });
});

test('the server takes the fullest page a person can make, and nothing that isn’t a layout', () => {
  const full = LINK_PAGES.reduce((l, p) => (l.links.includes(p.id) ? l : toggleLink(l, p.id)), Object.keys(HOME_WIDGETS).reduce(addWidget, DEFAULT_LAYOUT));
  const { schema, scope } = ACTION_KEYS['home.layout'];
  expect(scope).toBe('person');
  expect(schema.safeParse(full).success).toBe(true);
  expect(schema.safeParse(DEFAULT_LAYOUT).success).toBe(true);
  expect(schema.safeParse({ items: [{ id: 'profit', size: 'huge' }], links: [] }).success).toBe(false);
});
