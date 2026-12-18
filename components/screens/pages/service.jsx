'use client';

import { MissingDays } from '../freshness';
import * as React from 'react';

import { Icon, Button } from '../../kit';
import { engine, useEngine, useSaved } from '../../engine';
import { useCv, cvMoney, CV_D, CV_DS, CV_ROOM, CV_NOW, Claim, Money, Pill, PageHead } from '../core';
import { guestPulse, guestFavourites, slotOf } from '../../../lib/data/guest.js';
import { ServiceCheck } from '../touches';
import { DenseService } from '../dense-sections';
import { shiftPulseDay } from '../../../lib/data/forecast/index.js';
import { serviceCut } from '../../../lib/data/model.js';
import { callOver, callTitle, sampleCall, samplePace, staleCall } from '../../../lib/data/page/service-call.js';
import { useCovercastState } from '../covercast';
import { liveTestClash } from '../../../lib/data/clash.js';
import { Failed, Held, Waiting, useHold } from '../states';
import { ShiftCall, useCanApprove } from '../staffing';
import { TaskRow } from '../tasks';
import { can } from '../../../lib/auth/roles.js';
import {
  addDays, clockLabel, clockMinutes, cutApprovalId, dayOfDate, dayOutlook, fencesOf, hhmm, hourRows, isCutFor, localNow,
  manualNight, MEALS, mealOf, MIN_CALIBRATED, needsFrom, pacing, planTotals, serviceRecap, servicePlan, slotRows, SLOT_MIN, toCsv, tonightRows, typedServiceDays,
} from '../../../lib/data/page/service.js';
import { scheduleFor } from '../../../lib/data/page/staffing.js';
import { GuestsChart, HourChart, TonightChart } from './service.charts';
import s from './service.module.css';
import { groupFetch } from '../../../lib/client/backend.js';
import { pageVoice } from '../../../lib/auth/roles.js';

/*
 * The Service page: during the day, which service needs you and what to do.
 *
 * Level 1, the answer: one card says what to do, when, why and what happens,
 * with the page's one persimmon button. Level 2, one chart that follows the
 * service and the tab (Forecast, Staffing, Performance), with the hours ahead
 * beside it. Level 3, the detail tabs: every 15 minutes, hour by hour, checks
 * and rules, the money, past decisions and busy times, with a CSV export.
 *
 * Sources, in order: Toast live (when connected), your own count (typed in),
 * the plan from your recent same weekdays. The sample group shows a fixed
 * dinner scene and says so. Nothing typed in is ever shown as live.
 */

