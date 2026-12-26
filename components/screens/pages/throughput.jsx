'use client';

import { Empty, Failed, Held, SaveState, Waiting, TaskFailed, feedHold, useHold, useRole, useTaskAdd } from '../states';
import { can } from '../../../lib/auth/roles';
import React from 'react';

import { Button, Icon } from '../../kit';
import { CV_D, CV_ROOM, Claim, cvMoney, useCv } from '../core';
import { engine, useEngine, useSaved } from '../../engine';
import { useCovercastState } from '../covercast';
import { BUSY_TABLES, DAY_NAME, DOWS, PLAN_RESET_MIN, busiestDay, freeTablesText, hourLabel, hourRange, tablesModel, tablesMove } from '../../../lib/data/page/throughput.js';
import { demandMap, fillMove, shiftMove } from '../../../lib/data/demand.js';
import s from './throughput.module.css';
import { PagePart, PageParts } from '../page-parts';

/* ================================================================ Tables
 * How hard every table and seat works: how full the room gets, how long a
 * table stays, how well parties fit their tables, what each seat earns an
 * hour, and who waits while a table sits empty. Every figure comes from
 * lib/data/page/throughput.js (the same read Lever Check, All rooms and Sous
 * use); the headline is the Lever Check card's. Every chart shows three
 * labelled things: Now (the room's usual), Coversight's call (what changes
 * with the plan) and the Target. A faster turn only earns money when the room
 * is full and someone is waiting, so the dollar stays "potential" and
 * Estimated, never saved. */

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pct = (v) => (v == null ? '—' : `${Math.round(v)}%`);
const usd = (v, cents = false) => (v == null ? '—' : `$${cents ? v.toFixed(2) : Math.round(v).toLocaleString('en-US')}`);
const fmtDay = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const short = (h) => hourLabel(h).replace(' ', '');
const todayIso = () => new Date().toISOString().slice(0, 10);

function Chip({ tone = 'mute', icon, children }) {
  return <span className={`${s.chip} ${s[`chip_${tone}`] || ''}`}>{icon && <Icon name={icon} size={14} />}{children}</span>;
}

/* ---------------------------------------------------------------- the charts: Now, Coversight's call, Target */

const MODES = {
  full: { label: 'How full', icon: 'Armchair' },
  wait: { label: 'Waiting vs free tables', icon: 'Hourglass' },
  turn: { label: 'Time at the table', icon: 'Clock' },
  rev: { label: 'Sales per seat', icon: 'Receipt' },
};

/** One weekday's hours for a mode: now, call, target and the bottom-row count. */
function rowsFor(v, mode, dow, cc) {
  const usual = (v.usual[dow] || []).filter((h) => h.parties > 0);
  const call = new Map((v.call?.[dow] || []).map((h) => [h.hour, h]));
  const goal = v.kpis.goal;
  const ccDay = cc?.sales?.days?.find((d) => DOWS[(new Date(`${d.iso}T12:00:00Z`).getUTCDay() + 6) % 7] === dow);
  const ccHour = new Map((ccDay?.hours || []).map((h) => [h.hour, h.value]));
  return usual.map((h) => {
    const c = call.get(h.hour);
    const busy = h.tableUse >= BUSY_TABLES * 100 || h.waiting > 0.05;
    switch (mode) {
      case 'full': return { hour: h.hour, now: h.seatUse, call: c && Math.abs(c.seatUse - h.seatUse) >= 1 ? c.seatUse : null, target: v.bestFlow, foot: Math.round(h.covers), hot: h.fullShare > 0 };
      case 'wait': return { hour: h.hour, now: h.waiting, call: c && Math.abs(c.waiting - h.waiting) >= 0.05 ? c.waiting : null, target: 0, foot: Math.round(h.open), hot: h.waiting > 0.05 };
      case 'turn': return { hour: h.hour, now: h.turn, call: busy && goal != null && h.turn > goal ? goal : null, target: goal, foot: Math.round(h.parties), hot: busy && goal != null && h.turn > goal };
      default: {
        const f = ccHour.get(h.hour);
        return { hour: h.hour, now: h.revpash, call: f != null ? (f * v.dineShare) / v.seats : null, target: h.bestRevpash, foot: Math.round(h.covers), hot: false };
      }
    }
  });
}

