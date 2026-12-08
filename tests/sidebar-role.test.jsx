// Signed in, the sidebar's groups follow the person's real role in the group,
// never the demo's "view as" picker (which only drives the browser-only demo).
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));

import { navRoleFor, NAV_ROLE, pathFor } from '../lib/pages.js';
import { ROLES } from '../lib/auth/roles.js';

afterEach(() => vi.unstubAllGlobals());

const sidebar = async (role, { sample = false, demoRole = 'owner' } = {}) => {
  const { loadApp, words } = await import('./helpers/page-render.jsx');
  const app = await loadApp({ role, sample });
  const { Sidebar } = await import('../components/shell.jsx');
  return words(app.renderEl(<Sidebar page="today" role={demoRole} onNavigate={() => {}} onSearch={() => {}} />, { demoRole }));
};

describe('the sidebar follows the signed-in role', () => {
  it('maps every real role to a sidebar', () => {
    for (const role of ROLES) expect(NAV_ROLE[role], role).toBeTruthy();
    expect(navRoleFor('someone-new')).toBe('gm');
  });
  it('an accountant in a real group gets the Proof group even when the demo picker says owner', async () => {
    const w = await sidebar('accountant', { demoRole: 'owner' });
    expect(w).toContain('Proof');
    expect(w).not.toContain('Every day');
  });
  it('a GM in a real group gets the day, week and lever groups even when the demo picker says accountant', async () => {
    const w = await sidebar('gm', { demoRole: 'accountant' });
    expect(w).toContain('Every day');
    expect(w).toContain('Levers');
    expect(w).not.toContain('Proof');
    expect(w).toContain('Settings'); // Team and their own sign-in security are open to every member
  });
  it('names the person\'s real role under the group, in a real group and in a signed-in copy of the sample', async () => {
    for (const sample of [false, true]) {
      const w = await sidebar('accountant', { demoRole: 'owner', sample });
      expect(w, String(sample)).toMatch(/locations? · Accountant/);
      expect(w, String(sample)).not.toMatch(/locations? · Owner/);
      expect(await sidebar('admin', { demoRole: 'owner', sample }), String(sample)).toMatch(/locations? · Admin/);
    }
  });
  it('an owner gets every group', async () => {
    const w = await sidebar('owner', { demoRole: 'gm' });
    for (const g of ['Every day', 'Every week', 'Levers', 'Proof', 'Settings']) expect(w, g).toContain(g);
  });
});

describe('a link to one day on Day by day', () => {
  it('opens that day; anything that is not a date is left out', () => {
    expect(pathFor('daily', { date: '2026-10-24' })).toBe('/daily#2026-10-24');
    expect(pathFor('daily', { date: 'soon' })).toBe('/daily?date=soon');
    expect(pathFor('daily')).toBe('/daily');
  });
});
