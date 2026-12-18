'use client';

/* The five states every page draws the same way (audit, 2026-12-05):
 *
 *   loading  <Waiting what="…">       still arriving: never drawn as an empty list or a zero
 *   empty    <Empty title next>        nothing here yet, and the one thing to do about it
 *   error    <Failed what onRetry>     a read or a save that failed: which one, and Try again
 *   held     <Held reason>             an action paused because what it rests on is out of date
 *   denied   <Denied page>             a page this role may not open (lib/pages.js PAGE_ACCESS)
 *
 * and the hooks behind them:
 *
 *   useRole() / useCan(permission)     the role in view: the signed-in person's, else the demo's "view as"
 *   useLoad(load, deps)                one read with loading, error, retry, and late answers dropped
 *   useSave()                          one write with busy, error and retry; the caller keeps its draft
 *   useHold(what)                      why an action must wait right now (still loading, last refresh failed)
 *
 * The shell wraps every page in <PageGuard> (components/screen.jsx): the denial, the first load, a bar while
 * the last refresh failed, read-only for a role that may not change the room, and recovery from a page that
 * failed to draw. Pages use the pieces for their own reads, saves and actions. */

import * as React from 'react';

import { can } from '../../lib/auth/roles.js';
import { groupFetch } from '../../lib/client/backend.js';
import { CV_PAGES, canOpen, pageAccess } from '../../lib/pages.js';
import { engine, useEngine, useSaveState } from '../engine';
import { Button } from '../kit';
import { CV_D, CvCtx } from './core';
import { onOwnData } from '../../lib/data/own.js';

/* ------------------------------------------------------------------ who is looking */

/**
 * The role whose rules apply on screen. Signed in, it is the person's own role in the group in view (the server
 * checks the same one). In the browser-only demo it is the "view as" role the demo tools pick. Null while the
 * first load is still out.
 */
export function useRole() {
  const eng = useEngine();
  const cv = React.useContext(CvCtx);
  if (eng.mode === 'server') return eng.viewer?.role ?? null;
  if (eng.mode === 'pending') return null;
  return cv?.role || 'owner';
}

/** May the role in view do this? The browser-only demo answers for its "view as" role. */
export function useCan(permission) {
  const role = useRole();
  return role != null && can(role, permission);
}

/* ------------------------------------------------------------------ reads and writes */

const DAY = 86_400_000;
const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();

