'use client';

/* What Lever Check and Home both draw: the ring of levers, the "do this first" strip and the panel that approves a
 * fix in place. One copy, so both pages name the same first thing and make the same task. Figures come from
 * leverSummary() (lib/data/page/summary.js); nothing here works one out. */
import * as React from 'react';

import { can } from '../../lib/auth/roles.js';
import { about, monthOf } from '../../lib/data/page/home-outcome';
import { STATUS, STATUS_ORDER, fixTask, fixTaskOnToday } from '../../lib/data/page/summary';
import { stepsFor } from '../../lib/data/writebacks';
import { engine, useEngine } from '../engine';
import { Button, Icon } from '../kit';
import { CV_CLAIM, CV_D, cvMoney, useCv } from './core';
import { ofTotal } from './full-total';
import { Held, TaskFailed, useHold, useList, useRole, useTaskAdd } from './states';
import s from './pages/summary.module.css';

/** Each status's colour; always drawn with its word beside it. */
const TONE = { bad: 'var(--error-600)', failed: 'var(--warning-600)', watch: 'var(--warning-500)', good: 'var(--success-600)', nodata: 'var(--border-strong)' };

/** A claim as its icon only, for a dollar inside a sentence; the name is in the tooltip and for screen readers. */
function ClaimDot({ k, light }) {
  if (!k || k === 'none' || k === 'obs') return null;
  const c = CV_CLAIM[k];
  return <span className={`${s.claimDot} ${light ? s.claimLight : ''}`} title={`${c.label}: ${c.tip}`} aria-label={c.label} role="img"><Icon name={c.icon} size={13} keep /></span>;
}

/** One arc per lever, coloured by status, worst first; the count on track in the middle. */
function HealthRing({ levers, good }) {
  const R = 52, C = 2 * Math.PI * R, gap = 5;
  const seg = C / levers.length;
  const sorted = [...levers].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
  return (
    <svg className={s.ring} viewBox="0 0 132 132" width="132" height="132" role="img" aria-label={`${good} of ${levers.length} levers look good. ${sorted.map((l) => `${l.name}: ${STATUS[l.status].label}`).join('; ')}`}>
      <g transform="rotate(-90 66 66)">
        {sorted.map((l, i) => (
          <circle key={l.id} cx="66" cy="66" r={R} fill="none" stroke={TONE[l.status]} strokeWidth="12" strokeLinecap="round"
            strokeDasharray={`${seg - gap} ${C - seg + gap}`} strokeDashoffset={-i * seg} />
        ))}
      </g>
      <text x="66" y="64" textAnchor="middle" className={s.ringBig}>{good}/{levers.length}</text>
      <text x="66" y="84" textAnchor="middle" className={s.ringSmall}>look good</text>
    </svg>
  );
}

const winText = (f) => (f.range ? `${cvMoney(Math.round(f.lo))} to ${cvMoney(Math.round(f.hi))}/wk` : `+${cvMoney(Math.round(f.value))}/wk`);

/** The same fix over a month, rounded: it is an estimate. */
const monthText = (f) => (f.range ? `${cvMoney(about(monthOf(f.lo)))} to ${cvMoney(about(monthOf(f.hi)))} a month` : `${cvMoney(about(monthOf(f.value)))} a month`);

/* ---------------------------------------------------------------- fix it here
 * Approving a fix happens on this page: the same task the lever page would make
 * (same approval id), with the steps shown first and Undo after. */
