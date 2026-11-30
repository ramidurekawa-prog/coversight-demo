'use client';

/**
 * "Coversight is on it": every issue the room has, drawn as a pipeline of five
 * steps (Spotted, Your to-do, Being done, Testing, Proven) with a count on each.
 * Tap a step to see its items: one line each, a five-dot track, one figure
 * with its claim. Reads lib/ai/handled.js only; shared by Today and the
 * Levers board.
 */

import * as React from 'react';

import { TRACK, TRACK_HINT } from '../../lib/ai/handled';
import { Icon } from '../kit';
import { Claim } from './core';
import s from './handled.module.css';

const STEP_ICON = ['Search', 'CircleCheck', 'Wrench', 'FlaskConical', 'BadgeCheck'];
const AREA_ICON = { labor: 'Users', data: 'Database', stock: 'Package', comps: 'ShieldCheck', menu: 'UtensilsCrossed', delivery: 'Bike' };
const LEVER_ICON = {
  Labour: 'Users', Menu: 'UtensilsCrossed', Purchasing: 'Truck', Inventory: 'Package',
  Controls: 'ShieldCheck', Throughput: 'Armchair', Kitchen: 'ChefHat', Channels: 'Bike',
};

/** One figure with its claim icon. A prevented cost says so. */
export function IssueMoney({ m }) {
  if (!m) return null;
  return (
    <span className={s.money}>
      <b>${m.dollars.toLocaleString('en-US')}</b>{m.unit ? <span className={s.unit}>{m.unit}</span> : null}
      <Claim k={m.claim || 'none'} label={m.prevent ? 'Prevented' : undefined} />
    </span>
  );
}

/** Five dots, the current one filled. Labelled for screen readers. */
export function Track({ step, progress = null }) {
  return (
    <span className={s.track} role="img" aria-label={`Step ${step + 1} of ${TRACK.length}: ${TRACK[step]}`}>
      {TRACK.map((t, i) => <span key={t} className={`${s.dot} ${i < step ? s.dotPast : ''} ${i === step ? s.dotNow : ''} ${i === TRACK.length - 1 && i === step ? s.dotWin : ''}`} />)}
      {progress != null && <span className={s.bar} aria-hidden="true"><span style={{ width: `${Math.round(progress * 100)}%` }} /></span>}
    </span>
  );
}

function IssueLine({ i, onOpen }) {
  const body = (
    <>
      <Icon name={LEVER_ICON[i.lever] || AREA_ICON[i.area] || 'ListChecks'} size={16} className={s.lever} />
      <span className={s.text}>
        <span className={s.title}>{i.title}</span>
        <span className={s.sub}>{i.owner !== 'Coversight' && i.owner !== 'You' ? `${i.owner} · ` : ''}{i.doing}</span>
      </span>
      <Track step={i.step} progress={i.progress} />
      <IssueMoney m={i.money} />
    </>
  );
  return (
    <li className={s.line}>
      {onOpen ? <button type="button" className={s.lineBtn} onClick={() => onOpen(i)}>{body}</button> : <div className={s.lineBtn}>{body}</div>}
    </li>
  );
}

/**
 * The pipeline and the list under it.
 * @param {{ board: ReturnType<typeof import('../../lib/ai/handled').handledBoard>, onOpen?: (i: any) => void, onDetails?: () => void, details?: string, initial?: number|null, aside?: React.ReactNode, compact?: boolean }} props `compact` stacks the steps for a side rail
 */
