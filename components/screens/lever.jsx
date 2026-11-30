'use client';

import React from 'react';

import { Button, Icon } from '../kit';
import { CV_D, CV_DS, CV_ROOM, Claim, cvMoney, useCv } from './core';
import { engine, useEngine } from '../engine';
import { deriveRoom } from '../../lib/data/model.js';
import { fixTask, leverSummary } from '../../lib/data/page/summary.js';
import s from './lever.module.css';

/* ================================================================ The lever page layout
 * The layout Kitchen speed set, shared by the other lever pages: the answer
 * and one big number (the Lever Check card's own figure and status), the one
 * thing to do beside one picture, what is already in hand, and the detail
 * behind "See why". A page supplies its title, its action and its picture;
 * nothing here computes a figure. */

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** This room's Lever Check cards, by lever id: the same read the hub shows, so the page can never disagree with it. */
export function useLevers() {
  const eng = useEngine();
  const real = eng.mode === 'server' && eng.org && !eng.org.sample;
  const view = React.useMemo(
    () => leverSummary(CV_D, { windows: real ? eng.windows || [] : null, matchedWeeks: CV_DS.matchedWeeks || [], group: Object.keys(CV_DS.rooms).map((id) => deriveRoom(CV_DS, id)) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [CV_D, real, eng.windows],
  );
  return React.useCallback((id) => view.levers.find((l) => l.id === id) || null, [view]);
}

export function Chip({ tone = 'mute', icon, children }) {
  return <span className={`${s.chip} ${s[`chip_${tone}`] || ''}`}>{icon && <Icon name={icon} size={14} />}{children}</span>;
}

const TONE = { good: 'good', watch: 'warn', bad: 'bad', nodata: 'mute' };

/** One headline figure: the Lever Check card's number, its label and its claim. */
export function BigFig({ lever, label }) {
  if (!lever?.big) return null;
  const allGood = lever.big.value === 'All good';
  return (
    <div className={s.big}>
      <b className={`${s.fig} ${lever.status === 'bad' ? s.figBad : allGood ? s.figGood : ''}`}>{lever.big.value}</b>
      <span className={s.figLabel}>{label || lever.big.label} <Claim k={lever.big.claim} /></span>
    </div>
  );
}

/** What a move could add, in words that match its claim. */
export const winText = (f) => (f.range || f.claim === 'est'
  ? `${cvMoney(Math.max(0, Math.round(f.lo)))} to ${cvMoney(Math.round(f.hi))} a week`
  : `about ${cvMoney(Math.round(f.value))} a week`);

/** The one thing to do: a ready move, its stake with its claim, and the single filled button. */
export function MoveCard({ page, fix, over = 'The one thing to do', title, why, aim, cta = 'Approve this fix', icon = 'Check', onAct, done, children, note }) {
  const cv = useCv();
  const eng = useEngine();
  const t = fix ? fixTask(fix) : null;
  const task = t ? (eng.tasks || []).find((x) => x.roomId === CV_D.id && x.approvalId === t.approvalId && x.status !== 'cancelled') : null;
  const [busy, setBusy] = React.useState(false);
  const approve = async () => {
    if (onAct) return onAct();
    setBusy(true);
    const made = await engine.createTask(t.approvalId, { title: t.title, system: t.system || 'Coversight', diff: t.diff });
    setBusy(false);
    if (made) cv.toast?.('Approved. The steps are on Today, and we’ll check that it worked.');
    return made;
  };
  const isDone = done ?? !!task;
  return (
    <section className={`${s.card} ${s.move} ${isDone ? s.moveDone : ''}`} aria-label="The one thing to do">
      <span className={`${s.over} ${isDone ? s.good : ''}`}><Icon name={isDone ? 'CircleCheck' : 'Target'} size={15} />{isDone ? 'In hand' : over}</span>
      <h3 className={s.moveTitle}>{title || fix?.title}</h3>
      {(why || fix?.why) && <p className={s.body}>{why || fix.why}</p>}
      {fix && (
        <div className={s.stake}>
          <Icon name="TrendingUp" size={16} />
          <span>Could add <b>{winText(fix)}</b>. Potential until a test proves it.</span>
          <Claim k={fix.claim} />
        </div>
      )}
      {aim && <p className={s.small}>{aim}</p>}
      {typeof children === 'function' ? children(isDone) : children}
      <div className={s.row}>
        {isDone && task ? (
          <>
            <Chip tone="good" icon="ListChecks">Approved. The steps are on Today</Chip>
            <button type="button" className="cv-link" onClick={() => engine.taskAction(task.id, 'cancel')}>Undo</button>
          </>
        ) : !isDone ? (
          <Button icon={icon} onClick={approve} disabled={busy} data-agent-here={page} data-agent-label="Do it here">{cta}</Button>
        ) : null}
        {note && <span className={s.small}>{note}</span>}
      </div>
    </section>
  );
}

/** Nothing to change: said in green, with what keeps watching. */
export function AllGood({ title, body, children }) {
  return (
    <section className={`${s.card} ${s.allGood}`}>
      <span className={`${s.over} ${s.good}`}><Icon name="CircleCheck" size={15} />Nothing to change</span>
      <h3 className={s.moveTitle}>{title}</h3>
      <p className={s.body}>{body}</p>
      {children}
    </section>
  );
}

/** What is already in hand for this lever: a test running, a saving banked, or a change on hold. */
export function Handled({ lever }) {
  const cv = useCv();
  const h = lever?.handled;
  if (!h) return null;
  const [tone, icon, word] = h.kind === 'verified' ? ['good', 'BadgeCheck', 'Proven'] : h.kind === 'testing' ? ['info', 'FlaskConical', 'Being tested'] : ['warn', 'CirclePause', 'On hold'];
  return (
    <section className={`${s.card} ${s.handled}`} aria-label="Already in hand">
      <Chip tone={tone} icon={icon}>{word}</Chip>
      <span className={s.handledText}><b>{h.text}</b><span className={s.small}>{h.sub}</span></span>
      {h.kind === 'testing' && h.progress != null && <span className={s.bar} role="img" aria-label={`${h.progress}% of the way through the test`}><span style={{ width: `${h.progress}%` }} /></span>}
      <button type="button" className="cv-link" onClick={() => cv.go(h.kind === 'testing' ? 'windows' : 'proof')}>{h.kind === 'testing' ? 'See the test' : 'See the proof'}</button>
    </section>
  );
}

/**
 * Labelled bars, one number each. rows: { key, label, sub?, frac (0..1), text, tone: 'good'|'bad'|'mute', tick? (0..1), tickLabel? }
 */
export function Bars({ rows, label, note }) {
  return (
    <div className={s.bars} role="group" aria-label={label}>
      {rows.map((r) => (
        <div key={r.key || r.label} className={`${s.barRow} ${s[`bar_${r.tone}`] || ''}`}>
          <span className={s.barName}>{r.tone === 'bad' && <Icon name="TriangleAlert" size={15} />}{r.label}{r.sub && <small>{r.sub}</small>}</span>
          <span className={s.barTrack}>
            <span className={s.barFill} style={{ width: `${Math.max(2, Math.min(100, r.frac * 100))}%` }} />
            {r.tick != null && <i className={s.barTick} style={{ left: `${Math.min(100, r.tick * 100)}%` }} title={r.tickLabel} />}
          </span>
          <span className={s.barVal}>{r.text}</span>
        </div>
      ))}
      {note && <p className={s.picNote}>{note}</p>}
    </div>
  );
}

/** A segmented control for the picture's two or three views. */
export function Seg({ value, onChange, options, label = 'Show' }) {
  return (
    <div className={s.seg} role="group" aria-label={label}>
      {options.map(([k, text, icon]) => (
        <button key={k} type="button" className={`${s.segBtn} ${value === k ? s.segOn : ''}`} aria-pressed={value === k} onClick={() => onChange(k)}>{icon && <Icon name={icon} size={15} />}{text}</button>
      ))}
    </div>
  );
}

/** The detail, behind one click. */
export function SeeWhy({ hint, children }) {
  const [open, setOpen] = React.useState(false);
  return (
    <section className={s.card}>
      <button type="button" className={s.seeWhy} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name={open ? 'ChevronUp' : 'ChevronDown'} size={18} />{open ? 'Hide the detail' : 'See why'}
        <span className={s.small}>{hint}</span>
      </button>
      {open && <div className={s.why}>{children}</div>}
    </section>
  );
}

/** The quiet notes at the foot of the detail: sources, method, feeds. */
export function Notes({ children }) {
  return <ul className={s.notes}>{children}</ul>;
}

/** Three plain lines: what to tell the team, the fix, how we'll know. */
export function Playbook({ tell, fix, check }) {
  const rows = [['MessageSquare', 'What to tell the team', tell], ['Wrench', 'The fix', fix], ['BadgeCheck', 'How we’ll know it worked', check]].filter((r) => r[2]);
  return (
    <div className={s.whyGrid}>
      {rows.map(([icon, label, text]) => (
        <div key={label} className={s.whyBox}>
          <span className={s.whyLabel}><Icon name={icon} size={14} />{label}</span>
          <span className={s.whyText}>{text}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * The page: answer, one number, chips; the move beside the picture; what's in hand; the detail.
 * @param {{ name: string, lever: any, title: string, figs?: React.ReactNode, chips?: React.ReactNode, move: React.ReactNode, picture: React.ReactNode, children?: React.ReactNode, foot?: React.ReactNode, extra?: React.ReactNode }} props
 */
export function LeverPage({ name, lever, title, figs, chips, move, picture, extra, children, foot }) {
  const cv = useCv();
  const rank = lever?.rank;
  if (lever?.status === 'nodata') {
    const miss = lever.missing?.[0] || 'your data';
    return (
      <div className={`cv-page wide ${s.page}`}>
        <header className={s.head}>
          <span className={s.overHead}>{name} · {CV_ROOM.name}</span>
          <h2 className={s.title}>Add {miss} to switch {name.toLowerCase()} on</h2>
          <p className={s.body}>This page reads {miss.toLowerCase()}. Until it arrives there is nothing honest to show here, so nothing is shown.</p>
        </header>
        <section className={`${s.card} ${s.lockCard}`}>
          <div className={s.row}><Button icon="Plus" onClick={() => cv.go(lever.next?.go || 'inputs')}>{lever.next?.label || `Add ${miss}`}</Button></div>
        </section>
      </div>
    );
  }
  return (
    <div className={`cv-page wide ${s.page}`}>
      <header className={s.head}>
        <span className={s.overHead}>{name} · {CV_ROOM.name}</span>
        <h2 className={s.title}>{title}</h2>
        <div className={s.headline}>
          {figs || <BigFig lever={lever} />}
          <div className={s.chips}>
            {chips}
            {rank && <Chip tone={rank.tone === 'good' ? 'good' : rank.tone === 'bad' ? 'bad' : 'mute'} icon="Store">{rank.text}</Chip>}
          </div>
        </div>
      </header>
      <div className={s.hero}>
        {move}
        <section className={`${s.card} ${s.picture}`}>{picture}</section>
      </div>
      <Handled lever={lever} />
      {extra}
      {children}
      {foot && <p className={s.foot}><Icon name="Info" size={15} />{foot}</p>}
    </div>
  );
}

export { plural, TONE, s as leverStyles };