/** When something was last current, in words: "3:10 pm", "yesterday at 3:10 pm", "Dec 2". */
export function ageWords(ms, now = Date.now()) {
  if (!ms) return null;
  const d = new Date(ms);
  if (now - ms < DAY && new Date(now).getDate() === d.getDate()) return clock(ms);
  if (now - ms < 2 * DAY) return `yesterday at ${clock(ms)}`;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** "just now", "4 min ago", "2 h ago": a time said without a clock, for the sample. */
export function agoWords(ms, now = Date.now()) {
  if (!ms) return null;
  const m = Math.round((now - ms) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
}

/**
 * GET a page's JSON through groupFetch (it names the group in view, so a late answer for another group is dropped).
 * Throws an Error with the server's own words, `status` and `code` when the answer is not ok.
 * @param {string} path
 * @param {RequestInit & { headers?: Record<string, string> }} [init]
 */
export async function fetchJson(path, init = {}) {
  const res = await groupFetch(path, { credentials: 'same-origin', ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || (res.status >= 500 ? 'The server had a problem.' : `Request failed (${res.status}).`)), { status: res.status, code: body.code, reason: body.reason, body });
  return body;
}

/**
 * One read, with the four things a page needs to say about it.
 *   status   'loading' (nothing yet), 'ready', 'refreshing' (showing the last answer while a new one is out), 'error'
 *   data     the last answer that arrived (kept through a refresh and through a failed refresh)
 *   error    the failure's words, or null
 *   at       when `data` arrived (ms), for "as of"
 *   retry()  run it again
 * A late answer (the deps moved on, or the page closed) is dropped, never shown for the new selection.
 *
 * @template T
 * @param {(() => Promise<T>) | null} load null: nothing to read (the page shows its own data)
 * @param {unknown[]} deps
 */
export function useLoad(load, deps) {
  const [st, setSt] = React.useState(() => ({ status: load ? 'loading' : 'ready', data: /** @type {T | undefined} */ (undefined), error: /** @type {string | null} */ (null), at: /** @type {number | null} */ (null) }));
  const seq = React.useRef(0);
  const [nonce, setNonce] = React.useState(0);
  React.useEffect(() => {
    if (!load) { setSt((s) => ({ ...s, status: 'ready', error: null })); return undefined; }
    const mine = ++seq.current;
    let alive = true;
    // A new selection: what was on screen is not its answer, so it reads as loading, not as the old data.
    setSt((s) => ({ ...s, status: s.data !== undefined && nonce > 0 ? 'refreshing' : 'loading', error: null, ...(nonce > 0 ? {} : { data: undefined, at: null }) }));
    Promise.resolve().then(load).then(
      (data) => { if (alive && mine === seq.current) setSt({ status: 'ready', data, error: null, at: Date.now() }); },
      (err) => { if (alive && mine === seq.current) setSt((s) => ({ ...s, status: 'error', error: err?.message || 'No connection.' })); },
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);
  const retry = React.useCallback(() => setNonce((n) => n + 1), []);
  return { ...st, loading: st.status === 'loading', refreshing: st.status === 'refreshing', failed: st.status === 'error', retry };
}

/**
 * One write that can fail. `run(fn)` resolves to { ok, value } or { ok: false, error }; while it is out `busy`
 * is true; after a failure `error` holds the words and `retry()` sends the same thing again. It never clears
 * what the person typed: the caller keeps its draft until `ok`.
 */
export function useSave() {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(/** @type {string | null} */ (null));
  const last = React.useRef(/** @type {null | (() => Promise<unknown>)} */ (null));
  const run = React.useCallback(async (fn) => {
    last.current = fn;
    setBusy(true);
    setError(null);
    try {
      const value = await fn();
      if (value && typeof value === 'object' && value.ok === false) { setError(value.error || 'Not saved.'); return { ok: false, error: value.error || 'Not saved.' }; }
      return { ok: true, value };
    } catch (err) {
      const msg = err?.message || 'No connection.';
      setError(msg);
      return { ok: false, error: msg };
    } finally {
      setBusy(false);
    }
  }, []);
  const retry = React.useCallback(() => (last.current ? run(last.current) : Promise.resolve({ ok: false, error: 'Nothing to send.' })), [run]);
  const clear = React.useCallback(() => setError(null), []);
  return { busy, error, run, retry, clear };
}

/**
 * Why an action that rests on the numbers in view must wait, or null when it may go ahead. The same rule the
 * engine applies when the action is sent (lib/client/backend.js staleRefusal), said before the person presses:
 *  - the first load is still out
 *  - the last refresh failed, so the numbers may have moved
 *  - the browser is offline
 *  - `extra`: the page's own reason (its evidence is stale, superseded or still loading)
 * @param {string | null | false | undefined} [extra]
 */
export function useHold(extra) {
  const eng = useEngine();
  const online = useOnline();
  if (eng.mode === 'pending') return 'Still loading the latest numbers.';
  if (eng.refresh?.failedAt) return `${eng.refresh.syncedAt ? `These numbers are from ${clock(eng.refresh.syncedAt)}` : 'These numbers are out of date'} and the last refresh failed. Refresh before you act on them.`;
  if (!online) return 'You’re offline. Reconnect before you act, so nothing is decided on old numbers.';
  return extra || null;
}

/**
 * Why an action that rests on some feeds must wait because one of them stopped coming in (lib/data/model.js
 * feedsFor: state 'stale'), or null. Same wording as a held finding (lib/data/findings.js heldReason). Feeds
 * that are partial or not connected are gaps the page already names, not evidence gone out of date.
 * @param {string[]} names feed names, e.g. ['Toast', 'Invoices']
 * @param {{ feeds?: { name: string, state: string, last?: string }[] }} [d] the derived room (CV_D by default)
 */
export function feedHold(names, d = CV_D) {
  const f = (d?.feeds || []).find((x) => names.includes(x.name) && x.state === 'stale');
  return f ? `Needs current ${f.name === 'Toast' || f.name === '7shifts' ? f.name : f.name.toLowerCase()} (last ${f.last}). Bring it up to date on Data first, so this rests on today’s numbers.` : null;
}

function useOnline() {
  const [on, setOn] = React.useState(true);
  React.useEffect(() => {
    if (typeof navigator === 'undefined') return undefined;
    const set = () => setOn(navigator.onLine !== false);
    set();
    window.addEventListener('online', set);
    window.addEventListener('offline', set);
    return () => { window.removeEventListener('online', set); window.removeEventListener('offline', set); };
  }, []);
  return on;
}

/* ------------------------------------------------------------------ the pieces */

/**
 * Still arriving. Says what is loading, so a pending list never reads as an empty one and a pending total never
 * reads as $0. `lines`: how many skeleton lines stand in for it (0 for a one-line note).
 */
export function Waiting({ what, lines = 3, inline = false }) {
  if (inline) return <span className="cv-wait-inline" role="status" aria-live="polite">Loading {what}…</span>;
  return (
    <div className="cv-wait" role="status" aria-live="polite" aria-busy="true">
      <span className="cv-wait-say">Loading {what}…</span>
      {Array.from({ length: lines }, (_, i) => <span key={i} className="cv-skel cv-skel-line" style={{ width: `${92 - i * 14}%` }} aria-hidden="true" />)}
    </div>
  );
}

/**
 * Nothing here yet: what that means, and the one thing that fills it. `action` is { label, onClick } (one
 * button, never more) or a node.
 */
export function Empty({ title, children, action, tone }) {
  return (
    <div className="cv-empty cv-empty-state" data-tone={tone || undefined}>
      <span className="cv-h4">{title}</span>
      {children && <span className="cv-small cv-muted" style={{ maxWidth: 560 }}>{children}</span>}
      {action && (React.isValidElement(action) ? action : <Button variant="secondary" onClick={action.onClick}>{action.label}</Button>)}
    </div>
  );
}

/**
 * A read or a save that failed. Names what failed, says what is still true (`kept`: what is on screen is the
 * last good answer, or the person's draft is kept), and offers Try again. Never drawn as a clean result.
 */
export function Failed({ what, error, onRetry, kept, save = false, busy = false, children }) {
  return (
    <div className="cv-failed" role="alert">
      <span className="cv-failed-say"><b>{save ? `Couldn’t save ${what}.` : `Couldn’t load ${what}.`}</b>{error ? ` ${error.replace(/\.?$/, '.')}` : ''}{kept ? ` ${kept}` : ''}</span>
      {children}
      {onRetry && <Button size="sm" variant="secondary" disabled={busy} onClick={onRetry}>{busy ? 'Trying…' : 'Try again'}</Button>}
    </div>
  );
}

/** An action paused: why, in one sentence. Draw it beside the control it holds, and disable that control. */
export function Held({ reason, children }) {
  if (!reason) return null;
  return <p className="cv-held" role="note"><b>On hold.</b> {reason}{children ? <> {children}</> : null}</p>;
}

/**
 * The last refresh failed, for a page that otherwise draws its last good numbers as if current: says so with the
 * time and a Try again. Pages keep acting through useHold, which refuses a decision while this shows.
 */
export function RefreshHeld() {
  const eng = useEngine();
  const reason = useHold();
  const [busy, setBusy] = React.useState(false);
  if (eng.mode !== 'server' || !eng.refresh?.failedAt) return null;
  const retry = () => { setBusy(true); void Promise.resolve(engine.hydrate()).finally(() => setBusy(false)); };
  return <Held reason={reason}><Button size="sm" variant="secondary" disabled={busy} onClick={retry}>{busy ? 'Trying…' : 'Try again'}</Button></Held>;
}

/** When the figures in view were current: "Figures as of 3:10 pm". Plain text beside a total or a recommendation. */
export function AsOf({ at, label = 'As of', children }) {
  // The sample runs on its own clock (7:15 pm, Oct 27): a real fetch time ("11:10 pm") would contradict it, so the
  // sample says how long ago instead (teardown P0-08).
  const sample = !!CV_D?.room && !onOwnData(CV_D.room);
  const w = typeof at === 'number' ? (sample ? agoWords(at) : ageWords(at)) : at;
  if (!w && !children) return null;
  return <span className="cv-asof">{label} {w}{children ? <> · {children}</> : null}</span>;
}

/* ------------------------------------------------------------------ the shared lists and saves */

const LIST_WORDS = { tasks: 'the work list', windows: 'the tests' };
const LIST_RETRY = { tasks: () => engine.refreshTasks(), windows: () => engine.refreshWindows() };

/**
 * The state of a list the engine loads after the first load (tasks, test windows), for a page that reads it:
 * `{ loading, failed, error, ready, retry }`. Loading and failed are never "nothing to do".
 * @param {'tasks' | 'windows'} name
 */
export function useList(name) {
  const eng = useEngine();
  const st = eng.mode === 'server' ? eng.lists?.[name] || 'idle' : eng.mode === 'pending' ? 'loading' : 'ready';
  return { loading: st === 'loading' || st === 'idle', refreshing: st === 'refreshing', failed: st === 'error', ready: st === 'ready' || st === 'refreshing', error: eng.listErrors?.[name] || null, at: eng.listAt?.[name] ?? null, retry: LIST_RETRY[name] };
}

/** Loading or failed for one of the engine's lists, drawn the same way everywhere. Null when the list is in. */
export function ListState({ name, what, lines = 2 }) {
  const l = useList(name);
  const [busy, setBusy] = React.useState(false);
  if (l.loading) return <Waiting what={what || LIST_WORDS[name]} lines={lines} />;
  if (!l.failed) return null;
  const retry = () => { setBusy(true); void Promise.resolve(l.retry()).finally(() => setBusy(false)); };
  return <Failed what={what || LIST_WORDS[name]} error={l.error} kept="Anything already on screen is from the last good load." onRetry={retry} busy={busy} />;
}

/**
 * A saved decision (useSaved) on its way or failed: "Saving…", or which change failed with Try again. A 409 means a
 * colleague saved a newer version and the person's own change is not sent over it. This is the one place a refused
 * save is said on a page (the stale-save rule, engine.act): when the reply carried their version it is already on
 * screen (`theirs`), so the person checks it and makes the change again; when it did not, they reload to see it.
 * `room`: the row's own room when it is not the one in view; `onReload`: the page's own read, for a row the page loads.
 */
export function SaveState({ k, what, group = false, person = false, room = null, onReload }) {
  const st = useSaveState(k, { group, person, room });
  if (st.saving) return <span className="cv-wait-inline" role="status" aria-live="polite">Saving…</span>;
  if (!st.error) return null;
  /* A task or a meeting action someone else changed first (engine.refuse): the server's own sentence. Nothing was
     merged and it is never sent again: their version is showing, or one tap reads it. */
  if (st.says) {
    return (
      <Failed what={what} save error={st.error} kept={st.theirs ? 'Their version is showing now.' : undefined}>
        {st.theirs ? <Button size="sm" variant="secondary" onClick={st.dismiss}>OK</Button>
          : <Button size="sm" variant="secondary" onClick={() => { st.dismiss(); if (onReload) onReload(); else void engine.hydrate(); }}>Reload</Button>}
      </Failed>
    );
  }
  if (st.status === 409 && st.theirs) {
    return (
      <Failed what={what} save error="Someone else changed it while you had it open" kept="Your change wasn’t saved over theirs. Their version is showing now: check it, then make your change again.">
        <Button size="sm" variant="secondary" onClick={st.dismiss}>OK</Button>
      </Failed>
    );
  }
  if (st.status === 409) {
    return (
      <Failed what={what} save error="Someone else changed it after you opened this page" kept="Your change wasn’t saved over theirs. Reload to see the newest version, then make your change again.">
        <Button size="sm" variant="secondary" onClick={() => { st.dismiss(); void engine.hydrate(); }}>Reload</Button>
      </Failed>
    );
  }
  return <Failed what={what} save error={st.error} kept="What’s on screen is the last saved version." onRetry={st.retry} />;
}

/**
 * Put an approved change or a piece of work on Today (engine.createTask), with the failure kept on the page:
 * `{ add(approvalId, a, roomId?), busy, error, retry(), clear() }`. `add` resolves to the task, or null when it was
 * refused (the screen's refresh failed, the server said no, no connection); the words are in `error` and the
 * person can send it again with `retry()`. Nothing the person chose is lost on a failure.
 */
export function useTaskAdd() {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(/** @type {string | null} */ (null));
  const last = React.useRef(/** @type {null | [string, any, string | undefined]} */ (null));
  const add = React.useCallback(async (approvalId, a, roomId) => {
    last.current = [approvalId, a, roomId];
    setBusy(true);
    setError(null);
    let why = null;
    const t = await engine.createTask(approvalId, { ...a, onError: (m) => { why = m; } }, roomId);
    setBusy(false);
    if (!t) setError(why || 'It wasn’t saved.');
    return t;
  }, []);
  const retry = React.useCallback(() => (last.current ? add(...last.current) : Promise.resolve(null)), [add]);
  const clear = React.useCallback(() => setError(null), []);
  return { add, busy, error, retry, clear };
}

/**
 * A task that failed to reach Today: which one, why, and Try again. `onRetry`: when adding the task is one step of
 * a larger action (starting a trial), Try again runs the whole action, not only the task.
 */
export function TaskFailed({ t, what = 'it to Today', onRetry }) {
  if (!t?.error) return null;
  return <Failed what={what} save error={t.error} kept="Nothing was added, so nothing is lost: try again when you’re ready." onRetry={onRetry || t.retry} busy={t.busy} />;
}

/* ------------------------------------------------------------------ the shell's guard */

const NEED_WORDS = {
  'staff.names': 'owners, admins, regional managers and GMs',
  'books.view': 'owners, admins and accountants',
  'group.own': 'the group’s owner',
  'group.manage': 'owners and admins',
  'policy.write': 'owners, admins, regional managers and GMs',
  'room.write': 'the people who run the restaurant',
};

/** This page is not for this role: a plain denial and the way back, never the page with its numbers. */
export function Denied({ page }) {
  const cv = React.useContext(CvCtx);
  const need = pageAccess(page);
  const title = CV_PAGES[page]?.title || 'This page';
  return (
    <div className="cv-page" style={{ padding: 32 }}>
      <div className="cv-empty cv-empty-state" role="alert" data-denied={page}>
        <span className="cv-h4">{title} isn’t part of your role</span>
        <span className="cv-small cv-muted" style={{ maxWidth: 520 }}>It is for {NEED_WORDS[need] || 'other roles in your group'}. Nothing on it was loaded for you. If you need it, ask your group’s owner to change your role on Team.</span>
        <Button variant="secondary" onClick={() => cv?.go?.('today')}>Go to Today</Button>
      </div>
    </div>
  );
}

/** A role that may look but not change the room (the accountant): said once, at the top, so a disabled control is not a mystery. */
function ReadOnlyNote() {
  return <p className="cv-held" role="note" data-readonly="true"><b>View only.</b> Your role keeps the books, so changes here are made by the people who run the restaurant.</p>;
}

/** The last refresh failed: what is on screen is from earlier. Approvals and starts are held until it refreshes (engine.act). */
function StaleBar() {
  const eng = useEngine();
  const [busy, setBusy] = React.useState(false);
  if (!eng.refresh?.failedAt) return null;
  const retry = () => { setBusy(true); void engine.hydrate().finally(() => setBusy(false)); };
  return (
    <div className="cv-failed cv-stalebar" role="status">
      <span className="cv-failed-say"><b>Couldn’t refresh at {clock(eng.refresh.failedAt)}.</b> {eng.refresh.syncedAt ? `Showing what was current at ${clock(eng.refresh.syncedAt)}.` : 'Showing the last saved view.'} Approvals and new tests wait until it refreshes.</span>
      <Button size="sm" variant="secondary" disabled={busy} onClick={retry}>{busy ? 'Trying…' : 'Try again'}</Button>
    </div>
  );
}

/** A page that failed to draw: say so, keep the rest of the app, and let the person try again or go elsewhere. */
export class PageBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) { console.error('Coversight: a page failed to draw', error); }
  componentDidUpdate(prev) { if (prev.page !== this.props.page && this.state.error) this.setState({ error: null }); }
  render() {
    if (!this.state.error) return this.props.children;
    const title = CV_PAGES[this.props.page]?.title || (this.props.page === 'build' ? 'The build plan' : 'This page');
    return (
      <div className="cv-page" style={{ padding: 32 }}>
        <div className="cv-failed" role="alert" data-crashed={this.props.page}>
          <span className="cv-failed-say"><b>Couldn’t show {title}.</b> Something on it failed to draw. Nothing was changed, and the rest of Coversight still works.</span>
          <Button size="sm" variant="secondary" onClick={() => this.setState({ error: null })}>Try again</Button>
        </div>
      </div>
    );
  }
}

/** Pages that draw their own refresh note (with their own live feed's age), so the shell's bar would repeat it. */
const OWN_REFRESH_NOTE = ['today'];
/** Settings and books pages: nothing on them changes a room, so the view-only note would mislead. */
const NOT_ROOM_PAGES = ['accountant', 'billing', 'ledger', 'packet', 'proof', 'windows', 'how', 'team', 'security', 'consultants', 'comparison', 'portfolio', 'build'];

/**
 * Around every page (components/screen.jsx): denial for a role that may not open it, the first load, the stale
 * bar, the view-only note, and recovery when the page fails to draw.
 */
export function PageGuard({ page, children }) {
  const eng = useEngine();
  const role = useRole();
  if (eng.mode === 'pending') return <div className="cv-page" style={{ padding: 32 }}><Waiting what={`${(CV_PAGES[page]?.title || 'this page').toLowerCase()}`} lines={4} /></div>;
  if (!canOpen(role, page)) return <Denied page={page} />;
  const readOnly = role != null && !can(role, 'room.write') && !NOT_ROOM_PAGES.includes(page);
  return (
    <PageBoundary page={page}>
      {(!OWN_REFRESH_NOTE.includes(page) || readOnly) && (
        <div className="cv-guardnotes">
          {!OWN_REFRESH_NOTE.includes(page) && <StaleBar />}
          {readOnly && <ReadOnlyNote />}
        </div>
      )}
      {children}
    </PageBoundary>
  );
}
