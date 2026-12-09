// "Now" for a real group, in the same shape as the sample's pinned moment
// (seed.js NOW: { iso, time, week, label }), read from the real clock in the
// room's time zone. Only the sample keeps its pinned Tuesday, Oct 27, 2026.

import { DEFAULT_TZ, businessDate, zoneOf } from './business-day.js';
const DAY = 864e5;
const fmtDay = (ms, opts) => new Date(ms).toLocaleDateString('en-US', { timeZone: 'UTC', ...opts });

/**
 * @param {Date} [at] @param {string} [tz] @param {number} [startsAt] the location's cutoff hour
 * @returns {{ iso: string, time: string, week: string, label: string }}
 */
export function realNow(at = new Date(), tz = DEFAULT_TZ, startsAt) {
  const zone = zoneOf(tz || DEFAULT_TZ);
  // The business day: before 4 am it is still the night before, as every reader counts it.
  const iso = businessDate(at, zone, startsAt);
  const time = at.toLocaleTimeString('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).toLowerCase();
  const day = Date.parse(`${iso}T12:00:00Z`);
  // The last whole week, Monday to Sunday, before today (the sample's "Week of Oct 19 – 25" on Tue Oct 27).
  const dow = (new Date(day).getUTCDay() + 6) % 7; // Monday 0
  const mon = day - (dow + 7) * DAY, sun = mon + 6 * DAY;
  const sameMonth = fmtDay(mon, { month: 'short' }) === fmtDay(sun, { month: 'short' });
  const week = `Week of ${fmtDay(mon, { month: 'short', day: 'numeric' })} – ${sameMonth ? fmtDay(sun, { day: 'numeric' }) : fmtDay(sun, { month: 'short', day: 'numeric' })}`;
  const label = fmtDay(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  return { iso, time, week, label };
}
