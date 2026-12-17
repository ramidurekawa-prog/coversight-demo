'use client';

import { GROUP_HEADER, groupSwitched, handsTo, heldWhenStale, lateResponse, noBackend, showsGroup, staleRefusal } from '../lib/client/backend.js';
import { claimStorage, clearTenantStorage, OWNER_KEY, ownerOf } from '../lib/client/tenant-storage.js';
import { taskMove } from '../lib/data/task-state.js';
import * as React from 'react';

import { applyFormats, savedFormats } from '../lib/ai/brain.js';
import { LINE_KEYS, LINES_MAX } from '../lib/ai/lines.js';
import { applyInputs, KIND_LABEL } from '../lib/data/apply';
import { applyOdds, oddsKey } from '../lib/data/odds.js';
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
/** Values the server settles before storing: the reply's value is shown when it differs from what was sent (sous.notes: settleNotes; billing: stampApproval names who decided and freezes the package). */
const SETTLED_KEYS = ['sous.notes', 'billing'];
/** What a person is told when a saved list they changed was changed by someone else first (the server's 409, server/actions.ts STALE_SAYS). */
export const STALE_NOTICE = 'Someone else changed this while you had it open, so your change was not saved. Their version is showing now: check it, then make your change again.';
const INITIAL = { mode: 'pending', base: SEED, org: null, viewer: null, room: 'oakland', inputs: {}, log: [], actions: {}, versions: null, tasks: [], windows: [], notes: { items: [], unread: 0 }, version: 0, notice: null, saving: false, lists: { tasks: 'idle', windows: 'idle' }, listErrors: {}, saveErrors: {}, inflight: {} };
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
    // A real room's closed tests move its plan's odds (lib/data/odds.js), as on the server.
    cvLoad(applyOdds(applyFormats(applyInputs(state.base, state.inputs), savedFormats(state.actions)), state.windows), state.room);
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
/** One saved value and the version it was read at, put in place (a value of `undefined` takes the key away). */
function withSaved(room, key, value, version) {
  const acts = { ...(state.actions[room] || {}) };
  if (value === undefined) delete acts[key]; else acts[key] = value;
  if (!state.versions) return { actions: { ...state.actions, [room]: acts } };
  const vers = { ...(state.versions[room] || {}) };
  if (version) vers[key] = version; else if (version === null) delete vers[key];
  return { actions: { ...state.actions, [room]: acts }, versions: { ...state.versions, [room]: vers } };
}

/* When the version this tab holds for a room's key was written (the row's own time), where a reply said. */
const writtenAt = new Map();
/* The order things happened in this tab: each load is stamped when it starts, and each key when a reply about it
   (its own save, a refusal, a handed-back version) arrives. A load that started before a key's reply arrived may
   have read the key before that reply's write, so it is not believed over the reply (hydrate). */
let clock = 0;
const landed = new Map();
const timeOf = (at) => { const t = typeof at === 'string' ? Date.parse(at) : NaN; return Number.isNaN(t) ? null : t; };
/** Put one handed-back key in place: its version, and its value when the reply carried one. */
function place(room, key, h) {
  const slot = `${room}/${key}`;
  state = { ...state, ...withSaved(room, key, h.has ? h.value : state.actions[room]?.[key], h.id) };
  if (h.at != null) writtenAt.set(slot, h.at); else writtenAt.delete(slot);
  landed.set(slot, ++clock);
}
/**
 * The saved keys a request of this tab wrote on the server, handed back in its reply (server/actions.ts `handing`:
 * a conversation's taps, notes and calls, a meeting's set-aside findings, Today's queue…): each key's value as this
 * person reads it, its version and when that version was written. The one place they are put in the tab's state,
 * whoever sent the request (the engine's own api(), or a page's groupFetch through lib/client/backend.js handsTo),
 * so the next whole save of the key carries the version the person's own request left and is not refused as stale.
 *  - A version older than the one this tab already holds (a reply that arrived out of order) is dropped.
 *  - A key with a change of its own typed or on its way is not touched here: its version is the one that change was
 *    made from. The handed one waits on the slot and is taken when that save is stored before it (act's reply).
 */
