// Check the numbers: one finished week of the room's own data beside what the
// restaurant's own POS report says for the same dates. Pure, no React.
//
// The owner reads three figures off their POS report (net sales, guests, labor
// cost) and types them in. Each figure is compared with Coversight's figure for
// the same week, read from the room's own weekly history (lib/data/apply.js puts
// the Toast export or the typed-in days there). Nothing here changes a figure:
// a difference is shown with the likely reasons, and the owner can send it to
// Coversight support from the same card.

const MS_DAY = 864e5;

/** The three figures a POS report carries for a week. `where` is said for a Toast room only. */
export const TIEOUT_FIGURES = Object.freeze([
  { k: 'net', label: 'Net sales', money: true, toast: 'Reports > Sales summary > Net sales' },
  { k: 'covers', label: 'Guests', money: false, toast: 'Reports > Sales summary > Guests' },
  { k: 'labour', label: 'Labor cost', money: true, toast: 'Reports > Labor summary > Total pay' },
]);

const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const label = (s) => new Date(`${s}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * The week to check: the newest week of the room's own data that has its sales,
 * with the dates it covers. Null when the room has no week of its own yet (the
 * sample's weeks are never offered: they are not anyone's POS).
 * @param {object} room a derived room's `room` (d.room)
 * @returns {null | { start: string, end: string, label: string, days: number|null, fromToast: boolean, ours: { net: number, covers: number|null, labour: number|null } }}
 */
export function tieoutWeek(room) {
  // A Toast export carries its own whole business-day week (lib/data/toast.js), cut where Toast's report cuts.
  const t = room?.tieout;
  if (t && /^\d{4}-\d{2}-\d{2}$/.test(String(t.start)) && num(t.net) != null && t.net > 0) {
    // Estimated guests (a POS that sends no count) are not offered to check: the POS report has no figure to match.
    const est = !!room.fromToast?.guestsEstimated;
    return { start: t.start, end: t.end, label: `${label(t.start)} to ${label(t.end)}`, days: num(t.days), fromToast: true, partGuests: t.covers == null, ...(est ? { estGuests: true } : {}),
      ours: { net: Math.round(t.net * 100) / 100, covers: est ? null : num(t.covers), labour: num(t.labour) == null ? null : Math.round(t.labour * 100) / 100 } };
  }
  const rows = (room?.history || []).filter((h) => h.own && /^\d{4}-\d{2}-\d{2}$/.test(String(h.iso || '')) && num(h.net) != null && h.net > 0);
  const w = rows[rows.length - 1];
  if (!w) return null;
  const end = iso(Date.parse(`${w.iso}T00:00:00Z`) + 6 * MS_DAY);
  return {
    start: w.iso, end, label: `${label(w.iso)} to ${label(end)}`, days: num(w.days), fromToast: !!room.fromToast, partGuests: !!w.coversMissing,
    // A week whose guest counts were partly blank is not offered as a guest figure to check: it is known to be short.
    ours: { net: Math.round(w.net), covers: w.coversMissing ? null : num(w.covers), labour: num(w.labour) == null ? null : Math.round(w.labour) },
  };
}

/**
 * One figure, ours beside theirs.
 *   match   to the dollar (money) or the same count (guests)
 *   close   within 1% of the report
 *   off     more than 1% apart
 *   ours    Coversight has no figure for it this week (nothing to compare)
 *   blank   the owner left it empty
 */
export function compareFigure(ours, theirs, { money = true } = {}) {
  const t = num(theirs);
  if (t == null) return { state: 'blank', diff: null, pct: null };
  if (ours == null) return { state: 'ours', diff: null, pct: null };
  const diff = Math.round((ours - t) * 100) / 100;
  const pct = t === 0 ? (ours === 0 ? 0 : 1) : Math.abs(diff) / Math.abs(t);
  const same = money ? Math.abs(diff) < 1 : diff === 0;
  return { state: same ? 'match' : pct <= 0.01 ? 'close' : 'off', diff, pct };
}

/**
 * The likely reasons one figure differs, most likely first, in plain words.
 * `over`: Coversight's figure is above the report.
 */
export function tieoutReasons(k, { over, days = null, fromToast = false } = {}) {
  const pos = fromToast ? 'Toast' : 'your POS';
  const out = [];
  if (days != null && days < 7) out.push(`Coversight has ${days} of the 7 days. Add the missing day${7 - days === 1 ? '' : 's'} on the Data page.`);
  out.push(`Check the report covers exactly these dates. ${fromToast ? 'Toast puts a late check in the business day it closes out.' : 'A late check can land on the next day.'}`);
  if (k === 'net') {
    if (over) out.push(`Refunds or gift card sales: ${pos} may take these off net sales where Coversight's export does not.`);
    else out.push('Voided checks: Coversight leaves them out. A check voided after it was paid can still count in a report.');
    out.push('Service charges: some reports count them in net sales and some do not.');
  } else if (k === 'covers') {
    out.push('Checks with no guest count: Coversight counts them as missing, never as zero guests.');
  } else if (k === 'labour') {
    out.push(over ? 'Breaks or edited time cards: a time entry changed after the export.' : 'Salaried managers or tips paid through payroll are in some labor reports but not in time entries.');
  }
  return out;
}

/**
 * The whole check: each figure's verdict, and one for the week.
 *   all match            every figure the owner typed matches to the dollar
 *   close                none off, at least one within 1%
 *   off                  at least one more than 1% apart
 *   incomplete           net sales not typed yet
 * @param {ReturnType<typeof tieoutWeek>} week
 * @param {{ net?: number|string, covers?: number|string, labour?: number|string }} entered
 */
export function tieoutResult(week, entered = {}) {
  if (!week) return { state: 'incomplete', rows: [] };
  const rows = TIEOUT_FIGURES.map((f) => {
    const ours = week.ours[f.k];
    const c = compareFigure(ours, entered?.[f.k], { money: f.money });
    return { ...f, ours, theirs: num(entered?.[f.k]), ...c, reasons: c.state === 'close' || c.state === 'off' ? tieoutReasons(f.k, { over: c.diff > 0, days: week.days, fromToast: week.fromToast }) : [] };
  });
  const typed = rows.filter((r) => r.state !== 'blank' && r.state !== 'ours');
  // Net sales is the figure everything else rests on: a check without it is not a check.
  const state = !typed.length || rows[0].state === 'blank' ? 'incomplete' : typed.some((r) => r.state === 'off') ? 'off' : typed.some((r) => r.state === 'close') ? 'close' : 'match';
  return { state, rows };
}

/** A saved check still applies only to the week it was made on: a newer week asks again. */
export const tieoutCurrent = (saved, week) => !!(saved && week && saved.week === week.start);
