'use client';

/* Save every ready item of a plan (lib/data/setup-batch.js), in order, through the same routes the review panel
 * uses. Toast exports go as business days in batches (POST /api/inputs/pos-days) so the server keeps them and the
 * next upload only needs the new days. Each item ends ok, or failed with the server's words; a save the server
 * wants a yes for is handed back as "needs a look", never confirmed here. */
import { engine } from '../engine';
import { appendsKind, mergeRows } from '../../lib/data/page/inputs';
import { batches } from '../../lib/data/upload-days';
import { jfetch } from './pages/inputs-data';
import { timeLeft } from './read-files';

const attemptId = () => `ld-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * @param {{ plan: any, read: any, roomId: string, server: boolean, onProgress?: (p: { frac: number, label: string, left: number|null }) => void, onItem?: (id: string, r: { ok: boolean, msg?: string, look?: boolean }) => void }} a
 */
export async function loadPlan({ plan, read, roomId, server, onProgress = () => {}, onItem = () => {} }) {
  const started = Date.now();
  const ready = plan.items.filter((i) => i.state === 'ready');
  const toastDays = ready.some((i) => i.kind === 'toast') && server ? batches(read.days || []) : [];
  // One step per batch of days and one per other file: the bar moves at the pace of the slowest part.
  const steps = toastDays.length + ready.filter((i) => i.kind !== 'toast').length + (server ? 1 : 0) || 1;
  let step = 0;
  const tick = (label) => { step++; const frac = Math.min(0.99, step / steps); onProgress({ frac, label, left: timeLeft(frac, Date.now() - started) }); };
  onProgress({ frac: 0.01, label: 'Starting', left: null });
  const results = {};
  for (const item of ready) {
    try {
      if (item.kind === 'toast') {
        const s = read.found.toastSummary;
        if (server) {
          for (const [i, days] of toastDays.entries()) {
            const last = i === toastDays.length - 1;
            await jfetch('/api/inputs/pos-days', { method: 'POST', body: JSON.stringify({ roomId, days, final: last, ...(last ? { files: read.files, attempt: attemptId(), ...(read.tickets ? { tickets: read.tickets } : {}) } : {}) }) });
            tick(`Saving Toast days ${days[0].day} to ${days.at(-1).day}`);
          }
        } else {
          engine.commit('toast', roomId, [s], `${s.weeksCovered} weeks to ${s.end}: ${s.counted.recipes} dishes, ${s.counted.employees} people`);
        }
      } else if (server) {
        const live = engine.get().inputs[roomId]?.[item.kind];
        await jfetch('/api/inputs', { method: 'POST', body: JSON.stringify({
          roomId, kind: item.kind, rows: item.rows, attempt: attemptId(),
          expectedVersion: live?.version ?? undefined, expectedEmpty: live ? undefined : true,
          // The plan named every column read by an alias before the one tap that loads it.
          mappingConfirmed: item.mapping ? true : undefined,
          provenance: { source: 'file', file: String(item.source).slice(0, 300), ...(item.mapping ? { mapping: Object.fromEntries(Object.entries(item.mapping).filter(([h]) => !h.startsWith('\u0000')).map(([h, k]) => [h.slice(0, 120), k])) } : {}) },
        }) });
        tick(`Saved ${item.title.toLowerCase()}`);
      } else {
        const prior = engine.get().inputs[roomId]?.[item.kind]?.rows || [];
        const rows = mergeRows(item.kind, appendsKind(item.kind, null) ? prior : [], item.rows).rows;
        engine.commit(item.kind, roomId, rows, `From ${item.source}`);
        tick(`Saved ${item.title.toLowerCase()}`);
      }
      results[item.id] = { ok: true };
    } catch (e) {
      const msg = e?.message || 'Not saved';
      results[item.id] = { ok: false, msg, look: /confirm|Looks like|conflict|colleague|stale/i.test(msg) || e?.code === 'conflict' };
    }
    onItem(item.id, results[item.id]);
  }
  if (server) { await engine.hydrate().catch(() => null); tick('Your numbers are ready'); }
  onProgress({ frac: 1, label: 'Done', left: 0 });
  return { results, ms: Date.now() - started };
}
