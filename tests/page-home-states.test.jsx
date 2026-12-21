// Home as the app draws it (tests/helpers/page-render.jsx): the sample's page, and a real group's savings while its
// tests load, when they fail to load and when they are in. A savings figure never shows as $0 because it is unknown.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { hang, loadApp, reply, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const home = async (opts) => words((await loadApp(opts)).render('home'));

describe('Home', () => {
  it('shows the three answers, and proven apart from possible', async () => {
    const w = await home({ role: null });
    for (const t of ['Profit', 'Coversight saved you', 'Everything in check', 'The week ahead', 'What’s been tried']) expect(w).toContain(t);
    expect(w).toContain('before rent and other bills');
    expect(w).toMatch(/Saving now \$\d+ a week Bookable/);
    expect(w).toMatch(/Still possible \$[\d,]+ a week (Estimated|Modeled)/);
  });

  it('has one filled button', async () => {
    const html = (await loadApp({ role: null })).render('home');
    expect(html.match(/\bbtn-primary\b/g) ?? []).toHaveLength(1);
  });

  it('a real group’s savings are held while its tests load', async () => {
    const w = await home({ sample: false, routes: { '/api/windows': hang } });
    expect(w).not.toContain('Saving now');
    expect(w).not.toContain('Nothing yet');
  });

  it('and when they can’t be loaded it says so, never $0', async () => {
    const w = await home({ sample: false, routes: { '/api/windows': () => reply({}, 500) } });
    expect(w).not.toContain('Saving now');
    expect(w).toContain('Try again');
  });

  it('with none proven it says nothing yet, not a sample’s figure', async () => {
    const w = await home({ sample: false });
    expect(w).toContain('Nothing yet');
    expect(w).not.toContain('$5,661');
  });
});
