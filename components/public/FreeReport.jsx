'use client';

import { strFromU8, unzipSync } from 'fflate';
import { useMemo, useRef, useState } from 'react';

import { Claim } from '../claim-chip';
import { auditFacts, auditRoom } from '../../lib/data/audit.js';
import { money } from '../../lib/data/model.js';
import s from './public.module.css';

/* The free Profitability Audit as a page anyone may open (/report): the owner drops their Toast data exports,
   the report is worked out in this browser by the app's own reader, model and findings (lib/data/audit.js),
   and nothing is uploaded. Every dollar carries its claim; nothing is called saved. */

const MAX_BYTES = 60 * 1024 * 1024;
const $ = (n) => money(Math.round(n));

/** Every CSV in what was dropped, as text: plain CSVs and the CSVs inside a zip (one level of folders, as Toast's export unpacks). */
async function textsOf(fileList) {
  const out = [];
  const skipped = [];
  for (const f of Array.from(fileList || [])) {
    if (f.size > MAX_BYTES) { skipped.push(`${f.name} (over 60 MB)`); continue; }
    if (/\.zip$/i.test(f.name)) {
      try {
        const entries = unzipSync(new Uint8Array(await f.arrayBuffer()), { filter: (e) => /\.csv$/i.test(e.name) && !/(^|\/)(__MACOSX|\.)/.test(e.name) && e.originalSize <= MAX_BYTES });
        for (const [name, bytes] of Object.entries(entries)) out.push({ name: name.split('/').pop(), text: strFromU8(bytes) });
      } catch { skipped.push(`${f.name} (could not be opened)`); }
    } else if (/\.(csv|txt)$/i.test(f.name)) out.push({ name: f.name, text: await f.text() });
    else skipped.push(f.name);
  }
  return { texts: out, skipped };
}

/** "up to $515" when the low end is zero, "$80 to $120" for a real range, else the figure. */
function range(c) {
  if (c.low == null) return $(c.weekly);
  if (c.low <= 0) return `up to ${$(c.high)}`;
  return `${$(c.low)} to ${$(c.high)}`;
}

