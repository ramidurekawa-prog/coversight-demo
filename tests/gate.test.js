import { describe, expect, test } from 'vitest';

import { doorFor } from '../lib/auth/gate.js';
import { safeNext } from '../lib/auth/next.js';
import { SCREEN_PAGES, pathFor } from '../lib/pages.js';

const out = (pathname, search = '') => doorFor({ pathname, search, signedIn: false, hasDatabase: true });

describe('the front door', () => {
  test('no page of the platform is served to a visitor who is not signed in', () => {
    // The bare address shows the front page, never the platform; a campaign tag on the link survives.
    expect(out('/')).toBe('/welcome/');
    expect(out('/', '?utm_source=x')).toBe('/welcome/?utm_source=x');
    for (const p of SCREEN_PAGES.filter((x) => pathFor(x) !== '/')) expect(out(pathFor(p)), p).toMatch(/^\/login\/\?next=/);
    expect(out('/packet/wc-close/')).toMatch(/^\/login\/\?next=/);
  });

  test('they come back to the page they asked for', () => {
    const to = out('/labour/', '?tab=plan');
    expect(safeNext(new URL(to, 'http://x').searchParams.get('next'))).toBe('/labour/?tab=plan');
  });

  test('the sign-in, invite and reset screens stay open, and so do files and the API', () => {
    for (const p of ['/login/', '/login', '/join/abc/', '/reset-password/', '/api/state', '/_next/static/x.js', '/brand-mark.webp', '/favicon.ico']) expect(out(p), p).toBeNull();
    // The public front page and the free report are open; nothing under them reaches the app.
    for (const p of ['/welcome/', '/welcome', '/pricing/', '/how-we-prove-it/', '/your-data/', '/visit/', '/report/', '/scorecard/']) expect(out(p), p).toBeNull();
    // A page whose name only starts like an open one is not open.
    expect(out('/reportx/')).not.toBeNull();
    expect(out('/loginx/')).not.toBeNull();
    expect(out('/pricing-lab/')).not.toBeNull();
  });

  test('a signed-in visitor goes through, and so does everyone when there is no database (the browser-only demo)', () => {
    expect(doorFor({ pathname: '/today/', signedIn: true, hasDatabase: true })).toBeNull();
    expect(doorFor({ pathname: '/today/', signedIn: false, hasDatabase: false })).toBeNull();
  });
});
