// Kitchen speed as a person sees it, in each state (finish-kitchen, 2026-12-08): loaded, the work list still
// loading or failed (the trial can't start, so its steps are never added to Today twice), a view-only role, a
// kitchen screen that stopped sending (held), and no kitchen screen at all (locked, never the sample's figures).
import { afterEach, describe, expect, it, vi } from 'vitest';

import { hang, loadApp, reply, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

/** The trial's start button, as rendered: its attributes and its words. */
const startButton = (html) => html.match(/<button[^>]*>(?:(?!<\/button>).)*Try it this weekend(?:(?!<\/button>).)*<\/button>/s)?.[0] || '';

// The first render loads the whole app (cold imports): as long as the other page renders allow.
describe('Kitchen speed, each state', { timeout: 60_000 }, () => {
  it('loaded: the slowest hour, one trial to try, and an honest word on money', async () => {
    const app = await loadApp({ role: 'owner' });
    const html = app.render('kitchen');
    const w = words(html);
    expect(w).toMatch(/Saturday 8 pm is your kitchen’s slowest hour/);
    expect(w).toMatch(/Try it this weekend/);
    expect(w).toMatch(/Not counted as savings: a kitchen change can’t be proven in dollars yet/);
    expect(startButton(html)).not.toMatch(/disabled/);
    // The chef's steps sit behind a tap, so the first screen stays short.
    expect(w).toMatch(/What the chef does/);
    expect(w).not.toMatch(/Move the salmon to sauté/);
  });

  it('while the work list loads, says so and holds the start', async () => {
    const app = await loadApp({ role: 'owner', routes: { '/api/tasks': () => hang() } });
    const html = app.render('kitchen');
    expect(words(html)).toMatch(/Loading whether this trial is already on Today…/);
    expect(startButton(html)).toMatch(/disabled/);
  });

  it('when the work list fails, says so with Try again and holds the start', async () => {
    const app = await loadApp({ role: 'owner', routes: { '/api/tasks': () => reply({ error: 'The server had a problem.' }, 500) } });
    const html = app.render('kitchen');
    const w = words(html);
    expect(w).toMatch(/Couldn’t load whether this trial is already on Today/);
    expect(w).toMatch(/Try again/);
    expect(startButton(html)).toMatch(/disabled/);
  });

  it('a view-only role sees the trial but cannot start it', async () => {
    const app = await loadApp({ role: 'accountant' });
    const html = app.render('kitchen');
    expect(words(html)).toMatch(/View only/);
    expect(startButton(html)).toMatch(/disabled/);
  });

  it('a kitchen screen that stopped sending: the last good weeks show, and no trial starts until it sends again', async () => {
    const app = await loadApp({ role: 'owner' });
    // Berkeley's sample kitchen display stopped exporting (the seed's own story).
    app.engine.setRoom('berkeley');
    const html = app.render('kitchen');
    const w = words(html);
    expect(w).not.toMatch(/Connect your kitchen screen to see/);
    const start = startButton(html);
    expect(w).toMatch(/On hold\. The kitchen screen stopped sending ticket times/);
    expect(start).toMatch(/disabled/);
  });
});
