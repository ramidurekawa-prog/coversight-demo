// Any page can be rearranged by telling Sous (lib/data/page/parts.js): the registry and the pages agree, what must stay
// stays, and a question or a request about the restaurant is never taken for one about the page.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { EXAMPLES, readCommand } from '../lib/ai/commands.js';
import { agentFor } from '../lib/ai/agents.js';
import { PAGE_PARTS, arrange, partsOn } from '../lib/data/page/parts.js';
import { CV_PAGES } from '../lib/pages.js';
import { ACTION_KEYS } from '../server/actions.ts';

const LEVERS = ['controls', 'purchasing', 'inventory', 'channels'];
const src = (p) => readFileSync(new URL(`../components/screens/${p}`, import.meta.url), 'utf8');
const say = (message, page, more = {}) => readCommand(message, { page, role: 'owner', ...more });
const shown = (r, page) => { const { order, hidden } = partsOn(page, r.next); return order.filter((id) => !hidden.includes(id)); };

describe('the parts of each page', () => {
  for (const [page, parts] of Object.entries(PAGE_PARTS)) {
    it(`${page}: the list and the page name the same parts`, () => {
      expect(CV_PAGES[page]).toBeTruthy();
      const file = src(LEVERS.includes(page) ? 'lever.jsx' : `pages/${page}.jsx`);
      const inPage = new Set([...file.matchAll(/<PagePart id="(\w+)"/g)].map((m) => m[1]));
      if (LEVERS.includes(page)) {
        expect(src(`pages/${page}.jsx`)).toContain(`page="${page}"`);
        for (const p of parts) expect(inPage).toContain(p.id);
      } else {
        expect(file).toContain(`<PageParts page="${page}">`);
        expect([...inPage].sort()).toEqual(parts.map((p) => p.id).sort());
      }
      expect(new Set(parts.map((p) => p.id)).size).toBe(parts.length);
      expect(parts.some((p) => p.keep) || page === 'how').toBe(true);
    });
    it(`${page}: every part moves by its own name, and hides unless it must stay`, () => {
      for (const p of parts) {
        const r = say(`put ${p.title} first`, page);
        expect(r, p.title).toMatchObject({ kind: 'shape', surface: page });
        expect((r.next ? shown(r, page) : parts.map((x) => x.id))[0]).toBe(p.id);
        const h = say(`hide ${p.title}`, page);
        if (p.keep) { expect(h.next).toBeNull(); expect(h.say).toMatch(/always stays?,/); }
        else expect(shown(h, page)).not.toContain(p.id);
      }
    });
    it(`${page}: what the person is shown to try works, and its agent's questions stay questions`, () => {
      const help = say('What can I change by talking?', page);
      for (const x of help.suggest) expect(say(x, page)?.kind, x).toMatch(/shape|theme/);
      for (const q of agentFor(page)?.ask || []) expect(say(q, page), q).toBeNull();
    });
  }
});

describe('what a person can say', () => {
  it('moves, hides, shows only, brings back and starts over', () => {
    const a = say('Put the chart first and hide the shift numbers', 'service');
    expect(shown(a, 'service')).toEqual(['chart', 'call', 'detail']);
    const b = say('only show the chart', 'service');
    expect(shown(b, 'service')).toEqual(['call', 'chart']);
    expect(b.say).toContain('The call always stays');
    expect(say('show the shift numbers again', 'service', { layouts: a.next }).next.service.hide).toEqual([]);
    expect(say('show everything', 'service', { layouts: b.next }).next).toEqual({});
    expect(say('start over', 'service', { layouts: a.next }).next).toEqual({});
    expect(shown(say('move the details above the chart', 'service'), 'service')).toEqual(['call', 'vitals', 'detail', 'chart']);
  });
  it('reaches a page by name from anywhere, and still shapes Home and Today', () => {
    expect(say('hide the chart on Service', 'home')).toMatchObject({ kind: 'shape', surface: 'service' });
    expect(say('put profit first on Home', 'service')).toMatchObject({ surface: 'home' });
    expect(readCommand('hide the review on Month-end books', { page: 'today', role: 'floor' })).toMatchObject({ kind: 'no' });
  });
  it('never takes a question or a business request for one about the page', () => {
    for (const [m, page] of [['Add Jess to tonight', 'staff'], ['take a server off tonight', 'staff'], ['move the prep to Friday', 'kitchen'], ['cut labor', 'labour'], ['lower food cost', 'inventory'],
      ['show me the chart', 'service'], ['remove the salmon from the dishes', 'menu'], ['put prices up', 'menu'], ['why is the chart red?', 'service'], ['send home a server', 'service']]) expect(say(m, page), m).toBeNull();
  });
  it('says so when a part is not on the page today, or only half was understood', () => {
    expect(say('hide the chart', 'service', { drawn: ['call'] })).toMatchObject({ next: null, say: 'Guest chart isn’t on this page right now.' });
    expect(say('hide the chart and move the banana first', 'service').say).toContain('I didn’t catch');
    expect(say('make the chart bigger', 'service').say).toContain('not change their size');
  });
});

describe('what is saved', () => {
  it('fits its schema, keeps other pages, and is nothing when nothing changed', () => {
    const one = say('put the chart first', 'service').next;
    const two = say('hide the details', 'service', { layouts: one }).next;
    const other = say('put the call first', 'labour', { layouts: two }).next;
    expect(other.service).toEqual(two.service);
    expect(ACTION_KEYS['page.layout'].schema.safeParse(other).success).toBe(true);
    const every = Object.keys(PAGE_PARTS).reduce((l, p) => arrange(p, l, { order: PAGE_PARTS[p].map((x) => x.id).reverse(), hidden: [] }), {});
    expect(ACTION_KEYS['page.layout'].schema.safeParse(every).success).toBe(true);
  });
  it('is safe to draw whatever it holds', () => {
    for (const bad of [null, 'x', { service: null }, { service: { order: 'x', hide: 3 } }, { service: { order: ['nope'], hide: ['call', 'nope'] } }]) {
      expect(partsOn('service', bad)).toEqual({ order: ['call', 'vitals', 'chart', 'detail'], hidden: [], moved: false });
    }
    expect(partsOn('service', { service: { order: ['chart', 'call'], hide: [] } }).order).toEqual(['chart', 'detail', 'call', 'vitals']);
  });
  it('has examples for pages with no parts too', () => expect(EXAMPLES.other.length).toBeGreaterThan(0));
});