function HourChart({ rows, mode, v }) {
  const W = 680, H = 250, P = { l: 58, r: 10, t: 26, b: 46 };
  const vals = rows.flatMap((r) => [r.now, r.call, mode === 'rev' ? r.target : null]).filter((x) => x != null);
  const tgt = mode === 'rev' ? null : rows[0]?.target ?? null;
  const top = mode === 'full' ? 100 : Math.max(mode === 'wait' ? 1 : 0, tgt ?? 0, ...vals) * 1.18 || 1;
  const bw = (W - P.l - P.r) / Math.max(1, rows.length);
  const y = (n) => H - P.b - (Math.max(0, n) / top) * (H - P.b - P.t);
  const fmt = mode === 'full' ? (n) => `${Math.round(n)}` : mode === 'wait' ? (n) => n.toFixed(1) : mode === 'turn' ? (n) => `${Math.round(n)}` : (n) => `$${n.toFixed(0)}`;
  const unit = { full: '% seats', wait: 'parties', turn: 'min', rev: '$/seat' }[mode];
  const step = mode === 'full' ? 25 : top <= 2 ? 0.5 : top <= 10 ? 2 : top <= 40 ? 10 : 20;
  const ticks = []; for (let t = 0; t <= top; t += step) ticks.push(t);
  const footName = { full: 'guests', wait: 'tables free', turn: 'parties', rev: 'guests' }[mode];
  const barCls = mode === 'wait' ? s.barBad : mode === 'turn' ? s.barMute : s.barGood;
  // The dashed boxes are the plan's result: the first one is labelled "after the fix" under its hour (the wait chart uses that row for its count).
  const firstCall = mode === 'wait' ? -1 : rows.findIndex((r) => r.call != null);
  return (
    <svg className={s.chart} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${MODES[mode].label} by hour. ${rows.map((r) => `${hourLabel(r.hour)} ${r.now != null ? fmt(r.now) : 'none'}`).join(', ')}`}>
      {ticks.map((t) => <g key={t}><line className={s.grid} x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} /><text className={s.axis} x={P.l - 8} y={y(t) + 4} textAnchor="end">{mode === 'rev' ? `$${t}` : mode === 'wait' ? t.toFixed(t % 1 ? 1 : 0) : t}</text></g>)}
      <text className={s.axis} x={2} y={P.t - 10}>{unit}</text>
      {rows.map((r, i) => {
        const x = P.l + i * bw + bw * 0.18, w = bw * 0.64, cx = x + w / 2;
        return (
          <g key={r.hour}>
            {r.now != null && <rect className={r.hot && mode === 'turn' ? s.barWarn : barCls} x={x} y={y(r.now)} width={w} height={Math.max(1, y(0) - y(r.now))} rx="4"><title>{`${hourLabel(r.hour)}: ${fmt(r.now)} ${unit}`}</title></rect>}
            {r.call != null && mode !== 'rev' && <rect className={s.callBar} x={x - 3} y={y(r.call)} width={w + 6} height={Math.max(1, y(0) - y(r.call))} rx="6"><title>{`Coversight’s call, ${hourLabel(r.hour)}: ${fmt(r.call)} ${unit}`}</title></rect>}
            {r.call != null && mode === 'rev' && <circle className={s.callDot} cx={cx} cy={y(r.call)} r="6"><title>{`Covercast expects ${fmt(r.call)} a seat at ${hourLabel(r.hour)}`}</title></circle>}
            {mode === 'rev' && r.target > 0 && <line className={s.targetTick} x1={x - 4} x2={x + w + 4} y1={y(r.target)} y2={y(r.target)}><title>{`Your best week at ${hourLabel(r.hour)}: ${fmt(r.target)} a seat`}</title></line>}
            {r.now != null && (r.hot || rows.length <= 8) && <text className={s.barVal} x={cx} y={Math.min(y(r.now), r.call != null ? y(r.call) : Infinity) - 6} textAnchor="middle">{r.call != null && mode !== 'rev' ? `${fmt(r.now)}→${fmt(r.call)}` : fmt(r.now)}</text>}
            <text className={s.axisX} x={cx} y={H - P.b + 17} textAnchor="middle">{short(r.hour)}</text>
            {mode === 'wait' && <text className={s.footVal} x={cx} y={H - P.b + 35} textAnchor="middle">{r.foot}</text>}
          </g>
        );
      })}
      {tgt != null && <><line className={s.target} x1={P.l} x2={W - P.r} y1={y(tgt)} y2={y(tgt)} /><text className={s.targetText} x={P.l + 4} y={y(tgt) - 6}>{mode === 'wait' ? 'Target: nobody waits' : mode === 'full' ? `Target: ${Math.round(tgt)}%` : `Target: ${Math.round(tgt)} min`}</text></>}
      {mode === 'wait' && <text className={s.axis} x={2} y={H - P.b + 35}>{footName}</text>}
      {firstCall >= 0 && mode !== 'rev' && <text className={s.callText} x={P.l + firstCall * bw + bw / 2} y={H - P.b + 35} textAnchor="middle">after the fix</text>}
    </svg>
  );
}

function Legend({ mode, v, dow, hasCall, move }) {
  const day = DAY_NAME[dow];
  const call = {
    full: hasCall ? 'seats freed by the plan' : 'no change needed',
    wait: hasCall ? 'waiting with the plan' : 'no change needed',
    turn: hasCall ? `${Math.round(v.kpis.goal)} min, busy hours only` : 'no rush on quiet hours',
    rev: hasCall ? `Covercast, next ${day}` : 'not shown',
  }[mode];
  const target = {
    full: 'fullest you ran with nobody waiting',
    wait: 'nobody waits while a table is free',
    turn: 'your quickest quarter of tables',
    rev: `your best ${day} at that hour`,
  }[mode];
  return (
    <div className={s.legend}>
      <span><i className={mode === 'wait' ? s.swBad : mode === 'turn' ? s.swMute : s.swGood} /><b>Now</b> usual {day}</span>
      <span><i className={mode === 'rev' ? s.swCallDot : s.swCall} /><b>Coversight’s call</b> {mode !== 'rev' && hasCall ? 'dashed: after the fix' : call}</span>
      <span><i className={mode === 'rev' ? s.swTick : s.swTarget} /><b>Target</b> {target}</span>
      {mode === 'turn' && <span><i className={s.swWarn} />Over goal at a busy hour</span>}
      {move && hasCall && mode !== 'rev' && <Claim k="mod" />}
    </div>
  );
}

/** One plain sentence above the chart. */
function Lead({ rows, mode, dow, v }) {
  const day = DAY_NAME[dow];
  if (!rows.length) return <>No tables seated on {day}s in the last 4 weeks.</>;
  const top = rows.reduce((a, b) => ((b.now ?? -1) > (a.now ?? -1) ? b : a));
  if (mode === 'full') return <>{day}s fill up most at <b>{hourLabel(top.hour)}</b>: {pct(top.now)} of seats in use.</>;
  if (mode === 'wait') {
    const w = rows.filter((r) => r.now > 0.05);
    if (v.waitsSource == null) return <>Who waited isn’t known yet. Count it by hand below, or connect a waitlist.</>;
    return w.length ? <>Guests wait in <b>{plural(w.length, 'hour')}</b> on {day}s, most at {hourLabel(top.hour)}. The bottom row is tables free then.</> : <><b className={s.okWord}>Nobody waits on {day}s.</b> The bottom row is tables free each hour.</>;
  }
  if (mode === 'turn') {
    const hot = rows.filter((r) => r.hot);
    return hot.length ? <>At the busy hours tables stay <b>{Math.round(Math.max(...hot.map((r) => r.now)))} minutes</b>; your quickest quarter takes {Math.round(v.kpis.goal)}.</> : <><b className={s.okWord}>No busy hour runs slow on {day}s.</b> Let guests take their time.</>;
  }
  return <>Each seat earns most at <b>{hourLabel(top.hour)}</b> on {day}s: {usd(top.now, true)} an hour.</>;
}

function Picture({ v, cc, ccState, move }) {
  const [mode, setMode] = React.useState('full');
  // Open on the day the one thing to do is about, so the chart shows that stretch; else the busiest day.
  const startDay = move?.dow ?? busiestDay(v);
  const [dow, setDow] = React.useState(startDay);
  React.useEffect(() => { setDow(startDay); }, [v, startDay]);
  const rows = rowsFor(v, mode, dow, cc);
  const hasCall = rows.some((r) => r.call != null);
  return (
    <section className={`${s.card} ${s.picture}`} data-jump="How full">
      <div className={s.seg} role="group" aria-label="Show">
        {Object.entries(MODES).map(([k, m]) => (
          <button key={k} type="button" className={`${s.segBtn} ${mode === k ? s.segOn : ''}`} aria-pressed={mode === k} onClick={() => setMode(k)}><Icon name={m.icon} size={15} />{m.label}</button>
        ))}
      </div>
      <div className={s.days} role="group" aria-label="Day">
        {DOWS.map((d) => <button key={d} type="button" className={`${s.dayBtn} ${dow === d ? s.dayOn : ''}`} aria-pressed={dow === d} onClick={() => setDow(d)}>{d}</button>)}
      </div>
      <p className={s.picLead}><Lead rows={rows} mode={mode} dow={dow} v={v} /></p>
      {mode === 'wait' && v.waitsSource == null ? <WaitsEmpty /> : <div className={s.chartScroll} tabIndex={0} role="group" aria-label="Chart, scrolls sideways on small screens"><HourChart rows={rows} mode={mode} v={v} /></div>}
      <Legend mode={mode} v={v} dow={dow} hasCall={hasCall} move={move} />
      {/* Sales per seat draws Covercast's call: while it loads, or if it failed, say so (never read as "no call"). */}
      {mode === 'rev' && ccState?.pending && <Waiting inline what="Covercast’s forecast" />}
      {mode === 'rev' && ccState?.failed && <Failed what="Covercast’s forecast" kept="The bars are your own past weeks; only the forecast dots are missing." onRetry={ccState.retry} />}
    </section>
  );
}

function WaitsEmpty() {
  return (
    <div className={s.empty}>
      <Icon name="Hourglass" size={22} />
      <span>Toast records who sat down, not who waited at the door. Add a night’s count under “Count waits by hand”, or connect a waitlist, and this chart fills in.</span>
    </div>
  );
}

/* ---------------------------------------------------------------- the action */

function MoveCard({ v, move, preview }) {
  const cv = useCv();
  const eng = useEngine();
  const adding = useTaskAdd();
  const busy = adding.busy;
  // Putting work on Today is a change to the room: roles without room.write (the accountant) see the call, not the button.
  const canWrite = can(useRole(), 'room.write');
  // A turn-time call rests on recent table times: it waits while Toast's orders have stopped coming in (#33).
  const hold = useHold(feedHold(['Toast', 'Waitlist']));
  if (!move) {
    return (
      <section className={`${s.card} ${s.allGood}`}>
        <span className={`${s.over} ${s.good}`}><Icon name="CircleCheck" size={15} />Nothing to change</span>
        <h3 className={s.moveTitle}>{v.full.window ? 'Busy nights turn at your own good pace' : 'You always had a free table'}</h3>
        <p className={s.body}>{v.full.window ? `Tables already stay about ${v.kpis.turnAtBusy} minutes when you’re busy, at your quickest pace. If it isn’t broken, we don’t fix it.` : 'In the last 4 weeks the room never ran out of tables, so a faster turn adds nothing. Let guests take their time.'}</p>
        <Chip tone="good" icon="Armchair">Seats in use {v.kpis.seatUse}% of open hours</Chip>
      </section>
    );
  }
  const task = eng.tasks.find((t) => t.roomId === CV_D.id && t.approvalId === move.id && t.status !== 'cancelled');
  const add = async () => {
    if (hold) return;
    // The server can refuse (the page then says why, with Try again): say "Added" only when a task was made.
    const made = await adding.add(move.id, { title: move.title, system: 'The floor', diff: move.diff });
    if (made) cv.toast('Added to Today. Say it at the pre-shift huddle; we’ll compare the next one with the ones before.');
  };
  return (
    <section className={`${s.card} ${s.move}`} data-jump="The one thing">
      <span className={s.over}><Icon name="Target" size={15} />The one thing to do</span>
      <h3 className={s.moveTitle}>{move.title}</h3>
      <ul className={s.steps}>
        {move.steps.map(([icon, text]) => <li key={text}><Icon name={icon} size={16} />{text}</li>)}
      </ul>
      {move.week > 0 ? (
        <div className={s.stake}>
          <b className={s.stakeFig}>{cvMoney(move.week)}<small>/wk</small></b>
          <span className={s.stakeText}>potential, from guests who waited <Claim k="est" /></span>
        </div>
      ) : (
        /* A room on its own checks with nobody counted waiting: no dollar to show, and never a big "$0". */
        <span className={s.body}>No dollar figure yet: nobody has counted guests who waited and left.{canWrite ? ' Count them under “Your floor and waits” below.' : ''}</span>
      )}
      <span className={s.small}>{move.week > 0 ? '$0 until a count shows guests leaving. ' : ''}Quiet hours are never rushed.</span>
      <div className={s.row}>
        {task ? <Chip tone="good" icon="ListChecks">On Today’s plan</Chip>
          : preview ? <Button variant="secondary" icon="Lock" disabled>Add to Today</Button>
          : !canWrite ? null
          : <Button icon="Plus" onClick={add} disabled={busy || !!hold}>{busy ? 'Adding…' : 'Add to Today'}</Button>}
      </div>
      {!task && !preview && canWrite && <Held reason={hold} />}
      <TaskFailed t={adding} what="this to Today" />
    </section>
  );
}


/* ---------------------------------------------------------------- the demand layer: when guests come */

/** One service's hours for a demand move: Now (usual guests), Coversight's call (after the move), Target. */
function DemandChart({ move }) {
  const rows = move.rows;
  const W = 680, H = 190, P = { l: 44, r: 10, t: 22, b: 30 };
  const top = Math.max(1, ...rows.flatMap((r) => [r.now, r.call ?? 0, r.target])) * 1.15;
  const bw = (W - P.l - P.r) / Math.max(1, rows.length);
  const y = (n) => H - P.b - (Math.max(0, n) / top) * (H - P.b - P.t);
  const step = top <= 20 ? 5 : top <= 60 ? 10 : 20;
  const ticks = []; for (let t = 0; t <= top; t += step) ticks.push(t);
  return (
    <svg className={s.chart} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Guests by hour, ${move.when}. ${rows.map((r) => `${hourLabel(r.hour)} now ${Math.round(r.now)}${r.call != null ? `, with the move ${Math.round(r.call)}` : ''}`).join('; ')}`}>
      {ticks.map((t) => <g key={t}><line className={s.grid} x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} /><text className={s.axis} x={P.l - 8} y={y(t) + 4} textAnchor="end">{t}</text></g>)}
      <text className={s.axis} x={2} y={P.t - 8}>guests</text>
      {rows.map((r, i) => {
        const x = P.l + i * bw + bw * 0.2, w = bw * 0.6, cx = x + w / 2;
        return (
          <g key={r.hour}>
            <rect className={s.barGood} x={x} y={y(r.now)} width={w} height={Math.max(1, y(0) - y(r.now))} rx="4"><title>{`${hourLabel(r.hour)}: about ${Math.round(r.now)} guests now`}</title></rect>
            {r.call != null && <rect className={s.callBar} x={x - 3} y={y(r.call)} width={w + 6} height={Math.max(1, y(0) - y(r.call))} rx="6"><title>{`Coversight’s call, ${hourLabel(r.hour)}: about ${Math.round(r.call)} guests`}</title></rect>}
            <line className={s.targetTick} x1={x - 4} x2={x + w + 4} y1={y(r.target)} y2={y(r.target)}><title>{`Target, ${hourLabel(r.hour)}: about ${Math.round(r.target)} guests`}</title></line>
            <text className={s.barVal} x={cx} y={Math.min(y(r.now), r.call != null ? y(r.call) : Infinity, y(r.target)) - 6} textAnchor="middle">{r.call != null ? `${Math.round(r.now)}→${Math.round(r.call)}` : Math.round(r.now)}</text>
            <text className={s.axisX} x={cx} y={H - P.b + 18} textAnchor="middle">{short(r.hour)}</text>
          </g>
        );
      })}
    </svg>
  );
}

