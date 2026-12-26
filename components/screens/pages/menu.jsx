'use client';

/* Menu prices: the answer first, then four parts in the owner's order, one
 * shown at a time: 1 Your dishes (a matrix or a list, every dish with its
 * call), 2 Price changes (one change: the dish, the new price, the money and
 * one button; reasons behind "Why this price?"), 3 History (rollout and 52
 * weeks), 4 Deals (Coversight's picks from supplier prices, recipes and the
 * Price Lab, then the builder). Fixes happen here: a stale or estimated plate
 * cost is entered on this page, never on another one.
 * Every figure comes from lib/data/page/menu.js on the room's own data. */

import * as React from 'react';
import { Button, Icon } from '../../kit';
import { engine, useEngine, useSaved } from '../../engine';
import { useCv, cvMoney, CV_D, CV_DS, CV_ROOM, CV_MENU, Claim, cvScale } from '../core';
import { DenseMenu } from '../dense-sections';
import { CORNERS, HIGH_FOOD, WAIT_WEEKS, fixSlot, menuChanges, menuView, plateCostRows, plateDraft, teamNote } from '../../../lib/data/page/menu';
import { explain, predict, reactionWord } from '../../../lib/data/page/menu-lab';
import { DEAL_KINDS, costTrend, dealChecks, dealEconomics, dealPicks, dealResults, keptPerGuest, supplierMoves, visitLadder } from '../../../lib/data/page/menu-deals';
import { analyze, checkRows } from '../../../lib/data/page/inputs';
import { saveList } from './inputs-data';
import { can } from '../../../lib/auth/roles.js';
import { Held, ListState, SaveState, feedHold, useHold } from '../states';
import s from './menu.module.css';
import { PagePart, PageParts } from '../page-parts';

const money = (n, o) => cvMoney(Math.round(n), o);
/* Deals and the Balanced menu's order floor set what guests pay: like a room's price limit, only an owner, admin,
   regional manager or GM changes them (policy.write; the server refuses the rest). The browser-only demo is the owner's. */
const usePricing = () => { const eng = useEngine(); return eng.mode !== 'server' || can(eng.viewer?.role, 'policy.write'); };
const PRICING_NOTE = 'Only an owner, admin, regional manager or GM can change deals and price settings.';
const cents = (n) => cvMoney(n, { cents: true });
const pct = (n, dp = 0) => `${(n * 100).toFixed(dp)}%`;
const r1 = (n) => Math.round(n * 10) / 10;

/* ================================================================ Plate Map */
/* Every dish by plates a week (across) and what each plate earns (up). The
 * across scale is a square root so the many small sellers spread out instead
 * of piling up in one corner; the ticks show it. Dot size is the money the
 * dish keeps a week. Now (your average plate) and the Target (the average
 * plate once every ready price change is made) are a shaded band, labelled in
 * the right margin. Tapping a corner zooms the map into it, so every dish in
 * that corner is easy to pick out. Hover or focus a dot for its name tag;
 * the selected dish shows Coversight's call as an arrow to where its new
 * price moves it. On a phone the map becomes the four corners as short lists
 * (CornerLists). */
const CORNER_ORDER = ['gem', 'star', 'rethink', 'thin']; // reads like the map: top left, top right, bottom left, bottom right
const CHAR_W = 6.9;
const X_NICE = [0, 5, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 100, 125, 150, 200, 250, 300, 400];
const Y_STEPS = [0.5, 1, 2, 4, 5, 10];

function PlateMap({ v, sel, onSel, only }) {
  const W = 680, H = only ? 500 : 420, P = { l: 48, r: 16, t: 14, b: 40 };
  const LBL = only ? 16 : 112; // room right of the dots for the busiest dishes' names and the Now / Target marks
  const [hov, setHov] = React.useState(null);
  const all = v.list.filter((m) => !m.balancing);
  const dishes = only ? all.filter((m) => m.corner === only) : all;
  const plotR = W - P.r - LBL;
  const call = v.calls.find((c) => c.key === sel && dishes.some((m) => m.key === sel));

  /* The domain: the whole menu, or one corner fitted edge to edge (with the selected dish's call kept in view). */
  const us = dishes.map((m) => m.units).concat(call ? [call.to.units] : []);
  const cs = dishes.map((m) => m.cm).concat(call ? [call.to.cm] : []);
  let sLo, sHi, cLo, cHi;
  if (only) {
    const a = Math.sqrt(Math.min(...us)), b = Math.sqrt(Math.max(...us)), pad = Math.max(0.4, (b - a) * 0.1);
    sLo = Math.max(0, a - pad); sHi = b + pad;
    const lo = Math.min(...cs), hi = Math.max(...cs), cp = Math.max(1, (hi - lo) * 0.12);
    cLo = Math.max(0, lo - cp); cHi = hi + cp;
  } else {
    sLo = 0; sHi = Math.sqrt(Math.max(...us, 1) * 1.06);
    cLo = 0; cHi = Math.ceil(Math.max(...cs) / 4) * 4 + 2;
  }
  const x = (u) => r1(P.l + ((Math.sqrt(Math.max(0, u)) - sLo) / (sHi - sLo)) * (plotR - P.l));
  const yS = cvScale(cLo, cHi, H - P.b, P.t);
  const y = (n) => r1(yS(n));
  const inX = (u) => { const px = x(u); return px >= P.l && px <= plotR; };
  const inY = (n) => { const py = y(n); return py >= P.t && py <= H - P.b; };
  const mx = x(v.meanUnits), my = y(v.cmWeighted);
  const ty = v.target ? y(v.target.cm) : null;
  const maxWeek = Math.max(...all.map((m) => m.cm * m.units), 1);
  const rad = (m) => r1(4 + 8 * Math.sqrt((m.cm * m.units) / maxWeek));
  const ready = new Set(v.calls.map((c) => c.key));

  /* Names: the selected dish first, then the dishes that keep the most a
     week, placed right, left, above, below or on a diagonal from their dot
     wherever they clear every other name and dot. The whole menu names four,
     a zoomed corner six; the rest show their name tag on hover, focus or tap. */
  const boxes = [];
  const dotsAt = dishes.map((m) => { const r = rad(m) * 0.7; return { k: m.key, x: x(m.units) - r, y: y(m.cm) - r, w: 2 * r, h: 2 * r }; });
  const hit = (a, self) => [...boxes, ...dotsAt.filter((d) => d.k !== self)].some((b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y);
  const labels = new Map();
  const avgTxt = `Your average plate ${cents(v.cmWeighted)}`;
  if (only && inY(v.cmWeighted)) { const w = avgTxt.length * 6.6; boxes.push({ x: plotR - 4 - w, y: my - 17, w, h: 16 }); }
  if (only) boxes.push({ x: P.l, y: only === 'gem' || only === 'star' ? P.t : H - P.b - 40, w: (CORNERS[only].label.length + 12) * 6.4, h: 40 });
  /* The Now and Target marks sit in the right margin; when the two lines are close they stack apart. */
  const gap = ty != null ? my - ty : 0;
  const nowY = ty != null && gap >= 0 && gap < 30 ? my + 14 + Math.max(0, 8 - gap) : my + 4;
  const tgtY = ty != null && gap >= 0 && gap < 30 ? ty - 6 - Math.max(0, 8 - gap) : (ty ?? 0) + 4;
  if (!only) { boxes.push({ x: plotR + 14, y: nowY - 13, w: 90, h: 16 }); if (ty != null) boxes.push({ x: plotR + 14, y: tgtY - 13, w: 96, h: 16 }); }
  const cap = only ? 6 : 4; // a few names keep the map calm; every other dish names itself on hover, focus or tap
  const order = [sel, ...[...dishes].sort((a, b) => b.cm * b.units - a.cm * a.units).map((m) => m.key)];
  for (const k of order) {
    if (labels.size >= cap || labels.has(k)) continue;
    const m = dishes.find((d) => d.key === k);
    if (!m) continue;
    const w = m.name.length * CHAR_W, h = 16, cx = x(m.units), cy = y(m.cm), r = rad(m) + 4;
    const tries = [
      { x: cx + r, y: cy - h / 2, a: 'start' }, { x: cx - r - w, y: cy - h / 2, a: 'end' },
      { x: cx - w / 2, y: cy - r - h, a: 'middle' }, { x: cx - w / 2, y: cy + r, a: 'middle' },
      { x: cx + r * 0.7, y: cy - r * 0.7 - h, a: 'start' }, { x: cx + r * 0.7, y: cy + r * 0.7, a: 'start' },
      { x: cx - r * 0.7 - w, y: cy - r * 0.7 - h, a: 'end' }, { x: cx - r * 0.7 - w, y: cy + r * 0.7, a: 'end' },
    ];
    const fits = (t) => t.x >= P.l + 2 && t.x + w <= W - P.r - 2 && t.y >= P.t && t.y + h <= H - P.b && !hit({ ...t, w, h }, k);
    const spot = tries.find(fits);
    if (!spot && k !== sel) continue;
    const at = spot || tries[0];
    boxes.push({ x: at.x, y: at.y, w, h });
    labels.set(k, { x: at.a === 'start' ? at.x : at.a === 'end' ? at.x + w : at.x + w / 2, y: at.y + 12, a: at.a });
  }

  const zones = { gem: [P.l, P.t, mx - P.l, my - P.t], star: [mx, P.t, plotR - mx, my - P.t], rethink: [P.l, my, mx - P.l, H - P.b - my], thin: [mx, my, plotR - mx, H - P.b - my] };
  /* Ticks: at least 44 px apart across, about five up. */
  const xTicks = [];
  for (const n of X_NICE) if (inX(n) && (!xTicks.length || x(n) - x(xTicks[xTicks.length - 1]) >= 44)) xTicks.push(n);
  const step = Y_STEPS.find((st) => (cHi - cLo) / st <= 7) || 10;
  const yTicks = [];
  for (let n = Math.ceil(cLo / step) * step; n <= cHi + 1e-9; n += step) yTicks.push(Math.round(n * 100) / 100);
  const yFmt = (n) => (step < 1 ? `$${n.toFixed(2)}` : `$${n}`);

  const tag = hov && dishes.find((m) => m.key === hov);
  const tagBox = tag ? (() => {
    const l1 = tag.name, l2 = `${cents(tag.price)} · earns ${cents(tag.cm)} · ${tag.units}/wk`;
    const w = Math.max(l1.length * 7.4, l2.length * 6.4) + 20, h = 44;
    const cx = x(tag.units), cy = y(tag.cm), r = rad(tag);
    const tx = Math.min(Math.max(P.l, cx - w / 2), W - P.r - w);
    const tyy = cy - r - h - 8 >= P.t ? cy - r - h - 8 : cy + r + 8;
    return { l1, l2, w, h, x: r1(tx), y: r1(tyy) };
  })() : null;

  const zoneText = (k, zx, zy, zw, zh) => {
    const left = k === 'gem' || k === 'rethink', top = k === 'gem' || k === 'star';
    const tx = left ? zx + 8 : zx + zw - 8, anchor = left ? 'start' : 'end';
    const y1 = top ? zy + 17 : zy + zh - 22, y2 = y1 + 15;
    return (
      <g key={`zl-${k}`} aria-hidden="true">
        <text className={s.zoneLbl} x={r1(tx)} y={r1(y1)} textAnchor={anchor}>{CORNERS[k].short}</text>
        <text className={s.zoneSub} x={r1(tx)} y={r1(y2)} textAnchor={anchor}>{CORNERS[k].label}</text>
      </g>
    );
  };

  return (
    <svg className={s.map} viewBox={`0 0 ${W} ${H}`} role="group" aria-label={only ? `${CORNERS[only].short}: ${CORNERS[only].label}. Each dish is a button.` : 'Every dish by how many plates it sells a week and what each plate earns. Each dish is a button.'} onMouseLeave={() => setHov(null)}>
      {only ? (
        <>
          <rect className={`${s.zone} ${s[`zone_${only}`]}`} x={P.l} y={P.t} width={plotR - P.l} height={H - P.b - P.t} />
          <g aria-hidden="true">
            {/* The title sits away from the average-plate line: top corners have it at the bottom, bottom corners at the top. */}
            <text className={s.zoneLbl} x={P.l + 10} y={only === 'gem' || only === 'star' ? P.t + 18 : H - P.b - 26}>{CORNERS[only].short}</text>
            <text className={s.zoneSub} x={P.l + 10} y={only === 'gem' || only === 'star' ? P.t + 33 : H - P.b - 11}>{CORNERS[only].label} · zoomed in</text>
          </g>
        </>
      ) : <>
        {CORNER_ORDER.map((k) => { const [zx, zy, zw, zh] = zones[k]; return <rect key={k} className={`${s.zone} ${s[`zone_${k}`]}`} x={zx} y={zy} width={Math.max(0, zw)} height={Math.max(0, zh)} />; })}
        {CORNER_ORDER.map((k) => zoneText(k, ...zones[k]))}
      </>}
      {yTicks.map((n) => <g key={`y${n}`}><line className={s.grid} x1={P.l} x2={plotR} y1={y(n)} y2={y(n)} /><text className={s.axis} x={P.l - 8} y={y(n) + 4} textAnchor="end">{yFmt(n)}</text></g>)}
      {xTicks.map((n) => <g key={`x${n}`}><line className={s.grid} x1={x(n)} x2={x(n)} y1={P.t} y2={H - P.b} /><text className={s.axis} x={x(n)} y={H - P.b + 16} textAnchor="middle">{n}</text></g>)}
      <text className={s.axisLbl} x={plotR} y={H - 4} textAnchor="end">More plates sold a week →</text>
      <text className={s.axisLbl} x={4} y={H - 4} textAnchor="start">↑ More money per plate</text>

      {/* The corners' dividers, and the band from Now (your average plate) up to the Target. */}
      {!only && <>
        <line className={s.avgLine} x1={mx} x2={mx} y1={P.t} y2={H - P.b} />
        {ty != null && ty < my && <rect className={s.band} x={P.l} y={ty} width={plotR - P.l} height={Math.max(3, my - ty)} />}
        <line className={s.nowLine} x1={P.l} x2={plotR + 6} y1={my} y2={my} />
        <text className={s.nowLbl} x={plotR + 18} y={r1(nowY)}>Now {cents(v.cmWeighted)}</text>
        {ty != null && <>
          <line className={s.targetLine} x1={P.l} x2={plotR + 6} y1={ty} y2={ty} />
          <text className={s.targetLbl} x={plotR + 18} y={r1(tgtY)}>Target {cents(v.target.cm)}</text>
        </>}
      </>}
      {only && inY(v.cmWeighted) && <>
        <line className={s.nowLine} x1={P.l} x2={plotR} y1={my} y2={my} />
        <text className={s.nowLbl} x={plotR - 4} y={my - 5} textAnchor="end">{avgTxt}</text>
      </>}

      <defs><marker id="cv-menu-call" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" className={s.callHeadMark} /></marker></defs>

      {dishes.map((m) => {
        const on = sel === m.key;
        const cx = x(m.units), cy = y(m.cm), r = rad(m);
        return (
          <g key={m.key} className={s.dot} onClick={() => onSel(m.key)} tabIndex={0} role="button" aria-pressed={on}
            aria-label={`${m.name}: ${cents(m.price)}, earns ${cents(m.cm)} a plate, ${m.units} plates a week${ready.has(m.key) ? ', price change ready' : ''}`}
            onMouseEnter={() => setHov(m.key)} onFocus={() => setHov(m.key)} onBlur={() => setHov(null)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSel(m.key); } }}>
            {ready.has(m.key) && <circle className={s.readyRing} cx={cx} cy={cy} r={r + 3.5} />}
            <circle cx={cx} cy={cy} r={on ? r + 2 : r} className={on ? s.dotOn : s[`dot_${m.corner}`]} strokeDasharray={m.e == null && !on ? '2 2' : undefined} />
          </g>
        );
      })}

      {call && (
        <g aria-hidden="true">
          <line className={s.callLine} x1={x(call.from.units)} y1={y(call.from.cm)} x2={x(call.to.units)} y2={y(call.to.cm)} markerEnd="url(#cv-menu-call)" />
          <circle className={s.callDot} cx={x(call.to.units)} cy={y(call.to.cm)} r={6} />
        </g>
      )}

      {[...labels].filter(([k]) => k !== hov).map(([k, l]) => {
        const m = dishes.find((d) => d.key === k);
        return (
          <g key={`l-${k}`} aria-hidden="true">
            <text className={k === sel ? s.dotLblOn : s.dotLbl} x={r1(l.x)} y={r1(l.y)} textAnchor={l.a}>{m.name}</text>
          </g>
        );
      })}

      {tagBox && (
        <g aria-hidden="true" className={s.tag} pointerEvents="none">
          <rect x={tagBox.x} y={tagBox.y} width={r1(tagBox.w)} height={tagBox.h} rx={8} />
          <text className={s.tagName} x={tagBox.x + 10} y={tagBox.y + 18}>{tagBox.l1}</text>
          <text className={s.tagFacts} x={tagBox.x + 10} y={tagBox.y + 35}>{tagBox.l2}</text>
        </g>
      )}
    </svg>
  );
}

