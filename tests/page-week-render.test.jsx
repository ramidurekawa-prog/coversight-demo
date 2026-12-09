// This week, The plan and a finding, rendered the way the shell renders them (finish-week, 2026-12-08): one
// verdict in the headline, a place under it for Sous's line on a phone, and every page holds its decisions and says
// so, with Try again, when the last refresh failed.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadApp, reply, stateFor, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

/** The app loaded, then a refresh that fails: the last good numbers stay on screen. */
async function failedRefresh() {
  let fail = false;
  const app = await loadApp({ role: 'owner', routes: { '/api/state': () => (fail ? reply({ error: 'The server had a problem.' }, 500) : reply(stateFor('owner'))) } });
  return { app, fail: async () => { fail = true; await app.engine.hydrate(); } };
}

describe('This week', () => {
  it('leads with one verdict that names the line that ran over, and keeps a place under it for Sous', { timeout: 30_000 }, async () => {
    const app = await loadApp({ role: 'owner' });
    const html = app.render('week');
    const w = words(html);
    expect(w).toMatch(/A green week, but labor ran \$[\d,]+ over similar weeks/);
    expect(w).not.toMatch(/A green week: you kept/);
    expect(html).toContain('data-agent-slot="week"');
    // The headline comes before the slot, and the slot before the first step.
    expect(html.indexOf('data-agent-slot')).toBeGreaterThan(html.indexOf('A green week'));
    expect(html.indexOf('data-agent-slot')).toBeLessThan(html.indexOf('id="week-why"'));
    // A cost that rose with sales says so in words, never as a bare minus beside "Rose with sales".
    expect(w).not.toMatch(/−\$[\d,]+ Rose with sales/);
  });
});

describe('The plan, when where each action stands could not load', () => {
  it('says so with Try again, and never reads as "not started"', { timeout: 30_000 }, async () => {
    const app = await loadApp({ role: 'owner', sample: false, routes: { '/api/tasks': () => reply({ error: 'The server had a problem.' }, 500) } });
    const w = words(app.render('plan'));
    expect(w).toMatch(/Couldn’t load where each action stands/);
    expect(w).toMatch(/Try again/);
  });
});

describe('a failed refresh', () => {
  for (const page of ['week', 'plan', 'finding']) {
    it(`${page} says the numbers are out of date and offers Try again`, { timeout: 30_000 }, async () => {
      const { app, fail } = await failedRefresh();
      expect(words(app.render(page))).not.toMatch(/last refresh failed/);
      await fail();
      expect(app.engine.get().refresh?.failedAt).toBeTruthy();
      const w = words(app.render(page));
      expect(w).toMatch(/On hold\. .*the last refresh failed/);
      expect(w).toMatch(/Try again/);
      // Said once, not once per section.
      expect(w.match(/the last refresh failed/g)).toHaveLength(1);
    });
  }
});