function DemandMove({ move, source }) {
  const cv = useCv();
  const eng = useEngine();
  const adding = useTaskAdd();
  const hold = useHold(feedHold(['Toast']));
  const id = `demand:${move.id}`;
  const canWrite = can(useRole(), 'room.write');
  const task = eng.tasks.find((t) => t.roomId === CV_D.id && t.approvalId === id && t.status !== 'cancelled');
  const add = async () => {
    if (hold) return;
    const diff = move.kind === 'fill'
      ? [['Guests, ' + move.when, `about ${move.now}`, `about ${move.now + move.guests}`]]
      : [['Guests, ' + move.when, 'too many, some wait', `about ${move.guests} fewer`], ['Guests, ' + move.intoWhen, 'seats free', `about ${move.guests} more`]];
    const made = await adding.add(id, { title: move.title, system: 'Guests', diff });
    if (made) cv.toast('Added to Today. Coversight will compare those hours with the weeks before.');
  };
  const target = move.kind === 'fill' ? 'the room’s usual for that hour' : 'nobody waits; no hour past your best pace';
  return (
    <div className={s.demandMove}>
      <div className={s.demandText}>
        <span className={`${s.over} ${move.kind === 'fill' ? s.good : ''}`}>{move.kind === 'fill' ? 'Quiet hours to fill' : `Too full: move guests ${move.into < move.from ? 'earlier' : 'later'}`}</span>
        <h4 className={s.demandTitle}>{move.title}</h4>
        <p className={s.body}>{move.why}</p>
        <p className={s.small}>{move.how}</p>
        {move.kind === 'fill' && move.value && (
          <div className={s.stake}>
            <b className={`${s.stakeFig} ${s.okWord}`}>{move.value}<small>/wk</small></b>
            <span className={s.stakeText}>potential, before the offer’s cost <Claim k="est" /></span>
          </div>
        )}
        <div className={s.row}>
          {task ? <Chip tone="good">On Today’s plan</Chip> : canWrite ? <Button variant="secondary" onClick={add} disabled={adding.busy || !!hold}>{adding.busy ? 'Adding…' : 'Add to Today'}</Button> : null}
        </div>
        {!task && canWrite && <Held reason={hold} />}
        <TaskFailed t={adding} what="this to Today" />
      </div>
      <div className={s.demandPic}>
        <div className={s.chartScroll} tabIndex={0} role="group" aria-label="Chart, scrolls sideways on small screens"><DemandChart move={move} /></div>
        <div className={s.legend}>
          <span><i className={s.swGood} /><b>Now</b> usual {DAY_NAME[move.dow]}</span>
          <span><i className={s.swCall} /><b>Coversight’s call</b> with the move</span>
          <span><i className={s.swTick} /><b>Target</b> {target}</span>
          <Claim k="mod" />
        </div>
      </div>
    </div>
  );
}

