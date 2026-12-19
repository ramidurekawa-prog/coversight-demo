'use client';

/* Data inputs: the guided import for one kind in one room (spec 8.4).
 * Enter or upload → map columns (risky guesses need a yes) → check every row
 * → preview exactly what changes (rows matched, new, overwritten; figures;
 * findings; running tests) → confirm when it's material → commit → verify
 * that what was stored is what was checked. The server repeats the checks
 * and the confirmation rules with the same code before anything lands. */

import * as React from 'react';

import { Button, Icon, Tabs } from '../../kit';
import { CV_D, CV_DS, CV_ROOM, Callout, Claim, Pill, useCv } from '../core';
import { engine, useEngine } from '../../engine';
import { replaceCopy, SCHEMAS, guessColumns, mapColumns, parseCSV, templateRows } from '../../../lib/data/ingest';
import { readDraft, recordAttempt, saveDraft } from '../attempts';
import { analyze, checkRows, cleanOpts, fingerprint, mappingReview, safeCSV } from '../../../lib/data/page/inputs';
import { jfetch } from './inputs-data';
import { linkRows, shortDate } from '../../../lib/data/page/staffing';
import s from './inputs.module.css';

function download(name, text) {
  try {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch { /* downloads blocked: the template is still one click away in the paste box */ }
}

const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const cellId = (kind, i, k) => `cell-${kind}-${i}-${k}`;
const fmtVal = (field, v) => (typeof v === 'number' && /price|cost|sales|refunds|voids|comps|discounts|rate/.test(field) ? `$${v.toFixed(2)}` : String(v));

/* The page remounts after every commit (the data changed), so the result of
   the last commit is kept here and shown when the editor comes back. */
const done = { key: null, result: null };

/* Common choices offered in pick-lists before a location has data of its own. Suggestions only: any value can be typed. */
const STARTERS = {
  unit: ['each', 'lb', 'oz', 'case', 'gal', 'qt', 'pt', 'dozen', 'bunch', 'bag', 'box', 'bottle', 'can', 'kg', 'g', 'L'],
  category: ['Appetizers', 'Salads', 'Soups', 'Mains', 'Sides', 'Desserts', 'Kids', 'Brunch', 'Beer', 'Wine', 'Cocktails', 'Non-alcoholic'],
  role: ['Server', 'Bartender', 'Host', 'Busser', 'Food runner', 'Line cook', 'Prep cook', 'Dishwasher', 'Shift lead', 'Manager'],
};

/** A row as the checks see it: without the editor's own "check this" marks. */
const plain = (r) => { if (!r._unsure) return r; const { _unsure, ...rest } = r; return rest; };

/** What was said, tidied, and any figure heard that went nowhere. */
function Heard({ seed }) {
  return (
    <div className={s.heard} role="note">
      <span className={s.heardLabel}>{seed.via === 'paste' ? 'What you pasted' : 'What you said'}</span>
      <q>{seed.heard}</q>
      {seed.unused?.length > 0 && <span className={s.heardMiss}>Heard but not used: {seed.unused.join(', ')}. I couldn’t tell what {seed.unused.length === 1 ? 'it was' : 'they were'}, so {seed.unused.length === 1 ? 'it’s' : 'they’re'} left out. Add {seed.unused.length === 1 ? 'it' : 'them'} in the table if they belong.</span>}
      {seed.engine === 'ai' && <span className={s.heardMiss}>Read with Coversight’s AI. Every figure is one you said.</span>}
      {seed.covers?.some((c) => c.say) && (
        <div className={s.makes}>
          <span className={s.heardLabel}>What this count makes <Claim k="est" label="Estimated from your recipes and Covercast" /></span>
          <ul>{seed.covers.filter((c) => c.say).map((c, i) => <li key={i} className={c.tone === 'short' ? s.makesShort : c.tone === 'ok' ? s.makesOk : undefined}>{c.tone === 'short' && <strong>Short: </strong>}{c.tone === 'ok' && <strong>Covered: </strong>}{c.say}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

function Grid({ kind, rows, setRows, issues, find = '', onRemove, only = null, cards = false, picks = {}, unitOf = null, fixOnly = false }) {
  const cols = SCHEMAS[kind].columns;
  const bad = (i, k) => issues.find((x) => x.row === i + 1 && (x.col === k || x.col == null) && x.level === 'error') || issues.find((x) => x.row === i + 1 && x.col === k);
  const q = find.trim().toLowerCase();
  const needsFix = (i) => issues.some((x) => x.row === i + 1 && x.level === 'error');
  const shows = (r, i) => (only != null ? i === only : true) && (!fixOnly || needsFix(i)) && (!q || Object.values(r).some((v) => String(v ?? '').toLowerCase().includes(q)));
  // A changed value is the person's own: its "check this" mark goes.
  const set = (i, k, v) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v, ...(r._unsure?.[k] ? { _unsure: Object.fromEntries(Object.entries(r._unsure).filter(([c]) => c !== k)) } : {}) } : r)));
  return (
    <div className="cv-tablewrap" tabIndex={0} role="group" aria-label={`${SCHEMAS[kind].title} rows`} style={cards ? undefined : { maxHeight: 460, overflowY: 'auto' }}>
      <table className={`cv-table cv-grid-edit ${s.gridTable} ${cards ? s.gridCards : ''}`}>
        <thead><tr><th style={{ width: 36 }}>#</th>{cols.map((c) => <th key={c.k} className={c.type === 'money' || c.type === 'number' ? 'r' : ''}>{c.label}{c.required ? '' : <span className="cv-faint" style={{ fontWeight: 400, textTransform: 'none' }}> · optional</span>}{c.unit && <span className={s.unitHint}>{c.unit}</span>}</th>)}<th style={{ width: 40 }}><span className="sr-only">Remove</span></th></tr></thead>
        <tbody>
          {rows.map((r, i) => (!shows(r, i) ? null : (
            <tr key={i}>
              <td className="cv-xs cv-faint cv-num">{i + 1}</td>
              {cols.map((c) => {
                const b = bad(i, c.k);
                const doubt = r._unsure?.[c.k];
                const num = c.type === 'money' || c.type === 'number';
                const cls = `${s.cell} ${num ? s.num : ''} ${b ? (b.level === 'error' ? s.err : s.warn) : doubt ? s.warn : ''}`;
                const label = `${c.label}, row ${i + 1}`;
                return (
                  <td key={c.k} data-label={c.label} data-unit={c.unit || undefined}>
                    {c.type === 'enum' ? (
                      <select id={cellId(kind, i, c.k)} aria-label={label} aria-invalid={b?.level === 'error' || undefined} value={r[c.k] ?? ''} onChange={(e) => set(i, c.k, e.target.value)} className={cls}>
                        <option value="">Choose…</option>
                        {c.options.map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    ) : (
                      <input id={cellId(kind, i, c.k)} aria-label={label} aria-invalid={b?.level === 'error' || undefined} title={b?.msg || doubt} aria-describedby={doubt ? `${cellId(kind, i, c.k)}-doubt` : undefined} value={r[c.k] ?? ''} inputMode={num ? 'decimal' : 'text'}
                        type={c.k === 'date' ? 'date' : 'text'} list={picks[c.k]?.length ? `pick-${kind}-${c.k}` : undefined} autoComplete="off"
                        placeholder={c.type === 'money' ? '$' : undefined}
                        onChange={(e) => set(i, c.k, e.target.value)} className={cls} />
                    )}
                    {c.rowUnit && unitOf?.(r) && <span className={s.rowUnit}>{unitOf(r)}</span>}
                    {doubt && <span className={s.doubt} id={`${cellId(kind, i, c.k)}-doubt`} title={doubt}>Check this</span>}
                  </td>
                );
              })}
              <td>{only == null && <button type="button" className="iconbtn" style={{ width: 28, height: 28 }} aria-label={`Delete row ${i + 1}`} title="Delete this row" onClick={() => { setRows(rows.filter((_, j) => j !== i)); onRemove?.(); }}><Icon name="Trash2" size={14} keep /></button>}</td>
            </tr>
          )))}
          {q && !rows.some((r, i) => shows(r, i)) && <tr><td colSpan={cols.length + 2} className="cv-small cv-muted" style={{ padding: 16 }}>Nothing matches “{find}”.</td></tr>}
        </tbody>
      </table>
      {Object.entries(picks).map(([k, list]) => (list.length ? <datalist key={k} id={`pick-${kind}-${k}`}>{list.map((v) => <option key={v} value={v} />)}</datalist> : null))}
    </div>
  );
}

function Mapping({ kind, review, map, setMap, confirmed, setConfirmed }) {
  const cols = SCHEMAS[kind].columns;
  const missing = cols.filter((c) => c.required && !Object.values(map).includes(c.k));
  return (
    <div className="cv-col" style={{ gap: 8 }}>
      <span className="cv-over">Columns · how your headers were matched</span>
      <div className="cv-tablewrap">
        <table className={`cv-table ${s.mapTable}`}>
          <thead><tr><th>Your column</th><th>Read as</th><th>Match</th></tr></thead>
          <tbody>
            {review.rows.map((r) => (
              <tr key={r.header}>
                <td className="cv-num">{r.header}</td>
                <td>
                  <select className={s.select} value={map[r.header] ?? ''} aria-label={`What ${r.header} is`} onChange={(e) => { const next = { ...map }; Object.keys(next).forEach((h) => { if (next[h] === e.target.value) delete next[h]; }); if (e.target.value) next[r.header] = e.target.value; else delete next[r.header]; setMap(next); }}>
                    <option value="">Ignore this column</option>
                    {cols.map((c) => <option key={c.k} value={c.k}>{c.label}</option>)}
                  </select>
                </td>
                <td className="cv-xs">{r.how === 'exact' ? <Pill tone="good" icon="CircleCheck">Exact</Pill> : r.how === 'guess' ? <span className="cv-row nowrap" style={{ gap: 6 }}><Pill tone="warn" icon="CircleHelp">Guess</Pill>{r.risk}</span> : r.how === 'alias' ? (r.risk ? <span className="cv-row nowrap" style={{ gap: 6 }}><Pill tone="warn" icon="TriangleAlert">Check</Pill>{r.risk}</span> : <Pill icon="Check">Common name</Pill>) : <span className="cv-faint">Ignored</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {missing.length > 0 && <Callout tone="bad" icon="CircleX">Pick a column for {missing.map((c) => c.label.toLowerCase()).join(', ')}.</Callout>}
      {review.needsConfirm && (
        <label className="cv-row cv-small" style={{ gap: 8, cursor: 'pointer', flexWrap: 'nowrap', alignItems: 'flex-start' }}>
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} style={{ marginTop: 3 }} />
          <span><b>These columns are right.</b> <span className="cv-faint">{review.rows.some((r) => r.how === 'guess') ? 'Some headers were matched by a guess from their words. Pick the right column above if one is wrong.' : 'Some were matched by a guess that could swap a money or unit meaning (per case vs per unit, gross vs net). Check them before the rows are read.'}</span></span>
        </label>
      )}
    </div>
  );
}

function Issues({ kind, result, mode }) {
  if (!result) return null;
  const { issues } = result;
  const jump = (x) => {
    if (mode !== 'grid' || !x.row) return;
    const col = x.col || SCHEMAS[kind].columns[0].k;
    const el = document.getElementById(cellId(kind, x.row - 1, col));
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus(); }
  };
  if (!issues.length) return null;
  const sorted = [...issues].sort((a, b) => (a.level === b.level ? (b.confirm ? 1 : 0) - (a.confirm ? 1 : 0) : a.level === 'error' ? -1 : 1));
  return (
    <ul className="cv-issues" aria-label="Row issues">
      {sorted.slice(0, 14).map((x, i) => (
        <li key={i} className={x.level}>
          <Icon name={x.level === 'error' ? 'CircleX' : 'TriangleAlert'} size={14} />
          {x.row && mode === 'grid'
            ? <button type="button" className={s.issue} onClick={() => jump(x)}><b>Row {x.row}{x.col ? ` · ${SCHEMAS[kind].columns.find((c) => c.k === x.col)?.label ?? x.col}` : ''}:</b> {x.msg}{x.confirm ? ' (needs your OK)' : ''}</button>
            : <span>{x.row ? <b>Row {x.row}{x.col ? ` · ${x.col}` : ''}: </b> : null}{x.msg}{x.confirm ? ' (needs your OK)' : ''}</span>}
        </li>
      ))}
      {issues.length > 14 && <li className="cv-xs cv-faint">…and {issues.length - 14} more</li>}
    </ul>
  );
}

function Counts({ result, a }) {
  const d = a?.diff;
  const good = result.rows.length;
  const detail = d ? [d.matched ? `${plural(d.matched, 'row')} update${d.matched === 1 ? 's' : ''} what’s there` : null, d.added ? `${d.added.toLocaleString('en-US')} new` : null, d.removed.length ? `${d.removed.length.toLocaleString('en-US')} dropped` : null, a.duplicates ? `${a.duplicates.toLocaleString('en-US')} already logged` : null].filter(Boolean).join(' · ') : '';
  return (
    <div className={s.tally} role="status" aria-live="polite">
      <Pill tone={good ? 'good' : 'neutral'} icon="CircleCheck">{plural(good, 'row')} look{good === 1 ? 's' : ''} good</Pill>
      {result.rejected > 0 && <Pill tone="bad" icon="CircleX">{plural(result.rejected, 'row')} need{result.rejected === 1 ? 's' : ''} a fix</Pill>}
      {result.warnings > 0 && <Pill tone="warn" icon="TriangleAlert">{plural(result.warnings, 'thing')} worth a look</Pill>}
      {detail && <span className={s.tallyNote}>{detail}</span>}
    </div>
  );
}

const num = (v) => { const n = parseFloat(String(v).replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : null; };

/* One figure that moves: big new value, the change, and a before/after pair of bars on one scale. */
function MoveTile({ m }) {
  const b = num(m.before), af = num(m.after);
  const max = Math.max(Math.abs(b ?? 0), Math.abs(af ?? 0)) || 1;
  const pct = b ? Math.round(((af - b) / Math.abs(b)) * 100) : null;
  return (
    <div className={s.move} role="group" aria-label={`${m.label}: ${m.before} now, ${m.after} after`}>
      <span className={s.moveLabel}>{m.label} <Claim k={m.claim} /></span>
      <b className={s.moveBig}>{m.after}</b>
      <span className={s.moveDelta}><Icon name={m.up ? 'ArrowUp' : 'ArrowDown'} size={12} />{pct != null && Number.isFinite(pct) ? `${pct > 0 ? '+' : ''}${pct}%` : 'changed'} <span className="cv-faint">from {m.before}</span></span>
      {b != null && af != null && (
        <span className={s.moveBars} aria-hidden="true">
          <span title={`Now ${m.before}`}><i style={{ width: `${(Math.abs(b) / max) * 100}%`, background: 'var(--neutral-300)' }} /></span>
          <span title={`After ${m.after}`}><i style={{ width: `${(Math.abs(af) / max) * 100}%`, background: 'var(--fg-1)' }} /></span>
        </span>
      )}
    </div>
  );
}

function Preview({ a }) {
  if (!a) return null;
  const cols = 'minmax(0, 1.8fr) minmax(0, 1fr) minmax(0, 1fr)';
  const moved = a.moves.filter((m) => m.changed).length;
  const f = a.findings;
  const usd = (v) => `$${Math.round(v).toLocaleString('en-US')}/wk`;
  return (
    <div className="cv-col" style={{ gap: 14 }}>
      {a.diff.overwrites.length > 0 && (
        <details>
          <summary className="cv-small" style={{ cursor: 'pointer', fontWeight: 600 }}>{plural(a.diff.overwrites.length, 'value')} you&apos;re changing</summary>
          <ul className="cv-col cv-xs" style={{ gap: 2, margin: '6px 0 0', paddingLeft: 18 }}>
            {a.diff.overwrites.slice(0, 20).map((o, i) => <li key={i}>{o.name} · {o.field.replace('_', ' ')}: <span className="cv-faint" style={{ textDecoration: 'line-through' }}>{fmtVal(o.field, o.from)}</span> → <b>{fmtVal(o.field, o.to)}</b></li>)}
            {a.diff.overwrites.length > 20 && <li className="cv-faint">…and {a.diff.overwrites.length - 20} more</li>}
          </ul>
        </details>
      )}
      {a.diff.removed.length > 0 && <Callout tone="warn" icon="TriangleAlert">Replacing the list drops {a.diff.removed.slice(0, 6).join(', ')}{a.diff.removed.length > 6 ? ` and ${a.diff.removed.length - 6} more` : ''}.</Callout>}
      {moved > 0 ? (
        <div className={s.moves} aria-label="Figures that change">
          {a.moves.filter((m) => m.changed).slice(0, 4).map((m) => <MoveTile key={m.label} m={m} />)}
        </div>
      ) : <span className="cv-small cv-muted"><Icon name="Minus" size={13} style={{ verticalAlign: -2 }} /> No figure moves with these rows.</span>}
      {/* The pill counted the two frozen figures as "2 verified savings", even for a restaurant with none. */}
      {a.frozen.some((m) => !m.zero) && (
        <div className="cv-row" style={{ gap: 8 }}>
          <Pill tone="neutral" icon="Lock">Verified savings stay frozen</Pill>
          <Claim k="book" />
        </div>
      )}
      <details>
        <summary className="cv-small" style={{ cursor: 'pointer', fontWeight: 600 }}>Every figure, before and after</summary>
        <div className="cv-grid g2" style={{ alignItems: 'start', marginTop: 8 }}>
          <div className="cv-diff">
            <div className="r h" style={{ gridTemplateColumns: cols }}><span>Figure</span><span>Now</span><span>After</span></div>
            {a.moves.map((m) => (
              <div key={m.label} className={`r ${m.changed ? s.changedRow : ''}`} style={{ gridTemplateColumns: cols }}>
                <span className="cv-row" style={{ gap: 6 }}>{m.label} <Claim k={m.claim} /></span>
                <span className={m.changed ? 'was' : 'now'} style={m.changed ? undefined : { fontWeight: 400 }}>{m.before}</span>
                <span className="now" style={{ fontWeight: m.changed ? 700 : 400 }}>{m.after}{m.changed && <Icon name={m.up ? 'ArrowUp' : 'ArrowDown'} size={12} style={{ marginLeft: 4, verticalAlign: -1 }} />}</span>
              </div>
            ))}
          </div>
          <div className="cv-col" style={{ gap: 8 }}>
            <div className="cv-diff">
              <div className="r h" style={{ gridTemplateColumns: 'minmax(0,1fr) 120px' }}><span>Can&apos;t change</span><span>Stays</span></div>
              {a.frozen.map((m) => <div key={m.label} className="r" style={{ gridTemplateColumns: 'minmax(0,1fr) 120px' }}><span className="cv-row" style={{ gap: 6 }}>{m.label} <Claim k="book" /></span><span className="now">{m.value} <Icon name="Lock" size={12} /></span></div>)}
            </div>
            <span className="cv-xs cv-faint">Verified savings are frozen when their test window closes. New data never moves them.</span>
          </div>
        </div>
      </details>
      {(f.unblocked.length + f.blocked.length + f.changed.length + f.added.length + f.gone.length > 0 || a.tests.length > 0) && (
        <div className="cv-col" style={{ gap: 6 }}>
          <span className="cv-over">What this changes for your findings</span>
          <ul className="cv-issues">
            {f.unblocked.map((x) => <li key={`u${x.id}`} className="good" style={{ background: 'var(--success-50)' }}><Icon name="CircleCheck" size={14} color="var(--success-600)" /><span><b>Can be acted on:</b> {x.title} · {usd(x.value)} potential opportunity <Claim k={x.claim || 'est'} /></span></li>)}
            {f.blocked.map((x) => <li key={`b${x.id}`} className="warn"><Icon name="Ban" size={14} /><span><b>Held back:</b> {x.title}</span></li>)}
            {f.changed.slice(0, 6).map((x) => <li key={`c${x.id}`} style={{ background: 'var(--surface-sunken)' }}><Icon name="ArrowRightLeft" size={14} /><span>{x.title}: potential opportunity {usd(x.from)} → <b>{usd(x.to)}</b> <Claim k={x.claim || 'est'} /></span></li>)}
            {f.added.map((x) => <li key={`a${x.id}`} style={{ background: 'var(--surface-sunken)' }}><Icon name="Plus" size={14} /><span><b>New finding:</b> {x.title}</span></li>)}
            {f.gone.map((x) => <li key={`g${x.id}`} style={{ background: 'var(--surface-sunken)' }}><Icon name="Minus" size={14} /><span><b>No longer a finding:</b> {x.title}</span></li>)}
            {a.tests.map((t) => <li key={`t${t.id}`} className="warn"><Icon name="FlaskConical" size={14} /><span><b>Running test reads this data:</b> {t.title}. It will be flagged for another look.</span></li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

function Verified({ r, onClose }) {
  const bad = !r.verify.ok;
  return (
    <div className={`${s.verifyBox} ${bad ? s.bad : ''}`} role="status" aria-live="polite">
      <Icon name={bad ? 'CircleX' : r.unchanged ? 'Info' : 'ShieldCheck'} size={18} color={bad ? 'var(--error-600)' : 'var(--success-600)'} />
      <div className="cv-col" style={{ gap: 2, flex: 1 }}>
        <b>{bad ? 'Saved, but what was stored doesn’t match what you checked.' : r.unchanged ? 'Nothing new: identical to what’s in use, so nothing was added.' : `Saved. ${plural(r.verify.rows, 'row')} stored and double-checked.`}</b>
        {bad && <span className="cv-xs">Undo it in Recent activity and import again. If it repeats, tell us.</span>}
        {!bad && !r.unchanged && (
          <span className="cv-xs cv-faint">
            {r.effects.moved ? `${plural(r.effects.moved, 'figure')} moved. ` : 'No figure moved. '}
            {r.duplicates ? `${plural(r.duplicates, 'row')} already logged, skipped. ` : ''}
            {r.effects.unblocked.length ? `Can now be acted on: ${r.effects.unblocked.join(', ')}. ` : ''}
            {r.effects.tests.length ? `Flagged for another look: ${r.effects.tests.join(', ')}.` : ''}
          </span>
        )}
      </div>
      <button type="button" className="iconbtn" style={{ width: 28, height: 28 }} aria-label="Dismiss" onClick={onClose}><Icon name="X" size={14} keep /></button>
    </div>
  );
}

/**
 * @param {{ kind: string, seed?: any, startMode?: string|null, lastEntry?: any, onUndo?: any, onHistory?: any, quick?: boolean,
 *   context?: { date: string, meal: 'lunch'|'dinner', back?: string|null, today: string } | null, onBack?: (() => void) | null }} p
 */
export function Editor({ kind, seed, startMode, lastEntry = null, onUndo, onHistory, quick = false, context = null, onBack = null }) {
  const cv = useCv();
  const eng = useEngine();
  const server = eng.mode === 'server';
  const room = CV_DS.rooms[CV_D.id];
  const schema = SCHEMAS[kind];
  const blankRow = () => Object.fromEntries(schema.columns.map((c) => [c.k, '']));
  // From a staffing link: just that service's rows (saving them leaves every other date as it is).
  const linked = context && !seed && (kind === 'shifts' || kind === 'services') ? linkRows(kind, room, context) : null;
  const initialRows = () => linked || templateRows(kind, room).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v == null ? '' : String(v)])));
  const mealWord = context ? (context.meal === 'lunch' ? 'lunch' : 'dinner') : null;
  const backTo = context?.back === 'today' || context?.back === 'service' ? context.back : null;
  const doneKey = `${CV_D.id}/${kind}`;
  const [last, setLast] = React.useState(done.key === doneKey ? done.result : null);
  // Rows read from what someone said come as rows, each figure read with doubt marked to check.
  const spoken = !!seed?.rows;
  const seedRows = () => seed.rows.map((r, i) => {
    const marks = Object.fromEntries((seed.unsure || []).filter((u) => u.row === i + 1).map((u) => [u.k, u.why]));
    return { ...blankRow(), ...r, ...(Object.keys(marks).length ? { _unsure: marks } : {}) };
  });
  const [mode, setMode] = React.useState(spoken ? 'grid' : seed ? 'csv' : startMode || 'grid');
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  // Quick add: the rows that are there, plus one new one (the waste log only ever adds).
  const quickRows = () => { const blank = { ...blankRow(), ...(schema.columns.some((c) => c.k === 'date') ? { date: today() } : {}) }; return kind === 'waste' || kind === 'days' || kind === 'deliveries' ? [blank] : [...initialRows(), blank]; };
  const [rows, setRowsState] = React.useState(spoken ? seedRows : quick ? quickRows : () => { const r = initialRows(); return (kind === 'days' && !r.length) || kind === 'deliveries' ? quickRows() : r; });
  // Pick-lists: what's already in this room's data, per text column, so a name is chosen instead of retyped.
  const picks = React.useMemo(() => {
    const base = templateRows(kind, room);
    const out = Object.fromEntries(schema.columns.filter((c) => c.type === 'text' && c.k !== 'date').map((c) => [c.k, [...new Set(base.map((r) => String(r[c.k] ?? '').trim()).filter(Boolean))].slice(0, 200)]));
    if (kind === 'waste') out.item = [...new Set((room.counts || []).map((c) => c.label || c.item))];
    // A new location has no data to suggest from, so common choices follow whatever is already there.
    for (const [k, list] of Object.entries(STARTERS)) if (out[k]) out[k] = [...new Set([...out[k], ...list])];
    return out;
  }, [kind, room]); // eslint-disable-line react-hooks/exhaustive-deps
  // The unit a row's quantities are in: the row's own unit, or the counted item's.
  const unitOf = React.useCallback((r) => {
    if (r.unit) return String(r.unit);
    const k = String(r.item || '').trim().toLowerCase();
    const c = k && (room.counts || []).find((x) => String(x.item).toLowerCase() === k || String(x.label || '').toLowerCase() === k);
    return c?.unit || '';
  }, [room]);
  const [csv, setCsvState] = React.useState(seed?.csv ?? '');
  const [file, setFile] = React.useState(seed ? { name: seed.source, source: seed.via || 'file' } : null);
  const [map, setMapState] = React.useState(null);
  const [mapOk, setMapOk] = React.useState(false);
  const [result, setResult] = React.useState(null);
  const [a, setA] = React.useState(null);
  const [yes, setYes] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [dirty, setDirty] = React.useState(!!seed);
  // Days add up over time, so replacing them is never remembered from the last save.
  const [replace, setReplace] = React.useState(() => kind !== 'days' && !!eng.inputs[CV_D.id]?.[kind]?.opts?.replace);
  const opts = cleanOpts(kind, { replace });
  const fileRef = React.useRef(null);
  const [find, setFind] = React.useState('');
  const [fixOnly, setFixOnly] = React.useState(false);
  // A save that didn't go through: the rows stay as they are, with the reason and a retry.
  const [saveError, setSaveError] = React.useState(/** @type {{ message: string, at: number }|null} */ (null));
  const [phase, setPhase] = React.useState(/** @type {null|'sending'|'checking'} */ (null));
  const [elapsed, setElapsed] = React.useState(0);
  // One id per set of rows: a retry of the same rows is the same attempt, so the server saves it once.
  const attemptRef = React.useRef(/** @type {{ print: string, id: string }|null} */ (null));
  // Unsaved corrections are kept in this browser until they're saved, so a failed save or a reload never loses them.
  const draftKey = `${CV_D.id}`;
  const [draft, setDraft] = React.useState(() => (seed || quick ? null : readDraft(draftKey, kind)));

  const parsed = React.useMemo(() => (mode === 'csv' && csv.trim() ? parseCSV(csv) : null), [mode, csv]);
  const autoMap = React.useMemo(() => (parsed ? mapColumns(parsed.headers, kind).map : {}), [parsed, kind]);
  // Headers no name matched get a suggested column from their words, shown as a guess that needs a yes.
  const guesses = React.useMemo(() => (parsed ? guessColumns(parsed.headers, kind, autoMap) : {}), [parsed, kind, autoMap]);
  const curMap = map ?? { ...autoMap, ...guesses };
  const review = parsed ? mappingReview(parsed.headers, kind, curMap, guesses) : null;
  const missingCols = schema.columns.filter((c) => c.required && !Object.values(curMap).includes(c.k));

  const stale = () => { setResult(null); setA(null); setYes(false); setDirty(true); setSaveError(null); };
  React.useEffect(() => {
    if (!dirty || seed || quick) return undefined;
    const t = setTimeout(() => saveDraft(draftKey, kind, { at: new Date().toISOString(), mode, rows: mode === 'grid' ? rows : undefined, csv: mode === 'csv' ? csv : undefined, ctx: context ? `${context.date}:${context.meal}` : null }), 400);
    return () => clearTimeout(t);
  }, [dirty, rows, csv, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => {
    if (!phase) { setElapsed(0); return undefined; }
    const start = Date.now();
    const i = setInterval(() => setElapsed(Math.round((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(i);
  }, [phase]);
  const restoreDraft = () => {
    if (!draft) return;
    if (draft.mode === 'csv' && draft.csv != null) { setMode('csv'); setCsvState(draft.csv); } else if (draft.rows) { setMode('grid'); setRowsState(draft.rows); }
    setDraft(null); setResult(null); setA(null); setDirty(true);
  };
  const dropDraft = () => { saveDraft(draftKey, kind, null); setDraft(null); };
  const setRows = (r) => { setRowsState(r); stale(); };
  const setCsv = (t) => { setCsvState(t); setMapState(null); setMapOk(false); stale(); };
  const setMap = (m) => { setMapState(m); stale(); };

  const check = () => {
    setLast(null); done.key = null;
    let res;
    if (mode === 'csv') {
      if (!parsed) return;
      res = checkRows(kind, parsed.rows, room, opts, { mapping: curMap });
      res.rejected = new Set(res.issues.filter((x) => x.level === 'error' && x.row).map((x) => x.row)).size;
    } else {
      res = checkRows(kind, rows.map(plain), room, opts);
      res.rejected = new Set(res.issues.filter((x) => x.level === 'error' && x.row).map((x) => x.row)).size;
    }
    setResult(res);
    setYes(false);
    setA(res.errors || !res.rows.length ? null : analyze({ base: eng.base, inputs: eng.inputs, roomId: CV_D.id, kind, rows: res.rows, opts, windows: eng.windows, issues: res.issues, mappingNeedsConfirm: false }));
  };

  // No "check" step: rows are checked a moment after they change, so the only button is Save.
  const mapBlockedNow = mode === 'csv' && (!parsed || missingCols.length > 0 || (review?.needsConfirm && !mapOk));
  React.useEffect(() => {
    if (!dirty || result || mapBlockedNow) return undefined;
    const id = setTimeout(check, 450);
    return () => clearTimeout(id);
  }, [dirty, result, mapBlockedNow, rows, csv, curMap, replace, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Move a file's rows into the table so a problem can be fixed where it is. */
  const fixInTable = () => {
    if (!parsed) return;
    const from = (k) => Object.keys(curMap).find((h) => curMap[h] === k);
    setRowsState(parsed.rows.map((r) => Object.fromEntries(schema.columns.map((c) => [c.k, from(c.k) ? String(r[from(c.k)] ?? '') : '']))));
    setMode('grid'); setFixOnly(true); stale();
  };

  // Arrived from "Bring data in": check it straight away so the issues and the preview show.
  React.useEffect(() => { if (seed) { if (!review?.needsConfirm && !missingCols.length) check(); document.getElementById('inputs-editor')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const finish = (r) => { done.key = doneKey; done.result = r; setLast(r); saveDraft(draftKey, kind, null); setDraft(null); setSaveError(null); attemptRef.current = null; recordAttempt(CV_D.id, kind, { at: new Date().toISOString(), ok: true, rows: r?.verify?.rows }); };
  const commit = async () => {
    if (a.unchanged) { finish({ unchanged: true, duplicates: a.duplicates, verify: { ok: true, rows: a.rows.length, fingerprint: a.fingerprint, expected: a.fingerprint }, effects: { moved: 0, unblocked: [], tests: [] } }); return; }
    const changed = a.moves.filter((m) => m.changed).map((m) => `${m.label}: ${m.before} → ${m.after}`);
    const source = mode === 'grid' ? 'grid' : file?.source || 'csv';
    if (busy) return;
    setBusy(true); setSaveError(null); setPhase('sending');
    const print = `${fingerprint(result.rows)}:${JSON.stringify(opts ?? null)}`;
    if (!attemptRef.current || attemptRef.current.print !== print) attemptRef.current = { print, id: `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` };
    try {
      if (server) {
        const r = await jfetch('/api/inputs', { method: 'POST', body: JSON.stringify({
          roomId: CV_D.id, kind, rows: result.rows, opts, confirm: a.confirm.length ? yes : undefined, attempt: attemptRef.current.id,
          // The version of this list on screen: if a colleague saved since, the server says so instead of replacing their rows.
          expectedVersion: engine.get().inputs[CV_D.id]?.[kind]?.version ?? undefined,
          // Nobody had saved this list when it was opened here: a colleague's first save since is not replaced unseen (B3.3e).
          expectedEmpty: engine.get().inputs[CV_D.id]?.[kind] ? undefined : true,
          mappingConfirmed: review?.needsConfirm ? mapOk : undefined,
          provenance: { source, ...(file?.name ? { file: file.name.slice(0, 300) } : {}), ...(mode === 'csv' ? { filePrint: fingerprint(csv), mapping: curMap } : {}), rejected: result.rejected },
        }) });
        setPhase('checking');
        finish(r);
        await engine.hydrate();
      } else {
        engine.commit(kind, CV_D.id, a.rows, `${opts?.replace ? 'Replaced the sample list. ' : ''}${changed.length ? changed.join('; ') : 'No figure moved'}`, opts);
        const stored = engine.get().inputs[CV_D.id]?.[kind]?.rows || [];
        finish({ unchanged: false, duplicates: a.duplicates, verify: { ok: fingerprint(stored) === a.fingerprint, rows: stored.length, fingerprint: fingerprint(stored), expected: a.fingerprint }, effects: { moved: changed.length, unblocked: a.findings.unblocked.map((x) => x.title), tests: a.tests.map((t) => t.title) } });
      }
      cv.toast(`${schema.title} saved for ${CV_ROOM.short}.`);
    } catch (e) {
      const message = e?.message || 'No connection';
      setSaveError({ message, at: Date.now() });
      recordAttempt(CV_D.id, kind, { at: new Date().toISOString(), ok: false, error: message.slice(0, 120), rows: result.rows.length });
      cv.toast(`Not saved: ${message}`);
      // A colleague saved first: bring their rows in, so the next save is made against what the room holds now. The rows typed here stay in the editor.
      if (e?.code === 'conflict' && server) engine.hydrate().catch(() => null);
    } finally { setBusy(false); setPhase(null); }
  };

  const onFile = (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { cv.toast('That file is over 5 MB. Drop it on "Bring data in" instead: it reads big files and Excel.'); return; }
    const reader = new FileReader();
    reader.onload = () => { setCsv(String(reader.result || '')); setFile({ name: f.name, source: 'file' }); };
    reader.readAsText(f);
  };

  const discard = () => { saveDraft(draftKey, kind, null); setSaveError(null); setRowsState(spoken ? seedRows() : quick ? quickRows() : initialRows()); if (seed && !spoken) setMode('csv'); setCsvState(seed?.csv ?? ''); setMapState(null); setMapOk(false); setResult(null); setA(null); setDirty(false); setYes(false); };
  const needYes = !!a?.confirm.length;
  const mapBlocked = mode === 'csv' && (!parsed || missingCols.length > 0 || (review?.needsConfirm && !mapOk));
  // Figures read from speech with doubt: still marked ones need a yes before saving.
  const doubts = mode === 'grid' ? rows.flatMap((r, i) => Object.entries(r._unsure || {}).map(([k, why]) => ({ row: i + 1, k, why }))) : [];
  const [doubtsOk, setDoubtsOk] = React.useState(false);
  const canCommit = result && !result.errors && a && (!needYes || yes) && (!doubts.length || doubtsOk) && !busy && !eng.saving;

  return (
    <section className="cv-card" id="inputs-editor" aria-labelledby="inputs-editor-title" style={{ scrollMarginTop: 16 }}>
      <div className="cv-card-head" style={{ alignItems: 'flex-start' }}>
        <div className="cv-row nowrap" style={{ gap: 12, alignItems: 'flex-start' }}>
          <span className="cv-q-ico accent"><Icon name={schema.icon} size={18} /></span>
          <div className="cv-col" style={{ gap: 4 }}>
            <span className="cv-h4" id="inputs-editor-title">{quick ? `Add to ${schema.title.toLowerCase()}` : `${schema.title} · ${CV_ROOM.name}`}</span>
            {spoken
              ? <span className="cv-small cv-muted">Check the figures, fix any that are wrong, then save.</span>
              : seed
              ? <span className="cv-xs cv-row" style={{ gap: 4 }}><Icon name="FileInput" size={12} /> From {seed.source}{seed.notes ? ` · ${seed.notes}` : ''}</span>
              : quick ? <span className="cv-small cv-muted">Fill in one row and save. Pick from the lists where you can.</span>
              : <span className="cv-small cv-muted">{plural(rows.length, 'row')}{eng.inputs[CV_D.id]?.[kind] ? ` · last changed ${eng.inputs[CV_D.id][kind].date}` : ' · sample data until you save your own'}</span>}
          </div>
        </div>
      </div>
      {linked && (
        <div className={s.linkCtx} role="note">
          <Icon name="CalendarClock" size={16} />
          <span><b>For the {mealWord} staffing check on {shortDate(context.date)}</b> · {CV_ROOM.name}. {kind === 'shifts' ? 'One row per shift. Times like 4:30 pm or 16:30.' : 'Guests seated and servers on, each hour. Leave a row out if you weren’t open.'} Other dates stay as they are.</span>
        </div>
      )}
      {draft && !dirty && (
        <div className={s.draftNote} role="status">
          <Icon name="History" size={16} />
          <span>You have unsaved changes from {new Date(draft.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.</span>
          <Button size="sm" variant="secondary" onClick={restoreDraft}>Bring them back</Button>
          <Button size="sm" variant="ghost" onClick={dropDraft}>Discard</Button>
        </div>
      )}
      {last && <Verified r={last} onClose={() => { done.key = null; setLast(null); }} />}
      {last && (backTo || onBack) && last.verify?.ok && (
        <div className={s.linkBack}>
          <Button icon="ArrowLeft" onClick={() => onBack ? onBack() : cv.go(backTo, { date: context.date, meal: context.meal, ...(backTo === 'today' ? { card: `staff:${context.date}:${context.meal}` } : {}) })}>Back to the {mealWord} decision</Button>
        </div>
      )}
      {!seed && !quick && (
        <div className={s.toolbar} role="toolbar" aria-label={`Manage ${schema.title.toLowerCase()}`}>
          {mode === 'grid' ? (
            <>
              {!schema.single && (
                <label className={s.findBox}>
                  <Icon name="Search" size={16} />
                  <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Find in ${schema.title.toLowerCase()}`} aria-label={`Find in ${schema.title.toLowerCase()}`} />
                </label>
              )}
              {!schema.single && <Button size="sm" variant="secondary" icon="Plus" onClick={() => { setFind(''); setRows([...rows, blankRow()]); requestAnimationFrame(() => document.getElementById(cellId(kind, rows.length, schema.columns[0].k))?.focus()); }}>Add a row</Button>}
              <Button size="sm" variant="ghost" icon="Upload" onClick={() => { setMode('csv'); stale(); }}>Replace from a file</Button>
            </>
          ) : <Button size="sm" variant="secondary" icon="ArrowLeft" onClick={() => { setMode('grid'); stale(); }}>Back to the table</Button>}
          <Button size="sm" variant="ghost" icon="Download" onClick={() => download(`${kind}-${CV_D.id}.csv`, safeCSV(schema.columns.map((c) => c.k), templateRows(kind, room)))}>Download</Button>
          {onUndo && <Button size="sm" variant="ghost" icon="Undo2" disabled={!lastEntry} title={lastEntry ? undefined : 'Nothing to undo yet'} onClick={() => onUndo(lastEntry)}>Undo last change</Button>}
          {onHistory && <Button size="sm" variant="ghost" icon="History" onClick={() => onHistory(kind)}>History</Button>}
        </div>
      )}
      {spoken && <Heard seed={seed} />}
      {mode === 'grid' ? (
        <>
          {!quick && !spoken && <span className="cv-xs cv-faint">{kind === 'waste' ? `Each row adds to the log${eng.inputs[CV_D.id]?.waste?.rows?.length ? ` (${plural(eng.inputs[CV_D.id].waste.rows.length, 'entry', 'entries')} logged so far)` : ''}. A row already logged isn’t added twice.` : kind === 'deliveries' ? 'One row per invoice line: what was billed and what arrived. Rows add to the deliveries already checked; the same line typed again replaces it.' : 'Click any value to change it. Nothing is saved until you press Save.'}</span>}
          {mode === 'grid' && result?.rejected > 0 && (
            <label className={s.fixOnly}><input type="checkbox" checked={fixOnly} onChange={(e) => setFixOnly(e.target.checked)} /> Show only the {plural(result.rejected, 'row')} to fix</label>
          )}
          <Grid fixOnly={fixOnly && !!result?.rejected} kind={kind} rows={rows} setRows={setRows} issues={result?.issues || []} find={find} picks={picks} unitOf={unitOf} only={quick ? rows.length - 1 : null} cards={quick} onRemove={() => { if (schema.replace && !replace) setReplace(true); }} />
        </>
      ) : (
        <div className="cv-col" style={{ gap: 8 }}>
          {seed && parsed && (
            <div className={s.recog} role="status">
              <Icon name="ScanSearch" size={16} />
              <span><b>Recognized as {schema.title.toLowerCase()}.</b> {plural(parsed.rows.length, 'row')} read{review && !missingCols.length && !review.needsConfirm ? ', every column matched' : ''}.</span>
            </div>
          )}
          <details className={s.rawRows} open={!seed}>
            <summary>{seed ? 'See or edit the raw rows' : 'Rows'}</summary>
            <div className="cv-col" style={{ gap: 8, marginTop: 8 }}>
          <label htmlFor={`csv-${kind}`} className="cv-small" style={{ fontWeight: 600 }}>Paste rows with a header line, or upload a .csv</label>
          <textarea id={`csv-${kind}`} rows={8} value={csv} onChange={(e) => { setCsv(e.target.value); if (file?.source === 'file') setFile({ name: `${file.name} (edited)`, source: 'paste' }); else if (!file) setFile({ name: null, source: 'paste' }); }} placeholder={safeCSV(schema.columns.map((c) => c.k), templateRows(kind, room)).split('\n').slice(0, 3).join('\n')} className={s.paste} spellCheck={false} />
          <div className="cv-row" style={{ gap: 8 }}>
            <input ref={fileRef} type="file" accept=".csv,text/csv,text/plain" onChange={onFile} style={{ display: 'none' }} tabIndex={-1} aria-hidden="true" />
            <Button size="sm" variant="secondary" icon="Upload" onClick={() => fileRef.current && fileRef.current.click()}>Upload a file</Button>
            <Button size="sm" variant="ghost" icon="ClipboardPaste" onClick={() => { setCsv(safeCSV(schema.columns.map((c) => c.k), templateRows(kind, room))); setFile({ name: 'template', source: 'paste' }); }}>Paste the template</Button>
          </div>
            </div>
          </details>
          {review && (seed && !review.needsConfirm && !missingCols.length
            ? <details className={s.rawRows}><summary>How the columns were matched</summary><div style={{ marginTop: 8 }}><Mapping kind={kind} review={review} map={curMap} setMap={setMap} confirmed={mapOk} setConfirmed={(v) => { setMapOk(v); stale(); }} /></div></details>
            : <Mapping kind={kind} review={review} map={curMap} setMap={setMap} confirmed={mapOk} setConfirmed={(v) => { setMapOk(v); stale(); }} />)}
        </div>
      )}
      {schema.replace && !quick && (
        <label className="cv-row cv-small" style={{ gap: 8, alignItems: 'flex-start', cursor: 'pointer', flexWrap: 'nowrap' }}>
          <input type="checkbox" checked={replace} onChange={(e) => { setReplace(e.target.checked); stale(); }} style={{ marginTop: 3 }} />
          <span className="cv-col" style={{ gap: 2 }}><b>{replaceCopy(kind, CV_D.room).label}</b><span className="cv-xs cv-faint">{replace ? replaceCopy(kind, CV_D.room).note : (CV_D.room.ownBase ? 'Off: these rows are added to what you entered before, and a matching row is replaced.' : 'Off: your rows update matching sample rows, and new names are added.')}</span></span>
        </label>
      )}
      {result && <Counts result={result} a={a} />}
      <Issues kind={kind} result={result} mode={mode} />
      {mode === 'csv' && result?.rejected > 0 && <span><Button size="sm" variant="secondary" icon="PencilLine" onClick={fixInTable}>Fix {result.rejected === 1 ? 'it' : 'them'} here</Button></span>}
      <Preview a={a} />
      {needYes && (
        <div className={s.confirmBox}>
          <b>Please confirm</b>
          <ul>{a.confirm.map((r) => <li key={r}>{r}</li>)}</ul>
          <label className="cv-row" style={{ gap: 8, cursor: 'pointer', flexWrap: 'nowrap' }}>
            <input type="checkbox" checked={yes} onChange={(e) => setYes(e.target.checked)} />
            <span>Yes, I&apos;ve checked this. Save it.</span>
          </label>
        </div>
      )}
      {doubts.length > 0 && result && !result.errors && (
        <div className={s.confirmBox}>
          <b>{doubts.length === 1 ? '1 figure to check' : `${doubts.length} figures to check`}</b>
          <ul>{doubts.map((d) => <li key={`${d.row}-${d.k}`}><button type="button" className={s.doubtLink} onClick={() => document.getElementById(cellId(kind, d.row - 1, d.k))?.focus()}>{rows.length > 1 ? `Row ${d.row}, ` : ''}{schema.columns.find((c) => c.k === d.k)?.label}</button>: {d.why}</li>)}</ul>
          <label className="cv-row" style={{ gap: 8, cursor: 'pointer', flexWrap: 'nowrap' }}>
            <input type="checkbox" checked={doubtsOk} onChange={(e) => setDoubtsOk(e.target.checked)} />
            <span>I’ve checked these. They’re right.</span>
          </label>
        </div>
      )}
      {saveError && !busy && (
        <div className={s.saveFail} role="alert">
          <Icon name="CircleX" size={16} />
          <span><b>Not saved: {saveError.message}.</b> Your {plural(result?.rows?.length ?? rows.length, 'row')} and any fixes are still here{eng.inputs[CV_D.id]?.[kind] ? ', and the data saved before is still the one in use' : ''}.</span>
          <Button size="sm" icon="RefreshCw" disabled={!canCommit} onClick={commit}>Try again</Button>
        </div>
      )}
      <div className={s.bar}>
        <span className={s.barNote}>
          {busy ? <span className={s.progress}><Icon name="RefreshCw" size={14} /> {phase === 'checking' ? 'Saved. Double-checking what was stored…' : `Saving ${plural(result?.rows?.length ?? 0, 'row')}…`}{elapsed >= 2 ? ` ${elapsed} s` : ''}</span>
            : canCommit ? <><Icon name="CircleCheck" size={14} color="var(--success-600)" /> {a.unchanged ? 'Same as what’s already there.' : 'Ready to save.'}</>
              : a && doubts.length && !doubtsOk && result && !result.errors ? <><Icon name="TriangleAlert" size={14} color="var(--warning-600)" /> Check the marked figures, then tick the box.</>
              : a && needYes && !yes ? <><Icon name="TriangleAlert" size={14} color="var(--warning-600)" /> Tick the box above to save.</>
                : result?.errors ? <><Icon name="CircleX" size={14} color="var(--error-600)" /> {result.rejected ? `${plural(result.rejected, 'row')} need${result.rejected === 1 ? 's' : ''} a fix before you can save.` : 'Something needs a fix before you can save.'}</>
                  : mapBlocked && parsed ? <><Icon name="Columns3" size={14} /> {missingCols.length ? 'Pick the missing columns.' : 'Confirm the columns first.'}</>
                    : dirty ? <><Icon name="RefreshCw" size={14} /> Checking…</>
                      : <><Icon name="Info" size={14} /> Nothing changed yet.</>}
        </span>
        <span className="cv-row" style={{ gap: 8 }}>
          {dirty && <Button size="sm" variant="ghost" icon="RotateCcw" onClick={discard}>Start over</Button>}
          <Button icon="Check" disabled={!canCommit} onClick={commit}>{a?.unchanged ? 'Nothing to save' : `Save to ${CV_ROOM.short}`}</Button>
        </span>
      </div>
    </section>
  );
}
