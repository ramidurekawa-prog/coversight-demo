/**
 * Overtime for a POS that sends clock hours with no overtime split (Square, Clover).
 *
 * Plain arithmetic on the room's own time-clock rows and the place's overtime line (`rulesFor(profile)` in
 * ../pay-rules.js: hours a week, and hours a day where the state has a daily rule): Calculated, not read from the
 * POS. Only rows whose 'Overtime Hours' is empty (unknown) are filled; a row the POS split itself is never touched.
 *
 * What it assumes, and says: the pay week runs Monday to Sunday (an employer may set another; then the same hours
 * fall in a different week), every clocked hour counts as worked, and double time is counted as overtime. 'Total
 * Pay' is left as the POS sent it, so the overtime premium is not added to labor cost here.
 *
 * Pure JS.
 */

const hoursOf = (r) => { const n = Number(r['Payable Hours'] || r['Total Hours']); return Number.isFinite(n) && n > 0 ? n : 0; };
/** 'YYYY-MM-DD HH:MM:SS' (the export's local stamp) → its date and the Monday that starts its week. */
function dayAndWeek(stamp) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(stamp || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const back = (d.getUTCDay() + 6) % 7; // Monday = 0
  return { day: m[0], week: new Date(d.getTime() - back * 864e5).toISOString().slice(0, 10) };
}
const r2 = (n) => Math.round(n * 100) / 100;

/**
 * @param {Record<string,string>[]} rows export-shaped time rows (Employee, In Date, Payable Hours, Regular Hours, Overtime Hours)
 * @param {{ weekly?: number, daily?: number|null }} law from rulesFor(profile)
 * @returns {{ rows: Record<string,string>[], filled: number }} new rows; `filled` = rows whose split was worked out here
 */
export function fillOvertime(rows, law) {
  const weekly = Number(law?.weekly), daily = Number(law?.daily) > 0 ? Number(law.daily) : null;
  const list = Array.isArray(rows) ? rows : [];
  if (!(weekly > 0) || !list.some((r) => r && r['Overtime Hours'] === '')) return { rows: list, filled: 0 };
  const out = list.map((r) => ({ ...r }));
  const by = new Map();
  out.forEach((r, i) => {
    const at = dayAndWeek(r['In Date']);
    if (!at || !r.Employee) return;
    const k = `${r.Employee}|${at.week}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push({ i, day: at.day, stamp: String(r['In Date']) });
  });
  let filled = 0;
  for (const shifts of by.values()) {
    shifts.sort((a, b) => a.stamp.localeCompare(b.stamp));
    let weekRegular = 0;
    const dayHours = new Map();
    for (const s of shifts) {
      const r = out[s.i];
      const hours = hoursOf(r);
      if (r['Overtime Hours'] !== '') { // the POS split this one: count its regular hours toward the week and move on
        const ot = Number(r['Overtime Hours']) || 0;
        weekRegular += Math.max(0, hours - ot);
        dayHours.set(s.day, (dayHours.get(s.day) || 0) + hours);
        continue;
      }
      const before = dayHours.get(s.day) || 0;
      dayHours.set(s.day, before + hours);
      // Past the daily line first (where the state has one), then whatever regular time runs past the weekly line.
      const dailyOt = daily ? Math.max(0, before + hours - daily) - Math.max(0, before - daily) : 0;
      const regular = hours - dailyOt;
      const weeklyOt = Math.max(0, weekRegular + regular - weekly) - Math.max(0, weekRegular - weekly);
      weekRegular += regular;
      const ot = r2(Math.min(hours, dailyOt + weeklyOt));
      r['Overtime Hours'] = String(ot);
      r['Regular Hours'] = String(r2(hours - ot));
      filled++;
    }
  }
  return { rows: out, filled };
}
