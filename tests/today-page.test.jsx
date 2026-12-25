// Today rendered the way the shell renders it, against a stubbed server (tests/helpers/page-render.jsx):
// a role that may not act on the room reads the to-do without being offered a decision, and the
// to-do count is said once on the page, not again in a status chip.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadApp, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

describe('Today by role', { timeout: 30_000 }, () => {
  it('the browser-only demo owner gets the decision, and the count is not repeated in a chip', async () => {
    const app = await loadApp({ role: null });
    const w = words(app.render('today'));
    expect(w).toMatch(/Your actions/);
    expect(w).toMatch(/To do/);
    expect(w).toMatch(/Start at the top/);
    expect(w).not.toMatch(/\d+ for you to do/);
  });

  it('the accountant reads the to-do with no decision on offer', async () => {
    const app = await loadApp({ role: null });
    const w = words(app.render('today', { demoRole: 'accountant' }));
    expect(w).toMatch(/The team decides these/);
    expect(w).toMatch(/See why/);
    expect(w).not.toMatch(/Review the change|Check who’s on, then decide|Approve/);
  });
});
