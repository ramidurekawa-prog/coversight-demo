'use client';

import React from 'react';

import { Button, Icon } from '../kit';
import { CV_D, CV_DS, CV_ROOM, Claim, cvMoney, useCv } from './core';
import { engine, useEngine } from '../engine';
import { Held, ListState, TaskFailed, feedHold, useHold, useList, useTaskAdd } from './states';
import { deriveRoom } from '../../lib/data/model.js';
import { fixTask, leverSummary } from '../../lib/data/page/summary.js';
import { NOT_TESTABLE } from '../../lib/data/testable.js';
import { Part } from './handled';
import { PagePart, PageParts } from './page-parts';
import { ofTotal } from './full-total';
import s from './lever.module.css';

/* ================================================================ The lever page layout
 * Kitchen speed's layout, kept uncluttered: the answer in one line, the call
 * (one sentence, one number, one button) beside one labelled picture, what is
 * already handled, and everything else behind "See the detail". A page
 * supplies the words, the call and the picture; nothing here computes a figure. */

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

/** One figure with its label and claim. */
export function BigFig({ value, label, claim, tone }) {
  return (
    <div className={s.big}>
      <b className={`${s.fig} ${tone === 'bad' ? s.figBad : tone === 'good' ? s.figGood : ''}`}>{value}</b>
      <span className={s.figLabel}>{label}{claim && claim !== 'obs' && <Claim k={claim} />}</span>
    </div>
  );
}

/** What a move could add: its most likely figure first, with the range when it is only estimated. */
export const winText = (f) => (f.range || f.claim === 'est'
  ? (f.value > 0 && f.lo >= 0 ? `about ${cvMoney(Math.round(f.value))} a week (${cvMoney(Math.round(f.lo))} to ${cvMoney(Math.round(f.hi))})` : `${cvMoney(Math.round(f.lo))} to ${cvMoney(Math.round(f.hi))} a week`)
  : `${cvMoney(Math.round(f.value))} a week`);

/**
 * Coversight's call: one call, one sentence, one number, one button that says what it does.
 * fix: a Lever Check move (approves the same task as Lever Check); onAct: a page's own action instead.
 */
export function Call({ page, fix, title, line, cta, icon = 'Check', onAct, done, after, feeds = [], hold: own = null }) {
  const cv = useCv();
  const eng = useEngine();
  const t = fix ? fixTask(fix) : null;
  const task = t ? (eng.tasks || []).find((x) => x.roomId === CV_D.id && x.approvalId === t.approvalId && x.status !== 'cancelled') : null;
  const adding = useTaskAdd();
  const tasks = useList('tasks');
  /* The call rests on its evidence: it waits while a feed it reads has stopped coming in, the page's own reason
     (a count that was corrected, a reason that changed), or a screen whose numbers are old. Until the work list
     is in, whether it is already approved is not known, so it is not offered twice. */
  const hold = useHold(own || feedHold(feeds) || (t && tasks.loading ? 'Checking whether this is already on Today.' : null));
  const act = async () => {
    if (hold) return null;
    if (onAct) return onAct();
    const made = await adding.add(t.approvalId, { title: t.title, system: t.system || 'Coversight', diff: t.diff });
    if (made) cv.toast?.('Done. The steps are on Today, and we’ll check that it worked.');
    return made;
  };
  const busy = adding.busy;
  const isDone = done ?? !!task;
  return (
    <div className={`${s.call} ${isDone ? s.callDone : ''}`}>
      <span className={`${s.over} ${isDone ? s.good : ''}`}><Icon name={isDone ? 'CircleCheck' : 'Target'} size={15} />{isDone ? 'Approved' : 'The one thing to do'}</span>
      <h4 className={s.callTitle}>{title}</h4>
      {line && <p className={s.body}>{line}</p>}
      {fix && <span className={s.stake}><Icon name="TrendingUp" size={16} />Could add <b>{winText(fix)}</b><Claim k={fix.claim} />{ofTotal() && <span className={s.small}>{ofTotal()}</span>}</span>}
      <div className={s.row}>
        {isDone && task ? (
          <>
            <Chip tone="good" icon="ListChecks">The steps are on Today</Chip>
            <button type="button" className="cv-link" onClick={() => engine.taskAction(task.id, 'cancel')}>Undo</button>
          </>
        ) : !isDone ? (
          <Button icon={icon} onClick={act} disabled={busy || !!hold} data-agent-here={page} data-agent-label="Do it here">{busy ? 'Adding…' : cta}</Button>
        ) : null}
      </div>
      {!isDone && <Held reason={hold} />}
      {!isDone && t && tasks.failed && <ListState name="tasks" what="whether this is already on Today" />}
      <TaskFailed t={adding} what="this to Today" />
      {after}
    </div>
  );
}

