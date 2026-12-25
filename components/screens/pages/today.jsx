'use client';

import { MissingDays } from '../freshness';
import * as React from 'react';

import { Button, Icon } from '../../kit';
import { engine, useEngine, useSaved } from '../../engine';
import {
  applyOp, assigneeLabel, cardState, DECLINE, DEFAULT_TZ, isActive, localDay, queueSummary, queueView, TEST_DAYS, todayCards, upNextOrder, worthOf,
} from '../../../lib/data/page/today';
import { sampleDecisionWhen } from '../../../lib/data/page/service-call';
import { areaOf, briefing, cardTrust, clockMinutes, results as resultsOf, servicePeriod, tonight } from '../../../lib/data/page/today-brief';
import { TasksPanel, tasksToShow } from '../tasks';
import { Claim, cvApproval, useCv, CV_D, CV_GROUP, CV_NOW } from '../core';
import { useDense } from '../dense-ui';
import { reportTodayView } from './today.badge';
import { useClock } from '../../clock';
import { onOwnData } from '../../../lib/data/own';
import { useCovercastState } from '../covercast';
import { Failed, Waiting, useList, useRole } from '../states';
import { RefreshNote, approveStaffing, useCanApprove, useCoveredCalls, useStaffingCards, useSticky } from '../staffing';
import { Yesterday } from './today.last';
import { applyScenario, useLayout } from './today.layout';
import {
  ActionCard, comingSoon, ComparePanel, CustomizePanel, dueFor, FeedsPanel, frameFor, handledOf, HandledPanel, Receipt, ResultsPanel,
  FontPicker, ScenarioBar, Status, ThemePicker, TilePanel, Tiles, tileData,
} from './today.parts';
import { Panel, ReviewPanel } from './today.review';
import { Editor } from './inputs-editor';
import { HandledAside, NeedsYou, Part } from '../handled';
import { handledBoard } from '../../../lib/ai/handled';
import { ActionPanel, ActionRow, ActionTabs, OwnerPicker } from './today.actions';
import as from './today.actions.module.css';
import { useTodayFont, useTodayTheme } from './today.themes';
import s from './today.module.css';
import { groupFetch } from '../../../lib/client/backend.js';
import { pnlNow } from '../../../lib/data/pnl-now.js';
import { can, pageVoice } from '../../../lib/auth/roles.js';

/* ================================================================ Today
 * The room's daily command center: how it's doing (briefing and quick
 * numbers), what needs attention and what to do about it (review panel),
 * what's coming up, what's being handled, and the money in its separate
 * states. Layout and order stay put; only the content changes.
 * What needs the manager now, in the order to do it. Cards and their rules
 * come from lib/data/page/today.js, shared with the server. Signed in, each
 * decision goes to /api/page/today, which checks it against the room's queue
 * for the day and merges it; approvals and prepared changes become guided
 * tasks (the same record Service and Meeting create), shown under "Approved
 * changes to make". With no server it's saved in this browser by the same rules. */

const STATE = {
  ready: null,
  needs_review: { tone: 'info', icon: 'ShieldCheck', label: 'Needs your approval' },
  blocked: { tone: 'warn', icon: 'Lock', label: 'Waiting on data' },
  approved: { tone: 'info', icon: 'Hourglass', label: 'Approved · waiting to be made' },
  prepared: { tone: 'info', icon: 'Hourglass', label: 'Steps ready · waiting to be made' },
  executed: { tone: 'info', icon: 'Hourglass', label: 'Made · waiting for the data to show it' },
  confirmed: { tone: 'good', icon: 'BadgeCheck', label: 'Confirmed by the data' },
  mismatch: { tone: 'warn', icon: 'MessageSquareWarning', label: 'Marked made, data doesn’t show it yet' },
  completed: { tone: 'good', icon: 'CircleCheck', label: 'Done' },
  declined: { tone: 'neutral', icon: 'CircleMinus', label: 'Not for us' },
  snoozed: { tone: 'info', icon: 'CalendarClock', label: 'Snoozed' },
  assigned: { tone: 'info', icon: 'UserCheck', label: 'Assigned' },
};
const remoteCache = new Map();

