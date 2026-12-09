// Sign-in is required to use Coversight: a visitor with no session cookie is
// sent to /login before any page of the platform is served (lib/auth/gate.js).
// A request to the API that would change something must come from a page of
// this site (lib/auth/origin.js): refused with 403 before any route runs.
import { getSessionCookie } from 'better-auth/cookies';
import { NextResponse, type NextRequest } from 'next/server';

import { doorFor } from './lib/auth/gate.js';
import { crossSite } from './lib/auth/origin.js';

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (pathname.startsWith('/api/')) {
    const why = crossSite({ method: req.method, pathname, host: req.headers.get('host') ?? req.headers.get('x-forwarded-host'), origin: req.headers.get('origin'), fetchSite: req.headers.get('sec-fetch-site') });
    return why ? Response.json({ error: 'This request didn’t come from Coversight, so nothing was changed.', code: 'forbidden', reason: 'cross_site' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } }) : NextResponse.next();
  }
  const to = doorFor({ pathname, search, signedIn: !!getSessionCookie(req), hasDatabase: !!process.env.DATABASE_URL });
  return to ? NextResponse.redirect(new URL(to, req.url)) : NextResponse.next();
}

export const config = { matcher: ['/api/:path*', '/((?!api/|_next/|.*\\.[a-zA-Z0-9]+$).*)'] };
