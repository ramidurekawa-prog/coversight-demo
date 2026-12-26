'use client';

/* Home's pictures. Plain SVG and HTML with no axis to read: a line, its key in words, and the exact figure on hover or
 * tap. The same numbers are in a table or label for a screen reader. Ink is what happened, a dashed grey line is normal, green is saved or possible. */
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

/** One line over the weeks, with up to two level lines beside it. No axis: the key says each level line's value. */
export function WeeksLine({ points, usual = null, could = null, name, verb = '', tall = false }) {
  const [ref, W] = useWidth();
  const vals = points.filter(Boolean).map((x) => x.value);
  const H = tall ? 168 : 144, L = 6, R = 10, T = 12, B = 24;
  const all = [...vals, usual?.value, could?.value].filter((x) => x != null);
  const lo = Math.min(...all), hi = Math.max(...all);
  const x = (i) => L + (i / Math.max(1, points.length - 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo || 1)) * (H - T - B);
  const [at, on] = useNearest(points.length, x);
  if (vals.length < 2) return <p className={s.say}>The line starts with your second full week.</p>;
  let d = '', prev = -2;
  points.forEach((v, i) => { if (v) { d += `${i === prev + 1 ? 'L' : 'M'}${x(i).toFixed(1)},${y(v.value).toFixed(1)}`; prev = i; } });
  const first = points.findIndex(Boolean), last = points.length - 1, hot = at != null && points[at] ? at : null;
  const dot = hot ?? (points[last] ? last : null);
  return (
    <div className={s.chart} ref={ref}>
      <div className={s.keys}>
        {hot != null ? <span className={s.read}>Week of {points[hot].label}: <b>{usd(points[hot].value)}</b> {verb}</span> : (
          <>
            <Key kind="line">Each week</Key>
            {usual && <Key kind="usual">{usual.label} {short$(usual.value)}</Key>}
            {could && <Key kind="could">{could.label} {short$(could.value)}</Key>}
          </>
        )}
      </div>
      <svg width={W} height={H} className={s.svg} role="img" aria-label={`${name}, last ${vals.length} weeks`} {...on}>
        {usual && <line className={s.usual} x1={L} x2={W - R} y1={y(usual.value)} y2={y(usual.value)} />}
        {could && <line className={s.could} x1={L} x2={W - R} y1={y(could.value)} y2={y(could.value)} />}
        <path d={d} className={s.line} />
        {hot != null && <line className={s.cross} x1={x(hot)} x2={x(hot)} y1={T} y2={H - B} />}
        {dot != null && <circle className={s.dot} cx={x(dot)} cy={y(points[dot].value)} r="5" />}
        <text x={L} y={H - 4}>{points[first].label}</text>
        {points[last] && <text x={W - L} y={H - 4} textAnchor="end">{points[last].label}</text>}
      </svg>
      <table className="sr-only"><caption>{name}</caption><tbody>{points.map((v, i) => v && <tr key={i}><th scope="row">Week of {v.label}</th><td>{usd(v.value)}</td></tr>)}</tbody></table>
    </div>
  );
}

/** Proven savings adding up, from the first day one counted to today. */
export function SavedArea({ series, tall = false }) {
  const [ref, W] = useWidth();
  const H = tall ? 168 : 144, L = 6, R = 10, T = 12, B = 24;
  const t = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const a = t(series[0]?.iso), z = t(series.at(-1)?.iso), top = series.at(-1)?.value || 1;
  const x = (i) => L + ((t(series[i].iso) - a) / (z - a || 1)) * (W - L - R);
  const y = (v) => T + (1 - v / top) * (H - T - B);
  const [at, on] = useNearest(series.length, x);
  if (series.length < 2) return null;
  const d = series.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
  const last = series.length - 1;
  return (
    <div className={s.chart} ref={ref}>
      <div className={s.keys}>{at != null ? <span className={s.read}>By {dayOf(series[at].iso)}: <b>{usd(series[at].value)}</b> saved</span> : <Key kind="saved">Added up so far</Key>}</div>
      <svg width={W} height={H} className={s.svg} role="img" aria-label={`Proven savings added up from ${dayOf(series[0].iso)} to ${dayOf(series[last].iso)}: ${usd(series[last].value)}`} {...on}>
        <path d={`${d}L${x(last)},${y(0)}L${x(0)},${y(0)}Z`} className={s.area} />
        <path d={d} className={s.savedLine} />
        <circle className={s.savedDot} cx={x(at ?? last)} cy={y(series[at ?? last].value)} r="5" />
        <text x={L} y={H - 4}>{dayOf(series[0].iso)}</text><text x={W - L} y={H - 4} textAnchor="end">Today</text>
      </svg>
    </div>
  );
}

