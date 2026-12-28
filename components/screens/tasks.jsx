'use client';

import * as React from 'react';

import { Button, Icon } from '../kit';
import { CV_D, CV_ROOM, useCv } from './core';
import s from './tasks.module.css';
import { engine, useEngine } from '../engine';
import { StaffingOutcome, useSticky } from './staffing';
import { Editor } from './pages/inputs-editor';
import { ItemHistory } from './history';
import { SaveState, fetchJson } from './states';
import { ownerDueWords } from '../../lib/data/page/task-history.js';
import { REPORTED } from '../../lib/data/task-state.js';
import { MADE_SOURCE } from '../../lib/data/made.js';

/* Approved changes waiting to be made in another system. Each one: the exact
 * steps, Done when it's made, and, for a price, a check against the next Toast
 * upload that guests really paid the new price. */

const STATUS = {
  open: { tone: 'todo', icon: 'CircleDashed', label: 'To do' },
  done: { tone: 'info', icon: 'Hourglass', label: 'Done · waiting for the data' },
  verified: { tone: 'good', icon: 'BadgeCheck', label: 'Confirmed by the data' },
  mismatch: { tone: 'warn', icon: 'MessageSquareWarning', label: 'Data doesn’t show it yet' },
  cancelled: { tone: 'neutral', icon: 'CircleMinus', label: 'Cancelled' },
};

/** A change to this task that the server refused because someone else changed it first (engine.refuse), by its slot. */
const refusedSlot = (t) => `${t.roomId}/task:${t.id}`;

export function TaskRow({ t }) {
  const cv = useCv();
  const eng = useEngine();
  const live = t.status === 'open' || t.status === 'mismatch';
  // A staffing change stays open until its clock-ins confirm it: that's where its evidence shows.
  const [open, setOpen] = React.useState(live || (String(t.approvalId || '').startsWith('shift:') && t.status === 'done'));
  const [ticked, setTicked] = React.useState({});
  const st = STATUS[t.status] || STATUS.open;
  const manual = t.expect?.type !== 'price' && t.expect?.type !== 'made';
  // A supplier, waste, count, delivery or kitchen fix: the data it will show up in (lib/data/made.js MADE_SOURCE).
  const madeFrom = t.expect?.type === 'made' ? MADE_SOURCE[t.expect.check] : null;
  const shift = String(t.approvalId || '').startsWith('shift:');
  const [clocking, setClocking] = useSticky(`clock:${t.id}`, false);
  const act = (action, msg) => engine.taskAction(t.id, action).then((r) => r && cv.toast(msg));
  const id = `task-${t.id}`;
  const done = Object.values(ticked).filter(Boolean).length;
  // What the manager said happened (made, partly, declined, replaced), apart from what the data shows.
  const how = t.outcome?.reported?.how;
  const said = how && how !== 'done' && how !== 'cancel' ? REPORTED[how] : null;
  // The measurement step a verified change leads to: "started" only with a stored test (server/tasks.ts measureStep).
  const measure = t.outcome?.measure;
  return (
    <li className={`${s.task} ${open ? s.open : ''}`}>
      <button type="button" className={s.head} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Icon name={st.icon} size={15} className={s[st.tone]} />
        <span className={s.text}>
          <span className={s.title}>{t.title}</span>
          {/* Owner and date as the server reads them from the typed fields (server/tasks.ts listTasks); none typed, none drawn. */}
          <span className={s.sub}>{[t.system, `${said ? `${said.label}, ` : ''}${st.label}${t.note ? ` · ${t.note}` : ''}`, ...ownerDueWords(t)].join(' · ')}</span>
        </span>
        {live && <span className={s.steps}>{done}/{t.steps.length} steps</span>}
        <Icon name={open ? 'ChevronUp' : 'ChevronDown'} size={15} className={s.chev} />
      </button>
      {/* Someone else changed it first: the server's sentence, outside the fold so it shows on a closed row too. */}
      <SaveState k={`task:${t.id}`} room={t.roomId} what="this task" />
      {open && (
        <div id={id} className={s.body}>
          <ol className={s.list}>
            {t.steps.map((step, i) => (
              <li key={i}>
                <label className={ticked[i] ? s.ticked : undefined}>
                  {live ? <input type="checkbox" className="cv-tick" checked={!!ticked[i]} onChange={(e) => setTicked({ ...ticked, [i]: e.target.checked })} aria-label={`Step ${i + 1} done`} /> : <span className={s.num}>{i + 1}</span>}
                  <span>{step}</span>
                </label>
              </li>
            ))}
          </ol>
          {shift && <StaffingOutcome task={t} />}
          {measure && (measure.status === 'started'
            ? <p className={s.measure} data-measure="started">Its 28-day test has started. Follow it on Tests running.</p>
            : <p className={s.measure} data-measure="failed">Its test has not started: {measure.reason} {measure.who === 'person' ? 'This needs a person to fix it.' : 'Coversight tries again tonight.'}</p>)}
          {/* Clock-ins entered right here, on that shift's rows: no trip to another page. */}
          {clocking && t.expect?.date && (
            <div className={s.clockIn}>
              <Editor key={`clock-${t.id}`} kind="shifts" seed={null} startMode="grid"
                context={{ date: t.expect.date, meal: t.expect.meal, back: null, today: t.expect.date }} onBack={() => setClocking(false)} />
            </div>
          )}
          <div className={s.acts}>
            {live && <Button size="sm" icon="Check" onClick={() => act('done', shift ? 'Marked made, with your name and the time. Clock-ins entered after the shift confirm it.' : manual ? 'Marked done. Logged with your name and the time.' : madeFrom ? `Marked done. Coversight checks your ${madeFrom.toLowerCase()} for it as they come in.` : 'Marked done. The next Toast upload confirms the new price.')}>Done, it’s made</Button>}
            {shift && t.status !== 'verified' && !clocking && <Button size="sm" variant="secondary" icon="Clock" onClick={() => setClocking(true)}>Add clock-ins</Button>}
            {t.status === 'done' && <Button size="sm" variant="secondary" icon="Undo2" onClick={() => act('reopen', 'Reopened.')}>Not done after all</Button>}
            {live && <Button size="sm" variant="secondary" onClick={() => act('partly', REPORTED.partly.say)}>Partly made</Button>}
            {(live || t.status === 'done') && <Button size="sm" variant="ghost" onClick={() => act('decline', REPORTED.decline.say)}>We decided not to</Button>}
            {(live || t.status === 'done') && <Button size="sm" variant="ghost" onClick={() => act('supersede', REPORTED.supersede.say)}>Replaced by another change</Button>}
            {live && <Button size="sm" variant="ghost" onClick={() => act('cancel', REPORTED.cancel.say)}>Cancel</Button>}
          </div>
          {eng.mode === 'server' && <ItemHistory load={() => fetchJson(`/api/tasks?history=${encodeURIComponent(t.id)}`)} title={t.title} rev={t.version} />}
        </div>
      )}
    </li>
  );
}

