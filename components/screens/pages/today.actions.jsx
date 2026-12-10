'use client';

/**
 * Today's one place to take, manage and track actions (Ramidu, 2026-12-10).
 *
 *  - ActionTabs: the money tracker and the three lists in one row. Each tab is a
 *    count and one figure with its claim: To do and In progress are potential,
 *    Results counts only proven money (green). Nothing is added across claims.
 *  - ActionRow: one action, one line. What it is, who has it and by when, a
 *    four-part bar (Suggested, Approved, Done, Proven) and at most one button.
 *  - ActionPanel: the action opened in place: where it stands, who has it, the
 *    steps, and the moves a task may make (lib/data/task-state.js).
 *
 * Reads lib/ai/handled.js only. Every action approved on any page is a task, and
 * every task in the room shows here, so nothing approved elsewhere is lost.
 */

import * as React from 'react';

import { TRACK, TRACK_HINT, TABS, dueState } from '../../../lib/ai/handled';
import { dayWords } from '../../../lib/data/page/task-history';
import { Button, Icon } from '../../kit';
import { Claim } from '../core';
import { IssueMoney } from '../handled';
import { Panel } from './today.review';
import s from './today.actions.module.css';

/** "$291/wk" from a tab's money: the largest claim's total only, its claim beside it. */
function TabMoney({ rows, win }) {
  const m = rows?.[0];
  if (!m) return null;
  return (
    <span className={`${s.tabMoney} ${win ? s.win : ''}`}>
      <b>${m.dollars.toLocaleString('en-US')}</b>{m.unit ? <span className={s.unit}>{m.unit}</span> : null}
      <Claim k={m.claim || 'none'} bare />
    </span>
  );
}

/** What a tab says under its count when it has no money of its own: one short phrase. */
const TAB_EMPTY = { todo: 'Nothing waiting', doing: 'Nothing under way', results: 'None yet' };
const TAB_WORD = { todo: 'potential', doing: 'potential', results: 'proven' };

/**
 * The tracker and the tabs, one row.
 * @param {{ tabs: any, value: string, onChange: (id: string) => void }} props
 */
