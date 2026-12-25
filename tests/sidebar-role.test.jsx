// Signed in, the sidebar's groups follow the person's real role in the group,
// never the demo's "view as" picker (which only drives the browser-only demo).
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));

import { navRoleFor, NAV_ROLE, pathFor } from '../lib/pages.js';
import { ROLES } from '../lib/auth/roles.js';

afterEach(() => vi.unstubAllGlobals());

const sidebar = async (role, { sample = false, demoRole = 'owner', page = 'today', drawer = false } = {}) => {
  const { loadApp, words } = await import('./helpers/page-render.jsx');
  const app = await loadApp({ role, sample });
  const { Sidebar } = await import('../components/shell.jsx');
  return words(app.renderEl(<Sidebar page={page} role={demoRole} drawer={drawer} onNavigate={() => {}} onSearch={() => {}} />, { demoRole })).replaceAll('&amp;', '&');
};

describe('the sidebar follows the signed-in role', () => {
  it('maps every real role to a sidebar', () => {
    for (const role of ROLES) expect(NAV_ROLE[role], role).toBeTruthy();
    expect(navRoleFor('someone-new')).toBe('gm');
  });
  it('an accountant in a real group gets Savings & books even when the demo picker says owner', async () => {
    const w = await sidebar('accountant', { demoRole: 'owner' });
    expect(w).toContain('Savings & books');
    for (const g of ['Service', 'Weekly reports', 'Team & kitchen']) expect(w, g).not.toContain(g);
  });
  it('a GM in a real group gets the day, the reports and every part of the restaurant even when the demo picker says accountant', async () => {
    const w = await sidebar('gm', { demoRole: 'accountant' });
    for (const g of ['Today', 'Service', 'Data', 'Weekly reports', 'Tables & delivery', 'Team & kitchen', 'Menu & food cost']) expect(w, g).toContain(g);
    expect(w).not.toContain('Savings & books');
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
    for (const g of ['Today', 'Service', 'Data', 'Weekly reports', 'Tables & delivery', 'Team & kitchen', 'Menu & food cost', 'Savings & books', 'How We Work', 'Settings']) expect(w, g).toContain(g);
  });
  it('lists a page\'s tabs under that page, only the ones this role may open', async () => {
    expect(await sidebar('owner')).toMatch(/Scoreboard How each location is doing Locations Day by day Over time/);
    expect(await sidebar('owner')).toMatch(/Proof Savings that passed their test Proven savings Tests running Month-end books Get the month ready Monthly close Billing/);
    expect(await sidebar('owner', { page: 'sources' })).toMatch(/Data Add sales, connect your POS Add today Connections/);
    expect(await sidebar('gm', { page: 'sources' })).toMatch(/Data Add sales, connect your POS Add today Connections/);
  });
  it('on a phone, lists every page this role may open at once, under its section, with nothing to open', async () => {
    const owner = await sidebar('owner', { drawer: true });
    for (const line of [/Tables & delivery Tables Sales channels/, /Team & kitchen Labor Staff Kitchen speed Giveaways/, /Menu & food cost Menu prices Supplier prices Food & drink used/, /How We Work Get help Settings/]) expect(owner).toMatch(line);
    const books = await sidebar('accountant', { drawer: true });
    expect(books).toMatch(/Savings & books Proof Month-end books/);
    expect(books).not.toContain('Team & kitchen');
  });
});

describe('a link to one day on Day by day', () => {
  it('opens that day; anything that is not a date is left out', () => {
    expect(pathFor('daily', { date: '2026-10-24' })).toBe('/daily#2026-10-24');
    expect(pathFor('daily', { date: 'soon' })).toBe('/daily?date=soon');
    expect(pathFor('daily')).toBe('/daily');
  });
});
