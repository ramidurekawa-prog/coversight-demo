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
