'use client';
// The Service page's charts: tonight's guests through closing, and a service
// hour by hour (covers, staffing or covers per server). Every value comes in
// as a prop from lib/data/page/service.js; nothing here computes a figure the
// rest of the page doesn't show.

import * as React from 'react';

import { cvScale } from '../core';
import { clockLabel, SLOT_MIN } from '../../../lib/data/page/service.js';
import s from './service.module.css';

const short = (min) => clockLabel(min).replace(/:00/, '').replace(' pm', ' PM').replace(' am', ' AM');

/** Draw at the box's real width so text stays the same size on a phone and a desktop. */
export function useWidth(initial = 760) {
  const ref = React.useRef(null);
  const [w, setW] = React.useState(initial);
  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

const cum = (a) => { let t = 0; return a.map((x) => (t += x)); };
const fin = (v) => Number.isFinite(v);

/**
 * Guests through closing: served so far (ink), the expected finish (persimmon
 * dashes), a usual night (grey dashes) and the likely finish range (soft band).
 * Hover or arrow-key to read a time; click to pick it.
 * @param {{ L: any, sel: number | null, onSel: (min: number) => void, staffAt?: (min: number) => string | null, usual: string, refWord?: string }} p
 */
export function GuestsChart({ L, sel, onSel, staffAt, usual, refWord = 'usual' }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = React.useState(null);
  const n = L.comp.length;
  const H = W < 560 ? 240 : 290, P = { l: 40, r: 16, t: 20, b: 34 };
  const usualC = cum(L.comp);
  const served = cum(L.actual.slice(0, L.now));
  const so = served.length ? served[served.length - 1] : 0;
  const ahead = L.comp.map((c, i) => (i < L.now ? 0 : c * L.factor));
  const aheadC = cum(ahead);
  const exp = aheadC.map((x, i) => (i < L.now - 1 ? null : so + x));
  const hi = aheadC.map((x, i) => (i < L.now - 1 ? null : so + x * (1 + L.spread)));
  const lo = aheadC.map((x, i) => (i < L.now - 1 ? null : so + x * (1 - L.spread)));
  const top = Math.max(10, ...usualC, ...hi.filter(fin), so) * 1.06;
  const x = cvScale(0, n, P.l, W - P.r); // slot i ends at x(i + 1)
  const y = cvScale(0, top, H - P.b, P.t);
  const pts = (arr) => arr.map((v, i) => (v == null ? null : `${x(i + 1)},${y(v)}`)).filter(Boolean).join(' ');
  const servedPts = [`${x(0)},${y(0)}`, ...served.map((v, i) => `${x(i + 1)},${y(v)}`)].join(' ');
  const band = [];
  for (let i = Math.max(0, L.now - 1); i < n; i++) band.push(`${x(i + 1)},${y(hi[i])}`);
  for (let i = n - 1; i >= Math.max(0, L.now - 1); i--) band.push(`${x(i + 1)},${y(lo[i])}`);
  const i = hover ?? (sel != null ? Math.min(n - 1, Math.max(0, Math.floor((sel - L.start) / SLOT_MIN))) : Math.max(0, L.now - 1));
  const at = L.start + (i + 1) * SLOT_MIN;
  const isDone = i < L.now;
  const tip = [
    `By ${clockLabel(at)}`,
    isDone ? `${served[i]} served · ${refWord} ${Math.round(usualC[i])}` : `About ${Math.round(exp[i] ?? 0)} expected · ${refWord} ${Math.round(usualC[i])}`,
    !isDone && fin(lo[i]) ? `Likely ${Math.round(lo[i])}–${Math.round(hi[i])}` : null,
    staffAt?.(at) ?? null,
  ].filter(Boolean);
  const TW = 200, TH = 14 + tip.length * 17;
  const tx = Math.min(W - P.r - TW, Math.max(P.l, x(i + 1) - TW / 2));
  const ticks = [];
  for (let k = 0; k <= n; k += W < 560 ? 8 : 4) ticks.push(k);
  const yTicks = [0, Math.round(top / 2 / 5) * 5, Math.round((top * 0.95) / 5) * 5];
  const onKey = (e) => {
    if (e.key === 'ArrowRight') { setHover(Math.min(n - 1, i + 1)); e.preventDefault(); }
    if (e.key === 'ArrowLeft') { setHover(Math.max(0, i - 1)); e.preventDefault(); }
    if (e.key === 'Enter' || e.key === ' ') { onSel(L.start + i * SLOT_MIN); e.preventDefault(); }
  };
  const cutX = L.mode === 'cut' && L.at != null ? x((L.at - L.start) / SLOT_MIN) : null;
  return (
    <div ref={ref} className={s.chartBox}>
      <svg className={`cv-chart ${s.chart}`} viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" tabIndex={0} onKeyDown={onKey} onMouseLeave={() => setHover(null)}
        aria-label={`Guests through closing. ${tip.join('. ')}. Arrow keys move, Enter picks a time.`}>
        {cutX != null && <rect x={cutX} y={P.t} width={Math.max(0, x(n) - cutX)} height={H - P.t - P.b} fill="var(--cv-selected-bg)" opacity="0.7" />}
        {yTicks.map((v) => <g key={v}><line className="grid" x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} /><text x={P.l - 8} y={y(v) + 4} textAnchor="end">{v}</text></g>)}
        {band.length > 2 && <polygon points={band.join(' ')} fill="var(--signal-good)" opacity="0.14" />}
        <polyline points={`${x(0)},${y(0)} ${pts(usualC)}`} fill="none" stroke="var(--fg-3)" strokeWidth="1.5" strokeDasharray="5 5" />
        {L.now < n && <polyline points={pts(exp)} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeDasharray="7 5" strokeLinecap="round" />}
        <polyline points={servedPts} fill="none" stroke="var(--accent)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
        {L.now > 0 && L.now < n && <line x1={x(L.now)} x2={x(L.now)} y1={P.t} y2={H - P.b} stroke="var(--fg-3)" strokeDasharray="2 4" />}
        {cutX != null && <>
          <line x1={cutX} x2={cutX} y1={P.t} y2={H - P.b} stroke="var(--primary)" strokeWidth="2" />
          <text x={cutX > W * 0.62 ? cutX - 6 : cutX + 6} y={P.t + 14} textAnchor={cutX > W * 0.62 ? 'end' : 'start'} style={{ fill: 'var(--fg-1)', fontWeight: 700 }}>{short(L.at)} · send 1 home</text>
        </>}
        <line x1={x(i + 1)} x2={x(i + 1)} y1={P.t} y2={H - P.b} stroke="var(--fg-2)" opacity="0.35" />
        <circle cx={x(i + 1)} cy={y(isDone ? served[i] : exp[i] ?? so)} r="5.5" fill="var(--accent)" stroke="var(--surface)" strokeWidth="2" />
        <g transform={`translate(${tx},${Math.max(2, Math.min(H - P.b - TH - 4, y(isDone ? served[i] : exp[i] ?? so) - TH - 14))})`} className={s.tip}>
          <rect width={TW} height={TH} rx="8" />
          {tip.map((t, k) => <text key={k} x="10" y={18 + k * 17} className={k ? '' : 'lbl'}>{t}</text>)}
        </g>
        {ticks.map((k) => <text key={k} x={x(k)} y={H - 10} textAnchor="middle">{short(L.start + k * SLOT_MIN)}</text>)}
        {L.comp.map((_, k) => <rect key={k} x={x(k)} y={P.t} width={x(k + 1) - x(k)} height={H - P.t - P.b} fill="transparent" style={{ cursor: 'pointer' }}
          onMouseEnter={() => setHover(k)} onClick={() => onSel(L.start + k * SLOT_MIN)} />)}
      </svg>
      <div className={`cv-legend ${s.legend}`}>
        <span><i className={s.swServed} /><b>Now</b> {W < 560 ? 'guests' : 'guests so far, then expected'}</span>
        {cutX != null && <span><i className={s.swCallLine} /><b>{W < 560 ? 'Call' : 'Coversight’s call'}</b> {W < 560 ? `1 home ${short(L.at)}` : `send 1 home at ${short(L.at)} (guests don’t change)`}</span>}
        {L.now < n && <span><i className={s.swBand} /><b>Target</b> {W < 560 ? 'likely finish' : `finish inside this range${cutX != null && L.serversNow != null ? `, which ${L.serversNow - 1} servers cover` : ''}`}</span>}
        <span><i className={s.swUsual} />{usual}</span>
      </div>
    </div>
  );
}