function FixPanel({ f, onClose }) {
  const cv = useCv();
  const eng = useEngine();
  const ref = React.useRef(null);
  React.useEffect(() => { ref.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); }, [f.id]);
  const t = fixTask(f);
  // The same finding may already be on Today from the weekly meeting or the plan, under their own id.
  const onToday = fixTaskOnToday(f, eng.tasks, CV_D.id, CV_D.candidates);
  const task = onToday?.task ?? null;
  // Approving is acting on the room: a role that may not (the accountant) reads the fix and leaves it to a manager.
  const role = useRole();
  const mayAct = role == null || can(role, 'room.write');
  const steps = t.system ? stepsFor(t.system, t.diff).slice(0, -1) : null;
  const adding = useTaskAdd();
  const tasks = useList('tasks');
  // Until the work list is in, whether this is already approved isn't known; the screen's numbers must be current.
  const hold = useHold(tasks.loading ? 'Checking whether this is already on Today.' : null);
  const approve = async () => {
    if (hold) return;
    const made = await adding.add(t.approvalId, { title: t.title, system: t.system || 'Coversight', diff: t.diff });
    if (made) cv.toast?.('Approved. The steps are on Today, and we’ll check that it worked.');
  };
  return (
    <section ref={ref} className={`${s.fix} ${task ? s.fixDone : ''}`} aria-label={`Fix: ${f.title}`}>
      <div className={s.fixMain}>
        <span className={s.fixLabel}>{task ? (onToday.mine ? 'Approved' : 'On Today') : mayAct ? 'Fix it here' : 'Suggested fix'}</span>
        <span className={s.fixTitle}>{f.title}</span>
        <span className={s.fixWin}>Could add {winText(f)} <ClaimDot k={f.claim} />{ofTotal() ? ` ${ofTotal()}` : ''}</span>
        {f.why && <p className={s.fixWhy}>{f.why}</p>}
        {steps && !task && (
          <ol className={s.fixSteps} aria-label="What happens next">
            {steps.map((x) => <li key={x}>{x}</li>)}
          </ol>
        )}
        {task && <p className={s.fixWhy}>{onToday.mine ? 'The steps are on Today.' : 'Already on Today from your weekly meeting or plan.'} Tap Done there when it’s made, and we’ll check that it worked.</p>}
        {!task && <Held reason={hold} />}
        <TaskFailed t={adding} what="this fix to Today" />
      </div>
      <div className={s.fixSide}>
        {task ? (
          <>
            <span className={s.fixOk}><Icon name="CircleCheck" size={16} />{onToday.mine ? 'Approved' : 'On Today'}</span>
            {onToday.mine && mayAct && <button type="button" className={s.link} onClick={() => engine.taskAction(task.id, 'cancel')}>Undo</button>}
          </>
        ) : !mayAct ? (
          <>
            <span className={s.fixWhy}>View only: an owner or manager approves this.</span>
            <button type="button" className={s.link} onClick={onClose}>Close</button>
          </>
        ) : (
          <>
            <Button icon="Check" onClick={approve} disabled={!!hold || adding.busy}>{adding.busy ? 'Approving…' : 'Approve this fix'}</Button>
            <button type="button" className={s.link} onClick={onClose}>Not now</button>
          </>
        )}
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------- start here */
/** `brief`: the thing to fix, what it could add a month and the button, with nothing else beside it (Home). */
function StartHere({ view, go, onFix, brief = false }) {
  const red = view.levers.filter((l) => l.status === 'bad');
  const t = view.top;
  const l = red[0];
  if (!l && !t) return null;
  const bad = !!l;
  return (
    <section className={`${s.start} ${bad ? s.start_bad : s.start_move}`} aria-label="Start here">
      <span className={s.startIcon}><Icon name={bad ? l.icon : 'CircleCheck'} size={22} /></span>
      <div className={s.startMain}>
        <span className={s.startLabel}>{bad ? <>{brief ? 'Next problem to fix' : 'Fix this first'} · {l.name}</> : <>Your best move this week · {t.lever}</>}</span>
        <span className={s.startTitle}>{bad ? (l.bad?.text ?? l.name) : t.title}</span>
        <span className={s.startSub}>
          {bad
            ? <>{!brief && <>{l.big.value} {l.big.label} <ClaimDot k={l.big.claim} /></>}{l.fix && <>{brief ? '' : ' · '}Fixing it could add <b>{brief ? monthText(l.fix) : winText(l.fix)}</b> <ClaimDot k={l.fix.claim} /></>}</>
            : <>About <b>{brief ? monthText(t) : `${cvMoney(Math.round(t.value))} a week`}</b> if it works <ClaimDot k={t.claim} /></>}
        </span>
      </div>
      <div className={s.startSide}>
        {bad
          ? <Button icon="Wrench" onClick={() => (l.fix ? onFix(l.fix) : go(l.go))}>{`Fix ${l.name.toLowerCase()}`}</Button>
          : <Button icon="Wrench" onClick={() => (t.move ? onFix(t.move) : go(t.go))}>Fix it now</Button>}
        {!brief && bad && t?.kind === 'move' && t.go !== l.go && (
          <button type="button" className={s.nextWin} onClick={() => (t.move ? onFix(t.move) : go(t.go))}>After that: {t.title} <b>+{cvMoney(Math.round(t.value))}/wk</b> <Icon name="ArrowRight" size={13} /></button>
        )}
      </div>
    </section>
  );
}

export { ClaimDot, FixPanel, HealthRing, StartHere, TONE, winText };
