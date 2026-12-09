// One "now" for a room, read the same way in the browser and on the server.
// A room on its own data, or one whose schedule or hours were typed in, runs on
// the real clock in its time zone. The sample otherwise
// runs at its own moment (Tuesday, Oct 27, 7:15 pm: seed.js NOW), the moment
// the top bar shows (components/clock.js), so a staffing call on the sample is
// never for a date the top bar says has not come yet, and the server's
// re-check of an approval reads the same day the screen did.
import { onOwnData } from './own.js';
import { clockMinutes, dayOfDate, DEFAULT_TZ, localNow } from './page/service.js';
import { NOW } from './seed.js';

/** The sample's moment: { date, day, minutes }. */
export const sampleNow = () => ({ date: NOW.iso, day: dayOfDate(NOW.iso), minutes: clockMinutes(NOW.time) ?? 19 * 60 + 15 });

/**
 * Whether a room runs on the real clock: it is on its own data, or someone has
 * typed its schedule or guests by hour (those rows carry real dates, even on
 * the sample). The top bar and the staffing call both read this.
 * @param {any} room
 */
export const onRealClock = (room) => onOwnData(room) || (room?.shifts || []).length > 0 || !!room?.serviceOwn?.hours?.length;

/**
 * Today and the minute for a room: the real clock in its time zone (onRealClock), else the sample's moment.
 * @param {any} room @param {Date} [now] @param {string} [tz]
 * @returns {{ date: string, day: string, minutes: number }}
 */
export function roomNow(room, now = new Date(), tz = room?.tz || DEFAULT_TZ) {
  return onRealClock(room) ? localNow(now, tz, room?.dayStartsAt) : sampleNow();
}
