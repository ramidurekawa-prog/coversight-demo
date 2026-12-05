'use client';

import { GROUP_HEADER, groupSwitched, heldWhenStale, lateResponse, noBackend, showsGroup, staleRefusal } from '../lib/client/backend.js';
import { claimStorage, clearTenantStorage, OWNER_KEY, ownerOf } from '../lib/client/tenant-storage.js';
import { taskMove } from '../lib/data/task-state.js';
import * as React from 'react';

import { applyFormats, savedFormats } from '../lib/ai/brain.js';
import { applyInputs, KIND_LABEL } from '../lib/data/apply';
import { withPeoplePatch } from '../lib/data/people';
import { SEED } from '../lib/data/seed';
import { INPUT_KINDS as KINDS } from '../lib/data/apply';
import { authClient } from '../lib/client/auth';
import { cvLoad } from './screens/core';
import { expectFor, stepsFor } from '../lib/data/writebacks';

/* The data engine: which org's data is loaded, which room is showing, what's
 * been entered by hand, and the activity log. Every change re-derives the room
 * (cvLoad) and bumps `version`, which the shell uses to re-render every screen.
 *
 * Two modes:
 *  - server: signed in. The org's dataset, inputs and log come from /api/state;
 *    every commit, undo and reset is saved on the server first, then applied.
 *    Operator decisions (engine.act / useSaved) save to /api/actions.
 *  - local: no backend reachable (a static preview, or local dev without a
 *    database). Inputs and decisions live in this browser only, as before.
 * The room picker is a per-viewer convenience kept in browser storage either way. */

const KEY = 'coversight-demo:v2';
const OLD_KEYS = ['coversight-demo:v1'];
/** Saved lists the server settles before storing (server/actions.ts settleNotes): the reply's value is shown when it differs from what was sent. */
const SETTLED_KEYS = ['sous.notes'];
const INITIAL = { mode: 'pending', base: SEED, org: null, viewer: null, room: 'oakland', inputs: {}, log: [], actions: {}, tasks: [], windows: [], notes: { items: [], unread: 0 }, version: 0, notice: null, saving: false, lists: { tasks: 'idle', windows: 'idle' }, listErrors: {}, saveErrors: {}, inflight: {} };
let state = INITIAL;
const subs = new Set();
const pending = new Map();
let notesTimer = null;
/* Pages that send their own requests (lib/client/backend.js groupFetch) name the same group the engine's do. */
showsGroup(() => (state.mode === 'server' ? state.org?.id ?? null : null));

function emit() { subs.forEach((f) => f()); }
const without = (o, k) => { if (!o || !(k in o)) return o || {}; const { [k]: _gone, ...rest } = o; return rest; };
function listState(name, st, error) {
  // A list already on screen being fetched again is 'refreshing': it keeps showing, it does not flash back to loading.
  if (st === 'loading' && (state.lists[name] === 'ready' || state.lists[name] === 'refreshing')) st = 'refreshing';
  state = { ...state, lists: { ...state.lists, [name]: st }, listErrors: st === 'error' ? { ...state.listErrors, [name]: error || 'No connection' } : without(state.listErrors, name), ...(st === 'ready' ? { listAt: { ...(state.listAt || {}), [name]: Date.now() } } : {}) };
  emit();
}
function persist() {
  try {
    const saved = state.mode === 'server' ? { room: state.room } : { room: state.room, inputs: state.inputs, log: state.log, actions: state.actions, tasks: state.tasks };
    window.localStorage.setItem(KEY, JSON.stringify(saved));
  } catch { /* storage blocked: keep going in memory */ }
}
function clearSaved() {
  try {
    window.localStorage.removeItem(KEY);
    OLD_KEYS.forEach((k) => window.localStorage.removeItem(k));
  } catch { /* ignore */ }
}

/** The room key for decisions that belong to the whole group. */
export const GROUP = '';
/** The bucket for the signed-in person's own settings (their Today layout). */
export const ME = '@me';

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