async function call(path, init) {
  const res = await groupFetch(path, { credentials: 'same-origin', headers: { 'content-type': 'application/json' }, ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

/** In this browser there's no "who": every decision is yours, at the time it was saved. */
function localHistory(view) {
  const out = [];
  for (const [id, at] of Object.entries(view.done)) out.push({ cardId: id, op: 'done', at, by: { you: true } });
  for (const [id, at] of Object.entries(view.refused)) out.push({ cardId: id, op: 'refuse', at, by: { you: true }, reason: view.meta?.[id]?.reason });
  for (const id of Object.keys(view.snoozed)) out.push({ cardId: id, op: 'snooze', at: null, by: { you: true } });
  for (const [id, a] of Object.entries(view.assigned || {})) {
    out.push({ cardId: id, op: 'assign', at: a.at, by: { you: true }, to: a.to, name: a.name });
    if (a.ack) out.push({ cardId: id, op: 'ack', at: a.ack.at, by: { you: true } });
  }
  return out;
}

/**
 * Tonight, live, for a room on its own data (signed in): asks the server every
 * five minutes while the page is open and visible; the server pulls Toast and
 * 7shifts at most that often and answers from what it stored. save() keeps a
 * manager's own count for while a feed is missing or down.
 */
function useLive(on) {
  const eng = useEngine();
  const server = eng.mode === 'server';
  const [data, setData] = React.useState(null);
  const room = CV_D.id;
  React.useEffect(() => {
    setData(null);
    if (!server || !on) return undefined;
    let live = true, timer = null;
    const tick = () => {
      if (document.visibilityState === 'visible') {
        call(`/api/page/today/live?room=${encodeURIComponent(room)}`).then((b) => { if (live) setData(b); }).catch(() => { /* keep the last answer; the tile says how old it is */ });
      }
      timer = setTimeout(tick, 5 * 60_000);
    };
    tick();
    const wake = () => { if (document.visibilityState === 'visible') { clearTimeout(timer); tick(); } };
    document.addEventListener('visibilitychange', wake);
    return () => { live = false; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); };
  }, [server, on, room]);
  const save = React.useCallback(async (entry) => {
    try {
      setData(await call('/api/page/today/live', { method: 'POST', body: JSON.stringify({ roomId: room, ...entry }) }));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `Not saved: ${err.message}` };
    }
  }, [room]);
  return { data, save };
}

function useQueue({ cards, today, own, tz }) {
  const eng = useEngine();
  const server = eng.mode === 'server';
  const key = `${eng.org?.id || 'local'}/${CV_D.id}`;
  const [saved, setSaved] = useSaved('queue', null);
  const [remote, setRemote] = React.useState(() => remoteCache.get(key) || null);
  const [busy, setBusy] = React.useState(null);
  const [offline, setOffline] = React.useState(/** @type {number|null} */ (null)); // when the last refresh failed
  const [syncedAt, setSyncedAt] = React.useState(() => remoteCache.get(key)?.syncedAt ?? null);
  const [retry, setRetry] = React.useState(0);
  const keep = React.useCallback((b) => { const at = Date.now(); remoteCache.set(key, { ...b, syncedAt: at }); setRemote(b); setSyncedAt(at); reportTodayView(CV_D.id, b.state); }, [key]);
  // Re-read when the room, or a task's status, changes (an approval on another screen updates the queue here).
  const taskSig = (eng.tasks || []).filter((t) => t.roomId === CV_D.id).map((t) => `${t.approvalId}:${t.status}`).join('|');

  React.useEffect(() => {
    if (!server) return undefined;
    let live = true;
    call(`/api/page/today?room=${encodeURIComponent(CV_D.id)}`).then((b) => { if (live) { keep(b); setOffline(null); } }).catch(() => { if (live) setOffline(Date.now()); /* the last answer (or the saved value from /api/state) still shows */ });
    return () => { live = false; };
  }, [server, key, keep, taskSig, retry]);

  const view = server && remote ? remote.state : queueView(saved, { today, own, tz, cards });
  const history = server && remote ? remote.history : localHistory(view);

  /** One decision. Resolves { ok, error? }. */
  const run = async (op, card, { reason, to, name, summary } = {}) => {
    let next;
    try {
      next = applyOp(view, { op, cardId: card?.id, reason, to, name }, { cards, today, own, tz });
    } catch (err) {
      return { ok: false, error: err.message };
    }
    if (!server) {
      setSaved(next, summary);
      return { ok: true };
    }
    const before = remote;
    setRemote({ ...(remote || { history: [] }), state: queueView(next, { today, own, tz, cards }) });
    setBusy(card?.id || 'reset');
    try {
      keep(await call('/api/page/today', { method: 'POST', body: JSON.stringify({ roomId: CV_D.id, op, cardId: card?.id, reason, to }) }));
      return { ok: true };
    } catch (err) {
      setRemote(before);
      return { ok: false, error: `Not saved: ${err.message}` };
    } finally {
      setBusy(null);
    }
  };
  const refresh = () => { setRetry((n) => n + 1); if (server) void engine.hydrate(); };
  // Signed in, the to-do comes from the server: until its first answer it is loading, never "caught up"; if that answer failed it says so.
  const pending = server && !remote && !offline;
  const unread = server && !remote && !!offline;
  return { view, history, run, busy, remote, offline, syncedAt, refresh, pending, unread, people: (server && remote?.people) || [] };
}

const clock = (at, tz) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz });
const shortDate = (at, tz) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: tz });
const whoLabel = (by) => (by?.you ? 'You' : by?.name || 'A guest');


/** The button's words: what it actually does. */
function actLabel(q, fix) {
  if (q.blocked && fix) return `First: ${fix.primary}`;
  if (q.staffing?.state === 'blocked') return q.primary;
  if (q.approval) return 'Review the change';
  if (q.task) return `Get the ${q.task.system} steps`;
  if (q.start) return 'Start the test';
  return q.primary;
}
/** In the review panel, the primary says the decision itself. */
const panelLabel = (q, fix, canApprove = true) => (q.staffing?.state === 'act' ? (canApprove ? 'Approve this change' : 'Ask the GM to approve') : q.approval && !q.blocked ? (canApprove ? 'Approve…' : 'Ask the GM to approve') : actLabel(q, fix));

/** Before acting on a card whose data is behind: what to check, in one sentence. */
function cautionFor(q, d, now) {
  const t = cardTrust(q, d, now);
  if (!t.delayed) return null;
  if (!(q.approval && t.before)) return `Check ${t.delayed.name} first: it last updated ${t.delayed.last}, so the hours here may be out of date.`;
  return `Verify first. "Scheduled" is the ${t.delayed.name} schedule as of ${t.delayed.last}; "forecast need" is what usual covers call for${t.before ? ` at ${t.before}` : ''}. Neither is who is actually on the floor. Check that before you approve.`;
}