function take(handed) {
  if (state.mode !== 'server' || !isObj(handed) || !isObj(handed.versions)) return;
  let placed = false;
  let derive = false;
  for (const [room, keys] of Object.entries(handed.versions)) {
    if (!isObj(keys)) continue;
    for (const [key, id] of Object.entries(keys)) {
      if (typeof id !== 'string' || !id) continue;
      const slot = `${room}/${key}`;
      const at = timeOf(handed.at?.[room]?.[key]);
      const held = writtenAt.get(slot);
      if (held != null && at != null && at < held) continue;
      const has = isObj(handed.actions?.[room]) && Object.hasOwn(handed.actions[room], key);
      const h = { id, at, has, value: has ? handed.actions[room][key] : undefined };
      const p = pending.get(slot);
      if (p) { p.handed = h; continue; }
      place(room, key, h);
      placed = true;
      derive ||= key === 'brain.format';
    }
  }
  if (derive) reload(); else if (placed) emit();
}
handsTo(take);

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
    throw Object.assign(new Error(body.error || `Request failed (${res.status})`), { status: res.status, code: body.code, reason: body.reason, current: body.current });
  }
  if (body && body.handed) take(body.handed);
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
    const began = ++clock;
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
    /* A decision typed or on its way while this load was read: its place on screen and the version it was changed from are kept below. */
    const waiting = [...pending].filter(([, p]) => p.shown !== undefined).map(([slot, p]) => {
      const i = slot.indexOf('/');
      const [room, key] = [slot.slice(0, i), slot.slice(i + 1)];
      return { room, key, value: p.shown, version: state.versions?.[room]?.[key] ?? null };
    });
    /* A key whose own reply (a save, a refusal, a handed-back version) arrived after this load started: the load may
       have read it before that write was stored, so the reply's value and version stand. If someone else saved after
       it, the next save from here is refused and their value shown, as the rule says. Not in a tab that had no group yet. */
    const was = state.mode === 'server' ? state : null;
    const newer = was ? [...landed].filter(([, seq]) => seq > began).map(([slot]) => {
      const i = slot.indexOf('/');
      const [room, key] = [slot.slice(0, i), slot.slice(i + 1)];
      return { slot, room, key, value: was.actions[room]?.[key], version: was.versions?.[room]?.[key] ?? null };
    }) : [];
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
      /* The version each saved value was read at, by room and key (a server from before versions sends none, and none are sent back). */
      versions: body.versions || null,
      refresh: { failedAt: null, error: null, syncedAt: Date.now() },
    };
    /* Kept with the version it was changed from, never the one just loaded: if a colleague saved in between, its save
       is refused and their value shown, instead of going through on a version the person never saw. */
    // A load says nothing of when each version was written: what was noted before it is dropped, but for the keys kept.
    for (const slot of [...writtenAt.keys()]) if (!newer.some((n) => n.slot === slot)) writtenAt.delete(slot);
    for (const n of newer) state = { ...state, ...withSaved(n.room, n.key, n.value, n.version) };
    for (const w of waiting) state = { ...state, ...withSaved(w.room, w.key, w.value, w.version) };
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

  /** Saved keys a request of this tab wrote on the server, from that request's reply (see `take`). */
  take,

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
   * debounced per room and key (a dragged slider sends one request) and sent
   * with the version the value was read at. A refused write rolls back to the
   * last saved value with a notice; one refused because someone else saved
   * first (409) shows their value instead and says so (`quiet`: without
   * saying so, for a save the screen makes by itself, unless a change the
   * person made was waiting behind it). `add`: the lines this change added to
   * one of the room's line lists (lib/ai/lines.js: a tap, a learn line, a
   * note); the server is then sent the lines, not the list, and adds them
   * to the list as it is stored: no version, never refused as stale, and
   * its reply (the stored list) is shown. Doesn't re-derive
   * figures, so screens keep their local state. */
  act(key, value, { room = state.room, summary = '', quiet = false, add = null } = {}) {
    /* An approval or a rule change from a screen whose refresh failed is not recorded: reload first, decide on what is true now. */
    const held = heldWhenStale(key);
    if (held && state.mode === 'server') {
      const stale = staleRefusal(state.refresh, held);
      if (stale) { state = { ...state, notice: stale }; emit(); void engine.hydrate(); return false; }
    }
    const slot = `${room}/${key}`;
    if (!pending.has(slot)) pending.set(slot, { confirmed: state.actions[room]?.[key], timer: null, sending: false, next: null, shown: undefined, handed: null });
    const p = pending.get(slot);
    p.shown = value;
    state = { ...state, actions: { ...state.actions, [room]: { ...(state.actions[room] || {}), [key]: value } } };
    // The kind of place changes what the room is read as (which levers lead, which calls it gets): re-derive.
    if (key === 'brain.format') reload(); else emit();
    if (state.mode !== 'server') { persist(); pending.delete(slot); return; }
    state = { ...state, inflight: { ...state.inflight, [slot]: true } };
    /* Send this slot's newest value. One request per room and key at a time: the next one waits for this one's reply,
       because it must carry the version that reply hands out (a save sent from the version before would be refused
       as stale by this tab's own save). */
    const send = () => {
      if (p.sending || !p.next) return;
      const { value, summary, quiet, adds } = p.next;
      p.next = null;
      p.sending = true;
      state = { ...state, saving: true }; emit();
      /* The version this value was changed from: the row /api/state or this tab's last save named, or null when nothing
         was stored. A colleague's newer value is not written over: the server refuses (409) and their value is shown. */
      const expected = state.versions ? state.versions[room]?.[key] ?? null : undefined;
      const shown = () => { if (key === 'brain.format') reload(); else emit(); };
      /* A save that did not go in, as useSaveState reads it. `theirs`: refused as stale, and the stored value is already on screen. */
      const refused = (error, status, theirs) => ({ key, room, value, summary, add: adds || null, error, status, theirs, at: Date.now() });
      /* Lines added and nothing else since the last send: the lines go, and the server adds them to the list as stored. */
      api('/api/actions', { method: 'POST', body: JSON.stringify(adds ? { roomId: room, key, add: adds, summary } : { roomId: room, key, value, summary, expected }) })
        .then((r) => {
          /* The room's notebook is settled by the server: it keeps the notes held back from this role and trims what was
             sent to the room left, and replies with the list as this role reads it. When that differs from what was sent,
             and nothing newer was typed since, the screen shows what a reload would. (The call log is not taken back:
             Consultants adds the calls on offer to it whenever it changes, so the sent list stands until a reload.) */
          /* Lines added: the reply is the list as stored (other people's lines too), shown unless something newer was done here since. */
          /* A whole change made here while lines were on their way was made on the list this tab showed, not on the list
             the lines landed in (a colleague's line may be in it). Nothing is merged and nothing of theirs is written
             over: the stored list is shown with its version, and the whole change goes, with the notice. */
          if (adds && p.next && !p.next.adds && Array.isArray(r?.value) && typeof r?.id === 'string') {
            clearTimeout(p.timer); p.timer = null; p.next = null; p.handed = null;
            const at = timeOf(r.at);
            if (at != null) writtenAt.set(slot, at); else writtenAt.delete(slot);
            landed.set(slot, ++clock);
            p.confirmed = r.value;
            state = { ...state, saving: false, inflight: without(state.inflight, slot), ...withSaved(room, key, r.value, r.id), saveErrors: { ...state.saveErrors, [slot]: refused(STALE_NOTICE, 409, true) }, notice: STALE_NOTICE };
            emit();
            return;
          }
          const settled = (adds || SETTLED_KEYS.includes(key)) && r && (Array.isArray(r.value) || (!adds && SETTLED_KEYS.includes(key) && !!r.value && typeof r.value === 'object')) && state.actions[room]?.[key] === value && JSON.stringify(r.value) !== JSON.stringify(value);
          p.confirmed = settled ? r.value : value;
          state = { ...state, saving: false, inflight: p.next ? state.inflight : without(state.inflight, slot), saveErrors: without(state.saveErrors, slot), ...withSaved(room, key, settled ? r.value : state.actions[room]?.[key], typeof r?.id === 'string' ? r.id : undefined) };
          const at = timeOf(r?.at);
          if (at != null) writtenAt.set(slot, at); else writtenAt.delete(slot);
          landed.set(slot, ++clock);
          /* A request of this tab's wrote the key on the server while this save was on its way (take). This save was
             stored, so that write came after it and was made on top of it: its value and version are the newest. */
          const h = p.handed;
          p.handed = null;
          if (h && !p.next && !(h.at != null && at != null && h.at < at)) { if (h.has) p.confirmed = h.value; place(room, key, h); }
          emit();
        })
        .catch((err) => {
          if (err.status === 409 && err.reason === 'stale_version' && err.current) {
            /* Someone else saved this first. Nothing of this tab's was stored, and nothing is merged: the stored value is
               shown with its version, and anything typed on top of the refused value goes with it. The person is told,
               unless the save was one the screen made by itself (`quiet`): there is nothing for them to do again. A change
               of their own waiting behind that save is dropped with it, so then they are told all the same. */
            const silent = quiet && (!p.next || p.next.quiet);
            clearTimeout(p.timer); p.timer = null; p.next = null; p.handed = null;
            writtenAt.delete(slot);
            landed.set(slot, ++clock);
            p.confirmed = err.current.id ? err.current.value : undefined;
            /* Said twice, the one way each (main's page states): the toast, and SaveState beside the control on a page that draws one. */
            state = { ...state, saving: false, inflight: without(state.inflight, slot), ...withSaved(room, key, p.confirmed, err.current.id ?? null), ...(silent ? { saveErrors: without(state.saveErrors, slot) } : { saveErrors: { ...state.saveErrors, [slot]: refused(STALE_NOTICE, 409, true) }, notice: STALE_NOTICE }) };
            shown();
            return;
          }
          /* Refused or not sent. With something newer waiting to go, the screen keeps it (it is sent next); else back to the last saved value. */
          const h = p.next ? null : p.handed;
          p.handed = null;
          if (h?.has) p.confirmed = h.value;
          /* What the person tried is kept (saveErrors) so the page can say which change failed and send it again: useSaveState. */
          state = { ...state, saving: false, inflight: p.next ? state.inflight : without(state.inflight, slot), ...(p.next ? {} : withSaved(room, key, p.confirmed)), saveErrors: { ...state.saveErrors, [slot]: refused(err.message, err.status ?? null, false) }, notice: `Not saved: ${err.message}` };
          if (h) place(room, key, h);
          shown();
        })
        .finally(() => {
          p.sending = false;
          if (p.next && !p.timer) send();
          else if (!p.next && !p.timer && pending.get(slot) === p) pending.delete(slot);
        });
    };
    /* Lines stay lines only while every change waiting to go is one; a whole value typed among them is sent whole (it holds the lines). */
    const lines = Array.isArray(add) && add.length ? add : null;
    const adds = lines && (!p.next || p.next.adds) ? [...(p.next?.adds || []), ...lines] : null;
    /* Quiet only while every change folded into the one waiting was quiet; a person's summary is kept under a quiet change. */
    p.next = { value, summary: summary || p.next?.summary || '', quiet: quiet && (p.next?.quiet ?? true), adds: adds && adds.length <= LINES_MAX && LINE_KEYS.includes(key) ? adds : null };
    clearTimeout(p.timer);
    p.timer = setTimeout(() => { p.timer = null; send(); }, 350);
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

  /**
   * done | partly | reopen | cancel | decline | supersede. On the server the change carries what this screen showed: the status (`was`) and the
   * version the task was read at. A task someone else changed since is refused (409): nothing is merged and nothing
   * is sent again; the list is read again so their version shows, and the refusal is kept in the server's own words
   * for SaveState beside the task (`refuse`).
   */
  taskAction(id, action) {
    if (state.mode === 'server') {
      const cur = state.tasks.find((t) => t.id === id);
      const slot = `${cur?.roomId ?? state.room}/task:${id}`;
      return api(`/api/tasks/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ action, ...(cur?.status ? { was: cur.status } : {}), ...(Number.isInteger(cur?.version) ? { version: cur.version } : {}) }) })
        .then((b) => { state = { ...state, tasks: b.tasks, saveErrors: without(state.saveErrors, slot) }; emit(); return b.task; })
        .catch((err) => {
          // A stale change is said once, beside the row (SaveState), never also as a toast.
          if (err.status !== 409) { state = { ...state, notice: `Couldn’t update the task: ${err.message}` }; emit(); return null; }
          return api('/api/tasks')
            .then((b) => { state = { ...state, tasks: b.tasks || [] }; engine.refuse(`task:${id}`, cur?.roomId ?? state.room, err, true); })
            .catch(() => { engine.refuse(`task:${id}`, cur?.roomId ?? state.room, err, false); })
            .then(() => null);
        });
    }
    /* The browser-only demo makes the same moves the server allows (lib/data/task-state.js), and no others. */
    const now = state.tasks.find((t) => t.id === id);
    const move = now ? taskMove(now.status, action) : { ok: false, why: 'That task is gone.' };
    if (!move.ok) { state = { ...state, notice: `Couldn’t update the task: ${move.why}` }; emit(); return Promise.resolve(null); }
    const status = move.to;
    const reported = action === 'reopen' ? null : { how: action, at: new Date().toISOString() };
    state = { ...state, tasks: state.tasks.map((t) => (t.id === id ? { ...t, status, outcome: { ...(t.outcome || {}), reported }, ...(action === 'done' || action === 'partly' ? { doneAt: new Date().toISOString() } : {}) } : t)) };
    persist(); emit();
    return Promise.resolve(state.tasks.find((t) => t.id === id));
  },

  /**
   * Give an approved change to a person by a date ({ ownerId, name, dueOn }; null ownerId takes it back). On the
   * server the person must have the room and may see the task, and they are told (server/tasks.ts assignTask); a
   * task someone else changed since is refused like any task write. Resolves to { ok, error? }.
   */
  taskOwner(id, { ownerId = null, name = null, dueOn = null } = {}) {
    if (state.mode === 'server') {
      const cur = state.tasks.find((t) => t.id === id);
      return api(`/api/tasks/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ owner: { ownerId, dueOn }, ...(Number.isInteger(cur?.version) ? { version: cur.version } : {}) }) })
        .then((b) => { state = { ...state, tasks: b.tasks }; emit(); return { ok: true }; })
        .catch((err) => {
          if (err.status === 409) void engine.refreshTasks();
          return { ok: false, error: err.message };
        });
    }
    const cur = state.tasks.find((t) => t.id === id);
    if (!cur || !['open', 'done', 'mismatch'].includes(cur.status)) return Promise.resolve({ ok: false, error: 'This change is finished, so it has no owner to change.' });
    state = { ...state, tasks: state.tasks.map((t) => (t.id === id ? { ...t, ownerId, owner: ownerId ? name : null, due: dueOn } : t)) };
    persist(); emit();
    return Promise.resolve({ ok: true });
  },
  /** Remind the person who has a change that isn't made yet (once a day). Resolves to { ok, sent?, error? }. */
  taskNudge(id) {
    if (state.mode !== 'server') return Promise.resolve({ ok: true, sent: true, local: true });
    return api(`/api/tasks/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify({ action: 'nudge' }) })
      .then((b) => ({ ok: true, sent: !!b.sent }))
      .catch((err) => ({ ok: false, error: err.message }));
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
    return api('/api/windows').then((b) => {
      const before = oddsKey(state.windows);
      state = { ...state, windows: b.windows || [] };
      listState('windows', 'ready');
      // A test that closed since the last load moves the plan's odds: derive again, only then.
      if (oddsKey(state.windows) !== before) reload();
      return b.windows;
    })
      .catch((err) => { listState('windows', 'error', err.message); return null; });
  },
  /**
   * A change to a row that is not a saved key (a task, a meeting action) that the server refused because someone else
   * changed the row first. Kept where a saved decision's refusal is, so the page says it the one way (SaveState), in
   * the server's own sentence (`says`). `theirs`: their version is already on screen. Never sent again (retrySave).
   */
  refuse(key, room, err, theirs) {
    state = { ...state, saveErrors: { ...state.saveErrors, [`${room}/${key}`]: { key, room, error: err?.message || 'It wasn’t saved.', says: true, status: err?.status ?? 409, theirs: !!theirs, at: Date.now() } } };
    emit();
  },
  /** A decision that failed to save: send the same value again. */
  retrySave(slot) {
    const f = state.saveErrors[slot];
    /* Refused because someone else saved first: their value stands, and this one is never sent over it. */
    if (!f || f.status === 409) return false;
    return engine.act(f.key, f.value, { room: f.room, summary: f.summary, add: f.add });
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
 * value or an updater, and answers whether the decision was recorded on screen.
 * On the server a save carries the version the value was read at; when someone
 * else saved first it is refused, their value is shown and the person is told
 * (set(next, summary, { quiet: true }) for a save the screen makes by itself:
 * their value is shown and nothing is said; { add: [lines] } when the change
 * only added lines to a line list, lib/ai/lines.js: the lines are sent, not
 * the list, and are never refused as stale). */
/**
 * Whether a saved decision is on its way, or failed: { saving, error, status, retry, dismiss }. The value the person
 * tried stays in the engine after a failure, so `retry()` sends it again and the page can say which change failed.
 * A 409 (`status`) means a colleague saved a newer version: it is never sent again over theirs (retry refuses). With
 * `theirs` the stored value is already on screen with its version (the stale-save rule, act); without it the person reloads.
 * `says`: the error is the server's own sentence for a refused task or meeting action (engine.refuse). `room`: the room
 * of a row that is not the room in view's.
 */
export function useSaveState(key, { group = false, person = false, room: named = null } = {}) {
  const eng = useEngine();
  const room = named ?? (person ? ME : group ? GROUP : eng.room);
  const slot = `${room}/${key}`;
  const f = eng.saveErrors?.[slot] || null;
  return { saving: !!eng.inflight?.[slot], error: f?.error || null, status: f?.status ?? null, theirs: !!f?.theirs, says: !!f?.says, retry: () => engine.retrySave(slot), dismiss: () => engine.dropSave(slot) };
}

export function useSaved(key, initial, { group = false, person = false } = {}) {
  const eng = useEngine();
  const room = person ? ME : group ? GROUP : eng.room;
  const v = eng.actions[room]?.[key];
  const value = v === undefined ? initial : v;
  /* Returns false when the decision was held and not recorded (engine.act refuses a held key while the last refresh
     failed), true otherwise. A caller that says "approved" or "saved" checks it first; one that ignores it is as before. */
  const set = (next, summary, { quiet = false, add = null } = {}) => {
    const cur = engine.saved(key, room);
    return engine.act(key, typeof next === 'function' ? next(cur === undefined ? initial : cur) : next, { room, summary, quiet, add }) !== false;
  };
  return [value, set];
}
