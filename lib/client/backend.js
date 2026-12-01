// Whether a failed first load means "there is no backend here" (the
// browser-only demo) or "the backend is there and something went wrong".
//
// Only the first may fall back to the sample in the browser. An outage, a
// server error or a dropped connection for a signed-in group must never be
// answered with the sample's numbers: the shell shows that the data could not
// be loaded instead (components/engine.js hydrate, components/shell.jsx).

/**
 * @param {{ status?: number, code?: string } | null | undefined} err what the request to /api/state failed with
 * @returns {boolean} true only for a host with no API at all (404) or a server that says no database is connected
 */
export function noBackend(err) {
  if (!err) return false;
  if (err.status === 404) return true;
  // server/session.ts errorResponse: NoDatabaseError is 503 with code 'unavailable'. A bare 503 from the host is an outage.
  return err.status === 503 && err.code === 'unavailable';
}

/**
 * A screen whose last refresh failed is showing numbers from an earlier time.
 * Nothing may be approved from it: the person would be agreeing to figures
 * that may have moved. Returns what to tell them, or null when the screen is
 * current.
 *
 * @param {{ failedAt?: number | null, syncedAt?: number | null } | null | undefined} refresh the engine's refresh state
 * @returns {string | null}
 */
export function staleRefusal(refresh) {
  if (!refresh?.failedAt) return null;
  const at = refresh.syncedAt ? new Date(refresh.syncedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : null;
  return `${at ? `These numbers are from ${at}` : 'These numbers are out of date'} and the last refresh failed. Nothing was approved. Reloading now: check the numbers, then approve again.`;
}
