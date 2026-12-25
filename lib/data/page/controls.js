// Giveaways (page id `controls`): what the page shows, read from the derived room (lib/data/model.js deriveRoom).
// Pure: no React, no fetch. The page (components/screens/pages/controls.jsx) draws what this returns, so the
// figures here are the figures on screen, and tests/controls-page.test.js checks them on the sample, on a
// room's typed-in team, on its Toast export files and on a room with nothing yet.
//
// Free food, discounts and orders cancelled after cooking, per person, against a limit set by each person's own
// volume (model.js staffStats). A person over their limit is a reason for a conversation, never an accusation,
// and nothing here is counted as a saving.
import { EXCEPTION_TYPES, controlLimits } from '../model.js';
import { VOID_LAST_WEEK, dataEnd } from '../readers.js';

/** Each kind's name on screen and in a sentence. Never "comps", "voids" or "exceptions" in the owner view. */
export const PLAIN = { postVoid: ['Cancelled after cooking', 'orders cancelled after cooking'], comps: ['Free food', 'free food'], disc: ['Discounts', 'discounts'] };

/** True when the room's Toast upload came without its item file: orders cancelled after cooking are in that file only, so they are unknown, never zero. */
export const cancelsUnknown = (room) => !!room?.fromToast && !(room.fromToast.files || []).includes('items') && !(room.staff || []).some((p) => p.postVoid > 0);
export const CANCELS_NOTE = 'Orders cancelled after cooking aren’t known yet. Add ItemSelectionDetails.csv to your Toast upload to check them.';

const MS_DAY = 864e5;
const shortDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/**
 * The room's giveaways as a share of sales, week by week, from its own Toast weeks (levers.voidWeeks), each
 * labelled with the date its week ends. Null when the room's data is not from Toast or has no such weeks.
 * Labels come from each week's own number, so a week missing in the middle never shifts the dates.
 */
export function toastWeeks(room) {
  const v = room?.levers?.voidWeeks;
  if (!room?.fromToast || !v?.length) return null;
  const end = dataEnd(room);
  const weeks = [...new Set(v.map((x) => x.week))].filter((w) => Number.isInteger(w) && w >= 0 && w <= VOID_LAST_WEEK).sort((a, b) => a - b);
  const rows = weeks.map((w) => {
    const these = v.filter((x) => x.week === w);
    const sales = these.reduce((t, x) => t + x.sales, 0);
    const label = end ? shortDate(new Date(Date.parse(`${end}T00:00:00Z`) - 7 * (VOID_LAST_WEEK - w) * MS_DAY).toISOString().slice(0, 10)) : `Week ${w + 1}`;
    return { label, value: sales > 0 ? (these.reduce((t, x) => t + x.exceptions, 0) / sales) * 100 : null };
  }).filter((r) => r.value != null);
  return rows.length ? { series: rows.map((r) => r.value), labels: rows.map((r) => r.label) } : null;
}

/**
 * The week-by-week chart: the room's Toast weeks, else (a room on its own typed data) only the weeks that hold
 * both sales and giveaways, else the sample's last 13 weeks. `charted` is false with fewer than two weeks, and
 * then there is no limit either.
 */
export function roomWeeks(d) {
  const own = toastWeeks(d.room);
  const typed = !own && !!d.room.ownBase;
  const rows = (d.hist?.rows || []).slice(-13).filter((r) => !typed || Number.isFinite(r.excPct));
  const series = own ? own.series : rows.map((r) => r.excPct);
  const labels = own ? own.labels : rows.map((r) => r.label);
  const charted = series.length >= 2 && series.every((v) => Number.isFinite(v));
  const lim = charted ? controlLimits(series) : { mean: null, ucl: null, lcl: null };
  const last = charted ? series[series.length - 1] : null;
  return { fromToast: !!own, typed, series, labels, charted, lim, last, above: charted && last > lim.ucl };
}

/** How many times everyone else's rate a person's is, rounded; null when there is no base to compare with. */
export function timesOver(rate, base) {
  if (!(base > 0) || !Number.isFinite(rate)) return null;
  return Math.max(1, Math.round(rate / base));
}

/**
 * Everything the page draws, for the kind of giveaway in view (`type`; defaults to the first kind with someone
 * over their limit, else cancelled orders).
 * @param {any} d the derived room
 * @param {'postVoid'|'comps'|'disc'|null} [type]
 */
export function controlsView(d, type = null) {
  const S = d.staff;
  const lead = EXCEPTION_TYPES.find(({ k }) => S.types[k].over)?.k || null;
  const kind = type || lead || 'postVoid';
  /* The call follows the first kind with someone over their limit, whatever the picture is showing. */
  const LT = lead ? S.types[lead] : null;
  const who = LT?.signals[0] || null;
  const times = who ? timesOver(who[`${lead}Rate`], LT.base) : null;
  const rate = (p) => (p[`${kind}Ucl`] > 0 ? p[`${kind}Rate`] / p[`${kind}Ucl`] : 0);
  const people = S.hidden ? [] : [...S.people].sort((a, b) => rate(b) - rate(a));
  const top = people.slice(0, 5);
  const scale = Math.max(0.0001, ...top.map((p) => Math.max(p[`${kind}Rate`] || 0, p[`${kind}Ucl`] || 0))) * 1.08;
  const call = !who ? (S.hidden && S.signalCount ? 'hidden' : 'clear') : lead === 'postVoid' ? 'rule' : 'talk';
  return {
    lead, kind, who, times, call, people, top, scale,
    /* Whether anyone on the team has a figure here at all: with none, the page has nothing to judge. */
    counted: S.hidden ? !!S.counted : S.people.some((p) => p.sales > 0),
    weeks: roomWeeks(d),
    plain: PLAIN,
  };
}

/** The talking points a GM can send themselves for a quiet word (free food or discounts). Words only, from the room's figures. */
export function talkingPoints(room, who, type, T) {
  const what = PLAIN[type][1];
  const pc2 = (v) => `${(v * 100).toFixed(2)}%`;
  return {
    subject: `${room.short}: ${what} with ${who.name}`,
    body: `Talking points for a conversation with ${who.name} (a reason to talk, not an accusation):\n\n• The policy: ${what} need a reason and a manager OK.\n• The numbers: over the last 28 days, ${who.name}'s ${what} ran at ${pc2(who[`${type}Rate`])} of their sales, against the room's ${pc2(T.base)}.\n• The limit for their volume: ${pc2(who[`${type}Ucl`])}.\n• Ask what's driving it (a regular, a menu issue, training) before anything else.\n\nFrom Coversight.`,
  };
}