const FULL_DAY = { Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday' };
const dayOf = (d) => FULL_DAY[d] ?? d;
const POLL_MS = 120_000;
const VIEW_KEY = 'cv.service.view';
const DEFAULT_VIEW = { meal: 'dinner', when: 'today', tab: 'forecast', detail: 'slots', role: null };
const MEAL_ICON = { lunch: 'Sun', dinner: 'Moon', day: 'CalendarDays' };
const HANDOFF = { gm: 'GM', floor: 'floor manager' };

/* Coversight's own names for the parts of this page. */
/* Plain words for the parts of Service; only Covercast keeps a name of its own (teardown P3-05). */
const NAMES = { page: 'Covercast', call: 'Tonight’s call', pace: 'Pace', map: 'Who’s needed when', guard: 'Safety checks', proof: 'Clock-in check', brief: 'Before the shift' };
const ROLES = [['owner', 'Owner'], ['gm', 'GM'], ['floor', 'Floor manager']];
/** The promise each role buys this page for, in the page head. */
const PROMISE = {
  owner: 'Labor that follows your guests, every service',
  gm: 'Every send-home call made on time, not guessed',
  floor: 'A covered floor from first seating to close',
};

/**
 * The outcome first, per role: what tonight's answer saves or protects. Built
 * only from figures the page already computed; a missing figure drops the
 * line, it is never filled in.
 */
/**
 * Before the shift, how guests found this kind of service last week (tips and
 * ticket times, lib/data/guest.js) and, for managers, who guests tip best on
 * these shifts, so the big tables go to them. One line, read from the POS.
 */
function GuestBrief({ day, meal, people, onGo }) {
  const g = React.useMemo(() => guestPulse(CV_DS, CV_D.id), []);
  const slot = slotOf(day, meal === 'lunch' ? 12 : 18);
  const x = g?.slots.find((y) => y.slot === slot);
  if (!x) return null;
  const favs = people ? guestFavourites(CV_DS, CV_D.id, slot).filter((f) => f.vsAvg > 0.005).slice(0, 2) : [];
  const pc = (v) => `${(v * 100).toFixed(1)}%`;
  return (
    <section className={`cv-card ${s.guest}`} aria-label="Guests before the shift">
      <span className={`${s.guestMark} ${x.ok ? s.guestOk : s.guestOff}`}>{x.ok ? 'As usual' : 'Slipped'}</span>
      <div className={s.guestBody}>
        <b className={s.guestHead}>{x.ok ? `Last week’s ${x.label}: guests had their usual` : `Last week’s ${x.label}: ${x.why}`}</b>
        <span className={s.guestLine}>
          Tips {pc(x.tip)} of sales (usual {pc(x.tipUsual)}){x.late != null ? ` · food ${x.late.toFixed(1)} min order to plate (goal ${g.target} min)` : ''} <Claim k="obs" />
        </span>
        {favs.length > 0 && <span className={s.guestLine}>Seat big parties with <b>{favs.map((f) => f.name).join(' and ')}</b>{/\.$/.test(favs.at(-1).name) ? ' ' : '. '}Guests tip them most on these shifts.</span>}
        {!x.ok && x.late != null && x.late > g.target && <span className={s.guestLine}>Tell the kitchen before service: last week's slow tickets are the likeliest reason.</span>}
      </div>
      {people && <button type="button" className={s.linkish} onClick={() => onGo('staff')}>Who guests love</button>}
    </section>
  );
}

function outcomeFor(role, answer, { impact, perServer, usualRate, on, recap, meal, day }) {
  const cut = answer.cut;
  if (answer.done && recap?.idleHours) return { text: role === 'floor' ? `Next ${day}: a schedule sized to the guests you had` : `Next ${day}’s ${meal} can likely run with fewer servers` };
  if (answer.done && recap?.shortHours) return { text: `Next ${day}’s ${meal} needs one more on the floor` };
  if (answer.tone === 'neutral' || answer.empty) return null;
  if (cut) {
    if (role === 'owner') return { text: 'Labor back in line, even at the busiest likely finish' };
    if (role === 'floor') return perServer != null ? { text: `Your team stays covered to close: about ${perServer} guests per server an hour${usualRate ? ` (your usual is ${usualRate})` : ''}` } : { text: 'Your team covers the busiest likely finish' };
    return { text: `One call, made in time: ${on} → ${on - 1} servers${impact != null ? `, about ${cvMoney(impact)} of labor back` : ''}`, money: impact != null };
  }
  if (answer.short) return { text: role === 'owner' ? 'Protect sales at the rush: no table waits on a stretched server' : role === 'floor' ? 'Nobody stretched past their tables at the rush' : 'Staff the rush before it happens, not during it' };
  if (answer.tone === 'warn') return role === 'owner' ? { text: 'Protect tonight’s sales: keep the floor as it is' } : role === 'floor' ? { text: 'Keep everyone until the pace settles' } : { text: 'No send-home for now: guests are ahead of the forecast' };
  if (answer.blocked) return { text: 'Your own minimum sets the floor' };
  if (answer.tone === 'wait') return { text: role === 'owner' ? 'No labor at risk yet: checked again before any money is spent' : 'The call comes once the likely range is narrow enough' };
  return { text: role === 'owner' ? 'Labor matches demand: nothing to trim' : role === 'floor' ? 'Floor fully covered for the peak' : 'Staffing fits: no call needed' };
}
const hoursLabel = (m) => `${clockLabel(m.from * 60).replace(':00', '')}–${clockLabel(m.to * 60).replace(':00', '')}`;
const niceDate = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const pct = (p) => (p === 0 ? 'right on' : `${Math.abs(p)}% ${p < 0 ? 'under' : 'over'}`);
/** What tonight is compared with: Covercast’s forecast when it runs the page, else the usual night. */
const refOf = (L, Day) => (L?.engine ? 'the guest forecast' : `a usual ${Day}`);
const plural = (w) => (/ch$/.test(w) ? `${w}es` : `${w}s`);
const SLOT_FLOOR = 6 * 60; // a picked value at or above this is a time in minutes, below it an hour

/** The role switch is a demo tool: shown only with ?tools=1, like the shell's own view-as. */
function useDemoTools() {
  const [on, setOn] = React.useState(false);
  React.useEffect(() => { try { setOn(window.localStorage.getItem('cv-tools') === '1'); } catch { /* private window */ } }, []);
  return on;
}

/** The view (service, day, tabs) is remembered per browser, across rooms. */
function useView() {
  const [view, set] = React.useState(DEFAULT_VIEW);
  React.useEffect(() => {
    try { const v = JSON.parse(window.localStorage.getItem(VIEW_KEY) || 'null'); if (v && typeof v === 'object') set({ ...DEFAULT_VIEW, ...v }); } catch { /* private window */ }
  }, []);
  const update = (patch) => set((v) => {
    const next = { ...v, ...patch };
    try { window.localStorage.setItem(VIEW_KEY, JSON.stringify(next)); } catch { /* private window */ }
    return next;
  });
  return [view, update];
}

async function call(path, init) {
  const res = await groupFetch(path, { credentials: 'same-origin', headers: { 'content-type': 'application/json' }, ...init });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

/** Lunch and dinner today, live from Toast, refreshed every two minutes while the page is open and visible. */
function useLive(roomId, enabled) {
  const [live, setLive] = React.useState(null);
  // The last poll that failed (when, and why): a later failure is not hidden behind an earlier good answer.
  const [fail, setFail] = React.useState(/** @type {null | { at: number, error: string }} */ (null));
  const [nonce, setNonce] = React.useState(0);
  React.useEffect(() => {
    if (!enabled) return undefined;
    let stop = false;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      call(`/api/page/service?roomId=${encodeURIComponent(roomId)}&meal=all`).then((b) => { if (!stop) { setLive(b); setFail(null); } }).catch((err) => { if (!stop) { setLive((l) => l ?? { error: true }); setFail({ at: Date.now(), error: err?.message || 'No connection' }); } });
    };
    load();
    const t = setInterval(load, POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => { stop = true; clearInterval(t); document.removeEventListener('visibilitychange', load); };
  }, [roomId, enabled, nonce]);
  return { live, fail, retry: () => setNonce((n) => n + 1) };
}

/* ================================================================ one shape for every live source */

/** A live service from Toast, in the page's one shape. */
function fromToast(r) {
  const n = r.night, c = n.call;
  return {
    source: 'toast', comp: n.comp, actual: n.actual, now: n.actual.length, start: n.win.start, end: n.win.end,
    factor: c.factor, spread: c.spread, calibrated: !!c.band?.calibrated, nights: n.weeks, so: c.so, cmp: c.cmp, pace: c.pace,
    remaining: c.remaining, range: c.range, serversNow: c.serversNow, needTop: c.needTop, needMid: c.needMid, floor: c.floor ?? null, mode: c.mode,
    at: c.at, value: c.value, checks: c.checks, why: c.why, checkAt: c.checkAt, stale: n.stale, dataThrough: n.dataThrough,
    execution: n.execution, fetchedAt: r.fetchedAt, engine: n.engine ?? null, onByHour: n.onByHour ?? null,
  };
}

/** The sample's fixed dinner scene, in the same shape. Its figures are the seed's, labelled as a sample. */
/** The page frame while Covercast works out tonight (a few hundred ms): same shapes, no numbers yet. */
function ServiceSkeleton() {
  return (
    <div className={s.skeleton} role="status" aria-live="polite" aria-label="Working out tonight's forecast">
      <div className={s.skelStrip}>{[0, 1, 2].map((i) => <span key={i} className="cv-skel" />)}</div>
      <div className={`${s.skelHero} cv-skel`} />
    </div>
  );
}

/** "Tuesday dinner" or a date's weekday → "Tue". */
const Day3 = (day) => String(day || '').slice(0, 3);

function fromSample(sv, cc, date, plan, fences) {
  // The scene's own call (cut, wait, quiet) stands; the pace and the likely finish are Covercast's when it has the day.
  const start = 17 * 60;
  const win = { start, end: start + sv.comp.length * SLOT_MIN };
  // One read of the pace and one of the call, shared with Today's tonight tile (lib/data/page/service-call.js).
  const { comp, engine, ...p } = samplePace(sv, cc, date);
  const useCc = !!engine;
  const call = sampleCall(CV_D.room, p);
  const on = call.serversNow;
  // Servers needed come from the same forecast as the pace (the top of its range, from the send-home on), never the scene's typed tile.
  const cutM = serviceCut(CV_D.room);
  const at = sv.mode === 'cut' ? cutM.at : start + (sv.now + 1) * SLOT_MIN;
  const needs = plan?.rate ? needsFrom({ comp, factor: p.factor, spread: p.spread, fromMin: at, win, rate: plan.rate }) : { needTop: null, needMid: null };
  const floor = fences ? fences.minDinner : null;
  return {
    source: 'sample', comp, actual: sv.actual, start, end: win.end, ...p, engine: useCc ? 'Covercast' : null,
    calibrated: true, nights: 4, serversNow: on, needTop: needs.needTop, needMid: needs.needMid, floor, mode: call.mode,
    at: call.at, value: sv.mode === 'cut' ? cutM.value : null, why: null, checkAt: call.checkAt,
    stale: false, dataThrough: null, execution: null, fetchedAt: null, approval: sv.approval,
    who: (CV_D.room.queue || []).find((q) => q.approval && q.approval === sv.approval)?.when?.replace(/^staff:/, '') ?? null,
    vitals: Object.fromEntries((sv.tiles || []).map((x) => [x[0], { value: x[1], vs: x[2] }])),
    checks: [
      { key: 'demand', label: `${on != null ? on - 1 : '—'} servers cover the top of the likely range to close`, ok: on != null && needs.needTop != null ? on - 1 >= needs.needTop : null },
      { key: 'history', label: 'Covercast’s range measured on your own past dinners', ok: !!p.measured },
      { key: 'floor', label: 'Your fewest-servers rule still holds', ok: true },
      { key: 'roles', label: 'Sections and roles stay covered', ok: null, note: 'Sample: check the floor plan.' },
    ],
  };
}

/**
 * The sample's lunch today, already over at the sample's 7:15 pm: its guests
 * every 15 minutes against the plan's usual for each hour, in the same shape.
 */
function fromSampleLunch(lt, plan) {
  const comp = plan.hours.flatMap((h) => Array.from({ length: 60 / SLOT_MIN }, () => h.covers / (60 / SLOT_MIN)));
  const p = pacing({ comp, actual: lt.slots, now: lt.slots.length, spread: 0 });
  return {
    source: 'sample', comp, actual: lt.slots, start: lt.start, end: lt.start + comp.length * SLOT_MIN, ...p, engine: plan.engine ? 'Covercast' : null, calibrated: true, nights: plan.weeks,
    serversNow: lt.servers, needTop: null, needMid: null, mode: 'done', at: null, value: null, why: null, checkAt: null,
    stale: false, dataThrough: null, execution: null, fetchedAt: null, checks: [], who: null, vitals: null,
  };
}

/* ================================================================ the answer for one service */

/**
 * What to do for a service: the headline (what and when), why, what happens if
 * you say yes, and the one cut it allows. Never more than one call.
 */
const mealsOf = (M) => (M.label === 'Lunch' ? 'lunches' : `${M.label.toLowerCase()}s`);
function answerFor({ meal, plan, L, manual, isToday, nowMin, day, fences, own, mine = own, typed = 0 }) {
  const M = MEALS[meal];
  const Day = dayOf(day);
  const usual = plan ? plan.hours.reduce((t, h) => t + h.covers, 0) : null;
  const peak = plan ? plan.hours.reduce((a, b) => (b.peak > a.peak ? b : a)) : null;
  const before = isToday && nowMin < M.from * 60 - 30;
  const after = isToday && nowMin >= (L?.end ?? M.to * 60);
  // The hour most short of servers on the busiest recent week, if any.
  const short = plan ? plan.hours.filter((h) => h.need > Math.round(h.servers)).reduce((a, b) => (!a || b.need - Math.round(b.servers) > a.need - Math.round(a.servers) ? b : a), null) : null;
  const planCut = plan?.cutFrom != null && (!isToday || plan.cutFrom * 60 > nowMin) ? plan.cutFrom * 60 : null;
  const planned = (kicker) => planCut != null
    ? { tone: 'act', kicker, title: `Plan: 1 server can go home at ${clockLabel(planCut)}`, why: plan.fromSchedule ? `Tonight’s schedule has a spare server every hour from then, even at the busiest of your last ${plan.weeks} ${Day}s.` : `On each of your last ${plan.weeks} ${Day}s, every hour from then had a spare server, even the busiest week.`, next: 'Look at the room first. Approving puts the 7shifts step here and on Today; nothing changes in 7shifts until someone does it.', cut: isToday ? { at: planCut, servers: Math.round(plan.hours.find((h) => h.hour === plan.cutFrom).servers), source: 'plan' } : null }
    : short ? { tone: 'warn', kicker, short: true, title: `Add ${short.need - Math.round(short.servers)} server${short.need - Math.round(short.servers) === 1 ? '' : 's'} for the ${clockLabel(short.hour * 60)} rush`, why: `${plan.fromSchedule ? `${Math.round(short.servers)} scheduled tonight` : `Usually ${Math.round(short.servers)} on`}, and the busiest recent ${Day} needed ${short.need} at that hour.` }
    : { tone: 'good', kicker, blocked: !!plan.blocked, /* One instruction (teardown P3-15): the floor is a reason, said in why, never a second number beside the plan. */ title: plan.blocked && plan.blocked.why !== 'floor' ? 'Keep everyone on' : `Keep ${Math.round(peak.servers)} servers on for the ${clockLabel(peak.hour * 60)} peak`, why: plan.blocked ? plan.blocked.text : plan.engine ? `Covercast expects ${usual} covers, and every hour needs the servers usually on.` : plan.fromSchedule ? `Usually ${usual} covers. Tonight’s schedule fits every hour.` : `Usually ${usual} covers. Every hour on recent ${Day}s used all its servers.` };

  /* Services typed for this weekday, but too few busy hours overall to measure a server's pace: they are saved, never "no history". */
  if (!plan && !L && !manual && typed) return { tone: 'neutral', kicker: `${M.label} · more history needed`, title: `Your ${typed === 1 ? `${Day} ${M.label.toLowerCase()} is` : `${typed} ${Day} ${mealsOf(M)} are`} saved`, why: `Coversight needs more busy hours before it can tell how many guests a server handles here. Add a few more past ${mealsOf(M)} by hour on the Data page, any day of the week.`, empty: mine };
  if (!plan && !L && !manual) return { tone: 'neutral', kicker: `${M.label} · no data yet`, title: `No ${M.label.toLowerCase()} history yet`, why: own ? `Needs Toast orders and time entries for ${M.label.toLowerCase()} on ${Day}s.` : mine ? `Add your past ${mealsOf(M)} by hour on the Data page, and this plans from your own ${Day}s.` : `The sample group only has dinner. Pick Dinner to see the sample night.`, empty: mine };
  if (!isToday) return planned(`${NAMES.brief} · ${M.label}, ${Day}`);
  if (L && after) return { tone: 'good', done: true, kicker: `${M.label} is done`, title: `${L.so} guests served`, why: `${pct(L.pace)[0].toUpperCase()}${pct(L.pace).slice(1)} ${refOf(L, Day)}${L.engine ? ` of ${Math.round(L.comp.reduce((t, c) => t + c, 0))}` : ''}.` };
  if (manual && after) return { tone: 'good', kicker: `${M.label} is done`, title: `${manual.covers} guests by your count`, why: manual.typical ? `A usual ${Day} has ${manual.typical} by ${clockLabel(clockMinutes(manual.at))}.` : 'Your count.' };
  if (before && !L && !manual) return plan ? planned(`${NAMES.brief} · ${M.label} starts at ${clockLabel(M.from * 60)}`) : { tone: 'neutral', kicker: `${M.label} starts at ${clockLabel(M.from * 60)}`, title: 'Nothing to do yet', why: '' };

  if (L) {
    const vs = `Guests are ${pct(L.pace)} ${refOf(L, Day)}`;
    const lo = Math.round(L.cmp * (1 - L.spread));
    // The call's words are the ones Today's tonight tile shows (callTitle), so the two pages name it alike.
    const over = callOver(L);
    const title = callTitle({ mode: L.mode, at: L.at, serversNow: L.serversNow, checkAt: L.checkAt, why: L.why, over });
    // One short sentence: the pace is on the meal card and the vitals; this says why one fewer is safe.
    if (L.mode === 'cut') return { tone: 'act', kicker: `${NAMES.call} · decide by ${clockLabel(L.at)}`, title, why: `${L.serversNow - 1} servers still cover the busiest likely finish (${L.so + L.range[1]} guests).`, next: `Approving puts the 7shifts step here and on Today. Nothing changes in 7shifts until someone does it${L.source === 'toast' ? ', and Toast clock-ins confirm it' : ''}.`, cut: { at: L.at, servers: L.serversNow, source: 'live' } };
    if (L.mode === 'stale') return { tone: 'warn', kicker: 'Toast is late', title, why: `No new orders since ${L.dataThrough != null ? clockLabel(L.dataThrough) : 'service started'}. Check the room yourself.` };
    if (over) return { tone: 'warn', kicker: L.engine ? 'Busier than forecast' : 'Busier than usual', title, why: `${vs}, above its likely range. Keep everyone on until the pace settles.` };
    if (L.mode === 'wait') return { tone: 'wait', kicker: 'Watching', title, why: L.why === 'history' ? `Needs ${MIN_CALIBRATED} recent ${Day}s to be sure; has ${L.nights}. Keep everyone on.` : `${vs}, but the likely range is still too wide to send anyone home.` };
    if (L.mode === 'late') return { tone: 'good', kicker: 'Nothing to do', title, why: `It’s past your latest time to send someone home (${clockLabel(fences.cutBy)}).` };
    if (L.mode === 'unknown') return { tone: 'neutral', kicker: 'No servers clocked in', title, why: 'Nobody with a server job is clocked in on Toast.' };
    if (L.mode === 'early') return { tone: 'neutral', kicker: `${M.label} just started`, title, why: 'Too early to tell how it’s going.' };
    return { tone: 'good', kicker: 'On track', title, why: L.so < lo ? `${vs}, but everyone on is still needed.` : `${vs}. Likely ${L.so + L.range[0]}–${L.so + L.range[1]} guests by close.` };
  }
  if (manual) {
    if (manual.tone === 'warn') return { tone: 'warn', kicker: `${manual.label} · your count`, title: 'Keep everyone on', why: `Your ${manual.covers} guests is above the busiest recent ${Day} by then (${manual.busiest}).` };
    if (manual.staff === 'short') return { tone: 'warn', kicker: 'Short on the floor · your count', title: 'Add 1 server if you can', why: `${manual.servers} on, and the busiest recent ${Day} needed ${manual.need} at this hour.` };
    return plan ? planned(`${manual.label} · your count`) : { tone: 'neutral', kicker: 'Your count', title: `${manual.covers} guests so far`, why: `No ${M.label.toLowerCase()} history to compare with yet.` };
  }
  return planned(`${NAMES.brief} · ${M.label}`);
}

/* ================================================================ small pieces */

const TONE_ICON = { act: 'UserMinus', good: 'CircleCheck', warn: 'TriangleAlert', neutral: 'Activity', wait: 'Hourglass' };

function Seg({ value, options, onChange, label, wide = false }) {
  return (
    <div className={`${s.seg} ${wide ? s.segWide : ''}`} role="group" aria-label={label}>
      {options.map(([k, text, icon]) => (
        <button key={k} type="button" className={`${s.segBtn} ${value === k ? s.segOn : ''}`} aria-pressed={value === k} onClick={() => onChange(k)}>
          {icon && <Icon name={icon} size={15} />}{text}
        </button>
      ))}
    </div>
  );
}

/** A service card in the strip: also the switch between Lunch, Dinner and Full day. */
function MealCard({ id, active, onPick, title, hours, state, big, unit, foot, tone }) {
  return (
    <button type="button" className={`${s.meal} ${active ? s.mealOn : ''}`} aria-pressed={active} onClick={() => onPick(id)}>
      <span className={s.mealTop}>
        <span className={s.mealName}><Icon name={MEAL_ICON[id]} size={16} />{title}{hours && <span className={s.mealHours}>{hours}</span>}</span>
        {state && <span className={`${s.mealState} ${s[`ms_${tone}`] || ''}`}>{state}</span>}
      </span>
      <span className={s.mealMain}><span className={`${s.mealBig} ${big == null ? s.none : ''}`}>{big ?? '—'}</span><span className={s.mealUnit}>{unit}</span></span>
      <span className={s.mealFoot}>{foot}</span>
    </button>
  );
}

/** Servers as seats: filled are needed, open are spare, dashed is the one to send home, red outline is a gap. */
function Seats({ on, need, gone }) {
  if (on == null) return null;
  return (
    <span className={s.seats} aria-hidden="true">
      {Array.from({ length: Math.min(Math.max(on, need ?? 0), 12) }, (_, i) => <span key={i} className={`${s.seatDot} ${i >= on ? s.seatShort : i < (need ?? on) ? '' : gone && i === on - 1 ? s.seatGone : s.seatSpare}`} />)}
    </span>
  );
}

function Checks({ checks }) {
  return (
    <ul className={s.checks} aria-label="Checks before sending someone home">
      {checks.map((c) => (
        <li key={c.key} className={c.ok === true ? s.pass : c.ok === false ? s.fail : s.yours}>
          <Icon name={c.ok === true ? 'CircleCheck' : c.ok === false ? 'CircleX' : 'CircleHelp'} size={16} />
          <span><span className="sr-only">{c.ok === true ? 'Passes: ' : c.ok === false ? 'Fails: ' : 'Yours to check: '}</span>{c.label}{c.note ? <span className="cv-faint"> {c.note}</span> : null}</span>
        </li>
      ))}
    </ul>
  );
}

function Note({ tone = 'neutral', icon = 'Info', children, action }) {
  return <div className={`${s.note} ${s[`n_${tone}`] || ''}`}><Icon name={icon} size={16} /><span>{children}</span>{action}</div>;
}

/** Your own count, typed in: guests so far, servers on, and as of when. Never shown as live. */
function ManualForm({ meal, entry, nowMin, onSave, primary }) {
  const [covers, setCovers] = React.useState(entry?.covers ?? '');
  const [servers, setServers] = React.useState(entry?.servers ?? '');
  const [at, setAt] = React.useState(entry?.at ?? hhmm(Math.floor(nowMin / SLOT_MIN) * SLOT_MIN));
  const ok = covers !== '' && Number.isInteger(+covers) && +covers >= 0 && +covers <= 5000 && (servers === '' || (Number.isInteger(+servers) && +servers >= 0 && +servers <= 200)) && /^\d{2}:\d{2}$/.test(at);
  const step = (set, v, d, max) => set(String(Math.max(0, Math.min(max, (v === '' ? 0 : +v) + d))));
  return (
    <form className={s.manual} onSubmit={(e) => { e.preventDefault(); if (ok) onSave({ meal, at, covers: +covers, servers: servers === '' ? null : +servers }); }}>
      <label className={s.field}><span>Guests so far</span>
        <span className={s.stepper}><button type="button" aria-label="One fewer guest" onClick={() => step(setCovers, covers, -1, 5000)}>−</button><input className="input" type="number" inputMode="numeric" min="0" max="5000" value={covers} onChange={(e) => setCovers(e.target.value)} required /><button type="button" aria-label="One more guest" onClick={() => step(setCovers, covers, 1, 5000)}>+</button></span>
      </label>
      <label className={s.field}><span>Servers on now</span>
        <span className={s.stepper}><button type="button" aria-label="One fewer server" onClick={() => step(setServers, servers, -1, 200)}>−</button><input className="input" type="number" inputMode="numeric" min="0" max="200" value={servers} onChange={(e) => setServers(e.target.value)} /><button type="button" aria-label="One more server" onClick={() => step(setServers, servers, 1, 200)}>+</button></span>
      </label>
      <label className={`${s.field} ${s.fieldTime}`}><span>As of</span><input className="input" type="time" step="900" value={at} onChange={(e) => setAt(e.target.value)} /></label>
      <Button type="submit" variant={primary ? 'primary' : 'secondary'} icon="Check" disabled={!ok} className={primary ? s.cta : undefined}>{entry ? 'Update count' : 'Save count'}</Button>
    </form>
  );
}

/* ================================================================ the page */

function CvService() {
  const cv = useCv();
  const eng = useEngine();
  const server = eng.mode === 'server';
  const own = !!CV_D.room.fromToast;
  // A room whose service history is typed on Data (guests and servers by hour): its own plan, no live feed, never the sample's scene.
  const handOwn = !own && !!CV_D.room.serviceOwn;
  // The restaurant's own room, with or without Toast: it is never described as the sample.
  const mine = own || !!CV_D.room.ownBase;
  const [view0, setView0] = useView();
  // A link from Today or Data names the service (?date=&meal=&back=). It wins over the remembered view until the manager picks another.
  const [link, setLink] = React.useState(/** @type {{ date: string|null, meal: string|null, back: string|null }|null} */ (null));
  React.useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const d = p.get('date'); const m = p.get('meal'); const b = p.get('back');
    if (d || m || b) setLink({ date: /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : null, meal: m === 'lunch' || m === 'dinner' ? m : null, back: b && /^[a-z]{2,20}$/.test(b) ? b : null });
  }, []);
  const view = { ...view0, ...(link?.meal ? { meal: link.meal } : {}), ...(link?.date ? { when: link.date } : {}) };
  const setView = (patch) => {
    const kept = link ? { ...(link.date ? { when: link.date } : {}), ...(link.meal ? { meal: link.meal } : {}) } : {};
    setLink((l) => (l ? { date: null, meal: null, back: l.back } : l));
    setView0({ ...kept, ...patch });
  };
  const tools = useDemoTools();
  // What the person looking may do (the server refuses the rest): a GM or above decides a send-home; a floor manager
  // types counts and hands the call up; a role without room writes (the accountant) only reads.
  const mayDecide = useCanApprove();
  const mayWrite = !server || can(eng.viewer?.role, 'room.write');
  const seesNames = !server || can(eng.viewer?.role, 'schedule.names');
  const seesPeople = !server || can(eng.viewer?.role, 'staff.names');
  const [more, setMore] = React.useState(false);
  const [showDetail, setShowDetail] = React.useState(false);
  const { live, fail: liveFail, retry: retryLive } = useLive(CV_D.id, server && own);
  const [fencesSaved] = useSaved('fences', null);
  const myRole = pageVoice(eng.viewer?.role) ?? (cv.role === 'gm' ? 'gm' : 'owner');
  const role = view.role ?? myRole;
  const fences = fencesOf(fencesSaved);

  // The clock: the room's own when Toast answered; this device's for a restaurant's own room; the sample's fixed evening only for the sample.
  const clock = own
    ? (live?.dinner?.date ? { date: live.dinner.date, day: live.dinner.day, minutes: live.dinner.nowMin } : localNow(new Date()))
    : mine ? localNow(new Date(), CV_D.room.tz, CV_D.room.dayStartsAt) : { date: CV_NOW.iso, day: dayOfDate(CV_NOW.iso), minutes: clockMinutes(CV_NOW.time) ?? 19 * 60 + 15 };
  const date = view.when === 'today' ? clock.date : view.when === 'tomorrow' ? addDays(clock.date, 1) : /^\d{4}-\d{2}-\d{2}$/.test(view.when) ? view.when : clock.date;
  const isToday = date === clock.date;
  const day = dayOfDate(date);
  const nowMin = clock.minutes;

  // Covercast reads Toast or the sample; a history typed by hand stands on its own (lib/data/page/staffing.js does the same).
  const { cc, pending: ccPending, failed: ccFailed, retry: retryCc } = useCovercastState(CV_D.room, CV_D.id, server, !handOwn);
  const sp = cc ? shiftPulseDay(cc, date) : null;
  // Tonight's schedule, when one is typed or synced for the date: the plan counts its servers, as the before-the-shift call does,
  // so the page gives one answer (the same thing never shows two answers on one page).
  const schedOf = (m) => scheduleFor(CV_D.room, date, m)?.servers ?? null;
  const plans = { lunch: servicePlan(CV_D.room, day, fencesSaved, 'lunch', sp?.lunch ?? null, schedOf('lunch')), dinner: servicePlan(CV_D.room, day, fencesSaved, 'dinner', sp?.dinner ?? null, schedOf('dinner')) };
  const outlook = dayOutlook(plans);

  // Live per service (today only).
  const liveFor = (m) => {
    if (!isToday || handOwn) return null;
    if (!own) {
      if (m === 'dinner') return CV_D.room.service ? fromSample(CV_D.room.service, cc, date, plans.dinner, fences) : null;
      const lt = CV_D.room.levers?.lunchToday;
      return lt && lt.day === day && plans.lunch ? fromSampleLunch(lt, plans.lunch) : null;
    }
    const r = live?.[m];
    return r?.live ? fromToast(r) : null;
  };
  const lives = { lunch: liveFor('lunch'), dinner: liveFor('dinner') };

  // Your own counts today; the latest per service is the one used.
  const [manualSaved, setManual] = useSaved('service.manual', null);
  const entries = manualSaved?.date === clock.date && Array.isArray(manualSaved.entries) ? manualSaved.entries : [];
  const latest = (m) => [...entries].reverse().find((e) => e.meal === m) ?? null;
  const manualFor = (m) => {
    const e = isToday && !lives[m] ? latest(m) : null;
    if (!e) return null;
    const r = plans[m] ? manualNight({ plan: plans[m], covers: e.covers, servers: e.servers, atMin: clockMinutes(e.at) ?? nowMin }) : null;
    return { ...(r ?? { covers: e.covers, servers: e.servers, typical: null, busiest: null, need: null, tone: 'neutral', label: 'Your count', staff: null, pace: null }), at: e.at, saved: e.saved };
  };
  const manuals = { lunch: manualFor('lunch'), dinner: manualFor('dinner') };

  // Which service the page is about: the one picked, or for Full day the one on now.
  const current = isToday ? mealOf(Math.floor(nowMin / 60)) : 'dinner';
  const meal = view.meal === 'day' ? current : view.meal === 'lunch' ? 'lunch' : 'dinner';
  const M = MEALS[meal];
  const plan = plans[meal];
  const L = lives[meal];
  const manual = manuals[meal];
  const wage = plan?.wage ?? null;
  const typed = plan ? 0 : typedServiceDays(CV_D.room, day, meal);
  const answer = answerFor({ meal, plan, L, manual, isToday, nowMin, day, fences, own, mine, typed });
  // Coversight's call on the hour charts is the same call as the page's answer: tonight's live send-home when
  // there is one (none while the live read says keep everyone), else the plan's usual spare hour.
  const callFrom = answer?.cut?.at != null ? Math.floor(answer.cut.at / 60) : isToday && L ? null : plan?.cutFrom ?? null;
  const rows = hourRows(plan ? { ...plan, cutFrom: callFrom } : plan);

  // Today's one decision (one send-home a day), and the task it made.
  const [saved, setNight] = useSaved('service.night', null);
  const night = saved?.date === clock.date ? saved : null;
  const task = (eng.tasks || []).find((t) => t.roomId === CV_D.id && isCutFor(t.approvalId, clock.date) && t.status !== 'cancelled');
  const later = night?.answer === 'later' && night.until && clockMinutes(night.until) > nowMin ? night : null;
  const [busy, setBusy] = React.useState(false);
  const [sel, setSel] = React.useState(null); // a picked time (minutes, ≥ 6 am) or an hour

  const record = (next, summary) => {
    const entry = { date: clock.date, meal, answer: next.answer, at: next.at ?? null, ...(next.approvalId ? { approvalId: next.approvalId } : {}), ...(next.to ? { to: next.to } : {}), when: new Date().toISOString() };
    const past = [entry, ...(saved?.past ?? [])].slice(0, 30);
    const value = { date: clock.date, meal, answer: next.answer, at: next.at ?? null, ...(next.approvalId ? { approvalId: next.approvalId } : {}), ...(next.until ? { until: next.until } : {}), ...(next.to ? { to: next.to } : {}), past };
    setNight(value, summary);
  };

  const cut = answer.cut;
  const approve = async () => {
    if (!cut || busy) return;
    if (!own) { cv.approve(L?.approval ?? 'tue-cut', () => record({ answer: 'yes', at: hhmm(cut.at), approvalId: L?.approval }, `${M.label}: send 1 server home at ${clockLabel(cut.at)} approved`)); return; }
    setBusy(true);
    try {
      let a;
      if (server) a = (await call('/api/page/service/cut', { method: 'POST', body: JSON.stringify({ roomId: CV_D.id, date: clock.date, at: hhmm(cut.at), kind: cut.source === 'live' ? 'live' : 'plan' }) })).approval;
      else a = { approvalId: cutApprovalId(clock.date, cut.at), title: `${day} ${clock.date}: one fewer server from ${clockLabel(cut.at)} to close`, system: '7shifts', diff: [[`${day} ${clockLabel(cut.at)} to close`, `${cut.servers} servers`, `${cut.servers - 1} servers`]] };
      await engine.createTask(a.approvalId, a);
      record({ answer: 'yes', at: hhmm(cut.at), approvalId: a.approvalId }, `${M.label}: send 1 server home at ${clockLabel(cut.at)} approved`);
      cv.toast('Approved. The 7shifts step is below, and on Today. Nothing has changed in 7shifts yet.');
    } catch (err) {
      cv.toast(err.message);
    } finally {
      setBusy(false);
    }
  };
  const decline = () => { record({ answer: 'no', at: cut ? hhmm(cut.at) : null }, `${M.label}: kept everyone on`); cv.toast('Kept everyone on. Saved.'); };
  const snooze = () => {
    const until = hhmm(Math.min(23 * 60 + 45, Math.ceil((nowMin + 30) / SLOT_MIN) * SLOT_MIN));
    record({ answer: 'later', at: cut ? hhmm(cut.at) : null, until }, `${M.label}: decide again at ${clockLabel(clockMinutes(until))}`);
    cv.toast(`We’ll ask again at ${clockLabel(clockMinutes(until))}.`);
  };
  const handoff = (to) => {
    record({ answer: 'ask', at: cut ? hhmm(cut.at) : null, to }, `${M.label}: send-home call handed to the ${HANDOFF[to]}`);
    cv.toast(to === 'gm' && !mayDecide ? 'Approval requested. Your GM is told, with the call and the time to decide by.' : `Saved: handed to the ${HANDOFF[to]}.`);
  };
  const reopen = async () => {
    if (task?.status === 'open') await engine.taskAction(task.id, 'cancel');
    record({ answer: 'ask', at: null }, 'Service answer reopened');
  };
  const saveManual = (e) => {
    const next = { date: clock.date, entries: [...entries, { ...e, saved: new Date().toISOString() }].slice(-24) };
    setManual(next, `${MEALS[e.meal].label} count for ${clockLabel(clockMinutes(e.at))}: ${e.covers} guests${e.servers != null ? `, ${e.servers} servers` : ''}`);
    cv.toast('Saved your count. The page uses it now.');
  };

  // The source line: what this is, and how fresh. Typed counts never read as live.
  const ago = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 6e4); return m <= 1 ? 'just now' : `${m} min ago`; };
  const weeks = plan?.weeks ?? plans.lunch?.weeks ?? plans.dinner?.weeks;
  const source = !isToday ? { dot: '', text: plan?.engine ? `Covercast plan for ${niceDate(date)} · not a live count` : `Plan for ${niceDate(date)} · ${weeks ? `from your last ${weeks} ${dayOf(day)}s` : 'no history yet'} · not a live count` }
    : L?.source === 'toast' ? { dot: L.stale ? '' : s.live, text: `Live from Toast · orders through ${L.dataThrough != null ? clockLabel(L.dataThrough) : '—'} · updated ${ago(L.fetchedAt)}` }
      : L?.source === 'sample' ? { dot: '', text: 'Sample night · a fixed scene, not live data' }
        : manual ? { dot: s.typed, text: `Your count · typed for ${clockLabel(clockMinutes(manual.at))} · not a live feed` }
          : plan ? { dot: '', text: `Plan from your recent ${dayOf(day)}s · no live count yet` } : { dot: '', text: `No ${M.label.toLowerCase()} data yet` };

  const lv = live?.[meal];
  // The kept call as the server tells it (decision.state): when it is stale, say so with its time; never read it as now.
  const callStale = own && server && isToday ? staleCall(lv?.decision) : null;
  const at = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
  const banner = !own || !server || !isToday ? null
    : live == null ? <Waiting what="live covers from Toast" inline />
      : live.error ? <Failed what="live covers from Toast" error={liveFail?.error} kept="Type your count in the card to decide from your own numbers." onRetry={retryLive} />
        : liveFail ? <Failed what="the latest covers from Toast" error={liveFail.error} kept={`Showing the count from before ${at(liveFail.at)}. Type your count in the card if service has moved since.`} onRetry={retryLive} />
        : lv?.why === 'not-connected' ? <Note icon="PlugZap" action={<Button size="sm" variant="ghost" iconRight="ArrowRight" onClick={() => cv.go('connect')}>Connect Toast</Button>}>Toast isn’t connected. Type your count in the card, or connect Toast to track service live.</Note>
          : lv?.why === 'error' ? <Note tone="warn" icon="TriangleAlert">{lv.message || 'Couldn’t reach Toast.'} Type your count in the card.</Note>
            : lv?.why === 'no-history' ? <Note icon="Hourglass">Live tracking starts once two recent {dayOf(day)}s are synced from Toast. Type your count until then.</Note>
              : null;

  /* ---------- the strip: Lunch, Dinner, Full day ---------- */
  const mealCard = (m) => {
    const p = plans[m], l = lives[m], mn = manuals[m], Mm = MEALS[m];
    const o = outlook[m];
    const state = !isToday ? 'Plan' : nowMin >= (l?.end ?? Mm.to * 60) ? 'Done' : nowMin >= Mm.from * 60 - 30 ? 'Now' : 'Later';
    if (l) {
      const done = nowMin >= l.end;
      const usualTotal = Math.round(l.comp.reduce((t, c) => t + c, 0));
      const ref = l.engine ? 'forecast' : 'usual';
      return { big: done ? l.so : l.so + l.remaining, unit: done ? 'guests served' : 'guests expected', foot: done ? `${pct(l.pace)} ${ref}` : `${l.so} so far · ${ref} ${usualTotal}`, state: done ? 'Done' : l.mode === 'cut' ? 'Overstaffed' : l.so > Math.round(l.cmp * (1 + l.spread)) ? (l.engine ? 'Busier than forecast' : 'Busier than usual') : l.source === 'sample' ? 'Sample' : 'Live', tone: done ? 'done' : l.mode === 'cut' ? 'bad' : l.so > Math.round(l.cmp * (1 + l.spread)) ? 'warn' : 'now' };
    }
    if (mn) return { big: mn.covers, unit: 'guests, your count', foot: `for ${clockLabel(clockMinutes(mn.at))}${mn.typical ? ` · usual by then ${mn.typical}` : ''}`, state: state === 'Done' ? 'Done' : 'Typed', tone: 'typed' };
    if (!p) return { big: null, unit: 'no history', foot: isToday && own && state !== 'Later' ? 'Type your count to track it' : `No ${Mm.label.toLowerCase()} data for ${dayOf(day)}s`, state: null, tone: '' };
    return { big: o.usual, unit: p.engine ? 'covers forecast' : 'usual covers', foot: p.engine ? `likely up to ${o.busiest}` : `busiest recent week ${o.busiest}`, state, tone: state === 'Now' ? 'now' : '' };
  };
  const lc = mealCard('lunch'), dc = mealCard('dinner');
  const both = lc.big != null && dc.big != null;
  const dayTotal = both ? lc.big + dc.big : lc.big ?? dc.big ?? null;
  const dayFoot = !both && dayTotal != null ? `${lc.big != null ? 'lunch' : 'dinner'} only · no ${lc.big != null ? 'dinner' : 'lunch'} data` : [lc, dc].some((c) => ['Live', 'Typed', 'Done', 'Sample'].includes(c.state)) ? 'served + expected, both services' : outlook.services ? `usual for a ${dayOf(day)}` : 'no history yet';

  /* ---------- level 1: the answer ---------- */
  const ex = L?.execution;
  const decided = night && (night.answer === 'yes' || night.answer === 'no') ? night : null;
  const yes = !!task || decided?.answer === 'yes';
  const state = cut && (yes || decided || later) ? (
    <div className={s.stateBox}>
      {yes
        ? (() => {
          const [icon, label, tone] = ex?.state === 'breach' ? ['TriangleAlert', 'Guests above the range since: consider calling them back', 'bad']
            : ex?.state === 'confirmed' ? ['CircleCheck', `${NAMES.proof} · confirmed`, 'good']
              : task?.status === 'done' ? ['ListChecks', 'Marked done · not yet seen in Toast', 'info']
                : ['Hourglass', 'Approved · waiting for the 7shifts change', 'info'];
          return <Pill tone={tone} icon={icon}>{label}</Pill>;
        })()
        : decided?.answer === 'no' ? <Pill icon="CircleMinus">Kept everyone on</Pill>
          : <Pill icon="Timer">We’ll ask again at {clockLabel(clockMinutes(later.until))}</Pill>}
      {ex?.text && <span className="cv-xs cv-muted">{ex.text}</span>}
      {/* The 7shifts steps and "Done, it's made" right here: the same task Today lists, never a trip to another page. */}
      {yes && task && <ul className="cv-ul" style={{ padding: 0, margin: 0 }}><TaskRow t={task} /></ul>}
      <div className={s.actions}>
        {mayDecide && <Button size="sm" variant="ghost" icon="Undo2" onClick={reopen}>{later ? 'Decide now' : task?.status === 'open' ? 'Undo' : 'Change'}</Button>}
      </div>
    </div>
  ) : null;

  const showManual = isToday && (own || handOwn) && !L && mayWrite;
  // A send-home rests on tonight's live count: while the latest poll failed it waits, so nobody is sent home on a stale count.
  const liveHold = useHold(answer?.cut && L?.source === 'toast' && callStale && !liveFail ? callStale.hold : answer?.cut && L?.source === 'toast' && liveFail ? `The live count from Toast failed at ${new Date(liveFail.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase()}. Try again, or type your count, before sending anyone home.` : null);
  const before = cut ? { on: cut.servers, need: cut.servers - 1 } : null;
  // A send-home on a service a running test measures changes that test: said here, as on Today (lib/data/clash.js).
  const testClash = cut ? liveTestClash({ lever: 'Labour', day: Day3(day), meal }, CV_D.proofs) : null;
  const impact = cut ? (cut.source === 'live' ? L.value : plan?.value ?? null) : null;
  const hoursLeft = cut ? Math.max(0, ((L?.end ?? M.to * 60) - cut.at) / 60) : 0;
  const hl = hoursLeft % 1 ? hoursLeft.toFixed(1) : String(hoursLeft);

  // Guests each remaining server would look after an hour, from the send-home to close.
  const perServer = (() => {
    if (!cut || cut.servers < 2 || !hoursLeft) return null;
    // Same source as the usual rate it's compared with: the recent same weekdays, hour by hour.
    const left = rows.filter((r) => r.hour * 60 >= cut.at).reduce((t, r) => t + r.usual, 0);
    return left > 0 ? Math.round(left / hoursLeft / (cut.servers - 1)) : null;
  })();
  // A finished service, looked back on (today only): idle or short server-hours from its own counts.
  const recap = isToday && L && nowMin >= L.end && L.serversNow != null ? serviceRecap({ plan, slots: L.actual, start: L.start, servers: L.serversNow, wage }) : null;
  // The same hold Today shows (cardTrust): a send-home built on a schedule feed that is behind is verified on the floor first.
  const schedLate = (CV_D.feeds || []).find((f) => f.name === '7shifts' && f.state === 'stale') || null;
  const promise = outcomeFor(role, answer, { impact, perServer, usualRate: plan?.rate ? Math.round(plan.rate) : null, on: cut?.servers, recap, meal: M.label.toLowerCase(), day: dayOf(day) });

  /* ---------- level 2 ---------- */
  const tab = view.tab;
  const nowHour = isToday ? Math.floor(nowMin / 60) : null;
  const ended = isToday && nowMin >= (L?.end ?? M.to * 60);
  const ahead = rows.filter((r) => !isToday || ended || r.hour >= Math.floor(nowMin / 60));
  const selHour = sel == null ? null : sel >= SLOT_FLOOR ? Math.floor(sel / 60) : sel;
  // Tonight, at and after now, the tooltip reads the same servers-on and needed as the vitals; earlier times read the plan.
  const tonightNeed = L && L.needTop != null ? Math.max(L.needTop, L.floor ?? 0) : null;
  const staffAt = (min) => {
    if (L && L.serversNow != null && tonightNeed != null && min >= L.start + (L.now - 1) * SLOT_MIN && nowMin < L.end) return `${L.serversNow} on · ${tonightNeed} needed${L.mode === 'cut' && L.at != null ? ` from ${clockLabel(L.at)}` : ''}${tonightNeed > L.needTop ? ' (your minimum)' : ''}`;
    const h = rows.find((r) => r.hour === Math.floor(min / 60));
    return h ? `${Math.round(h.servers)} ${plan?.fromSchedule ? 'scheduled' : 'usually on'} · ${h.need} needed` : null;
  };
  const refWord = L?.engine ? 'forecast' : 'usual';

  // Tonight, from the live service: the one source for the Staffing and Performance charts while it runs.
  const tRows = isToday && L && nowMin < L.end ? tonightRows({ L, rate: plan?.rate ?? null, floor: L.floor }) : [];
  const callAt = L?.mode === 'cut' ? L.at : null;
  const chartTitle = `${NAMES.pace} · ` + (tab === 'forecast' ? (L ? `${M.label} guests through closing` : `${M.label} covers each hour`) : tab === 'staffing' ? `${M.label} servers on and needed` : `${M.label} guests per server`);
  const chartSub = !L && !plan ? '' : tab === 'forecast' ? (L ? `Served so far, ${refOf(L, dayOf(day))}, and the likely finish.` : plan.engine ? 'Covercast’s forecast and the top of its likely range.' : `A usual ${dayOf(day)} and the busiest of your last ${plan.weeks}.`)
    : tab === 'staffing' ? (tRows.length ? 'Tonight’s servers each hour, Coversight’s call, and what Covercast says is needed.' : `${plan?.fromSchedule ? 'Servers scheduled tonight' : 'Servers usually on'} each hour, against ${plan?.engine ? 'what Covercast says is needed (never below your minimum)' : 'what the busiest recent week needed'}.`)
    : tRows.length ? 'Guests each server looks after tonight, before and after the call.' : 'Guests each server handles each hour, against what one server can handle at your busiest.';
  const stats = tab === 'forecast' && L ? [
    ['Guests so far', L.so],
    [L.now < L.comp.length ? 'Expected at close' : 'At close', L.so + L.remaining],
    ['Likely finish', L.now < L.comp.length ? `${L.so + L.range[0]}–${L.so + L.range[1]}` : '—'],
  ] : tab === 'staffing' && tRows.length ? [
    ['On now', L.serversNow],
    [callAt != null ? `Needed from ${clockLabel(callAt)}` : 'Needed for the rest of tonight', tonightNeed ?? '—'],
    [callAt != null ? `1 home at ${clockLabel(callAt)} could save` : 'Coversight’s call', callAt != null && L.value != null ? <>{cvMoney(L.value)} <Claim k="est" /></> : callAt != null ? '1 home' : 'Keep everyone on'],
  ] : tab === 'performance' && tRows.length ? [
    ['Guests per server now', `${tRows.find((r) => r.hour === nowHour)?.perServer ?? tRows.at(-1).perServer}`],
    ...(callAt != null ? [[`After 1 goes home at ${clockLabel(callAt)}`, `${tRows.find((r) => r.changed)?.callPerServer ?? '—'}`]] : []),
    ['One server can handle', plan.rate.toFixed(1)],
  ] : rows.length ? (tab === 'performance' ? [
    ['One server can handle', plan.rate.toFixed(1)],
    ['Busiest hour', `${Math.max(...rows.map((r) => r.perServer ?? 0))}`],
    ['Quietest hour', `${Math.min(...rows.map((r) => r.perServer ?? Infinity))}`],
  ] : tab === 'staffing' ? [
    ['Spare server-hours', rows.reduce((t, r) => t + r.spare, 0)],
    ['Short server-hours', rows.reduce((t, r) => t + r.short, 0)],
    ['Peak needed', Math.max(...rows.map((r) => r.need))],
  ] : [
    [plan.engine ? 'Covers forecast' : 'Usual covers', planTotals(plan).covers],
    [plan.engine ? 'Likely range' : 'Busiest week', plan.engine ? `${planTotals(plan).low}–${planTotals(plan).high}` : planTotals(plan).high],
    ['Peak servers needed', Math.max(...rows.map((r) => r.need))],
  ]) : [];

  /* ---------- level 3 ---------- */
  const slots = L ? slotRows({ comp: L.comp, actual: L.actual, now: L.now, factor: L.factor, spread: L.spread, start: L.start }) : [];
  const exportCsv = () => {
    const parts = [];
    for (const m of ['lunch', 'dinner']) {
      const l = lives[m];
      if (l) parts.push(`# ${MEALS[m].label} ${date}, every 15 minutes (${l.source === 'sample' ? 'sample' : 'Toast'})`, toCsv(slotRows({ comp: l.comp, actual: l.actual, now: l.now, factor: l.factor, spread: l.spread, start: l.start }).map((r) => ({ time: r.label, usual: r.usual, served: r.served, expected: r.expected, low: r.low, high: r.high }))));
      if (plans[m]) parts.push(`# ${MEALS[m].label} on ${dayOf(day)}s, hour by hour (last ${plans[m].weeks} weeks)`, toCsv(hourRows(plans[m]).map((r) => ({ hour: r.label, usual_covers: r.usual, busiest_covers: r.busiest, servers_usually_on: r.servers, servers_needed: r.need, spare: r.spare, short: r.short, guests_per_server: r.perServer }))));
      const typed = entries.filter((e) => e.meal === m);
      if (typed.length) parts.push(`# ${MEALS[m].label} ${clock.date}, your counts (typed, not live)`, toCsv(typed.map((e) => ({ as_of: e.at, guests: e.covers, servers: e.servers, saved: e.saved }))));
    }
    if (!parts.length) { cv.toast('Nothing to export yet.'); return; }
    const blob = new Blob([`${parts.join('\n\n')}\n`], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `service-${CV_D.id}-${date}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const checks = L?.checks ?? (plan ? [
    { key: 'peak', label: 'Every hour after had a spare server, even in its busiest week', ok: plan.spareFrom != null },
    { key: 'history', label: `At least ${MIN_CALIBRATED} recent ${dayOf(day)}s`, ok: plan.weeks >= MIN_CALIBRATED },
    { key: 'floor', label: `At least ${meal === 'dinner' ? fences.minDinner : fences.minAny} servers stay on`, ok: plan.blocked?.why !== 'floor' },
    { key: 'cutBy', label: `Before ${clockLabel(fences.cutBy)}, your latest time`, ok: plan.blocked?.why !== 'late' },
    { key: 'live', label: 'Today’s real guests', ok: null, note: 'This is a plan from recent weeks. Look at the room first.' },
    { key: 'roles', label: 'Sections and roles stay covered', ok: null, note: 'Toast doesn’t show sections.' },
  ] : []);
  const past = (saved?.past ?? []).filter((p) => p.answer !== 'ask' || p.to).slice(0, 12);
  const outcome = (p) => {
    if (p.answer === 'later') return 'Asked to decide later';
    if (p.answer === 'no') return 'Kept everyone on';
    if (p.answer === 'ask') return p.to ? `Handed to the ${HANDOFF[p.to]}` : 'Reopened';
    const t = (eng.tasks || []).find((x) => x.approvalId === p.approvalId);
    if (!t) return 'Approved';
    return { open: 'Approved · not done yet', done: 'Marked done', verified: 'Confirmed', mismatch: 'Didn’t match Toast', cancelled: 'Undone' }[t.status] ?? 'Approved';
  };
  const detailTabs = [['slots', 'Every 15 minutes'], ['hours', 'Hour by hour'], ['rules', NAMES.guard], ['money', 'The money'], ['past', 'Past decisions'], ['busy', 'Busy times']];
  const pick = sel == null ? null : sel >= SLOT_FLOOR ? sel : sel * 60;

  // The problem and the fix, side by side: only figures the page already computed.
  const okChecks = checks.filter((c) => c.ok === true).length;
  const yourChecks = checks.filter((c) => c.ok == null).length;
  const spareHrs = rows.reduce((t, r) => t + r.spare, 0);
  const peakNeed = rows.length ? Math.max(...rows.map((r) => r.need)) : null;
  const busier = L && !ended && L.so > Math.round(L.cmp * (1 + L.spread));
  const pf = cut ? {
    problem: { head: `Overstaffed after ${clockLabel(cut.at)}`, big: '1 idle server', foot: `for about ${hl} hour${hoursLeft === 1 ? '' : 's'}${impact != null ? ` · ${cvMoney(impact)} of labor` : ''}`, est: impact != null },
    fix: { label: NAMES.call, head: `Send ${(seesNames && L?.who) || '1 server'} home at ${clockLabel(cut.at)}`, ba: [before.on, before.need], foot: `${NAMES.guard}: ${okChecks} of ${checks.length} checks pass` },
  } : recap?.idleHours ? {
    problem: { head: `${M.label} ran overstaffed`, big: `${recap.idleHours} idle server-hour${recap.idleHours === 1 ? '' : 's'}`, foot: `${recap.hours[0].on} on all ${M.label.toLowerCase()} for ${recap.guests} guests${recap.idleCost != null ? ` · about ${cvMoney(recap.idleCost)} of labor` : ''}`, est: recap.idleCost != null },
    fix: { label: NAMES.brief, head: `Next ${dayOf(day)}: staff to the ${clockLabel(recap.busiest * 60)} peak`, big: `${recap.peakNeed} server${recap.peakNeed === 1 ? '' : 's'}`, foot: `instead of ${recap.hours[0].on}${recap.peakByRule ? ', your own minimum' : `, at your own ${Math.round(plan.rate)} guests per server an hour`}` },
  } : recap?.shortHours ? {
    problem: { head: `${M.label} ran short`, big: `${recap.shortHours} short server-hour${recap.shortHours === 1 ? '' : 's'}`, foot: `${recap.hours[0].on} on for ${recap.guests} guests` },
    fix: { label: NAMES.brief, head: `Next ${dayOf(day)}: add one for the ${clockLabel(recap.busiest * 60)} peak`, big: `${recap.peakNeed} servers`, foot: `at your own ${Math.round(plan.rate)} guests per server an hour` },
  } : busier ? {
    problem: { head: L.engine ? 'Busier than forecast' : 'Busier than usual', big: `${Math.abs(L.pace)}% over`, foot: `guests against ${refOf(L, dayOf(day))}` },
    fix: { label: NAMES.guard, head: 'Keep everyone on', big: L.serversNow != null ? `${L.serversNow} servers` : 'Everyone', foot: 'until the pace settles back into the likely range' },
  } : !L && !manual && plan && answer.short ? {
    problem: { head: `Short at the ${clockLabel(rows.reduce((a, b) => (b.short > a.short ? b : a)).hour * 60)} rush`, big: `${rows.reduce((t, r) => t + r.short, 0)} short server-hour${rows.reduce((t, r) => t + r.short, 0) === 1 ? '' : 's'}`, foot: `${plan.fromSchedule ? 'tonight’s schedule against' : 'on'} the busiest recent ${dayOf(day)}: slower tables, stretched servers` },
    fix: { label: NAMES.brief, head: plan.engine ? 'Schedule for the top of the likely range' : 'Schedule for the busiest recent day', big: `${peakNeed} servers`, foot: `at the peak, at your own ${Math.round(plan.rate)} guests per server an hour` },
  } : !L && !manual && plan && spareHrs > 0 ? {
    problem: { head: plan.engine ? `Idle labor in the ${dayOf(day)} plan` : `Idle labor on a usual ${dayOf(day)}`, big: `${spareHrs} server-hour${spareHrs === 1 ? '' : 's'}`, foot: wage ? `about ${cvMoney(spareHrs * wage)} with nothing to do` : 'with nothing to do', est: !!wage },
    fix: { label: NAMES.brief, head: `Schedule for the ${clockLabel(rows.find((r) => r.need === peakNeed).hour * 60)} peak`, big: `${peakNeed} server${peakNeed === 1 ? '' : 's'}`, foot: rows.find((r) => r.need === peakNeed)?.byRule ? 'at the peak · your own minimum' : plan.engine ? 'at the peak, sized to the top of the likely range' : 'at the peak, even in the busiest recent week' },
  } : null;

  // Service vitals: the four numbers a manager checks on the floor. Missing ones say where they'd come from.
  const num = (v) => { const m = String(v ?? '').match(/\d+(\.\d+)?/); return m ? +m[0] : null; };
  const vit = !isToday || (!L && !manual) ? null : (() => {
    const usualTotal = L ? Math.round(L.comp.reduce((a, b) => a + b, 0)) : null;
    const done = L && nowMin >= L.end;
    const on = L ? L.serversNow : manual?.servers ?? null;
    const need = recap ? recap.peakNeed : L ? tonightNeed : manual?.need ?? null;
    const byRule = recap ? recap.peakByRule : L ? tonightNeed != null && tonightNeed > L.needTop : false;
    const tk = L?.vitals?.['Ticket time'], tn = L?.vitals?.['Turn time'];
    const later = (what, from, go) => ({ value: '—', foot: from, go });
    return [
      { icon: 'Users', label: done ? 'Guests served' : 'Guests so far', value: L ? L.so : manual.covers, foot: L ? (done ? `${refWord} ${usualTotal}` : `${refWord} by now ${Math.round(L.cmp)}`) : manual.typical != null ? `usual by then ${manual.typical}` : 'your count', tone: L && Math.abs(L.pace) >= 15 ? 'warn' : '' },
      { icon: 'UserCheck', label: done ? 'Servers on' : 'Servers on now', value: on ?? '—', foot: need != null ? `${need} needed${done ? ' at the peak' : ''}${byRule ? ' · your minimum' : busier && !done ? ' if the pace settles' : ''}` : 'no clock-ins yet', tone: on != null && need != null ? (on < need ? 'bad' : on > need ? 'warn' : 'ok') : '' },
      tk ? { icon: 'Timer', label: 'Ticket time', value: tk.value, foot: `kitchen goal ${num(tk.vs)} min`, tone: num(tk.value) > num(tk.vs) ? 'bad' : 'ok' }
        : { icon: 'Timer', label: 'Ticket time', ...later('ticket', mine ? 'Connect a kitchen display' : 'Sample: dinner only', own ? 'connect' : null) },
      tn ? { icon: 'Armchair', label: 'Turn, tables closed tonight', value: tn.value, foot: `test guardrail ${num(tn.vs)} min`, tone: num(tn.value) > num(tn.vs) ? 'bad' : 'ok' }
        : { icon: 'Armchair', label: 'Table turn', ...later('turn', mine ? 'Comes with Toast table data' : 'Sample: dinner only', null) },
    ];
  })();

  // Covercast's own account of the forecast: what moved it, and where its range comes from.
  // Tonight's line reads the same live figures as the card and the stats; the plan's reads planTotals.
  const Day = dayOf(day);
  const drivers = (plan?.engine?.drivers?.items || []).filter((x) => x.source !== 'none' && x.label).map((x) => (x.key === 'trend'
    ? (x.pct ? `${Math.abs(x.pct)}% ${x.pct < 0 ? 'under' : 'over'} your 8-week ${Day} average (recent trend)` : `in line with your 8-week ${Day} average`)
    : x.label));
  const pt = planTotals(plan);
  const rep = cc?.shiftPulse ?? null;
  const liveCut = L ? (Object.keys(rep?.liveScore?.[meal] ?? {}).map(Number).filter((c) => c * 60 <= nowMin).at(-1) ?? null) : null;
  const held = L && liveCut != null ? rep?.liveScore?.[meal]?.[liveCut]?.coverage : rep?.plan?.[meal]?.coverage;
  const liveOn = L?.engine && isToday && L.now < L.comp.length;
  const ccNote = !(plan?.engine || L?.engine) ? null : [
    liveOn ? `${M.label} now expected ${L.so + L.remaining}, likely ${L.so + L.range[0]}–${L.so + L.range[1]}${pt?.from === 'Covercast' ? ` (${pt.covers} forecast before service)` : ''}`
      : L?.engine && isToday ? `${M.label}: ${L.so} served${pt?.from === 'Covercast' ? `, against ${pt.covers} forecast` : ''}`
        : pt?.from === 'Covercast' ? `${M.label} ${clockLabel(plan.hours[0].hour * 60)}–${clockLabel((plan.hours.at(-1).hour + 1) * 60)}: ${pt.covers} covers, likely ${pt.low}–${pt.high}` : null,
    ...drivers.slice(0, 2),
    liveOn && L.trust != null ? `tonight’s pace counts for ${L.trust}% so far` : null,
    held != null ? `the likely range held on ${held}% of your past ${plural(M.label.toLowerCase())}` : plan?.engine?.rangeFrom === 'service' ? `range measured on your own past ${plural(M.label.toLowerCase())}` : null,
  ].filter(Boolean).join(' · ');

  return (
    <div className={`cv-page ${s.touch}`}>
      <MissingDays />
      <div className={s.lead}>
        <PageHead over={`${NAMES.page} · ${CV_ROOM.name} · ${dayOf(day)}${isToday ? ` · ${clockLabel(nowMin)}` : ` · ${niceDate(date)}`}`} q={ccPending ? 'Checking tonight’s pace…' : cut ? `1 server too many after ${clockLabel(cut.at)}` : pf?.problem?.head ?? PROMISE[role]} />
        <div className={s.when}>
          {tools && <Seg label="View as" value={role} onChange={(k) => setView({ role: k })} options={ROLES} />}
          <Seg label="Which day" value={view.when === 'today' || view.when === 'tomorrow' ? view.when : 'date'} onChange={(k) => setView({ when: k })} options={[['today', 'Today'], ['tomorrow', 'Tomorrow']]} />
          <label className={`${s.datePick} ${view.when !== 'today' && view.when !== 'tomorrow' ? s.segOn : ''}`}><span className="sr-only">Pick a date</span><Icon name="CalendarDays" size={15} /><input type="date" value={date} onChange={(e) => e.target.value && setView({ when: e.target.value === clock.date ? 'today' : e.target.value === addDays(clock.date, 1) ? 'tomorrow' : e.target.value })} /></label>
        </div>
      </div>

      <div className="cv-row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div className={s.mode}><span className={`${s.dot} ${source.dot}`} />{source.text}</div>
        {!own && !ccPending && <ServiceCheck d={CV_D} period="Last week" />}
      </div>
      {banner}
      {callStale && <Held reason={callStale.said} />}
      {/* The forecast failed to load: the plan below is from usual nights only. Say which input failed, and retry. */}
      {ccFailed && !handOwn && <Failed what="tonight’s forecast" kept="Until it loads, the plan uses your usual nights, and nothing is sent home on a forecast." onRetry={retryCc} />}

      {ccPending ? <ServiceSkeleton /> : <>
      <div className={`${s.strip} ${s.stripSlim}`} role="group" aria-label="Lunch, dinner or the full day">
        <MealCard id="lunch" active={view.meal === 'lunch'} onPick={(id) => { setView({ meal: id }); setSel(null); }} title="Lunch" {...lc} foot={null} />
        <MealCard id="dinner" active={view.meal !== 'lunch' && view.meal !== 'day'} onPick={(id) => { setView({ meal: id }); setSel(null); }} title="Dinner" {...dc} foot={null} />
        {both && <MealCard id="day" active={view.meal === 'day'} onPick={(id) => { setView({ meal: id }); setSel(null); }} title="Full day" big={dayTotal} unit={[lc, dc].some((c) => ['Done', 'Sample', 'Live', 'Typed', 'Overstaffed', 'Busier than forecast', 'Busier than usual'].includes(c.state)) ? 'guests' : 'covers forecast'} foot={null} state={null} />}
      </div>

      {/* The call before the shift leads while there's one to make; once guests are in, the live call below does. */}
      <ShiftCall date={date} meal={meal} back={link?.back} />

      <section className={`${s.hero} ${s[`h_${answer.tone}`] || ''} ${pf ? s.heroPf : ''}`} aria-labelledby="svc-hero" data-agent-here="today" data-agent-label="Go to the decision">
        <div className={s.heroMain}>
          <span className={s.heroKicker}><Icon name={TONE_ICON[answer.tone] || 'Activity'} size={16} />{view.meal === 'day' ? `Full day · ${M.label} now · ` : ''}{answer.kicker}</span>
          {/* The outcome line, unless the problem and the fix beside it already say it (fewer words on the first screen). */}
          {promise && !pf && <p className={s.heroOutcome}><Icon name={role === 'floor' ? 'Users' : role === 'owner' ? 'TrendingUp' : 'Gauge'} size={18} /><span>{promise.text}</span>{promise.money && <Claim k="est" />}</p>}
          <h2 id="svc-hero" className={s.heroTitle} role="status" aria-live="polite">{(() => {
            const m = cut ? clockLabel(cut.at) : null;
            const i = m ? answer.title.lastIndexOf(m) : -1;
            return i < 0 ? answer.title : <>{answer.title.slice(0, i)}<span className={s.mark}>{m}</span>{answer.title.slice(i + m.length)}</>;
          })()}</h2>
          {answer.why && <p className={s.heroSub}>{answer.why}</p>}
          {night?.to && !yes && <span className={s.typedNote}><Icon name="UserPlus" size={14} />{night.to === 'gm' && !mayDecide ? `Approval requested. Your GM is told, with the call${cut ? ` and the time to decide by (${clockLabel(cut.at)})` : ''}.` : `Handed to the ${HANDOFF[night.to]}.`}</span>}
          {showManual && <ManualForm key={`${meal}:${manual?.saved ?? 'new'}`} meal={meal} entry={latest(meal)} nowMin={nowMin} onSave={saveManual} primary={!cut || !!state} />}
          {showManual && manual && <span className={s.typedNote}><Icon name="PenLine" size={14} />Typed by you for {clockLabel(clockMinutes(manual.at))}. One count can’t check sections or breaks. Change a number and save to fix it.</span>}
          {cut && !state && schedLate && <span className={s.typedNote} role="status"><Icon name="TriangleAlert" size={14} />7shifts last updated {schedLate.last}. Check who is on the floor before you approve.</span>}
          {cut && !state && <Held reason={liveHold} />}
          {cut && !state && !mayDecide && (
            <div className={s.heroActions}>
              <span className={s.typedNote} role="note"><Icon name="UserPlus" size={14} />A GM or the owner approves a send-home.</span>
              {mayWrite && !night?.to && <Button variant="secondary" onClick={() => handoff('gm')} disabled={busy}>Request approval</Button>}
            </div>
          )}
          {cut && testClash && <Held reason={`${testClash.short}. ${testClash.say}`} />}
          {cut && !mayDecide && state}
          {cut && mayDecide && (state ?? (
            <div className={s.heroActions}>
              <Button className={s.cta} icon="Check" onClick={approve} disabled={busy || !!liveHold}>{busy ? 'Checking…' : schedLate ? 'Verify staffing first' : `Approve ${clockLabel(cut.at)} send-home`}</Button>
              <Button variant="secondary" onClick={decline} disabled={busy}>Not tonight</Button>
              {!more ? <Button variant="ghost" iconRight="ChevronRight" onClick={() => setMore(true)} aria-expanded={false}>More</Button> : (
                <span className={s.handoff} role="group" aria-label="More choices">
                  <Button size="sm" variant="ghost" icon="Timer" onClick={snooze} disabled={busy}>Ask me in 30 min</Button>
                  <Button size="sm" variant="ghost" icon="UserPlus" onClick={() => handoff('floor')} disabled={busy}>Hand to floor manager</Button>
                  <Button size="sm" variant="ghost" onClick={() => handoff('gm')} disabled={busy}>Hand to GM</Button>
                </span>
              )}
            </div>
          ))}
          {answer.empty && !showManual && mayWrite && <div className={s.heroActions}><Button className={s.cta} iconRight="ArrowRight" onClick={() => cv.go('inputs')}>{own ? 'Add Toast data' : 'Add past services'}</Button></div>}
        </div>
        {pf ? (
          <aside className={`${s.heroSide} ${s.pf}`} aria-label="The problem and the fix">
            <div className={s.prob}>
              <span className={s.pfLabel}><Icon name="TriangleAlert" size={14} />The problem</span>
              <span className={s.pfHead}>{pf.problem.head}</span>
              <span className={s.pfBig}>{pf.problem.big}</span>
              <span className={s.pfFoot}>{pf.problem.foot}{pf.problem.est && <Claim k="est" />}</span>
            </div>
            <div className={s.fix}>
              <span className={s.pfLabel}><Icon name="ShieldCheck" size={14} />{pf.fix.label}</span>
              <span className={s.pfHead}>{pf.fix.head}</span>
              {pf.fix.ba ? <span className={s.ba} aria-label={`${pf.fix.ba[0]} servers, then ${pf.fix.ba[1]}`}><b>{pf.fix.ba[0]}</b><span className={s.baTo} aria-hidden="true">→</span><b className={s.baAfter}>{pf.fix.ba[1]}</b><span className={s.baUnit} aria-hidden="true">servers</span></span> : <span className={s.pfBig}>{pf.fix.big}</span>}
              {pf.fix.ba && <Seats on={pf.fix.ba[0]} need={pf.fix.ba[1]} gone />}
              <span className={s.pfFoot}>{pf.fix.foot}</span>
            </div>
          </aside>
        ) : (L || manual) && !(vit && !cut) ? <aside className={s.heroSide}>
          {cut ? (
            <div className={`${s.sideStack} ${role === 'floor' ? s.sideFlip : ''}`}>
              <div>
                <span className={s.sideLabel}>Labor back tonight</span>
                {impact != null
                  ? <span className={s.impact}>{!own ? <Money id="service-cut">{cvMoney(impact)}</Money> : cvMoney(impact)}</span>
                  : <span className={`${s.impact} ${s.none}`}>—</span>}
                <span className={s.sideFoot}>{impact != null ? <>Potential <Claim k="est" /></> : 'No wage rates yet'}</span>
              </div>
              <div className={s.sideSep} />
              <div>
                <span className={s.sideLabel}>Servers after {clockLabel(cut.at)}</span>
                <span className={s.ba} aria-label={`${before.on} servers, then ${before.need}`}><b>{before.on}</b><span className={s.baTo} aria-hidden="true">→</span><b className={s.baAfter}>{before.need}</b><span className={s.baUnit} aria-hidden="true">servers</span></span>
                <Seats on={before.on} need={before.need} gone />
              </div>
            </div>
          ) : (
            <div className={s.sideStats}>
              {(L ? [['Guests so far', L.so, `${refWord} by now ${Math.round(L.cmp)}`], ['Servers on now', L.serversNow ?? '—', tonightNeed != null ? `${tonightNeed} needed${L.mode === 'cut' && L.at != null ? ` from ${clockLabel(L.at)}` : ''}${tonightNeed > L.needTop ? ' · your minimum' : ''}` : 'no clock-ins']]
                : manual ? [['Guests, your count', manual.covers, manual.typical != null ? `usual by then ${manual.typical}` : 'no history to compare'], ['Servers on', manual.servers ?? '—', manual.need != null ? `${manual.need} needed this hour` : '']]
                  : rows.length ? [[plan.engine ? 'Covers forecast' : 'Usual covers', planTotals(plan).covers, plan.engine ? `likely ${planTotals(plan).low}–${planTotals(plan).high}` : `busiest week ${planTotals(plan).high}`], ['Servers at the peak', Math.max(...rows.map((r) => Math.round(r.servers))), `${Math.max(...rows.map((r) => r.need))} needed`]]
                    : []).map(([k, v, f]) => <div key={k} className={s.sideStat}><span className={s.sideLabel}>{k}</span><span className={`${s.impact} ${v === '—' ? s.none : ''}`}>{v}</span><span className={s.sideFoot}>{f}</span></div>)}
            </div>
          )}
        </aside> : null}
      </section>
      </>}

      {vit && (
        <div className={s.vitals} aria-label={`${M.label} vitals`}>
          {vit.map((v) => (
            <div key={v.label} className={`${s.vital} ${v.tone ? s[`v_${v.tone}`] : ''}`}>
              <span className={s.vitalLabel}><Icon name={v.icon} size={15} />{v.label}</span>
              <span className={`${s.vitalBig} ${v.value === '—' ? s.none : ''}`}>{v.value}</span>
              {v.go ? <button type="button" className={s.linkish} onClick={() => cv.go(v.go)}>{v.foot}</button> : <span className={s.vitalFoot}>{v.foot}</span>}
            </div>
          ))}
        </div>
      )}

      <GuestBrief day={day} meal={meal} people={seesPeople && role !== 'floor'} onGo={cv.go} />

      <div>
        <section className={`cv-card ${s.panel}`}>
          <div className={s.panelHead}>
            <div className={s.chartHead}>
              <h3 className="cv-h4">{chartTitle}</h3>
              {ccNote && <details className={s.ccWhy}><summary><span className={s.ccTag}><Icon name="Activity" size={13} />Covercast</span>Why this forecast<Icon name="ChevronDown" size={14} /></summary><p className={s.ccLine}>{ccNote}</p></details>}
            </div>
            <Seg label="What to show" value={tab} onChange={(k) => setView({ tab: k })} options={[['forecast', 'Forecast', 'TrendingUp'], ['staffing', 'Staffing', 'Users'], ['performance', 'Performance', 'Gauge']]} wide />
          </div>
          {tab === 'forecast' && L ? <GuestsChart L={L} sel={sel != null && sel >= SLOT_FLOOR ? sel : null} onSel={setSel} staffAt={staffAt} usual={L.engine ? 'Covercast forecast' : `Usual ${dayOf(day)}`} refWord={refWord} />
            : tab !== 'forecast' && tRows.length ? <TonightChart rows={tRows} mode={tab === 'staffing' ? 'staff' : 'perf'} sel={selHour} onSel={setSel} rate={plan?.rate ?? null} nowHour={nowHour} callAt={callAt} />
            : rows.length ? <HourChart cc={!!plan?.engine} rows={rows} mode={tab === 'forecast' ? 'covers' : tab === 'staffing' ? 'staff' : 'perf'} sel={selHour} onSel={setSel} cutFrom={callFrom} rate={plan?.rate ?? null} nowHour={nowHour} />
              : <Note icon="Clock">{typed ? `Not enough busy hours yet to plan ${dayOf(day)} ${mealsOf(M)}.` : `No ${M.label.toLowerCase()} history for ${dayOf(day)}s yet.`}{showManual ? ' Type your count in the card above.' : ''}</Note>}
          {stats.length > 0 && <div className={s.stats}>{stats.map(([k, v]) => <div key={k} className={s.stat}><span>{k}</span><b>{v}</b></div>)}</div>}
          {pick == null ? null : (() => {
            const h = rows.find((r) => r.hour === Math.floor(pick / 60));
            const sl = slots.find((r) => r.at === pick);
            return (
              <div className={s.pick} aria-live="polite">
                <b>{sl ? clockLabel(pick) : `${clockLabel(pick)} to ${clockLabel(pick + 60)}`}</b>
                {sl && <span>{sl.served != null ? `${sl.served} served` : `about ${sl.expected} expected (likely ${sl.low}–${sl.high})`} · {refWord} {sl.usual}</span>}
                {h && <span>{plan?.engine ? `${h.usual} covers forecast · up to ${h.busiest}` : `${h.usual} covers usually · up to ${h.busiest}`}</span>}
                {h && <span>{Math.round(h.servers)} on · {h.need} needed{h.spare ? ` · ${h.spare} spare` : h.short ? ` · ${h.short} short` : ''}</span>}
                {h?.perServer != null && <span>{h.perServer} guests per server</span>}
                {h && wage && h.spare ? <span>{cvMoney(h.spare * wage)} of spare labor this hour <Claim k="est" /></span> : null}
                {!h && !sl && <span className="cv-faint">No data for this time.</span>}
                <button type="button" className={s.linkish} onClick={() => setSel(null)}>Clear</button>
              </div>
            );
          })()}
        </section>

      </div>

      {!showDetail ? (
        <button type="button" className={s.moreDetail} onClick={() => setShowDetail(true)}><Icon name="ChevronDown" size={16} />Details: every 15 minutes, hour by hour, {NAMES.guard}, the money, past decisions</button>
      ) : <section className={`cv-card ${s.detail}`}>
        <div className={s.detailHead}>
          <div className={s.tabs} role="tablist" aria-label="Details">
            {detailTabs.map(([k, label]) => <button key={k} role="tab" type="button" aria-selected={view.detail === k} className={`${s.tab} ${view.detail === k ? s.tabOn : ''}`} onClick={() => setView({ detail: k })}>{label}</button>)}
          </div>
          <Button size="sm" variant="secondary" icon="Download" onClick={exportCsv}>CSV</Button>
        </div>
        <div className={s.detailBody} role="tabpanel">
          {view.detail === 'slots' && (slots.length ? (
            <div className={s.tableWrap}><table className="cv-table">
              <thead><tr><th>Time</th><th>{L?.engine ? 'Forecast' : 'Usual'}</th><th>Served</th><th>Expected</th><th>Likely</th></tr></thead>
              <tbody>{slots.map((r) => <tr key={r.at} className={r.at === pick ? s.rowNow : ''} onClick={() => setSel(r.at)}><td>{r.label}</td><td>{r.usual}</td><td>{r.served ?? '—'}</td><td>{r.expected ?? '—'}</td><td>{r.low != null ? `${r.low}–${r.high}` : '—'}</td></tr>)}</tbody>
            </table><p className="cv-xs cv-faint">{L.source === 'sample' ? 'Sample night.' : L.engine ? 'Toast, against Covercast’s forecast.' : `Toast, against your last ${L.nights} ${dayOf(day)}s.`} Guests per 15 minutes. The likely range comes from how far off {L.engine ? 'Covercast' : 'this guess'} was on your own past days{L.calibrated ? '' : ', and is still learning'}.</p></div>
          ) : <Note icon="Clock">The 15-minute view shows while {M.label.toLowerCase()} is live from Toast{mine ? '' : ' (the sample has it for dinner today)'}. The hour-by-hour plan is under Hour by hour.</Note>)}
          {view.detail === 'hours' && (rows.length ? (
            <div className={s.tableWrap}><table className="cv-table">
              <thead><tr><th>Hour</th><th>{plan?.engine ? 'Forecast' : 'Usual'}</th><th>{plan?.engine ? 'Likely up to' : 'Busiest'}</th><th>On</th><th>Needed</th><th>Spare / short</th><th>Per server</th></tr></thead>
              <tbody>{rows.map((r) => <tr key={r.hour} className={selHour === r.hour ? s.rowNow : ''} onClick={() => setSel(r.hour)}><td>{r.label}</td><td>{r.usual}</td><td>{r.busiest}</td><td>{r.servers}</td><td>{r.need}{r.byRule ? ' (your minimum)' : ''}</td><td>{r.spare ? `${r.spare} spare` : r.short ? `${r.short} short` : '—'}</td><td>{r.perServer ?? '—'}</td></tr>)}</tbody>
            </table><p className="cv-xs cv-faint">{plan.engine ? `Covercast’s forecast for this ${dayOf(day)}; ${plan.fromSchedule ? 'servers from tonight’s schedule' : `servers usually on from your last ${plan.weeks} ${dayOf(day)}s${own ? ' in Toast' : mine ? '' : ' (sample)'}`}. “Needed” is sized to the top of Covercast’s likely range` : `Your last ${plan.weeks} ${dayOf(day)}s${own ? ' from Toast' : mine ? ', as you entered them' : ' (sample)'}${plan.fromSchedule ? '; servers from tonight’s schedule' : ''}. “Needed” is sized for the busiest of them`} at your own {plan.rate.toFixed(1)} guests per server-hour, and never below your minimum.</p></div>
          ) : <Note icon="Clock">{typed ? `Not enough busy hours yet to plan ${dayOf(day)} ${mealsOf(M)}.` : `No ${M.label.toLowerCase()} history for ${dayOf(day)}s yet.`}</Note>)}
          {view.detail === 'rules' && (
            <div className={s.rules}>
              <div className={s.block}><span className={s.blockTitle}>{NAMES.guard} · checks before anyone goes home</span>{checks.length ? <Checks checks={checks} /> : <span className="cv-xs cv-faint">No checks without data.</span>}</div>
              <div className={s.block}>
                <span className={s.blockTitle}>Your rules</span>
                <div className={s.fences}>
                  <div className={s.fence}><span className="cv-xs cv-faint">Fewest servers on dinner</span><b>{fences.minDinner}</b></div>
                  <div className={s.fence}><span className="cv-xs cv-faint">Fewest servers otherwise</span><b>{fences.minAny}</b></div>
                  <div className={s.fence}><span className="cv-xs cv-faint">Latest time to send someone home</span><b>{clockLabel(fences.cutBy)}</b></div>
                </div>
                <Button size="sm" variant="ghost" iconRight="ArrowRight" onClick={() => cv.go('fences')}>Change rules</Button>
                <ul className="cv-ul">
                  <li><Icon name="Activity" size={15} />{plan?.engine || L?.engine ? 'Tonight is compared with Covercast’s forecast. The likely range comes from how far off Covercast was on your own past services.' : 'Today is compared with the same weekday on recent weeks. The likely range comes from how far off that guess was on your own past days.'}</li>
                  <li><Icon name="BellOff" size={15} />At most one suggestion and one alert a service, and one send-home a day.</li>
                  <li><Icon name="ShieldCheck" size={15} />Approving puts the step here and on Today. Nothing changes in 7shifts until someone does it, and Toast clock-ins confirm it.</li>
                </ul>
              </div>
            </div>
          )}
          {view.detail === 'money' && (
            <div className={s.money}>
              {cut && impact != null ? (
                <>
                  <span className={s.impact}>{cvMoney(impact)} <Claim k="est" /></span>
                  <span className="cv-sm">{own && wage ? `1 server × ${hl} hour${hoursLeft === 1 ? '' : 's'} (${clockLabel(cut.at)} to close) × ${cvMoney(wage)} an hour, your servers’ average pay from Toast time entries.` : mine ? (wage ? `1 server × ${hl} hour${hoursLeft === 1 ? '' : 's'} (${clockLabel(cut.at)} to close) × ${cvMoney(wage)} an hour.` : '1 server from the send-home time to close.') : 'Sample: 1 server from the send-home time to close, at servers’ average pay.'}</span>
                  <span className="cv-xs cv-faint">Potential only. It’s never counted as saved until the change shows in Toast clock-ins.</span>
                </>
              ) : (
                <span className="cv-sm">{wage ? `No send-home ${isToday ? 'today' : 'planned'}, so no labor to save.` : 'No wage rates in your data, so no dollar figures.'}{rows.some((r) => r.spare) && wage ? ` In this plan, spare server-hours (above what’s needed and your minimum) cost about ${cvMoney(rows.reduce((t, r) => t + r.spare, 0) * wage)}.` : ''}</span>
              )}
            </div>
          )}
          {view.detail === 'past' && (past.length ? (
            <ul className={s.past}>{past.map((p, k) => <li key={k}><b>{p.date}{p.meal ? ` · ${MEALS[p.meal].label}` : ''}</b><span>{p.answer === 'yes' ? `Send 1 home at ${p.at ? clockLabel(clockMinutes(p.at)) : '—'}` : p.answer === 'later' ? 'Decide later' : p.answer === 'no' ? 'Kept everyone on' : 'Send-home call'}{p.to ? ` · handed to the ${HANDOFF[p.to]}` : ''}</span><span className="cv-faint">{outcome(p)}</span></li>)}</ul>
          ) : <Note icon="ListChecks">No decisions yet. Each one shows here with what came of it.</Note>)}
          {view.detail === 'busy' && <DenseService />}
        </div>
      </section>}
    </div>
  );
}

export { CvService };