const shortDay = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** What's been decided, folded into one line until asked for. */
function Decided({ cards, view, history, tz, busy, onUndo, onReset, own }) {
  const [open, setOpen] = React.useState(false);
  const titleOf = (id) => cards.find((c) => c.id === id)?.title
    || (id.startsWith('find:') && CV_D.candidates.find((c) => c.id === id.slice(5))?.title) || id;
  const last = (id, op) => [...history].reverse().find((h) => h.cardId === id && h.op === op);
  const rows = [
    ...cards.filter((c) => c.linked).map((c) => ({ id: c.id, state: cardState(c, view), note: 'Steps are under Changes to make', undo: false })),
    ...Object.keys(view.done).map((id) => ({ id, state: 'completed', note: `${whoLabel(last(id, 'done')?.by)}, ${clock(view.done[id], tz)}`, undo: true })),
    ...Object.keys(view.snoozed).map((id) => ({ id, state: 'snoozed', note: `Back ${view.snoozed[id] <= localDay(Date.now() + 864e5, tz) ? 'tomorrow' : shortDate(`${view.snoozed[id]}T12:00:00Z`, 'UTC')}`, undo: true })),
    ...Object.keys(view.refused).map((id) => {
      const m = view.meta?.[id] || {};
      const days = DECLINE[m.reason]?.days ?? 90;
      return { id, state: 'declined', note: `${m.reason ? DECLINE[m.reason].label : 'Not for us'} · back ${shortDate(Date.parse(view.refused[id]) + days * 864e5, tz)}`, undo: true };
    }),
  ];
  if (!rows.length) return null;
  const count = (st) => rows.filter((r) => st.includes(r.state)).length;
  const parts = [[count(['completed', 'approved', 'prepared', 'executed', 'confirmed', 'mismatch']), 'done'], [count(['snoozed']), 'snoozed'], [count(['declined']), 'not for us']].filter(([n]) => n);
  return (
    <section className={s.decided} aria-labelledby="decided-head">
      <button type="button" id="decided-head" className={s.decidedHead} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="CircleCheck" size={15} />
        <span>{parts.map(([n, l]) => `${n} ${l}`).join(' · ')}{own ? ' today' : ''}</span>
        <Icon name={open ? 'ChevronUp' : 'ChevronDown'} size={14} />
      </button>
      {open && (
        <>
          <ul className={s.decidedList}>
            {rows.map((r) => (
              <li key={`${r.state}-${r.id}`}>
                <span className={s.decidedTitle}>{titleOf(r.id)}</span>
                <span className={s.decidedNote}>{STATE[r.state].label} · {r.note}</span>
                {r.undo ? <button type="button" className={s.textBtn} disabled={busy === r.id} onClick={() => onUndo(r.id)}>Undo</button> : <span />}
              </li>
            ))}
          </ul>
          <button type="button" className={s.textBtn} disabled={!!busy} onClick={onReset}>{own ? 'Put today’s cards back' : 'Reset the demo'}</button>
        </>
      )}
    </section>
  );
}




