// Supplier prices drawn the way the shell draws it (tests/helpers/page-render.jsx): the sample, a stale
// invoice feed, and every role that may open it.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ROLES } from '../lib/auth/roles.js';
import { canOpen } from '../lib/pages.js';
import { loadApp, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

describe('Supplier prices, drawn', () => {
  it('leads with the call and the extra paid; what it could add is a range marked Estimated, never Observed', async () => {
    const app = await loadApp({ role: 'owner' });
    const text = words(app.render('purchasing'));
    expect(text).toMatch(/suppliers? raised their prices/);
    expect(text).toMatch(/Ask for the old price back on salmon fillet and romaine hearts/);
    expect(text).toMatch(/Could add about \$\d[\d,]* a week \(\$\d[\d,]* to \$\d[\d,]*\) ?Estimated/);
    expect(text).not.toMatch(/Could add [^.]*Observed/);
    expect(text).toMatch(/extra paid to suppliers in 4 weeks/);
  }, 30_000);

  it('opens for every role that may open it, without failing', async () => {
    for (const role of ROLES) {
      const app = await loadApp({ role });
      const html = app.render('purchasing');
      expect(html, role).not.toMatch(/data-crashed=/);
      if (canOpen(role, 'purchasing')) expect(html, role).not.toMatch(/data-denied=/);
    }
  }, 60_000);
});
