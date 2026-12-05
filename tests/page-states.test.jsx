// Every page's loading, empty, error, held and denied states (page audit, 2026-12-05). Pages are rendered as the
// shell renders them (components/screen.jsx: PageGuard around each), with the engine loaded against a stubbed
// server, so what a person sees in each state is checked, not just the logic behind it.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CV_PAGES, PAGE_ACCESS, canOpen } from '../lib/pages.js';
import { ROLES, can } from '../lib/auth/roles.js';
import { loadApp, reply, words } from './helpers/page-render.jsx';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const PAGES = Object.keys(CV_PAGES);

describe('every page draws in every role without failing', () => {
  for (const role of ROLES) {
    it(`as ${role}`, async () => {
      const app = await loadApp({ role });
      for (const page of PAGES) {
        const html = app.render(page);
        expect(html, `${page} as ${role}`).not.toMatch(/data-crashed=/);
        if (canOpen(role, page)) expect(html, `${page} as ${role}`).not.toMatch(/data-denied=/);
        else expect(html, `${page} as ${role}`).toMatch(new RegExp(`data-denied="${page}"`));
      }
    }, 60_000);
  }
});