/** How to read the map, drawn with the map's own marks. */
function ReadGuide({ v }) {
  return (
    <ul className={s.readGuide} aria-label="How to read the Plate Map">
      <li className={s.mapOnly}><Icon name="ArrowUp" size={16} /><span><b>Higher</b> earns more per plate</span></li>
      <li className={s.mapOnly}><Icon name="ArrowRight" size={16} /><span><b>Further right</b> sells more plates</span></li>
      <li className={s.mapOnly}><i className={s.lgSize} /><span><b>Bigger dot</b> keeps more money a week</span></li>
      {v.calls.length > 0 && <li><i className={s.lgRing} /><span><b>Green ring</b> a better price is ready</span></li>}
    </ul>
  );
}

/** Now to Target, as two numbers you can't miss. */
function PlateGain({ v }) {
  if (!v.target) return null;
  const lift = v.target.cm - v.cmWeighted;
  const week = v.calls.reduce((t, c) => t + c.value, 0);
  return (
    <div className={s.plateGain} aria-label="Your average plate, now and after the ready price changes">
      <span className={s.pgLbl}>Your average plate</span>
      <span className={s.pgNow}><small>Now</small><b>{cents(v.cmWeighted)}</b></span>
      <Icon name="ArrowRight" size={20} className={s.pgArrow} />
      <span className={s.pgTarget}><small>Target</small><b>{cents(v.target.cm)}</b></span>
      <span className={s.pgLift}><b>+{cents(lift)}</b> a plate · <b>{money(week, { sign: true })}</b> a week from {v.calls.length === 1 ? 'one price change' : `${v.calls.length} price changes`} <Claim k="mod" /></span>
    </div>
  );
}

/** The four corners as one slim row that doubles as a zoom. */
function CornerKey({ v, only, setOnly }) {
  return (
    <div className={s.cornerKey} role="group" aria-label="Zoom into one corner">
      {CORNER_ORDER.map((k) => {
        const c = CORNERS[k];
        const on = only === k;
        return (
          <button key={k} type="button" aria-pressed={on} title={`${c.label}. ${c.tip}`} className={`${s.cornerPill} ${on ? s.cornerPillOn : ''}`} onClick={() => setOnly(on ? null : k)}>
            <i className={s[`sw_${k}`]} /><b>{c.short}</b><span className={s.cornerN}>{v.corners[k] || 0}</span>
          </button>
        );
      })}
      {only
        ? <span className={s.cornerHint}><b>{CORNERS[only].tip}</b> <button type="button" className={s.textBtn} onClick={() => setOnly(null)}>Show every dish</button></span>
        : <span className={s.cornerHint}>Tap a corner to zoom in. Point at or tap a dot for its name.</span>}
    </div>
  );
}

