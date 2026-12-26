// Home as the app draws it (tests/helpers/page-render.jsx): the sample's page, and a real group's savings while its
// tests load, when they fail to load and when they are in. A savings figure never shows as $0 because it is unknown.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { hang, loadApp, reply, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const home = async (opts) => words((await loadApp(opts)).render('home'));

describe('Home', () => {
  it('leads with everything there is to save in a month, to scale, then whether it paid for itself, and says what kept leaves out', async () => {
    const html = (await loadApp({ role: null })).render('home');
    const worth = words(html.split('aria-label="What Coversight is worth to you"')[1].split('</section>')[0]);
    expect(worth).toMatch(/^[^$]*You could save about \$10,600 a month.*About \$127,000 a year if every fix works\. Not proven yet.*Available ?\$10,600.*Saving now ?\$1,352.*paid for itself ?2\.4 times in September ?\$550 bill.*\$1,337 back.*Biggest fix/);
    expect(words(html.split('aria-label="Where the money went"')[1].split('</section>')[0])).toMatch(/You kept.*before rent and other bills/);
  }, 20_000); // the first test in the file loads the whole app

  it('gives every part that isn’t good its reason', async () => {
    const html = (await loadApp({ role: null })).render('home').split('data-widget="check"')[1].split('data-widget=')[0];
    const parts = html.split('<button').filter((x) => /<b>(Watch|Fix now)<\/b>/.test(x));
    expect(parts.length).toBe(7);
    for (const p of parts) expect(p).toMatch(/partWhy[^>]*>[^<]{5,}/);
  });

  it('shows the starting widgets, with proven and possible kept apart', async () => {
    const html = (await loadApp({ role: null })).render('home');
    expect([...html.matchAll(/data-widget="(\w+)"/g)].map((m) => m[1])).toEqual(['check', 'ahead']);
    const money = html.split('aria-label="Where the money went"')[1].split('</section>')[0];
    expect(words(money)).toMatch(/came in.*Food.*\$[\d,]+.*Staff pay.*\$[\d,]+.*You kept.*\$[\d,]+/);
    expect(money).toContain('aria-label="Calculated"');
    const check = html.split('data-widget="check"')[1].split('data-widget=')[0];
    expect(words(check)).toMatch(/Giveaways ?Fix now/);
    const [left, won] = html.split('aria-label="What Coversight is worth to you"')[1].split('</section>')[0].split('<li>').slice(1).map((x) => x.split('</li>')[0]);
    expect(words(won)).toMatch(/Saving now ?\$1,352 ?a month/);
    expect(won).toContain('aria-label="Bookable"');
    expect(words(left)).toMatch(/Available ?\$10,600 ?a month/);
    expect(left).not.toContain('aria-label="Bookable"');
  }, 20_000); // the first test in the file loads the whole app

  it('draws the layout a person saved, and none of the widgets they hid', async () => {
    const app = await loadApp({ role: null });
    app.engine.act('home.layout', { items: [{ id: 'food', size: 'small' }, { id: 'profit', size: 'wide' }], links: ['menu'] }, { room: '@me', quiet: true });
    const html = app.render('home');
    expect([...html.matchAll(/data-widget="(\w+)"/g)].map((m) => m[1])).toEqual(['food', 'profit']);
    expect(words(html.split('aria-label="Quick links"')[1].split('</nav>')[0].replace(/^[^>]*>/, ''))).toBe('Menu prices');
  });

  it('has one filled button', async () => {
    const html = (await loadApp({ role: null })).render('home');
    expect(html.match(/\bbtn-primary\b/g) ?? []).toHaveLength(1);
  });

  it('a real group’s savings are held while its tests load', async () => {
    const w = await home({ sample: false, routes: { '/api/windows': hang } });
    expect(w).not.toContain('roven by tests');
    expect(w).not.toContain('Nothing yet');
    expect(w).toContain('Loading your proven savings');
  });

  it('and when they can’t be loaded it says so, never $0', async () => {
    const w = await home({ sample: false, routes: { '/api/windows': () => reply({}, 500) } });
    expect(w).not.toContain('roven by tests');
    expect(w).toContain('Your proven savings couldn’t load');
  });

  it('with none proven it says nothing yet, not a sample’s figure', async () => {
    const w = await home({ sample: false });
    expect(w).toContain('Nothing yet');
    expect(w).not.toContain('$5,661');
  });
});