/** Keep only what the current dataset understands; drop everything else. */
export function sanitizeSaved(saved, base = SEED) {
  if (!isObj(saved)) return null;
  const firstRoom = Object.keys(base.rooms)[0] || 'oakland';
  const room = typeof saved.room === 'string' && base.rooms[saved.room] ? saved.room : firstRoom;
  const inputs = {};
  if (isObj(saved.inputs)) {
    Object.entries(saved.inputs).forEach(([roomId, kinds]) => {
      if (!base.rooms[roomId] || !isObj(kinds)) return;
      Object.entries(kinds).forEach(([kind, entry]) => {
        if (!KINDS.includes(kind) || !isObj(entry) || !Array.isArray(entry.rows) || !entry.rows.every(isObj)) return;
        inputs[roomId] ??= {};
        inputs[roomId][kind] = { rows: entry.rows, date: String(entry.date || ''), ...(typeof entry.at === 'string' && !Number.isNaN(Date.parse(entry.at)) ? { at: entry.at } : {}), label: KIND_LABEL[kind], n: entry.rows.length, ...(isObj(entry.opts) ? { opts: entry.opts } : {}) };
      });
    });
  }
  const log = Array.isArray(saved.log) ? saved.log.filter((e) => isObj(e) && typeof e.id === 'string' && KINDS.includes(e.kind) && base.rooms[e.room]).slice(0, 50) : [];
  const actions = {};
  if (isObj(saved.actions)) {
    Object.entries(saved.actions).forEach(([roomId, keys]) => {
      if ((roomId === GROUP || roomId === ME || base.rooms[roomId]) && isObj(keys)) actions[roomId] = keys;
    });
  }
  const tasks = Array.isArray(saved.tasks) ? saved.tasks.filter((t) => isObj(t) && typeof t.id === 'string' && base.rooms[t.roomId] && Array.isArray(t.steps)).slice(0, 200) : [];
  return { room, inputs, log, actions, tasks };
}

/** Re-derive; if the data can't be derived, fall back to the org's base data and say so. */
function reload() {
  try {
    // The kind of place a person chose ('brain.format') rides on each room's profile, as it does on the server.
    cvLoad(applyFormats(applyInputs(state.base, state.inputs), savedFormats(state.actions)), state.room);
  } catch (err) {
    console.error('Coversight: could not apply inputs, showing the data without them', err);
    state = { ...state, inputs: {}, notice: 'Some entered data couldn’t be applied, so it’s hidden for now.' };
    if (state.mode === 'local') clearSaved();
    try {
      cvLoad(state.base, state.base.rooms[state.room] ? state.room : Object.keys(state.base.rooms)[0]);
      state = { ...state, failed: false };
    } catch (err2) {
      /* This group's data cannot be read at all. What is on screen is then whatever was loaded before (at first
         load, the sample), and it must never pass for this group's numbers: the shell shows a message instead. */
      console.error('Coversight: could not read this group’s data', err2);
      state = { ...state, failed: true, notice: null };
    }
  }
  state = { ...state, version: state.version + 1 };
  emit();
}
const today = () => new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const stamp = () => new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const STEP_OWED = new Set(['two_step', 'enroll', 'sso']);

/* A promise that never settles: the page is on its way to a reload, and neither the caller's "saved" nor its roll-back may run. */
const never = () => new Promise(() => {});
let watching = false;

/**
 * Every request names the group this tab is showing (`bind`), so the server
 * refuses it if the browser has moved to another group since. The load itself
 * (`/api/state`) passes `bind: false`: it is how the tab learns its group.
 */