/** Is there anything for the panel to draw for this room? Today asks before it gives the panel a place. */
export const tasksToShow = (eng, roomId) => (eng.tasks || []).some((t) => t.roomId === roomId && (t.status === 'open' || t.status === 'mismatch' || t.status === 'done' || eng.saveErrors?.[refusedSlot(t)]));

export function TasksPanel({ all = false }) {
  const eng = useEngine();
  const mine = (eng.tasks || []).filter((t) => all || t.roomId === CV_D.id);
  const live = mine.filter((t) => t.status === 'open' || t.status === 'mismatch' || t.status === 'done');
  const recent = mine.filter((t) => t.status === 'verified').slice(0, 3);
  // A task someone else just moved off this list (cancelled) stays until its refusal is read.
  const told = mine.filter((t) => eng.saveErrors?.[refusedSlot(t)] && !live.includes(t) && !recent.includes(t));
  if (!live.length && !recent.length && !told.length) return null;
  const todo = mine.filter((t) => t.status === 'open' || t.status === 'mismatch').length;
  return (
    <section className={s.panel} aria-labelledby="tasks-head">
      <div className={s.top}>
        <h3 className={s.h} id="tasks-head">Changes to make</h3>
        <span className={s.count}>{todo ? `${todo} to do` : 'All made'}</span>
        <span className={s.note}>Approved here, made by hand in the other system{all ? '' : ` for ${CV_ROOM.short}`}.</span>
      </div>
      <ul className={s.tasks}>
        {[...live, ...told, ...recent].map((t) => <TaskRow key={`${t.id}-${t.status}`} t={t} />)}
      </ul>
      {eng.mode === 'local' && <p className={s.local}><Icon name="Info" size={13} />Saved in this browser only until the server is set up.</p>}
    </section>
  );
}
