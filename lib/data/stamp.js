// Reading a stamp off a stored POS row. Its own file, with no imports, so the forecast, the live page and the
// export reader all read a time the same way.
const MS_DAY = 864e5;

/** Toast writes dates as "10/27/26 5:43 PM", "10/27/2026 17:43" or ISO. Returns ms (local wall clock as UTC) or null. */
export function parseToastDate(s) {
  const t = String(s || '').trim();
  if (!t) return null;
  let m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?$/);
  if (m) {
    let [, mo, d, y, h = '0', mi = '0', sec = '0', ap] = m;
    let year = +y; if (year < 100) year += 2000;
    let hour = +h;
    if (ap) { const pm = /p/i.test(ap); if (hour === 12) hour = pm ? 12 : 0; else if (pm) hour += 12; }
    const v = Date.UTC(year, +mo - 1, +d, hour, +mi, +sec);
    return Number.isFinite(v) ? v : null;
  }
  m = t.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
  return null;
}
/** The clock on a stamp, in minutes after midnight, in either form a stored day can hold (Toast's own "12/20/26 7:11 PM" from an upload, "2026-12-20 19:11:00" from the API); null with no time on it. */
export function stampMin(s) {
  const ms = /\d:\d{2}/.test(String(s || '')) ? parseToastDate(s) : null;
  return ms == null ? null : Math.floor((ms % MS_DAY) / 6e4);
}