/** Nothing to change: said in green. */
export function AllGood({ title, line }) {
  return (
    <div className={`${s.call} ${s.callDone}`}>
      <span className={`${s.over} ${s.good}`}><Icon name="CircleCheck" size={15} />Nothing to do</span>
      <h4 className={s.callTitle}>{title}</h4>
      {line && <p className={s.body}>{line}</p>}
    </div>
  );
}

/** What is already in hand for this lever: a test running, a saving proven, or a change on hold. */
function Handled({ lever }) {
  const cv = useCv();
  const h = lever?.handled;
  if (!h) return null;
  const [tone, icon, word] = h.kind === 'verified' ? ['good', 'BadgeCheck', 'Proven'] : h.kind === 'testing' ? ['info', 'FlaskConical', 'Being tested'] : ['warn', 'CirclePause', 'On hold'];
  return (
    <div className={s.handled}>
      <Chip tone={tone} icon={icon}>{word}</Chip>
      <span className={s.handledText}><b>{h.text}</b><span className={s.small}>{h.sub}</span></span>
      {h.kind === 'testing' && h.progress != null && <span className={s.bar} role="img" aria-label={`${h.progress}% of the way through the test`}><span style={{ width: `${h.progress}%` }} /></span>}
      <button type="button" className="cv-link" onClick={() => cv.go(h.kind === 'testing' ? 'windows' : 'proof')}>{h.kind === 'testing' ? 'See the test' : 'See the proof'}</button>
    </div>
  );
}

/**
 * Labelled bars, one number each. rows: { key, label, frac (0..1), text, tone: 'good'|'bad'|'mute', tick? (0..1), tickLabel? }
 */
export function Bars({ rows, label }) {
  return (
    <div className={s.bars} role="group" aria-label={label}>
      {rows.map((r) => (
        <div key={r.key || r.label} className={`${s.barRow} ${s[`bar_${r.tone}`] || ''}`}>
          <span className={s.barName}>{r.tone === 'bad' && <Icon name="TriangleAlert" size={15} />}{r.label}</span>
          <span className={s.barTrack}>
            <span className={s.barFill} style={{ width: `${Math.max(2, Math.min(100, r.frac * 100))}%` }} />
            {r.tick != null && <i className={s.barTick} style={{ left: `${Math.min(100, r.tick * 100)}%` }} title={r.tickLabel} />}
          </span>
          <span className={s.barVal}>{r.text}</span>
        </div>
      ))}
    </div>
  );
}

/** The key under a picture: what each colour or mark means. items: [kind, text], kind 'ok' | 'bad' | 'tick' | 'mute'. */
export function Key({ items }) {
  const cls = { ok: s.lgOk, bad: s.lgBad, tick: s.lgTick, mute: s.lgMute };
  return <div className={s.legend}>{items.map(([k, t]) => <span key={t}><i className={cls[k]} />{t}</span>)}</div>;
}

/** A segmented control for a picture's two or three views. */
export function Seg({ value, onChange, options, label = 'Show' }) {
  return (
    <div className={s.seg} role="group" aria-label={label}>
      {options.map(([k, text, icon]) => (
        <button key={k} type="button" className={`${s.segBtn} ${value === k ? s.segOn : ''}`} aria-pressed={value === k} onClick={() => onChange(k)}>{icon && <Icon name={icon} size={15} />}{text}</button>
      ))}
    </div>
  );
}

/** The quiet notes inside the detail: sources, method, feeds. */
export function Notes({ children }) {
  return <ul className={s.notes}>{children}</ul>;
}

/**
 * The page: the answer, then the call beside the one picture, what's already handled, and the detail behind one click.
 * `after`: a page's own section under the call and picture, above the detail.
 * `handling` switches on Today's numbered parts: 1 Your to-do (the call), 2 How it's going (the picture),
 * 3 Coversight is handling the rest, 4 The detail. `detailOpen`/`onDetail` let the page open its detail in place.
 * @param {{ name: string, page: string, lever: any, title: string, call: React.ReactNode, picTitle: string, picSub?: string, picture: React.ReactNode, detailHint?: string, children?: React.ReactNode, handling?: React.ReactNode, todo?: number, detailOpen?: boolean, onDetail?: (open: boolean) => void }} props
 */
