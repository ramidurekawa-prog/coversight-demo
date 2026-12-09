// The API's cross-site check (lib/auth/origin.js, run by proxy.ts): a request
// that changes something must come from a page of this site.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { crossSite } from '../lib/auth/origin.js';

const req = (o) => ({ method: 'POST', pathname: '/api/actions', host: 'coversight.app', origin: 'https://coversight.app', fetchSite: 'same-origin', ...o });

describe('cross-site requests to the API', () => {
  it('lets the app’s own pages through', () => {
    expect(crossSite(req({}))).toBe(null);
    expect(crossSite(req({ host: 'Coversight.app' }))).toBe(null);
    expect(crossSite(req({ host: 'localhost:3000', origin: 'http://localhost:3000' }))).toBe(null);
  });

  it('refuses a change another site starts', () => {
    expect(crossSite(req({ origin: 'https://evil.example', fetchSite: 'cross-site' }))).toBe('cross-site');
    expect(crossSite(req({ origin: 'https://evil.example', fetchSite: null }))).toBe('other origin');
    expect(crossSite(req({ origin: 'null', fetchSite: null }))).toBe('opaque origin');
    expect(crossSite(req({ origin: 'https://coversight.app.evil.example', fetchSite: null }))).toBe('other origin');
    expect(crossSite(req({ origin: 'not a url', fetchSite: null }))).toBe('bad origin');
    for (const method of ['PUT', 'PATCH', 'DELETE', 'post']) expect(crossSite(req({ method, origin: 'https://evil.example', fetchSite: 'cross-site' })), method).toBe('cross-site');
  });

  it('never checks reads, pages, or the routes that check for themselves', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) expect(crossSite(req({ method, fetchSite: 'cross-site' }))).toBe(null);
    expect(crossSite(req({ pathname: '/today/', fetchSite: 'cross-site' }))).toBe(null);
    // A company's SAML sign-in reply is posted from its identity provider; Better Auth checks its own origins.
    expect(crossSite(req({ pathname: '/api/auth/sso/saml2/sp/acs/okta', origin: 'https://idp.example', fetchSite: 'cross-site' }))).toBe(null);
    expect(crossSite(req({ pathname: '/api/scim/v2/Users', origin: null, fetchSite: null }))).toBe(null);
    expect(crossSite(req({ pathname: '/api/cron/sync', method: 'GET' }))).toBe(null);
  });

  it('lets a caller that is not a browser through to the route’s own sign-in check', () => {
    expect(crossSite(req({ origin: null, fetchSite: null }))).toBe(null);
  });

  it('runs before every API route', () => {
    const proxy = readFileSync('proxy.ts', 'utf8');
    expect(proxy).toMatch(/crossSite\(/);
    expect(proxy).toMatch(/matcher: \['\/api\/:path\*'/);
  });
});
