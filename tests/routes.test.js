import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

import { cvPlanCandidates, CV_PROOF } from '../components/screens/core.jsx';
import { SCREENS } from '../components/screen.jsx';
import { NAV_ART } from '../components/nav-art.jsx';
import { LEVERS } from '../lib/data/page/summary.js';
import { CV_FOLDED, CV_NAV, CV_PAGES, CV_ROLES, CV_SETTINGS, CV_TABS, DEFAULT_IDS, familyOf, FINDING_IDS, PACKET_IDS, pageFromPath, pathFor, SCREEN_PAGES } from '../lib/pages.js';

describe('routing', () => {
  test('every page has a screen component', () => {
    for (const p of Object.keys(CV_PAGES)) expect(SCREENS[p], p).toBeTypeOf('function');
  });

  test('every page lives in its own file, so page work never shares a file', () => {
    const map = readFileSync('components/screen.jsx', 'utf8');
    for (const p of Object.keys(CV_PAGES)) {
      expect(existsSync(`components/screens/pages/${p}.jsx`), p).toBe(true);
      expect(map, p).toContain(`from './screens/pages/${p}';`);
    }
  });

  test('pre-rendered ids match the screens’ own data', () => {
    expect([...PACKET_IDS].sort()).toEqual(CV_PROOF.map((r) => r.id).sort());
    expect(FINDING_IDS).toEqual(expect.arrayContaining(cvPlanCandidates().map((c) => c.id)));
    expect(new Set(FINDING_IDS).size).toBe(FINDING_IDS.length);
    expect(FINDING_IDS.length).toBe(51); // 30 sample findings + 2 own-dish price moves + 19 own-data findings (lib/data/findings-own.js)
    expect(PACKET_IDS).toContain(DEFAULT_IDS.packet);
    expect(FINDING_IDS).toContain(DEFAULT_IDS.finding);
  });

  test('pathFor and pageFromPath round-trip, with or without a trailing slash', () => {
    for (const p of [...SCREEN_PAGES, 'week']) {
      expect(pageFromPath(pathFor(p)).page).toBe(p);
      expect(pageFromPath(`${pathFor(p)}/`).page).toBe(p);
    }
    expect(pageFromPath('/packet/wc-close/')).toEqual({ page: 'packet', id: 'wc-close' });
    expect(pageFromPath('/build/').page).toBe('build');
    expect(pageFromPath('/nope').page).toBe('week');
  });

  test('every visible page has exactly one home: the sidebar, a tab or Settings', () => {
    const nav = CV_NAV.flatMap((g) => g.items);
    const tabs = Object.values(CV_TABS).flatMap((t) => t.map(([id]) => id));
    expect(new Set(nav).size).toBe(nav.length);
    expect(new Set(tabs).size).toBe(tabs.length);
    for (const [parent, list] of Object.entries(CV_TABS)) {
      expect(list[0][0], parent).toBe(parent); // the sidebar entry opens the first tab
      expect(nav.includes(parent) || parent === CV_SETTINGS, parent).toBe(true);
      for (const [id] of list) expect(CV_PAGES[id]?.hidden, id).toBe(undefined);
    }
    const placed = new Set([...nav, ...tabs]);
    for (const [id, p] of Object.entries(CV_PAGES)) {
      if (p.hidden) continue; // id screens open from inside a page
      // a folded page opens from inside the page it belongs to, and is never also a tab or a sidebar entry
      if (CV_FOLDED[id]) { expect(placed.has(id), id).toBe(false); expect(placed.has(CV_FOLDED[id]), id).toBe(true); continue; }
      expect(placed.has(id), id).toBe(true);
    }
    expect(familyOf('plan')).toMatchObject({ parent: 'week', tab: 'week', tabs: null });
    expect(familyOf('finding')).toMatchObject({ parent: 'week', tab: 'week' });
    expect(familyOf('ledger')).toMatchObject({ parent: 'proof', tab: 'proof' });
    expect(familyOf('comparison')).toMatchObject({ parent: 'portfolio', tab: 'portfolio' });
    expect(familyOf('data')).toMatchObject({ parent: 'team', tab: 'data' });
    expect(familyOf('connect')).toMatchObject({ parent: 'inputs', tab: 'sources' });
    expect(familyOf('today').tabs).toBeNull();
  });

  test('the menu stays short and every page in it says what is on it', () => {
    const sections = CV_NAV.filter((g) => !g.foot);
    expect(sections.length).toBeLessThanOrEqual(7);
    // Each section has its picture and a word short enough to sit under it.
    for (const g of CV_NAV) { expect(NAV_ART[g.art], g.label).toBeTruthy(); expect((g.short || g.label).length, g.label).toBeLessThanOrEqual(9); }
    for (const g of sections) expect(g.items.length, g.label).toBeLessThanOrEqual(4);
    // One short line under the name: it has to fit the panel on one row.
    for (const id of [...CV_NAV.flatMap((g) => g.items), ...CV_TABS[CV_SETTINGS].map(([t]) => t)]) {
      expect(CV_PAGES[id].about, id).toBeTruthy();
      expect(CV_PAGES[id].about.length, id).toBeLessThanOrEqual(32);
    }
    // The three lever sections are Lever Check's own groups, so a page is in the same place on both.
    const areas = Object.fromEntries(LEVERS.map((l) => [l.go, l.group]));
    for (const g of CV_NAV.filter((x) => x.levers)) expect(new Set(g.items.map((id) => areas[id]).filter(Boolean)).size, g.label).toBe(1);
  });

  test('nav and role homes point at real, visible pages', () => {
    for (const g of CV_NAV) for (const id of g.items) expect(CV_PAGES[id]?.hidden, id).toBeFalsy();
    for (const r of Object.values(CV_ROLES)) {
      expect(CV_PAGES[r.home]).toBeDefined();
      if (r.nav) expect(CV_NAV.some((g) => r.nav.includes(g.label) && g.items.includes(r.home))).toBe(true);
      expect(r.hide).not.toContain(r.home);
    }
  });
});
