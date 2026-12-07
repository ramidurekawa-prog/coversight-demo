'use client';

/* Data inputs: what the page reads from the server (linked sheets, history),
 * with the browser-only fallback when there's no server. */

import * as React from 'react';

import { engine, useEngine } from '../../engine';
import { currentIds, fingerprint } from '../../../lib/data/page/inputs';
import { groupFetch } from '../../../lib/client/backend.js';

export async function jfetch(url, init) {
  const r = await groupFetch(url, { credentials: 'same-origin', headers: { 'content-type': 'application/json' }, ...init });
  const j = await r.json().catch(() => ({}));
  // The server's stable code (invalid_input, conflict, forbidden…) rides on the error, so a caller can branch without reading the sentence.
  if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { code: j.code ?? null, status: r.status, detail: j });
  return j;
}

/* One key per save a page makes of a room's list: the same rows sent again (a lost answer, a double tap) go under the
 * same key, so the server stores them once; a save that went in, or was refused as stale, ends its key. */
const attempts = new Map();

/**
 * Replace one room's list from a page that edits it in place (Menu's plate cost), the way the Data editor does: with
 * the version of the list on screen and a key for this one save. Server mode only.
 * A colleague saved first (409): nothing is merged and nothing is sent again. Their rows are read in, and the refusal
 * is kept under `slot` in the server's own words for SaveState beside the field. Resolves `{ ok: true, result }` or
 * `{ ok: false, conflict: true, error }`; any other failure throws, as jfetch does.
 */
export async function saveList({ roomId, kind, rows, opts, summary, confirm, slot, provenance = { source: 'grid' } }) {
  const where = `${roomId}/${kind}`;
  const print = `${fingerprint(rows)}:${JSON.stringify(opts ?? null)}`;
  if (attempts.get(where)?.print !== print) attempts.set(where, { print, id: `pg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` });
  /* What this screen shows for the list: its version, or that nobody has saved it yet (then there is no version to
     name, and the server refuses once a colleague's entry is there). */
  const seen = engine.get().inputs?.[roomId]?.[kind];
  try {
    const result = await jfetch('/api/inputs', { method: 'POST', body: JSON.stringify({
      roomId, kind, rows, opts, summary, confirm: confirm || undefined, attempt: attempts.get(where).id,
      expectedVersion: seen?.version ?? undefined, expectedEmpty: seen ? undefined : true, provenance,
    }) });
    attempts.delete(where);
    if (slot) engine.dropSave(`${roomId}/${slot}`);
    await engine.hydrate();
    return { ok: true, result };
  } catch (e) {
    if (e?.status !== 409) throw e;
    attempts.delete(where);
    await engine.hydrate();
    // Their version is on screen only if that read arrived: otherwise SaveState offers Reload.
    const now = engine.get().inputs?.[roomId]?.[kind]?.version;
    const theirs = e.detail?.currentVersion != null ? now === e.detail.currentVersion : !engine.get().refresh?.failedAt;
    if (slot) engine.refuse(slot, roomId, e, theirs);
    return { ok: false, conflict: true, error: e.message };
  }
}

/** Linked sheets for the viewer's rooms (server only). */
export function useLinks(server) {
  const [links, setLinks] = React.useState([]);
  const [ready, setReady] = React.useState(!server);
  React.useEffect(() => {
    if (!server) return;
    let live = true;
    jfetch('/api/inputs/links').then((j) => { if (live) setLinks(j.links || []); }).catch(() => { if (live) setLinks([]); }).finally(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [server]);
  return { links, setLinks, ready };
}

/**
 * The history of commits. On the server: paged, with who made each one and
 * whether it's what the room holds now. In the browser-only preview: the
 * engine's own log, everything by "you".
 */
export function useHistory({ server, roomId, kind }) {
  const eng = useEngine();
  const [state, setState] = React.useState({ entries: [], more: false, canReset: true, loading: server, error: null });
  const load = React.useCallback(async (before) => {
    const q = new URLSearchParams({ limit: '20' });
    if (roomId) q.set('roomId', roomId);
    if (kind) q.set('kind', kind);
    if (before) q.set('before', before);
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const j = await jfetch(`/api/inputs/history?${q}`);
      setState((s) => ({ entries: before ? [...s.entries, ...j.entries] : j.entries, more: j.more, canReset: j.canReset, loading: false, error: null }));
    } catch (e) {
      setState((s) => ({ ...s, loading: false, error: e.message }));
    }
  }, [roomId, kind]);
  React.useEffect(() => { if (server) load(); }, [server, load]);

  if (!server) {
    const cur = currentIds(eng.log);
    const entries = eng.log
      .filter((e) => (!roomId || e.room === roomId) && (!kind || e.kind === kind))
      .map((e) => ({ ...e, current: cur.has(e.id), by: { kind: 'you', name: 'You' } }));
    return { entries, more: false, canReset: true, loading: false, error: null, loadMore: () => {}, reload: () => {} };
  }
  const last = state.entries[state.entries.length - 1];
  return { ...state, loadMore: () => last && load(last.createdAt), reload: () => load() };
}

/** Undo one entry. The engine does it when the entry is in its recent log; older ones go straight to the server. */
export async function undoEntry(id) {
  const eng = engine.get();
  if (eng.mode !== 'server' || eng.log.some((e) => e.id === id)) { engine.undo(id); return; }
  await jfetch(`/api/inputs/${encodeURIComponent(id)}/undo`, { method: 'POST' });
  await engine.hydrate();
}

/**
 * Go back to an older entry: undo every later live entry for the same room and
 * kind, newest first, so that one is what the room holds again. `later` is
 * those entries, newest first.
 */
export async function goBackTo(later) {
  const eng = engine.get();
  if (eng.mode !== 'server') { for (const e of later) engine.undo(e.id); return; }
  for (const e of later) await jfetch(`/api/inputs/${encodeURIComponent(e.id)}/undo`, { method: 'POST' });
  await engine.hydrate();
}
