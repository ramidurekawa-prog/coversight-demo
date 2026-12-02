// Sign-in is required to use Coversight: a visitor with no session cookie is
// sent to /login before any page of the platform is served (lib/auth/gate.js).
import { getSessionCookie } from 'better-auth/cookies';
import { NextResponse, type NextRequest } from 'next/server';

import { doorFor } from './lib/auth/gate.js';

export function proxy(req: NextRequest) {
  const to = doorFor({ pathname: req.nextUrl.pathname, search: req.nextUrl.search, signedIn: !!getSessionCookie(req), hasDatabase: !!process.env.DATABASE_URL });
  return to ? NextResponse.redirect(new URL(to, req.url)) : NextResponse.next();
}

export const config = { matcher: ['/((?!api/|_next/|.*\\.[a-zA-Z0-9]+$).*)'] };