/** @param {{ visits?: boolean }} props `visits`: a visit can be asked for (server/visits.ts). */
export function FreeReport({ visits = false }) {
  const [name, setName] = useState('');
  const [run, setRun] = useState(/** @type {any} */ (null));
  const [state, setState] = useState(/** @type {'idle' | 'reading' | 'done' | 'failed'} */ ('idle'));
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const [shortHour, setShortHour] = useState('');
  const [idleHour, setIdleHour] = useState('');
  const input = useRef(/** @type {HTMLInputElement | null} */ (null));

  const costs = Number(shortHour) > 0 && Number(idleHour) > 0 ? { shortHour: Number(shortHour), idleHour: Number(idleHour) } : null;
  const label = name.trim() || 'Your restaurant';
  const facts = useMemo(() => (run?.ok ? auditFacts(run, { name: label, costs }) : null), [run, label, costs?.shortHour, costs?.idleHour]); // eslint-disable-line react-hooks/exhaustive-deps

  async function read(fileList) {
    setState('reading'); setError('');
    const { texts, skipped } = await textsOf(fileList);
    if (!texts.length) {
      setState('failed');
      setError(skipped.length ? `None of these are Toast export files: ${skipped.join(', ')}. Drop the CSV files (or the zip) from your Toast data export.` : 'Nothing was dropped.');
      return;
    }
    // Let the "Reading" state paint before the model runs.
    await new Promise((r) => setTimeout(r, 30));
    try {
      const r = auditRoom(texts, { name: label });
      if (!r.ok) { setState('failed'); setError(`${r.error || 'These files could not be read.'}${r.unknown?.length ? ` Not recognised: ${r.unknown.join(', ')}.` : ''}`); return; }
      setRun(r); setState('done');
    } catch {
      setState('failed'); setError('Something in these files could not be read. Nothing was sent anywhere. Try the CSV files one by one, or send them to us and we will run the report with you.');
    }
  }

  if (state !== 'done' || !facts) {
    return (
      <>
        <section className="cv-col" style={{ gap: 16 }} aria-labelledby="fr-drop">
        <h2 id="fr-drop" className={s.h2}>Drop your Toast export</h2>
        <label className={s.field} style={{ maxWidth: 360 }}>Restaurant name (only shown on your report)
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoComplete="organization" placeholder="Your restaurant" />
        </label>
        <div
          className={s.drop}
          data-over={over}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); read(e.dataTransfer.files); }}
        >
          <p className={s.h3}>{state === 'reading' ? 'Reading your files…' : 'Drop the CSV files or the zip here'}</p>
          <p className={s.p}>OrderDetails.csv is the one that matters most. Add TimeEntries.csv for labor, ItemSelectionDetails.csv for dishes, and KitchenTimings.csv if you have it.</p>
          <input ref={input} type="file" multiple accept=".csv,.zip,text/csv,application/zip" className="sr-only" onChange={(e) => read(e.target.files)} aria-label="Choose your Toast export files" />
          <button type="button" className="btn btn-primary" onClick={() => input.current?.click()} disabled={state === 'reading'} aria-busy={state === 'reading'}>
            {state === 'reading' ? 'Reading…' : 'Choose files'}
          </button>
          <p className={s.note}>Your files stay on this computer. The report is worked out in this browser window and nothing is uploaded or saved.</p>
        </div>
        {state === 'failed' && <p role="alert" data-report="error" className="cv-small" style={{ margin: 0, color: 'var(--error-600)' }}>{error}</p>}
      </section>
      <section id="files" className="cv-card" aria-labelledby="fr-how">
        <h2 id="fr-how" className={s.h3}>Don’t have the files yet?</h2>
        <ol className={s.list}>
          <li>Ask Toast Customer Care to turn on data exports for your restaurant. Toast has to do this part.</li>
          <li>Then find them in Toast Web under Reports, Settings, Data Exports. You need OrderDetails, TimeEntries, ItemSelectionDetails and, if you have it, KitchenTimings.</li>
          <li>Toast makes one set a day and keeps each for 7 days, so ask Customer Care for your past weeks too. 4 weeks is enough to find the first leaks. About 10 lets us replay your staffing.</li>
        </ol>
        <div className={s.ctas}><a className="btn btn-secondary" href={visits ? '/visit/' : '/login/?step=look'}>{visits ? 'Get them with our help' : 'Try the sample restaurant instead'}</a></div>
      </section>
      </>
    );
  }

  const f = facts;
  return (
    <>
      <section className="cv-col" style={{ gap: 8 }} aria-labelledby="fr-title">
        <h2 id="fr-title" className={s.h1}>Profitability report: {f.name}</h2>
        <p className={s.p}>From your Toast export: {f.weeks} week{f.weeks === 1 ? '' : 's'} of data, ending {f.end}. Every dollar is a potential, not a saving, and says how sure we are.</p>
        <div className={`${s.ctas} ${s.noprint}`}>
          <button type="button" className="btn btn-secondary" onClick={() => window.print()}>Print or save as PDF</button>
          <button type="button" className="btn btn-ghost" onClick={() => { setRun(null); setState('idle'); }}>Use other files</button>
        </div>
      </section>

      <section className="cv-card" aria-labelledby="fr-leak">
        <div className="cv-card-head"><h3 id="fr-leak" className={s.h3}>Where money is leaking</h3>{f.findings.length > 0 && <Claim k={f.findings[0].claimKey} />}</div>
        {f.findings.length ? (
          <>
            <div className={s.big}><span className={`cv-fig lg ${s.good}`}>up to {$(f.total)}</span><span className="cv-small cv-muted">a week of potential across {f.findings.length} finding{f.findings.length === 1 ? '' : 's'}, if they don’t overlap</span></div>
            <div>
              {f.findings.map((c) => (
                <div key={c.id} className={s.row}>
                  <span className={s.h3} style={{ fontSize: 'var(--text-sm)' }}>{c.title}</span>
                  <span className={`${s.fig} ${s.good}`}>{range(c)}<span className="cv-small cv-muted"> /wk</span></span>
                  <span className={s.p} style={{ gridColumn: '1 / -1' }}>{c.why} <Claim k={c.claimKey} /></span>
                </div>
              ))}
            </div>
          </>
        ) : <p className={s.p}>Nothing in these files is big enough to put a dollar on yet. The last section says what would let us look further.</p>}
        {f.others.length > 0 && <p className={s.p}>Also worth a look: {f.others.join('; ')}.</p>}
      </section>

      <section className="cv-card" aria-labelledby="fr-check">
        <h3 id="fr-check" className={s.h3}>Check our numbers against Toast</h3>
        {f.check ? (
          <>
            <p className={s.p}>Open Toast’s Sales Summary for <strong>{f.check.label}</strong>. If net sales match to the dollar, everything here is built on the same numbers Toast shows you.</p>
            <table className={s.table}>
              <tbody>
                <tr><th scope="row">Net sales</th><td>{money(f.check.net, { cents: true })}</td></tr>
                <tr><th scope="row">Guests</th><td>{f.check.covers ?? 'not in these files'}</td></tr>
                <tr><th scope="row">Hourly labor</th><td>{f.check.labour == null ? 'needs TimeEntries.csv' : money(f.check.labour, { cents: true })}</td></tr>
              </tbody>
            </table>
            <Claim k="obs" label="Read from your Toast files" />
          </>
        ) : <p className={s.p}>There isn’t a complete week in these files to check yet.</p>}
      </section>

      <section className="cv-card" aria-labelledby="fr-staff">
        <div className="cv-card-head"><h3 id="fr-staff" className={s.h3}>Staffing: your past shifts, replayed</h3><Claim k="sim" /></div>
        {f.staffing.state === 'shown' ? (
          <>
            <div className={s.big}>
              <span className={`cv-fig lg ${f.staffing.point > 0 ? s.good : ''}`}>{$(Math.abs(f.staffing.point))}</span>
              <span className="cv-small cv-muted">{f.staffing.point >= 0 ? 'less' : 'more'} a month if servers had been sized from Covercast’s forecast. Range: {f.staffing.low < 0 ? `${$(-f.staffing.low)} more` : `${$(f.staffing.low)} less`} to {f.staffing.high < 0 ? `${$(-f.staffing.high)} more` : `${$(f.staffing.high)} less`}.</span>
            </div>
            <p className={s.p}>{f.staffing.basis}</p>
            <ul className={s.list}>{f.staffing.caveats.map((c) => <li key={c}>{c}</li>)}</ul>
          </>
        ) : <p className={s.p}>{f.staffing.text}</p>}
        {f.staffing.state !== 'short' && (
          <div className={`${s.costs} ${s.noprint}`}>
            <label className={s.field}>What an hour one server short costs you ($)
              <input className="input cv-num" inputMode="decimal" value={shortHour} onChange={(e) => setShortHour(e.target.value.replace(/[^\d.]/g, ''))} placeholder="e.g. 40" />
            </label>
            <label className={s.field}>What an idle server-hour costs you ($)
              <input className="input cv-num" inputMode="decimal" value={idleHour} onChange={(e) => setIdleHour(e.target.value.replace(/[^\d.]/g, ''))} placeholder="Wage plus payroll costs" />
            </label>
          </div>
        )}
      </section>

      <section className="cv-card" aria-labelledby="fr-more">
        <h3 id="fr-more" className={s.h3}>What would let us find more</h3>
        <ul className={s.list}>{f.needs.map((n) => <li key={n}>{n}</li>)}</ul>
      </section>

      <section className="cv-card" aria-labelledby="fr-next">
        <h3 id="fr-next" className={s.h3}>Next: a free month</h3>
        <p className={s.p}>Coversight runs on your data every day for 30 days and makes its calls. You change nothing and pay nothing. At the end you see how close its calls came to what happened. After that, each change you approve is measured on your own days, and only results that hold up count.</p>
        <div className={`${s.ctas} ${s.noprint}`}><a className="btn btn-primary" href="/login/">Start your free month</a></div>
      </section>
      <p className={s.foot}>Made by Coversight from your own Toast export, in this browser. Nothing was uploaded.</p>
    </>
  );
}
