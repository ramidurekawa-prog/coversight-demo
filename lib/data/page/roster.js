/* Building next week's schedule (pure): who works which shift, sized to
 * Covercast's servers-needed by hour and filled from the room's own team.
 *
 *  - Shifts: the need by hour is stacked into shifts (the first server covers
 *    every open hour, the second every hour that needs two, and so on). No
 *    shift is shorter than MIN_SHIFT hours or longer than MAX_SHIFT; a gap of
 *    an hour or less inside one level is worked through, never split.
 *  - People: servers are filled in day order, each shift to the person furthest
 *    under their usual week's hours, never two shifts a day, never a close
 *    followed by an open with less than CLOPEN_REST_HOURS between, and never
 *    past the weekly overtime line while someone else can take it. A shift
 *    nobody can take is left open and said so.
 *  - Other roles keep last week's shifts when the room's schedule has them; the
 *    forecast sizes servers only (it is the need Covercast measures).
 *  - A person's own changes (`edits`, by shift id) are applied last: another
 *    name or nobody, other hours (quarter hours, 1 to 16 hours, 5 am to 3 am),
 *    a short note, a removed shift, or a shift added by hand (`<date>:added:<n>`).
 *    Every warning is worked out after them.
 * Costs are hours × each person's own rate (Modeled: the hours are planned,
 * not worked). Wage rules come from rulesFor() (a summary to confirm with
 * payroll); nothing here types a rate or a rule. Nothing is sent: the
 * approved schedule is exported for 7shifts or printed. */

import { rulesFor, isServerRole } from '../pay-rules.js';
import { addDays } from '../forecast/calendar.js';
import { CLOPEN_REST_HOURS, shiftsOn } from './staffing.js';
import { safeCell } from '../csv.js';

export const MIN_SHIFT = 4;
export const MAX_SHIFT = 8;
export const ROSTER_VERSION = 'roster.v2';
/** Hours a person may set: 5 am to 3 am the next morning, in quarter hours. */
export const DAY_FIRST = 5 * 60;
export const DAY_LAST = 27 * 60;
export const NOTE_MAX = 80;
/** A shift added by hand: "2026-12-21:added:3". */
const ADDED = /^(\d{4}-\d{2}-\d{2}):added:\d{1,3}$/;
const okTimes = (a, b) => Number.isInteger(a) && Number.isInteger(b) && a % 15 === 0 && b % 15 === 0 && a >= DAY_FIRST && b <= DAY_LAST && b - a >= 60 && b - a <= 16 * 60;
const cleanRole = (r) => (typeof r === 'string' && /^[A-Za-z][A-Za-z &/-]{0,29}$/.test(r.trim()) ? r.trim() : null);

