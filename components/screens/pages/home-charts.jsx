'use client';

/* Home's four pictures. Plain SVG and HTML, each with its key in words above it and the same numbers in a table or
 * label for a screen reader. Ink is what happened, a dashed grey line is normal, green is saved or possible. */
import * as React from 'react';

import { cvMoney } from '../core';
import s from './home.module.css';

export const COLORS = { '--hm-line': 'var(--accent)', '--hm-usual': 'var(--fg-3)', '--hm-good': 'var(--success-600)' };
const usd = (n) => cvMoney(Math.round(n));
const short$ = (v) => (Math.abs(v) >= 1000 ? `$${(v / 1000).toFixed(Math.abs(v) >= 10000 ? 0 : 1)}k` : usd(v));
const dayOf = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** The width a chart really has, so its text is never stretched. */
function useWidth(first = 480) {
  const ref = React.useRef(null);
  const [w, setW] = React.useState(first);
  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Round gridline values covering lo to hi, three to five of them. */
export function ticksFor(lo, hi) {
  const raw = (hi - lo || 1) / 3, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((x) => x >= raw);
  const out = [];
  for (let v = Math.floor(lo / step) * step; v < hi + step; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

const Key = ({ kind, children }) => <span className={s.key}><i className={s[`key_${kind}`]} aria-hidden="true" />{children}</span>;

/** Pointer position to the nearest point; the reading shows above the chart, so nothing covers the line. */
function useNearest(n, x) {
  const [at, setAt] = React.useState(null);
  const move = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    setAt(best);
  };
  return [at, { onPointerMove: move, onPointerDown: move, onPointerLeave: () => setAt(null) }];
}

/** What was kept each week, the normal week beside it, and where every fix would take it. */
export function KeptLine({ p }) {
  const [ref, W] = useWidth();
  const pts = p.series;
  const vals = pts.filter(Boolean).map((x) => x.value);
  const H = 184, L = 44, R = 14, T = 10, B = 24;
  const all = [...vals, p.then, p.could].filter((x) => x != null);
  const ticks = ticksFor(Math.min(...all), Math.max(...all));
  const lo = ticks[0], hi = ticks.at(-1);
  const x = (i) => L + (i / Math.max(1, pts.length - 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo || 1)) * (H - T - B);
  const [at, on] = useNearest(pts.length, x);
  if (vals.length < 2) return <p className={s.say}>The line starts with your second full week.</p>;
  let d = '', prev = -2;
  pts.forEach((v, i) => { if (v) { d += `${i === prev + 1 ? 'L' : 'M'}${x(i).toFixed(1)},${y(v.value).toFixed(1)}`; prev = i; } });
  const last = pts.length - 1, hot = at != null && pts[at] ? at : null;
  const every = W < 400 ? 4 : 3;
  return (
    <div className={s.chart} ref={ref}>
      <div className={s.keys}>
        {hot != null ? <span className={s.read}>Week of {pts[hot].label}: <b>{usd(pts[hot].value)}</b> kept</span> : (
          <>
            <Key kind="line">Kept each week</Key>
            {p.then != null && <Key kind="usual">{p.normal === 'the week before' ? 'The week before' : 'A normal week'} {short$(p.then)}</Key>}
            {p.could != null && <Key kind="could">With every fix {short$(p.could)}, not proven</Key>}
          </>
        )}
      </div>
      <svg width={W} height={H} className={s.svg} role="img" aria-label={`Kept after food and staff pay, last ${vals.length} weeks`} {...on}>
        {ticks.map((v) => <g key={v}><line className={s.grid} x1={L} x2={W - R} y1={y(v)} y2={y(v)} /><text x={L - 8} y={y(v) + 4} textAnchor="end">{short$(v)}</text></g>)}
        {pts.map((v, i) => v && (last - i) % every === 0 && <text key={i} x={x(i)} y={H - 6} textAnchor={i === last ? 'end' : i === 0 ? 'start' : 'middle'}>{v.label}</text>)}
        {p.then != null && <line className={s.usual} x1={L} x2={W - R} y1={y(p.then)} y2={y(p.then)} />}
        {p.could != null && <line className={s.could} x1={L} x2={W - R} y1={y(p.could)} y2={y(p.could)} />}
        <path d={d} className={s.line} />
        {hot != null && <line className={s.cross} x1={x(hot)} x2={x(hot)} y1={T} y2={H - B} />}
        {(hot ?? (pts[last] ? last : null)) != null && <circle className={s.dot} cx={x(hot ?? last)} cy={y(pts[hot ?? last].value)} r="5" />}
      </svg>
      <table className="sr-only"><caption>Kept each week</caption><tbody>{pts.map((v, i) => v && <tr key={i}><th scope="row">Week of {v.label}</th><td>{usd(v.value)}</td></tr>)}</tbody></table>
    </div>
  );
}

/** Proven savings adding up, from the first day one counted to today. */
export function SavedArea({ series }) {
  const [ref, W] = useWidth();
  const H = 132, L = 44, R = 14, T = 10, B = 24;
  const t = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const a = t(series[0]?.iso), z = t(series.at(-1)?.iso);
  const ticks = ticksFor(0, series.at(-1)?.value || 1);
  const x = (i) => L + ((t(series[i].iso) - a) / (z - a || 1)) * (W - L - R);
  const y = (v) => T + (1 - v / ticks.at(-1)) * (H - T - B);
  const [at, on] = useNearest(series.length, x);
  if (series.length < 2) return null;
  const d = series.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
  const last = series.length - 1;
  return (
    <div className={s.chart} ref={ref}>
      <div className={s.keys}>{at != null ? <span className={s.read}>By {dayOf(series[at].iso)}: <b>{usd(series[at].value)}</b> saved</span> : <Key kind="saved">Proven savings, added up</Key>}</div>
      <svg width={W} height={H} className={s.svg} role="img" aria-label={`Proven savings added up from ${dayOf(series[0].iso)} to ${dayOf(series[last].iso)}: ${usd(series[last].value)}`} {...on}>
        {ticks.map((v) => <g key={v}><line className={s.grid} x1={L} x2={W - R} y1={y(v)} y2={y(v)} /><text x={L - 8} y={y(v) + 4} textAnchor="end">{short$(v)}</text></g>)}
        <path d={`${d}L${x(last)},${y(0)}L${x(0)},${y(0)}Z`} className={s.area} />
        <path d={d} className={s.savedLine} />
        <circle className={s.savedDot} cx={x(at ?? last)} cy={y(series[at ?? last].value)} r="5" />
        <text x={L} y={H - 6}>{dayOf(series[0].iso)}</text><text x={W - R} y={H - 6} textAnchor="end">Today</text>
      </svg>
    </div>
  );
}

/** Seven days: Coversight's call as a bar, a usual one as a line across it. */
export function WeekBars({ w }) {
  const max = Math.max(...w.days.map((d) => Math.max(d.value, d.usual ?? 0)));
  return (
    <div className={s.chart}>
      <div className={s.keys}><Key kind="bar">Coversight’s call</Key>{w.usual != null && <Key kind="tick">A usual day</Key>}</div>
      <ol className={s.week}>
        {w.days.map((d) => (
          <li key={d.iso} aria-label={`${dayOf(d.iso)}: ${usd(d.value)} expected${d.usual != null ? `, ${usd(d.usual)} is usual` : ''}`} title={d.low != null && d.high != null ? `Likely ${usd(d.low)} to ${usd(d.high)}` : undefined}>
            <b>{short$(d.value)}</b>
            <span className={s.col}><i className={d === w.busiest ? s.colBusy : undefined} style={{ height: `${(d.value / max) * 100}%` }} />{d.usual != null && <u style={{ bottom: `${(d.usual / max) * 100}%` }} />}</span>
            <span>{d.day}</span>
          </li>
        ))}
      </ol>
      <span className={s.say}>{new Date(`${w.busiest.iso}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })} looks busiest.</span>
    </div>
  );
}

/** Every change tested, as a bar in time: solid up to today, dashed to the day its answer is due. */
export function TestBars({ rows, today }) {
  const t = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const a = Math.min(...rows.map((r) => t(r.from))), z = Math.max(t(today), ...rows.map((r) => t(r.to)));
  const x = (iso) => ((t(iso) - a) / (z - a || 1)) * 100;
  const now = x(today);
  return (
    <div className={s.tests}>
      <ol>
        {rows.map((r) => {
          const from = x(r.from), end = Math.min(now, x(r.to)), due = r.due ? x(r.due) : null;
          return (
            <li key={r.id}>
              <span className={s.testName}>{r.title}</span>
              <span className={`${s.testSay} ${s[`say_${r.kind}`]}`}>{r.kind === 'testing' && r.due ? `Answer ${dayOf(r.due)}` : r.value > 0 ? `${r.label}, ${usd(r.value)} a week` : r.label}</span>
              <span className={s.track} aria-hidden="true">
                <i className={s[`run_${r.kind}`]} style={{ left: `${from}%`, width: `${Math.max(1, end - from)}%` }} />
                {due != null && <i className={s.toCome} style={{ left: `${now}%`, width: `${Math.max(0, due - now)}%` }} />}
                <u style={{ left: `${now}%` }} />
              </span>
            </li>
          );
        })}
      </ol>
      <div className={s.axis} aria-hidden="true"><span>{dayOf(rows.reduce((m, r) => (r.from < m ? r.from : m), rows[0].from))}</span><b style={{ left: `${now}%` }}>Today</b></div>
    </div>
  );
}