export function HandledBoard({ board, onOpen, onDetails, details = 'Steps and history', initial = null, aside = null, compact = false, title = 'Coversight is on it', youAbove = false }) {
  const issues = [...board.you, ...board.handling, ...board.proven];
  const extra = board.more ? board.counts.you - board.you.length : 0;
  const per = TRACK.map((_, k) => issues.filter((i) => i.step === k).length + (k === 1 ? extra : 0));
  // What is in each step, by name: the first item's title, so a count is never the only thing shown.
  const firsts = TRACK.map((_, k) => issues.find((i) => i.step === k)?.title || null);
  const [open, setOpen] = React.useState(initial);
  const shown = open == null ? [] : issues.filter((i) => i.step === open);
  const id = React.useId();
  return (
    <section className={`${s.board} ${compact ? s.compact : ''}`} {...(title ? { 'aria-labelledby': `${id}-h` } : { 'aria-label': 'Every issue, step by step' })}>
      <div className={s.head}>
        {title ? <h3 id={`${id}-h`} className={s.h}>{title}</h3> : <p className={s.hint}>Tap a step to see what is in it.</p>}
        <span className={s.headRight}>
          {aside}
          {onDetails && <button type="button" className={s.link} onClick={onDetails}>{details}<Icon name="ArrowRight" size={14} /></button>}
        </span>
      </div>
      <ol className={s.steps}>
        {TRACK.map((t, k) => (
          <li key={t} className={s.stepWrap}>
            <button type="button" className={`${s.step} ${open === k ? s.stepOpen : ''} ${k === TRACK.length - 1 ? s.stepWin : ''} ${k === 1 ? s.stepYou : ''}`}
              aria-expanded={open === k} aria-controls={`${id}-list`} disabled={!per[k] || (k === 1 && youAbove)} onClick={() => setOpen(open === k ? null : k)}>
              <Icon name={STEP_ICON[k]} size={18} className={s.stepIcon} />
              <span className={s.count}>{per[k]}</span>
              <span className={s.stepLabel}>{t}</span>
              {!compact && <span className={s.stepHint}>{k === 1 && youAbove ? 'Listed in 1 above' : TRACK_HINT[k]}</span>}
              {!compact && !(k === 1 && youAbove) && firsts[k] && <span className={s.stepFirst}>{firsts[k]}{per[k] > 1 ? ` +${per[k] - 1}` : ''}</span>}
            </button>
          </li>
        ))}
      </ol>
      <div id={`${id}-list`}>
        {open != null && (
          <ul className={s.list} aria-label={TRACK[open]}>
            {shown.map((i) => <IssueLine key={i.id} i={i} onOpen={onOpen} />)}
            {open === 1 && extra > 0 && <li className={s.moreNote}>+{extra} more after these</li>}
          </ul>
        )}
      </div>
    </section>
  );
}

/** The two small links beside the board's title: what's coming up next, and the results so far. */
export function HandledAside({ soon = [], confirmed = null, onResults, onGo }) {
  const next = soon[0];
  return (
    <>
      {next && (
        <button type="button" className={s.chip} disabled={!next.go} onClick={() => next.go && onGo?.(next.go)}>
          <Icon name="CalendarClock" size={15} />Next: <b>{next.when}</b>
        </button>
      )}
      {onResults && (
        <button type="button" className={s.chip} onClick={onResults} aria-haspopup="dialog">
          <Icon name="BadgeCheck" size={15} />{confirmed?.week > 0 ? 'Results' : 'No results yet'}
        </button>
      )}
    </>
  );
}

/**
 * "Needs you": the asks after the lead card, one line each (what, one figure
 * with its claim, a due-today tag) and one tap to open it in place.
 * @param {{ items: any[], more?: number, onOpen: (cardId: string) => void }} props
 */
export function NeedsYou({ items, more = 0, onOpen, start = 1, title = 'Next up' }) {
  const id = React.useId();
  if (!items.length) return null;
  return (
    <section className={s.needs} aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`} className={s.h}>{title}</h3>
      <ol className={s.needList}>
        {items.map((i, k) => (
          <li key={i.id}>
            <button type="button" className={s.needRow} onClick={() => onOpen(i.cardId)} aria-haspopup="dialog">
              <span className={s.num} aria-label={`Number ${start + k}`}>{start + k}</span>
              <Icon name={LEVER_ICON[i.lever] || AREA_ICON[i.area] || 'ListChecks'} size={18} className={s.lever} />
              <span className={s.title}>{i.title}</span>
              {i.due === 'today' && <span className={s.due}><Icon name="Clock" size={13} />Today</span>}
              <IssueMoney m={i.money} />
              <Icon name="ChevronRight" size={16} className={s.chev} />
            </button>
          </li>
        ))}
      </ol>
      {more > 0 && <p className={s.moreNote}>+{more} more once these are done</p>}
    </section>
  );
}

/**
 * One numbered part of a page: a big number, a plain title, a count when it
 * has one and a one-line "what this is". Today reads as 1, 2, 3.
 * @param {{ n: number, title: string, sub?: string, count?: number|null, children: React.ReactNode }} props
 */
export function Part({ n, title, sub, count = null, children }) {
  const id = React.useId();
  return (
    <section className={s.part} aria-labelledby={`${id}-h`}>
      <div className={s.partHead}>
        <span className={s.partNum} aria-hidden="true">{n}</span>
        <span className={s.partText}>
          <h2 id={`${id}-h`} className={s.partTitle}>{title}{count != null && <span className={s.badge}>{count}</span>}</h2>
          {sub && <span className={s.partSub}>{sub}</span>}
        </span>
      </div>
      {children}
    </section>
  );
}
