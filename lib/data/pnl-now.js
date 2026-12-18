/* The P&L as the day runs (pure): sales, food, labor and what is kept, so far
 * today and so far this week, beside Coversight's call for the whole day and
 * the room's own target. Nothing here waits for month end, and nothing is
 * booked or counted as saved: it is a running read.
 *
 *  - Sales so far: Covercast's call for today, hour by hour, up to now, moved
 *    by tonight's pace once the night has one (the same pace Today and
 *    Service show). Modeled. A day already in the data is Observed.
 *  - Food: sales × the room's food cost rate from its latest week. Modeled.
 *  - Labor: today's shifts × each person's rate for the hours already worked
 *    (Calculated) when the room's schedule has today; else the latest week's
 *    labor for a day, spread over the open hours by the schedule (Modeled).
 *  - Target: what the room kept on average over its last four weeks, as a share of sales.
 * A leg the room's data doesn't hold is null, never zero, and the total then
 * waits for it (the same rule as the week's numbers in lib/data/model.js). */

import { addDays } from './forecast/calendar.js';
import { shiftsOn } from './page/staffing.js';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const dowKey = (iso) => DAYS[new Date(`${iso}T12:00:00Z`).getUTCDay()];
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const round = (x) => (x == null ? null : Math.round(x));
const HOUR = /^(\d{1,2})\s*(am|pm)$/i;
const hourOf = (label) => { const m = HOUR.exec(String(label || '').trim()); if (!m) return null; const h = +m[1] % 12; return m[2].toLowerCase() === 'pm' ? h + 12 : h; };

/** The Monday of the week `iso` falls in. */
export function weekStart(iso) {
  const dow = (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(iso, -dow);
}

/** How much of a day's hourly shape is behind `nowMin` (0 to 1), and the share of open hours gone by. */
export function elapsedOf(hours, nowMin) {
  const open = (hours || []).filter((h) => h.value > 0);
  if (!open.length || nowMin == null) return { sales: 0, time: 0 };
  const total = open.reduce((t, h) => t + h.value, 0);
  let done = 0, time = 0;
  for (const h of open) {
    const part = Math.max(0, Math.min(1, (nowMin - h.hour * 60) / 60));
    done += h.value * part; time += part;
  }
  return { sales: total ? done / total : 0, time: time / open.length };
}

/** Kept after food and labor, and prime cost, from three legs; null when any leg is unknown. */
function legs(net, food, labour) {
  const kept = net == null || food == null || labour == null ? null : net - food - labour;
  return { net: round(net), food: round(food), labour: round(labour), kept: round(kept), prime: net > 0 && food != null && labour != null ? (food + labour) / net : null, keptShare: net > 0 && kept != null ? kept / net : null };
}

/**
 * @param {any} d the derived room
 * @param {{ today: string, nowMin: number|null, cc?: any, pace?: number|null }} opts
 *   pace: tonight's pace in percent against the usual (Today's `tonight()`), applied to the evening hours
 */
export function pnlNow(d, { today, nowMin, cc = null, pace = null }) {
  const needs = [];
  const call = cc?.sales?.days?.find((x) => x.iso === today) || null;
  if (!call) needs.push('A sales forecast for today');
  const foodRate = d?.week?.foodRate ?? null;
  if (foodRate == null) needs.push('Recipe costs');
  // Sales so far: the call's own hours up to now, the evening moved by tonight's pace.
  const factor = Number.isFinite(pace) ? 1 + pace / 100 : 1;
  const hours = call?.hours || [];
  const el = elapsedOf(hours, nowMin);
  const sold = call ? hours.reduce((t, h) => t + h.value * Math.max(0, Math.min(1, (nowMin - h.hour * 60) / 60)) * (h.hour >= 16 ? factor : 1), 0) : null;
  const fullDay = call ? call.value + hours.filter((h) => h.hour >= 16).reduce((t, h) => t + h.value * (factor - 1), 0) : null;

  // Labor: today's shifts when the room's schedule has them; else the latest week's labor for a day, by the schedule's hours.
  const shifts = shiftsOn(d?.room, today);
  let labourSoFar = null, labourDay = null, labourFrom = null;
  if (shifts.length && shifts.every((s) => s.rate > 0)) {
    const worked = (s) => Math.max(0, Math.min(s.end, nowMin ?? 0) - s.start) / 60;
    labourSoFar = shifts.reduce((t, s) => t + worked(s) * s.rate, 0);
    labourDay = shifts.reduce((t, s) => t + ((s.end - s.start) / 60) * s.rate, 0);
    labourFrom = 'shifts';
  } else if (d?.week?.labour != null) {
    const L = d.room?.labour || {};
    const sched = (k) => (Array.isArray(L[k]?.sched) ? L[k].sched.reduce((t, x) => t + x, 0) : null);
    const all = DAYS.map(sched).filter((x) => x != null);
    const mine = sched(dowKey(today));
    const weight = mine != null && all.length === 7 ? mine / mean(all) : 1;
    labourDay = (d.week.labour / 7) * weight;
    // Hours the schedule covers today, else the forecast's open hours.
    const schedHours = (L[dowKey(today)]?.hours || []).map(hourOf).filter((h) => h != null);
    const t = schedHours.length && nowMin != null ? schedHours.reduce((a, h) => a + Math.max(0, Math.min(1, (nowMin - h * 60) / 60)), 0) / schedHours.length : el.time;
    labourSoFar = labourDay * t;
    labourFrom = 'week';
  } else needs.push('Labor cost or a schedule');

  const nowLegs = legs(sold, sold != null && foodRate != null ? sold * foodRate : null, labourSoFar);
  const dayLegs = legs(fullDay, fullDay != null && foodRate != null ? fullDay * foodRate : null, labourDay);

  // The target: the room's own average over its last four whole weeks.
  const rows = (d?.hist?.rows || []).filter((r) => r.net > 0 && r.earned != null).slice(-4);
  const targetShare = rows.length === 4 ? mean(rows.map((r) => r.earned / r.net)) : null;

  // This week so far: days before today from the data when they're in (Observed), else Covercast's call; then today so far.
  const start = weekStart(today);
  const typed = new Map(((d?.inputs?.days?.rows) || []).filter((r) => r?.date && Number.isFinite(r.sales)).map((r) => [r.date, r.sales]));
  const days = [];
  for (let iso = start; iso < today; iso = addDays(iso, 1)) {
    const have = typed.get(iso);
    const c = cc?.sales?.days?.find((x) => x.iso === iso);
    days.push({ iso, net: have ?? c?.value ?? null, from: have != null ? 'data' : c ? 'call' : null });
  }
  const weekNet = days.every((x) => x.net != null) && sold != null ? days.reduce((t, x) => t + x.net, 0) + sold : null;
  const weekLabour = labourSoFar != null && d?.week?.labour != null ? (d.week.labour / 7) * days.length + labourSoFar : null;
  const weekLegs = legs(weekNet, weekNet != null && foodRate != null ? weekNet * foodRate : null, weekLabour);

  return {
    ready: nowLegs.kept != null,
    needs,
    today, nowMin,
    now: { ...nowLegs, claim: 'mod', share: el.sales },
    call: { ...dayLegs, claim: 'mod' },
    target: targetShare == null ? null : { keptShare: targetShare, kept: fullDay != null ? round(fullDay * targetShare) : null, keptSoFar: sold != null ? round(sold * targetShare) : null, weeks: rows.length },
    week: { ...weekLegs, start, days, claim: 'mod' },
    labourFrom,
    pace: Number.isFinite(pace) ? pace : null,
  };
}