export function LeverPage({ name, page, lever, title, call, picTitle, picSub, picture, detailHint, children, handling = null, todo = 0, detailOpen, onDetail, after = null }) {
  const cv = useCv();
  const [own, setOwn] = React.useState(false);
  const open = detailOpen ?? own;
  const setOpen = (f) => { const next = typeof f === 'function' ? f(open) : f; setOwn(next); onDetail?.(next); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  React.useEffect(() => { setOpen(false); }, [CV_D.id]);
  if (lever?.status === 'nodata') {
    const miss = lever.missing?.[0] || 'your data';
    return (
      <div className={`cv-page wide ${s.page}`}>
        <h2 className={s.title}>Add {miss} to switch {name.toLowerCase()} on</h2>
        <div className={s.call}>
          {/* The missing data is named as Lever Check names it (its case kept: "Toast", "DoorDash"). */}
          <p className={s.body}>This page reads {miss}. Until it arrives there is nothing honest to show.</p>
          {/* next: false — the page takes this data itself, right below (Sales channels' fee rates and packaging price). */}
          {lever.next !== false && <div className={s.row}><Button icon="Plus" onClick={() => cv.go(lever.next?.go || 'inputs')}>{lever.next?.label || `Add ${miss}`}</Button></div>}
        </div>
        {after}
      </div>
    );
  }
  const detail = children && (
    <section className={s.detail} id="lever-detail" tabIndex={-1}>
      <button type="button" className={s.seeWhy} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name={open ? 'ChevronUp' : 'ChevronDown'} size={18} />{open ? 'Hide the detail' : 'See the detail'}
        {detailHint && !handling && <span className={s.small}>{detailHint}</span>}
      </button>
      {open && <div className={s.why}>{children}</div>}
    </section>
  );
  return (
    <div className={`cv-page wide ${s.page}`}>
      <header className={s.head}>
        {/* The breadcrumb already names the page and room; the numbered layout drops the repeat above the headline. */}
        {!handling && <span className={s.overHead}>{name} · {CV_ROOM.short || CV_ROOM.name}</span>}
        <h2 className={s.title}>{title}</h2>
        {/* A lever no 28-day test can prove yet says so, so nothing on it reads as saved (lib/data/testable.js). */}
        {NOT_TESTABLE[lever?.id] && <p className={s.small} data-untested={lever.id}><Claim k="est" /> {NOT_TESTABLE[lever.id].say}</p>}
      </header>
      <PageParts page={page}>
      <PagePart id="call" numbered={handling ? 2 : 0}>
      {handling ? (
          <div className={`${s.hero} ${s.heroParts}`}>
            <Part n={1} title="Your to-do" count={todo || null} sub={todo ? 'One tap. Coversight does the rest.' : 'Nothing needs you here right now.'}>{call}</Part>
            <Part n={2} nth={1} title="How it’s going" sub={picSub}>
              <section className={s.picture} aria-label={picTitle}>
                <div className={s.picHeadText}><h3 className={s.picTitle}>{picTitle}</h3></div>
                {picture}
              </section>
            </Part>
          </div>
      ) : (
          <div className={s.hero}>
            {call}
            <section className={s.picture} aria-label={picTitle}>
              <div className={s.picHeadText}><h3 className={s.picTitle}>{picTitle}</h3>{picSub && <span className={s.small}>{picSub}</span>}</div>
              {picture}
            </section>
          </div>
      )}
      </PagePart>
      <PagePart id="handled" numbered={handling ? 1 : 0}>
        {handling
          ? <Part n={3} title="Coversight is handling the rest" sub="Tap one to see it here."><Handled lever={lever} />{handling}</Part>
          : <Handled lever={lever} />}
      </PagePart>
      {after && <PagePart id="more">{after}</PagePart>}
      {children && (
        <PagePart id="detail" numbered={handling ? 1 : 0}>
          {handling ? <Part n={4} title="The detail" sub={detailHint}>{detail}</Part> : detail}
        </PagePart>
      )}
      </PageParts>
    </div>
  );
}

export { plural, s as leverStyles };
