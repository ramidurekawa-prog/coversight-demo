// One business day for every page, job and reader (pure).
//
// A restaurant's day does not end at midnight: a 1 am bar tab belongs to the
// night before. Every "today", every "minutes into the day" and every
// business date a stamp belongs to is read here, in the location's own time
// zone (rooms carry `tz`; Toast and 7shifts locations carry theirs), so Today,
// Service, Sous, the day loop, the forecast and the readers agree after
// midnight and across the clock changes in March and November.
//
// The cutoff is the location's own when Toast says it: Toast's restaurant
// `general.closeoutHour` (0 to 12) sets its business dates, and the Toast
// lane's stored days already follow it, so "now" on every page follows it too
// (`room.dayStartsAt`, put on the room from the Toast connection). Without
// Toast it is 4 am, a reading convention, not an industry figure; the readers
// of uploaded exports (lib/data/pos/generic.js, lib/data/detail.js,
// lib/data/page/daily.js) keep 4 am, since an export carries no cutoff.

export const DEFAULT_TZ = 'America/Los_Angeles';
/** Hour of the morning a business day starts; earlier stamps belong to the day before. */
export const DAY_STARTS_AT = 4;

/** A location's cutoff: Toast's closeoutHour when it is a whole hour from 0 to 12, else 4 am. */
export const cutoffOf = (h) => (Number.isInteger(h) && h >= 0 && h <= 12 ? h : DAY_STARTS_AT);

const DAY = 864e5;
const zoneOk = new Map();
/** The zone if Intl knows it, else the default (a mistyped zone never throws on a page). */
export function zoneOf(tz) {
  const z = tz || DEFAULT_TZ;
  if (!zoneOk.has(z)) {
    try { new Intl.DateTimeFormat('en-US', { timeZone: z }); zoneOk.set(z, true); } catch { zoneOk.set(z, false); }
  }
  return zoneOk.get(z) ? z : DEFAULT_TZ;
}

/** The wall clock at an instant in a zone: { date, hour, minute, weekday }. */
export function wallClock(at = new Date(), tz = DEFAULT_TZ) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zoneOf(tz), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' })
    .formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour % 24, minute: +p.minute, weekday: p.weekday.slice(0, 3) };
}

const shift = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * The business day at an instant: its date and weekday, the calendar date on
 * the wall, and the minutes into the business day counted from midnight of
 * its date (so 1:30 am after a Tuesday is Tuesday, minute 1530).
 * @param {Date|number|string} [at] @param {string} [tz] @param {number} [startsAt] the location's cutoff hour (cutoffOf)
 * @returns {{ date: string, day: string, calendarDate: string, minutes: number, clock: number }}
 */
export function businessNow(at = new Date(), tz = DEFAULT_TZ, startsAt = DAY_STARTS_AT) {
  const w = wallClock(at, tz);
  const clock = w.hour * 60 + w.minute;
  if (w.hour >= cutoffOf(startsAt)) return { date: w.date, day: w.weekday, calendarDate: w.date, minutes: clock, clock };
  const date = shift(w.date, -1);
  return { date, day: WEEKDAY[new Date(`${date}T12:00:00Z`).getUTCDay()], calendarDate: w.date, minutes: clock + 24 * 60, clock };
}

/** The business date (YYYY-MM-DD) an instant belongs to, in the zone. */
export const businessDate = (at, tz, startsAt) => businessNow(at, tz, startsAt).date;
