// Home as the app draws it (tests/helpers/page-render.jsx): the sample's page, and a real group's savings while its
// tests load, when they fail to load and when they are in. A savings figure never shows as $0 because it is unknown.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { hang, loadApp, reply, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const home = async (opts) => words((await loadApp(opts)).render('home'));

describe('Home', () => {
  it('shows the starting widgets, with proven and possible in cards of their own', async () => {
    const html = (await loadApp({ role: null })).render('home');
    expect([...html.matchAll(/data-widget="(\w+)"/g)].map((m) => m[1])).toEqual(['profit', 'saved', 'check', 'possible', 'ahead', 'tests']);
    const card = (id) => html.split('data-widget="').find((x) => x.startsWith(`${id}"`));
    expect(words(card('saved'))).toMatch(/\$[\d,]+ a week now, proven by a test/);
    expect(card('saved')).toContain('aria-label="Bookable"');
    expect(words(card('possible'))).toContain('a week if every fix works. Not proven yet.');
    expect(card('possible')).not.toContain('aria-label="Bookable"');
    expect(words(card('profit'))).toContain('Before rent and other bills');
  }, 20_000); // the first test in the file loads the whole app

  it('draws the layout a person saved, and none of the widgets they hid', async () => {
    const app = await loadApp({ role: null });
    app.engine.act('home.layout', { items: [{ id: 'food', size: 'small' }, { id: 'dollar', size: 'wide' }], links: ['menu'] }, { room: '@me', quiet: true });
    const html = app.render('home');
    expect([...html.matchAll(/data-widget="(\w+)"/g)].map((m) => m[1])).toEqual(['food', 'dollar']);
    expect(words(html.split('aria-label="Quick links"')[1].split('</nav>')[0].replace(/^[^>]*>/, ''))).toBe('Menu prices');
  });

  it('has one filled button', async () => {
    const html = (await loadApp({ role: null })).render('home');
    expect(html.match(/\bbtn-primary\b/g) ?? []).toHaveLength(1);
  });

  it('a real group’s savings are held while its tests load', async () => {
    const w = await home({ sample: false, routes: { '/api/windows': hang } });
    expect(w).not.toContain('proven by a test');
    expect(w).not.toContain('Nothing yet');
  });

  it('and when they can’t be loaded it says so, never $0', async () => {
    const w = await home({ sample: false, routes: { '/api/windows': () => reply({}, 500) } });
    expect(w).not.toContain('proven by a test');
    expect(w).toContain('Try again');
  });

  it('with none proven it says nothing yet, not a sample’s figure', async () => {
    const w = await home({ sample: false });
    expect(w).toContain('Nothing yet');
    expect(w).not.toContain('$5,661');
  });
});
