'use client';

import * as React from 'react';

import { backtestDays, covercastRoom, reportStart, seriesFromSample } from '../../lib/data/forecast/index.js';

/**
 * Covercast's day-ahead backtest on a room's own past days, against the usual-night method, worked out in the
 * browser (How We Work on a sample room), on the report period only. Null for a room on its own Toast days (the server holds those) or
 * with too little history.
 * @param {any} room
 */
export function backtestRecord(room) {
  if (!room || room.fromToast) return null;
  try {
    const days = seriesFromSample(room).days;
    // The report period only: the server's pick for this room is made and confirmed on the days before it (B8.1).
    const r = backtestDays(days, 'covers', { from: reportStart(days) });
    const h = r?.horizons?.[1];
    if (!h?.normalDays?.covercast?.n) return null;
    return { days: r.days, from: r.from, through: r.through, cc: h.normalDays.covercast.wape, usual: h.normalDays.current.wape, n: h.normalDays.covercast.n, inside: h.coverage };
  } catch { return null; }
}

/**
 * Covercast for a room, shared by Service and Today so both pages pace from
 * the same forecast: from the server when there is one (the same call the
 * server's checks use), else computed here from the room's data. Null until
 * it's ready, or when there isn't enough history (or `enabled` is false).
 */
/* One forecast per room per data load, shared across pages, so going from
 * Today to Service doesn't compute it twice. Keyed by the room object, which
 * changes whenever the room's data does. */
const LOCAL = new WeakMap();
function localFor(room) {
  if (!room) return null;
  if (LOCAL.has(room)) return LOCAL.get(room);
  let f = null;
  try { const r = covercastRoom(room, { accuracy: false }); f = r.ready ? r : null; } catch { f = null; }
  LOCAL.set(room, f);
  return f;
}

/**
 * Covercast and whether it is still being worked out. The local forecast takes
 * a few hundred milliseconds, so it runs after the page has painted: the page
 * shows at once and fills its forecast in, instead of a blank screen.
 */
export function useCovercastState(room, roomId, useServer, enabled = true) {
  const [srv, setSrv] = React.useState(/** @type {any} */ (undefined));
  // A load that failed is not "not enough history": callers that say why there is no forecast read `failed`.
  const [failed, setFailed] = React.useState(false);
  const [nonce, setNonce] = React.useState(0);
  React.useEffect(() => {
    if (!useServer || !enabled) return undefined;
    let stop = false;
    setSrv(undefined);
    setFailed(false);
    fetch(`/api/forecast?room=${encodeURIComponent(roomId)}&days=14`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((b) => { if (!stop) setSrv(b.forecast?.ready ? b.forecast : false); })
      .catch(() => { if (!stop) { setSrv(false); setFailed(true); } });
    return () => { stop = true; };
  }, [roomId, useServer, enabled, nonce]);
  const cached = !useServer && enabled && room && LOCAL.has(room) ? LOCAL.get(room) : undefined;
  const [local, setLocal] = React.useState(/** @type {any} */ (cached));
  React.useEffect(() => {
    if (useServer || !enabled) { setLocal(null); return undefined; }
    if (room && LOCAL.has(room)) { setLocal(LOCAL.get(room)); return undefined; }
    setLocal(undefined);
    let stop = false;
    // Two frames: let the browser paint the page first, then do the work.
    const raf = requestAnimationFrame(() => setTimeout(() => { if (!stop) setLocal(localFor(room)); }, 0));
    return () => { stop = true; cancelAnimationFrame(raf); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, useServer, enabled, room]);
  const retry = React.useCallback(() => setNonce((n) => n + 1), []);
  if (!enabled) return { cc: null, pending: false, failed: false, retry };
  const v = useServer ? srv : local;
  return { cc: v || null, pending: v === undefined, failed: useServer && failed, retry };
}

/**
 * Covercast for a room, shared by Service and Today so both pages pace from
 * the same forecast: from the server when there is one (the same call the
 * server's checks use), else computed here from the room's data. Null until
 * it's ready, or when there isn't enough history (or `enabled` is false).
 */
export function useCovercast(room, roomId, useServer, enabled = true) {
  return useCovercastState(room, roomId, useServer, enabled).cc;
}