/** Coversight's marketing for this room: move guests out of a rush, fill the quietest stretch. Shown only when there is a move. */
/** The most a demand move (fill the quiet hours, ease the rush) is worth a week, or 0. */
function demandBest(d) {
  try {
    const map = demandMap(d);
    if (!map.ready) return 0;
    return Math.max(0, ...[shiftMove(map, d), fillMove(map, d)].filter(Boolean).map((m) => m.worth || 0));
  } catch { return 0; }
}

function DemandCard({ d }) {
  const map = React.useMemo(() => demandMap(d), [d]);
  const moves = React.useMemo(() => (map.ready ? [shiftMove(map, d), fillMove(map, d)].filter(Boolean) : []), [map, d]);
  if (!moves.length) return null;
  return (
    <section className={s.card} aria-labelledby="demand-title" data-jump="When guests come">
      <h3 id="demand-title" className={s.demandHead}>Shape when guests come</h3>
      <p className={s.small}>Guests moved out of the rush and into the hours you already pay for. You approve and send every offer; nothing counts as made until those hours show it.</p>
      {moves.map((m) => <DemandMove key={m.id} move={m} source={map.source} />)}
    </section>
  );
}

/* ---------------------------------------------------------------- the numbers: one each */

function Tiles({ v }) {
  const k = v.kpis;
  const modeled = v.waitsSource === 'modeled';
  const tiles = [
    ['Armchair', 'Seats in use', pct(k.seatUse), 'of open hours'],
    ['LayoutGrid', 'Turns per table', k.turnsPerTable, 'each meal'],
    ['Clock', 'Time at the table', k.turn != null ? `${k.turn} min` : '—', 'average party'],
    ['Users', 'Seats filled', pct(k.fit), 'at a seated table'],
    ['Receipt', 'Spent per guest', usd(k.checkGuest, true), `${usd(k.checkParty, true)} a table`],
    ['Gauge', 'Sales per seat-hour', usd(k.revpash, true), 'open hours'],
    ['Timer', 'Empty between guests', k.reset != null ? `${k.reset} min` : '—', 'at busy times'],
    ['Hourglass', 'Parties who waited', k.waited != null ? k.waited.toLocaleString('en-US') : '—', modeled ? `${k.waitMin} min on average` : v.waitsSource === 'hand' ? 'counted by hand' : 'needs a count'],
  ];
  return (
    <section className={s.tiles} aria-label="Tables, last 4 weeks" data-jump="Numbers">
      {tiles.map(([icon, label, fig, sub], i) => (
        <div key={label} className={s.tile}>
          <span className={s.tileLabel}><Icon name={icon} size={15} />{label}</span>
          <b className={s.tileFig}>{fig}</b>
          <span className={s.tileSub}>{sub}{i === 7 && modeled && <> <Claim k="mod" /></>}</span>
        </div>
      ))}
    </section>
  );
}

