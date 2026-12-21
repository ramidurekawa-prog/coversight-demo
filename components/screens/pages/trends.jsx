'use client';

import * as React from 'react';

import { Button, Icon } from '../../kit';
import { engine, useEngine, useSaved } from '../../engine';
import { CV_D, CV_GROUP, CV_ROOM, Callout, Claim, PageHead, Pill, cvMoney, useCv } from '../core';
import { primeDrift } from '../../../lib/data/drift.js';
import { AsOf, Empty, Failed, Held, ListState, TaskFailed, Waiting, feedHold, fetchJson, useHold, useList, useLoad, useTaskAdd } from '../states';
import { dataEnd } from '../../../lib/data/readers';
import {
  CAUSES, JUDGE_WEEKS, METHOD, METRIC, METRICS, METRIC_GROUPS, MIN_BASELINE, RUN,
  availableMetrics, cleanNotes, explainSignal, fmtChange, fmtMetric,
  directionOf, driversOf, isClosed, isExplained, lastYearIndex, leaksOf, noteKey, rangesFor, resultsOf, signalKey, trendsCsv, trendsFor,
  TREND_TODO, trendsCtx, trendsMove, trendsMoveId,
} from '../../../lib/data/page/trends';
import { driftClockOf, outlookOf, weekShapeOf } from '../../../lib/data/page/trends-outlook';
import { covercastRoom, seriesFromSample } from '../../../lib/data/forecast/index.js';
import { Spark, TrendChart } from './trends-chart';
import { useTodayTheme } from './today.themes';
import s from './trends.module.css';
import { PagePart, PageParts, usePartNumber } from '../page-parts';

/* Trends: is the restaurant getting better or worse, and what should I do?
 * Built to be read in seconds: one verdict, four big numbers, one chart, and a
 * card per change with one thing to do. The reasoning (usual range, evidence,
 * arithmetic, notes) is one tap away on each card, and the method sits in
 * "About this data". Everything comes from lib/data/page/trends.js, the same
 * code the nightly `trends` job runs, so the page and the alerts agree.
 * Notes save per room (`trends.notes`). */

// Persimmon & Ink (Today's look): navy for structure and data, persimmon only for the action,
// green for good, amber for caution, red only when it's genuinely critical.
const SERIES_COLOR = 'var(--fg-1)';
const CMP_COLOR = 'var(--fg-3)';
const tone = (key, v) => (v == null || Math.abs(v) < 0.05 ? 'cv-faint' : (v > 0) === METRIC[key].up ? 'cv-up' : 'cv-down');
const shortDate = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '');
const isMoney = (key) => ['money', 'cents'].includes(METRIC[key]?.unit);
/** A value next to a limit it rounds to: one more decimal, so the value never reads the same as the limit. */
const fmtNear = (key, v, ref) => {
  const a = fmtMetric(key, v);
  const u = METRIC[key]?.unit;
  if (ref == null || a !== fmtMetric(key, ref) || !['pct', 'pct1', 'cents', 'minutes'].includes(u)) return a;
  const d = u === 'pct' ? 2 : 3;
  if (u === 'cents') return '$' + v.toFixed(d);
  if (u === 'minutes') return v.toFixed(d) + ' min';
  return v.toFixed(d) + '%';
};
/** The normal range, at the same precision as the value beside it. */
const rangeNear = (key, e, v) => {
  const tight = v != null && (fmtNear(key, v, e.ucl) !== fmtMetric(key, v) || fmtNear(key, v, e.lcl) !== fmtMetric(key, v));
  const f = (x) => (tight ? fmtNear(key, x, x) : fmtMetric(key, x));
  return f(e.lcl) + ' to ' + f(e.ucl);
};
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Where to look for a change in the wrong direction: the page, beside the words the task uses (TREND_TODO). */
const TODO_PAGE = { net: 'daily', covers: 'daily', check: 'menu', earned: 'week', prime: 'labour', food: 'purchasing', labour: 'labour', ot: 'labour', turn: 'kitchen', exc: 'controls', wcm: 'menu' };
const TODO = Object.fromEntries(Object.keys(TODO_PAGE).map((k) => [k, { label: TREND_TODO[k], page: TODO_PAGE[k] }]));

const ctxOf = trendsCtx;

function Delta({ metric, a, b, suffix, neutral, big }) {
  const c = fmtChange(metric, a, b);
  if (!c) return <span className="cv-xs cv-faint">No comparison yet</span>;
  return (
    <span className={`${s.delta} ${big ? s.deltaBig : ''} ${neutral ? 'cv-muted' : tone(metric, c.v)}`}>
      {Math.abs(c.v) >= 0.05 && <Icon name={c.v > 0 ? 'ArrowUp' : 'ArrowDown'} size={big ? 15 : 12} />}{c.text}
      {suffix && <span className={s.deltaSuffix}>&nbsp;{suffix}</span>}
    </span>
  );
}

function Seg({ value, onChange, items, label }) {
  return (
    <div className={s.seg} role="group" aria-label={label}>
      {items.map((it) => <button key={it.v} type="button" aria-pressed={it.v === value} onClick={() => onChange(it.v)}>{it.label}</button>)}
    </div>
  );
}