/**
 * A service hour by hour, three ways:
 *  covers: a usual night (bars) and the busiest recent week (outline), with your count if you typed one;
 *  staff:  servers usually on (bars; tonight's own count is the Forecast tab's); Coversight's call (dashed outline, the plan's one cut); the target,
 *          servers needed (tick); short is red, spare amber;
 *  perf:   usual guests per server each hour; Coversight's call (ring, after the cut); the target, the room's usual pace.
 * @param {{ rows: any[], mode: 'covers' | 'staff' | 'perf', sel: number | null, onSel: (hour: number) => void, cutFrom?: number | null, rate?: number | null, nowHour?: number | null, live?: Record<number, number> | null }} p
 */
export function HourChart({ rows, mode, sel, onSel, cutFrom = null, rate = null, nowHour = null, live = null, cc = false }) {
  const [ref, W] = useWidth();
  const H = W < 560 ? 230 : 270, P = { l: 40, r: 16, t: 26, b: 34 };
  const val = (r) => (mode === 'covers' ? r.usual : mode === 'staff' ? Math.round(r.servers) : r.perServer ?? 0);
  const tops = rows.map((r) => (mode === 'covers' ? Math.max(r.busiest, live?.[r.hour] ?? 0) : mode === 'staff' ? Math.max(Math.round(r.servers), r.need) : Math.max(r.perServer ?? 0, rate ?? 0, r.changed ? r.callPerServer ?? 0 : 0)));
  const called = rows.some((r) => r.changed);
  const top = Math.max(mode === 'staff' ? 4 : 5, ...tops) * (mode === 'perf' ? 1.25 : 1.15);
  const n = rows.length;
  const bw = (W - P.l - P.r) / Math.max(1, n);
  const y = cvScale(0, top, H - P.b, P.t);
  const yTicks = mode === 'staff' ? [0, Math.ceil(top / 2), Math.floor(top)] : [0, Math.round(top / 2), Math.round(top * 0.9)];
  const [hover, setHover] = React.useState(null);
  const pick = hover ?? sel;
  const onKey = (e) => {
    const k = rows.findIndex((r) => r.hour === pick);
    if (e.key === 'ArrowRight') { onSel(rows[Math.min(n - 1, k + 1)]?.hour ?? rows[0].hour); e.preventDefault(); }
    if (e.key === 'ArrowLeft') { onSel(rows[Math.max(0, k - 1)]?.hour ?? rows[0].hour); e.preventDefault(); }
  };
  const label = mode === 'covers' ? 'Covers each hour' : mode === 'staff' ? 'Servers on and needed each hour' : 'Guests per server each hour';
  return (
    <div ref={ref} className={s.chartBox}>
      <svg className={`cv-chart ${s.chart}`} viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" tabIndex={0} onKeyDown={onKey} onMouseLeave={() => setHover(null)} aria-label={`${label}. Arrow keys pick an hour.`}>
        {yTicks.map((v) => <g key={v}><line className="grid" x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} /><text x={P.l - 8} y={y(v) + 4} textAnchor="end">{v}</text></g>)}
        {rows.map((r, k) => {
          const x0 = P.l + k * bw, w = Math.min(64, bw * 0.56), cx = x0 + bw / 2;
          const v = val(r);
          const cut = cutFrom != null && r.hour >= cutFrom;
          const picked = r.hour === pick;
          const fill = mode === 'staff' && r.short ? 'var(--error-600)' : 'var(--accent)';
          return (
            <g key={r.hour} onMouseEnter={() => setHover(r.hour)} onClick={() => onSel(r.hour)} style={{ cursor: 'pointer' }}>
              <rect x={x0 + 2} y={P.t - 18} width={bw - 4} height={H - P.t - P.b + 18} rx="8" fill={picked ? 'var(--cv-selected-bg)' : cut ? 'var(--surface-sunken)' : 'transparent'} />
              {mode === 'covers' && <rect x={cx - w / 2} y={y(r.busiest)} width={w} height={y(0) - y(r.busiest)} rx="6" fill="none" stroke="var(--fg-3)" strokeDasharray="4 3" />}
              <rect x={cx - w / 2} y={y(v)} width={w} height={Math.max(0, y(0) - y(v))} rx="6" fill={fill} opacity={mode === 'staff' ? 0.9 : 0.85} />
              {mode === 'staff' && r.changed && <rect x={cx - w / 2 - 3} y={y(r.call)} width={w + 6} height={Math.max(0, y(0) - y(r.call))} rx="7" fill="none" stroke="var(--primary-active)" strokeWidth="2.5" strokeDasharray="6 4" />}
              {mode === 'perf' && r.changed && r.callPerServer != null && <circle cx={cx} cy={y(r.callPerServer)} r="6.5" fill="var(--surface)" stroke="var(--primary-active)" strokeWidth="3" />}
              {mode === 'staff' && <line x1={cx - w / 2 - 6} x2={cx + w / 2 + 6} y1={y(r.need)} y2={y(r.need)} stroke="var(--signal-good)" strokeWidth="3.5" strokeLinecap="round" />}
              {mode === 'covers' && live?.[r.hour] != null && <circle cx={cx} cy={y(live[r.hour])} r="6" fill="var(--primary-active)" stroke="var(--surface)" strokeWidth="2" />}
              <text x={cx} y={Math.min(y(v), mode === 'staff' ? y(r.need) : y(v), mode === 'perf' && r.changed && r.callPerServer != null ? y(r.callPerServer) - 6 : Infinity) - 8} textAnchor="middle" className="lbl">{mode === 'perf' ? (r.changed && r.callPerServer != null ? `${r.perServer ?? '—'}→${r.callPerServer}` : (r.perServer ?? '—')) : mode === 'staff' ? (r.changed ? `${v} → ${r.call}` : `${v} on`) : v}</text>
              <text x={cx} y={H - 10} textAnchor="middle" style={r.hour === nowHour ? { fill: 'var(--fg-1)', fontWeight: 700 } : undefined}>{short(r.hour * 60)}</text>
            </g>
          );
        })}
        {/* The target sits over the bars, so the hour highlights never hide it. */}
        {mode === 'perf' && rate != null && <>
          <line x1={P.l} x2={W - P.r} y1={y(rate)} y2={y(rate)} stroke="var(--signal-good)" strokeWidth="2" strokeDasharray="6 4" />
          <text x={W - P.r} y={y(rate) - 6} textAnchor="end" style={{ fill: 'var(--fg-1)', fontWeight: 600 }}>One server can handle {rate.toFixed(1)}</text>
        </>}
      </svg>
      <div className={`cv-legend ${s.legend}`}>
        {mode === 'covers' && <><span><i className={s.swBar} />{cc ? 'Covercast forecast' : 'Usual covers'}</span><span><i className={s.swPeak} />{cc ? 'Top of the likely range' : 'Busiest recent week'}</span>{live && <span><i className={s.swDot} />Tonight</span>}</>}
        {mode === 'staff' && <><span><i className={s.swBar} /><b>Usual</b> servers on</span><span><i className={s.swCall} /><b>Coversight’s call</b> {called ? 'one fewer' : 'no change'}</span><span><i className={s.swTarget} /><b>Target</b> {cc ? 'servers needed (Covercast)' : 'servers needed (busiest week)'}</span>{rows.some((r) => r.short) && <span><i className={s.swShort} />Short</span>}</>}
        {mode === 'perf' && <><span><i className={s.swBar} /><b>Usual</b> guests per server</span><span><i className={s.swCallDot} /><b>Coversight’s call</b> {called ? 'after one goes home' : 'no change'}</span>{rate != null && <span><i className={s.swTargetDash} /><b>Target</b> what one server can handle at your busiest</span>}</>}
      </div>
    </div>
  );
}