async function api(path, init, { bind = true } = {}) {
  const sentFor = bind && state.mode === 'server' ? state.org?.id ?? null : null;
  const res = await fetch(path, { credentials: 'same-origin', headers: { 'content-type': 'application/json', ...(sentFor ? { [GROUP_HEADER]: sentFor } : {}) }, ...init });
  const body = await res.json().catch(() => ({}));
  // Answered after this tab moved to another group: dropped, so the old group's rows are neither applied nor rolled back onto this one.
  if (lateResponse(sentFor, state.org?.id)) return never();
  if (!res.ok) {
    // The browser is in another group now (switched in another tab, or removed from this one). Nothing was saved: start again from what it shows,
    // unless this tab is already leaving (it just made or deleted a group): that navigation is not replaced.
    if (body.reason === 'group_switched' && typeof window !== 'undefined') { groupSwitched(); return never(); }
    // The server says a sign-in step is owed (the second step, setting it up, or the company sign-in): go and do it, then come back here.
    if (STEP_OWED.has(body.reason) && typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
      window.location.assign(`/login/?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
    }
    throw Object.assign(new Error(body.error || `Request failed (${res.status})`), { status: res.status, code: body.code, reason: body.reason });
  }
  return body;
}

function savedRoom() {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function hydrateLocal() {
  try { claimStorage(window.localStorage, ownerOf(null, null)); } catch { /* storage blocked */ }
  let saved = savedRoom();
  try { OLD_KEYS.forEach((k) => window.localStorage.removeItem(k)); } catch { /* ignore */ }
  saved = saved ? sanitizeSaved(saved, SEED) : null;
  state = { ...state, mode: 'local', base: SEED, ...(saved || {}), lists: { tasks: 'ready', windows: 'ready' }, listErrors: {} };
  reload();
}

export const engine = {
  get: () => state,
  server: () => INITIAL,
  subscribe(f) { subs.add(f); return () => subs.delete(f); },

  /** Load the signed-in org from the server; with no backend, fall back to this browser. */
  async hydrate() {
    let body;
    try {
      /* A request that never answers is a failed load after 20 s: the shell then says so, with Reload, instead of waiting forever. */
      body = await api('/api/state', { signal: AbortSignal.timeout(20_000) }, { bind: false });
    } catch (err) {
      if (STEP_OWED.has(err.reason)) return; // already on its way to the sign-in screen for that step
      if (err.status === 401) {
        // Signed in a moment ago (or on a shared device that timed out): say why the sign-in screen is back.
        const reason = /shared device/.test(err.message || '') ? 'shared' : state.mode === 'server' ? 'expired' : null;
        window.location.assign(`/login/?next=${encodeURIComponent(window.location.pathname + window.location.search)}${reason ? `&reason=${reason}` : ''}`);
        return;
      }
      // Signed in already and a refresh failed (offline, server down): keep what's on screen, say how old it is, offer a retry.
      if (state.mode === 'server') { state = { ...state, refresh: { failedAt: Date.now(), error: err.message || 'No connection', syncedAt: state.refresh?.syncedAt ?? null } }; emit(); return; }
      // No backend at all (404 on a static host, or the server says no database is connected): the browser-only demo.
      if (noBackend(err)) { hydrateLocal(); return; }
      /* The backend is there and the load failed (outage, server error, dropped connection). The sample must never
         stand in for a group's own numbers, so nothing is shown and the shell says the data could not be loaded. */
      console.error('Coversight: could not load from the server', err?.status ?? '', err?.message ?? '');
      state = { ...state, failed: true, notice: null };
      emit();
      return;
    }
    /* This tab was showing one group and the browser is now in another: what the screens hold belongs to the old one, so start again. */
    if (state.mode === 'server' && state.org && body.org?.id !== state.org.id) { groupSwitched(); return; }
    /* Another person or another group used this browser last: what they left (unsaved rows, notes, the room in view) goes before anything reads it. */
    try { claimStorage(window.localStorage, ownerOf(body.viewer, body.org)); } catch { /* storage blocked: nothing is kept anyway */ }
    const saved = sanitizeSaved(savedRoom() || {}, body.base) || {};
    state = {
      ...state,
      mode: 'server',
      base: body.base,
      org: body.org,
      viewer: body.viewer,
      room: saved.room || Object.keys(body.base.rooms)[0],
      inputs: body.inputs || {},
      log: body.log || [],
      actions: body.actions || {},
      refresh: { failedAt: null, error: null, syncedAt: Date.now() },
    };
    reload();
    void engine.refreshTasks();
    engine.refreshNotes();
    engine.refreshWindows();
    /* Another tab moved this browser to another group or person (it stamps storage when it loads): reload now, before any button here is pressed. */
    if (!watching) {
      watching = true;
      window.addEventListener('storage', (e) => { if (e.key === OWNER_KEY && e.newValue && state.mode === 'server' && e.newValue !== ownerOf(state.viewer, state.org)) window.location.assign('/'); });
    }
    if (!notesTimer) notesTimer = setInterval(() => { if (document.visibilityState === 'visible') engine.refreshNotes(); }, 60_000);
  },

  dismissNotice() { state = { ...state, notice: null }; emit(); },

  setRoom(id) {
    if (!id || id === state.room || !state.base.rooms[id]) return;
    state = { ...state, room: id };
    persist();
    reload();
  },

  /** Save validated rows for one kind in one room. Replaces that kind's previous entry. */
  commit(kind, roomId, rows, summary, opts) {
    const prev = state.inputs[roomId]?.[kind] || null;
    const entry = { rows, date: today(), at: new Date().toISOString(), label: KIND_LABEL[kind], n: rows.length, ...(opts ? { opts } : {}) };
    const id = `${Date.now().toString(36)}-${kind}`;
    const before = { inputs: state.inputs, log: state.log };
    // Applied at once; on the server the saved copy replaces it, or it's rolled back.
    state = {
      ...state,
      inputs: { ...state.inputs, [roomId]: { ...(state.inputs[roomId] || {}), [kind]: entry } },
      log: [{ id, kind, room: roomId, at: stamp(), rows: rows.length, summary, prev }, ...state.log].slice(0, 50),
    };
    if (state.mode === 'server') {
      state = { ...state, saving: true };
      /* The version this screen replaced and a key for this one save: a colleague's newer list is not overwritten (409), and a double send stores once. */
      const attempt = `eng-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      api('/api/inputs', { method: 'POST', body: JSON.stringify({ roomId, kind, rows, opts, summary, attempt, expectedVersion: prev?.version ?? undefined }) })
        .then((b) => { state = { ...state, base: withPeoplePatch(state.base, b.people), inputs: b.inputs, log: b.log, saving: false }; reload(); })
        .catch((err) => { state = { ...state, ...before, saving: false, notice: `Not saved: ${err.message}` }; reload(); });
    }
    persist();
    reload();
    return id;
  },

  /** Undo one entry: restores whatever that kind held before it. */
  undo(logId) {
    const e = state.log.find((x) => x.id === logId);
    if (!e || e.undone) return;
    if (state.mode === 'server') {
      api(`/api/inputs/${encodeURIComponent(logId)}/undo`, { method: 'POST' })
        .then((b) => { state = { ...state, base: withPeoplePatch(state.base, b.people), inputs: b.inputs, log: b.log }; reload(); })
        .catch((err) => { state = { ...state, notice: `Couldn’t undo: ${err.message}` }; emit(); });
      return;
    }
    const roomInputs = { ...(state.inputs[e.room] || {}) };
    if (e.prev) roomInputs[e.kind] = e.prev;
    else delete roomInputs[e.kind];
    const inputs = { ...state.inputs, [e.room]: roomInputs };
    if (!Object.keys(roomInputs).length) delete inputs[e.room];
    state = { ...state, inputs, log: state.log.map((x) => (x.id === logId ? { ...x, undone: true } : x)) };
    persist();
    reload();
  },

  /** Clear every hand-entered input (back to the org's own data). */
  reset() {
    if (state.mode === 'server') {
      api('/api/inputs/reset', { method: 'POST' })
        .then((b) => { state = { ...state, base: withPeoplePatch(state.base, b.people), inputs: b.inputs, log: b.log, notice: null }; reload(); })
        .catch((err) => { state = { ...state, notice: `Couldn’t reset: ${err.message}` }; emit(); });
      return;
    }
    state = { ...state, inputs: {}, log: [], notice: null };
    persist();
    reload();
  },

  /** The saved value of one decision for a room ('' = the whole group), or undefined. */
  saved(key, room = state.room) { return state.actions[room]?.[key]; },

  /** Save one operator decision. Shown at once; on the server the write is
   * debounced per room and key (a dragged slider sends one request), and a
   * refused write rolls back to the last saved value with a notice. Doesn't
   * re-derive figures, so screens keep their local state. */
  act(key, value, { room = state.room, summary = '' } = {}) {
    /* An approval or a rule change from a screen whose refresh failed is not recorded: reload first, decide on what is true now. */
    const held = heldWhenStale(key);
    if (held && state.mode === 'server') {
      const stale = staleRefusal(state.refresh, held);
      if (stale) { state = { ...state, notice: stale }; emit(); void engine.hydrate(); return false; }
    }
    const slot = `${room}/${key}`;
    if (!pending.has(slot)) pending.set(slot, { confirmed: state.actions[room]?.[key], timer: null });
    const p = pending.get(slot);
    state = { ...state, actions: { ...state.actions, [room]: { ...(state.actions[room] || {}), [key]: value } } };
    // The kind of place changes what the room is read as (which levers lead, which calls it gets): re-derive.
    if (key === 'brain.format') reload(); else emit();
    if (state.mode !== 'server') { persist(); pending.delete(slot); return; }
    clearTimeout(p.timer);
    state = { ...state, inflight: { ...state.inflight, [slot]: true } };
    p.timer = setTimeout(() => {
      pending.delete(slot);
      state = { ...state, saving: true }; emit();
      api('/api/actions', { method: 'POST', body: JSON.stringify({ roomId: room, key, value, summary }) })
        .then((r) => {
          /* The room's notebook is settled by the server: it keeps the notes held back from this role and trims what was
             sent to the room left, and replies with the list as this role reads it. When that differs from what was sent,
             and nothing newer was typed since, the screen shows what a reload would. (The call log is not taken back:
             Consultants adds the calls on offer to it whenever it changes, so the sent list stands until a reload.) */
          const settled = SETTLED_KEYS.includes(key) && r && Array.isArray(r.value) && state.actions[room]?.[key] === value && JSON.stringify(r.value) !== JSON.stringify(value);
          state = { ...state, saving: false, inflight: without(state.inflight, slot), saveErrors: without(state.saveErrors, slot), ...(settled ? { actions: { ...state.actions, [room]: { ...(state.actions[room] || {}), [key]: r.value } } } : {}) };
          emit();
        })
        .catch((err) => {
          const roomActs = { ...(state.actions[room] || {}) };
          if (p.confirmed === undefined) delete roomActs[key]; else roomActs[key] = p.confirmed;
          /* What the person tried is kept (saveErrors) so the page can say which change failed and send it again: useSaveState. */
          state = { ...state, saving: false, inflight: without(state.inflight, slot), actions: { ...state.actions, [room]: roomActs }, saveErrors: { ...state.saveErrors, [slot]: { key, room, value, summary, error: err.message, status: err.status ?? null, at: Date.now() } }, notice: `Not saved: ${err.message}` };
          if (key === 'brain.format') reload(); else emit();
        });
    }, 350);
  },

  /** An approved change becomes a guided task: steps to do in the other system, then Done. */
  createTask(approvalId, a, roomId = state.room) {
    const payload = { roomId, approvalId, title: a.title, system: a.system, diff: (a.diff || []).map((row) => row.map((c) => String(c).slice(0, 120))) };
    if (state.mode === 'server') {
      /* The last refresh failed, so this screen is old: refuse here, reload, and let the person approve what is true now. */
      const stale = staleRefusal(state.refresh);
      if (stale) {
        if (typeof a.onError === 'function') a.onError(stale); else state = { ...state, notice: stale };
        emit();
        void engine.hydrate();
        return Promise.resolve(null);
      }
      return api('/api/tasks', { method: 'POST', body: JSON.stringify(payload) })
        .then((b) => { state = { ...state, tasks: b.tasks }; emit(); return b.task; })
        .catch((err) => {
          // A caller that shows the refusal in place (a staffing approval) takes the message; others get the notice.
          if (typeof a.onError === 'function') a.onError(err.message); else state = { ...state, notice: `Task not saved: ${err.message}` };
          emit(); return null;
        });
    }
    const dup = state.tasks.find((t) => t.roomId === roomId && t.approvalId === approvalId && (t.status === 'open' || t.status === 'done'));
    if (dup) return Promise.resolve(dup);
    // In this browser only: the evidence a staffing call rested on travels with its task (on the server it's built there, never sent).
    const task = { id: `local-${Date.now().toString(36)}`, roomId, approvalId, title: a.title, system: a.system, steps: stepsFor(a.system, payload.diff), expect: expectFor(approvalId), status: 'open', createdAt: new Date().toISOString(), ...(a.evidence && typeof a.evidence === 'object' ? { evidence: a.evidence } : {}) };
    state = { ...state, tasks: [task, ...state.tasks] };
    persist(); emit();
    return Promise.resolve(task);
  },

  /** done | reopen | cancel */
  taskAction(id, action) {
    if (state.mode === 'server') {
      /* `was` is the status on this screen: if someone else moved the task since, the server refuses and the list is reloaded. */
      const was = state.tasks.find((t) => t.id === id)?.status;
      return api(`/api/tasks/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ action, ...(was ? { was } : {}) }) })
        .then((b) => { state = { ...state, tasks: b.tasks }; emit(); return b.task; })
        .catch((err) => {
          state = { ...state, notice: `Couldn’t update the task: ${err.message}` }; emit();
          if (err.status === 409) api('/api/tasks').then((b) => { state = { ...state, tasks: b.tasks || [] }; emit(); }).catch(() => { /* the next load brings it */ });
          return null;
        });
    }
    /* The browser-only demo makes the same moves the server allows (lib/data/task-state.js), and no others. */
    const now = state.tasks.find((t) => t.id === id);
    const move = now ? taskMove(now.status, action) : { ok: false, why: 'That task is gone.' };
    if (!move.ok) { state = { ...state, notice: `Couldn’t update the task: ${move.why}` }; emit(); return Promise.resolve(null); }
    const status = move.to;
    state = { ...state, tasks: state.tasks.map((t) => (t.id === id ? { ...t, status, ...(action === 'done' ? { doneAt: new Date().toISOString() } : {}) } : t)) };
    persist(); emit();
    return Promise.resolve(state.tasks.find((t) => t.id === id));
  },

  /**
   * The work list (tasks) and the tests (windows) arrive after the first load. Until they do, a page that reads
   * them says they are loading (`lists.tasks === 'loading'`), and when one fails it says so with Try again
   * (`'error'`, the words in `listErrors`): an empty list that only failed to arrive never reads as a clear day.
   */
  refreshTasks() {
    if (state.mode !== 'server') return Promise.resolve(state.tasks);
    listState('tasks', 'loading');
    return api('/api/tasks').then((b) => { state = { ...state, tasks: b.tasks || [] }; listState('tasks', 'ready'); return state.tasks; })
      .catch((err) => { listState('tasks', 'error', err.message); return null; });
  },
  /** Test windows (server mode only). */
  refreshWindows() {
    if (state.mode !== 'server') return Promise.resolve([]);
    listState('windows', 'loading');
    return api('/api/windows').then((b) => { state = { ...state, windows: b.windows || [] }; listState('windows', 'ready'); return b.windows; })
      .catch((err) => { listState('windows', 'error', err.message); return null; });
  },
  /** A decision that failed to save: send the same value again. */
  retrySave(slot) {
    const f = state.saveErrors[slot];
    if (!f) return false;
    return engine.act(f.key, f.value, { room: f.room, summary: f.summary });
  },
  /** Forget a failed save (the person chose to keep what is saved). */
  dropSave(slot) {
    if (!state.saveErrors[slot]) return;
    const { [slot]: _gone, ...rest } = state.saveErrors;
    state = { ...state, saveErrors: rest };
    emit();
  },
  /** Start a 28-day test on a lever in a room. Resolves to { ok, error? }. */
  startWindow(lever, { roomId = state.room, dish } = {}) {
    if (state.mode !== 'server') return Promise.resolve({ ok: false, error: 'Tests need the server; this preview runs in your browser only.' });
    /* A test is started on the numbers in view: not from a screen whose refresh failed. */
    const stale = staleRefusal(state.refresh, 'test');
    if (stale) { void engine.hydrate(); return Promise.resolve({ ok: false, error: stale }); }
    return api('/api/windows', { method: 'POST', body: JSON.stringify({ roomId, lever, dish }) })
      .then((b) => { state = { ...state, windows: b.windows }; emit(); return { ok: true, window: b.window }; })
      .catch((err) => ({ ok: false, error: err.message }));
  },
  stopWindow(id) {
    return api(`/api/windows/${encodeURIComponent(id)}/stop`, { method: 'POST' })
      .then((b) => { state = { ...state, windows: b.windows }; emit(); return { ok: true }; })
      .catch((err) => ({ ok: false, error: err.message }));
  },

  /** The bell: notifications for this viewer (server mode only). */
  refreshNotes() {
    if (state.mode !== 'server') return;
    api('/api/notifications').then((b) => { state = { ...state, notes: b }; emit(); }).catch(() => { /* best-effort */ });
  },
  markRead(ids) {
    if (state.mode !== 'server') return;
    const all = ids === 'all';
    state = { ...state, notes: { items: state.notes.items.map((n) => (all || ids.includes(n.id) ? { ...n, read: true } : n)), unread: all ? 0 : Math.max(0, state.notes.unread - ids.length) } };
    emit();
    api('/api/notifications', { method: 'POST', body: JSON.stringify({ ids }) }).then((b) => { state = { ...state, notes: b }; emit(); }).catch(() => { /* best-effort */ });
  },

  /** An email the operator asked for (vendor request, GM talking points). No address → a draft. */
  draftEmail(payload) {
    if (state.mode !== 'server') return Promise.resolve({ status: 'local' });
    return api('/api/outbox', { method: 'POST', body: JSON.stringify(payload) }).then((b) => b.email);
  },

  /** Hard reset from the error screen: clears browser storage and reloads the org. */
  hardReset() {
    clearSaved();
    state = { ...INITIAL, version: state.version + 1 };
    try { cvLoad(SEED, 'oakland'); } catch { /* the seed always loads */ }
    emit();
    void engine.hydrate();
  },

  async signOut(reason) {
    try { await authClient.signOut(); } catch { /* ignore */ }
    clearSaved();
    try { clearTenantStorage(window.localStorage); } catch { /* storage blocked */ }
    window.location.assign(reason === 'shared' ? '/login/?reason=shared' : '/login/');
  },
};

export function useEngine() {
  return React.useSyncExternalStore(engine.subscribe, engine.get, engine.server);
}

/** Like useState, but saved: per room (or for the whole group with { group: true },
 * or just for this person with { person: true }),
 * on the server when signed in, else in this browser. set(next, summary) takes a
 * value or an updater, and answers whether the decision was recorded on screen. */
/**
 * Whether a saved decision is on its way, or failed: { saving, error, status, retry, dismiss }. The value the person
 * tried stays in the engine after a failure, so `retry()` sends it again and the page can say which change failed.
 * A 409 (`status`) means a colleague saved a newer version: reload to see it rather than send this one again.
 */
export function useSaveState(key, { group = false, person = false } = {}) {
  const eng = useEngine();
  const room = person ? ME : group ? GROUP : eng.room;
  const slot = `${room}/${key}`;
  const f = eng.saveErrors?.[slot] || null;
  return { saving: !!eng.inflight?.[slot], error: f?.error || null, status: f?.status ?? null, retry: () => engine.retrySave(slot), dismiss: () => engine.dropSave(slot) };
}

export function useSaved(key, initial, { group = false, person = false } = {}) {
  const eng = useEngine();
  const room = person ? ME : group ? GROUP : eng.room;
  const v = eng.actions[room]?.[key];
  const value = v === undefined ? initial : v;
  /* Returns false when the decision was held and not recorded (engine.act refuses a held key while the last refresh
     failed), true otherwise. A caller that says "approved" or "saved" checks it first; one that ignores it is as before. */
  const set = (next, summary) => {
    const cur = engine.saved(key, room);
    return engine.act(key, typeof next === 'function' ? next(cur === undefined ? initial : cur) : next, { room, summary }) !== false;
  };
  return [value, set];
}