const hm = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const r1 = (x) => Math.round(x * 10) / 10;
/** "5 pm", "11:30 am": how a manager says a shift's hours. */
const ampm = (min) => { const h = Math.floor(min / 60) % 24, m = min % 60; return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`; };
/** "Thursday" from "2026-11-05". */
const dayWord = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
const dayIdx = (iso, start) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 864e5);

/**
 * The need by hour, stacked into shifts for one day.
 * @param {{ hour: number, need: number }[]} hours open hours with servers needed
 * @returns {{ start: number, end: number, level: number }[]} whole hours, end exclusive
 */
export function stackShifts(hours) {
  const open = (hours || []).filter((h) => Number.isFinite(h.hour) && Number.isFinite(h.need)).sort((a, b) => a.hour - b.hour);
  if (!open.length) return [];
  const first = open[0].hour, last = open.at(-1).hour + 1;
  const top = Math.max(0, ...open.map((h) => h.need));
  const needAt = new Map(open.map((h) => [h.hour, h.need]));
  const out = [];
  for (let k = 1; k <= top; k++) {
    // Runs of hours that need at least k servers, an hour's gap worked through.
    const runs = [];
    for (let h = first; h < last; h++) {
      if ((needAt.get(h) ?? 0) < k) continue;
      const prev = runs.at(-1);
      if (prev && h - prev.end <= 1) prev.end = h + 1; else runs.push({ start: h, end: h + 1 });
    }
    for (const r of runs) {
      // At least MIN_SHIFT hours: run on to close first, then start earlier.
      let { start, end } = r;
      if (end - start < MIN_SHIFT) { end = Math.min(last, start + MIN_SHIFT); start = Math.max(first, end - MIN_SHIFT); }
      // No longer than MAX_SHIFT: a long run is two shifts, split in the middle.
      if (end - start > MAX_SHIFT) {
        const mid = start + Math.ceil((end - start) / 2);
        out.push({ start, end: mid, level: k }, { start: mid, end, level: k });
      } else out.push({ start, end, level: k });
    }
  }
  return out.sort((a, b) => a.start - b.start || a.level - b.level);
}

/**
 * @param {{
 *   days: { iso: string, weekday?: string, hours: { hour: number, need: number }[] }[],
 *   room: any,
 *   edits?: Record<string, { name?: string|null, start?: number, end?: number, note?: string, removed?: true, role?: string }>,
 * }} opts
 */
export function buildRoster({ days, room, edits = {} }) {
  const law = rulesFor(room?.profile || {});
  const staff = (room?.staff || []).filter((p) => p?.name && p.rate > 0);
  const servers = staff.filter((p) => isServerRole(p.role));
  const people = new Map(staff.map((p) => [p.name, p]));
  const week = (days || []).filter((x) => x?.iso && Array.isArray(x.hours));
  if (!week.length) return { ready: false, needs: 'A guest forecast for next week', shifts: [], days: [], warnings: [] };
  if (!servers.length) return { ready: false, needs: 'Your team list with roles and pay rates', shifts: [], days: [], warnings: [] };
  const start = week[0].iso;

  // Server shifts sized to the need, then filled.
  /** @type {any[]} */
  const shifts = [];
  for (const day of week) {
    stackShifts(day.hours).forEach((s, i) => shifts.push({ id: `${day.iso}:server:${i + 1}`, date: day.iso, role: 'Server', start: s.start * 60, end: s.end * 60, hours: s.end - s.start, src: 'forecast', name: null }));
  }
  const assigned = new Map(servers.map((p) => [p.name, { hours: 0, days: new Map() }]));
  const rest = CLOPEN_REST_HOURS * 60;
  /** A second shift the same day only when the two don't touch and together stay inside MAX_SHIFT (a split shift, said so). */
  const fits = (p, sh, double) => {
    const a = assigned.get(p.name);
    const di = dayIdx(sh.date, start);
    const same = a.days.get(di) || [];
    if (same.length && (!double || same.length > 1)) return false;
    if (same.some((x) => x.start < sh.end + 60 && sh.start < x.end + 60)) return false;
    if (same.reduce((t, x) => t + x.hours, 0) + sh.hours > MAX_SHIFT) return false;
    if (a.hours + sh.hours > law.weekly) return false;
    const lastPrev = (a.days.get(di - 1) || []).reduce((m, x) => Math.max(m, x.end), -Infinity);
    const firstNext = (a.days.get(di + 1) || []).reduce((m, x) => Math.min(m, x.start), Infinity);
    if (sh.start + 1440 - lastPrev < rest) return false;
    if (firstNext + 1440 - sh.end < rest) return false;
    return true;
  };
  const take = (p, sh) => { const a = assigned.get(p.name); const di = dayIdx(sh.date, start); a.hours += sh.hours; a.days.set(di, [...(a.days.get(di) || []), sh]); sh.name = p.name; };
  const under = (p) => (p.hours || 0) - assigned.get(p.name).hours;
  for (const double of [false, true]) {
    for (const sh of shifts) {
      if (sh.name) continue;
      const p = servers.filter((x) => fits(x, sh, double)).sort((a, b) => under(b) - under(a) || a.name.localeCompare(b.name))[0];
      if (p) { take(p, sh); if (double) sh.split = true; }
    }
  }

  // Other roles: last week's shifts, a week on (when the room's schedule has them).
  for (const day of week) {
    shiftsOn(room, addDays(day.iso, -7)).filter((s) => !s.server && s.name).forEach((s, i) => {
      shifts.push({ id: `${day.iso}:${String(s.role || 'staff').toLowerCase().replace(/[^a-z]+/g, '-')}:${i + 1}`, date: day.iso, role: s.role || 'Staff', start: s.start, end: s.end, hours: r1((s.end - s.start) / 60), src: 'last-week', name: s.name });
    });
  }

  // A person's own changes, last: who, the hours, a note, a removed shift or one added by hand.
  const byId = new Map(shifts.map((sh) => [sh.id, sh]));
  for (const [id, e] of Object.entries(edits || {})) {
    if (!e || typeof e !== 'object') continue;
    let sh = byId.get(id);
    if (!sh) {
      const m = ADDED.exec(id);
      if (!m || !week.some((x) => x.iso === m[1]) || !okTimes(e.start, e.end)) continue;
      sh = { id, date: m[1], role: cleanRole(e.role) || 'Server', start: e.start, end: e.end, hours: 0, src: 'added', name: null, edited: true };
      shifts.push(sh); byId.set(id, sh);
    }
    if (e.removed === true) { sh.removed = true; continue; }
    if ('name' in e) { if (e.name === null) { sh.name = null; sh.edited = true; } else if (people.has(e.name)) { sh.name = e.name; sh.edited = true; } }
    if (okTimes(e.start, e.end)) { sh.start = e.start; sh.end = e.end; sh.edited = true; }
    if (typeof e.note === 'string' && e.note.trim()) sh.note = e.note.trim().slice(0, NOTE_MAX);
    sh.hours = r1((sh.end - sh.start) / 60);
  }
  for (let i = shifts.length - 1; i >= 0; i--) if (shifts[i].removed) shifts.splice(i, 1);
  shifts.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.start - b.start || a.role.localeCompare(b.role)));

  // Warnings, worked out on the final schedule.
  const warnings = [];
  const byName = new Map();
  for (const sh of shifts) if (sh.name) (byName.get(sh.name) ?? byName.set(sh.name, []).get(sh.name)).push(sh);
  for (const sh of shifts) if (!sh.name) warnings.push({ kind: 'unfilled', id: sh.id, date: sh.date, say: `${dayWord(sh.date)} ${ampm(sh.start)} to ${ampm(sh.end)}: one ${sh.role.toLowerCase()} shift has nobody on it.` });
  let overtime = 0;
  for (const [name, list] of byName) {
    const p = people.get(name);
    const hours = list.reduce((t, s) => t + s.hours, 0);
    if (hours > law.weekly) { overtime += (hours - law.weekly) * (p?.rate || 0) * law.premium; warnings.push({ kind: 'overtime', name, hours: r1(hours), say: `${name} is down for ${r1(hours)} hours, past the ${law.weekly}-hour week.` }); }
    const perDay = new Map();
    for (const s of list) perDay.set(s.date, [...(perDay.get(s.date) || []), s]);
    for (const [date, xs] of perDay) {
      const h = xs.reduce((t, s) => t + s.hours, 0);
      if (law.daily && h > law.daily) warnings.push({ kind: 'overtime', name, date, hours: r1(h), say: `${name} is down for ${r1(h)} hours on ${dayWord(date)}, past ${law.daily} in a day.` });
      const sorted = [...xs].sort((a, b) => a.start - b.start);
      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].start < sorted[i - 1].end) warnings.push({ kind: 'double', name, date, say: `${name} has two shifts at the same time on ${dayWord(date)}.` });
        else if (law.split && sorted[i].start - sorted[i - 1].end > 60) warnings.push({ kind: 'split', name, date, say: `${name} works a split shift on ${dayWord(date)}. ${law.split}` });
      }
    }
    const sorted = [...list].sort((a, b) => dayIdx(a.date, start) * 1440 + a.start - (dayIdx(b.date, start) * 1440 + b.start));
    for (let i = 1; i < sorted.length; i++) {
      const gap = dayIdx(sorted[i].date, start) * 1440 + sorted[i].start - (dayIdx(sorted[i - 1].date, start) * 1440 + sorted[i - 1].end);
      if (sorted[i].date !== sorted[i - 1].date && gap > 0 && gap < rest) warnings.push({ kind: 'clopen', name, date: sorted[i - 1].date, say: `${name} closes ${dayWord(sorted[i - 1].date)} and opens ${dayWord(sorted[i].date)} with ${r1(gap / 60)} hours between.` });
    }
  }

  // Coverage by hour against the need, and the cost.
  const serverWage = (() => { const h = servers.reduce((t, p) => t + (p.hours || 0), 0); return h ? servers.reduce((t, p) => t + (p.hours || 0) * p.rate, 0) / h : null; })();
  const dayRows = week.map((day) => {
    const mine = shifts.filter((s) => s.date === day.iso);
    const hours = (day.hours || []).map((h) => {
      const on = mine.filter((s) => s.role === 'Server' && s.name && s.start <= h.hour * 60 && s.end > h.hour * 60).length;
      return { hour: h.hour, need: h.need, on, short: Math.max(0, h.need - on), spare: Math.max(0, on - h.need) };
    });
    return {
      iso: day.iso, weekday: day.weekday || null, shifts: mine.length,
      serverHours: mine.filter((s) => s.role === 'Server' && s.name).reduce((t, s) => t + s.hours, 0),
      short: hours.reduce((t, h) => t + h.short, 0), spare: hours.reduce((t, h) => t + h.spare, 0), hours,
    };
  });
  const cost = shifts.reduce((t, s) => t + s.hours * (s.name ? people.get(s.name)?.rate || 0 : 0), 0) + overtime;
  const serverHours = dayRows.reduce((t, x) => t + x.serverHours, 0);
  // The schedule the room runs now, by weekday (room.labour), over the same hours: what building to the forecast changes.
  const L = room?.labour || {};
  const HOUR = /^(\d{1,2})\s*(am|pm)$/i;
  const hourOf = (label) => { const m = HOUR.exec(String(label || '').trim()); if (!m) return null; const h = +m[1] % 12; return m[2].toLowerCase() === 'pm' ? h + 12 : h; };
  const pairs = dayRows.map((x) => {
    const k = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(`${x.iso}T12:00:00Z`).getUTCDay()];
    const v = L[k];
    if (!Array.isArray(v?.sched) || !Array.isArray(v?.hours)) return null;
    return v.hours.reduce((acc, label, i) => { const h = x.hours.find((y) => y.hour === hourOf(label)); return h ? { now: acc.now + v.sched[i], ours: acc.ours + h.on } : acc; }, { now: 0, ours: 0 });
  });
  const change = pairs.every(Boolean) && serverWage ? (() => { const dh = pairs.reduce((t, x) => t + x.ours - x.now, 0); return { hours: r1(dh), value: Math.round(dh * serverWage), claim: 'est' }; })() : null;
  return {
    ready: true, needs: null, version: ROSTER_VERSION,
    week: { start, end: week.at(-1).iso },
    shifts, days: dayRows, warnings,
    serverHours: r1(serverHours), hours: r1(shifts.filter((s) => s.name).reduce((t, s) => t + s.hours, 0)),
    cost: Math.round(cost), overtime: Math.round(overtime), claim: 'mod',
    short: dayRows.reduce((t, x) => t + x.short, 0), unfilled: warnings.filter((w) => w.kind === 'unfilled').length,
    change, law: { where: law.where, weekly: law.weekly, daily: law.daily ?? null, known: law.known },
    people: staff.filter((p) => isServerRole(p.role) || byName.has(p.name)).map((p) => {
      const list = byName.get(p.name) || [];
      const planned = r1(list.reduce((t, s) => t + s.hours, 0));
      return { name: p.name, role: p.role || 'Staff', server: isServerRole(p.role), usual: r1(p.hours || 0), planned, days: new Set(list.map((s) => s.date)).size, over: planned > law.weekly, cost: Math.round(planned * p.rate) };
    }),
  };
}

/** The schedule as CSV rows a scheduling tool (7shifts) imports: one line per shift. */
export function rosterCsv(roster, { room = '' } = {}) {
  const lines = [['Location', 'Date', 'Start', 'End', 'Role', 'Employee', 'Hours', 'Notes']];
  for (const s of roster?.shifts || []) lines.push([room, s.date, hm(s.start), hm(s.end), s.role, s.name || 'Open shift', s.hours, s.note || '']);
  return lines.map((l) => l.map(safeCell).join(',')).join('\n');
}