/** Phone: the same four corners as short lists, busiest first. Tap a dish to see it. */
function CornerLists({ v, sel, onSel }) {
  const [openK, setOpenK] = React.useState(null);
  return (
    <div className={s.cornerLists}>
      {CORNER_ORDER.map((k) => {
        const c = CORNERS[k];
        const list = v.list.filter((m) => !m.balancing && m.corner === k).sort((a, b) => b.cm * b.units - a.cm * a.units);
        const all = openK === k;
        const shown = all ? list : list.slice(0, 4);
        return (
          <section key={k} className={s.cornerList} aria-label={c.short}>
            <div className={s.cornerListHead}><i className={s[`sw_${k}`]} /><b>{c.short}</b><span className={s.cornerN}>{list.length}</span></div>
            <span className={s.cornerListTip}>{c.label}. {c.tip}</span>
            <ul>
              {shown.map((m) => (
                <li key={m.key}>
                  <button type="button" aria-pressed={sel === m.key} className={`${s.cornerRow} ${sel === m.key ? s.cornerRowOn : ''}`} onClick={() => { onSel(m.key); requestAnimationFrame(() => { const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches; document.getElementById("menu-dish-card")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" }); }); }}>
                    <span className={s.cornerRowName}>{m.name}{v.calls.some((x) => x.key === m.key) && <i className={s.readyDot} aria-label="price change ready" />}</span>
                    <b className={m.cm >= v.cmWeighted ? s.green : undefined}>{cents(m.cm)}</b>
                    <span className={s.cornerRowN}>{m.units}/wk</span>
                  </button>
                </li>
              ))}
            </ul>
            {list.length > 4 && <button type="button" className={s.textBtn} onClick={() => setOpenK(all ? null : k)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>}
          </section>
        );
      })}
    </div>
  );
}

/* ================================================================ fix a plate cost, here */
function CostFix({ dish, unlocks, compact }) {
  const cv = useCv();
  const eng = useEngine();
  /* What was typed when a colleague's list went in first is still here to redo, even when their rows redraw this field. */
  const [val, setVal] = React.useState(() => plateDraft.read(CV_D.id, dish, eng) ?? String(dish.cost.toFixed(2)));
  const [ask, setAsk] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState(null);
  const cost = Number(String(val).replace(/[$,\s]/g, ''));
  /* A colleague's list went in first: the row says what is saved now, beside what was typed here. */
  const refused = !!eng.saveErrors?.[`${CV_D.id}/${fixSlot(dish)}`];
  const save = async (confirmed = false) => {
    setErr(null);
    const prior = eng.inputs?.[CV_D.id]?.recipes;
    const opts = prior?.opts;
    const room = CV_DS.rooms[CV_D.id];
    const res = checkRows('recipes', plateCostRows(prior?.rows, dish, cost), room, opts);
    if (!res.ok) { setErr(res.error); return; }
    const a = analyze({ base: eng.base, inputs: eng.inputs, roomId: CV_D.id, kind: 'recipes', rows: res.rows, opts, windows: eng.windows, issues: res.issues });
    if (a.confirm.length && !confirmed) { setAsk(a.confirm); return; }
    const summary = `${dish.name} plate cost: ${cents(dish.cost)} → ${cents(cost)}`;
    setBusy(true);
    try {
      if (eng.mode === 'server') {
        /* With the version of the list on screen and a key for this save. A colleague saved first: their rows show,
           nothing is merged, and the figure typed here stays to send again (SaveState below says so). */
        plateDraft.keep(CV_D.id, dish, val);
        const r = await saveList({ roomId: CV_D.id, kind: 'recipes', rows: res.rows, opts, summary, confirm: confirmed, slot: fixSlot(dish) });
        // A colleague's save first is said once, beside the field (SaveState), never also as a toast.
        if (!r.ok) { if (!r.conflict) cv.toast(`Not saved: ${r.error}`); return; }
        plateDraft.drop(CV_D.id, dish);
      } else {
        engine.commit('recipes', CV_D.id, a.rows, summary, opts);
      }
      cv.toast(`${summary}. Saved for ${CV_ROOM.short}; every margin here is recomputed.`);
    } catch (e) {
      setErr(e.message);
    } finally { setBusy(false); setAsk(null); }
  };
  return (
    <div className={compact ? s.fixRowCompact : s.fixRow}>
      <div className={s.fixDish}>
        <b>{dish.name}</b>
        <span>{refused ? `Saved now: ${cents(dish.cost)}` : dish.costEstimated ? 'Plate cost is a guess' : 'Plate cost needs a check'} · sells for {cents(dish.price)}</span>
      </div>
      <label className={s.fixField}>
        <span className="sr-only">Plate cost for {dish.name}</span>
        <span aria-hidden="true">$</span>
        <input inputMode="decimal" value={val} onChange={(e) => { setVal(e.target.value); setAsk(null); }} aria-invalid={!!err} />
      </label>
      {ask ? (
        <Button variant="secondary" size="sm" icon="Check" disabled={busy} onClick={() => save(true)}>Yes, save</Button>
      ) : (
        <Button variant="secondary" size="sm" icon="Check" disabled={busy || !(cost > 0)} onClick={() => save(false)}>{unlocks ? `Save, unlock ${money(unlocks)}/wk` : 'Save'}</Button>
      )}
      {ask && <p className={s.fixNote}>{ask.join(' ')}</p>}
      {err && <p className={s.fixErr} role="alert"><Icon name="TriangleAlert" size={14} />{err}</p>}
      {refused && <div className={s.fixSay}><SaveState k={fixSlot(dish)} what="the plate cost" /></div>}
    </div>
  );
}

/* ================================================================ the road to the target */
/* One bar from nothing to the target: approved, this round (Coversight's
 * call), later rounds, and what checking a plate cost would add. Now is what
 * a test has proven. Below it, this round's changes as bars; tap one to look
 * at it above. Every figure is v.road, the same changes the headline adds up. */
function PriceRoad({ v, sel, setSel }) {
  const r = v.road;
  const full = r.target + r.waiting;
  if (!(full > 0)) return null;
  const w = (n) => `${Math.max(0, (n / full) * 100)}%`;
  const at = (n) => `${Math.min(100, Math.max(0, (n / full) * 100))}%`;
  const round = v.moves.filter((m) => m.ready);
  const maxV = Math.max(...round.map((m) => m.value), 1);
  const pick = (m) => {
    setSel({ move: m.id, dish: m.item || sel.dish, price: m.to ?? sel.price });
    requestAnimationFrame(() => { const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; document.querySelector('section[aria-label="Recommended change"]')?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }); });
  };
  return (
    <section className={s.card} aria-label="Where your changes are headed">
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}><Icon name="Target" size={17} />Where your changes are headed</h2>
        <span className={s.cardSub}>Money a week. <b>{v.progress.done} of {v.progress.of}</b> changes this round made.</span>
      </div>
      <div className={s.roadMarks} aria-hidden="true">
        <span style={{ left: at(r.now) }} className={s.rmNow}><small>Now, proven</small><b>{money(r.now)}</b></span>
        <span style={{ left: at(r.call) }} className={s.rmCall}><small>Coversight’s call</small><b>{money(r.call, { sign: true })}</b></span>
        <span style={{ left: at(r.target) }} className={s.rmTarget}><small>Target</small><b>{money(r.target, { sign: true })}</b></span>
      </div>
      <div className={s.road} role="img" aria-label={`Now ${money(r.now)} a week proven. Coversight's call, this round: ${money(r.call)} a week. Target, every ready change: ${money(r.target)} a week. Checking plate costs adds ${money(r.waiting)}. Modeled until tested.`}>
        {r.done > 0 && <i className={s.rdDone} style={{ width: w(r.done) }} />}
        {r.round > 0 && <i className={s.rdRound} style={{ width: w(r.round) }} />}
        {r.later > 0 && <i className={s.rdLater} style={{ width: w(r.later) }} />}
        {r.waiting > 0 && <i className={s.rdWait} style={{ width: w(r.waiting) }} />}
        <em className={s.rdTick} style={{ left: at(r.call) }} />
        <em className={s.rdTick} style={{ left: at(r.target) }} />
      </div>
      <div className={s.legend}>
        {r.done > 0 && <span><i className={s.lgDone} />Approved {money(r.done)}</span>}
        <span><i className={s.lgRound} />This round {money(r.round)}</span>
        {r.later > 0 && <span><i className={s.lgLater} />Later rounds {money(r.later)}</span>}
        {r.waiting > 0 && <span><i className={s.lgWait} />Needs a plate cost {money(r.waiting)}</span>}
        <Claim k={r.claim} />
      </div>
      {round.length > 0 && (
        <ul className={s.roadRows} aria-label="This round">
          {round.map((m) => {
            const name = m.item ? CV_MENU.find((d) => d.key === m.item)?.name || m.title : m.title;
            const on = sel.move === m.id;
            return (
              <li key={m.id}>
                <button type="button" aria-pressed={on} className={`${s.roadRow} ${on ? s.roadRowOn : ''} ${m.done ? s.roadRowDone : ''}`} onClick={() => pick(m)}>
                  <span className={s.rrName}>{m.done && <Icon name="CircleCheck" size={15} />}{name}</span>
                  <span className={s.rrPrice}>{m.kind === 'price' ? <><s>{cents(m.from)}</s> → <b>{cents(m.to)}</b></> : 'Menu test'}</span>
                  <span className={s.rrBar} aria-hidden="true"><i style={{ width: `${(m.value / maxV) * 100}%` }} /></span>
                  <b className={s.rrVal}>{money(m.value, { sign: true })}</b>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ================================================================ the recommended change */
/* One change at a time: the dish, the price, the money, one button. The
 * numbers behind it (sales, plates, the Menu Maker's reason) sit behind "Why". */
function Tester({ v, sel, setSel, onAll }) {
  const cv = useCv();
  const eng = useEngine();
  const [why, setWhy] = React.useState(false);
  const move = v.moves.find((m) => m.id === sel.move) || null;
  const item = CV_MENU.find((m) => m.key === sel.dish) || CV_MENU[0];
  const price = sel.price;
  const r = item.balancing ? null : predict(v.lab, item, price);
  const L = v.lab.dishes[item.key];
  const recommended = move && move.kind === 'price' && price === move.to;
  const changed = price !== item.price;
  const fence = v.fence / 100;
  const step = (d) => { const st = item.price < 10 ? 0.25 : 0.5; setSel({ ...sel, price: Math.max(+(item.price * (1 - fence)).toFixed(2), Math.min(+(item.price * (1 + fence)).toFixed(2), Math.round((price + d * st) / st) * st)) }); };
  const over = Math.abs(price / item.price - 1) > fence + 1e-9;
  const wide = L?.se != null && L.e && L.se / Math.abs(L.e) > 0.4;
  const id = `price:${item.key}:${price}`;
  const done = eng.tasks?.some((t) => t.roomId === CV_D.id && t.approvalId.startsWith(`price:${item.key}:`) && t.status !== 'cancelled');
  const needsCost = item.costEstimated || (move && move.needsCost && move.item === item.key);
  // A price is approved on current sales: not while Toast has stopped coming in, the numbers are loading, or the last refresh failed.
  const hold = useHold(feedHold(['Toast']));
  const unlock = v.waiting.find((m) => m.item === item.key);
  const plates = r ? Math.round(r.lost) : 0;
  const say = changed && r ? explain(v.lab, item, r) : null;
  const nav = <MoveNav v={v} sel={sel} setSel={setSel} onAll={onAll} />;

  /* A change that isn't a price: a placement test, added to the plan as a task. */
  if (move && move.kind !== 'price') {
    const mid = move.taskId;
    // Already added under any of the finding's ids (the meeting's, This Week's or Lever Check's): menuView reads them all.
    const added = move.done || eng.tasks?.some((t) => t.roomId === CV_D.id && t.approvalId === mid && t.status !== 'cancelled');
    return (
      <section className={s.action} aria-label="Recommended change">
        {nav}
        <h2 className={s.dishName}>{move.title}</h2>
        <p className={s.actionWhy}>{move.why}</p>
        <Gain value={move.value} lo={move.lo} hi={move.hi} claim={move.claim} />
        <div className={s.ctaRow}>
          {added ? <span className={s.doneMark}><Icon name="CircleCheck" size={18} />On your plan. The steps are on Today.</span>
            : <Button icon="Check" className={s.cta} onClick={() => { void engine.createTask(mid, { title: move.title, system: 'Menu', diff: [['Menu', 'As now', move.title]] }); cv.toast(`${move.title}: added to your plan. The steps are on Today.`); }}>Add to my plan</Button>}
        </div>
      </section>
    );
  }

  return (
    <section className={s.action} aria-label="Recommended change">
      {nav}
      <div className={s.dishRow}>
        <h2 className={s.dishName}>{item.name}</h2>
        {r && (
          <div className={s.stepper}>
            <button type="button" className={s.stepBtn} onClick={() => step(-1)} aria-label="A step lower"><Icon name="Minus" size={18} keep /></button>
            <span className={s.priceWas}>{cents(item.price)}</span>
            <Icon name="ArrowRight" size={18} className={s.priceArrow} />
            <output className={s.priceOut} aria-live="polite" aria-label="New price">{cents(price)}</output>
            <button type="button" className={s.stepBtn} onClick={() => step(1)} aria-label="A step higher"><Icon name="Plus" size={18} keep /></button>
          </div>
        )}
      </div>
      {r && (recommended ? <span className={s.recTag}><Icon name="Target" size={14} />Best price for this dish</span>
        : move?.kind === 'price' && move.item === item.key ? <button type="button" className={s.textBtn} onClick={() => setSel({ ...sel, price: move.to })}>Back to the best price ({cents(move.to)})</button> : null)}

      {!r ? (
        <p className={s.note}><Icon name="Ban" size={16} />{item.balancing ? 'This line rolls up sides and add-ons, so it has no single price to test.' : `We don’t have enough weeks on the ${item.name.toLowerCase()} yet. Change it on judgment, and we’ll measure what happens.`}</p>
      ) : changed ? (
        <>
          <Gain value={r.kept} lo={r.bad} hi={r.good} claim={item.costEstimated ? 'est' : 'mod'} />
          <p className={s.volRisk}><Icon name="Users" size={16} />{plates > 0 ? <>About <b>{plates} fewer {plates === 1 ? 'plate' : 'plates'}</b> a week, of {item.units}</> : plates < 0 ? <>About <b>{-plates} more plates</b> a week, of {item.units}</> : <>Plates sold should hold at about {item.units} a week</>}</p>
        </>
      ) : (
        <p className={s.note}><Icon name="Info" size={16} />Tap + or − to try a new price.</p>
      )}
      {over && <p className={s.note}><Icon name="Fence" size={16} />That’s past your {v.fence}% limit for one price change. Pick a smaller step.</p>}
      {r && changed && r.bad < 0 && r.kept > 0 && <p className={s.note}><Icon name="TriangleAlert" size={16} />A bad week could lose money. A test settles it before anything counts.</p>}

      {needsCost ? (
        <div className={s.unlock}>
          <p className={s.unlockHead}><Icon name="Lock" size={16} />Check the plate cost first{unlock ? <>, then this change is ready</> : null}.</p>
          <CostFix dish={item} unlocks={unlock?.value} compact />
        </div>
      ) : (
        <div className={s.ctaRow}>
          {done ? <>
            <span className={s.doneMark}><Icon name="CircleCheck" size={18} />Approved. The steps are on Today.</span>
            {v.pick && <Button variant="secondary" iconRight="ArrowRight" onClick={() => setSel({ move: v.pick.id, dish: v.pick.item || sel.dish, price: v.pick.to ?? sel.price })}>Next change</Button>}
          </>
            : <Button icon="Check" className={s.cta} disabled={!changed || over || !r || r.kept <= 0 || !!hold} onClick={() => cv.approve(id)}>Review this change</Button>}
          {r && changed && <button type="button" className={s.whyBtn} aria-expanded={why} onClick={() => setWhy(!why)}>Why this price?<Icon name={why ? 'ChevronUp' : 'ChevronDown'} size={16} /></button>}
        </div>
      )}
      {!needsCost && !done && changed && <Held reason={hold} />}

      {why && r && changed && (
        <div className={s.why}>
          {say && <p className={s.maker}><span className={s.makerTag}><Icon name="MessageSquare" size={14} />Menu Maker</span>{say}</p>}
          <div className={s.whyGrid}>
            <span><small>Sales</small><b>{money(r.sales, { sign: true })}</b><small>a week</small></span>
            <span><small>Plates</small><b>{plates > 0 ? `−${plates}` : plates < 0 ? `+${-plates}` : '±0'}</b><small>of {item.units} a week</small></span>
            <span><small>Food share</small><b className={item.cost / item.price > 0.4 ? s.warnTxt : undefined}>{pct(item.cost / price)}</b><small>was {pct(item.cost / item.price)}</small></span>
            {r.kept > 0 && !done && <span><small>Waiting {WAIT_WEEKS} weeks</small><b className={s.green}>{money(Math.round(r.kept) * WAIT_WEEKS)}</b><small>left on the table</small></span>}
          </div>
          {wide && <p className={s.note}><Icon name="TriangleAlert" size={16} />Guests’ reaction to this dish is loosely measured, so expect a wide result and a longer test.</p>}
          <p className={s.cardSub}>Tested for 6 weeks before anything counts.</p>
        </div>
      )}
    </section>
  );
}

/** The money, as one big number and a bar from a bad week to a good week. */
function Gain({ value, lo, hi, claim }) {
  const up = value >= 0;
  const ok = Number.isFinite(lo) && Number.isFinite(hi) && hi > lo;
  const at = ok ? Math.min(1, Math.max(0, (value - lo) / (hi - lo))) : 0.5;
  return (
    <div className={s.gain}>
      <div className={s.gainMain}>
        <span className={up ? s.gainBig : s.lossBig}>{money(value, { sign: true })}</span>
        <span className={s.gainUnit}>a week, most likely</span>
        <Claim k={claim} />
      </div>
      {ok && (
        <div className={s.range} title="8 in 10 weeks land between these. Potential until a test proves it.">
          <span className={`${s.rangeBar} ${lo < 0 ? s.rangeRisk : ''}`}><i style={{ left: `${at * 100}%` }} /></span>
          <span className={s.rangeEnds}>
            <span className={lo >= 0 ? s.caseGood : s.caseBad}>Bad week <b>{money(lo, { sign: true })}</b></span>
            <span className={s.caseGood}>Good week <b>{money(hi, { sign: true })}</b></span>
          </span>
        </div>
      )}
    </div>
  );
}

/** "Change 2 of 5" with back and next, instead of a row of chips. */
function MoveNav({ v, sel, setSel, onAll }) {
  const list = [...v.moves].sort((a, b) => Number(b.ready) - Number(a.ready));
  if (!list.length) return <span className={s.over}><Icon name="Tag" size={14} />Try a price on any dish</span>;
  const i = list.findIndex((m) => m.id === sel.move);
  const go = (k) => {
    const m = list[(k + list.length) % list.length];
    const dish = m.item ? CV_MENU.find((d) => d.key === m.item) : null;
    setSel({ move: m.id, dish: m.item || sel.dish, price: m.to ?? (dish?.price ?? sel.price) });
  };
  return (
    <div className={s.nav}>
      <span className={s.over}>{i >= 0 ? (list[i].ready ? `Change ${i + 1} of ${list.filter((x) => x.ready).length}` : 'Waiting on a plate cost') : 'Your own price'}</span>
      <span className={s.navBtns}>
        {i < 0 ? <button type="button" className={s.textBtn} onClick={() => go(0)}>Back to our picks</button> : <>
          <button type="button" className={s.navBtn} onClick={() => go(i - 1)} aria-label="Previous change"><Icon name="ChevronLeft" size={18} keep /></button>
          <button type="button" className={s.navBtn} onClick={() => go(i + 1)} aria-label="Next change"><Icon name="ChevronRight" size={18} keep /></button>
        </>}
        <button type="button" className={s.textBtn} onClick={onAll}>See all</button>
      </span>
    </div>
  );
}
/* ================================================================ the first screen */
/* Answers "how is my menu doing" (three numbers, the week and how fresh the
 * data is) and "what should I change next" (one step you can take now). */
const FRESH_FEEDS = ['Toast', 'Recipe costs', 'Invoices'];

function Freshness() {
  const feeds = FRESH_FEEDS.map((n) => (CV_D.feeds || []).find((f) => f.name === n)).filter(Boolean);
  if (!feeds.length) return null;
  /* Feeds that are fine share one line (their times are behind it, on hover); a feed that needs attention keeps its age. */
  const ok = feeds.filter((f) => f.state === 'healthy');
  const late = feeds.filter((f) => f.state !== 'healthy' && f.state !== 'off');
  /* A feed the room has never sent is not late: it is named once, quietly, so the owner knows it isn't checked. */
  const off = feeds.filter((f) => f.state === 'off');
  const names = (list) => list.map((f) => f.name).join(list.length === 2 ? ' and ' : ', ');
  const heldOnCost = (CV_D.candidates || []).filter((c) => c.lever === 'Menu' && c.needs === 'recipes' && c.blocked && c.item)
    .map((c) => (CV_D.menu?.menu || []).find((m) => m.key === c.item)?.name).filter(Boolean);
  return (
    <ul className={s.fresh} aria-label="How fresh the data is">
      {ok.length > 0 && (
        <li className={s.freshOk} title={ok.map((f) => `${f.name}: ${f.last}`).join(' · ')}>
          <Icon name="CircleCheck" size={14} />
          <b>{names(ok)}</b> up to date
        </li>
      )}
      {off.length > 0 && <li className={s.freshOff}><b>{names(off)}</b> not added yet</li>}
      {late.map((f) => (
        <li key={f.name} className={s.freshWarn}>
          <Icon name="Clock" size={14} />
          <b>{f.name}</b> {f.last}{f.state === 'stale' ? ', needs updating' : ''}
          {/* Why only some dishes wait (teardown P1-12): a dish waits when its own finding rests on recipe costs; the others' prices still stand on current invoices. */}
          {f.name === 'Recipe costs' && f.state === 'stale' && heldOnCost.length > 0 && <span>. {heldOnCost.join(', ')} {heldOnCost.length === 1 ? 'waits' : 'wait'} for it: {heldOnCost.length === 1 ? 'its' : 'their'} ingredient prices moved on the latest invoices. The other dishes’ ingredients haven’t moved, so their costs still hold.</span>}
        </li>
      ))}
    </ul>
  );
}

function MenuNumbers({ v }) {
  const c = v.contribution;
  const open = v.progress.of - v.progress.done;
  /* Nothing to suggest because no dish has sold at more than one price yet: say so, never "nothing to change". */
  const noHistory = Object.values(v.lab?.dishes || {}).every((x) => x.e == null);
  return (
    <div className={s.kpis}>
      <div className={s.kpi}>
        <span className={s.kpiLbl}>Your dishes earned after food</span>
        <span className={s.kpiBig}>{money(c.week)}<small> a week</small></span>
        <span className={s.kpiSub} title={`${c.plates.toLocaleString('en-US')} plates`}>{cents(c.perPlate)} a plate</span>
        {c.books != null && Math.round(c.books) !== Math.round(c.week) && <span className={s.kpiSub}>At menu prices. Your books show {money(c.books)}: sales less food, after comps, discounts and waste.</span>}
      </div>
      <div className={s.kpi}>
        <span className={s.kpiLbl}>Food cost</span>
        <span className={s.kpiBig}>{v.food ? pct(v.food.now, 1) : '—'}</span>
        {v.food && (pct(v.food.now, 1) === pct(v.food.then, 1)
          ? <span className={s.kpiSub}>Same as {v.food.vs.toLowerCase()}</span>
          : <span className={v.food.now < v.food.then ? s.kpiGood : v.food.status === 'good' ? s.kpiSub : s.kpiWarn}>
            <Icon name={v.food.now < v.food.then ? 'TrendingDown' : 'TrendingUp'} size={15} />{v.food.now < v.food.then ? 'Lower' : 'Higher'} than {v.food.vs.toLowerCase()}
          </span>)}
      </div>
      <div className={s.kpi}>
        <span className={s.kpiLbl}>Changes ready for review</span>
        <span className={s.kpiBig}>{open}</span>
        {v.openSum > 0 ? <span className={s.kpiGood}>{money(v.openSum, { sign: true })} a week <Claim k="mod" /></span>
          : <span className={s.kpiSub}>{v.progress.of ? 'All approved. The steps are on Today.' : noHistory ? 'Needs a few weeks of dish sales first' : 'No price is worth changing now'}</span>}
      </div>
    </div>
  );
}

/** The one step to take now: review the best price change, or confirm the plate cost that blocks it. */
function NextStep({ v, onWhy }) {
  const cv = useCv();
  const eng = useEngine();
  const [fixOpen, setFixOpen] = React.useState(false);
  const pick = v.pick;
  const item = pick?.item ? CV_MENU.find((m) => m.key === pick.item) : null;
  const waiting = v.waiting.find((m) => m.needsCost);
  const waitDish = waiting ? CV_MENU.find((m) => m.key === waiting.item) : null;
  const approved = pick && (pick.done || eng.tasks?.some((t) => t.roomId === CV_D.id && t.approvalId === pick.taskId && t.status !== 'cancelled'));
  const hold = useHold(feedHold(['Toast']));

  /* Nothing ready: the step is the plate cost that unlocks one. */
  if ((!pick || !item) && waitDish) {
    return (
      <section className={s.next} aria-label="Your next step">
        <h2 className={s.nextTitle}>Confirm the {waitDish.name.toLowerCase()} plate cost</h2>
        <p className={s.nextFacts}>Then <b>{cents(waiting.from)} → {cents(waiting.to)}</b> is ready · about <b className={s.green}>{money(waiting.value, { sign: true })}/week</b> <Claim k="mod" /></p>
        <CostFix dish={waitDish} unlocks={waiting.value} compact />
      </section>
    );
  }
  if (!pick) return null;
  if (pick.kind !== 'price' || !item) {
    return (
      <section className={s.next} aria-label="Your next step">
        <h2 className={s.nextTitle}>{pick.title}</h2>
        <p className={s.nextFacts}>About <b className={s.green}>{money(pick.value, { sign: true })}/week</b> <Claim k={pick.claim} /></p>
        <div className={s.ctaRow}><Button iconRight="ArrowRight" className={s.cta} onClick={() => onWhy(pick)}>Review this change</Button></div>
      </section>
    );
  }
  const plates = Math.round(pick.lost || 0);
  return (
    <section className={s.next} aria-label="Your next step">
      <h2 className={s.nextTitle}>Review the {item.name.toLowerCase()} price <span className={s.nextPrice}>{cents(pick.from)} <Icon name="ArrowRight" size={18} /> <b>{cents(pick.to)}</b></span></h2>
      <p className={s.nextFacts}>
        About <b className={s.green}>{money(pick.value, { sign: true })}/week</b> <Claim k={pick.claim} />
        <span aria-hidden="true"> · </span>
        {plates > 0 ? <>About <b>{plates} fewer {plates === 1 ? 'plate' : 'plates'}</b> sold a week</> : 'Plates sold should hold'}
        {/* A bad week that still earns sits behind "Why this price?"; one that could lose money stays in front. */}
        {pick.lo < 0 && <><span aria-hidden="true"> · </span>A bad week could lose <b>{money(-pick.lo)}</b></>}
      </p>
      <div className={s.ctaRow}>
        {approved ? <span className={s.doneMark}><Icon name="CircleCheck" size={18} />Approved. The steps are on Today.</span>
          : <Button icon="Check" className={s.cta} disabled={!!hold} onClick={() => cv.approve(pick.taskId)}>Review price change</Button>}
        <button type="button" className={s.whyBtn} onClick={() => onWhy(pick)}>Why this price?<Icon name="ArrowRight" size={16} /></button>
      </div>
      {!approved && <Held reason={hold} />}
      {!approved && <ListState name="tasks" what="which changes are already approved" lines={0} />}
      {waitDish && (
        <div className={s.nextAlso}>
          <button type="button" className={s.textBtn} aria-expanded={fixOpen} onClick={() => setFixOpen(!fixOpen)}>
            <Icon name="Lock" size={14} />Also: confirm the {waitDish.name.toLowerCase()} plate cost to unlock {money(waiting.value, { sign: true })}/week
          </button>
          {fixOpen && <CostFix dish={waitDish} unlocks={waiting.value} compact />}
        </div>
      )}
    </section>
  );
}

/* ================================================================ the page */
/* Four parts in the owner's order: Your dishes (matrix or list), Price
 * changes, History, Deals. One shows at a time. */
const TABS = [
  ['dishes', 'Your dishes', 'UtensilsCrossed'],
  ['prices', 'Price changes', 'Tag'],
  ['history', 'History', 'History'],
  ['deals', 'Deals', 'Gift'],
];
const VIEW_KEY = 'cv.menu.dishView';

function CvMenu() {
  const eng = useEngine();
  /* Real windows only for a real group, as Lever Check reads them: the sample signed in is still the sample, so its
     food cost compares with its matched weeks instead of showing a dash (needs "own" weeks). */
  const windows = eng.mode === 'server' && eng.org && !eng.org.sample ? eng.windows || [] : null;
  const fence = eng.actions?.[CV_D.id]?.fences?.f?.maxPrice ?? 8;
  const [labSet, setLabSet] = useSaved('menu.lab', { keepOrders: 0.9 });
  const keepOrders = labSet?.keepOrders ?? 0.9;
  const v = React.useMemo(() => menuView(CV_D, { tasks: eng.tasks || [], windows, matchedWeeks: CV_DS.matchedWeeks || [], fence, keepOrders }), [eng.tasks, windows, eng.version, fence, keepOrders]); // eslint-disable-line react-hooks/exhaustive-deps
  const moves = React.useMemo(() => supplierMoves(CV_D), [eng.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const first = v.pick || v.moves[0] || null;
  const fallback = v.best || CV_MENU[0];
  const [sel, setSel] = React.useState(() => (first
    ? { move: first.id, dish: first.item || fallback.key, price: first.to ?? (CV_MENU.find((m) => m.key === first.item)?.price ?? fallback.price + 1) }
    : { move: null, dish: fallback.key, price: fallback.price + (fallback.price < 24 ? 1 : 2) }));
  const [tab, setTab] = React.useState('dishes');
  const [open, setOpen] = React.useState(null);
  /* Try a price on a dish: its Price Lab move when it has one, else one step up. */
  const tryDish = (key) => {
    const m = v.moves.find((c) => c.item === key && c.kind === 'price') || v.all.find((c) => c.item === key && c.kind === 'price' && !c.done);
    const d = CV_MENU.find((x) => x.key === key);
    if (!d) return;
    setSel(m && v.moves.includes(m) ? { move: m.id, dish: key, price: m.to } : { move: null, dish: key, price: m?.to ?? d.price + (d.price < 24 ? 1 : 2) });
    setTab('prices');
  };
  const fixes = [...new Map([...v.waiting.filter((m) => m.needsCost).map((m) => CV_MENU.find((d) => d.key === m.item)).filter(Boolean), ...v.estimated].map((d) => [d.key, d])).values()];
  const firstWaiting = (key) => v.waiting.find((m) => m.item === key)?.value;
  /* A plate cost a colleague saved first, for a dish that no longer asks for one: its field would be gone with their
     rows, so it stays here, with what was typed, until the person saves it again or taps OK. */
  const refused = Object.values(eng.saveErrors || {}).filter((f) => f.room === CV_D.id).map((f) => CV_MENU.find((d) => fixSlot(d) === f.key)).filter((d) => d && !fixes.some((x) => x.key === d.key));
  /* The refused figure moves up here from its card, so bring it into view and hand it the focus: on a phone it would
     otherwise be redrawn above the fold with nothing on screen saying so. */
  const refusedRef = React.useRef(null);
  const refusedCount = refused.length;
  React.useEffect(() => {
    if (!refusedCount || !refusedRef.current) return;
    refusedRef.current.scrollIntoView?.({ block: 'center' });
    refusedRef.current.focus?.({ preventScroll: true });
  }, [refusedCount]);
  const changes = menuChanges(CV_D, { tasks: eng.tasks || [], windows: eng.windows || [] });
  const [deals] = useSaved('menu.deals', []);
  const liveDeals = (Array.isArray(deals) ? deals : []).filter((x) => x.status === 'live').length;
  const badge = { dishes: `${v.dishes}`, prices: v.progress.of ? `${v.progress.done}/${v.progress.of}` : null, history: changes.open ? `${changes.open} rolling out` : null, deals: liveDeals ? `${liveDeals} live` : null };
  const seeAll = () => setOpen('balanced');

  return (
    <div className={`cv-page wide ${s.page}`}>
      <header className={s.head} data-jump="The week">
        <h2 className={s.headline}>{v.headline}</h2>
        <span className={s.context}>{CV_ROOM.name} · last full week, {v.period}</span>
        <Freshness />
      </header>

      <PageParts page="menu">
      <PagePart id="numbers">
      <MenuNumbers v={v} />
      </PagePart>
      <PagePart id="call">
      {tab !== 'prices' && <NextStep v={v} onWhy={(m) => (m.item ? tryDish(m.item) : (setSel({ move: m.id, dish: sel.dish, price: sel.price }), setTab('prices')))} />}
      </PagePart>

      <PagePart id="dishes">
      <nav className={s.tabs} role="tablist" aria-label="Menu">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" id={`menu-tab-${k}`} aria-controls={`menu-panel-${k}`} aria-selected={tab === k} className={`${s.tab} ${tab === k ? s.tabOn : ''}`} onClick={() => setTab(k)}>
            {label}{badge[k] && <span className={s.tabBadge}>{badge[k]}</span>}
          </button>
        ))}
      </nav>

      {refused.length > 0 && (
        <section className={s.fixCard} aria-label="Plate cost not saved" ref={refusedRef} tabIndex={-1}>
          {refused.map((d) => <CostFix key={d.key} dish={d} compact />)}
        </section>
      )}

      <div role="tabpanel" id={`menu-panel-${tab}`} aria-labelledby={`menu-tab-${tab}`} className={s.panel}>
        {tab === 'dishes' && <Dishes v={v} moves={moves} onTry={tryDish} />}

        {tab === 'prices' && (
          <div className={s.stack}>
            <Tester key={`${sel.move}-${sel.dish}`} v={v} sel={sel} setSel={setSel} onAll={seeAll} />
            <PriceRoad v={v} sel={sel} setSel={setSel} />
            {fixes.length > 0 && (
              <section className={s.fixCard} aria-label="Fix plate costs">
                <div className={s.cardHead}>
                  <h2 className={s.cardTitle}><Icon name="Lock" size={17} />{v.waitingSum > 0 ? <>Unlock <span className={s.green}>{money(v.waitingSum)}/wk</span> more</> : 'Check these plate costs'}</h2>
                  <span className={s.cardSub}>Type what one plate costs you to make.</span>
                </div>
                {fixes.slice(0, 3).map((d) => <CostFix key={`${d.key}-${d.cost}`} dish={d} unlocks={firstWaiting(d.key)} />)}
                {fixes.length > 3 && <p className={s.cardSub}>{fixes.length - 3} more in Your dishes.</p>}
              </section>
            )}
            <TrackRecord t={v.track} />
            <section className={s.detail}>
              <div className={s.detailTabs} role="group" aria-label="More on prices">
                {[['balanced', 'Best price for every dish', 'Target'], ['how', 'How it works', 'Calculator']].map(([k, label, icon]) => (
                  <button key={k} type="button" aria-expanded={open === k} className={`${s.detailTab} ${open === k ? s.detailTabOn : ''}`} onClick={() => setOpen(open === k ? null : k)}>
                    <Icon name={icon} size={16} />{label}<Icon name={open === k ? 'ChevronUp' : 'ChevronDown'} size={15} />
                  </button>
                ))}
              </div>
              {open === 'balanced' && <Balanced v={v} keepOrders={keepOrders} setKeep={(k) => setLabSet({ keepOrders: k }, `Balanced menu keeps at least ${Math.round(k * 100)}% of each dish's orders`)} onTry={(m) => setSel({ move: v.moves.some((x) => x.id === m.id) ? m.id : null, dish: m.item, price: m.to })} />}
              {open === 'how' && <HowItWorks v={v} />}
            </section>
          </div>
        )}

        {tab === 'history' && (
          <div className={s.stack}>
            <Changes eng={eng} />
            <section className={s.card} aria-label="52 weeks of plates">
              <div className={s.cardHead}>
                <h2 className={s.cardTitle}><Icon name="ChartLine" size={17} />Every dish, 52 weeks</h2>
                <span className={s.cardSub}>Plates a week, so you can see what each change did.</span>
              </div>
              <DenseMenu />
            </section>
          </div>
        )}

        {tab === 'deals' && <DealsTab v={v} />}
      </div>
      </PagePart>
      </PageParts>
    </div>
  );
}

function HowItWorks({ v }) {
  return (
    <div className={`${s.detailBody} ${s.how}`}>
      <p><b>Earns per plate</b> is the price minus what the plate costs to make.</p>
      <p><b>How guests react to a price</b> is learned from your own weeks: what each dish sold at each price, with busy and quiet weeks taken out. A dish with little history leans on how your whole menu reacts, never on a made-up number.</p>
      <p><b>Switching:</b> some guests who skip a dish after a price rise order another one instead. We measure how often, and count it.</p>
      <p><b>Good week and bad week</b> are the edges of where 8 in 10 weeks land.</p>
      <p><b>Best prices</b> tries every price inside your {v.fence}% limit and keeps the one that leaves the most money, only when even a bad week doesn’t lose money and the dish keeps at least {Math.round(v.keepOrders * 100)}% of its orders. Changes go out five at a time.</p>
      <p><b>Potential</b> money is a model until a 6-week test proves it. Only the low end of a verified result is ever counted.</p>
      <p className={s.cardSub}>Unmarked numbers come from your own restaurant’s data{CV_D.room.fromToast ? `: Toast through ${CV_D.room.fromToast.end}` : ''}.</p>
    </div>
  );
}

/* ================================================================ 1. your dishes */
/** One dish with what Coversight knows about it: its corner, its price call and its supplier trend. */
function dishInfo(v, moves, m) {
  const call = v.all.find((c) => c.kind === 'price' && c.item === m.key) || null;
  const trend = costTrend(moves[m.key]);
  return { ...m, call: call ? { ...call, round: v.moves.some((x) => x.id === call.id) } : null, trend, week: m.cm * m.units };
}
const CALL = (c) => (!c ? { k: 'keep', label: 'Keep the price', icon: 'Check', cls: 'callKeep' }
  : c.done ? { k: 'done', label: 'Change approved', icon: 'CircleCheck', cls: 'callGood' }
  : !c.ready ? { k: 'cost', label: 'Needs its plate cost', icon: 'Lock', cls: 'callWarn' }
  : !c.round ? { k: 'next', label: `${cents(c.to)} next round`, icon: 'Clock', cls: 'callKeep' }
  : { k: 'ready', label: `${cents(c.to)} is ready`, icon: 'Target', cls: 'callGood' });

function Dishes({ v, moves, onTry }) {
  const [view, setViewRaw] = React.useState('list');
  React.useEffect(() => { try { if (localStorage.getItem(VIEW_KEY) === 'matrix') setViewRaw('matrix'); } catch { /* storage blocked: list */ } }, []);
  const setView = (k) => { setViewRaw(k); try { localStorage.setItem(VIEW_KEY, k); } catch { /* storage blocked */ } };
  const rows = React.useMemo(() => v.list.map((m) => dishInfo(v, moves, m)), [v, moves]);
  const [focus, setFocus] = React.useState(() => v.pick?.item || v.best?.key || rows[0]?.key);
  const [only, setOnlyRaw] = React.useState(null);
  const dish = rows.find((r) => r.key === focus) || rows[0];
  /* Zooming into a corner opens its busiest dish unless the one open is already there. */
  const setOnly = (k) => {
    setOnlyRaw(k);
    if (k && dish?.corner !== k) { const top = rows.filter((r) => !r.balancing && r.corner === k).sort((a, b) => b.week - a.week)[0]; if (top) setFocus(top.key); }
  };
  return (
    <div className={s.stackWide}>
      <div className={s.viewBar}>
        <div className={s.seg} role="radiogroup" aria-label="Show your dishes as">
          {[['list', 'Ranked list'], ['matrix', 'Plate Map']].map(([k, label]) => (
            <button key={k} type="button" role="radio" aria-checked={view === k} className={`${s.segBtn} ${view === k ? s.segOn : ''}`} onClick={() => setView(k)}>
              {label}
            </button>
          ))}
        </div>
        <span className={s.cardSub}>{view === 'matrix' ? 'For spotting patterns. Tap a dish to see it.' : 'What needs you first. Tap a dish for everything about it.'}</span>
      </div>

      {view === 'matrix' ? (
        <div className={s.dishGrid}>
          <section className={s.card} aria-label="Plate Map">
            <div className={s.cardHead}>
              <h2 className={s.cardTitle}>Plate Map</h2>
              <span className={`${s.cardSub} ${s.mapOnly}`}>Every dish is a dot. Tap one to see it.</span>
            </div>
            <ReadGuide v={v} />
            <CornerKey v={v} only={only} setOnly={setOnly} />
            <div className={s.mapWrap}><PlateMap v={v} sel={dish?.key} onSel={setFocus} only={only} /></div>
            <CornerLists v={v} sel={dish?.key} onSel={setFocus} />
            <PlateGain v={v} />
            <div className={`${s.legend} ${s.mapOnly}`}>
              <span><i className={s.lgNow} />Now: your average plate today</span>
              {v.target && <span><i className={s.lgBand} />Target: after every ready change <Claim k="mod" /></span>}
              <span><i className={s.lgDash} />Price never tested</span>
            </div>
          </section>
          {dish && <DishCard d={dish} v={v} onTry={onTry} />}
        </div>
      ) : (
        <DishList rows={rows} v={v} onTry={onTry} />
      )}
    </div>
  );
}

/** Everything about one dish, with Coversight's call on its price. */
function DishCard({ d, v, onTry, inline }) {
  const corner = d.balancing ? null : CORNERS[d.corner];
  const call = CALL(d.call);
  const high = d.foodRate > HIGH_FOOD;
  const avg = v.cmWeighted;
  return (
    <section id={inline ? undefined : "menu-dish-card"} className={inline ? s.dishCardInline : s.dishCard} aria-label={`${d.name} details`}>
      {!inline && (
        <div className={s.dishHead}>
          {corner && <span className={`${s.cornerChip} ${s[`corner_${corner.tone}`]}`}><i /><b>{corner.short}</b> · {corner.label}</span>}
          <h2 className={s.dishTitle}>{d.name}</h2>
          <span className={s.cardSub}>{d.balancing ? 'Sides and add-ons, rolled up' : d.cat}</span>
        </div>
      )}
      <div className={s.dishStats}>
        <span><small>Price</small><b>{cents(d.price)}</b></span>
        <span><small>Plate cost</small><b className={d.costEstimated ? s.warnTxt : undefined}>{cents(d.cost)}</b>{d.costEstimated && <small className={s.warnTxt}>a guess</small>}</span>
        <span><small>Earns a plate</small><b className={d.cm >= avg ? s.green : undefined}>{cents(d.cm)}</b><small>{d.cm >= avg ? 'above' : 'below'} your {cents(avg)}</small></span>
        <span><small>Plates last week</small><b>{d.units}</b><small>{money(d.week)} kept</small></span>
      </div>
      <div className={s.foodRow}>
        <span className={s.foodLbl}>Food is <b className={high ? s.warnTxt : undefined}>{pct(d.foodRate)}</b> of its price</span>
        <span className={s.foodBar} aria-hidden="true"><i className={high ? s.foodHigh : s.foodOk} style={{ width: `${Math.min(100, d.foodRate / 0.6 * 100)}%` }} /><em style={{ left: `${HIGH_FOOD / 0.6 * 100}%` }} /></span>
        <span className={s.foodScale} aria-hidden="true"><span>0%</span><span style={{ left: `${HIGH_FOOD / 0.6 * 100}%` }}>40% line</span></span>
      </div>
      <ul className={s.dishFacts}>
        {d.trend && (
          <li className={d.trend.dir === 'up' ? s.dfWarn : s.dfOk}>
            <Icon name={d.trend.dir === 'up' ? 'TrendingUp' : d.trend.dir === 'down' ? 'TrendingDown' : 'Minus'} size={16} />
            <span>{d.trend.dir === 'flat' ? <>{d.trend.item}: supplier price steady</> : <>{d.trend.item} <b>{d.trend.dir === 'up' ? 'up' : 'down'} {Math.round(Math.abs(d.trend.pct) * 100)}%</b> at {d.trend.vendor}</>}</span>
          </li>
        )}
        {!d.balancing && d.reaction != null && <li><Icon name="Users" size={16} /><span>Guests’ reaction to its price: <b>{reactionWord(d.reaction)}</b></span></li>}
        {corner && <li><Icon name="Lightbulb" size={16} />{corner.tip}</li>}
      </ul>
      <div className={`${s.callBox} ${s[call.cls]}`}>
        <span className={s.callHead}><Icon name={call.icon} size={16} />Coversight’s call</span>
        {call.k === 'ready' && <>
          <span className={s.callMain}><s>{cents(d.call.from)}</s> <Icon name="ArrowRight" size={16} /> <b>{cents(d.call.to)}</b></span>
          <span className={s.callMoney}><b>{money(d.call.value, { sign: true })}</b> a week, most likely <Claim k={d.call.claim} /></span>
          <Button variant="secondary" size="sm" iconRight="ArrowRight" onClick={() => onTry(d.key)}>Review this price</Button>
        </>}
        {call.k === 'done' && <span className={s.callMain}>Moving to <b>{cents(d.call.to)}</b>. The steps are on Today.</span>}
        {call.k === 'next' && <>
          <span className={s.callMain}>Next round: <b>{cents(d.call.to)}</b></span>
          <span className={s.callMoney}>Waits until this round is done. <b>{money(d.call.value, { sign: true })}</b> a week, most likely <Claim k={d.call.claim} /></span>
          <button type="button" className={s.textBtn} onClick={() => onTry(d.key)}>Try it now</button>
        </>}
        {call.k === 'cost' && <>
          <span className={s.callMain}>Check the plate cost, then <b>{cents(d.call.to)}</b> is ready.</span>
          <CostFix dish={d} unlocks={d.call.value} compact />
        </>}
        {call.k === 'keep' && <>
          <span className={s.callMain}>{d.balancing ? 'No single price to change.' : 'No change beats this price right now.'}</span>
          {!d.balancing && <button type="button" className={s.textBtn} onClick={() => onTry(d.key)}>Try a price anyway</button>}
        </>}
      </div>
    </section>
  );
}

/* Action needed first: this round's changes and the plate costs that block one, then the next rounds,
   then dishes to watch (food over 40% of the price, or supplier costs rising), then the rest. Money decides inside each. */
const actionRank = (r) => {
  const c = CALL(r.call).k;
  return c === 'ready' || c === 'cost' ? 0 : c === 'next' ? 1 : r.foodRate > HIGH_FOOD || r.trend?.dir === 'up' ? 2 : c === 'done' ? 3 : 4;
};
const ACTION_GROUPS = ['Action needed', 'Next round', 'Keep an eye on', 'Approved', 'Doing fine'];
const SORTS = [
  ['action', 'Action needed first', (a, b) => actionRank(a) - actionRank(b) || (b.call?.value || 0) - (a.call?.value || 0) || b.week - a.week],
  ['week', 'Earns the most a week', (a, b) => b.week - a.week],
  ['plates', 'Most plates', (a, b) => b.units - a.units],
  ['earns', 'Earns most a plate', (a, b) => b.cm - a.cm],
  ['food', 'Highest food share', (a, b) => b.foodRate - a.foodRate],
];
const GROUP = (c) => (c === 'Alcohol' || c === 'Non-alc' ? 'Drinks' : c);
/** Groups drawn as short single-line rows: next round and doing fine need nothing from you this week. */
const QUIET = new Set([1, 4]);

function DishList({ rows, v, onTry }) {
  const [sort, setSort] = React.useState('action');
  const [cat, setCat] = React.useState('All');
  const [openKey, setOpenKey] = React.useState(null);
  const cats = ['All', ...new Set(rows.map((r) => GROUP(r.cat)))];
  const list = rows.filter((r) => cat === 'All' || GROUP(r.cat) === cat).sort(SORTS.find((x) => x[0] === sort)[2]);
  const maxWeek = Math.max(...rows.map((r) => r.week), 1);
  return (
    <section className={s.card} aria-label="Every dish">
      <div className={s.listTools}>
        <div className={s.filterRow} role="group" aria-label="Show">
          {cats.map((c) => <button key={c} type="button" aria-pressed={cat === c} className={`${s.filter} ${cat === c ? s.filterOn : ''}`} onClick={() => setCat(c)}>{c}</button>)}
        </div>
        <label className={s.sortField}><Icon name="ArrowUpDown" size={15} />Sort
          <select value={sort} onChange={(e) => setSort(e.target.value)}>{SORTS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select>
        </label>
      </div>
      <div className={s.listHead} aria-hidden="true">
        <span>Dish</span><span>Earned last week</span><span className={s.r}>Plates last week</span><span className={s.r}>Earns a plate</span><span>Coversight’s call</span>
      </div>
      <ul className={s.dishList}>
        {list.map((r, i) => {
          const corner = r.balancing ? null : CORNERS[r.corner];
          const call = CALL(r.call);
          const on = openKey === r.key;
          const g = actionRank(r);
          const head = sort === 'action' && (i === 0 || actionRank(list[i - 1]) !== g);
          const quiet = sort === 'action' && !on && QUIET.has(g);
          const watch = g === 2 ? (r.foodRate > HIGH_FOOD ? `Food is ${pct(r.foodRate)} of its price` : `${r.trend.item} up ${Math.round(r.trend.pct * 100)}%`) : null;
          return (
            <React.Fragment key={r.key}>
              {head && <li className={`${s.groupHead} ${g === 0 ? s.groupAct : ''}`} aria-hidden="true" data-jump={ACTION_GROUPS.at(g)}>{ACTION_GROUPS.at(g)}<span>{list.filter((x) => actionRank(x) === g).length}</span></li>}
              <li className={on ? s.dRowOn : undefined}>
                {/* Dishes that need nothing this round sit on one short line (Ramidu, 2026-12-18: less scrolling, nothing hidden). */}
                <button type="button" className={`${s.dRow} ${quiet ? s.dRowQuiet : ''}`} aria-expanded={on} onClick={() => setOpenKey(on ? null : r.key)}>
                  <span className={s.dName}>
                    <b>{r.name}</b>
                    <span>{watch ? <span className={s.watchTxt}><Icon name="TriangleAlert" size={13} />{watch}</span>
                      : corner ? <span className={`${s.cornerDot} ${s[`corner_${corner.tone}`]}`}><i /><b>{corner.short}</b>{quiet ? null : <> · {corner.label}</>}</span> : 'Sides and add-ons'}</span>
                  </span>
                  <span className={s.dBar}><small>Earned last week</small><b className={s.dWeek}>{money(r.week)}{quiet && <em className={s.qUnit}> earned</em>}</b><i className={s.miniBar}><i className={s.weekFill} style={{ width: `${(r.week / maxWeek) * 100}%` }} /></i></span>
                  <span className={`${s.dNum} ${s.r}`}><small>Plates last week</small><b>{r.units}{quiet && <em className={s.qUnit}> plates</em>}</b></span>
                  <span className={`${s.dNum} ${s.r}`}><small>Earns a plate</small><b>{cents(r.cm)}{quiet && <em className={s.qUnit}> a plate</em>}</b></span>
                  <span className={s.dCall}><small>Coversight’s call</small><span className={`${s.callChip} ${s[call.cls]}`}><i aria-hidden="true" />{call.label}{call.k === 'ready' && <b>{money(r.call.value, { sign: true })}/wk</b>}</span></span>
                  <Icon name={on ? 'ChevronUp' : 'ChevronDown'} size={18} className={s.dChev} />
                </button>
                {on && <DishCard d={r} v={v} onTry={onTry} inline />}
              </li>
            </React.Fragment>
          );
        })}
      </ul>
      <p className={s.listNote}><Icon name="Sigma" size={14} />Green money in Coversight’s call is a forecast from your own sales (Modeled): potential until a 6-week test proves it. Earnings and plates are your own data.</p>
    </section>
  );
}

/* ================================================================ changes made: rollout, versions, reprint */
const MEASURING = new Set(['running', 'waiting']);
const STEP_ICON = { toast: 'Check', apps: 'Bike', print: 'Printer', staff: 'Users', check: 'Receipt' };
/** Plates a week for one dish, with a marker on the first week its new price shows in your sales. */
function ChangeTrend({ dish, to }) {
  const weeks = (CV_D.room.levers?.priceHistory?.[dish] || []).slice(-12);
  if (weeks.length < 2) return null;
  const W = 360, H = 84, P = { l: 6, r: 6, t: 10, b: 18 };
  const max = Math.max(...weeks.map((w) => w.units), 1) * 1.1;
  const x = (i) => r1(P.l + (i / (weeks.length - 1)) * (W - P.l - P.r));
  const y = (u) => r1(P.t + (1 - u / max) * (H - P.t - P.b));
  const at = weeks.findIndex((w) => Math.abs(w.price - to) < 0.01);
  const line = weeks.map((w, i) => `${i ? 'L' : 'M'}${x(i)} ${y(w.units)}`).join(' ');
  return (
    <figure className={s.trend}>
      <svg viewBox={`0 0 ${W} ${H}`} className={s.trendSvg} role="img" aria-label={`Plates a week for the last ${weeks.length} weeks${at >= 0 ? `; the new price took effect in week ${at + 1}` : '; the new price is not in your sales yet'}`}>
        <line className={s.grid} x1={P.l} x2={W - P.r} y1={H - P.b} y2={H - P.b} />
        <path d={line} className={s.trendLine} />
        {at >= 0 && <><line className={s.trendMark} x1={x(at)} x2={x(at)} y1={P.t - 4} y2={H - P.b} /><text className={s.axis} x={x(at) + 4} y={P.t + 2}>{cents(to)} starts</text></>}
        <text className={s.axis} x={P.l} y={H - 4}>{weeks.length} weeks ago</text>
        <text className={s.axis} x={W - P.r} y={H - 4} textAnchor="end">Last week</text>
      </svg>
      <figcaption className={s.trendCap}>Plates a week{at < 0 ? `. The marker appears when the first receipt shows ${cents(to)}.` : ''}</figcaption>
    </figure>
  );
}

function Changes({ eng }) {
  const cv = useCv();
  const [rollout, setRollout] = useSaved('menu.rollout', {});
  const [copied, setCopied] = React.useState(false);
  const c = menuChanges(CV_D, { tasks: eng.tasks || [], rollout: rollout || {}, windows: eng.windows || [] });
  if (!c.rows.length) return (
    <section className={`${s.card} ${s.empty}`} aria-label="Your menu changes">
      <Icon name="History" size={28} />
      <h2 className={s.cardTitle}>No price changes yet</h2>
      <p className={s.cardSub}>When you approve one, it shows up here with every step to roll it out: Toast, delivery apps, reprint and your team.</p>
    </section>
  );
  const tick = (rows, k) => {
    const at = new Date().toISOString();
    const next = { ...(rollout || {}) };
    rows.forEach((r) => { next[r.id] = { ...(next[r.id] || {}), [k]: at }; if (k === 'toast' && r.taskId) engine.taskAction(r.taskId, 'done'); });
    setRollout(next, `${c.steps.find((x) => x.k === k)?.label}: ${rows.map((r) => r.name).join(', ')}`);
  };
  const untick = (r, k) => {
    const next = { ...(rollout || {}), [r.id]: { ...(rollout?.[r.id] || {}) } };
    delete next[r.id][k];
    setRollout(next, `${c.steps.find((x) => x.k === k)?.label}: ${r.name} not done yet`);
  };
  const note = teamNote(c.rows.filter((r) => r.live));
  const latest = c.versions[0];
  return (
    <section className={s.card} aria-label="Your menu changes">
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}><Icon name="History" size={17} />Your menu changes</h2>
        <span className={s.cardSub}>Menu v{latest.n} · {new Date(`${latest.day}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })} · {c.open ? `${c.open} still rolling out` : 'every change is fully rolled out'}</span>
      </div>
      {[['Rolling out or being measured', c.versions.flatMap((ver) => ver.changes.filter((r) => !r.complete || MEASURING.has(r.test?.status)).map((r) => [ver, r]))],
        ['Done', c.versions.flatMap((ver) => ver.changes.filter((r) => r.complete && !MEASURING.has(r.test?.status)).map((r) => [ver, r]))]]
        .filter(([, list]) => list.length).map(([title, list]) => (
        <div key={title} className={s.changeList}>
          <span className={s.changeGroup}>{title}<span>{list.length}</span></span>
          {list.map(([ver, r]) => (
            <div key={r.id} className={s.changeRow}>
              <div className={s.changeName}>
                <b>{r.name}</b>
                <span>Was {r.from != null ? cents(r.from) : '—'} · approved <b>{cents(r.to)}</b> · v{ver.n}</span>
                <span className={s.changeTest}>{r.test ? `Test ${r.test.status}` : r.live ? 'Measured once the new price shows in your sales' : 'Not in Toast yet'}</span>
              </div>
              <div className={s.changeRight}>
                <div className={s.steps} role="group" aria-label={`${r.name} rollout`}>
                  {c.steps.map((st) => {
                    const on = !!r.ticks[st.k];
                    const auto = st.k === 'check';
                    return (
                      <button key={st.k} type="button" className={`${s.step} ${on ? s.stepOn : ''}`} disabled={auto && r.ticks.check === 'data'} aria-pressed={on}
                        title={auto && !on ? `${st.label}: ticks itself when your next Toast data shows the new price` : st.label}
                        onClick={() => (on ? untick(r, st.k) : tick([r], st.k))}>
                        <Icon name={on ? 'CircleCheck' : STEP_ICON[st.k]} size={15} /><span>{st.label}</span>
                      </button>
                    );
                  })}
                </div>
                <ChangeTrend dish={r.dish} to={r.to} />
              </div>
            </div>
          ))}
        </div>
      ))}
      {(c.printQueue.length > 0 || note) && (
        <div className={s.changeFoot}>
          {c.printQueue.length > 0 && (
            <span className={s.footItem}><Icon name="Printer" size={15} />{c.printQueue.length === 1 ? 'One change is' : `${c.printQueue.length} changes are`} waiting for the next reprint, so it’s one print run.
              <Button variant="secondary" size="sm" onClick={() => tick(c.printQueue, 'print')}>Mark printed</Button></span>
          )}
          {note && (
            <span className={s.footItem}><Icon name="Users" size={15} />Team note ready.
              <Button variant="secondary" size="sm" icon="Copy" onClick={() => { try { void navigator.clipboard?.writeText(note); } catch { /* clipboard blocked: the note is shown */ } setCopied(true); cv.toast('Team note copied. Paste it in your team chat.'); }}>{copied ? 'Copied' : 'Copy'}</Button>
              <Button variant="ghost" size="sm" onClick={() => tick(c.rows.filter((r) => r.live && !r.ticks.staff), 'staff')}>Mark told</Button></span>
          )}
        </div>
      )}
    </section>
  );
}

/* ================================================================ 4. deals: Coversight's picks, then the builder */
const sameDeal = (a, b) => a.kind === b.kind && (a.kind === 'bundle' ? a.dish === b.dish : a.free === b.free);
const capFirst = (t) => t.charAt(0).toUpperCase() + t.slice(1);

function DealsTab({ v }) {
  const canPrice = usePricing();
  const [deals] = useSaved('menu.deals', []);
  const [draft, setDraft] = React.useState(null);
  const builderRef = React.useRef(null);
  const { picks, avoid } = React.useMemo(() => dealPicks(CV_D, v.lab), [v.lab]);
  const list = Array.isArray(deals) ? deals : [];
  const build = (d) => {
    setDraft({ ...d });
    requestAnimationFrame(() => builderRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  return (
    <div className={s.stack}>
      <section className={s.card} aria-label="Deals Coversight recommends">
        <div className={s.cardHead}>
          <h2 className={s.cardTitle}><Icon name="Lightbulb" size={17} />Deals Coversight recommends</h2>
          <span className={s.cardSub}>Picked from what you buy, what each plate costs and how your guests react to price.</span>
        </div>
        {picks.length ? (
          <div className={s.picks}>
            {picks.map((p) => {
              const saved = list.find((x) => sameDeal(x, p.draft) && x.status !== 'ended');
              const max = Math.max(p.econ.freeCost, p.econ.guestValue) || 1;
              return (
                <article key={p.id} className={s.pick}>
                  <span className={s.drives}><Icon name={p.drivesIcon} size={14} />{p.drives}</span>
                  <h3 className={s.pickTitle}>{capFirst(p.econ.title)}</h3>
                  <div className={s.payBars} role="img" aria-label={`You pay ${cents(p.econ.freeCost)} in food for each free plate; guests see ${cents(p.econ.guestValue)}`}>
                    <span className={s.payRow}><small>You pay</small><i className={s.payYou} style={{ width: `${(p.econ.freeCost / max) * 100}%` }} /><b>{cents(p.econ.freeCost)}</b></span>
                    <span className={s.payRow}><small>Guests see</small><i className={s.payThem} style={{ width: `${(p.econ.guestValue / max) * 100}%` }} /><b className={s.green}>{cents(p.econ.guestValue)}</b></span>
                  </div>
                  {p.kind === 'bundle' && <Gain value={p.econ.kept} lo={p.econ.bad} hi={p.econ.good} claim="mod" />}
                  <p className={s.pickWhy}>{p.why}</p>
                  {(() => { const ck = dealChecks(CV_D, p.econ); return ck && (
                    <dl className={s.dealCheck}>
                      {ck.breakEven && <><dt><Icon name="Scale" size={14} />Breaks even when</dt><dd>{ck.breakEven}</dd></>}
                      <dt><Icon name="ClipboardList" size={14} />Count before you approve</dt><dd>{ck.measure}</dd>
                    </dl>
                  ); })()}
                  <ul className={s.signals}>
                    {p.signals.map((x) => <li key={x.text} className={x.tone === 'good' ? s.sigGood : undefined}><Icon name={x.icon} size={14} />{x.text}</li>)}
                  </ul>
                  <div className={s.pickActs}>
                    {saved ? <span className={s.doneMark}><Icon name="CircleCheck" size={16} />{saved.status === 'live' ? 'Live' : 'Saved as a draft'}</span>
                      : canPrice && <Button variant="secondary" size="sm" iconRight="ArrowRight" onClick={() => build(p.draft)}>Set it up</Button>}
                  </div>
                </article>
              );
            })}
          </div>
        ) : <p className={s.cardSub}>No deal pays for itself on this menu yet. Build your own below and we’ll measure it.</p>}
        {avoid.length > 0 && (
          <div className={s.avoid}>
            <span className={s.avoidHead}><Icon name="ShieldAlert" size={15} />Keep out of deals: their supplier costs are climbing</span>
            <div className={s.avoidList}>
              {avoid.map((a) => <span key={a.key} className={s.avoidChip}><b>{a.name}</b>{a.item.toLowerCase()} <Icon name="TrendingUp" size={13} />{Math.round(a.pct * 100)}% at {a.vendor}</span>)}
            </div>
          </div>
        )}
        <p className={s.listNote}><Icon name="Info" size={14} />Connect Toast’s discount report and guest book, and picks learn from how your own deals did.</p>
      </section>
      <div ref={builderRef}><Deals v={v} draft={draft} setDraft={setDraft} /></div>
    </div>
  );
}

/* ================================================================ specials and deals */
const pick = (list, test, fallback) => list.find(test) || fallback;
function defaultsFor(kind) {
  const food = CV_MENU.filter((m) => !m.balancing && m.cat === 'Food');
  const dessert = CV_MENU.filter((m) => !m.balancing && m.cat === 'Dessert').sort((a, b) => a.cost - b.cost)[0];
  const starter = [...food].sort((a, b) => a.cost - b.cost)[0];
  if (kind === 'bundle') return { kind, dish: pick(food, (m) => /taco/i.test(m.name), [...food].sort((a, b) => b.units - a.units)[0])?.key, buy: 3, takeUp: 0.25 };
  if (kind === 'threshold') return { kind, free: starter?.key, threshold: 75, checks: 0 };
  return { kind, free: (dessert || starter)?.key, days: 30, cards: 0 };
}

function Deals({ v, draft, setDraft }) {
  const cv = useCv();
  const canPrice = usePricing();
  const [deals, setDeals] = useSaved('menu.deals', []);
  const list = Array.isArray(deals) ? deals : [];
  const e = draft ? dealEconomics(CV_D, v.lab, draft) : null;
  const save = (status) => {
    const id = `deal-${Date.now().toString(36)}`;
    const at = new Date().toISOString();
    const row = { ...draft, id, status, at, ...(status === 'live' ? { liveAt: at } : {}) };
    setDeals([row, ...list].slice(0, 40), `${e.title}: ${status === 'live' ? 'live' : 'saved as a draft'}`);
    if (status === 'live') goLive(row, e);
    setDraft(null);
  };
  const goLive = (row, econ) => {
    void engine.createTask(`deal:${row.id}`, { title: `Set up the deal: ${econ.title}`, system: 'Toast', diff: [['Discount in Toast', 'None', econ.title], ['Who can use it', '—', row.kind === 'comeback' ? 'Guests with the card' : 'Every guest']] });
    cv.toast(`${econ.title}: live. The Toast setup steps are on Today.`);
  };
  const update = (id, patch, note) => setDeals(list.map((x) => (x.id === id ? { ...x, ...patch } : x)), note);
  const ladder = visitLadder(CV_D.room.guests || null);
  const visit = keptPerGuest(CV_D);
  return (
    <section className={s.card} aria-label="Specials and deals">
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}><Icon name="Gift" size={17} />Your deals</h2>
        <span className={s.cardSub}>Give guests a reason to order more and come back. Each guest visit leaves you about <b className={s.green}>{cents(visit)}</b> after food and staff.</span>
      </div>

      {list.map((dl) => {
        const econ = dealEconomics(CV_D, v.lab, dl);
        if (!econ) return null;
        const res = dealResults(CV_D, dl);
        return <DealRow key={dl.id} dl={dl} econ={econ} res={res} canPrice={canPrice} onLive={() => { update(dl.id, { status: 'live', liveAt: new Date().toISOString() }, `${econ.title}: live`); goLive(dl, econ); }}
          onEnd={() => update(dl.id, { status: 'ended' }, `${econ.title}: ended`)}
          onCount={(c) => update(dl.id, { counts: [...(dl.counts || []).filter((x) => x.week !== c.week), c].slice(-104) }, `${econ.title}: ${c.redeemed} redeemed this week`)} />;
      })}

      {!canPrice ? <p className={s.cardSub}>{PRICING_NOTE}</p> : !draft ? (
        <div className={s.kinds}>
          {Object.entries(DEAL_KINDS).map(([k, kd]) => (
            <button key={k} type="button" className={s.kind} onClick={() => setDraft(defaultsFor(k))}>
              <Icon name={kd.icon} size={18} /><b>{kd.label}</b><span>{kd.example}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className={s.builder}>
          <div className={s.builderForm}>
            <span className={s.over}><Icon name={DEAL_KINDS[draft.kind].icon} size={14} />{DEAL_KINDS[draft.kind].label}</span>
            {draft.kind === 'bundle' && (
              <>
                <label className={s.field}>Dish<select value={draft.dish} onChange={(x) => setDraft({ ...draft, dish: x.target.value })}>{CV_MENU.filter((m) => !m.balancing).map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}</select></label>
                <label className={s.field}>Buy<select value={draft.buy} onChange={(x) => setDraft({ ...draft, buy: +x.target.value })}>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}, get 1 free</option>)}</select></label>
                <label className={s.field}>If this many of its guests take it<select value={draft.takeUp} onChange={(x) => setDraft({ ...draft, takeUp: +x.target.value })}>{[0.1, 0.25, 0.5].map((n) => <option key={n} value={n}>{Math.round(n * 100)}%</option>)}</select></label>
              </>
            )}
            {draft.kind !== 'bundle' && (
              <label className={s.field}>Free item<select value={draft.free} onChange={(x) => setDraft({ ...draft, free: x.target.value })}>{CV_MENU.filter((m) => !m.balancing).map((m) => <option key={m.key} value={m.key}>{m.name} ({cents(m.price)})</option>)}</select></label>
            )}
            {draft.kind === 'threshold' && (
              <>
                <label className={s.field}>Check of at least<span className={s.money}>$<input inputMode="decimal" value={draft.threshold} onChange={(x) => setDraft({ ...draft, threshold: +x.target.value || 0 })} /></span></label>
                <label className={s.field}>Checks a week at that size (your count)<input inputMode="numeric" value={draft.checks || ''} placeholder="e.g. 60" onChange={(x) => setDraft({ ...draft, checks: +x.target.value || 0 })} /></label>
              </>
            )}
            {draft.kind === 'comeback' && (
              <label className={s.field}>Good for<select value={draft.days} onChange={(x) => setDraft({ ...draft, days: +x.target.value })}>{[14, 30, 60].map((n) => <option key={n} value={n}>{n} days</option>)}</select></label>
            )}
          </div>
          {e && <DealMath e={e} />}
          <div className={s.builderActions}>
            <Button variant="secondary" icon="Check" onClick={() => save('live')}>Go live</Button>
            <Button variant="ghost" onClick={() => save('draft')}>Save as draft</Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </div>
      )}

      <div className={s.ladder}>
        <span className={s.ladderHead}><Icon name="Repeat" size={15} />Coming back</span>
        {ladder ? (
          <div className={s.ladderSteps}>
            {ladder.map((st) => <span key={st.visit}><b>{st.guests.toLocaleString('en-US')}</b> {st.visit === 1 ? 'first visits' : st.visit === 2 ? 'came a 2nd time' : `came ${st.visit}+ times`}{st.onward != null ? <em>{Math.round(st.onward * 100)}% came back</em> : null}</span>)}
          </div>
        ) : (
          <span className={s.cardSub}>The goal is every first-time guest’s 3rd visit. Connect your Toast guest book or loyalty data and this shows how many guests come back a 2nd and 3rd time. Until then, a come-back offer’s card count tells you.</span>
        )}
      </div>
    </section>
  );
}

function DealMath({ e }) {
  const say = e.kind === 'bundle'
    ? (e.kept == null ? null : `Each free plate costs you ${cents(e.freeCost)} in food, while guests see ${cents(e.guestValue)} free. ${e.kept >= 0 ? `If ${Math.round(e.takeUp * 100)}% of its guests take it, it most likely keeps ${money(e.kept)} more a week${e.bad >= 0 ? ', even in a bad week.' : `, but a bad week loses ${money(-e.bad)}. Test it first.`}` : `At ${Math.round(e.takeUp * 100)}% take-up it most likely costs ${money(-e.kept)} a week; it works as a way to win new guests, not as a money maker.`}`)
    : e.kind === 'threshold'
      ? `Each free plate costs you ${cents(e.freeCost)} in food; guests see ${cents(e.guestValue)}.${e.checks ? ` At ${e.checks} checks a week it costs ${money(e.perWeek.foodCost)} a week, and pays for itself once guests add about ${money(e.spendUp)} a week reaching the line.` : ' Enter how many checks a week reach that size to see the weekly cost.'}`
      : `Each free plate costs you ${cents(e.freeCost)}; a return visit leaves you about ${cents(e.visit)}. It pays for itself if at least 1 in ${Math.max(1, Math.round(1 / e.newShare))} redemptions is a guest who wouldn’t have come back otherwise.`;
  return (
    <div className={s.dealMath}>
      <div className={s.dealNums}>
        <span><small>You pay</small><b>{cents(e.freeCost)}</b><small>food, per free plate</small></span>
        <span><small>Guests see</small><b className={s.green}>{cents(e.guestValue)}</b><small>free</small></span>
        {e.kind === 'bundle' && e.kept != null && <span><small>Most likely</small><b className={e.kept >= 0 ? s.green : s.red}>{money(e.kept, { sign: true })}</b><small>a week <Claim k="mod" /></small></span>}
        {e.kind === 'comeback' && <span><small>Each return visit</small><b className={s.green}>{cents(e.visit)}</b><small>kept</small></span>}
      </div>
      {say && <p className={s.maker}><span className={s.makerTag}><Icon name="MessageSquare" size={14} />Menu Maker</span>{say}</p>}
    </div>
  );
}

/* A live deal is "Awaiting Toast setup" until its Toast task is done, then "Live in Toast". */
function DealRow({ dl, econ, res, canPrice, onLive, onEnd, onCount }) {
  const eng = useEngine();
  const [n, setN] = React.useState('');
  const [g, setG] = React.useState('');
  const week = CV_D.hist.rows.at(-1)?.iso;
  const task = eng.tasks?.find((t) => t.roomId === CV_D.id && t.approvalId === `deal:${dl.id}` && t.status !== 'cancelled');
  const inToast = !!task && task.status !== 'open';
  const state = dl.status === 'live' ? (inToast ? 'Live in Toast' : 'Awaiting Toast setup') : dl.status === 'draft' ? 'Draft' : 'Ended';
  const tone = state === 'Live in Toast' ? s.chip_good : dl.status === 'ended' ? '' : s.chip_warn;
  return (
    <div className={s.dealRow}>
      <div className={s.changeName}>
        <b>{econ.title}</b>
        <span>
          <span className={`${s.chip} ${tone}`}>{state}</span>
          {' '}You pay {cents(econ.freeCost)} a free plate; guests see {cents(econ.guestValue)}.
        </span>
        {res && <span className={s.dealLine}><Icon name="Receipt" size={14} />Used: <b>{res.redeemed}</b> in {res.weeks} {res.weeks === 1 ? 'week' : 'weeks'}{res.returnRate != null ? ` · ${Math.round(res.returnRate * 100)}% of cards came back` : ''}</span>}
        {res && <span className={s.dealLine}><Icon name="Scale" size={14} />Money: <b>{money(res.food)}</b> in food given away{res.kept != null ? <> · up to <b className={res.kept >= 0 ? s.green : s.red}>{money(res.kept, { sign: true })}</b> kept, if those visits wouldn’t have happened</> : ' · what it added shows once it is measured against similar weeks'}</span>}
      </div>
      <div className={s.dealActs}>
        {dl.status === 'draft' && canPrice && <Button variant="secondary" size="sm" onClick={onLive}>Go live</Button>}
        {dl.status === 'live' && !inToast && task && <Button variant="secondary" size="sm" icon="Check" onClick={() => engine.taskAction(task.id, 'done')}>Set up in Toast</Button>}
        {dl.status === 'live' && canPrice && (
          <>
            <label className={s.countField}><span className="sr-only">Used this week</span><input inputMode="numeric" placeholder="Used" value={n} onChange={(x) => setN(x.target.value)} /></label>
            {dl.kind === 'comeback' && <label className={s.countField}><span className="sr-only">Cards handed out this week</span><input inputMode="numeric" placeholder="Handed out" value={g} onChange={(x) => setG(x.target.value)} /></label>}
            <Button variant="secondary" size="sm" disabled={!(+n >= 0 && n !== '') || !week} onClick={() => { onCount({ week, redeemed: Math.round(+n), ...(dl.kind === 'comeback' && g !== '' ? { given: Math.round(+g) } : {}) }); setN(''); setG(''); }}>Add this week</Button>
            <Button variant="ghost" size="sm" onClick={onEnd}>End</Button>
          </>
        )}
      </div>
    </div>
  );
}

function TrackRecord({ t }) {
  if (!t?.n) return <p className={s.trackNone}><Icon name="Info" size={15} />Once a few of your prices have changed, the Price Lab shows how close its predictions came.</p>;
  const pct0 = (x) => `${(x * 100).toFixed(1)}%`;
  return (
    <div className={s.track}>
      <span className={s.trackHead}><Icon name="BadgeCheck" size={16} />Price Lab track record</span>
      <div className={s.trackNums}>
        <span><b className={s.green}>{pct0(t.err)}</b> typical miss on plates sold</span>
        <span><b>{pct0(t.naiveErr)}</b> if you guess “same as last week”</span>
        <span><b className={s.green}>{Math.round(t.inside * 10)} in 10</b> landed inside our range</span>
      </div>
      <span className={s.trackNote}>We predicted {t.n} past price changes on {t.dishes} dishes from your other weeks only, then checked what really sold.</span>
    </div>
  );
}

function Balanced({ v, keepOrders, setKeep, onTry }) {
  const canPrice = usePricing();
  const rows = v.all.filter((m) => m.kind === 'price');
  const round = new Set(v.moves.map((m) => m.id));
  const total = rows.filter((m) => m.ready && !m.done).reduce((t, m) => t + m.value, 0);
  return (
    <div className={`${s.detailBody} ${s.balanced}`}>
      <div className={s.balHead}>
        <p className={s.balLine}>Every ready price change together: <b className={s.green}>{money(total, { sign: true })} a week</b>, most likely <Claim k="mod" /></p>
        <label className={s.balKeep}>Keep at least
          <select value={keepOrders} disabled={!canPrice} title={canPrice ? undefined : PRICING_NOTE} onChange={(e) => setKeep(+e.target.value)}>
            {[0.8, 0.85, 0.9, 0.95].map((k) => <option key={k} value={k}>{Math.round(k * 100)}%</option>)}
          </select>
          of each dish’s orders
        </label>
      </div>
      <div className="cv-tablewrap" tabIndex={0} role="group" aria-label="Balanced menu">
        <table className="cv-table">
          <thead><tr><th>Dish</th><th className="r">Now</th><th className="r">Best price</th><th className="r">Most likely</th><th className="r">Bad week</th><th className="r">Sales</th><th>When</th><th /></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id}>
                <td><b>{CV_MENU.find((d) => d.key === m.item)?.name}</b></td>
                <td className="r">{cents(m.from)}</td>
                <td className="r"><b>{cents(m.to)}</b></td>
                <td className={`r ${s.tdGood}`}>{money(m.value, { sign: true })}</td>
                <td className={`r ${m.lo >= 0 ? s.tdGood : s.tdWarn}`}>{money(m.lo, { sign: true })}</td>
                <td className="r">{money(m.sales, { sign: true })}</td>
                <td className="cv-xs">{m.done ? 'Done' : !m.ready ? 'Needs plate cost' : round.has(m.id) ? 'This round' : 'Next round'}</td>
                <td>{!m.done && <button type="button" className={s.textBtn} onClick={() => onTry(m)}>Try it</button>}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={8} className="cv-faint">No price change keeps money in a bad week right now. Your prices are balanced.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export { CvMenu };