/** Metrics as a grouped select: only what the room has data for. */
function MetricSelect({ value, onChange, metrics, id, flagged = new Set() }) {
  return (
    <select id={id} className={s.select} value={value} onChange={(e) => onChange(e.target.value)} aria-label="Measure">
      {METRIC_GROUPS.map((g) => {
        const ms = metrics.filter((m) => m.group === g);
        return ms.length ? <optgroup key={g} label={g}>{ms.map((m) => <option key={m.key} value={m.key}>{m.label}{flagged.has(m.key) ? ' (to look at)' : ''}</option>)}</optgroup> : null;
      })}
    </select>
  );
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Where each week sits, for the tooltip, the table and the week panel. */
function zoneOf(t, i) {
  if (t.closed[i]) return 'No sales: closed or missing';
  if (!t.w.ready) return 'Building the baseline';
  if (i < t.w.baseTo) return t.holidays[i].length ? 'Baseline week (holiday, left out)' : 'Baseline week';
  return t.holidays[i].length ? 'Judged week (holiday, not flagged)' : 'Judged week';
}

/** Where a value sits against its usual range: band, average tick, dot. */
function RangeBar({ value, lim, tone: kind }) {
  if (value == null || !lim) return null;
  const lo0 = Math.min(lim.lcl, value), hi0 = Math.max(lim.ucl, value);
  const pad = (hi0 - lo0) * 0.08 || 1;
  const lo = lo0 - pad, hi = hi0 + pad;
  const p = (v) => ((v - lo) / (hi - lo)) * 100;
  return (
    <span className={s.range} aria-hidden="true">
      <span className={s.rangeBand} style={{ left: `${p(lim.lcl)}%`, width: `${p(lim.ucl) - p(lim.lcl)}%` }} />
      <span className={s.rangeMean} style={{ left: `${p(lim.mean)}%` }} />
      <span className={`${s.rangeDot} ${kind === 'good' ? s.dotGood : kind === 'crit' ? s.dotCrit : s.dotBad}`} style={{ left: `${p(value)}%` }} />
    </span>
  );
}

/** A bar that fills as the baseline weeks come in. */
function Progress({ have, need }) {
  const pct = Math.max(4, Math.min(100, (have / need) * 100));
  return <span className={s.progress} role="progressbar" aria-valuemin={0} aria-valuemax={need} aria-valuenow={have} aria-label="Weeks of history"><span style={{ width: `${pct}%` }} /></span>;
}

/* ------------------------------------------------------------- analysis */

const usd = (v) => `$${Math.round(Math.abs(v)).toLocaleString('en-US')}`;
const signedUsd = (v) => `${v < 0 ? '−' : '+'}${usd(v)}`;
/** A forecast or a rough figure: to the nearest $100, so it never reads more exact than it is. */
const about = (v) => `$${(Math.round(Math.abs(v) / 100) * 100).toLocaleString('en-US')}`;
/** What the dollar figures on each change need from the room: dishes sold a week and the average wage. */
const KPIS = ['earned', 'net', 'covers', 'prime'];
/** Four headline numbers: the last 13 weeks' average against the room's usual, with a 26-week line. */
function KpiStrip({ t, onPick }) {
  const n = t.rows.length;
  const recentAvg = (k) => { const v = t.metrics[k].vals.slice(t.w.judgeFrom).filter((x, j) => x != null && !t.holidays[t.w.judgeFrom + j].length); return v.length ? v.reduce((a, x) => a + x, 0) / v.length : null; };
  return (
    <div className={s.kpis}>
      {KPIS.filter((k) => t.metrics[k].available).map((k) => {
        const x = t.metrics[k], m = METRIC[k];
        const r = t.w.ready ? recentAvg(k) : x.latest;
        return (
          <button key={k} type="button" className={`cv-card ${s.kpi}`} onClick={() => onPick(k)} aria-label={`${m.label}: open the chart`}>
            <span className={s.kpiLabel}>{{ earned: 'Kept after food & labor', covers: 'Guests' }[k] ?? m.label}<span className={s.kpiPer}>{m.unit === 'pct' ? 'of sales' : 'a week'}</span></span>
            <span className={s.kpiVal}>{fmtMetric(k, r)}</span>
            {x.lim ? <Delta metric={k} a={r} b={x.lim.mean} suffix="vs usual" /> : <span className="cv-xs cv-faint">Usual level not set yet</span>}
            <Spark vals={x.vals.slice(Math.max(t.w.from, n - 26))} lim={x.lim} height={40} ariaLabel={`${m.label}, last 26 weeks`} />
          </button>
        );
      })}
    </div>
  );
}

const OUTCOME_CHIPS = [
  { k: 'verified', label: 'verified', icon: 'BadgeCheck', cls: 'chipGood' },
  { k: 'testing', label: 'in test', icon: 'FlaskConical', cls: '' },
  { k: 'reversed', label: 'reversed', icon: 'Undo2', cls: 'chipBad' },
  { k: 'other', label: 'not proven yet', icon: 'CircleMinus', cls: '' },
];

/** What Coversight's changes have added: verified dollars to date, the running total, and every change by where it stands. */
function Results({ t, R, name }) {
  const cv = useCv();
  const n = t.rows.length;
  const first = R.total.findIndex((v) => v != null);
  const start = first < 0 ? Math.max(t.w.from, n - 13) : Math.max(t.w.from, first - 2);
  const chips = OUTCOME_CHIPS.filter((c) => R.counts[c.k] > 0);
  return (
    <section className={`cv-card ${s.results}`} aria-labelledby="trends-results">
      <div className={s.resultsHead}>
        <div className={s.resultsFig}>
          <span className={s.kpiLabel}>Verified so far</span>
          {/* Nothing verified yet is said in words: a $0 would read like a result. */}
          <span className={`${s.big} ${R.toDate > 0 ? s.gain : ''}`}>{R.toDate > 0 || R.week > 0 ? usd(R.toDate) : 'None yet'}</span>
          <span className="cv-xs cv-faint">{R.week > 0 ? `${signedUsd(R.week)} a week now, from ${plural(R.series.length, 'change')}` : `No change in ${name} is verified yet`}</span>
        </div>
        <div className={s.resultsChips}>
          <span className={s.kpiLabel}>{plural(R.tried, 'change')} tried</span>
          <span className={s.chips}>
            {chips.map((c) => <span key={c.k} className={`${s.chip} ${s[c.cls] ?? ''}`}><Icon name={c.icon} size={14} />{R.counts[c.k]} {c.label}</span>)}
          </span>
          <Button size="sm" variant="ghost" iconRight="ArrowRight" onClick={() => cv.go('proof')}>See every change</Button>
        </div>
        {R.toDate > 0 && <Claim k="book" />}
      </div>
      {first >= 0 ? (
        <>
          <TrendChart labels={t.rows.map((r) => r.label)} series={[{ key: 'total', label: 'Verified so far', color: 'var(--t-good)', vals: R.total }]} start={start} end={n - 1}
            fmt={(v) => usd(v)} height={200} yLabel="US$, running total" ariaLabel={`Verified results in ${name}, running total by week`}
            tip={{ title: (i) => `Week of ${shortDate(t.rows[i].iso) || t.rows[i].label}`, extra: (i) => <span className="cv-faint">{R.series.filter((sr) => sr.vals[i] != null).map((sr) => sr.title).join(' · ')}</span> }} />
          <ul className={s.resultList}>
            {R.series.map((sr) => <li key={sr.id}><span className={s.resultDot} /><span className={s.resultTitle}>{sr.title}</span><span className="cv-xs cv-faint">since {sr.since}</span><b className={s.gain}>{signedUsd(sr.bookable)}/wk</b></li>)}
          </ul>
        </>
      ) : <p className={s.howTo}>Results appear here as soon as a change passes its test window. Only verified changes count.</p>}
    </section>
  );
}

/** What moved what's kept after food and labor: usual week → each driver → recent week, as bars that add up. */
function Drivers({ D, name }) {
  const [more, setMore] = React.useState(false);
  if (!D) return null;
  const quiet = Math.abs(D.change) < Math.abs(D.base) * 0.02;
  if (quiet && !more) {
    return (
      <div className={`cv-card ${s.emptyRow}`}>
        <Icon name="CircleMinus" size={22} />
        <span className={s.quietText}>About the same as a usual week: {about(D.recent)} against {about(D.base)}. Nothing is pulling it up or down.</span>
        <button type="button" className={s.linkBtn} onClick={() => setMore(true)}>Show the bars<Icon name="ChevronDown" size={15} /></button>
      </div>
    );
  }
  const max = Math.max(...D.parts.map((p) => Math.abs(p.v)), 1);
  const show = (p) => (p.key === 'food' || p.key === 'labour' ? `${p.from.toFixed(1)}% → ${p.to.toFixed(1)}%` : p.key === 'check' ? `${fmtMetric('check', p.from)} → ${fmtMetric('check', p.to)}` : `${Math.round(p.from).toLocaleString('en-US')} → ${Math.round(p.to).toLocaleString('en-US')} a week`);
  const top = [...D.parts].sort((a, b) => Math.abs(b.v) - Math.abs(a.v))[0];
  return (
    <section className={`cv-card ${s.drivers}`} aria-labelledby="trends-drivers">
      <div className={s.driversEnds}>
        <span className="cv-col" style={{ gap: 4 }}><span className={s.kpiLabel}>Usual week</span><span className={s.kpiVal}>{usd(D.base)}</span></span>
        <Icon name="ArrowRight" size={20} className="cv-faint" />
        <span className="cv-col" style={{ gap: 4 }}><span className={s.kpiLabel}>Last {D.weeks} weeks</span><span className={s.kpiVal}>{usd(D.recent)}</span></span>
        <span className={`${s.driversChange} ${D.change >= 0 ? s.gain : s.loss}`}>{signedUsd(D.change)}<small> a week</small></span>
        <Claim k={D.claim} />
      </div>
      <div className={s.bars} role="list">
        {D.parts.map((p) => (
          <div key={p.key} className={s.barRow} role="listitem">
            <span className={s.barLabel}>{p.label}<span className="cv-xs cv-faint">{show(p)}</span></span>
            <span className={s.barTrack} aria-hidden="true">
              <span className={s.barMid} />
              <span className={`${s.bar} ${p.v >= 0 ? s.barUp : s.barDown}`} style={{ width: `${(Math.abs(p.v) / max) * 50}%`, [p.v >= 0 ? 'left' : 'right']: '50%' }} />
            </span>
            <b className={`${s.barVal} ${Math.abs(p.v) < 0.5 ? '' : p.v > 0 ? s.gain : s.loss}`}>{Math.abs(p.v) < 0.5 ? '$0' : signedUsd(p.v)}</b>
          </div>
        ))}
      </div>
      <p className={s.howTo}>{top && Math.abs(top.v) >= 0.5 ? `${top.label} did the most: ${signedUsd(top.v)} a week in ${name}. ` : ''}Each bar is that one thing&apos;s effect on what you keep after food and labor, with everything else held at its usual level. The bars add up to the change.</p>
    </section>
  );
}

/* ------------------------------------------------------------- looking ahead */


/**
 * Covercast for this room, four weeks ahead: from the server when there is one
 * (the same call Service makes), else computed here from the room's data.
 * Null until ready, or when there isn't enough history.
 */
function useCovercast(room, roomId, useServer) {
  // Signed in: the server's forecast, with its loading and failure said (a failed read is not "not enough history").
  const srv = useLoad(useServer ? () => fetchJson(`/api/forecast?room=${encodeURIComponent(roomId)}&days=28`).then((b) => (b.forecast?.ready ? b.forecast : false)) : null, [roomId, useServer]);
  const local = React.useMemo(() => {
    if (useServer) return null;
    try { const f = covercastRoom(room, { days: 28, accuracy: false }); return f.ready ? f : null; } catch { return null; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, useServer]);
  if (!useServer) return { cc: local, loading: false, failed: false, error: null, retry: srv.retry, at: null };
  return { cc: srv.data || null, loading: srv.loading, failed: srv.failed, error: srv.error, retry: srv.retry, at: srv.at };
}

/** A named Coversight analysis: the name sits above the plain title. */
function Named({ name, icon }) {
  return <span className={s.named}><Icon name={icon} size={14} />{name}</span>;
}

/**
 * Covercast Outlook: the next four weeks of contribution, each with Covercast's
 * 80% range, against the last four weeks. One move: plan the busiest week.
 */
function Outlook({ O, name, load }) {
  const cv = useCv();
  if (load?.loading) return <Waiting what="Covercast’s next four weeks" lines={3} />;
  if (load?.failed) return <Failed what="Covercast’s next four weeks" error={load.error} kept="The rest of this page is from your own weeks and is unaffected." onRetry={load.retry} />;
  if (!O) return <div className={`cv-card ${s.emptyRow}`}><Icon name="Hourglass" size={22} /><span>Covercast needs more of {name}&apos;s daily history before it can look ahead.</span></div>;
  const top = Math.max(...O.weeks.map((w) => w.earned.high), O.recent.earned) * 1.06;
  const pct = (v) => `${(Math.max(0, v) / top) * 100}%`;
  const diff = O.vsRecent;
  const same = Math.abs(diff) < Math.max(100, O.recent.earned * 0.01);
  return (
    <section className={`cv-card ${s.outlook}`} aria-labelledby="trends-outlook">
      <div className={s.resultsHead}>
        <div className={s.resultsFig}>
          <span className={s.kpiLabel}>Next 4 weeks, kept after food & labor</span>
          <span className={s.big}>about {about(O.perWeek)}<small> a week</small></span>
          <span className="cv-xs cv-faint">{same ? `About the same as the last 4 weeks (${about(O.recent.earned)})` : `About ${about(diff)} a week ${diff > 0 ? 'more' : 'less'} than the last 4 weeks (${about(O.recent.earned)})`}</span>
        </div>
        <div className={s.resultsFig}>
          <span className={s.kpiLabel}>Busiest week</span>
          <span className={s.kpiVal}>Week of {O.best.label}</span>
          <span className="cv-xs cv-faint">{O.best.covers ? `about ${(Math.round(O.best.covers.value / 10) * 10).toLocaleString('en-US')} guests, ${about(O.best.sales.value)} in sales` : `${about(O.best.sales.value)} in sales`}</span>
        </div>
        <Claim k="mod" />
      </div>
      <div className={s.cols} role="list" aria-label="Kept after food and labor, last 4 weeks and the next 4">
        <div className={s.col} role="listitem" data-kind="past" aria-label={`Last 4 weeks: ${about(O.recent.earned)} a week`}>
          <span className={s.colVal}>{about(O.recent.earned)}</span>
          <span className={s.colTrack}><span className={s.colBar} style={{ height: pct(O.recent.earned) }} /></span>
          <span className={s.colLabel}>Last 4 wks</span>
        </div>
        {O.weeks.map((w) => (
          <div key={w.start} className={s.col} role="listitem" aria-label={`Week of ${w.label}: about ${about(w.earned.value)}, likely ${about(w.earned.low)} to ${about(w.earned.high)}`}>
            <span className={s.colVal}>{about(w.earned.value)}</span>
            <span className={s.colTrack}>
              <span className={`${s.colBar} ${s.colFcst}`} style={{ height: pct(w.earned.value) }} />
              <span className={s.whisker} style={{ bottom: pct(w.earned.low), height: `calc(${pct(w.earned.high)} - ${pct(w.earned.low)})` }} />
            </span>
            <span className={s.colLabel}>{w.label}{w.holidays.length ? <i className={s.colHol}>{w.holidays[0]}</i> : null}</span>
          </div>
        ))}
      </div>
      <div className={s.outlookFoot}>
        <p className={s.howTo}>Covercast&apos;s guests and sales for each week, times the share {name} has kept after food and labor lately ({(O.keep * 100).toFixed(0)}%). The thin line is the likely range: 4 weeks in 5 land inside it.</p>
        <Button size="sm" variant="secondary" iconRight="ArrowRight" onClick={() => cv.go('service')}>Plan the busy nights</Button>
      </div>
    </section>
  );
}

/** Week Shape: guests per weekday lately, and which days really moved. */
function WeekShape({ W, name }) {
  const cv = useCv();
  const [more, setMore] = React.useState(false);
  if (!W) return null;
  if (!W.up && !W.down && !more) {
    return (
      <div className={`cv-card ${s.emptyRow}`}>
        <Icon name="CalendarDays" size={22} />
        <span className={s.quietText}>No day of the week has really changed. {W.busiest.name} is still the busiest, with about {Math.round(W.busiest.recent)} guests.</span>
        <button type="button" className={s.linkBtn} onClick={() => setMore(true)}>Show the days<Icon name="ChevronDown" size={15} /></button>
      </div>
    );
  }
  const max = Math.max(...W.rows.map((r) => r.recent ?? 0), 1);
  const lead = W.up || W.down;
  const line = W.up && W.down ? `${W.up.name}s are up ${W.up.pct.toFixed(0)}% and ${W.down.name}s down ${Math.abs(W.down.pct).toFixed(0)}% on the ${W.weeks} weeks before.`
    : W.up ? `${W.up.name}s are up ${W.up.pct.toFixed(0)}% on the ${W.weeks} weeks before: staff and prep for it.`
      : W.down ? `${W.down.name}s are down ${Math.abs(W.down.pct).toFixed(0)}% on the ${W.weeks} weeks before: trim the schedule to match.`
        : `No day has moved more than its normal wobble. ${W.busiest.name} is still the busiest day.`;
  return (
    <section className={`cv-card ${s.shape}`} aria-labelledby="trends-shape">
      <div className={s.shapeHead}>
        <span className={s.shapeLine}>{line}</span>
        <Claim k="obs" />
      </div>
      <div className={s.cols} role="list" aria-label={`Guests per day of the week in ${name}, last ${W.weeks} weeks`}>
        {W.rows.map((r) => (
          <div key={r.wd} className={s.col} role="listitem" aria-label={`${r.name}: ${Math.round(r.recent ?? 0)} guests${r.pct != null ? `, ${r.pct >= 0 ? 'up' : 'down'} ${Math.abs(r.pct).toFixed(1)}%${r.sure ? '' : ', within normal wobble'}` : ''}`}>
            <span className={`${s.colChip} ${r.sure ? (r.pct > 0 ? s.gain : s.loss) : ''}`}>{r.pct == null ? '—' : Math.abs(r.pct) < 0.5 ? '0%' : `${r.pct >= 0 ? '+' : '−'}${Math.abs(r.pct).toFixed(0)}%`}</span>
            <span className={s.colTrack}><span className={`${s.colBar} ${r.sure ? (r.pct > 0 ? s.colUp : s.colDown) : ''}`} style={{ height: `${((r.recent ?? 0) / max) * 100}%` }} /></span>
            <span className={s.colLabel}>{r.short}<i className={s.colSub}>{Math.round(r.recent ?? 0)}</i></span>
          </div>
        ))}
      </div>
      <div className={s.outlookFoot}>
        <p className={s.howTo}>Average guests per day over the last {W.weeks} weeks, holidays left out. A change is colored only when it&apos;s bigger than that day&apos;s usual ups and downs.</p>
        {lead && <Button size="sm" variant="secondary" iconRight="ArrowRight" onClick={() => cv.go('labour')}>Match the schedule</Button>}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------- every room */

/**
 * The location switch: one location on the page at a time. Each button shows
 * whether that room is improving, steady or slipping and how many changes are
 * waiting, so the owner can see where to go next without opening each one.
 */
const STATE = {
  improving: { word: 'Improving', icon: 'TrendingUp', kind: 'ok' },
  steady: { word: 'Steady', icon: 'CircleMinus', kind: 'steady' },
  slipping: { word: 'Slipping', icon: 'TrendingDown', kind: 'loss' },
  unknown: { word: 'Learning', icon: 'Hourglass', kind: 'wait' },
};
function LocationSwitch({ current, onPick }) {
  const rooms = CV_GROUP.rooms ?? [];
  if (rooms.length < 2) return null;
  return (
    <div className={s.locs} role="group" aria-label="Location">
      <button type="button" className={s.loc} aria-pressed={current === 'all'} onClick={() => onPick('all')} aria-label="All locations side by side">
        <span className={s.locIco}><Icon name="LayoutGrid" size={16} /></span>
        <span className={s.locName}>All</span>
      </button>
      {rooms.map((d) => {
        const dir = directionOf(trendsFor(d.hist.rows));
        const st = STATE[dir.state];
        const name = d.profile?.short || d.id;
        return (
          <button key={d.id} type="button" className={s.loc} data-kind={st.kind} aria-pressed={d.id === current} onClick={() => onPick(d.id)}
            aria-label={`${name}: ${st.word.toLowerCase()}${dir.change ? `, ${dir.change.text} on its usual` : ''}`}>
            <span className={s.locIco}><Icon name={st.icon} size={16} /></span>
            <span className={s.locName}>{name}</span>
            <span className={s.locFig}>{dir.change?.text ?? st.word}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------- all locations */

/** One location at a glance: how it's doing, what's verified, what's leaking, what's coming. Tap to open it. */
function RoomCard({ d, server, onOpen }) {
  const t = React.useMemo(() => trendsFor(d.hist.rows), [d]);
  const dir = directionOf(t);
  const st = STATE[dir.state];
  const L = React.useMemo(() => leaksOf(t, ctxOf(d)), [t, d]);
  const R = React.useMemo(() => resultsOf(d.proofs, t.rows), [t, d]);
  const { cc, loading: ccLoading, failed: ccFailed } = useCovercast(d.room, d.id, server);
  const O = React.useMemo(() => (cc ? outlookOf(t, cc) : null), [t, cc]);
  const x = t.metrics.earned;
  const name = d.profile?.short || d.id;
  const n = t.rows.length;
  return (
    <button type="button" className={`cv-card ${s.roomCard}`} data-kind={st.kind} onClick={onOpen} aria-label={`Open ${name}`}>
      <span className={s.roomHead}>
        <span className={s.roomName}>{name}</span>
        <span className={`${s.roomState} ${st.kind === 'loss' ? s.loss : st.kind === 'ok' ? s.gain : ''}`}><Icon name={st.icon} size={15} />{st.word}{dir.change ? ` ${dir.change.text}` : ''}</span>
      </span>
      <span className={s.kpiLabel}>Kept after food & labor<span className={s.kpiPer}>a week</span></span>
      <span className={s.kpiVal}>{dir.recent != null ? about(dir.recent) : fmtMetric('earned', x.latest)}</span>
      <Spark vals={x.vals.slice(Math.max(t.w.from, n - 26))} lim={x.lim} height={40} ariaLabel={`${name}, kept after food and labor, last 26 weeks`} />
      <span className={s.roomFacts}>
        <span><Icon name="BadgeCheck" size={15} />Verified so far<b className={R.toDate > 0 ? s.gain : ''}>{usd(R.toDate)}</b></span>
        <span><Icon name="ScanSearch" size={15} />Slow leaks<b className={L.leakWeek > 0 ? s.loss : ''}>{L.leakWeek > 0 ? `−${usd(L.leakWeek)}/wk` : 'None'}</b></span>
        <span><Icon name="TrendingUp" size={15} />Next 4 weeks<b>{O ? `about ${about(O.perWeek)}/wk` : ccLoading ? 'Loading…' : ccFailed ? 'Couldn’t load' : 'Not enough history'}</b></span>
      </span>
      <span className={s.roomOpen}>Open {name}<Icon name="ArrowRight" size={15} /></span>
    </button>
  );
}

/** Every location side by side, with the group's totals on top. */
function GroupView({ server, onOpen }) {
  const rooms = CV_GROUP.rooms ?? [];
  const sum = React.useMemo(() => rooms.reduce((a, d) => {
    const t = trendsFor(d.hist.rows);
    const dir = directionOf(t);
    const L = leaksOf(t, ctxOf(d));
    const R = resultsOf(d.proofs, t.rows);
    return { kept: a.kept + (dir.recent ?? 0), verified: a.verified + R.toDate, leak: a.leak + L.leakWeek, leaking: a.leaking + (L.leakWeek > 0 ? 1 : 0) };
  }, { kept: 0, verified: 0, leak: 0, leaking: 0 }), [rooms]);
  return (
    <>
      <section className={`cv-card ${s.groupSum}`} aria-label="All locations">
        <div className={s.resultsFig}><span className={s.kpiLabel}>Kept after food & labor, all {rooms.length}</span><span className={s.big}>about {about(sum.kept)}<small> a week</small></span><span className="cv-xs cv-faint">Average of the last 13 weeks</span></div>
        <div className={s.resultsFig}><span className={s.kpiLabel}>Verified so far</span><span className={`${s.big} ${sum.verified > 0 ? s.gain : ''}`}>{usd(sum.verified)}</span><span className="cv-xs cv-faint">From Coversight changes that passed their test</span></div>
        <div className={s.resultsFig}><span className={s.kpiLabel}>Slow leaks</span><span className={`${s.big} ${sum.leak > 0 ? s.loss : ''}`}>{sum.leak > 0 ? `−${usd(sum.leak)}` : '$0'}<small> a week</small></span><span className="cv-xs cv-faint">{sum.leaking ? `In ${plural(sum.leaking, 'location')}` : 'Nothing leaking'}</span></div>
      </section>
      <div className={s.roomGrid}>
        {rooms.map((d) => <RoomCard key={d.id} d={d} server={server} onOpen={() => onOpen(d.id)} />)}
      </div>
    </>
  );
}

/* ------------------------------------------------------------- changes */

function NoteForm({ note, onSave, onRemove, onCancel }) {
  const [cause, setCause] = React.useState(note?.cause ?? '');
  const [text, setText] = React.useState(note?.text ?? '');
  return (
    <form className={s.form} onSubmit={(e) => { e.preventDefault(); if (cause) onSave({ cause, text: text.trim() }); }}>
      <span className="cv-xs cv-muted">What explains it?</span>
      <div className={s.causes} role="group" aria-label="What explains it">
        {CAUSES.map((c) => <button key={c.value} type="button" className={s.cause} aria-pressed={cause === c.value} title={c.hint} onClick={() => setCause(c.value)}>{c.label}</button>)}
      </div>
      <textarea className={s.textarea} maxLength={280} value={text} onChange={(e) => setText(e.target.value)} placeholder="Note (optional)" aria-label="Note" />
      <div className="cv-row" style={{ gap: 8 }}>
        <Button size="sm" type="submit" disabled={!cause}>Save</Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        {note && <Button size="sm" variant="ghost" icon="Trash2" onClick={onRemove} style={{ marginLeft: 'auto' }}>Remove</Button>}
        <span className="cv-xs cv-faint" style={{ marginLeft: note ? 0 : 'auto' }}>{text.length}/280</span>
      </div>
    </form>
  );
}

/** What to look for next week, for one change. Thresholds only; never a cause. */
function watchText(sig) {
  const m = METRIC[sig.metric], e = sig.expected, f = (v) => fmtMetric(sig.metric, v);
  if (sig.good) return `Next week: does it hold? If it stays ${sig.dir === 'up' ? `above ${f(e.mean)}` : `below ${f(e.mean)}`}, note what changed so you can keep doing it.`;
  if (sig.kind === 'shift') return `Next week: watch for ${m.short.toLowerCase()} back ${sig.dir === 'up' ? 'below' : 'above'} its average of ${f(e.mean)}. ${sig.ongoing ? 'Until then it has settled at a new level.' : 'It has already moved back.'}`;
  const edge = sig.dir === 'up' ? e.ucl : e.lcl;
  if (!sig.ongoing) return `It's back inside its usual range now. Another week ${sig.dir === 'up' ? 'over' : 'under'} ${f(edge)} would make it a pattern, not a one-off.`;
  if (sig.weeks > 1) return `It's been ${sig.dir === 'up' ? 'high' : 'low'} for ${sig.weeks} weeks. Next week: back ${sig.dir === 'up' ? 'under' : 'over'} ${f(edge)} would be the first sign it's recovering.`;
  return `Next week: back ${sig.dir === 'up' ? 'under' : 'over'} ${f(edge)} means it was a one-off. Another week past it means something has changed.`;
}

/** How far a value is from its usual, in words an owner uses ("36¢ less", "1.2 cents more of every dollar"). */
function gapWords(key, v, mean) {
  const d = v - mean, more = d > 0;
  const a = Math.abs(d);
  const u = METRIC[key]?.unit;
  if (u === 'cents') return a < 1 ? `${Math.round(a * 100)}¢ ${more ? 'more' : 'less'}` : `$${a.toFixed(2)} ${more ? 'more' : 'less'}`;
  if (u === 'money') return `${usd(a)} ${more ? 'more' : 'less'}`;
  if (u === 'count') return `${Math.round(a).toLocaleString('en-US')} ${more ? 'more' : 'fewer'}`;
  if (u === 'pct' || u === 'pct1') return `${a < 1 ? a.toFixed(1) : a.toFixed(1)}¢ ${more ? 'more' : 'less'} of every sales dollar`;
  if (u === 'mins') return `${Math.round(a).toLocaleString('en-US')} minutes ${more ? 'more' : 'less'}`;
  if (u === 'minutes') return `${a.toFixed(1)} minutes ${more ? 'longer' : 'shorter'}`;
  return `${fmtMetric(key, a)} ${more ? 'more' : 'less'}`;
}

/** A plain title and sentence for one change: what it means for the business, then the two numbers. */
function plainOf(sig, rows) {
  const m = METRIC[sig.metric], e = sig.expected, f = (v) => fmtMetric(sig.metric, v);
  const name = { earned: 'What you keep', wcm: 'Margin per dish', exc: 'Voids and comps', covers: 'Guests', net: 'Sales' }[sig.metric] ?? m.label;
  const one = sig.weeks === 1;
  const v = one ? sig.value : sig.avg;
  const gap = gapWords(sig.metric, v, e.mean);
  const when = one ? `in the week of ${rows[sig.i]?.label}` : sig.ongoing ? `for ${sig.weeks} weeks now` : `for ${sig.weeks} weeks, to ${rows[sig.to]?.label}`;
  const what = {
    wcm: `Each dish sold earned about ${gap} than it used to`,
    check: `Each guest spent about ${gap} than usual`,
    covers: `About ${gap} guests a week than usual`,
    net: `Sales ran about ${gap} a week than usual`,
    earned: `You kept about ${gap} a week after food and labor than usual`,
    food: `Food cost took about ${gap}`,
    labour: `Labor took about ${gap}`,
    prime: `Food and labor together took about ${gap}`,
    exc: `Voids, comps and discounts took about ${gap}`,
    ot: `About ${gap} of overtime a week`,
    turn: `Tables took about ${gap} than usual`,
  }[sig.metric] ?? `${name} was ${gap} than usual`;
  return {
    title: one ? `${name} ${sig.dir === 'up' ? 'jumped' : 'dropped'}` : `${name} ${sig.dir} for ${plural(sig.weeks, 'week')}`,
    text: `${what}, ${when}: ${f(v)} against a usual ${f(e.mean)}.`,
  };
}

/**
 * A change still costing money becomes one piece of work on Today (createTask, `trends:<week>:<metric>`): the server
 * rebuilds it from the room's weeks and refuses one the data no longer shows. Held while the screen's numbers are old,
 * while Toast has stopped sending, and until the work list is in (so it is never added twice).
 */
function AddToToday({ e, t, primary }) {
  const cv = useCv();
  const eng = useEngine();
  const id = trendsMoveId(e.s, t.rows);
  const tasks = useList('tasks');
  const adding = useTaskAdd();
  const task = (eng.tasks || []).find((x) => x.roomId === CV_D.id && x.approvalId === id && x.status !== 'cancelled');
  const hold = useHold(feedHold(['Toast']) || (tasks.loading ? 'Checking whether this is already on Today.' : null));
  if (task) return <Pill tone="good" icon="ListChecks">{task.status === 'open' ? 'On Today' : 'Done'}</Pill>;
  const move = trendsMove(t, id, ctxOf(CV_D));
  if (!move) return null;
  const add = async () => {
    if (hold) return;
    const made = await adding.add(id, { title: move.title, system: move.system, diff: move.diff });
    if (made) cv.toast?.('Added to Today. Coversight checks the weeks after it.');
  };
  return (
    <>
      <Button size="sm" variant={primary ? 'primary' : 'secondary'} className={primary ? s.ctaSm : undefined} onClick={add} disabled={adding.busy || !!hold}>{adding.busy ? 'Adding…' : 'Add to Today'}</Button>
      {hold && <Held reason={hold} />}
      {tasks.failed && <ListState name="tasks" what="whether this is already on Today" lines={0} />}
      <TaskFailed t={adding} what="this to Today" />
    </>
  );
}

function ChangeRow({ e, t, note, primary, open, editing, onToggle, onEdit, onSave, onRemove, onCancel }) {
  const cv = useCv();
  const sig = e.s;
  const rows = t.rows;
  const m = METRIC[sig.metric];
  const x = t.metrics[sig.metric];
  const explained = isExplained(note);
  const kind = sig.good ? 'good' : explained ? 'done' : sig.severity === 'high' ? 'crit' : 'bad';
  const cause = note && CAUSES.find((c) => c.value === note.cause);
  const shown = sig.kind === 'limit' ? sig.value : sig.avg;
  const why = open ? explainSignal(sig, t, { proofs: CV_D.proofs, candidates: CV_D.candidates }) : null;
  const todo = TODO[sig.metric];
  const plain = plainOf(sig, rows);
  const n = rows.length;
  const start = Math.max(t.w.from, Math.min(sig.from - 12, n - 26));
  const marks = {};
  for (let k = sig.from; k <= sig.to; k++) if (x.vals[k] != null && !t.holidays[k].length) marks[k] = kind === 'done' ? 'bad' : kind;
  const fmt = (v, axis) => (axis && m.unit === 'money' ? fmtMetric(m.key, Math.round(v / 100) * 100) : fmtMetric(m.key, v));
  return (
    <div className={s.change} data-kind={kind}>
      <div className={s.changeMain}>
        <span className={`${s.sigIco} ${s[kind]}`}><Icon name={explained ? 'CircleCheck' : sig.dir === 'up' ? 'TrendingUp' : 'TrendingDown'} size={18} /></span>
        <div className={s.changeText}>
          <span className={s.changeTitleRow}>
            <span className={s.cardTitle}>{plain.title}</span>
            <span className={`${s.sev} ${sig.good ? s.sevInfo : sig.ongoing ? s.sevHigh : s.sevLow}`}>{sig.good ? (sig.ongoing ? 'Still working' : 'Ended') : sig.ongoing ? 'Still leaking' : 'Stopped'}</span>
          </span>
          <p className={s.changeSentence}>{plain.text}</p>
          <div className={s.changeDo}>
            {sig.good ? <span className={s.doGood}><Icon name="CircleCheck" size={16} />Find out what went right and keep doing it.</span>
              : cause ? <Pill tone={explained ? 'neutral' : 'warn'} icon={explained ? 'CircleCheck' : 'Hourglass'}>{cause.label}</Pill>
                : todo && <><span className={s.doLabel}>What to do</span>{sig.ongoing && <AddToToday e={e} t={t} primary={primary} />}<Button size="sm" variant={primary && !sig.ongoing ? 'primary' : 'secondary'} className={primary && !sig.ongoing ? s.ctaSm : undefined} iconRight="ArrowRight" onClick={() => cv.go(todo.page)}>{todo.label}</Button></>}
            <span className={s.cardLinks}>
              <button type="button" className={s.linkBtn} onClick={onToggle} aria-expanded={open}>{open ? 'Hide the weeks' : 'Show the weeks'}<Icon name={open ? 'ChevronUp' : 'ChevronDown'} size={15} /></button>
              {!editing && <button type="button" className={s.linkBtn} onClick={onEdit}>{note ? 'Edit note' : 'I know why'}</button>}
            </span>
          </div>
          {note?.text && !editing && <span className={s.noteText}>“{note.text}”</span>}
        </div>
        <div className={s.changeFig}>
          {e.$ ? (
            <>
              <span className={`${s.cardVal} ${sig.good ? s.gain : s.loss}`}>{signedUsd(e.$.perWeek)}<small> a week</small></span>
              <span className="cv-xs cv-faint">{sig.ongoing ? `about ${usd(e.$.soFar)} ${sig.good ? 'gained' : 'lost'} so far` : `${usd(e.$.soFar)} ${sig.good ? 'gained' : 'lost'} while it lasted`}</span>
              {!e.counted && <span className="cv-xs cv-faint">{sig.good ? 'Part of a bigger gain' : 'Part of a bigger leak'}: counted once</span>}
              {e.clock && e.counted && !sig.good && <span className={s.clock}><Icon name="Timer" size={14} /> <b>{signedUsd(e.clock.value)}</b> over the next {e.clock.weeks} weeks if it stays</span>}
            </>
          ) : <span className="cv-xs cv-faint">Not counted in dollars</span>}
          <Claim k={e.$?.claim ?? x.claim} />
        </div>
      </div>
      {editing && <NoteForm note={note} onSave={onSave} onRemove={onRemove} onCancel={onCancel} />}
      {open && why && (
        <div className={s.details}>
          <TrendChart labels={rows.map((rw) => rw.label)} series={[{ key: m.key, label: m.short, color: SERIES_COLOR, vals: x.vals }]} lim={x.lim} start={start} end={n - 1}
            marks={marks} fmt={fmt} height={200} ariaLabel={`${m.label} by week, with the flagged weeks marked`}
            tip={{ title: (i) => `Week of ${shortDate(rows[i].iso) || rows[i].label}` }} />
          <div className={s.detailFig}>
            <span className="cv-xs cv-faint">{sig.kind === 'limit' ? 'Furthest week' : 'Average over these weeks'}</span>
            <span className={s.detailVal}>{fmtNear(sig.metric, shown, sig.kind === 'limit' ? (sig.dir === 'up' ? sig.expected.ucl : sig.expected.lcl) : null)}</span>
            <span className="cv-xs cv-faint">normal {rangeNear(sig.metric, sig.expected, sig.kind === 'limit' ? sig.value : null)}</span>
            <RangeBar value={shown} lim={sig.expected} tone={kind === 'done' ? 'bad' : kind} />
          </div>
          <p className={s.cardWatch}><Icon name="Eye" size={15} /><span>{watchText(sig)}</span></p>
          {e.$ && <p className={s.cardWhat}><b>How the dollars are worked out:</b> {e.$.basis}, over {plural(e.$.weeks, 'week')}. An estimate, not a cause.</p>}
          <p className={s.cardWhat}><b>{m.label}:</b> {m.help}</p>
          {why.arithmetic.length > 0 && <div className={s.why}><b>What moved</b><ul>{why.arithmetic.map((v) => <li key={v}>{v}</li>)}</ul></div>}
          {why.possible.length > 0 && <div className={s.why}><b>Worth checking</b><ul>{why.possible.map((v) => <li key={v}>{v}</li>)}</ul></div>}
          {why.related.length > 0 && <div className={s.why}><b>Changes on the same lever</b><ul>{why.related.map((pr) => <li key={pr.id}>{pr.title} ({pr.outcome}{pr.since ? `, since ${pr.since}` : ''}), measured on Proof</li>)}</ul></div>}
          <span className="cv-xs cv-faint">How sure: {sig.z} standard deviations from the usual, against {sig.n} past weeks{sig.limited ? ' (limited history)' : ''}. The figures alone can&apos;t prove the cause.</span>
          {why.finding && <div className={s.acts}><Button size="sm" variant="ghost" icon="ListChecks" onClick={() => cv.go('finding', { id: why.finding.id })}>Open the finding</Button></div>}
        </div>
      )}
    </div>
  );
}

function LeakList({ items, t, notes, setNotes, name, good }) {
  const [editing, setEditing] = React.useState(null);
  const [open, setOpen] = React.useState(null);
  const [showEnded, setShowEnded] = React.useState(false);
  const keyed = items.map((e) => ({ e, key: signalKey(e.s, t.rows) }));
  // Up front: what's still going and counted in the total. Behind a click: what ended, and moves that are part of a bigger one.
  const live = keyed.filter((x) => x.e.s.ongoing && (x.e.counted || !x.e.$));
  const ended = keyed.filter((x) => !live.includes(x));
  const list = [...live, ...(showEnded ? ended : [])];
  const firstKey = good ? null : live.find((x) => !x.e.s.good && !isExplained(notes[x.key]))?.key;
  const save = (sig, key) => (v) => {
    setNotes((cur) => ({ ...cleanNotes(cur), [key]: { ...v, at: new Date().toISOString() } }), `Trends note: ${METRIC[sig.metric].label}, week of ${t.rows[sig.from]?.label} (${CAUSES.find((c) => c.value === v.cause)?.label})`);
    setEditing(null);
  };
  const remove = (sig, key) => () => {
    setNotes((cur) => { const next = { ...cleanNotes(cur) }; delete next[key]; return next; }, `Trends note removed: ${METRIC[sig.metric].label}, week of ${t.rows[sig.from]?.label}`);
    setEditing(null);
  };
  return (
    <div className={s.changes}>
      {list.map(({ e, key }) => (
        <ChangeRow key={key} e={e} t={t} note={notes[key]} primary={key === firstKey} open={open === key} editing={editing === key}
          onToggle={() => setOpen(open === key ? null : key)}
          onEdit={() => setEditing(key)} onSave={save(e.s, key)} onRemove={remove(e.s, key)} onCancel={() => setEditing(null)} />
      ))}
      {!live.length && (
        <div className={`cv-card ${s.emptyRow}`}>
          <span className={good ? '' : 'cv-up'}><Icon name={good ? 'CircleMinus' : 'CircleCheck'} size={22} /></span>
          <span>{`Nothing in ${name} is moving more than normal right now.`}</span>
        </div>
      )}
      {ended.length > 0 && <button type="button" className={s.more} onClick={() => setShowEnded((v) => !v)} aria-expanded={showEnded}>{showEnded ? 'Show less' : `Show ${ended.length} more: ${[ended.some((x) => x.e.s.ongoing) && 'part of the same change', ended.some((x) => !x.e.s.ongoing) && `${good ? 'ended' : 'stopped'} in the last ${t.rows.length - t.w.judgeFrom} weeks`].filter(Boolean).join(', or ')}`}</button>}
    </div>
  );
}

/** A numbered step heading, so the page reads top to bottom. */
function Step({ n, title, sub, id, named, jump }) {
  const at = usePartNumber();
  return (
    <div className={s.step} data-jump={jump}>
      <span className={s.stepNum} aria-hidden="true">{at ?? n}</span>
      <span className="cv-col" style={{ gap: 2, minWidth: 0 }}>
        {named}
        <h3 className={s.stepTitle} id={id}>{title}</h3>
        {sub && <span className={s.headSub}>{sub}</span>}
      </span>
    </div>
  );
}

/* ------------------------------------------------------------- the week */

function WeekPanel({ t, i, metric, setMetric, notes, metrics, onClose }) {
  const r = t.rows[i];
  const weekNotes = METRICS.map((m) => ({ m, n: notes[noteKey(r.iso, m.key)] })).filter((x) => x.n);
  const flagged = new Map();
  t.signals.forEach((sig) => { if (i >= sig.from && i <= sig.to) flagged.set(sig.metric, sig.good ? 'good' : 'bad'); });
  return (
    <div className={s.week} aria-live="polite">
      <div className="cv-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <span className="cv-row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <span className="cv-h4">Week of {shortDate(r.iso) || r.label}</span>
          {t.holidays[i].length > 0 && <Pill tone="neutral" icon="CalendarDays">{t.holidays[i].join(', ')}</Pill>}
        </span>
        <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>
      </div>
      <div className={s.weekGrid}>
        {metrics.map((m) => {
          const x = t.metrics[m.key];
          const v = x.vals[i];
          const flag = flagged.get(m.key);
          return (
            <button key={m.key} type="button" className={s.weekCell} aria-pressed={metric === m.key} onClick={() => setMetric(m.key)}>
              <span className="cv-xs cv-faint cv-row" style={{ gap: 6 }}>{flag && <i className={`${s.dot} ${flag === 'bad' ? s.dotBad : s.dotGood}`} />}{m.short}</span>
              <span className={s.weekVal}>{fmtMetric(m.key, v)}</span>
              {x.lim && v != null ? <Delta metric={m.key} a={v} b={x.lim.mean} suffix="vs usual" /> : <span className="cv-xs cv-faint">—</span>}
            </button>
          );
        })}
      </div>
      {weekNotes.map(({ m, n }) => <span key={m.key} className="cv-xs cv-muted"><b>{m.short}:</b> {CAUSES.find((c) => c.value === n.cause)?.label}{n.text ? `. ${n.text}` : ''}</span>)}
    </div>
  );
}

/** The numbers behind the chart, for screen readers and anyone who prefers a table. */
function DataTable({ t, metric, start, end, cmp }) {
  const x = t.metrics[metric];
  const idx = [];
  for (let i = end; i >= start; i--) idx.push(i);
  return (
    <div className="cv-tablewrap" tabIndex={0} role="group" aria-label={`${METRIC[metric].label} by week`}>
      <table className="cv-table">
        <thead><tr><th>Week of</th><th className="r">{METRIC[metric].label}</th>{cmp && <th className="r">{cmp.label}</th>}<th className="r">Usual range</th><th>Status</th></tr></thead>
        <tbody>{idx.map((i) => {
          const v = x.vals[i];
          const sig = t.signals.find((q) => q.metric === metric && i >= q.from && i <= q.to);
          return (
            <tr key={i}>
              <td style={{ whiteSpace: 'nowrap' }}>{shortDate(t.rows[i].iso) || t.rows[i].label}{t.holidays[i].length ? <span className="cv-xs cv-faint"> · {t.holidays[i].join(', ')}</span> : null}</td>
              <td className="r cv-num">{fmtMetric(metric, v)}</td>
              {cmp && <td className="r cv-num">{fmtMetric(metric, cmp.vals[i])}</td>}
              <td className="r cv-num">{x.lim ? `${fmtMetric(metric, x.lim.lcl)} to ${fmtMetric(metric, x.lim.ucl)}` : '—'}</td>
              <td className="cv-xs">{v == null ? 'Gap' : sig && !t.holidays[i].length ? `${sig.good ? 'Good-direction' : 'Wrong-direction'} change` : zoneOf(t, i)}</td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------- the room */

function RoomView({ t, notes, setNotes, server }) {
  const n = t.rows.length;
  const L = React.useMemo(() => leaksOf(t, ctxOf(CV_D)), [t]);
  const R = React.useMemo(() => resultsOf(CV_D.proofs, t.rows), [t]);
  const D = React.useMemo(() => driversOf(t), [t]);
  const ccLoad = useCovercast(CV_D.room, CV_D.id, server);
  const cc = ccLoad.cc;
  const O = React.useMemo(() => (cc ? outlookOf(t, cc) : null), [t, cc]);
  const W = React.useMemo(() => { try { return weekShapeOf(seriesFromSample(CV_D.room)); } catch { return null; } }, [t]);
  const moved = React.useMemo(() => [...L.leaks, ...L.wins].map((e) => ({ ...e, clock: driftClockOf(e, O) })).sort((a, b) => Number(b.s.ongoing) - Number(a.s.ongoing) || Number(a.s.good) - Number(b.s.good) || Math.abs(b.$?.perWeek ?? 0) - Math.abs(a.$?.perWeek ?? 0)), [L, O]);
  const metrics = availableMetrics(t);
  const ranges = rangesFor(t);
  const [metric, setMetric] = React.useState(metrics.find((mm) => mm.key === 'earned')?.key ?? metrics[0]?.key ?? 'net');
  const [range, setRange] = React.useState(ranges.at(-1)?.v ?? n);
  const [cmpMode, setCmp] = React.useState('ly');
  const [sel, setSel] = React.useState(null);
  const [focus, setFocus] = React.useState(null);
  const [table, setTable] = React.useState(false);
  const chartRef = React.useRef(null);
  const m = METRIC[metric] ?? METRIC.net;
  const x = t.metrics[m.key];
  const end = n - 1;
  const start = Math.max(t.w.from, n - range);
  const selected = sel != null && sel < n ? sel : null;
  const marks = {};
  t.signals.filter((sig) => sig.metric === m.key).forEach((sig) => { for (let k = sig.from; k <= sig.to; k++) if (x.vals[k] != null && !t.holidays[k].length) marks[k] = sig.good ? 'good' : sig.severity === 'high' ? 'crit' : 'bad'; });
  const noted = new Set(t.signals.filter((sig) => sig.metric === m.key && notes[signalKey(sig, t.rows)]).map((sig) => sig.from));
  const lyVals = t.rows.map((_, i) => { const j = lastYearIndex(t.rows, i, t.w); return j == null ? null : x.vals[j]; });
  const hasLy = lyVals.slice(start, end + 1).filter((v) => v != null).length >= 4;
  const span = end - start + 1;
  const prevVals = t.rows.map((_, i) => (i - span >= t.w.from ? x.vals[i - span] : null));
  const hasPrev = prevVals.slice(start, end + 1).some((v) => v != null);
  const cmp = cmpMode === 'ly' && hasLy ? { label: 'Last year', vals: lyVals } : cmpMode === 'prev' && hasPrev ? { label: `${span} weeks earlier`, vals: prevVals } : null;
  const events = [
    ...t.holidays.map((h, i) => (h.length ? { i, kind: 'holiday', label: h.join(', ') } : null)).filter(Boolean),
    ...CV_D.proofs.filter((p) => p.since).map((p) => {
      let i = -1;
      for (let k = n - 1; k >= t.w.from; k--) if (t.rows[k].label === p.since) { i = k; break; }
      return i < 0 ? null : { i, kind: 'proof', label: `Change started (${p.outcome === 'limited' ? 'verified' : p.outcome}): ${p.title}` };
    }).filter(Boolean),
  ];
  const toChart = () => chartRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  const pickMetric = (k) => { setMetric(k); setFocus(null); };
  const pick = (sig, key) => {
    setMetric(sig.metric);
    setFocus(key);
    setSel(sig.to);
    if (sig.from < start) setRange(ranges.at(-1)?.v ?? n);
    toChart();
  };
  const compare = (sig) => { pick(sig, signalKey(sig, t.rows)); setCmp(hasLy ? 'ly' : 'prev'); };
  const series = [{ key: m.key, label: m.short, color: SERIES_COLOR, vals: x.vals }];
  if (cmp) series.push({ key: 'cmp', label: cmp.label, color: CMP_COLOR, vals: cmp.vals, dash: '5 4', thin: true });
  const fmt = (v, axis) => (axis && m.unit === 'money' ? fmtMetric(m.key, Math.round(v / 100) * 100) : fmtMetric(m.key, v));
  const flaggedMetrics = new Set(t.signals.filter((q) => !q.good && !isExplained(notes[signalKey(q, t.rows)])).map((q) => q.metric));
  const unitLabel = { money: 'US$ per week', cents: 'US$', count: 'per week', pct: '% of net sales', pct1: '% of net sales', mins: 'minutes per week', minutes: 'minutes' }[m.unit];
  const dataThrough = dataEnd(CV_D.room);
  const rangeItems = ranges.map((r) => ({ v: r.v, label: r.label.replace(/^All (\d+) weeks$/, 'All') }));
  const roomName = CV_ROOM.short || CV_ROOM.name;
  const drift = primeDrift(CV_D.hist?.rows);
  return (
    <>
      <PageParts page="trends">
      <PagePart id="numbers">
      <KpiStrip t={t} onPick={(k) => { pickMetric(k); toChart(); }} />
      </PagePart>

      <PagePart id="added" numbered={1}>
      <Step n={1} id="trends-results" jump="Added" named={<Named name="Proof Ledger" icon="BadgeCheck" />} title={`What Coversight has added in ${roomName}`} sub="Money from changes that passed their test, added up week by week." />
      <Results t={t} R={R} name={roomName} />
      </PagePart>

      <PagePart id="weeks" numbered={1}>
      <Step n={2} id="trends-chart" jump="Week by week" title="What's been going on" sub="Any number, week by week, against its usual range and last year. Change starts and holidays are marked." />
      <section className="cv-card">
        <div className={s.explore} ref={chartRef}>
          <div className={s.toolbar}>
            <span className="cv-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <MetricSelect id="trends-metric" value={m.key} onChange={pickMetric} metrics={metrics} flagged={flaggedMetrics} />
              <Claim k={x.claim} />
            </span>
            <Seg label="Range" value={range} onChange={setRange} items={rangeItems} />
          </div>
          <span className="sr-only" id="trends-chart">{m.label}, weekly</span>
          <TrendChart labels={t.rows.map((r) => r.label)} series={series} lim={x.lim} start={start} end={end} baseTo={t.w.ready ? t.w.baseTo : null}
            marks={marks} noted={noted} events={events} selected={selected} onSelect={setSel} fmt={fmt} height={300} yLabel={unitLabel}
            ariaLabel={`${m.label} by week, ${shortDate(t.rows[start]?.iso)} to ${shortDate(t.rows[end]?.iso)}, in ${unitLabel}. Use the arrow keys to move between weeks; the data table has every value.`}
            tip={{ title: (i) => `Week of ${shortDate(t.rows[i].iso) || t.rows[i].label}`, extra: (i) => <span className="cv-faint">{t.holidays[i].length ? t.holidays[i].join(', ') : marks[i] ? (marks[i] === 'good' ? 'Unusual, good direction' : 'Unusual, wrong direction') : x.lim && x.vals[i] != null ? <Delta metric={m.key} a={x.vals[i]} b={x.lim.mean} suffix="vs usual" /> : zoneOf(t, i)}</span> }} />
          <div className={s.chartFoot}>
            <div className="cv-legend">
              {x.lim && <span><i className={s.legendBand} />Usual range</span>}
              {Object.values(marks).includes('crit') && <span><i className={`${s.dot} ${s.dotCrit}`} />Wrong way, high</span>}
              {Object.values(marks).includes('bad') && <span><i className={`${s.dot} ${s.dotBad}`} />Wrong way</span>}
              {Object.values(marks).includes('good') && <span><i className={`${s.dot} ${s.dotGood}`} />Good way</span>}
              {cmp && <span><i className={s.legendLine} style={{ borderColor: CMP_COLOR, borderTopStyle: 'dashed' }} />{cmp.label}</span>}
              {events.some((e) => e.kind === 'holiday' && e.i >= start) && <span><i className={s.legendHoliday} />Holiday</span>}
              {events.some((e) => e.kind === 'proof' && e.i >= start) && <span><i className={s.legendProof} />Coversight change started</span>}
            </div>
            <span className="cv-row" style={{ gap: 8 }}>
              {(hasPrev || hasLy) && <Seg label="Compare with" value={cmpMode} onChange={setCmp} items={[{ v: 'none', label: 'No compare' }, ...(hasPrev ? [{ v: 'prev', label: 'Before' }] : []), ...(hasLy ? [{ v: 'ly', label: 'Last year' }] : [])]} />}
              <Button size="sm" variant="ghost" icon="FileSpreadsheet" aria-pressed={table} aria-label={table ? 'Hide data table' : 'Show data table'} title="Data table" onClick={() => setTable((v) => !v)} />
            </span>
          </div>
          {selected == null && <p className={s.howTo}>{x.lim ? 'Grey band: this location’s usual range. Colored dots: weeks flagged as unusual.' : 'The usual range appears once there are enough weeks.'} Tap a week for every number.</p>}
          {table && <DataTable t={t} metric={m.key} start={start} end={end} cmp={cmp} />}
          {selected != null && <WeekPanel t={t} i={selected} metric={m.key} setMetric={pickMetric} notes={notes} metrics={metrics} onClose={() => setSel(null)} />}
        </div>
      </section>
      </PagePart>

      {D && (
        <PagePart id="why" numbered={1}>
          <Step n={3} id="trends-drivers" jump="Why it moved" named={<Named name="Profit Bridge" icon="Workflow" />} title="What's driving it" sub={`Why what you keep after food and labor moved over the last ${D.weeks} weeks.`} />
          <Drivers D={D} name={roomName} />
        </PagePart>
      )}

      <PagePart id="next" numbered={1}>
      <Step n={D ? 4 : 3} id="trends-outlook" jump="Next 4 weeks" named={<Named name="Covercast Outlook" icon="TrendingUp" />} title="What's coming next" sub="Covercast's next four weeks, with its likely range, before they happen." />
      <Outlook O={O} name={roomName} load={ccLoad} />
      </PagePart>

      {W && (
        <PagePart id="weekdays" numbered={1}>
          <Step n={D ? 5 : 4} id="trends-shape" jump="By weekday" title="Which days are changing" sub={`Guests per day of the week, the last ${W.weeks} weeks against the ${W.weeks} before.`} />
          <WeekShape W={W} name={roomName} />
        </PagePart>
      )}

      {t.w.ready && (
        <PagePart id="moved" numbered={1}>
          <Step n={(D ? 5 : 4) + (W ? 1 : 0)} id="trends-moved" jump="Unusual moves" title="What moved more than normal" sub="Changes bigger than ordinary week-to-week swings, in dollars a week, and what they cost if nothing changes." />
          {/* How old the weeks behind these changes are, before anyone acts on one (page audit #9). */}
          <AsOf at={shortDate(dataThrough || t.rows[n - 1]?.iso)} label="Based on weeks through" />
          {/* A slide over months that no week breaks out of (lib/data/drift.js): the same line This week leads with. */}
          {drift && <Callout tone="warn" icon="TrendingUp"><b>Prime cost has crept up {drift.pts} points since {drift.from.label}.</b> {drift.months.map((m) => `${m.label} ${(m.prime * 100).toFixed(1)}%`).join(' · ')}. No single week left its usual range, so the weekly check below misses it. On the last four weeks’ sales it is about {cvMoney(drift.dollars)} <Claim k="calc" />.</Callout>}
          <LeakList items={moved} t={t} notes={notes} setNotes={setNotes} name={roomName} />
        </PagePart>
      )}
      </PageParts>

      <details className={`cv-card ${s.disclosure}`}>
        <summary><Icon name="ChevronDown" size={16} className={s.chev} />About this data</summary>
        <div className={s.about}>
          <dl className={s.facts}>
            <dt>Source</dt><dd>{t.w.own ? (CV_D.room.fromToast ? 'Your Toast data, your own weeks only' : 'Your data, as entered') : CV_D.room.ownBase ? 'Your data, as entered' : 'The sample group'}</dd>
            <dt>Data through</dt><dd>{shortDate(dataThrough || t.rows[n - 1]?.iso)}</dd>
            <dt>Usual range</dt><dd>{x.lim ? `Average ± 3 standard deviations of ${x.lim.n} baseline weeks${x.lim.limited ? ' (limited history)' : ''}` : 'Not enough weeks yet'}</dd>
            <dt>Flagged when</dt><dd>A week leaves its usual range, or {RUN} weeks in a row sit on one side of the average. Holiday and no-sales weeks are never flagged.</dd>
            <dt>Dollars</dt><dd>Each change against its usual level, in money kept after food and labor: cost shares × that week&apos;s sales, guests × what a guest usually leaves, margin per dish × dishes sold. Where two changes overlap (food and prime cost), only the bigger is added. Estimates, not causes.</dd>
            <dt>Covercast Outlook</dt><dd>Covercast&apos;s weekly guests and sales with its 80% range, times the share of sales kept after food and labor over the last 4 normal weeks. <b>Modeled</b>.</dd>
            <dt>Which days are changing</dt><dd>Average guests per weekday, last 13 weeks against the 13 before, holiday weeks left out. A day counts as changed only past twice its standard error.</dd>
            <dt>Drift Clock</dt><dd>A slow change&apos;s dollars a week over Covercast&apos;s next 4 weeks, scaled by forecast sales where it moves with sales. <b>Estimated</b>.</dd>
            <dt>Alerts</dt><dd>Medium and high changes nobody has explained are sent to the room once.</dd>
            <dt>Method</dt><dd>{METHOD}</dd>
          </dl>
          <span className="cv-xs cv-muted">{t.w.own
            ? <>The sample&apos;s weeks are never shown or used. {t.foodTyped ? <>Food is the food cost typed in by the day, so food, prime cost and what&apos;s kept are <b>Observed</b>.</> : <>Food is net sales × this location&apos;s food rate until supplier invoices are in, so food, prime cost and what&apos;s kept are <b>Modeled</b>.</>} What&apos;s kept after food and labor is before rent and overheads: it is not profit.</>
            : <>Sample history. Connect Toast and this page judges your own weeks, once {MIN_BASELINE + 1} are in. What&apos;s kept after food and labor is before rent and overheads: it is not profit.</>}</span>
        </div>
      </details>
    </>
  );
}

/* ------------------------------------------------------------- the page */

function CvTrends() {
  useTodayTheme(false); // the app's chosen palette, same as Today
  const eng = useEngine();
  const cv = useCv();
  const [rawNotes, setNotes] = useSaved('trends.notes', {});
  const notes = React.useMemo(() => cleanNotes(rawNotes), [rawNotes]);
  const rows = CV_D.hist.rows;
  const t = React.useMemo(() => trendsFor(rows), [rows]);
  const own = CV_D.room.fromToast;
  const last = t.rows[t.rows.length - 1];
  /* The last day the weeks hold, never a week's first day: a room's own data says it; the sample's week runs to its Sunday. */
  const through = dataEnd(CV_D.room) || (last?.iso ? new Date(Date.parse(`${last.iso}T00:00:00Z`) + 6 * 864e5).toISOString().slice(0, 10) : null);
  /* A room on its own data with no week of sales yet: say so and where to add them, never a chart of zeros. */
  const noWeeks = !!CV_D.room.ownBase && !t.rows.some((r) => !isClosed(r));
  const multi = (CV_GROUP.rooms?.length ?? 0) > 1;
  const [allView, setAllView] = React.useState(false);
  const exportCsv = () => {
    if (multi) {
      const text = CV_GROUP.rooms.map((d, k) => trendsCsv(trendsFor(d.hist.rows), cleanNotes(engine.saved('trends.notes', d.id)), d.profile?.name ?? d.id, { header: k === 0 })).join('');
      download(`trends-all-rooms-${last?.iso ?? 'weeks'}.csv`, text);
    } else {
      download(`trends-${CV_ROOM.short || eng.room}-${last?.iso ?? 'weeks'}.csv`.toLowerCase().replace(/[^a-z0-9.-]+/g, '-'), trendsCsv(t, notes, CV_ROOM.name));
    }
  };
  return (
    <div className={`cv-page wide ${s.page}`}>
      <PageHead over={noWeeks ? `Trends · ${CV_ROOM.name}` : `Trends · ${own ? 'your Toast data' : CV_D.room.ownBase ? 'your data' : 'sample data'} through ${shortDate(through)}`}
        q="How your business is trending, and why"
        sub="What Coversight has added, what's driving your numbers, and what Covercast sees coming."
        right={noWeeks ? null : <Button variant="secondary" size="sm" icon="Download" onClick={exportCsv}>CSV</Button>} />
      <LocationSwitch current={allView && multi ? 'all' : eng.room} onPick={(id) => { if (id === 'all') setAllView(true); else { setAllView(false); engine.setRoom(id); } }} />
      {noWeeks && !(allView && multi)
        ? <Empty title={`No weeks for ${CV_ROOM.name} yet`} action={{ label: 'Add sales on Data', onClick: () => cv.go('inputs') }}>Trends judges each week against this location’s own usual, so it starts once a week of sales is in: typed by the day on Data, or from Toast. Coversight never fills in weeks it wasn’t given.</Empty>
        : allView && multi
        ? <GroupView server={eng.mode === 'server'} onOpen={(id) => { setAllView(false); engine.setRoom(id); }} />
        : <RoomView key={eng.room} t={t} notes={notes} setNotes={setNotes} server={eng.mode === 'server'} />}
    </div>
  );
}

export { CvTrends };