/* ---------------------------------------------------------------- each table */

function TableList({ v }) {
  const [all, setAll] = React.useState(false);
  const avg = v.tables.length ? v.tables.reduce((t, x) => t + x.use, 0) / v.tables.length : 0;
  const sorted = [...v.tables].sort((a, b) => b.use - a.use);
  // Coversight's call: on busy nights, seat the least-used tables that fit a usual party first.
  const party = v.kpis.party ?? 2;
  const first = new Set([...v.tables].filter((t) => t.seats >= Math.round(party) && t.seats <= Math.round(party) + 2).sort((a, b) => a.use - b.use).slice(0, 3).filter((t) => t.use < avg * 0.8).map((t) => t.id));
  // Folded: the five busiest, then the tables Coversight says to seat first, so the call is always in view.
  const list = all ? sorted : [...sorted.slice(0, 5), ...sorted.slice(5).filter((t) => first.has(t.id))];
  const max = Math.max(1, ...sorted.map((t) => t.use), avg);
  return (
    <section className={s.card} data-jump="Each table">
      <div className={s.sectionHead}><h3 className={s.h3}>Each table</h3><span className={s.sub}>Share of open hours it had guests, last 4 weeks</span></div>
      <ul className={s.tableList}>
        {list.map((t) => (
          <li key={t.id} className={s.tRow}>
            <span className={s.tName}>{t.name}<small>{t.seats} seats</small></span>
            <span className={s.tBar} title={`${t.name}: in use ${pct(t.use)} of open hours, ${t.turnsPerDay.toFixed(1)} parties a day, ${t.dwell != null ? Math.round(t.dwell) : '—'} min each, ${pct(t.fit)} of seats filled`}>
              <span className={s.tFill} style={{ width: `${(t.use / max) * 100}%` }} />
              <span className={s.tAvg} style={{ left: `${(avg / max) * 100}%` }} />
            </span>
            <span className={s.tVal}>{pct(t.use)}</span>
            <span className={s.tCall}>{first.has(t.id) ? <Chip tone="info" icon="ArrowRight">Seat here first</Chip> : null}</span>
          </li>
        ))}
      </ul>
      <div className={s.legend}>
        <span><i className={s.swGood} /><b>Now</b> time in use</span>
        <span><i className={s.swCallChip} /><b>Coversight’s call</b> seat here first on busy nights</span>
        <span><i className={s.swAvg} /><b>Target</b> every table near the room’s {pct(avg)}</span>
      </div>
      {sorted.length > list.length && !all ? <button type="button" className={s.more} onClick={() => setAll((x) => !x)}>Show all {sorted.length} tables</button> : all ? <button type="button" className={s.more} onClick={() => setAll(false)}>Show fewer</button> : null}
    </section>
  );
}

/* ---------------------------------------------------------------- see why */

