// The front door. A visitor with no sign-in cookie never gets a page of the
// platform: the server sends them to the sign-in screen before anything is
// drawn. Pure, so the rule is tested without a server (tests/gate.test.js).
//
// This is only the door. Every API route still checks the session itself
// (server/session.ts viewerFor), so a made-up cookie gets a page shell with no
// data and is then sent to sign in by the first request. A page that needs a
// permission (lib/pages.js PAGE_ACCESS) is also refused at the door to a role
// without it (`refusedAtDoor`; the role is read by server/door.ts).

import { canOpen, pageAccess } from '../pages.js';

/** Pages anyone may open without being signed in: sign-in itself, an outside accountant’s one-time statement link, and the public scorecard. */
const OPEN = /^\/(login|join|reset-password|attest|scorecard)(\/|$)/;
/** Never pages: the API (it answers for itself), Next's own files, and files with an extension. */
const NOT_A_PAGE = /^\/(api|_next)(\/|$)|\.[a-z0-9]+$/i;

/**
 * @param {{ pathname: string, search?: string, signedIn: boolean, hasDatabase: boolean }} r
 * @returns {string | null} where to send the visitor, or null to let the request through
 */
export function doorFor(r) {
  // With no database there are no accounts: the browser-only demo stays open.
  if (!r.hasDatabase || r.signedIn) return null;
  if (NOT_A_PAGE.test(r.pathname) || OPEN.test(r.pathname)) return null;
  const back = r.pathname === '/' ? '' : `?next=${encodeURIComponent(r.pathname + (r.search || ''))}`;
  return `/login/${back}`;
}

/**
 * The page a path opens when that page needs a permission (lib/pages.js PAGE_ACCESS), else null: only these
 * pages make the door look up the person's role, so every other page is served as fast as before.
 */
export function guardedPage(pathname) {
  if (NOT_A_PAGE.test(pathname) || OPEN.test(pathname)) return null;
  const first = (pathname || '/').split('/').filter(Boolean)[0];
  return first && pageAccess(first) ? first : null;
}

/** True when this role may not open the page at this path: the door answers 403 and the shell says why. */
export function refusedAtDoor(pathname, role) {
  const page = guardedPage(pathname);
  return !!page && role != null && !canOpen(role, page);
}
