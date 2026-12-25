// The front door. A visitor with no sign-in cookie never gets a page of the
// platform: the server sends them to the sign-in screen before anything is
// drawn. Pure, so the rule is tested without a server (tests/gate.test.js).
//
// This is only the door. Every API route still checks the session itself
// (server/session.ts viewerFor), so a made-up cookie gets a page shell with no
// data and is then sent to sign in by the first request.

/**
 * Pages anyone may open without being signed in, drawn without the app shell: sign-in itself, an outside
 * accountant’s one-time statement link, the public scorecard, the public front page (welcome) and the free
 * report from a Toast export (report). The shell and the root layout read the same list.
 */
export const PUBLIC_PAGES = Object.freeze(['login', 'join', 'reset-password', 'attest', 'scorecard', 'welcome', 'report']);
const OPEN = new RegExp(`^/(${PUBLIC_PAGES.join('|')})(/|$)`);
/** Is this path one of the public pages (no app shell, no sign-in)? */
export const isPublicPath = (pathname) => OPEN.test(String(pathname || ''));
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