function SizeChart({ v }) {
  const rows = v.bySize;
  const W = 440, H = 180, P = { l: 60, r: 8, t: 14, b: 38 };
  const top = Math.max(...rows.map((r) => Math.max(r.dwell ?? 0, r.goal ?? 0))) * 1.15 || 1;
  const bw = (W - P.l - P.r) / rows.length;
  const y = (n) => H - P.b - (n / top) * (H - P.b - P.t);
  const goal = v.kpis.goal;
  return (
    <svg className={s.chart} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Minutes at the table by party size: ${rows.map((r) => `${r.guests} guests ${Math.round(r.dwell)} min`).join(', ')}`}>
      {rows.map((r, i) => {
        const x = P.l + i * bw + bw * 0.2, w = bw * 0.6, cx = x + w / 2;
        return (
          <g key={r.guests}>
            <rect className={s.barMute} x={x} y={y(r.dwell)} width={w} height={y(0) - y(r.dwell)} rx="4" />
            {goal != null && r.dwell > goal && <rect className={s.callBar} x={x - 3} y={y(Math.max(goal, r.goal ?? goal))} width={w + 6} height={y(0) - y(Math.max(goal, r.goal ?? goal))} rx="6" />}
            {r.goal != null && <line className={s.targetTick} x1={x - 4} x2={x + w + 4} y1={y(r.goal)} y2={y(r.goal)} />}
            <text className={s.barVal} x={cx} y={y(r.dwell) - 6} textAnchor="middle">{Math.round(r.dwell)}</text>
            <text className={s.axisX} x={cx} y={H - P.b + 16} textAnchor="middle">{r.guests === 6 ? '6+' : r.guests}</text>
            <text className={s.footVal} x={cx} y={H - P.b + 32} textAnchor="middle">{r.parties}</text>
          </g>
        );
      })}
      <text className={s.axis} x={2} y={H - P.b + 16}>guests</text>
      <text className={s.axis} x={2} y={H - P.b + 32}>parties</text>
    </svg>
  );
}

function Grid({ v }) {
  const hours = [...new Set(Object.values(v.usual).flat().filter((h) => h.parties > 0).map((h) => h.hour))].sort((a, b) => a - b);
  const cell = (dow, hour) => (v.usual[dow] || []).find((h) => h.hour === hour);
  return (
    <div className={s.gridWrap} tabIndex={0} role="group" aria-label="Seats in use, by day and hour">
      <table className={s.heat}>
        <thead><tr><th />{hours.map((h) => <th key={h}>{short(h)}</th>)}</tr></thead>
        <tbody>{DOWS.map((d) => (
          <tr key={d}><th>{d}</th>{hours.map((h) => {
            const c = cell(d, h);
            const u = c?.parties > 0 ? c.seatUse : null;
            return <td key={h} className={u == null ? '' : c.fullShare > 0 ? s.hotCell : u >= 50 ? s.busyCell : s.okCell} title={u == null ? 'Closed' : `${DAY_NAME[d]} ${hourLabel(h)}: ${pct(u)} of seats, ${usd(c.revpash, true)} a seat`}>{u == null ? '' : Math.round(u)}</td>;
          })}</tr>
        ))}</tbody>
      </table>
      <span className={s.small}>Seats in use (%), usual week. Red: the room ran full at least once that hour. Green: room to spare.</span>
    </div>
  );
}

function SeeWhy({ v }) {
  const [open, setOpen] = React.useState(false);
  const k = v.kpis;
  const src = v.source === 'toast'
    ? `Your Toast dine-in checks with a table, ${fmtDay(v.from)} to ${fmtDay(v.last)} (${v.seatings.toLocaleString('en-US')} tables seated).`
    : `Sample location, ${fmtDay(v.from)} to ${fmtDay(v.last)}: ${v.seatings.toLocaleString('en-US')} parties from the sample’s hourly sales, seated on a sample floor. Who waited, and how long, is modeled.`;
  return (
    <section className={s.card}>
      <button type="button" className={s.seeWhy} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name={open ? 'ChevronUp' : 'ChevronDown'} size={18} />{open ? 'Hide the detail' : 'See why'}
        <span className={s.small}>Every hour of the week, party sizes, every table, how it’s worked out</span>
      </button>
      {open && (
        <div className={s.why}>
          <Grid v={v} />
          <div className={s.whyGrid}>
            <div className={s.whyBox}>
              <span className={s.whyLabel}>Time at the table, by party size</span>
              <SizeChart v={v} />
              <div className={s.legend}><span><i className={s.swMute} /><b>Now</b> average minutes</span><span><i className={s.swCall} /><b>Coversight’s call</b> on busy nights</span><span><i className={s.swTick} /><b>Target</b> that size’s quickest quarter</span></div>
            </div>
            <div className={s.whyBox}>
              <span className={s.whyLabel}>More about how the room works</span>
              <dl className={s.kv}>
                <dt>Tables, seats</dt><dd>{v.nTables}, {v.seats}{v.floorSource !== 'hand' ? <small> · {v.floorSource === 'sample' ? 'sample floor' : 'from the biggest party each table held'}</small> : <small> · your floor</small>}</dd>
                <dt>Tables in use</dt><dd>{pct(k.tableUse)} of open hours</dd>
                <dt>Tables empty</dt><dd>{pct(k.idle)} of open hours</dd>
                <dt>Guests per seat a day</dt><dd>{k.coversPerSeat}</dd>
                <dt>Guests at a table</dt><dd>{k.party} on average</dd>
                <dt>Time at the table, full stretches</dt><dd>{k.turnAtFull != null ? `${k.turnAtFull} min` : 'never full'}</dd>
                <dt>Busiest vs quietest meal</dt><dd>{k.bestWorst != null ? `${k.bestWorst}×` : '—'}</dd>
                {k.waitedOpen != null && <><dt>Waited while a table was free</dt><dd>{k.waitedOpen} parties, the free table was too small <Claim k="mod" /></dd></>}
                <dt>Full, last 4 weeks</dt><dd>{plural(v.full.window, 'fifteen-minute stretch', 'fifteen-minute stretches')}</dd>
              </dl>
            </div>
          </div>
          <TableDetail v={v} />
          <ul className={s.notes}>
            <li>{src} Unmarked numbers come from the restaurant’s own data.</li>
            <li>The room is full when 9 of every 10 tables are seated. Busy is 3 of every 4, or anyone waiting. Coversight only asks for a quicker turn at busy times.</li>
            <li>Spent per guest counts dine-in only, so it reads lower than the average check on Last week, which includes takeout and delivery.</li>
            <li>The potential is the guests who waited on a full stretch that a {Math.round(k.goal ?? 0)}-minute turn could have seated, times what a table spends ({usd(k.checkParty, true)}) and what’s left after food cost ({pct(v.cmRate * 100)}). It is a week of that, and stays Estimated until a waitlist shows guests leaving.</li>
          </ul>
        </div>
      )}
    </section>
  );
}

function TableDetail({ v }) {
  return (
    <div className={s.gridWrap} tabIndex={0} role="group" aria-label="Every table">
      <table className={s.list}>
        <thead><tr><th>Table</th><th className={s.r}>Seats</th><th className={s.r}>In use</th><th className={s.r}>Parties a day</th><th className={s.r}>Minutes each</th><th className={s.r}>Seats filled</th><th className={s.r}>Sales a seat a day</th><th className={s.r}>Empty between</th></tr></thead>
        <tbody>{[...v.tables].sort((a, b) => b.use - a.use).map((t) => (
          <tr key={t.id}><td>{t.name}</td><td className={s.r}>{t.seats}</td><td className={s.r}>{pct(t.use)}</td><td className={s.r}>{t.turnsPerDay.toFixed(1)}</td><td className={s.r}>{t.dwell != null ? Math.round(t.dwell) : '—'}</td><td className={s.r}>{pct(t.fit)}</td><td className={s.r}>{usd(t.perSeatDay, true)}</td><td className={s.r}>{t.gap != null ? `${Math.round(t.gap)} min` : '—'}</td></tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/* ---------------------------------------------------------------- hand entry: the floor and waits */

function FloorEditor({ v, floor, setFloor }) {
  const [rows, setRows] = React.useState(() => (floor.length ? floor : v.tables.map((t) => ({ id: t.id, name: t.name, seats: t.seats }))));
  const [n, setN] = React.useState(0);
  const set = (i, k, val) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: k === 'seats' ? Math.max(1, Math.min(30, Math.round(+val || 0))) : val.slice(0, 40) } : x)));
  const save = () => setFloor(rows.filter((r) => r.name.trim() && r.seats > 0).map((r, i) => ({ id: /^[\w-]+$/.test(r.id) ? r.id : `h${i + 1}`, name: r.name.trim(), seats: r.seats })), 'Floor saved');
  return (
    <div className={s.entry}>
      <div className={s.sectionHead}><h4 className={s.h4}>Your floor</h4><span className={s.sub}>{floor.length ? 'Entered by hand' : v.floorSource === 'sample' ? 'Sample floor' : 'Toast doesn’t send seat counts: check them here'}</span></div>
      <div className={s.floorGrid}>
        {rows.map((r, i) => (
          <div key={r.id} className={s.floorRow}>
            <input className="input" aria-label="Table name" value={r.name} onChange={(e) => set(i, 'name', e.target.value)} />
            <input className="input" aria-label={`Seats at ${r.name}`} type="number" min={1} max={30} value={r.seats} onChange={(e) => set(i, 'seats', e.target.value)} />
            <Button size="sm" variant="ghost" icon="Trash2" aria-label={`Remove ${r.name}`} onClick={() => setRows((x) => x.filter((_, j) => j !== i))} />
          </div>
        ))}
      </div>
      <div className={s.row}>
        <Button size="sm" variant="secondary" icon="Plus" onClick={() => { setN((x) => x + 1); setRows((x) => [...x, { id: `h${Date.now().toString(36)}${n}`, name: `Table ${x.length + 1}`, seats: 4 }]); }}>Add a table</Button>
        <Button size="sm" variant="secondary" icon="CircleCheck" onClick={save}>Save floor</Button>
        <span className={s.small}>{rows.length} tables, {rows.reduce((t, r) => t + r.seats, 0)} seats</span>
      </div>
    </div>
  );
}

function WaitsEntry({ waits, setWaits }) {
  const [f, setF] = React.useState({ date: todayIso(), hour: 19, waiting: '', left: '' });
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(f.date) && f.waiting !== '';
  const save = () => {
    const row = { date: f.date, hour: +f.hour, waiting: Math.max(0, Math.round(+f.waiting || 0)), left: Math.max(0, Math.round(+f.left || 0)), at: new Date().toISOString() };
    setWaits((list) => [row, ...list.filter((w) => !(w.date === row.date && w.hour === row.hour))].slice(0, 400), `Waits counted for ${row.date} ${hourLabel(row.hour)}`);
    setF((x) => ({ ...x, waiting: '', left: '' }));
  };
  return (
    <div className={s.entry}>
      <div className={s.sectionHead}><h4 className={s.h4}>Count waits by hand</h4><span className={s.sub}>For nights without a waitlist. Labelled hand-entered.</span></div>
      <div className={s.waitForm}>
        <label>Night<input className="input" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></label>
        <label>Hour<select className="input" value={f.hour} onChange={(e) => setF({ ...f, hour: +e.target.value })}>{Array.from({ length: 14 }, (_, i) => 10 + i).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}</select></label>
        <label>Parties waiting<input className="input" type="number" min={0} max={500} value={f.waiting} onChange={(e) => setF({ ...f, waiting: e.target.value })} /></label>
        <label>Parties who left<input className="input" type="number" min={0} max={500} value={f.left} onChange={(e) => setF({ ...f, left: e.target.value })} /></label>
        <Button size="sm" variant="secondary" icon="Plus" disabled={!ok} onClick={save}>Add count</Button>
      </div>
      {waits.length > 0 && (
        <ul className={s.waitList}>
          {waits.slice(0, 6).map((w) => <li key={`${w.date}|${w.hour}`}><span>{fmtDay(w.date)}, {hourLabel(w.hour)}</span><span>{plural(w.waiting, 'party', 'parties')} waited, {w.left} left</span><Button size="sm" variant="ghost" icon="X" aria-label="Remove this count" onClick={() => setWaits((list) => list.filter((x) => !(x.date === w.date && x.hour === w.hour)), 'Count removed')} /></li>)}
        </ul>
      )}
    </div>
  );
}

function YourData({ v, floor, setFloor, waits, setWaits }) {
  const [open, setOpen] = React.useState(false);
  // The floor and the wait counts are the room's data: the server refuses them from a role without room.write.
  if (!can(useRole(), 'room.write')) return null;
  return (
    <section className={s.card}>
      <button type="button" className={s.seeWhy} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name={open ? 'ChevronUp' : 'ChevronDown'} size={18} />Your floor and waits
        <span className={s.small}>{v.floorSource === 'hand' ? 'Your floor is saved' : 'Check each table’s seats'}{v.source === 'toast' ? ' · count waits until a waitlist is connected' : ''}</span>
      </button>
      {open && (
        <div className={s.why}>
          <FloorEditor key={v.floorSource + v.nTables} v={v} floor={floor} setFloor={setFloor} />
          <WaitsEntry waits={waits} setWaits={setWaits} />
          {/* A count or a floor that failed to save says which, with Try again: never read as a night with no wait (#32). */}
          <SaveState k="throughput.floor" what="the floor" />
          <SaveState k="throughput.waits" what="the wait count" />
          <p className={s.small}>A waitlist feed (Yelp Guest Manager, OpenTable, Resy) switches on once its connection is approved. Until then, a count after the rush is enough.</p>
        </div>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- the page */

function CvThroughput() {
  const cv = useCv();
  const eng = useEngine();
  const [floor, setFloor] = useSaved('throughput.floor', []);
  const [waits, setWaits] = useSaved('throughput.waits', []);
  const v = React.useMemo(() => (floor.length || waits.length ? tablesModel(CV_D.room, { floor, waits }) : CV_D.tables),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [CV_D.id, CV_D.room, floor, waits]);
  const ccState = useCovercastState(CV_D.room, CV_D.id, eng.mode === 'server', !!v?.ready);
  if (!v?.ready) {
    // A room that typed in daily totals has sales and guests, but not when each table sat down and got up.
    const hasDays = (CV_D.room?.history || []).some((h) => h?.net > 0);
    return (
      <div className={`cv-page wide ${s.page}`}>
        <header className={s.head}>
          <h2 className={s.title}>Add your table times to see how hard every seat works</h2>
          <span className={s.overHead}>Tables · {CV_ROOM.name}</span>
        </header>
        <section className={s.card}>
          <Empty title="No table times yet" action={<Button onClick={() => cv.go('inputs')}>Add Toast’s order export on Data</Button>}>
            {hasDays ? 'Your daily totals show how much you sold, not when each table sat down and got up. ' : ''}
            Tables needs each dine-in check with its table number and the time it opened and closed. Toast’s Order Details export has them, or connect Toast on Data. Nothing here is filled in from a sample.
          </Empty>
        </section>
      </div>
    );
  }
  const move = tablesMove(v);
  const demandWorth = v === CV_D.tables ? demandBest(CV_D) : 0;
  const demandFirst = demandWorth > (move?.week ?? 0);
  const full = v.full.lastWeek;
  const st = v.full.stretch;
  const freeShare = v.full.lastWeekSlots ? full / v.full.lastWeekSlots : 0;
  const title = full
    ? `You ran out of tables ${full === 1 ? "once" : plural(full, "time")} last week${st ? `. It happens most on ${DAY_NAME[st.dow]} ${hourRange(st.from, st.to)}` : ''}`
    : 'You had a free table all of last week';
  return (
    <div className={`cv-page wide ${s.page}`}>
      <header className={s.head}>
        <h2 className={s.title}>{title}</h2>
        <span className={s.overHead}>Tables · {CV_ROOM.name}</span>
        {/* The title already says how often it ran full; the chip says how much of the week had a free table, in words that never round a full stretch away. */}
        <div className={s.headline}>
          <div className={s.chips}>
            <Chip tone={freeShare <= 0.03 ? 'good' : 'mute'}>{freeTablesText(v)}</Chip>
          </div>
        </div>
      </header>

      <PageParts page="throughput">
      <PagePart id="demand" when={demandFirst}>
      {/* The bigger idea leads (teardown P1-16): when filling or shaping the hours is worth more than the turn-time fix, it comes first. */}
      {demandFirst && <DemandCard d={CV_D} />}
      </PagePart>
      <PagePart id="call">
      <div className={s.hero}>
        <MoveCard v={v} move={move} preview={false} />
        <Picture v={v} cc={ccState.cc} ccState={ccState} move={move} />
      </div>
      </PagePart>

      <PagePart id="demand" when={v === CV_D.tables && !demandFirst}>
      {v === CV_D.tables && !demandFirst && <DemandCard d={CV_D} />}
      </PagePart>
      <PagePart id="numbers">
      <Tiles v={v} />
      </PagePart>
      <PagePart id="tables">
      <TableList v={v} />
      </PagePart>
      <PagePart id="why">
      <SeeWhy v={v} />
      </PagePart>
      <PagePart id="data">
      <YourData v={v} floor={floor} setFloor={setFloor} waits={waits} setWaits={setWaits} />
      </PagePart>
      </PageParts>
      <p className={s.foot}>
        <Icon name="Monitor" size={15} />For tonight’s floor, open <button type="button" className={s.link} onClick={() => cv.go('service')}>Service</button>. This page is the pattern across weeks.
        {v.source === 'sample' && <> Tables on this screen are sample data until your own Toast checks arrive.</>}
      </p>
    </div>
  );
}

export { CvThroughput };
