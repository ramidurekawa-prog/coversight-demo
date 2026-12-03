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
 * @param {'approve' | 'save' | 'test'} [what] what the person tried: an approval (the default), a change to a rule, or starting a test
 * @returns {string | null}
 */
export function staleRefusal(refresh, what = 'approve') {
  if (!refresh?.failedAt) return null;
  const at = refresh.syncedAt ? new Date(refresh.syncedAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : null;
  const from = `${at ? `These numbers are from ${at}` : 'These numbers are out of date'} and the last refresh failed.`;
  const then = what === 'save' ? 'Nothing was saved. Reloading now: check the numbers, then make the change again.'
    : what === 'test' ? 'No test was started. Reloading now: check the numbers, then start it again.'
    : 'Nothing was approved. Reloading now: check the numbers, then approve again.';
  return `${from} ${then}`;
}

/**
 * The saved decisions (`useSaved` keys, server/actions.ts ACTION_KEYS) that
 * approve something or change a rule the numbers on screen were the reason
 * for. None of them may be written while the last refresh failed. Each says
 * how the refusal is worded. Notes, layouts and typed entries are not here:
 * they approve nothing, and holding them would lose typing during an outage.
 */
export const HELD_WHEN_STALE = Object.freeze({ approvals: 'approve', billing: 'approve', autonomy: 'save', pricing: 'save', fences: 'save' });

/**
 * @param {string} key a saved-decision key
 * @returns {'approve' | 'save' | null} how to word the refusal, or null when the key is not held
 */
export function heldWhenStale(key) {
  return Object.hasOwn(HELD_WHEN_STALE, key) ? HELD_WHEN_STALE[key] : null;
}

/** The header a tab sends to say which group it is showing. The server refuses the request (409, reason `group_switched`) when the browser has moved to another group. */
export const GROUP_HEADER = 'x-cv-group';

/**
 * A reply to a request sent while this tab showed one group, arriving after
 * it moved to another. It must be dropped: applying it, or rolling back from
 * it, would put one group's rows on another group's screen.
 *
 * @param {string | null | undefined} sentFor the group the tab showed when the request left
 * @param {string | null | undefined} now the group it shows as the reply arrives
 * @returns {boolean} true only when both are known and differ
 */
export function lateResponse(sentFor, now) {
  return !!sentFor && !!now && sentFor !== now;
}
