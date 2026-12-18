/**
 * Everything dropped at once, read: what each table is (lib/data/sniff.js), the Toast summary when Toast exports
 * are among them (lib/data/toast.js), and those exports as business days to keep on the server
 * (lib/data/upload-days.js). Runs in a Web Worker (components/screens/read-worker.js) so the page stays alive on
 * a 60 MB export, or on the page itself where a worker can't start. Pure JS.
 *
 * The raw export rows are not handed back: only the summary and the days, which is all anything downstream reads.
 */
import { route } from './sniff.js';
import { summarizeToast } from './toast.js';
import { exportDays } from './upload-days.js';

/**
 * @param {{ name: string, bytes?: Uint8Array, text?: string, type?: string }[]} files
 * @param {(p: { phase: 'read'|'summary', done: number, total: number }) => void} [onProgress] done/total in bytes while reading
 */
export function readAll(files, onProgress = () => {}) {
  const sizes = files.map((f) => f.bytes?.length ?? (f.text || '').length);
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  let done = 0;
  onProgress({ phase: 'read', done: 0, total });
  const r = route(files, { onFile: (i) => { done += sizes[i]; onProgress({ phase: 'read', done, total }); } });
  let toastSummary = null, days = [], tickets = null;
  if (r.toast.length) {
    onProgress({ phase: 'summary', done: total, total });
    toastSummary = summarizeToast(r.toast);
    if (toastSummary.ok) {
      days = exportDays(r.toast);
      tickets = toastSummary.toast?.tickets ?? null;
    }
  }
  const toast = r.toast.map((t) => ({ source: t.source, kind: t.kind, name: t.name, n: t.rows.length, ...(t.from ? { from: t.from } : {}), ...(t.notes ? { notes: t.notes } : {}) }));
  return { found: { ...r, toast, toastSummary }, days, tickets, bytes: total };
}