export function ActionTabs({ tabs, value, onChange, todo = null }) {
  const keys = (e, k) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const next = TABS[(k + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length].id;
    onChange(next);
    e.currentTarget.parentElement?.querySelector(`[data-tab="${next}"]`)?.focus();
  };
  return (
    <div className={s.tabs} role="tablist" aria-label="Your actions">
      {TABS.map((t, k) => {
        const n = t.id === 'todo' && todo != null ? todo : tabs.counts[t.id];
        const money = tabs.money[t.id];
        const on = value === t.id;
        return (
          <button key={t.id} type="button" role="tab" data-tab={t.id} id={`act-tab-${t.id}`} aria-selected={on} aria-controls="act-panel" tabIndex={on ? 0 : -1}
            className={`${s.tab} ${on ? s.tabOn : ''}`} onClick={() => onChange(t.id)} onKeyDown={(e) => keys(e, k)}>
            <span className={s.tabTop}><span className={s.tabLabel}>{t.label}</span><span className={s.tabCount}>{n}</span></span>
            {money.length ? (
              <span className={s.tabSub}><TabMoney rows={money} win={t.id === 'results'} /><span className={s.tabWord}>{TAB_WORD[t.id]}</span></span>
            ) : (
              <span className={`${s.tabSub} ${s.tabQuiet}`}>{n ? `${n} ${n === 1 ? 'action' : 'actions'}` : TAB_EMPTY[t.id]}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Four parts, filled up to where the action is. A test fills the last part as far as it has run. Proven is green.
 * Labelled for screen readers; the step's name sits beside it so nobody reads colour alone.
 */
export function LifeBar({ step, progress = null, stage }) {
  const won = stage === 'proven';
  const missed = stage === 'learned';
  return (
    <span className={s.life} role="img" aria-label={`Step ${step + 1} of ${TRACK.length}: ${TRACK[step]}`}>
      <span className={s.lifeParts} aria-hidden="true">
        {TRACK.map((t, k) => {
          const fill = k < step || (k === step) ? 1 : k === step + 1 && progress != null ? progress : 0;
          return (
            <span key={t} className={`${s.part} ${won ? s.partWin : ''} ${missed ? s.partMiss : ''} ${k === step && !won && !missed ? s.partNow : ''}`}>
              <span style={{ width: `${Math.round(fill * 100)}%` }} />
            </span>
          );
        })}
      </span>
      <span className={`${s.lifeWord} ${won ? s.win : ''}`}>{missed ? 'Didn’t prove out' : TRACK[step]}</span>
    </span>
  );
}

/** A due day in a few letters: "today", "tomorrow", "Fri" within the week, else "Nov 13". */
function shortDue(due, today) {
  if (!due) return null;
  if (due === 'today' || due === today) return 'today';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return due;
  const days = Math.round((Date.parse(`${due}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 864e5);
  if (days === 1) return 'tomorrow';
  const d = new Date(`${due}T12:00:00Z`);
  return days > 1 && days < 7 ? d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** Who has it and by when, in words; a late one says so in red, today in amber. */
function OwnerLine({ i, today, onOwner }) {
  const due = dueState(i, today);
  const when = shortDue(i.due, today);
  const who = i.owner || (i.stage === 'with_team' ? 'No one yet' : null);
  const words = [who, when ? `due ${when}` : null].filter(Boolean).join(' · ');
  const body = (
    <>
      {words || i.doing}
      {due === 'late' && <span className={s.late}>Late</span>}
      {due === 'today' && i.stage === 'with_team' && <span className={s.today}>Today</span>}
    </>
  );
  if (onOwner) return <button type="button" className={`${s.meta} ${s.metaBtn} ${!i.owner ? s.noOwner : ''}`} onClick={onOwner} aria-label={`${words}. Change who has it`}>{body}</button>;
  return <span className={s.meta}>{body}</span>;
}

/**
 * One action, one line.
 * @param {{ i: any, today: string, meId: string|null, canAct: boolean, onOpen: (i: any) => void, onOwner?: (i: any) => void, onMade?: (i: any) => void, onNudge?: (i: any) => void, busy?: boolean, picker?: React.ReactNode }} props
 */
export function ActionRow({ i, today, meId, canAct, onOpen, onOwner, onMade, onNudge, busy = false, picker = null }) {
  const isTask = !!i.taskId;
  const mine = !i.ownerId || i.ownerId === meId;
  const canOwn = canAct && isTask && i.stage === 'with_team' && !!onOwner;
  let act = null;
  if (canAct && i.stage === 'with_team') {
    if (isTask && !i.owner) act = <Button variant="secondary" size="sm" disabled={busy} onClick={() => onOwner?.(i)}>Give it to…</Button>;
    else if (isTask && !mine && onNudge) act = <Button variant="secondary" size="sm" disabled={busy} onClick={() => onNudge(i)}>Nudge</Button>;
    else if (onMade) act = <Button variant="secondary" size="sm" disabled={busy} onClick={() => onMade(i)}>Mark made</Button>;
  }
  return (
    <li className={s.row}>
      <div className={s.rowMain}>
        <button type="button" className={s.rowOpen} onClick={() => onOpen(i)} aria-haspopup="dialog">
          <span className={s.rowTitle}>{i.title}</span>
        </button>
        {i.stage === 'with_team' || (i.owner && i.who !== 'coversight') ? <OwnerLine i={i} today={today} onOwner={canOwn ? () => onOwner(i) : null} /> : <span className={s.meta}>{i.held ? 'Waiting on data' : i.progress != null ? `${i.label} · ${Math.round(i.progress * 100)}% through` : i.doing}</span>}
      </div>
      <LifeBar step={i.step} progress={i.progress} stage={i.stage} />
      <span className={`${s.rowMoney} ${i.stage === 'proven' ? s.rowWin : ''}`}>{i.money && !(i.tab === 'results' && i.stage !== 'proven') ? <IssueMoney m={i.money} /> : null}</span>
      <span className={s.rowAct}>{act}</span>
      {picker}
    </li>
  );
}

/** A few days to pick from, in the room's own day: today, tomorrow, and the next three. */
function dayChoices(today) {
  const out = [];
  const base = Date.parse(`${today}T12:00:00Z`);
  for (let k = 0; k < 5; k++) {
    const iso = new Date(base + k * 864e5).toISOString().slice(0, 10);
    out.push({ iso, label: k === 0 ? 'Today' : k === 1 ? 'Tomorrow' : new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }) });
  }
  return out;
}

/**
 * Who makes it, and by when: two rows of choices and Save. `people`: teammates who may take it ({ ownerId, name, sub }).
 */
export function OwnerPicker({ i, people, today, onSave, onCancel, busy = false }) {
  const [who, setWho] = React.useState(i.ownerId || null);
  const [due, setDue] = React.useState(/^\d{4}-\d{2}-\d{2}$/.test(i.due || '') ? i.due : null);
  const days = dayChoices(today);
  const id = React.useId();
  const person = people.find((p) => p.ownerId === who) || null;
  return (
    <div className={s.picker} role="group" aria-labelledby={`${id}-h`}>
      <p id={`${id}-h`} className={s.pickH}>Who makes it?</p>
      <div className={s.choices}>
        {people.map((p) => (
          <button key={p.ownerId} type="button" className={`${s.choice} ${who === p.ownerId ? s.choiceOn : ''}`} aria-pressed={who === p.ownerId} onClick={() => setWho(p.ownerId)}>
            {p.name}{p.sub ? <span className={s.choiceSub}>{p.sub}</span> : null}
          </button>
        ))}
        {!people.length && <span className={s.meta}>No teammates with this room yet. Invite one in Settings.</span>}
      </div>
      <p className={s.pickH}>By when?</p>
      <div className={s.choices}>
        {days.map((d) => (
          <button key={d.iso} type="button" className={`${s.choice} ${due === d.iso ? s.choiceOn : ''}`} aria-pressed={due === d.iso} onClick={() => setDue(due === d.iso ? null : d.iso)}>{d.label}</button>
        ))}
      </div>
      <p className={s.pickNote}>{person && person.ownerId !== 'me' ? `${person.name} is told now and reminded the day before.` : 'Coversight checks the data once it’s marked made.'}</p>
      <div className={s.pickActs}>
        <Button variant="secondary" size="sm" disabled={busy || !who} onClick={() => onSave({ ownerId: who, name: person?.name || null, dueOn: due })}>Save</Button>
        <button type="button" className={s.textBtn} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/**
 * An action opened in place: where it stands (the four steps by name), who has it, its steps, and what can be done.
 * @param {{ i: any, task: any|null, today: string, meId: string|null, canAct: boolean, people: any[], onClose: () => void, onOwner: (x: any) => Promise<any>, onMove: (action: string) => void, onNudge?: () => void, onGo?: (page: string) => void, busy?: boolean }} props
 */
export function ActionPanel({ i, task, today, meId, canAct, people, onClose, onOwner, onMove, onNudge, onGo, busy = false }) {
  const [editing, setEditing] = React.useState(false);
  const isTask = !!task;
  const open = task?.status === 'open';
  const mine = !i.ownerId || i.ownerId === meId;
  return (
    <Panel label={i.title} onClose={onClose}>
      <div className={s.pHead}>
        <div className={s.pHeadText}><span className={s.pOver}>{i.label}</span><h2 className={s.pTitle} tabIndex={-1} data-autofocus>{i.title}</h2></div>
        <button type="button" className={s.iconBtn} aria-label="Close" onClick={onClose}><Icon name="X" size={18} keep /></button>
      </div>
      <div className={s.pBody}>
        <ol className={s.steps} aria-label="Where it stands">
          {TRACK.map((t, k) => (
            <li key={t} className={`${s.step} ${k < i.step ? s.stepPast : ''} ${k === i.step ? s.stepNow : ''} ${k === 3 && i.stage === 'proven' ? s.stepWin : ''}`} aria-current={k === i.step ? 'step' : undefined}>
              <span className={s.stepDot} aria-hidden="true">{k < i.step || (k === i.step && (i.stage === 'proven' || i.stage === 'confirmed')) ? <Icon name="Check" size={13} /> : null}</span>
              <span className={s.stepName}>{t}</span>
              <span className={s.stepHint}>{TRACK_HINT[k]}</span>
            </li>
          ))}
        </ol>
        <p className={s.pDoing}>{i.held || i.doing}</p>
        {i.money && <div className={s.pMoney}><IssueMoney m={i.money} />{i.stage !== 'proven' && <span className={s.meta}>potential, until a test proves it</span>}</div>}

        {isTask && (
          <section className={s.pPart} aria-label="Who has it">
            <div className={s.pRow}>
              <span><span className={s.pLabel}>Who</span><b>{i.owner || 'No one yet'}</b></span>
              <span><span className={s.pLabel}>By</span><b>{i.due ? dayWords(i.due) : 'No date'}</b>{dueState(i, today) === 'late' && <span className={s.late}>Late</span>}</span>
              {canAct && open && !editing && <button type="button" className={s.textBtn} onClick={() => setEditing(true)}>Change</button>}
            </div>
            {editing && <OwnerPicker i={i} people={people} today={today} busy={busy} onCancel={() => setEditing(false)} onSave={(x) => onOwner(x).then((r) => { if (r?.ok) setEditing(false); })} />}
          </section>
        )}

        {task?.steps?.length > 0 && (
          <section className={s.pPart} aria-label="Steps">
            <p className={s.pLabel}>Steps in {task.system}</p>
            <ol className={s.pSteps}>{task.steps.map((x, k) => <li key={k}>{x}</li>)}</ol>
          </section>
        )}
        {task?.note && <p className={s.meta}>{task.note}</p>}

        {canAct && isTask && (
          <div className={s.pActs}>
            {(open || task.status === 'mismatch') && <Button variant="secondary" disabled={busy} onClick={() => onMove('done')}>Mark made</Button>}
            {open && i.ownerId && !mine && onNudge && <Button variant="secondary" disabled={busy} onClick={onNudge}>Nudge {i.owner?.split(' ')[0] || 'them'}</Button>}
            {task.status === 'done' && <button type="button" className={s.textBtn} disabled={busy} onClick={() => onMove('reopen')}>Not made after all</button>}
            {['open', 'done', 'mismatch'].includes(task.status) && <button type="button" className={s.textBtn} disabled={busy} onClick={() => onMove('cancel')}>Cancel this change</button>}
          </div>
        )}
        {i.page && onGo && <button type="button" className={s.textBtn} onClick={() => onGo(i.page)}>See where it came from<Icon name="ChevronRight" size={14} /></button>}
      </div>
    </Panel>
  );
}