/** Seven days: Coversight's call as a bar, a usual one as a line across it. Only the wide one writes each day's figure. */
export function WeekBars({ w, wide }) {
  const max = Math.max(...w.days.map((d) => Math.max(d.value, d.usual ?? 0)));
  return (
    <div className={s.chart}>
      <div className={s.keys}><Key kind="bar">Coversight’s call</Key>{w.usual != null && <Key kind="tick">A usual day</Key>}</div>
      <ol className={s.week}>
        {w.days.map((d) => (
          <li key={d.iso} aria-label={`${dayOf(d.iso)}: ${usd(d.value)} expected${d.usual != null ? `, ${usd(d.usual)} is usual` : ''}`} title={d.low != null && d.high != null ? `Likely ${usd(d.low)} to ${usd(d.high)}` : undefined}>
            {wide && <b>{short$(d.value)}</b>}
            <span className={s.col}><i className={d === w.busiest ? s.colBusy : undefined} style={{ height: `${(d.value / max) * 100}%` }} />{d.usual != null && <u style={{ bottom: `${(d.usual / max) * 100}%` }} />}</span>
            <span>{d.day}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** A share of each $1 this week beside a normal week's: two bars on one scale. */
export function ShareBars({ now, then, period, normal, tone }) {
  const max = Math.max(now, then);
  return (
    <div className={s.shares}>
      {[[period ?? 'Last week', now, tone], [normal, then, 'usual']].map(([l, v, k]) => (
        <div key={l} className={s.share}><span>{l}</span><span className={s.barTrack} aria-hidden="true"><i className={s[`bar_${k}`]} style={{ width: `${(v / max) * 100}%` }} /></span><b>{(v * 100).toFixed(1)}¢</b></div>
      ))}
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

const FLOW_H = 240, SLOT = 76, KEPT_SLOT = 112, GAP = 8;
const WORD = (p, normal) => (p.change == null ? null : Math.abs(p.change) < (p.id === 'kept' ? 1 : 0.0005) ? `Same as ${normal}` : `${p.change > 0 ? 'More' : 'Less'} than ${normal}`);
/**
 * A week's money, left to right: sales come in as one block and split into food, staff pay and what was kept, each
 * band as thick as its share. Every band is labelled where it ends, so there is no key to look up.
 */
export function MoneyFlow({ flow, normal, claim = null }) {
  const bands = flow.parts.filter((p) => p.value > 0);
  const out = bands.reduce((t, p) => t + p.value, 0);
  const scale = Math.max(flow.sales, out);
  const inH = (flow.sales / scale) * FLOW_H;
  // A label never shrinks below its own height, so a thin band sits in the middle of its row.
  let y = 0, from = (FLOW_H - inH) / 2;
  const rows = bands.map((p) => {
    const h = Math.max(3, (p.value / scale) * FLOW_H), slot = Math.max(p.id === 'kept' ? KEPT_SLOT : SLOT, h);
    const start = (p.value / out) * inH;
    const r = { ...p, slot, top: y + (slot - h) / 2, h, a: from, b: from + start };
    y += slot + GAP; from += start;
    return r;
  });
  const H = Math.max(FLOW_H, y - GAP), dy = (H - FLOW_H) / 2;
  const kept = flow.parts.find((p) => p.id === 'kept');
  return (
    <div className={s.flow} role="group" aria-label={`${usd(flow.sales)} came in: ${flow.parts.map((p) => `${p.name} ${usd(Math.abs(p.value))}${p.id === 'kept' ? ' before rent and other bills' : ''}`).join(', ')}`}>
      <div className={s.flowIn}><b>{usd(flow.sales)}</b><span>came in</span>{flow.change != null && <span className={s[`tone_${flow.status}`]}>{WORD({ id: 'kept', change: flow.change }, normal)}</span>}</div>
      <svg className={s.flowSvg} viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" height={H} aria-hidden="true">
        <rect x="0" y={dy + (FLOW_H - inH) / 2} width="5" height={inH} className={s.flow_sales} />
        {rows.map((r) => (
          <g key={r.id} className={s[`flow_${r.id}`]}>
            <path className={s.ribbon} d={`M5,${dy + r.a}C50,${dy + r.a} 50,${r.top} 95,${r.top}V${r.top + r.h}C50,${r.top + r.h} 50,${dy + r.b} 5,${dy + r.b}Z`} />
            <rect x="95" y={r.top} width="5" height={r.h} />
          </g>
        ))}
      </svg>
      <ul className={s.flowOut}>
        {rows.map((r) => (
          <li key={r.id} style={{ height: r.slot }} className={s[`out_${r.id}`]}>
            <span className={s.outName}>{r.name}{r.id === 'kept' && claim}</span>
            <b>{r.id === 'missing' ? '?' : usd(r.value)}</b>
            {r.id === 'kept' && <span className={s.outNote}>before rent and other bills</span>}
            {r.share != null && <span className={s.outSay}><span className={s.outShare}>{Math.round(r.share * 100)}¢ of each $1</span>{WORD(r, normal) && <span className={s[`tone_${r.status}`]}>{WORD(r, normal)}</span>}</span>}
          </li>
        ))}
      </ul>
      {kept?.value <= 0 && <p className={`${s.say} ${s.short}`}>{kept.value < 0 ? <><b>{usd(-kept.value)} more</b> went out than came in {claim}</> : 'Nothing was left after food and staff pay.'}</p>}
    </div>
  );
}
