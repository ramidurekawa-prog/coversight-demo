// Sign-in is required to use Coversight: a visitor with no session cookie is
// sent to /login before any page of the platform is served (lib/auth/gate.js).
// A request to the API that would change something must come from a page of
// this site (lib/auth/origin.js): refused with 403 before any route runs.
import { getSessionCookie } from 'better-auth/cookies';
import { NextResponse, type NextRequest } from 'next/server';

import { doorFor, guardedPage, refusedAtDoor } from './lib/auth/gate.js';
import { crossSite } from './lib/auth/origin.js';

export async function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (pathname.startsWith('/api/')) {
    const why = crossSite({ method: req.method, pathname, host: req.headers.get('host') ?? req.headers.get('x-forwarded-host'), origin: req.headers.get('origin'), fetchSite: req.headers.get('sec-fetch-site') });
    return why ? Response.json({ error: 'This request didn’t come from Coversight, so nothing was changed.', code: 'forbidden', reason: 'cross_site' }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } }) : NextResponse.next();
  }
  const signedIn = !!getSessionCookie(req);
  const hasDatabase = !!process.env.DATABASE_URL;
  const to = doorFor({ pathname, search, signedIn, hasDatabase });
  if (to) return NextResponse.redirect(new URL(to, req.url));
  // A page that needs a permission is refused here to a role without it (lib/pages.js PAGE_ACCESS): served as 403,
  // and the shell draws its plain "not for your role" screen in place of the page (components/screens/states.jsx).
  if (signedIn && hasDatabase && guardedPage(pathname)) {
    const { roleAtDoor } = await import('./server/door');
    if (refusedAtDoor(pathname, await roleAtDoor(req.headers))) return NextResponse.rewrite(req.nextUrl, { status: 403 });
  }
  return NextResponse.next();
}

export const config = { matcher: ['/api/:path*', '/((?!api/|_next/|.*\\.[a-zA-Z0-9]+$).*)'] };
