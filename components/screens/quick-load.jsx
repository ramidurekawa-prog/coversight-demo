'use client';

/* Load everything at once. Drop every file you have (a Toast export zip, Toast Web reports, a 7shifts schedule,
 * supplier invoices, counts, plate costs): each is read in the background with a bar and the time left, what each
 * one is gets worked out, and one button loads every file that passes the same checks the review panel runs.
 * Anything that needs a person says why in one line and opens in place. The next upload only needs the new days:
 * the server keeps the days it was given (POST /api/inputs/pos-days). */
import * as React from 'react';

import { Button, RowMark } from '../kit';
import { CV_D, CV_ROOM, Callout } from './core';
import { engine, useEngine } from '../engine';
import { KINDS, SCHEMAS } from '../../lib/data/ingest';
import { planBatch } from '../../lib/data/setup-batch';
import { storageClaimed } from '../../lib/client/tenant-storage';
import { readFiles, sayLeft } from './read-files';
import { loadPlan } from './load-plan';
import q from './quick-load.module.css';

const LAST = (room) => `cv-last-upload:${room}`;
/** What this browser last loaded for a room: when, and which files. */
export function lastUpload(room) {
  if (!storageClaimed()) return null;
  try { return JSON.parse(window.localStorage.getItem(LAST(room)) || 'null'); } catch { return null; }
}
function rememberUpload(room, rec) { try { window.localStorage.setItem(LAST(room), JSON.stringify(rec)); } catch { /* not kept */ } }

const secs = (ms) => (ms < 1000 ? 'under a second' : ms < 60_000 ? `${Math.round(ms / 1000)} seconds` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);
const day = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/* The page remounts on every save (and a load is several saves), so the whole job lives here, per room, and every
   mounted copy draws from it: a load started before a remount still shows its bar and how it went after. */
const job = { room: null, read: null, picks: {}, done: null, bar: null, err: null, marks: {} };
const subs = new Set();
const setJob = (patch) => { Object.assign(job, patch); subs.forEach((f) => f()); };

/**
 * @param {{ files?: File[]|null, onReview?: (seed: any) => void, onPhotos?: (files: File[]) => void, onDone?: () => void, doneLabel?: string, compact?: boolean, onBusy?: () => void }} p
 */
