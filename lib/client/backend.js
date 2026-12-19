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
export const HELD_WHEN_STALE = Object.freeze({
  approvals: 'approve', billing: 'approve', autonomy: 'save', pricing: 'save', fences: 'save',
  // Commitments made on the numbers in view (page audit, 2026-12-05): the week's plan, the meeting's decisions and
  // its send, a price roll-out or deal, a kitchen trial, a staffing move, a supplier credit, a labor move, an
  // alternating-day test. Each would be agreeing to figures that may have moved, or overwriting a colleague's newer
  // version with this screen's old one.
  plan: 'save', meeting: 'save', 'menu.rollout': 'approve', 'menu.deals': 'approve', 'kitchen.trials': 'test',
  'staffing.adjust': 'approve', 'receiving.credits': 'save', 'labour.moves': 'approve', 'brain.switchback': 'test',
  // Approving next week's built schedule (lib/data/page/roster.js) agrees to the forecast in view.
  'labour.roster': 'approve',
});

/**
 * @param {string} key a saved-decision key
 * @returns {'approve' | 'save' | 'test' | null} how to word the refusal, or null when the key is not held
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

/* ------------------------------------------------------------------ one fetch for every page */

/** The header of a reply that hands back saved keys (server/actions.ts HANDED_HEADER). */
export const HANDED_HEADER = 'x-cv-handed';
let hand = () => {};
/**
 * The engine says where saved keys handed back by a reply go (components/engine.js `take`, once, when it loads):
 * the one place that puts a saved value and its version in the tab's state, whoever sent the request.
 * @param {(handed: { actions?: object, versions?: object, at?: object }) => void} put
 */
export function handsTo(put) { hand = typeof put === 'function' ? put : () => {}; }

let shown = () => null;
/**
 * The engine says which group this tab is showing (components/engine.js, once, when it loads): the
 * group's id after a load from the server, null before it and in the browser-only demo.
 * @param {() => string | null} read
 */
export function showsGroup(read) { shown = typeof read === 'function' ? read : () => null; }
/** @returns {string | null} the group this tab is showing, as the engine has it now */
export function shownGroup() { try { return shown() ?? null; } catch { return null; } }

/** A promise that never settles: the page is on its way somewhere else, and neither the caller's "saved" nor its roll-back may run. */
export const never = () => new Promise(() => {});

let leaving = null;
let changing = 0;
/**
 * Leave this page on purpose (after making, deleting, leaving or switching group). From here on a
 * "you are in another group" answer to some other request does not send the tab anywhere else.
 * @param {string} to
 */
export function leaveFor(to) {
  leaving = to;
  if (typeof window !== 'undefined') window.location.assign(to);
}
/**
 * Call before sending a request that moves this browser to another group (making one, deleting this
 * one). Until the function it returns is called, a `group_switched` answer to another request is
 * expected and navigates nowhere: this tab is about to go where the request's own answer sends it.
 * Call the returned function only if the request failed, and hand it to groupFetch with that request
 * (its third argument): if the request itself is refused because this tab was showing another group,
 * its change did not happen, and groupFetch gives the reload back.
 * @returns {() => void}
 */
export function changingGroup() {
  changing += 1;
  let open = true;
  return () => { if (open) { open = false; changing -= 1; } };
}
/**
 * The server said the browser is in another group now. Nothing was saved: start again from what the
 * browser shows, unless this tab is already on its way somewhere (leaveFor) or is itself changing
 * group (changingGroup), where a second navigation would replace the first.
 * @returns {boolean} whether this call started the reload
 */
export function groupSwitched() {
  if (leaving || changing > 0 || typeof window === 'undefined') return false;
  leaving = '/';
  window.location.assign('/');
  return true;
}

/**
 * `fetch` for anything a page sends to /api itself. It names the group this tab is showing, so the
 * server refuses the request (409 `group_switched`) when the browser has moved to another group, and
 * it handles that answer and a late one the way the engine does: the caller's promise never settles,
 * so nothing is applied, rolled back or called "saved" on the wrong group's screen. A reply that hands
 * back saved keys its request wrote is given to the engine first (handsTo). Otherwise it is
 * `fetch`: same arguments, same Response. Headers are passed as a plain object.
 * Not for `/api/orgs/switch`, whose job is to change group.
 *
 * `changing` is for the one request that is itself changing group (making one, deleting this one): the
 * function changingGroup() returned. While that request is out, "you are in another group" on other
 * requests is expected and reloads nothing. But when it is the answer to this request, the tab was
 * stale before it asked and no change was made: the hold is released and the tab reloads to '/', as
 * for any other request. Without that the caller would wait for ever with its button busy, and every
 * later refusal would wait with it.
 *
 * @param {string} path
 * @param {RequestInit & { headers?: Record<string, string> }} [init]
 * @param {(() => void) | null} [changing]
 * @returns {Promise<Response>}
 */
export async function groupFetch(path, init = {}, changing = null) {
  const sentFor = shownGroup();
  const res = await fetch(path, sentFor ? { ...init, headers: { ...(init.headers || {}), [GROUP_HEADER]: sentFor } } : init);
  if (lateResponse(sentFor, shownGroup())) return never();
  if (sentFor && res.status === 409) {
    const body = await res.clone().json().catch(() => null);
    if (body?.reason === 'group_switched') {
      if (typeof changing === 'function') changing();
      groupSwitched();
      return never();
    }
  }
  // A reply that hands back the saved keys its request wrote (server/actions.ts handing) says so in a header: they are
  // put in place before the caller reads the reply, so the caller's next save of one of them starts from them.
  if (res.ok && res.headers?.get?.(HANDED_HEADER)) {
    const body = await res.clone().json().catch(() => null);
    if (body?.handed) { try { hand(body.handed); } catch { /* the reply itself still goes to its caller */ } }
  }
  return res;
}
