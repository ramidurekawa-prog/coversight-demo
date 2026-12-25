'use client';

import * as React from 'react';

import { groupFetch } from '../../lib/client/backend.js';
import { useEngine } from '../engine';
import { CV_D } from './core';

/* Tonight as it happens, read the same way by Today and Home. */

/** JSON from one of our own routes, or an error with the server's words. */
export async function call(path, init) {
  const res = await groupFetch(path, { credentials: 'same-origin', headers: { 'content-type': 'application/json' }, ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

/**
 * Tonight, live, for a room on its own data (signed in): asks the server every
 * five minutes while the page is open and visible; the server pulls Toast and
 * 7shifts at most that often and answers from what it stored. save() keeps a
 * manager's own count for while a feed is missing or down.
 */
export function useLive(on) {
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
