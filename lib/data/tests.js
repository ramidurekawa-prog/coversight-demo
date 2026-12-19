// One clock for a test record (teardown P2-05): its length comes from its own
// start and close dates, and the day it is on comes from the sample's (or the
// room's) today. Every page that draws a test's bar or says "day N of M" or
// "week N of M" reads it from here, so a 3-week test never says "of 28" and a
// 6-week one never closes after day 28.
//
// Pure.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = 86_400_000;

/** "Oct 13" (the year of `nowIso`) → ms at UTC midnight; a close earlier in the year than the start rolls over. */
function dateOf(label, year) {
  const m = /^([A-Z][a-z]{2})\s+(\d{1,2})/.exec(String(label || ''));
  if (!m) return null;
  const mi = MONTHS.indexOf(m[1]);
  return mi < 0 ? null : Date.UTC(year, mi, +m[2]);
}

/**
 * Where a running test stands on `nowIso`.
 * @param {{ since?: string, closes?: string }} p
 * @param {string} nowIso  "2026-10-27"
 * @returns {null | { day: number, days: number, pct: number, week: number, weeks: number }}
 */
export function testClock(p, nowIso) {
  if (!p || !nowIso) return null;
  const year = +nowIso.slice(0, 4);
  const start = dateOf(p.since, year);
  let end = dateOf(p.closes, year);
  if (start == null || end == null) return null;
  if (end < start) end = dateOf(p.closes, year + 1);
  const now = Date.parse(`${nowIso}T00:00:00Z`);
  const days = Math.round((end - start) / DAY);
  if (!(days > 0)) return null;
  const day = Math.max(0, Math.min(days, Math.round((now - start) / DAY)));
  const weeks = Math.max(1, Math.round(days / 7));
  return { day, days, pct: Math.round((day / days) * 100), week: Math.max(1, Math.min(weeks, Math.ceil(day / 7))), weeks };
}

/** "3 weeks" / "28 days" said once for a test's length. */
export const testLength = (c) => (c ? (c.days % 7 === 0 ? `${c.days / 7} weeks` : `${c.days} days`) : null);
