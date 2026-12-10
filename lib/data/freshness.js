// What each figure is complete through, and when its source last came in (pure).
//
// One answer per metric, read by Today, Service, Connections and Sous, so a
// page never says "up to date" while last night's sales are missing. Two
// readings per metric:
//   - completeThrough: the last business day the room has the figure for
//     (a closed day counts as known);
//   - lastSucceeded: when the source last delivered (the saved entry's time;
//     a Toast sync rewrites the same entry, so it is the sync's time).
// `dataThrough(room, inputs)` reads them with no clock (the derived room has
// none); `freshness(through, today)` adds the state against a business day.

const LANES = { toast: 'Toast', days: 'Typed in by day', shifts: 'Schedule typed in', services: 'Guests by hour typed in' };

export const METRICS = Object.freeze([
  { k: 'sales', label: 'Sales' },
  { k: 'guests', label: 'Guests' },
  { k: 'labor', label: 'Labor' },
  { k: 'schedule', label: 'Schedule' },
]);

const iso = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s)) ? String(s) : null);
const maxDate = (rows, ok) => rows.filter((r) => iso(r.date) && ok(r)).map((r) => r.date).sort().at(-1) ?? null;
const later = (a, b) => (!a ? b : !b ? a : (a.through ?? '') >= (b.through ?? '') ? a : b);

/**
 * Per metric: { through, at, source }, plus `closedWeekdays` (0 Sunday … 6 Saturday) the room never opens. A sample room (no own data) reads none:
 * its figures run on the sample's own pinned week.
 * @param {any} room @param {Record<string, any>} [inputs]
 */
export function dataThrough(room, inputs = {}) {
  const out = {};
  const t = room?.fromToast;
  if (t?.end) {
    const at = inputs.toast?.at ?? null;
    const files = t.files || [];
    out.sales = { through: t.end, at, source: LANES.toast };
    out.guests = { through: t.end, at, source: LANES.toast };
    if (files.includes('time')) out.labor = { through: t.end, at, source: LANES.toast };
  }
  const days = room?.days || [];
  if (days.length) {
    const at = inputs.days?.at ?? null;
    /* A closed day is known for every figure the room keeps, never a source for one it has never typed. */
    const upTo = (has) => (days.some((r) => !r.closed && has(r)) ? maxDate(days, (r) => r.closed || has(r)) : null);
    const s = upTo((r) => r.sales != null);
    const g = upTo((r) => r.covers != null);
    const l = upTo((r) => r.labor_cost != null || r.labor_hours != null);
    if (s) out.sales = later(out.sales, { through: s, at, source: LANES.days });
    if (g) out.guests = later(out.guests, { through: g, at, source: LANES.days });
    if (l) out.labor = later(out.labor, { through: l, at, source: LANES.days });
  }
  /* The weekdays the room opens: from its own typed days (last 4 weeks, once 3 weeks are in), else the Toast export's. */
  const open = openWeekdaysOf(days.filter((r) => !r.closed && r.sales > 0).map((r) => r.date)) ?? t?.openWeekdays ?? null;
  if (open && open.length && open.length < 7) out.closedWeekdays = [0, 1, 2, 3, 4, 5, 6].filter((wd) => !open.includes(wd));
  /* The live Toast sync's last run: when it failed, every figure it feeds says so, even while its days are complete. */
  if (room?.toastSync?.failing) out.syncFailed = { at: room.toastSync.at ?? null };
  const shifts = room?.shifts || [];
  if (shifts.length) out.schedule = { through: maxDate(shifts, () => true), at: inputs.shifts?.at ?? null, source: LANES.shifts };
  return out;
}

const weekday = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();

/** Weekdays with a trading day in the 28 days up to the newest one, or null while under 3 weeks of days are in. */
export function openWeekdaysOf(dates) {
  const ds = dates.filter(iso).sort();
  if (!ds.length) return null;
  const last = Date.parse(`${ds.at(-1)}T12:00:00Z`);
  if (last - Date.parse(`${ds[0]}T12:00:00Z`) < 20 * 864e5) return null;
  const recent = ds.filter((d) => last - Date.parse(`${d}T12:00:00Z`) < 28 * 864e5);
  return [...new Set(recent.map(weekday))].sort();
}

const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dayLabel = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * Each metric's state on business day `today`:
 *   current: past figures are complete through last night (the schedule: it reaches today);
 *   behind:  the newest day is older than that (says how many days are missing);
 *   failing: complete so far, but the live Toast sync's last run failed;
 *   none:    the room has no source for it.
 * @param {ReturnType<typeof dataThrough>} through @param {string} today YYYY-MM-DD business day
 */
export function freshness(through, today) {
  const yesterday = addDays(today, -1);
  return METRICS.map(({ k, label }) => {
    const r = through?.[k];
    if (!r?.through) return { k, label, state: 'none', through: null, at: null, source: null, missing: null, say: `${label}: no source yet.` };
    const need = k === 'schedule' ? today : yesterday;
    /* Days after the last one in, up to the one needed, leaving out the weekdays the room never opens. */
    const shut = new Set(through?.closedWeekdays || []);
    let missing = 0;
    for (let d = addDays(r.through, 1); d <= need; d = addDays(d, 1)) if (!shut.has(weekday(d))) missing++;
    /* A failed sync is said even with no day missing yet: tonight's numbers will not come in until it is fixed. */
    const failed = !!through?.syncFailed && r.source === LANES.toast;
    const state = missing ? 'behind' : failed ? 'failing' : 'current';
    const say = (state === 'current' || state === 'failing'
      ? `${label} complete through ${dayLabel(r.through)}.`
      : `${label} complete through ${dayLabel(r.through)}: ${missing} day${missing === 1 ? '' : 's'} missing.`)
      + (failed ? ' The last Toast sync failed, so new days are not coming in.' : '');
    return { k, label, state, through: r.through, at: r.at, source: r.source, missing, say };
  });
}

/** The metrics that are behind or whose sync failed, most days missing first: what a page warns about. */
export const behind = (rows) => rows.filter((r) => r.state === 'behind' || r.state === 'failing').sort((a, b) => b.missing - a.missing);

/**
 * The late rows as few sentences as the facts allow: figures that stop on the same day with the same days missing
 * are said once ("Sales, guests and labor complete through Sat, Oct 24: 45 days missing."). The same facts as each
 * row's own `say`, which Sous keeps reading one by one.
 */
export function sayTogether(rows) {
  const groups = [];
  for (const r of rows) {
    const g = groups.find((x) => x.through === r.through && x.missing === r.missing && x.state === r.state);
    if (g) g.rows.push(r); else groups.push({ through: r.through, missing: r.missing, state: r.state, rows: [r] });
  }
  return groups.map((g) => {
    if (g.rows.length === 1) return g.rows[0].say;
    const names = g.rows.map((r, i) => (i === 0 ? r.label : r.label.charAt(0).toLowerCase() + r.label.slice(1)));
    const list = names.length === 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
    const head = g.rows[0].say.indexOf(' complete through ');
    return list + g.rows[0].say.slice(head);
  }).join(' ');
}

