/* Reads dropped files off the page's thread (lib/data/read-all.js), so a 13-week Toast export never freezes the
 * screen and the progress bar keeps moving. Posts { type: 'progress' } as it goes and one { type: 'done' } or
 * { type: 'error' } at the end. */
import { readAll } from '../../lib/data/read-all.js';

self.onmessage = (e) => {
  try {
    const out = readAll(e.data.files, (p) => self.postMessage({ type: 'progress', ...p }));
    self.postMessage({ type: 'done', out });
  } catch (err) {
    self.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
