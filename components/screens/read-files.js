'use client';

/* Dropped files → what they hold, read in a Web Worker with progress and a time-left estimate. Falls back to
 * reading on the page when a worker can't start (an old browser, a test). */
import { readAll } from '../../lib/data/read-all';

/** Seconds left from how far along it is and how long it has taken, or null while too early to say. */
export function timeLeft(frac, elapsedMs) {
  if (!(frac > 0.04) || elapsedMs < 400) return null;
  return Math.max(1, Math.round((elapsedMs / frac) * (1 - frac) / 1000));
}

/** "about 12 seconds left", "about 2 minutes left", or "" while unknown. */
export function sayLeft(s) {
  if (s == null) return '';
  if (s < 5) return 'a few seconds left';
  if (s < 60) return `about ${Math.round(s / 5) * 5 || 5} seconds left`;
  const m = Math.round(s / 60);
  return `about ${m} minute${m === 1 ? '' : 's'} left`;
}

/**
 * @param {File[]} list
 * @param {(p: { frac: number, label: string, left: number|null }) => void} onProgress
 * @returns {Promise<ReturnType<typeof readAll> & { files: { name: string, bytes: number }[], ms: number }>}
 */
export async function readFiles(list, onProgress = () => {}) {
  const started = Date.now();
  const all = [...(list || [])];
  const totalBytes = all.reduce((t, f) => t + (f.size || 0), 0) || 1;
  // Taking the bytes off the disk is quick next to reading them: a tenth of the bar.
  let got = 0;
  const files = [];
  for (const f of all) {
    files.push({ name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) });
    got += f.size || 0;
    const frac = 0.1 * (got / totalBytes);
    onProgress({ frac, label: `Opening ${f.name}`, left: timeLeft(frac, Date.now() - started) });
  }
  const tick = (p) => {
    const frac = p.phase === 'summary' ? 0.85 : 0.1 + 0.7 * (p.done / p.total);
    onProgress({ frac, label: p.phase === 'summary' ? 'Adding up your sales, guests and labor' : 'Reading what each file is', left: timeLeft(frac, Date.now() - started) });
  };
  let out;
  try {
    out = await inWorker(files, tick);
  } catch (e) {
    if (e?.fromWorker) throw e; // the files themselves couldn't be read: reading again here would say the same
    // No worker here: read on the page, after one paint so the bar shows.
    await new Promise((r) => setTimeout(r, 30));
    out = readAll(files, tick);
  }
  // Keep each photo's File, so it can be shrunk and read later.
  out.found.media = (out.found.media || []).map((m) => ({ ...m, file: all.find((f) => f.name === m.name) }));
  onProgress({ frac: 1, label: 'Read', left: 0 });
  return { ...out, files: all.map((f) => ({ name: f.name, bytes: f.size || 0 })), ms: Date.now() - started };
}

function inWorker(files, tick) {
  return new Promise((resolve, reject) => {
    if (typeof Worker === 'undefined') { reject(new Error('no worker')); return; }
    let w;
    try { w = new Worker(new URL('./read-worker.js', import.meta.url), { type: 'module' }); } catch (e) { reject(e); return; }
    w.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === 'progress') tick(m);
      else if (m.type === 'done') { w.terminate(); resolve(m.out); }
      else if (m.type === 'error') { w.terminate(); reject(Object.assign(new Error(m.message), { fromWorker: true })); }
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e?.message || 'worker failed')); };
    w.postMessage({ files });
  });
}