export function QuickLoad({ files = null, onReview, onPhotos, onDone, doneLabel = 'Done', compact = false, onBusy }) {
  const eng = useEngine();
  const server = eng.mode === 'server';
  const room = CV_D.id;
  const [, redraw] = React.useReducer((n) => n + 1, 0);
  React.useEffect(() => { subs.add(redraw); return () => { subs.delete(redraw); }; }, []);
  if (job.room !== room && !job.bar) Object.assign(job, { room, read: null, picks: {}, done: null, err: null, marks: {} });
  const { read, picks, done, bar, err, marks } = job;
  const setRead = (v) => setJob({ read: v, room });
  const setPicks = (v) => setJob({ picks: v });
  const setDone = (v) => setJob({ done: v, room });
  const setBar = (v) => setJob({ bar: v });
  const setErr = (v) => setJob({ err: v });
  const setMarks = (f) => setJob({ marks: typeof f === 'function' ? f(job.marks) : f });
  const [over, setOver] = React.useState(false);
  const [last, setLast] = React.useState(null);
  const ref = React.useRef(null);
  React.useEffect(() => { setLast(lastUpload(room)); }, [room, done]);

  const plan = React.useMemo(() => {
    if (!read) return null;
    const st = engine.get();
    try { return planBatch({ found: read.found, base: st.base, inputs: st.inputs, roomId: room, picks, keepsDays: server }); } catch (e) { return { error: e.message }; }
  }, [read, picks, room, server, eng.version]); // eslint-disable-line react-hooks/exhaustive-deps

  const take = async (list) => {
    const all = [...(list || [])];
    if (!all.length || bar) return;
    setJob({ err: null, done: null, marks: {}, picks: {} });
    setBar({ what: 'read', frac: 0.01, label: 'Opening your files', left: null });
    try {
      const r = await readFiles(all, (p) => setBar({ what: 'read', ...p }));
      setRead(r);
    } catch (e) { setErr(`Couldn’t read those files: ${e.message}`); } finally { setBar(null); if (ref.current) ref.current.value = ''; }
  };
  const took = React.useRef(null);
  React.useEffect(() => { if (files?.length && took.current !== files) { took.current = files; take(files); } }, [files]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = async () => {
    if (!plan?.ready?.length || bar) return;
    setErr(null);
    onBusy?.(); // where it sits keeps it open until the person has seen how it went
    setBar({ what: 'load', frac: 0.01, label: 'Starting', left: null });
    try {
      const out = await loadPlan({ plan, read, roomId: room, server, onProgress: (p) => setBar({ what: 'load', ...p }), onItem: (id, r) => setMarks((m) => ({ ...m, [id]: r })) });
      const ok = plan.ready.filter((i) => out.results[i.id]?.ok);
      // What still needs a look is the plan as loaded: worked out again now, the files just loaded would be in it.
      const look = plan.look;
      const rec = { at: new Date().toISOString(), files: read.files.map((f) => f.name), loaded: ok.map((i) => i.title), readMs: read.ms, loadMs: out.ms };
      rememberUpload(room, rec);
      setDone({ ...rec, look, failed: plan.ready.filter((i) => !out.results[i.id]?.ok).map((i) => ({ title: i.title, msg: out.results[i.id]?.msg })) });
    } catch (e) { setErr(e.message); } finally { setBar(null); }
  };
  const clear = () => setJob({ read: null, done: null, marks: {}, picks: {}, err: null });

  const pct = bar ? Math.round(bar.frac * 100) : 0;
  const fileCount = read?.files?.length || 0;
  const loadable = plan?.ready?.length || 0;

  return (
    <div className={q.wrap} data-quick-load={bar ? bar.what : done ? 'done' : read ? 'plan' : 'idle'}>
      {bar && (
        <div className={q.bar} role="status" aria-live="polite">
          <div className={q.barTop}><b>{bar.what === 'read' ? 'Reading your files' : 'Loading into'} {bar.what === 'load' ? CV_ROOM.short : ''}</b><span>{sayLeft(bar.left)}</span></div>
          <div className={q.track} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={bar.label}><span className={q.fill} style={{ width: `${Math.max(3, pct)}%` }} /></div>
          <span className={q.small}>{bar.label}</span>
        </div>
      )}

      {!bar && !read && !done && (
        <>
          <div role="button" tabIndex={0} aria-label="Drop all your files here, or press Enter to choose them" className={`${q.drop} ${over ? q.over : ''}`}
            onClick={() => ref.current?.click()} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ref.current?.click(); } }}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files); }}>
            <span className={q.dropTitle}>{over ? 'Let go to read them' : 'Drop all your files here'}</span>
            <span className={q.dropSub}>All of them at once: a Toast export zip or Toast reports, your 7shifts schedule, supplier invoices, counts and plate costs. Or click to choose.</span>
          </div>
          <input ref={ref} type="file" multiple onChange={(e) => take(e.target.files)} style={{ display: 'none' }} aria-hidden="true" tabIndex={-1} />
          {last && <span className={q.again}>Last upload <b>{day(last.at)}</b>: {last.files.length} file{last.files.length === 1 ? '' : 's'}. Drop this week’s files: the weeks before are kept.</span>}
        </>
      )}

      {err && <Callout tone="bad" icon="CircleX">{err}</Callout>}

      {!bar && read && !done && plan && (plan.error ? <Callout tone="bad" icon="CircleX">{plan.error}</Callout> : (
        <>
          <div className={q.head}>
            <span className={q.headline}>{loadable ? `${loadable} of ${plan.items.filter((i) => i.state !== 'joined').length} ready to load` : 'Nothing is ready to load yet'}</span>
            <span className={q.sub}>Read {fileCount} file{fileCount === 1 ? '' : 's'} in {secs(read.ms)}. Every file goes through the same checks as one at a time.</span>
          </div>
          <ul className={q.list} aria-label="What’s in your files">
            {plan.items.map((i) => <PlanRow key={i.id} item={i} mark={marks[i.id]} picks={picks} setPicks={setPicks} onReview={onReview} onPhotos={onPhotos} />)}
          </ul>
          <div className={q.actions}>
            <Button disabled={!loadable} onClick={load}>{loadable ? `Load ${loadable} file${loadable === 1 ? '' : 's'}` : 'Load'}</Button>
            <Button variant="ghost" onClick={clear}>Start over</Button>
          </div>
          {plan.look.length > 0 && loadable > 0 && <span className={q.small}>The ones that need a look can be fixed after: loading the rest doesn’t wait for them.</span>}
        </>
      ))}

      {!bar && done && (
        <>
          <div className={q.done} role="status">
            <b>{done.loaded.length ? `Loaded ${done.loaded.length} file${done.loaded.length === 1 ? '' : 's'} into ${CV_ROOM.short}` : 'Nothing was loaded'}</b>
            <span className={q.sub}>{done.loaded.join(' · ')}</span>
            <span className={q.small}>Read in {secs(done.readMs)}, loaded in {secs(done.loadMs)}. Next time, drop only the new week: what’s here is kept.</span>
          </div>
          {done.failed.map((f) => <Callout key={f.title} tone="warn" icon="TriangleAlert"><b>{f.title}</b>: {f.msg}</Callout>)}
          {done.look?.length > 0 && (
            <ul className={q.list} aria-label="Still needs a look">
              {done.look.map((i) => <PlanRow key={i.id} item={i} picks={picks} setPicks={setPicks} onReview={onReview} onPhotos={onPhotos} />)}
            </ul>
          )}
          <div className={q.actions}>
            {onDone && <Button onClick={onDone}>{doneLabel}</Button>}
            <Button variant={onDone ? 'ghost' : 'secondary'} onClick={clear}>Load more files</Button>
          </div>
        </>
      )}
      {compact ? null : !bar && !read && !done && !server && <span className={q.small}>In this browser-only preview, files are kept in this browser.</span>}
    </div>
  );
}

