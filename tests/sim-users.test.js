// The simulated-user tester (scripts/sim-users): its people, tasks and the way
// they choose what to press. The browser part runs in .github/workflows/sim-users.yml.
import { describe, expect, it } from 'vitest';

import { CV_PAGES, CV_ROLES } from '../lib/pages.js';
import { DEVICES, PERSONAS } from '../scripts/sim-users/personas.mjs';
import { TASKS } from '../scripts/sim-users/tasks.mjs';
import { decide, jargonIn, matchScore, rng, seenControls, words } from '../scripts/sim-users/decide.mjs';
import { pageOf } from '../scripts/sim-users/session.mjs';
import { plan } from '../scripts/sim-users/run.mjs';
import { findingsFrom } from '../scripts/sim-users/report.mjs';

const ctl = (name, o = {}) => ({ id: name, name, tag: 'a', role: '', x: 0, y: 0, w: 120, h: 44, view: true, nav: false, expanded: null, current: false, primary: false, disabled: false, ...o });
const state = (controls, o = {}) => ({ url: '/', controls, textInView: '', wordsInView: 40, scrollY: 0, scrollMax: 0, denied: false, crashed: false, dialogs: [], toasts: [], navBelow: 0, sig: 'x', ...o });
const memory = (o = {}) => ({ clicked: new Set(), scrolls: 0, searched: false, menuOpened: false, wentBack: false, closedDialog: false, navScrolled: false, path: ['week'], onDonePage: false, desperate: false, ...o });

describe('sim users: the cast', () => {
  it('every persona has a real role and device', () => {
    for (const p of PERSONAS) {
      expect(CV_ROLES[p.role], p.id).toBeTruthy();
      for (const d of [p.device, ...(p.alsoOn || [])]) expect(DEVICES[d], `${p.id} ${d}`).toBeTruthy();
    }
  });
  it('every task ends on pages that exist and is done by someone', () => {
    for (const t of TASKS) {
      for (const p of t.done) expect(CV_PAGES[p], `${t.id} -> ${p}`).toBeTruthy();
      if (t.from !== 'home') expect(CV_PAGES[t.from], t.id).toBeTruthy();
      expect(PERSONAS.some((p) => t.roles.includes(p.role)), t.id).toBe(true);
      expect(t.done.length > 0 || t.opens, t.id).toBeTruthy();
    }
  });
  it('a full run is hundreds of sessions', () => {
    expect(plan({ repeats: 3 }).length).toBeGreaterThanOrEqual(300);
    expect(plan({ repeats: 1, quick: true }).length).toBeGreaterThan(30);
  });
});

describe('sim users: choosing what to press', () => {
  it('matches the person\'s words, not exact labels', () => {
    expect(matchScore('Supplier prices', ['suppliers', 'invoice'])).toBe(1);
    expect(matchScore('Food & drink used', ['food cost'])).toBe(0);
    expect(matchScore('Food cost this week', ['food cost'])).toBe(2);
    expect(words('Giveaways')).toEqual(['giveaway']);
    expect(jargonIn('Modeled variance by lever')).toEqual(expect.arrayContaining(['modeled', 'variance', 'lever']));
  });
  it('a tired reader does not see a label past their word budget', () => {
    const many = Array.from({ length: 12 }, (_, i) => ctl(`Item number ${i}`, { y: i * 50 }));
    expect(seenControls(many, 6).length).toBeLessThan(many.length);
    // The big filled button is seen whatever the budget.
    expect(seenControls([...many, ctl('Do it', { y: 900, primary: true })], 6).some((c) => c.name === 'Do it')).toBe(true);
  });
  it('presses the best match, then tries the menu, scrolling and search when nothing matches', () => {
    const p = PERSONAS.find((x) => x.id === 'gm-new');
    const t = TASKS.find((x) => x.id === 'supplier-prices');
    const r = rng(1);
    expect(decide({ state: state([ctl('Today'), ctl('Supplier prices', { nav: true })]), task: t, persona: p, memory: memory(), random: r })).toMatchObject({ kind: 'click', control: { name: 'Supplier prices' } });
    expect(decide({ state: state([ctl('Today')], { scrollMax: 900 }), task: t, persona: p, memory: memory(), random: r }).kind).toBe('scroll');
    expect(decide({ state: state([ctl('Levers', { nav: true, tag: 'button', expanded: 'false' })]), task: t, persona: p, memory: memory(), random: r }).kind).toBe('explore');
    expect(decide({ state: state([ctl('Today')]), task: t, persona: p, memory: memory(), random: r })).toMatchObject({ kind: 'search' });
    expect(decide({ state: state([ctl('Today')]), task: t, persona: { ...p, search: false }, memory: memory(), random: r }).kind).toBe('give-up');
    // A link to the page they are already on is no way forward.
    expect(decide({ state: state([ctl('Supplier prices', { current: true })]), task: t, persona: { ...p, search: false }, memory: memory(), random: r }).kind).toBe('give-up');
  });
  it('closes a panel that does not help before anything else', () => {
    const p = PERSONAS[0];
    expect(decide({ state: state([ctl('Close')], { dialogs: ['Sous'] }), task: TASKS[0], persona: p, memory: memory(), random: rng(2) }).kind).toBe('close');
  });
  it('reads page ids from URLs like lib/pages.js', () => {
    expect(pageOf('/')).toBe('week');
    expect(pageOf('/labour?date=1')).toBe('labour');
    expect(pageOf('/packet/thu-prep')).toBe('packet');
  });
});

describe('sim users: findings', () => {
  it('ranks a task most people fail above a polish item', () => {
    const s = (ok, i) => ({ id: String(i), persona: 'owner-tired-phone', role: 'owner', device: 'phone', task: 'menu-prices', seed: i, success: ok, arrivedHidden: false, clicks: 1, actions: 2, humanSeconds: 10, deadClicks: 0, deadEnds: 0, thumbMisses: 0, path: ['week'], steps: [{ at: 'week', did: 'gave up: nothing on screen looked like the goal' }], errors: [] });
    const page = { page: 'week', device: 'phone', role: 'owner', shot: 'x.png', loadMs: 900, wordsFirstScreen: 40, numbersFirstScreen: 3, primaryFirstScreen: 1, primaryTotal: 1, smallTargets: [], smallTargetCount: 0, unnamed: [], imgsNoAlt: 0, chartsUnlabeled: 1, inputsNoLabel: 0, lowContrast: [], lowContrastCount: 0, tinyText: 0, overflowX: false, text: '' };
    const f = findingsFrom({ sessions: [s(false, 1), s(false, 2), s(false, 3), s(true, 4)], pages: [page], judgments: [] });
    expect(f[0]).toMatchObject({ kind: 'task', severity: 'blocker' });
    expect(f.at(-1).severity).toBe('polish');
  });
});
