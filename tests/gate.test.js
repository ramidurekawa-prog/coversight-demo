import { describe, expect, test } from 'vitest';

import { doorFor, guardedPage, refusedAtDoor } from '../lib/auth/gate.js';
import { ROLES } from '../lib/auth/roles.js';
import { PAGE_ACCESS, canOpen } from '../lib/pages.js';
import { safeNext } from '../lib/auth/next.js';
import { SCREEN_PAGES, pathFor } from '../lib/pages.js';

const out = (pathname, search = '') => doorFor({ pathname, search, signedIn: false, hasDatabase: true });

describe('the front door', () => {
  test('no page of the platform is served to a visitor who is not signed in', () => {
    expect(out('/')).toBe('/login/');
    for (const p of SCREEN_PAGES) expect(out(pathFor(p)), p).toMatch(/^\/login\/\?next=/);
    expect(out('/packet/wc-close/')).toMatch(/^\/login\/\?next=/);
  });

  test('they come back to the page they asked for', () => {
    const to = out('/labour/', '?tab=plan');
    expect(safeNext(new URL(to, 'http://x').searchParams.get('next'))).toBe('/labour/?tab=plan');
  });

  test('the sign-in, invite and reset screens stay open, and so do files and the API', () => {
    for (const p of ['/login/', '/login', '/join/abc/', '/reset-password/', '/api/state', '/_next/static/x.js', '/brand-mark.webp', '/favicon.ico']) expect(out(p), p).toBeNull();
    // A page whose name only starts like an open one is not open.
    expect(out('/loginx/')).not.toBeNull();
  });

  test('a signed-in visitor goes through, and so does everyone when there is no database (the browser-only demo)', () => {
    expect(doorFor({ pathname: '/today/', signedIn: true, hasDatabase: true })).toBeNull();
    expect(doorFor({ pathname: '/today/', signedIn: false, hasDatabase: false })).toBeNull();
  });

  test('a page that needs a permission is refused at the door to a role without it, and only those pages look up the role', () => {
    for (const [page] of Object.entries(PAGE_ACCESS)) {
      expect(guardedPage(pathFor(page)), page).toBe(page);
      for (const role of ROLES) expect(refusedAtDoor(pathFor(page), role), `${role} ${page}`).toBe(!canOpen(role, page));
    }
    // The examples the role list names.
    expect(refusedAtDoor('/staff/', 'floor')).toBe(true);
    expect(refusedAtDoor('/staff/', 'accountant')).toBe(true);
    expect(refusedAtDoor('/staff/', 'gm')).toBe(false);
    expect(refusedAtDoor('/billing/', 'gm')).toBe(true);
    expect(refusedAtDoor('/billing/?tab=x', 'accountant')).toBe(false);
    expect(refusedAtDoor('/data/', 'admin')).toBe(true);
    expect(refusedAtDoor('/data/', 'owner')).toBe(false);
    // Open pages, the API, files and sign-in never look up a role.
    for (const p of ['/', '/today/', '/service/', '/api/staff', '/login/', '/staff.png', '/_next/static/staff.js']) expect(guardedPage(p), p).toBeNull();
    // No role known (no group yet, or the lookup failed): the door lets it through and the shell and routes decide.
    expect(refusedAtDoor('/staff/', null)).toBe(false);
    // A role the list does not know is refused every guarded page.
    expect(refusedAtDoor('/staff/', 'chef')).toBe(true);
  });
});