/* "Export.zip › A.csv, Export.zip › B.csv" → "Export.zip · 2 files". */
function shortSource(src) {
  const parts = String(src || '').split(', ');
  const zip = parts[0].split(' › ')[0];
  return parts.length > 1 && parts.every((x) => x.startsWith(`${zip} › `)) ? `${zip} · ${parts.length} files` : src;
}

function PlanRow({ item: i, mark, picks, setPicks, onReview, onPhotos }) {
  const ready = i.state === 'ready';
  const state = mark ? (mark.ok ? 'Loaded' : mark.look ? 'Needs a look' : 'Not loaded') : ready ? 'Ready' : i.state === 'joined' ? 'Added to another' : i.state === 'skip' ? 'Left out' : 'Needs a look';
  const tone = mark ? (mark.ok ? q.ready : q.look) : ready || i.state === 'joined' ? q.ready : i.state === 'skip' ? q.skip : q.look;
  const pickable = i.state === 'look' && !i.media && /Pick/.test(i.why || '');
  return (
    <li className={q.item} data-plan={i.state}>
      <span className={q.mark}><RowMark name={mark?.ok || (!mark && (ready || i.state === 'joined')) ? 'Check' : undefined} color={mark?.ok || ready || i.state === 'joined' ? 'var(--success-600)' : i.state === 'skip' ? 'var(--fg-3)' : 'var(--warning-600)'} /></span>
      <span className={q.what}>
        <b>{i.title}{ready && i.n ? ` · ${i.n.toLocaleString('en-US')} ${i.unit}` : ''}</b>
        <span className={q.file}>{shortSource(i.source)}</span>
        {i.detail && <span className={q.note}>{i.detail}</span>}
        {(i.notes || []).map((n) => <span key={n} className={q.note}>{n}</span>)}
        {(i.checks || []).length > 0 && <span className={q.note}>Columns: {i.checks.join(', ')}.</span>}
        {(mark && !mark.ok) ? <span className={q.why}>{mark.msg}</span> : i.why && i.state !== 'joined' ? <span className={i.state === 'skip' ? q.bad : q.why}>{i.why}</span> : i.why ? <span className={q.note}>{i.why}</span> : null}
        {pickable && (
          <select className="input" style={{ width: 'auto', maxWidth: '100%', marginTop: 4 }} value={picks[i.source] ?? ''} aria-label={`What ${i.source} is`}
            onChange={(e) => setPicks({ ...picks, [i.source]: e.target.value || undefined })}>
            <option value="">What is this?</option>
            {KINDS.map((k) => <option key={k} value={k}>{SCHEMAS[k].title}</option>)}
          </select>
        )}
      </span>
      <span className={`${q.state} ${tone}`}>
        {i.state === 'look' && i.seed && onReview && !pickable ? <Button size="sm" variant="secondary" onClick={() => onReview({ ...i.seed, via: 'file', id: `${i.source}-${Date.now()}` })}>Fix</Button>
          : i.state === 'look' && i.media?.file && onPhotos ? <Button size="sm" variant="secondary" onClick={() => onPhotos([i.media.file])}>Read it</Button>
            : state}
      </span>
    </li>
  );
}
