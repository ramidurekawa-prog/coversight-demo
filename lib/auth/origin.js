// Cross-site request check for the app's own API (CSRF). A browser sends the
// sign-in cookie with every request to this site, even one a page on another
// site starts; Better Auth's SameSite=Lax cookie already stops most of those,
// and this is the second lock: a request that changes something must come from
// a page of this same site. Pure, so the rule is tested without a server
// (tests/origin.test.js); proxy.ts runs it before any API route.
//
// Not checked: reads (GET, HEAD, OPTIONS); the sign-in library's own routes,
// which check the origin themselves and take a company's sign-in reply posted
// from its identity provider; provisioning (/api/scim), which a group's
// identity provider calls with its own secret and no cookie; and the cron
// jobs (a secret, GET). A caller that is not a browser sends neither Origin
// nor Sec-Fetch-Site and carries no cookie of a person's, so it is let through
// to the route's own sign-in check.

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
const OWN_CHECK = /^\/api\/(auth|scim|cron)(\/|$)/;

/**
 * @param {{ method: string, pathname: string, host: string | null, origin: string | null, fetchSite: string | null }} r
 * @returns {string | null} why it is refused, or null to let it through
 */
export function crossSite(r) {
  if (READS.has(r.method.toUpperCase()) || !r.pathname.startsWith('/api/') || OWN_CHECK.test(r.pathname)) return null;
  // The browser says outright that another site started this request.
  if (r.fetchSite === 'cross-site') return 'cross-site';
  if (r.origin != null) {
    if (r.origin === 'null') return 'opaque origin';
    let host;
    try { host = new URL(r.origin).host; } catch { return 'bad origin'; }
    if (!r.host || host.toLowerCase() !== r.host.toLowerCase()) return 'other origin';
  }
  return null;
}
