// Telling Sous what to change (lib/ai/commands.js): what counts as an instruction, what it changes, and what it must
// never do (act on a question, touch a figure, open a page the role can't, claim something it didn't understand).
import { describe, expect, test } from 'vitest';

import { EXAMPLES, HELP_ASK, readCommand } from '../lib/ai/commands.js';
import { AGENT_PAGES, agentFor } from '../lib/ai/agents.js';
import { DEFAULT_LAYOUT, HOME_WIDGETS, cleanLayout } from '../lib/data/page/home-layout.js';
import { CV_NAV, CV_PAGES } from '../lib/pages.js';

const names = { now: 'Kept so far today', tonight: 'Tonight', sales: 'Sales', labor: 'Labor', covers: 'Covers', margin: 'Left after food & labor', food: 'Food cost' };
const start = { metrics: ['now', 'sales', 'margin', 'tonight', 'food', 'labor'], widgets: [] };
const rooms = [{ id: 'all', name: 'All three rooms' }, { id: 'oakland', short: 'Oakland', name: 'Rosewood Oakland' }, { id: 'walnut', short: 'Walnut Creek', name: 'Rosewood Walnut Creek' }];
// A Home with a few widgets added, so there is something to move about.
const full = { items: ['problems', 'saved', 'profit', 'tests', 'ahead', 'check'].map((id) => ({ id, size: HOME_WIDGETS[id].size })), links: ['today', 'menu'] };
const read = (q, o = {}) => readCommand(q, { page: 'home', home: full, rooms, room: 'oakland', today: { layout: start, start, names, max: 6 }, date: '2026-10-27', ...o });
const ids = (c) => c.next.items.map((x) => x.id);

describe('shaping Home', () => {
  test.each([
    ['Can you hide the week ahead and put profit first?', ['profit', 'problems', 'saved', 'tests', 'check']],
    ['Move sales above profit', ['problems', 'saved', 'sales', 'profit', 'tests', 'ahead', 'check']],
    ['I care most about labor and food cost', ['staff', 'food', 'problems', 'saved', 'profit', 'tests', 'ahead', 'check']],
    ['only show profit and savings', ['profit', 'saved']],
    ['please move the week ahead to the bottom', ['problems', 'saved', 'profit', 'tests', 'check', 'ahead']],
    ['put the savings card next to profit', ['problems', 'profit', 'saved', 'tests', 'ahead', 'check']],
    ['add you could still add', ['problems', 'saved', 'profit', 'tests', 'ahead', 'check', 'possible']],
  ])('%s', (q, want) => {
    const c = read(q);
    expect(c).toMatchObject({ kind: 'shape', surface: 'home' });
    expect(ids(c)).toEqual(want);
    expect(cleanLayout(c.next)).toEqual(c.next);
    expect(c.say).toMatch(/^Done\. /);
  });
  test('sizes, quick links and starting over', () => {
    expect(read('make profit smaller').next.items.find((x) => x.id === 'profit').size).toBe('small');
    expect(read('add a shortcut to suppliers').next.links).toContain('purchasing');
    expect(read('remove the menu link').next.links).not.toContain('menu');
    expect(read('start over', { home: { items: [], links: [] } }).next).toEqual(DEFAULT_LAYOUT);
  });
  test('works from another page when Home is named, and only for someone who has one', () => {
    expect(read('put profit first on Home', { page: 'labour' })).toMatchObject({ kind: 'shape', surface: 'home' });
    expect(read('put profit first', { page: 'labour' })).toBeNull();
    expect(read('put profit first on Home', { page: 'labour', hasHome: false }).kind).toBe('no');
  });
  test('already so: nothing is saved and it says so; half understood: it says which half', () => {
    expect(read('add profit')).toMatchObject({ next: null, say: 'Home is already set up that way.' });
    expect(read('hide tests and add the unicorns').say).toMatch(/Being tested is hidden\. I didn’t catch “add the unicorns”/);
    expect(read('get rid of the unicorns widget')).toMatchObject({ kind: 'no' });
  });
});

describe('shaping Today', () => {
  test('order, hiding, and the six-number limit', () => {
    expect(read('put labor first', { page: 'today' }).next.metrics[0]).toBe('labor');
    expect(read('hide tonight and add covers', { page: 'today' }).next.metrics).toEqual(['now', 'sales', 'margin', 'food', 'labor', 'covers']);
    expect(read('add covers', { page: 'today' })).toMatchObject({ next: null });
    expect(read('put covers first', { page: 'today' }).next.metrics).toHaveLength(6);
    expect(read('hide sales', { page: 'today', today: { layout: { metrics: ['sales'], widgets: [] }, start, names, max: 6 } }).next).toBeNull();
  });
});

describe('getting around', () => {
  test('every sidebar page opens by its own name', () => {
    for (const id of CV_NAV.flatMap((g) => g.items)) expect(read(`open ${CV_PAGES[id].title}`), id).toMatchObject({ kind: 'open', page: id === 'inputs' ? 'inputs' : id });
  });
  test('a location, or a page at a location', () => {
    expect(read('switch to walnut creek')).toMatchObject({ kind: 'open', page: null, room: 'walnut' });
    expect(read('open suppliers for Walnut Creek')).toMatchObject({ page: 'purchasing', room: 'walnut' });
  });
  test('never a page the role can’t open', () => {
    expect(read('open billing', { role: 'floor', hasHome: false }).kind).toBe('no');
    expect(read('go to home', { role: 'floor', hasHome: false }).kind).toBe('no');
  });
  test('dark and light, and undo', () => {
    expect(read('dark mode please')).toMatchObject({ kind: 'theme', value: 'dark' });
    expect(read('undo that').kind).toBe('undo');
  });
});

describe('figures only ever go to Say it', () => {
  test('told on any page, for a role that may enter them', () => {
    const q = 'Yesterday we did 12,400 in sales, 310 covers';
    expect(read(q, { page: 'proof' })).toMatchObject({ kind: 'enter', text: q, figures: 'days' });
    expect(read(q, { role: 'accountant', hasHome: false }).kind).toBe('no');
  });
});

describe('a question or a business request is never an instruction', () => {
  test.each(['How do we make sales bigger?', 'What should we do first?', 'show me sales', 'raise the ribeye to 43', 'lower food cost', 'We sold out of salmon at 8', 'Why is food cost where it is?', 'cut staff on Tuesday', 'Remember that Sam is off Fridays', 'approve the ribeye price', ''])('%s', (q) => {
    for (const page of ['home', 'today', 'labour']) expect(read(q, { page })).toBeNull();
  });
  test('nor is any question the agents offer', () => {
    for (const page of AGENT_PAGES) for (const q of agentFor(page)?.ask || []) expect(read(q, { page }), q).toBeNull();
  });
  test('while a conversation waits for an answer, only getting around is taken', () => {
    expect(read('add sales', { open: true })).toBeNull();
    expect(read('open Labor', { open: true })).toMatchObject({ kind: 'open' });
  });
});

test('what it says it can do, it can', () => {
  expect(read(HELP_ASK).kind).toBe('help');
  for (const [page, xs] of Object.entries(EXAMPLES)) for (const x of xs) expect(['shape', 'open', 'theme'], x).toContain(read(x, { page: page === 'other' ? 'labour' : page })?.kind);
  for (const [id, w] of Object.entries(HOME_WIDGETS)) expect(ids(read(`only show ${w.title}`)), id).toEqual([id]);
});
