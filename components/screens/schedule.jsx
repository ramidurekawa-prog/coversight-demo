'use client';

import * as React from 'react';

import { Button, Icon } from '../kit';
import { CV_D, CV_ROOM, Claim, cvMoney } from './core';
import { useSaved } from '../engine';
import { useDialogFocus } from '../dialog';
import { DAY_FIRST, DAY_LAST, NOTE_MAX, buildRoster, rosterCsv } from '../../lib/data/page/roster.js';
import s from './schedule.module.css';

/* ================================================================ Next week's schedule
 * A full-screen editor over buildRoster(): one row per person, one column per
 * day, every shift a block you tap to change who works it, its hours or a
 * note, remove it, or add one in any empty cell. Coversight builds the first
 * draft from Covercast's need; every change is saved as an edit
 * (`labour.roster`) and every warning is worked out again on the result.
 * Nothing is sent: the approved week is downloaded for 7shifts. */

const STEP = 30;
const clock = (min) => { const h = Math.floor(min / 60) % 24, m = min % 60; return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`; };
const short = (min) => clock(min).replace(':00', '').replace(' am', 'a').replace(' pm', 'p');
const dayName = (iso, weekday = 'short') => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday, timeZone: 'UTC' });
const dayDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const num = (v) => (v == null ? '—' : (+(+v).toFixed(v >= 100 ? 0 : 1)).toLocaleString('en-US'));
const hrs = (v) => `${num(v)} h`;
const TIMES = Array.from({ length: (DAY_LAST - DAY_FIRST) / STEP + 1 }, (_, i) => DAY_FIRST + i * STEP);

function download(name, text) {
  const blob = new Blob([text], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** The hours a new shift gets: the day's most common server shift, else 5 to 10 pm. */
function usualHours(shifts, iso) {
  const count = new Map();
  for (const sh of shifts) if (sh.date === iso && sh.role === 'Server') { const k = `${sh.start}-${sh.end}`; count.set(k, (count.get(k) || 0) + 1); }
  const top = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!top) return { start: 17 * 60, end: 22 * 60 };
  const [start, end] = top.split('-').map(Number);
  return { start, end };
}

/** True on a phone-width screen, where the week is shown one day at a time. */
function useNarrow() {
  const [narrow, setNarrow] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia('(max-width: 900px)');
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

/** Open shifts with the same hours and role shown as one block: "6p–10p · 4 open". */
function sameHours(list) {
  const m = new Map();
  for (const sh of list) { const k = `${sh.role}|${sh.start}|${sh.end}`; (m.get(k) ?? m.set(k, []).get(k)).push(sh); }
  return [...m.values()];
}

export function ScheduleEditor({ days, canApprove, onClose }) {
  const room = CV_D.room;
  const ref = React.useRef(null);
  useDialogFocus(ref, onClose);
  React.useEffect(() => { const prev = document.body.style.overflow; document.body.style.overflow = 'hidden'; return () => { document.body.style.overflow = prev; }; }, []);

  const [saved, setSaved] = useSaved('labour.roster', { week: null, edits: {}, approvedAt: null });
  const start = days?.[0]?.iso ?? null;
  const mine = saved?.week === start ? saved : { week: start, edits: {}, approvedAt: null };
  const edits = mine.edits || {};
  const roster = buildRoster({ days, room, edits });
  const [sel, setSel] = React.useState(null);
  const narrow = useNarrow();
  const [dayOn, setDayOn] = React.useState(null);
  const shift = roster.shifts?.find((x) => x.id === sel) || null;

  const write = (id, patch, say) => {
    const next = { ...(edits[id] || {}), ...patch };
    setSaved({ week: start, edits: { ...edits, [id]: next }, approvedAt: null }, say);
  };
  const add = (iso, name, role) => {
    const n = 1 + Math.max(0, ...Object.keys(edits).filter((k) => k.startsWith(`${iso}:added:`)).map((k) => +k.split(':')[2]));
    const id = `${iso}:added:${n}`;
    const { start: a, end: b } = usualHours(roster.shifts, iso);
    write(id, { start: a, end: b, role: role || 'Server', name: name || null }, `Shift added on ${dayName(iso, 'long')}`);
    setSel(id);
  };
  const approve = () => setSaved({ ...mine, week: start, approvedAt: new Date().toISOString() }, `Schedule approved for the week of ${dayDate(start)}`);
  const reset = () => { setSaved({ week: start, edits: {}, approvedAt: null }, 'Schedule back to Coversight’s draft'); setSel(null); };

  // Rows: open shifts, then servers, then everyone else on the schedule.
  const people = roster.people || [];
  const groups = [
    ['Servers', people.filter((p) => p.server)],
    ['Other roles', people.filter((p) => !p.server)],
  ].filter(([, list]) => list.length);
  const cell = (iso, name) => (roster.shifts || []).filter((x) => x.date === iso && (name === null ? !x.name : x.name === name));
  const warnFor = (name, iso) => (roster.warnings || []).filter((w) => w.name === name && (!w.date || w.date === iso));
  const edited = Object.keys(edits).length > 0;

  return (
    <div className={s.scrim} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className={s.sheet} role="dialog" aria-modal="true" aria-label="Next week’s schedule">
        <header className={s.top}>
          <div className={s.titles}>
            <h2 className={s.title} tabIndex={-1} data-autofocus>Next week’s schedule</h2>
            {roster.ready && <span className={s.sub}>{dayName(roster.week.start, 'long')} {dayDate(roster.week.start)} to {dayName(roster.week.end, 'long')} {dayDate(roster.week.end)} · Coversight’s draft from the guest forecast. Tap any shift to change it.</span>}
          </div>
          <div className={s.actions}>
            {roster.ready && (
              <Button variant="secondary" onClick={() => download(`schedule-${roster.week.start}.csv`, rosterCsv(roster, { room: CV_ROOM.short || CV_ROOM.name }))}>Download for 7shifts</Button>
            )}
            {roster.ready && canApprove && !mine.approvedAt && <Button onClick={approve}>Approve schedule</Button>}
            {mine.approvedAt && <span className={`${s.tag} ${s.good}`}>Approved</span>}
            <button type="button" className="btn btn-ghost btn-icon" aria-label="Close schedule" onClick={onClose}><Icon name="X" size={20} /></button>
          </div>
        </header>

        {!roster.ready ? <p className={s.needs}>Needs {roster.needs.charAt(0).toLowerCase()}{roster.needs.slice(1)}.</p> : (
          <>
            <dl className={s.stats}>
              <div><dt>Hours on the schedule</dt><dd>{num(roster.hours)}</dd></div>
              <div><dt>Pay, planned <Claim k="mod" bare /></dt><dd>{cvMoney(roster.cost)}</dd></div>
              <div><dt>Open shifts</dt><dd className={roster.unfilled ? s.bad : s.good}>{roster.unfilled || 'None'}</dd></div>
              <div><dt>Hours short of the forecast</dt><dd className={roster.short ? s.bad : s.good}>{roster.short || 'None'}</dd></div>
              {roster.change && roster.change.hours !== 0 && (
                <div><dt>Against your usual dinners <Claim k="est" bare /></dt><dd className={roster.change.hours < 0 ? s.good : s.warn}>{roster.change.hours < 0 ? `${cvMoney(-roster.change.value)} potential` : `+${cvMoney(roster.change.value)}`}</dd></div>
              )}
            </dl>

            <div className={s.main}>
              {narrow ? (
                <DayView roster={roster} iso={(roster.days.find((x) => x.iso === dayOn) || roster.days.find((x) => x.short) || roster.days[0]).iso} onDay={setDayOn} groups={groups} sel={sel} onPick={setSel} canEdit={canApprove} onAdd={add} cell={cell} warnFor={warnFor} />
              ) : (
              <div className={s.gridWrap}>
                <table className={s.grid}>
                  <caption className="sr-only">Shifts by person and day. Each shift is a button that opens it for changes.</caption>
                  <thead>
                    <tr>
                      <th scope="col" className={s.who}>Person</th>
                      {roster.days.map((x) => (
                        <th key={x.iso} scope="col" className={s.dayHead}>
                          <b>{dayName(x.iso)}</b> <span>{dayDate(x.iso)}</span>
                          <small className={x.short ? s.bad : s.good}>{x.short ? `${x.short} h short` : 'Covered'}</small>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr className={s.openRow}>
                      <th scope="row" className={s.who}><b>Open shifts</b><small>Nobody on them yet</small></th>
                      {roster.days.map((x) => (
                        <td key={x.iso}>
                          <div className={s.cell}>
                            {sameHours(cell(x.iso, null)).map((g) => <Block key={g[0].id} sh={g[0]} count={g.length} on={g.some((y) => y.id === sel)} open onPick={() => setSel(g.find((y) => y.id !== sel)?.id ?? g[0].id)} />)}
                            {canApprove && <button type="button" className={s.add} onClick={() => add(x.iso, null, 'Server')} aria-label={`Add an open shift on ${dayName(x.iso, 'long')}`}>+ Add</button>}
                          </div>
                        </td>
                      ))}
                    </tr>
                    {groups.map(([label, list]) => (
                      <React.Fragment key={label}>
                        <tr className={s.groupRow}><th scope="rowgroup" colSpan={roster.days.length + 1}>{label}</th></tr>
                        {list.map((p) => (
                          <tr key={p.name}>
                            <th scope="row" className={s.who}>
                              <b>{p.name}</b>
                              <small>{p.role}{p.usual ? ` · usually ${hrs(p.usual)}` : ''}</small>
                              <span className={s.load} aria-label={`${hrs(p.planned)} planned of ${roster.law.weekly} before overtime`}>
                                <span className={s.loadTrack}><i className={p.over ? s.loadOver : s.loadFill} style={{ width: `${Math.min(100, (p.planned / roster.law.weekly) * 100)}%` }} /></span>
                                <span className={p.over ? s.bad : undefined}>{hrs(p.planned)}{p.over ? ' · overtime' : ''}</span>
                              </span>
                            </th>
                            {roster.days.map((x) => {
                              const mineHere = cell(x.iso, p.name);
                              const warn = warnFor(p.name, x.iso).some((w) => w.kind !== 'overtime' || w.date === x.iso);
                              return (
                                <td key={x.iso}>
                                  <div className={s.cell}>
                                    {mineHere.map((sh) => <Block key={sh.id} sh={sh} on={sel === sh.id} warn={warn} onPick={() => setSel(sh.id)} />)}
                                    {canApprove && !mineHere.length && <button type="button" className={s.add} onClick={() => add(x.iso, p.name, p.server ? 'Server' : p.role)} aria-label={`Add a shift for ${p.name} on ${dayName(x.iso, 'long')}`}>+ Add</button>}
                                  </div>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
              )}

              <aside className={`${s.side} ${shift ? s.sideOn : ''}`} aria-label={shift ? 'Change this shift' : 'Things to check'}>
                {shift ? (
                  <ShiftEditor
                    key={shift.id}
                    sh={shift}
                    canEdit={canApprove}
                    staff={(room.staff || []).filter((p) => p?.name && p.rate > 0)}
                    warnings={shift.name ? warnFor(shift.name, shift.date) : (roster.warnings || []).filter((w) => w.id === shift.id)}
                    onChange={(patch, say) => write(shift.id, patch, say)}
                    onRemove={() => { write(shift.id, { removed: true }, 'Shift removed'); setSel(null); }}
                    onDone={() => setSel(null)}
                  />
                ) : (
                  <Overview roster={roster} onPick={setSel} canReset={canApprove && edited} onReset={reset} canApprove={canApprove} />
                )}
              </aside>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function DayView({ roster, iso, onDay, groups, sel, onPick, canEdit, onAdd, cell, warnFor }) {
  const open = cell(iso, null);
  return (
    <div className={s.dayView}>
      <div className={s.days7} role="group" aria-label="Day">
        {roster.days.map((x) => (
          <button key={x.iso} type="button" className={`${s.dayBtn} ${x.iso === iso ? s.dayOn : ''}`} aria-pressed={x.iso === iso} onClick={() => onDay(x.iso)}>
            <b>{dayName(x.iso)}</b><small className={x.short ? s.bad : s.good}>{x.short ? `${x.short} h short` : 'OK'}</small>
          </button>
        ))}
      </div>
      <ul className={s.dayList} aria-label={`${dayName(iso, 'long')} ${dayDate(iso)}`}>
        <li className={`${s.dayRow} ${s.openRow}`}>
          <span className={s.who}><b>Open shifts</b><small>{open.length ? `${open.length} with nobody on` : 'None'}</small></span>
          <span className={s.cell}>
            {sameHours(open).map((g) => <Block key={g[0].id} sh={g[0]} count={g.length} on={g.some((y) => y.id === sel)} open onPick={() => onPick(g.find((y) => y.id !== sel)?.id ?? g[0].id)} />)}
            {canEdit && <button type="button" className={s.add} onClick={() => onAdd(iso, null, 'Server')}>+ Add open shift</button>}
          </span>
        </li>
        {groups.map(([label, list]) => (
          <React.Fragment key={label}>
            <li className={s.groupHead}>{label}</li>
            {list.map((p) => {
              const here = cell(iso, p.name);
              const warn = warnFor(p.name, iso).some((w) => w.kind !== 'overtime' || w.date === iso);
              return (
                <li key={p.name} className={s.dayRow}>
                  <span className={s.who}><b>{p.name}</b><small className={p.over ? s.bad : undefined}>{hrs(p.planned)} this week{p.over ? ' · overtime' : ''}</small></span>
                  <span className={s.cell}>
                    {here.map((sh) => <Block key={sh.id} sh={sh} on={sel === sh.id} warn={warn} onPick={() => onPick(sh.id)} />)}
                    {!here.length && (canEdit ? <button type="button" className={s.add} onClick={() => onAdd(iso, p.name, p.server ? 'Server' : p.role)} aria-label={`Add a shift for ${p.name} on ${dayName(iso, 'long')}`}>+ Add</button> : <small className={s.off}>Off</small>)}
                  </span>
                </li>
              );
            })}
          </React.Fragment>
        ))}
      </ul>
    </div>
  );
}

function Block({ sh, on, open = false, warn = false, count = 1, onPick }) {
  const label = `${count > 1 ? `${count} open shifts, ` : ''}${dayName(sh.date, 'long')} ${clock(sh.start)} to ${clock(sh.end)}, ${sh.hours} hours, ${sh.name || 'open shift'}${sh.note ? `, note: ${sh.note}` : ''}${warn ? ', has something to check' : ''}`;
  return (
    <button type="button" className={`${s.block} ${open ? s.blockOpen : ''} ${warn ? s.blockWarn : ''} ${on ? s.blockOn : ''}`} aria-pressed={on} aria-label={label} onClick={onPick}>
      <b>{short(sh.start)}–{short(sh.end)}</b>
      <small>{sh.hours} h{count > 1 ? ` · ${count} open` : ''}{sh.role !== 'Server' && open ? ` · ${sh.role}` : ''}{sh.edited ? ' · changed' : ''}</small>
      {sh.note && <small className={s.note}>{sh.note}</small>}
    </button>
  );
}

function ShiftEditor({ sh, canEdit, staff, warnings, onChange, onRemove, onDone }) {
  const [note, setNote] = React.useState(sh.note || '');
  const sameRole = staff.filter((p) => (sh.role === 'Server' ? /server|waiter|waitress|captain/i.test(p.role) : p.role === sh.role));
  const others = staff.filter((p) => !sameRole.includes(p));
  const setStart = (a) => { const len = sh.end - sh.start; const b = Math.min(DAY_LAST, a + len); onChange({ start: a, end: b - a >= 60 ? b : a + 60 }, 'Shift hours changed'); };
  const setEnd = (b) => onChange({ start: sh.start, end: b }, 'Shift hours changed');
  const saveNote = () => { if (note.trim() !== (sh.note || '')) onChange({ note: note.trim() }, note.trim() ? 'Note saved' : 'Note cleared'); };
  return (
    <div className={s.editor}>
      <div className={s.edHead}>
        <div>
          <h3 className={s.edTitle}>{dayName(sh.date, 'long')} · {sh.role}</h3>
          <span className={s.sub}>{clock(sh.start)} to {clock(sh.end)} · {sh.hours} hours{sh.src === 'forecast' ? ' · sized to the forecast' : sh.src === 'last-week' ? ' · same as last week' : ' · added by hand'}</span>
        </div>
        <button type="button" className="btn btn-ghost btn-icon" aria-label="Done with this shift" onClick={onDone}><Icon name="X" size={18} /></button>
      </div>
      {canEdit ? (
        <>
          <label className={s.field}>
            <span>Who works it</span>
            <select value={sh.name || ''} onChange={(e) => onChange({ name: e.target.value || null }, e.target.value ? `${e.target.value} is on this shift` : 'Shift left open')} className={!sh.name ? s.selOpen : undefined}>
              <option value="">Open shift (nobody yet)</option>
              <optgroup label={sh.role === 'Server' ? 'Servers' : sh.role}>{sameRole.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</optgroup>
              {others.length > 0 && <optgroup label="Other roles">{others.map((p) => <option key={p.name} value={p.name}>{p.name} ({p.role})</option>)}</optgroup>}
            </select>
          </label>
          <div className={s.pair}>
            <label className={s.field}>
              <span>Starts</span>
              <select value={sh.start} onChange={(e) => setStart(+e.target.value)}>
                {TIMES.filter((t) => t <= DAY_LAST - 60).map((t) => <option key={t} value={t}>{clock(t)}</option>)}
                {!TIMES.includes(sh.start) && <option value={sh.start}>{clock(sh.start)}</option>}
              </select>
            </label>
            <label className={s.field}>
              <span>Ends</span>
              <select value={sh.end} onChange={(e) => setEnd(+e.target.value)}>
                {TIMES.filter((t) => t >= sh.start + 60 && t <= sh.start + 16 * 60).map((t) => <option key={t} value={t}>{clock(t)}{t >= 1440 ? ' (next day)' : ''}</option>)}
                {!TIMES.includes(sh.end) && <option value={sh.end}>{clock(sh.end)}</option>}
              </select>
            </label>
          </div>
          <label className={s.field}>
            <span>Note for the shift <small>(section, training, close)</small></span>
            <input type="text" value={note} maxLength={NOTE_MAX} onChange={(e) => setNote(e.target.value)} onBlur={saveNote} onKeyDown={(e) => { if (e.key === 'Enter') saveNote(); }} placeholder="e.g. Patio section" />
          </label>
        </>
      ) : (
        <p className={s.body}>{sh.name || 'Nobody yet'}{sh.note ? ` · ${sh.note}` : ''}. The GM or the owner changes the schedule.</p>
      )}
      {warnings.length > 0 && (
        <div className={s.checks}>
          <b>To check</b>
          <ul>{warnings.map((w, i) => <li key={i}>{w.say}</li>)}</ul>
        </div>
      )}
      <div className={s.edFoot}>
        <Button variant="secondary" onClick={onDone}>Done</Button>
        {canEdit && <button type="button" className={s.remove} onClick={onRemove}>Remove shift</button>}
      </div>
    </div>
  );
}

function Overview({ roster, onPick, canReset, onReset, canApprove }) {
  // The same sentence more than once ("Saturday 6 pm to 10 pm: one server shift has nobody on it.") is one row with a count.
  const list = [...(roster.warnings || []).reduce((m, w) => { const k = w.say; const x = m.get(k); if (x) x.n += 1; else m.set(k, { ...w, n: 1 }); return m; }, new Map()).values()]
    .map((w) => (w.n > 1 && w.kind === 'unfilled' ? { ...w, say: w.say.replace('one ', `${w.n} `).replace('shift has', 'shifts have') } : w));
  return (
    <div className={s.editor}>
      <h3 className={s.edTitle}>{list.length ? `${list.length} ${list.length === 1 ? 'thing' : 'things'} to check` : 'Nothing to check'}</h3>
      {list.length ? (
        <ul className={s.checkList}>
          {list.slice(0, 40).map((w, i) => {
            const target = w.id || roster.shifts.find((x) => x.name === w.name && (!w.date || x.date === w.date))?.id;
            return (
              <li key={i}>
                {target ? <button type="button" className={s.checkBtn} onClick={() => onPick(target)}>{w.say}</button> : <span>{w.say}</span>}
              </li>
            );
          })}
        </ul>
      ) : <p className={s.body}>Every shift has someone on it and nobody is past the overtime line.</p>}
      <p className={s.small}>
        Pay rules for {roster.law.where}: overtime after {roster.law.weekly} hours a week{roster.law.daily ? ` or ${roster.law.daily} in a day` : ''}. A summary to confirm with your payroll provider. Pay is planned hours × each person’s rate.
        {canApprove ? ' Any change takes the approval off until you approve again.' : ' The GM or the owner approves the schedule.'}
      </p>
      {canReset && <button type="button" className={s.remove} onClick={onReset}>Go back to Coversight’s draft</button>}
    </div>
  );
}