function CvToday() {
  const cv = useCv();
  const eng = useEngine();
  const tools = !!cv.tools;
  const tz = CV_D.room.tz || DEFAULT_TZ;
  const today = localDay(Date.now(), tz, CV_D.room.dayStartsAt);
  /* The room's own data, from Toast or typed in: real clock, live reads, never the sample's evening. */
  const own = onOwnData(CV_D.room);
  const role = pageVoice(eng.viewer?.role) ?? (cv.role === 'gm' ? 'gm' : 'owner');
  const { layout, custom, save, restore } = useLayout(role);
  const [scenario, setScenario] = React.useState('live');
  const [dismissed, setDismissed] = useSaved('findings', {});
  const [review, setReview] = React.useState(null); // card id
  const [fixing, setFixing] = useSticky(`today-fix:${CV_D.id}`); // { kind, date, meal }: data the staffing call needs, entered right here
  const [resOpen, setResOpen] = React.useState(null); // 'confirmed' | 'checking' | 'could'
  const [tileOpen, setTileOpen] = React.useState(null);
  const [feedsOpen, setFeedsOpen] = React.useState(false);
  const [customizing, setCustomizing] = React.useState(false);
  const [said, setSaid] = React.useState('');
  const [receipt, setReceipt] = React.useState(null); // what just happened, and what's next
  const [handledOpen, setHandledOpen] = useSticky(`today-handled:${CV_D.id}`, false); // stays open while clock-ins are saved in it
  const [comparing, setComparing] = React.useState(false);
  const [tab, setTab] = useSticky(`today-tab:${CV_D.id}`, 'todo'); // To do | In progress | Results
  const [ownerFor, setOwnerFor] = React.useState(null); // the action whose "who and when" is open in its row
  const [action, setAction] = React.useState(null); // an action opened in place (one that is not one of today's cards)
  const [laterOpen, setLaterOpen] = React.useState(false);
  const [acting, setActing] = React.useState(null);
  const { theme, pick: pickTheme } = useTodayTheme(tools);
  const { font, pick: pickFont } = useTodayFont(tools);
  const dense = useDense();
  React.useEffect(() => { if (!tools) setScenario('live'); }, [tools]);

  const roomTasks = (eng.tasks || []).filter((t) => t.roomId === CV_D.id);
  const windows = (eng.windows || []).filter((w) => w.roomId === CV_D.id && (w.status === 'running' || w.status === 'waiting'));
  const staffing = useStaffingCards();
  const liveCards = todayCards(CV_D, { today, testing: windows.map((w) => w.lever), dismissed, tasks: roomTasks, staffing });
  const sc = applyScenario(scenario, CV_D, liveCards);
  const d = sc.d;
  const cards = sc.cards;
  const { view, history, run, busy, remote, offline, syncedAt, refresh, pending, unread, people } = useQueue({ cards, today, own, tz });
  const taskList = useList('tasks');
  const canApprove = useCanApprove();
  const viewRole = useRole();
  const canEnter = viewRole != null && can(viewRole, 'room.write');
  const covered = useCoveredCalls();
  const meId = eng.viewer?.userId ? `user:${eng.viewer.userId}` : null;
  // A link from a "For you" alert opens that card.
  React.useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('card');
    if (id) setReview(id);
  }, []);
  const sum = queueSummary(cards, view);
  const left = cards.filter((c) => isActive(c, view));
  const ready = left.filter((c) => !c.blocked);
  const waiting = left.filter((c) => c.blocked);
  const byId = (id) => cards.find((c) => c.id === id);

  // The same running clock as the top bar, so every date and time on screen agrees.
  const clock = useClock({ own, tz });
  const now = { label: clock.label, time: clock.time, iso: clock.iso };
  const period = servicePeriod(clockMinutes(now.time));
  const live = useLive(own);
  // The sample paces from Covercast like Service does (own rooms get it from the server's live read).
  const ccState = useCovercastState(CV_D.room, CV_D.id, eng.mode === 'server', !own);
  const cc = ccState.cc;
  const liveData = own ? live.data : (cc ? { covercast: cc } : null);
  // Tonight's pace is read against Covercast's usual. Until Covercast is in, the headline and the tiles
  // wait rather than show the plain average first and then flip to Covercast's (two messages for one count).
  const paceHeld = !own && ccState.pending;
  const sv = tonight(d, now, liveData);
  const brief = briefing(d, { cards, view, now, live: liveData });
  const res = resultsOf(d, { cards, view });
  // The staffing call Service made: the server's kept one for a room on its own data (during service), the sample night's own otherwise.
  const decision = own ? (live.data?.inService ? live.data.decision ?? null : null) : sv ? sampleDecisionWhen(CV_D.room, ccState, now) : null;
  // The P&L so far today: the same Covercast as tonight's pace (a room on its own data reads it from the server, only while the tile shows).
  const ccOwn = useCovercastState(CV_D.room, CV_D.id, eng.mode === 'server', own && layout.metrics.includes('now'));
  const pnl = pnlNow(d, { today: now.iso, nowMin: clockMinutes(now.time), cc: own ? ccOwn.cc : cc, pace: sv?.pace ?? null });
  const tiles = tileData({ d, dense: sc.noHistory ? null : dense, sv, flags: sc, now, live: own ? live.data : null, decision, pnl });
  const through = cards[0]?.source?.through || liveCards[0]?.source?.through;

  /** Say it on screen and to a screen reader. */
  const tell = (m) => { cv.toast(m); setSaid(m); };
  const decide = (op, q, opts, msg, rc) => run(op, q, opts).then((r) => {
    if (!r.ok) { tell(r.error); return false; }
    if (rc) { setReceipt({ ...rc, at: Date.now() }); setSaid(msg); } else tell(msg);
    return true;
  });
  /** A receipt: the title of what happened, then what moves it next. */
  const rcpt = (title, steps, extra = {}) => ({ title, steps, ...extra });
  const showReceipt = (rc, msg) => { setReceipt({ ...rc, at: Date.now() }); setSaid(msg); };
  const findingId = (q) => (q?.id?.startsWith('find:') ? q.id.slice(5) : null);

  /** A staffing change: one task, re-checked by the server; a refusal is shown in place with the latest call. */
  const approveShift = (q, chosen = null) => approveStaffing(chosen || q.staffing).then((r) => {
    if (!r.ok) { tell(`Not approved. ${r.error}`); return; }
    const dec = chosen || q.staffing;
    showReceipt(
      rcpt(`Approved: ${dec.title}`, ['Approved, with your name and the time', `Make it in ${dec.system}, then mark it made`, 'Clock-ins after the shift show it happened'], { icon: 'CircleCheck' }),
      `Approved. ${dec.title}. Nothing changes until someone makes the change; it’s under In progress.`,
    );
  });

  const perform = (q) => {
    if (q.staffing?.state === 'blocked' && !q.blocked) {
      // Fixed in place: the schedule (or the history) opens here, on that service's rows, not on another page.
      const fx = q.staffing.blocker?.fix;
      return setFixing({ kind: fx?.kind || q.input, date: q.staffing.date, meal: q.staffing.meal });
    }
    // A change the owner or GM approves (staffing, a menu price): a floor manager asks the GM instead (server/tasks.ts refuses them).
    if ((q.staffing?.state === 'act' || q.approval) && !q.blocked && !canApprove) {
      const short = q.staffing?.short || q.title.replace(/^Approve:\s*/i, '');
      return decide('assign', q, { to: 'gm', summary: `${q.title}: asked the GM to approve` }, 'Asked the GM to approve. It waits on them, under “Waiting on something else”.',
        rcpt(`Asked the GM to approve: ${short}`, ['Asked', 'Waiting on the GM', 'Approved changes go to In progress'], { icon: 'UserCheck', undo: q.id }));
    }
    if (q.staffing?.state === 'act' && !q.blocked) return approveShift(q);
    if (q.blocked) {
      const fix = byId(q.blockedBy);
      if (fix) return perform(fix);
      return tell(q.blocked);
    }
    if (q.approval) {
      return cv.approve(q.approval, () => showReceipt(
        rcpt(`Approved: ${q.title.replace(/^Approve:\s*/i, '')}`, ['Approved', `Awaiting the change${cvApproval(q.approval)?.system ? ` in ${cvApproval(q.approval).system}` : ''}`, 'Result checked against the data'], { icon: 'CircleCheck' }),
        'Approved. It’s under In progress until it’s made. Give it to someone there.',
      ));
    }
    if (q.start) {
      return engine.startWindow(q.start).then((r) => (r.ok
        ? showReceipt(rcpt(`Test started: ${q.title}`, ['Test started', `Measuring for ${TEST_DAYS} days`, 'Counted only if it proves out'], { icon: 'FlaskConical' }), `Test started. Nothing is counted as saved unless it proves out in ${TEST_DAYS} days.`)
        : tell(r.error)));
    }
    if (q.task) {
      return engine.createTask(`today:${q.id}`, { title: q.title, system: q.task.system, diff: q.task.diff })
        .then((t) => t && showReceipt(
          rcpt(`Steps ready: ${q.title}`, ['Steps ready', `Awaiting the change in ${q.task.system}`, 'Checking the result'], { icon: 'ListChecks' }),
          `The ${q.task.system} steps are under In progress. ${q.task.system} hasn’t been changed; mark it made once it is.`,
        ));
    }
    if (q.go === 'finding') return cv.go('finding', { id: q.goId });
    if (q.go) return cv.go(q.go, q.input ? { kind: q.input } : undefined);
    return decide('done', q, { summary: `${q.title}: done` }, 'Marked done, with your name and the time.', rcpt(`Done: ${q.title}`, ['Done', 'Recorded with your name and the time'], { undo: q.id }));
  };
  // A decision or a change made by hand opens its review first: what happens, who does it, and how it's checked.
  const primaryOf = (q) => () => ((q.approval && !q.blocked) || (!q.blocked && !q.task && !q.start && !q.go) ? setReview(q.id) : perform(q));
  const decline = (q, reason) => decide('refuse', q, { reason, summary: `${q.title}: not for us` }, `Recommendation dismissed: ${DECLINE[reason].label.toLowerCase()}. It stays away for ${DECLINE[reason].days} days unless it becomes worth much more.`,
    rcpt(`Not worth acting on: ${q.title}`, ['Dismissed', `Hidden for ${DECLINE[reason].days} days`], { icon: 'CircleMinus', undo: q.id })).then((ok) => {
    const id = findingId(q);
    if (ok && id) setDismissed((f) => ({ ...(f || {}), [id]: new Date(Date.now() + DECLINE[reason].days * 864e5).toISOString() }), `${q.title}: not for us`);
    return ok;
  });
  const undo = (id) => {
    const q = byId(id) || { id, title: id };
    setReceipt(null);
    return decide('undo', q, { summary: `${q.title}: back on the list` }, 'Back on your list.').then((ok) => {
      const fid = findingId(q);
      if (ok && fid && dismissed?.[fid]) setDismissed((f) => { const n = { ...(f || {}) }; delete n[fid]; return n; }, `${q.title}: back on the list`);
    });
  };
  const reset = () => decide('reset', null, { summary: own ? 'Today’s cards shown again' : 'Queue reset' }, own ? 'Today’s cards are back.' : 'The demo is reset.');
  const close = React.useCallback(() => setReview(null), []);
  const panelActs = (q) => ({
    primary: (chosen) => { close(); if (chosen && q.staffing?.state === 'act' && canApprove) approveShift(q, chosen); else perform(q); },
    snooze: () => { close(); decide('snooze', q, { summary: `${q.title}: snoozed` }, 'Not now: it comes back tomorrow.', rcpt(`Snoozed: ${q.title}`, ['Snoozed', 'Back tomorrow'], { icon: 'CalendarClock', undo: q.id })); },
    decline: (r) => { close(); decline(q, r); },
    assign: (to, name) => { close(); const who = assigneeLabel(to, d.profile, name); const person = to.startsWith('user:'); decide('assign', q, { to, name, summary: `${q.title}: assigned` }, `Assigned to ${who}.${person ? ' They’ve been alerted.' : ''} It’s under In progress until it’s done.`, rcpt(`Assigned to ${who}: ${q.title}`, person ? ['Assigned', 'Alert sent', 'Waiting for them to see it', 'Done once they mark it'] : ['Assigned', 'Awaiting their update', 'Done once they mark it'], { icon: 'UserCheck', undo: q.id })); },
    ack: () => { close(); decide('ack', q, { summary: `${q.title}: seen` }, 'Marked seen. Whoever handed it to you has been told.'); },
    done: () => { close(); decide('done', q, { summary: `${q.title}: done` }, 'Marked done, with your name and the time.', rcpt(`Done: ${q.title}`, ['Done', 'Recorded with your name and the time'], { undo: q.id })); },
    open: q.go === 'finding' ? () => { close(); cv.go('finding', { id: q.goId }); } : q.go && !q.input ? () => { close(); cv.go(q.go); } : undefined,
  });

  // Data and system fixes rank on their own, apart from the business opportunities.
  const isFix = (q) => areaOf(q) === 'data';
  const leadAt = Math.max(0, ready.findIndex((q) => !isFix(q)));
  const lead = ready[leadAt];
  const rest = ready.filter((_, i) => i !== leadAt);
  // Handed to someone else (not me): shown with who has it, like an inbox that knows who can act.
  const withOthers = cards.map((q) => ({ q, a: view.assigned?.[q.id] })).filter(({ q, a }) => a && a.to !== meId && cardState(q, view) === 'assigned');
  // Ready work first; what's waiting on data or someone else goes in its own compact group below.
  const next = upNextOrder(rest, cards);
  const opps = next.filter((q) => !isFix(q));
  const fixes = next.filter(isFix);
  const reviewing = review ? byId(review) : null;
  const leadTrust = lead ? cardTrust(lead, d, now) : null;
  const leadFrame = lead ? frameFor(lead, d, sv, leadTrust) : null;
  // One supporting sentence: the decision that needs attention, in plain words.
  const others = ready.length - 1;
  const KIND = { labor: 'staffing decision', data: 'data fix', delivery: 'operational fix', stock: 'operational fix', comps: 'operational fix', menu: 'menu decision' };
  // When tonight is on track or slow, say the pace first, so "on track" can't be read as "nothing to do".
  const paceBit = sv && sv.mode !== 'cut' ? `You’re ${Math.abs(sv.pace)}% ${sv.pace >= 0 ? 'above' : 'below'} usual pace. ` : '';
  const explain = lead
    ? `${paceBit}One ${KIND[areaOf(lead)] || 'decision'} needs your attention${others > 0 ? `; ${others} more ${others === 1 ? 'is' : 'are'} below` : ''}.`
    : brief.line;
  const leadW = lead ? worthOf(lead) : null;
  const handled = handledOf({ cards, view, tasks: roomTasks, windows, d });
  const board = handledBoard(d, { cards, view, profile: d.profile, tasks: roomTasks });
  const tabs = board.tabs;
  const todayIso = own ? today : CV_NOW.iso;
  // Who may be given an approved change: signed in, the room's teammates (accounts, from the queue's answer); in this
  // browser only, you and the room's GM. Never an accountant (they keep the books).
  const myOwnerId = eng.viewer?.userId || 'me';
  const owners = eng.mode === 'server'
    ? people.filter((p) => p.role !== 'accountant').map((p) => ({ ownerId: p.userId, name: p.userId === myOwnerId ? 'You' : p.name, sub: p.userId === myOwnerId ? null : p.roleLabel }))
    : [{ ownerId: 'me', name: 'You', sub: null }, ...(d.profile?.gm ? [{ ownerId: 'local:gm', name: d.profile.gm, sub: 'GM' }] : [])];
  const taskOf = (i) => (i?.taskId ? roomTasks.find((t) => t.id === i.taskId) || null : null);
  const first = (n) => String(n || 'them').split(' ')[0];
  const saveOwner = (i, x) => {
    setActing(i.id);
    return engine.taskOwner(i.taskId, x).then((r) => {
      setActing(null);
      if (!r.ok) { tell(`Not saved: ${r.error}`); return r; }
      setOwnerFor(null);
      tell(x.ownerId === myOwnerId ? `Yours${x.dueOn ? `, by ${shortDay(x.dueOn)}` : ''}. Mark it made once it’s done.` : `Given to ${x.name}${x.dueOn ? `, by ${shortDay(x.dueOn)}` : ''}. ${eng.mode === 'server' ? 'They’ve been told and get a reminder the day before.' : 'Signed in, they’re told and reminded the day before.'}`);
      return r;
    });
  };
  const markMade = (i) => {
    if (!i.taskId) {
      const c = byId(i.cardId);
      return c ? decide('done', c, { summary: `${c.title}: done` }, 'Marked done, with your name and the time.') : null;
    }
    setActing(i.id);
    return engine.taskAction(i.taskId, 'done').then((t) => { setActing(null); if (t) tell('Marked made. Coversight now checks the data shows it.'); });
  };
  const moveTask = (i, act) => {
    setActing(i.id);
    return engine.taskAction(i.taskId, act).then((t) => {
      setActing(null);
      if (!t) return;
      setAction(null);
      tell(act === 'done' ? 'Marked made. Coversight now checks the data shows it.' : act === 'reopen' ? 'Back to not made.' : 'Cancelled. Nothing was changed.');
    });
  };
  const nudge = (i) => {
    setActing(i.id);
    return engine.taskNudge(i.taskId).then((r) => {
      setActing(null);
      if (!r.ok) return tell(`Not sent: ${r.error}`);
      tell(r.local ? `Signed in, ${first(i.owner)} gets a reminder now.` : r.sent ? `Reminder sent to ${first(i.owner)}.` : `${first(i.owner)} was already reminded today.`);
    });
  };
  const openAction = (i) => (i.cardId && i.tab === 'todo' ? setReview(i.cardId) : setAction(i));
  const actRow = (i) => (
    <ActionRow key={i.id} i={i} today={todayIso} meId={myOwnerId} canAct={canEnter} busy={acting === i.id || busy === i.cardId}
      onOpen={openAction} onOwner={(x) => setOwnerFor(ownerFor === x.id ? null : x.id)} onMade={markMade} onNudge={nudge}
      picker={ownerFor === i.id ? <OwnerPicker i={i} people={owners} today={todayIso} busy={acting === i.id} onCancel={() => setOwnerFor(null)} onSave={(x) => saveOwner(i, x)} /> : null} />
  );
  // One count everywhere: the to-do badge, the status chip and the pipeline's "Your to-do" step.
  const leadInBoard = !!lead && board.you.some((i) => i.cardId === lead.id);
  const todoCount = board.counts.you + (lead && !leadInBoard ? 1 : 0);
  const nextUp = board.you.filter((i) => i.cardId !== lead?.id).slice(0, lead ? 4 : 5);
  const soonItems = comingSoon({ d, cards, view, now, todayIso: own ? today : CV_NOW.iso,
    skip: lead && sv && lead.approval === sv.approval ? [`hour-${/at (\d{1,2}):00/.exec(lead.title)?.[1]} pm`] : [] });
  // Extra parts carry on the page's numbering after the three fixed ones.
  const extra = (id, k) => ({
    last: <Yesterday key={id} n={4 + k} todayIso={own ? today : CV_NOW.iso} />,
  }[id]);

  return (
    <div className={`cv-page ${s.page}`} data-page="today" data-today-theme={theme}>
      {tools && <ScenarioBar value={scenario} onPick={setScenario} rooms={(CV_GROUP?.rows || []).map((r) => ({ id: r.id, name: r.name }))} onRoom={cv.pickRoom} />}
      <RefreshNote failedAt={offline || eng.refresh?.failedAt || null} syncedAt={syncedAt || eng.refresh?.syncedAt || null} onRetry={refresh} />

      <Status brief={brief} held={paceHeld} explain={lead ? null : explain} period={period} now={now} sum={sum} todo={todoCount} onFeeds={() => setFeedsOpen(true)} onCustomize={() => setCustomizing(true)}
        trial={tools ? <><ThemePicker theme={theme} onPick={pickTheme} onCompare={() => setComparing(true)} /><FontPicker font={font} onPick={pickFont} /></> : null} />
      {/* Missing days on a figure say so before anything is read from it (lib/data/freshness.js, the same answer as Service, Connections and Sous). */}
      <MissingDays />
      {/* A new group's setup checklist opens from here until its first test is verified. */}
      {eng.mode === 'server' && eng.org && !eng.org.sample && canEnter && !(eng.windows || []).some((w) => w.status === 'verified') && (
        <button type="button" className={s.textLink} onClick={() => cv.go('start')}><Icon name="ListChecks" size={15} />Getting started: see what is left to set up<Icon name="ArrowRight" size={14} /></button>
      )}

      {receipt && <Receipt key={receipt.at} r={receipt} onClose={() => setReceipt(null)} onUndo={receipt.undo ? () => undo(receipt.undo) : undefined} />}

      {/* Today reads as two numbered parts: 1 your actions (take them, manage them, track them), 2 how it's going. */}
      <Part n={1} title="Your actions" sub={tab === 'todo' ? (todoCount ? (canEnter ? 'Start at the top. Each one is a tap or two.' : 'The team decides these. Tap one to see why.') : pending || unread || CV_D.room?.blank ? undefined : 'Nothing needs you right now.') : tab === 'doing' ? 'Approved and under way. Give each one to someone with a date.' : 'Finished changes. Money counts as saved only once a test proves it.'}
        aside={<>
          <HandledAside soon={soonItems} onGo={cv.go} />
          <button type="button" className={as.textBtn} onClick={() => setHandledOpen(true)}>History<Icon name="ChevronRight" size={14} /></button>
        </>}>
        {/* The tracker is the tabs: each list's count and its money, potential until proven (lib/ai/handled.js actionTabs). */}
        <ActionTabs tabs={tabs} value={tab} onChange={(t) => { setTab(t); setOwnerFor(null); }} todo={todoCount} />
        <div id="act-panel" role="tabpanel" aria-labelledby={`act-tab-${tab}`} className={as.panel}>
          {tab === 'todo' && (
            <>
            {pending || (taskList.loading && !lead) ? (
              <Waiting what="your to-do" lines={2} />
            ) : unread && !lead ? (
              <Failed what="your to-do" error="The list didn’t arrive, so this is not a clear day" onRetry={refresh} />
            ) : lead ? (
              <ActionCard n={1} q={lead} cards={cards} frame={leadFrame} trust={leadTrust} busy={busy === lead.id}
                label={!canEnter ? 'See why' : leadTrust?.delayed && lead.approval ? 'Check who’s on, then decide' : actLabel(lead, null)}
                due={dueFor(lead, leadTrust)} onPrimary={canEnter ? primaryOf(lead) : () => setReview(lead.id)} onDetails={canEnter ? () => setReview(lead.id) : null} />
            ) : (
              <div className={s.allClear} role="status">
                {/* A room with nothing entered is not "caught up": there is nothing to be caught up with yet. */}
                <Icon name={CV_D.room?.blank ? 'Inbox' : 'CircleCheck'} size={22} className={CV_D.room?.blank ? undefined : s.allClearIcon} />
                <span className={s.allClearText}>
                  {/* The headline above already says "No data yet": here, the one thing to do about it, right on this page. */}
                  <b>{CV_D.room?.blank ? 'Start with one day of sales.' : waiting.length ? 'Nothing to act on yet.' : 'You’re caught up.'}</b>
                  <span>{CV_D.room?.blank ? 'What needs you shows up here once your days are in.' : waiting.length ? `${waiting.length} ${waiting.length === 1 ? 'decision is' : 'decisions are'} waiting on data.` : 'Nothing needs your decision right now.'}</span>
                </span>
                {/* Peak-end: a caught-up morning ends on what Coversight has already proven, not on an empty box. */}
                {!CV_D.room?.blank && !waiting.length && CV_D.banked?.week > 0 && CV_D.tokens?.banked && (
                  <span className={s.allClearWin}><b>{CV_D.tokens.banked}/wk</b> proven and still paying<Claim k="book" /></span>
                )}
                {CV_D.room?.blank && canEnter && <Button size="lg" className={`${s.actionBtn} ${s.allClearBtn}`} onClick={() => setFixing({ kind: 'days', date: today, meal: null })}>Add a day of sales</Button>}
              </div>
            )}
            {/* The rest of the list, numbered on from the lead card: at most five asks in all (lib/ai/handled.js). */}
            <NeedsYou items={nextUp} start={lead ? 2 : 1} more={todoCount - (lead ? 1 : 0) - nextUp.length} onOpen={(cid, i) => (cid ? setReview(cid) : setAction(i))} />
              {tabs.later.length > 0 && (
                <div className={as.more}>
                  <button type="button" className={as.textBtn} aria-expanded={laterOpen} onClick={() => setLaterOpen(!laterOpen)}>
                    {laterOpen ? 'Hide' : 'Show'} the {tabs.later.length} Coversight has lined up next<Icon name={laterOpen ? 'ChevronUp' : 'ChevronDown'} size={14} />
                  </button>
                </div>
              )}
              {laterOpen && <ul className={as.list} aria-label="Lined up next">{tabs.later.map(actRow)}</ul>}
            </>
          )}
          {tab === 'doing' && (tabs.doing.length
            ? <ul className={as.list} aria-label="In progress">{tabs.doing.map(actRow)}</ul>
            : <p className={as.empty}><b>Nothing under way.</b>Approve something in To do and it shows here until it’s made and checked.</p>)}
          {tab === 'results' && (tabs.results.length
            ? <>
              <ul className={as.list} aria-label="Results">{tabs.results.map(actRow)}</ul>
              {res.confirmed?.week > 0 && <div className={as.more}><button type="button" className={as.textBtn} aria-haspopup="dialog" onClick={() => setResOpen('confirmed')}>What it adds up to<Icon name="ChevronRight" size={14} /></button></div>}
            </>
            : <p className={as.empty}><b>No results yet.</b>Changes the data confirms, and money a test proves, land here.</p>)}
        </div>
      </Part>

      {/* The numbers behind the decisions, each with its graph. */}
      <Part n={2} title="How it’s going" sub="Tap a number to see the detail.">
        {paceHeld ? <Waiting what="tonight’s numbers" lines={2} /> : <Tiles ids={layout.metrics} tiles={tiles} onOpen={setTileOpen} />}
      </Part>
      {covered.length > 0 && (
        <section className={s.rows} aria-labelledby="covered-head">
          <h3 id="covered-head" className={s.rowGroupHead}>Covered since it was shown</h3>
          <ul className={s.rowList}>
            {covered.map((c) => (
              <li key={c.id} className={s.coveredRow}>
                <Icon name="CircleCheck" size={16} className={s.coveredIcon} />
                <span className={s.rowText}><span className={s.rowTitle}>{c.was}</span><span className={s.rowSub}>Covered: the schedule now has every hour it needs{c.when ? ` · shown ${c.when}` : ''}</span></span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {layout.widgets.map(extra)}

      <p className={s.srOnly} role="status" aria-live="polite">{said}</p>

      {reviewing && (
        <ReviewPanel q={reviewing} cards={cards} history={history} fix={reviewing.blockedBy ? byId(reviewing.blockedBy) : null} busy={busy === reviewing.id}
          label={panelLabel(reviewing, reviewing.blockedBy ? byId(reviewing.blockedBy) : null, canApprove)} onClose={close} act={panelActs(reviewing)}
          people={people} held={view.assigned?.[reviewing.id] || null} meId={meId}
          caution={cautionFor(reviewing, d, now)} readOnly={!canEnter}
          onService={reviewing.staffing ? () => { close(); cv.go('service', { date: reviewing.staffing.date, meal: reviewing.staffing.meal, back: 'today' }); } : undefined}
          onFixData={reviewing.staffing ? (f) => setFixing({ kind: f.kind, date: f.date, meal: f.meal }) : undefined} />
      )}
      {fixing && (
        <Panel label={fixing.kind === 'days' && !fixing.meal ? 'Add a day of sales' : 'Add the data the staffing check needs'} wide onClose={() => setFixing(null)}>
          <div className={s.fixPanel}>
            <button type="button" className={s.iconBtn} aria-label="Close" onClick={() => setFixing(null)}><Icon name="X" size={18} keep /></button>
            <Editor key={`${CV_D.id}-${fixing.kind}-${fixing.date}`} kind={fixing.kind} seed={null} startMode="grid" quick={fixing.kind === 'days' && !fixing.meal}
              context={{ date: fixing.date, meal: fixing.meal, back: null, today }}
              onBack={fixing.meal ? () => { const id = `staff:${fixing.date}:${fixing.meal}`; setFixing(null); setReview(id); } : null} />
          </div>
        </Panel>
      )}
      {handledOpen && (
        <HandledPanel h={handled} view={view} d={d} busy={busy} onClose={() => setHandledOpen(false)} meId={meId}
          onAck={(c) => decide('ack', c, { summary: `${c.title}: seen` }, 'Marked seen. Whoever handed it to you has been told.')}
          onUndo={undo} onDone={(c) => decide('done', c, { summary: `${c.title}: done` }, 'Marked done, with your name and the time.')}
          steps={tasksToShow(eng, CV_D.id) ? <TasksPanel /> : null}
          decided={<Decided cards={cards} view={view} history={history} tz={tz} busy={busy} own={own} onUndo={undo} onReset={reset} />} />
      )}
      {action && (
        <ActionPanel i={board.you.concat(tabs.doing, tabs.results, tabs.later).find((x) => x.id === action.id) || action} task={taskOf(action)} today={todayIso} meId={myOwnerId} canAct={canEnter} people={owners}
          busy={acting === action.id} onClose={() => setAction(null)} onOwner={(x) => saveOwner(action, x)} onMove={(a) => moveTask(action, a)}
          onNudge={() => nudge(action)} onGo={(p) => { setAction(null); cv.go(p); }} />
      )}
      {comparing && (
        <ComparePanel theme={theme} onPick={pickTheme} onClose={() => setComparing(false)} metric={tiles[layout.metrics[0]]}
          lead={leadFrame?.problem} worth={leadW?.figure ? `${leadW.figure} ${leadW.unit || ''}`.trim() : null} />
      )}
      {tileOpen && tiles[tileOpen] && <TilePanel t={tiles[tileOpen]} onEntry={live.save} onClose={() => setTileOpen(null)} onGo={(p) => { setTileOpen(null); cv.go(p); }} />}
      {feedsOpen && <FeedsPanel warn={brief.warn} onClose={() => setFeedsOpen(false)} onGo={(p) => { setFeedsOpen(false); cv.go(p); }} />}
      {resOpen && <ResultsPanel which={resOpen} res={res} onClose={() => setResOpen(null)} onGo={(p) => { setResOpen(null); cv.go(p); }} />}
      {customizing && <CustomizePanel layout={layout} custom={custom} role={role} tiles={tiles} onSave={save} onRestore={restore} onClose={() => setCustomizing(false)} />}
    </div>
  );
}

export { CvToday };
