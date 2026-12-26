// Return destinations after sign-in. Pure: the server page and the browser use the same rule.

/** Where a standard sign-in lands when no allowed destination was given: Home, which sends a manager on to Today (components/shell.jsx). */
export const HOME_PATH = '/';

/**
 * A return destination after sign-in: only a path on this site (never another
 * origin, a protocol-relative URL, a backslash trick or an API route). Anything
 * else lands on Home. The page it names still checks access itself.
 */
/** @param {unknown} raw @returns {string} */
export function safeNext(raw) {
  if (typeof raw !== 'string' || raw.length > 512) return HOME_PATH;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || /[\u0000-\u001f]/.test(raw)) return HOME_PATH;
  let u;
  try { u = new URL(raw, 'http://cv.local'); } catch { return HOME_PATH; }
  if (u.origin !== 'http://cv.local' || u.pathname.startsWith('/api/')) return HOME_PATH;
  if (u.pathname === '/' || /^\/(login|reset-password)(\/|$)/.test(u.pathname)) return HOME_PATH;
  return u.pathname + u.search + u.hash;
}