/**
 * Tonight, hour by hour (rows from `tonightRows`): the servers on now (bars),
 * Coversight's call (dashed outline from the send-home hour), the target,
 * servers needed (tick), and your minimum (dotted line). Performance shows
 * guests per server tonight, the call (ring), and what one server can handle
 * (the pace the needed count is built on). Hours already done are faded.
 * @param {{ rows: any[], mode: 'staff' | 'perf', sel: number | null, onSel: (hour: number) => void, rate: number|null, nowHour?: number|null, callAt?: number|null }} p
 */
export function TonightChart({ rows, mode, sel, onSel, rate, nowHour = null, callAt = null }) {
  const [ref, W] = useWidth();
  const H = W < 560 ? 240 : 280, P = { l: 40, r: 16, t: 30, b: 34 };
  const staff = mode === 'staff';
  const val = (r) => (staff ? r.on ?? 0 : r.perServer ?? 0);
  const floor = rows[0]?.floor ?? 0;
  const narrow = W < 560;
  const unknown = rows.some((r) => !r.known);
  const top = Math.max(staff ? 4 : 5, ...rows.map((r) => (staff ? Math.max(r.on, r.need, floor) : Math.max(r.perServer ?? 0, r.callPerServer ?? 0, rate ?? 0)))) * 1.22;
  const n = rows.length;
  const bw = (W - P.l - P.r) / Math.max(1, n);
  const y = cvScale(0, top, H - P.b, P.t);
  const yTicks = staff ? [0, Math.ceil(top / 2), Math.floor(top)] : [0, Math.round(top / 2), Math.round(top * 0.9)];
  const [hover, setHover] = React.useState(null);
  const pick = hover ?? sel;
  const called = rows.some((r) => r.changed);
  const onKey = (e) => {
    const k = rows.findIndex((r) => r.hour === pick);
    if (e.key === 'ArrowRight') { onSel(rows[Math.min(n - 1, k + 1)]?.hour ?? rows[0].hour); e.preventDefault(); }
    if (e.key === 'ArrowLeft') { onSel(rows[Math.max(0, k - 1)]?.hour ?? rows[0].hour); e.preventDefault(); }
  };
  const words = (r) => {
    if (!r.known) return narrow ? '?' : 'Not known';
    if (staff) return r.changed ? `${r.on} → ${r.call}` : !r.past && r.need > r.on ? (W < 560 ? `${r.need - r.on} short` : `${r.on} on · ${r.need - r.on} short`) : `${r.on} on`;
    return r.changed && r.callPerServer != null ? `${r.perServer} → ${r.callPerServer}` : `${r.perServer ?? '—'}`;
  };
  const aria = staff
    ? `Tonight’s servers each hour. ${rows.map((r) => `${short(r.hour * 60)}: ${r.on} on, ${r.need} needed${r.changed ? `, call ${r.call}` : ''}`).join('; ')}.`
    : `Guests per server tonight each hour. ${rows.map((r) => `${short(r.hour * 60)}: ${r.perServer}${r.changed ? ` then ${r.callPerServer}` : ''}`).join('; ')}.`;
  return (
    <div ref={ref} className={s.chartBox}>
      <svg className={`cv-chart ${s.chart}`} viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" tabIndex={0} onKeyDown={onKey} onMouseLeave={() => setHover(null)} aria-label={`${aria} Arrow keys pick an hour.`}>
        {yTicks.map((v) => <g key={v}><line className="grid" x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} /><text x={P.l - 8} y={y(v) + 4} textAnchor="end">{v}</text></g>)}
        {rows.map((r, k) => {
          const x0 = P.l + k * bw, w = Math.min(64, bw * 0.56), cx = x0 + bw / 2;
          const v = val(r);
          const picked = r.hour === pick;
          const lblY = Math.min(r.known ? y(v) : y(staff ? Math.max(1, floor) : 1), staff ? y(r.need) : Infinity, !staff && r.changed && r.callPerServer != null ? y(r.callPerServer) - 6 : Infinity) - 10;
          return (
            <g key={r.hour} onMouseEnter={() => setHover(r.hour)} onClick={() => onSel(r.hour)} style={{ cursor: 'pointer' }} opacity={r.past ? 0.45 : 1}>
              <rect x={x0 + 2} y={P.t - 22} width={bw - 4} height={H - P.t - P.b + 22} rx="8" fill={picked ? 'var(--cv-selected-bg)' : r.changed ? 'var(--surface-sunken)' : 'transparent'} />
              {r.known
                ? <rect x={cx - w / 2} y={y(v)} width={w} height={Math.max(0, y(0) - y(v))} rx="6" fill="var(--accent)" opacity="0.85" />
                : <rect x={cx - w / 2} y={y(staff ? Math.max(1, floor) : 1)} width={w} height={Math.max(0, y(0) - y(staff ? Math.max(1, floor) : 1))} rx="6" fill="none" stroke="var(--fg-3)" strokeWidth="1.5" strokeDasharray="3 4" />}
              {staff && r.changed && <rect x={cx - w / 2 - 3} y={y(r.call)} width={w + 6} height={Math.max(0, y(0) - y(r.call))} rx="7" fill="none" stroke="var(--primary-active)" strokeWidth="2.5" strokeDasharray="6 4" />}
              {!staff && r.changed && r.callPerServer != null && <circle cx={cx} cy={y(r.callPerServer)} r="6.5" fill="var(--surface)" stroke="var(--primary-active)" strokeWidth="3" />}
              {staff && <line x1={cx - w / 2 - 8} x2={cx + w / 2 + 8} y1={y(r.need)} y2={y(r.need)} stroke="var(--signal-good)" strokeWidth="3.5" strokeLinecap="round" />}
              <text x={cx} y={lblY} textAnchor="middle" className="lbl">{words(r)}</text>
              <text x={cx} y={H - 10} textAnchor="middle" style={r.hour === nowHour ? { fill: 'var(--fg-1)', fontWeight: 700 } : undefined}>{r.hour === nowHour ? 'Now' : short(r.hour * 60)}</text>
            </g>
          );
        })}
        {staff && floor > 0 && <>
          <line x1={P.l} x2={W - P.r} y1={y(floor)} y2={y(floor)} stroke="var(--fg-2)" strokeWidth="1.5" strokeDasharray="2 4" />
        </>}
        {!staff && rate != null && <>
          <line x1={P.l} x2={W - P.r} y1={y(rate)} y2={y(rate)} stroke="var(--signal-good)" strokeWidth="2" strokeDasharray="6 4" />
          {!narrow && <text x={W - P.r} y={y(rate) - 6} textAnchor="end" style={{ fill: 'var(--fg-1)', fontWeight: 600 }}>One server can handle {rate.toFixed(1)}</text>}
        </>}
      </svg>
      <div className={`cv-legend ${s.legend}`}>
        {staff ? <>
          <span><i className={s.swBar} /><b>Now</b> {narrow ? 'on tonight' : 'servers on tonight'}</span>
          <span><i className={s.swCall} /><b>{narrow ? 'Call' : 'Coversight’s call'}</b> {called && callAt != null ? `${narrow ? '1 home' : 'send 1 home'} at ${short(callAt)}` : 'no change'}</span>
          <span><i className={s.swTarget} /><b>Target</b> {narrow ? 'needed' : 'servers needed (Covercast)'}</span>
          {floor > 0 && <span><i className={s.swFloor} />{narrow ? `Minimum ${floor}` : `Your minimum (${floor})`}</span>}
          {unknown && <span><i className={s.swUnknown} />{narrow ? 'No clock-ins' : 'Not known: no clock-ins for that hour'}</span>}
        </> : <>
          <span><i className={s.swBar} /><b>Now</b> {narrow ? 'per server' : 'guests per server tonight'}</span>
          <span><i className={s.swCallDot} /><b>{narrow ? 'Call' : 'Coversight’s call'}</b> {called ? (narrow ? '1 home' : 'after 1 goes home') : 'no change'}</span>
          {rate != null && <span><i className={s.swTargetDash} /><b>Target</b> {narrow ? `one can handle ${rate.toFixed(1)}` : 'what one server can handle at your busiest'}</span>}
          {unknown && <span><i className={s.swUnknown} />{narrow ? 'No clock-ins' : 'Not known: no clock-ins for that hour'}</span>}
        </>}
      </div>
    </div>
  );
}
