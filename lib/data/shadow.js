/**
 * The shadow month: "what we would have saved", run on a restaurant's own
 * past days before it has changed anything.
 *
 * It is free to show because nothing new is computed here. The one figure
 * comes from Covercast's own backtest (lib/data/forecast): the Service page's
 * record (`backtestShiftPulse`, kept on a room's Covercast as `shiftPulse`)
 * priced by `staffingCost()` in lib/data/forecast/decisions.js, on days the
 * sizing was not fit on, against the usual rule (servers sized to the busiest
 * of 4 recent weeks). This file adds those results up, turns the scored
 * window into a week, and says it in plain words.
 *
 * Honesty rules:
 *  - Every figure is Simulated (decisions.js's own claim). Nothing here is
 *    saved, verified or billed: only a test (lib/data/pilot.js) proves it.
 *  - One source: a lever gets a line only when the existing code computes a
 *    saving for it from this room's data. Today that is staffing. Prep is
 *    sized by decisions.js (`prepPlan`) but its saving is only ever read from
 *    logged services (`pilotReport`, Observed), so it has no line here. Every
 *    other lever is listed under `cannotSay` with what it needs.
 *  - The low and high ends are the same past days priced by the same function
 *    one sizing step leaner and one step safer. No range is typed.
 *  - What other restaurants found (`shadowCompare`) is words beside a lever.
 *    It is never this room's dollars and never joins a total.
 *
 * Pure JS (no React): screens, Sous and tests import it.
 */
import { CONSULTANTS } from '../ai/casebook.js';
import { playbookSay } from '../ai/network.js';
import { PRIVATE_LEVERS } from '../ai/record.js';
import { daysBetween } from './forecast/calendar.js';
import { MIN_PER_ARM, staffingCost } from './forecast/decisions.js';
import { OLD_WEEKS } from './forecast/shift-pulse.js';
import { money } from './model.js';

export const SHADOW_VERSION = 'shadow-1';
/** The shadow month: the scored past days have to cover at least this many weeks. */
export const SHADOW_WEEKS = 4;
/** The claim on every figure here: the one decisions.js puts on a backtest saving. */
export const SHADOW_CLAIM = 'Simulated';
/**
 * Days of history with covers by hour before the report can show a month.
 * Taken from what the forecast code needs: backtestShiftPulse fits the sizing
 * on the first half of the days it can score and prices the second half, so a
 * month priced needs two months scored (2 × SHADOW_WEEKS weeks), and a day is
 * only scored once the usual rule has two earlier same weekdays to average
 * (engine.js usualSlots), which is two more weeks. (The backtest itself
 * returns nothing under 21 days with hours.)
 */
export const SHADOW_MIN_DAYS = (2 * SHADOW_WEEKS + 2) * 7;

const SERVICE_KEYS = /** @type {const} */ (['lunch', 'dinner']);
const $ = (n) => money(Math.round(n));
/** An hourly cost as entered: cents kept when it has them. */
const hourly = (n) => money(n, { cents: !Number.isInteger(n) });
const CAVEATS = [
  'This is a simulation on your past days. Nothing here is saved or billed until a test proves it.',
  'It prices past days at the costs you entered. A different cost for an hour short of a server changes the figure.',
];
/** What each lever with no simulation needs before it can have a figure. */
const NEEDS = {
  Menu: 'Past days cannot show how guests would have reacted to a different price. It takes a price test on your own menu.',
  Purchasing: 'Past days cannot show what a supplier would have agreed to. It takes a change with a supplier, then a test.',
  Inventory: `Prep and ordering are sized from the forecast, but the saving is only read from logged services. Log waste and items that ran out for ${MIN_PER_ARM} services each way.`,
  Controls: 'Past days cannot show what a new rule on comps and voids would have stopped. It takes a test on your own days.',
  Throughput: 'Past days cannot show how many more guests would have been seated. It takes a test on your own days.',
  Kitchen: 'Past days cannot show how a change on the line would have gone. It takes a test on your own days.',
  Channels: 'Past days cannot show how delivery guests would have reacted. It takes a test on your own orders.',
};

/** Weeks the priced half of the backtest covers: calendar weeks when the last day is known, else scored days ÷ 7. */
function scoredWeeks(sp, through) {
  if (!sp?.days) return null;
  // backtestShiftPulse fits on the first floor(days / 2) scored days and prices the rest.
  const scored = sp.days - Math.floor(sp.days / 2);
  const span = sp.scoredFrom && through && through >= sp.scoredFrom ? daysBetween(sp.scoredFrom, through) + 1 : null;
  return { days: scored, weeks: (span ?? scored) / 7, from: sp.scoredFrom ?? null, through: span ? through : null };
}

/** One service from staffingCost(), with the same days priced one sizing step either side. */
function servicePart(service, staffing, costs) {
  const at = staffingCost(staffing, costs);
  if (!at) return null;
  const i = staffing.curve.findIndex((c) => c.p === at.point);
  const beside = [i - 1, i + 1].map((j) => staffing.curve[j]).filter(Boolean)
    .map((c) => staffingCost({ curve: [c], old: staffing.old }, costs)?.saved).filter(Number.isFinite);
  return { service, claim: at.claim, saved: at.saved, savedLow: Math.min(at.saved, ...beside), savedHigh: Math.max(at.saved, ...beside), point: at.point, hours: at.hours, covercast: at.covercast, old: at.old };
}

/**
 * The shadow report for one room.
 * @param {any} d  a derived room (deriveRoom)
 * @param {{ forecast?: any, costs?: { shortHour: number, idleHour: number } | null }} [opt]
 *   forecast: the room's Covercast (covercastRoom(...) or loadForecast(...).forecast).
 *   costs: what a short and an idle server-hour cost; defaults to the ones the room entered (forecast.costs).
 */
export function shadowReport(d, { forecast = null, costs = null } = {}) {
  const sp = forecast?.shiftPulse ?? null;
  const win = scoredWeeks(sp, forecast?.covers?.through ?? null);
  const enough = !!win && win.weeks >= SHADOW_WEEKS;
  const base = { version: SHADOW_VERSION, weeks: SHADOW_WEEKS, claim: SHADOW_CLAIM, room: d?.profile?.short ?? d?.profile?.name ?? null };
  if (!enough) {
    const have = win ? ` ${Math.floor(win.weeks * 10) / 10} weeks can be scored so far.` : '';
    return {
      ...base, enough: false,
      need: `Not enough history yet. This needs about ${SHADOW_MIN_DAYS / 7} weeks of past days with covers by hour.${have}`,
      window: null, costs: null, lines: [], total: null, month: null, cannotSay: [],
      caveats: [CAVEATS[0]],
    };
  }
  const use = costs?.shortHour > 0 && costs?.idleHour > 0 ? { shortHour: costs.shortHour, idleHour: costs.idleHour }
    : forecast?.costs?.shortHour > 0 && forecast?.costs?.idleHour > 0 ? { shortHour: forecast.costs.shortHour, idleHour: forecast.costs.idleHour } : null;
  const lines = [];
  const cannotSay = [];
  const weekly = (x) => Math.round(x / win.weeks);

  // Labor: servers by service, from the backtest's record.
  const parts = use ? SERVICE_KEYS.map((sv) => servicePart(sv, sp.staffing?.[sv], use)).filter(Boolean) : [];
  const saved = parts.reduce((t, p) => t + p.saved, 0);
  if (!Object.keys(sp.staffing || {}).length) {
    cannotSay.push({ lever: 'Labour', title: 'Servers by service', why: 'no_staffing', needs: 'Covers and servers by hour for past services, so we know how many guests a server handles here.' });
  } else if (!use) {
    cannotSay.push({ lever: 'Labour', title: 'Servers by service', why: 'no_costs', needs: 'What an hour short of a server costs you, and what an idle server-hour costs. Enter both and this fills in.' });
  } else if (!parts.length || saved <= 0) {
    cannotSay.push({ lever: 'Labour', title: 'Servers by service', why: 'no_saving', needs: 'On your past days, sizing servers from the forecast did not cost less than your usual rule at the costs entered. There is no saving to show.' });
  } else {
    const low = weekly(parts.reduce((t, p) => t + p.savedLow, 0));
    const high = weekly(parts.reduce((t, p) => t + p.savedHigh, 0));
    lines.push({
      lever: 'Labour', title: 'Servers by service', claim: parts[0].claim,
      saved, weekly: weekly(saved), weeklyLow: low, weeklyHigh: high,
      services: parts,
      basis: `Covercast sized servers for each ${parts.map((p) => p.service).join(' and ')} hour on ${win.days} past days it was not fit on. Hours short and server-hours idle were priced at ${hourly(use.shortHour)} and ${hourly(use.idleHour)} an hour, against servers sized to the busiest of ${OLD_WEEKS} recent weeks. The low and high ends are the same days sized one step leaner and one step safer.`,
    });
  }
  for (const c of CONSULTANTS) if (c.lever !== 'Labour' && NEEDS[c.lever]) cannotSay.push({ lever: c.lever, title: c.area.charAt(0).toUpperCase() + c.area.slice(1), needs: NEEDS[c.lever] });

  const total = lines.length ? { weekly: lines.reduce((t, l) => t + l.weekly, 0), weeklyLow: lines.reduce((t, l) => t + l.weeklyLow, 0), weeklyHigh: lines.reduce((t, l) => t + l.weeklyHigh, 0) } : null;
  return {
    ...base, enough: true, need: null,
    window: win, costs: use, lines, total,
    // The shadow month: the weekly figures × SHADOW_WEEKS. Still Simulated.
    month: total ? { point: total.weekly * SHADOW_WEEKS, low: total.weeklyLow * SHADOW_WEEKS, high: total.weeklyHigh * SHADOW_WEEKS } : null,
    cannotSay,
    caveats: lines.length ? CAVEATS : [CAVEATS[0]],
  };
}

/**
 * What restaurants like this one found, per lever in the report. Words only:
 * nothing here is this room's dollars and nothing joins the report's totals.
 * Returns null while the network playbook is off.
 * @param {any} report  shadowReport(...)
 * @param {any} book    lib/ai/network.js playbook(...)
 */
export function shadowCompare(report, book) {
  if (!report || !book?.on) return null;
  const levers = [...(report.lines || []), ...(report.cannotSay || [])].map((l) => l.lever);
  const lines = [...new Set(levers)].filter((lever) => !PRIVATE_LEVERS.includes(lever) && book.levers?.[lever])
    .map((lever) => ({ lever, text: playbookSay(book.levers[lever]) }));
  if (!lines.length) return null;
  return { lines, note: 'This is what happened at other restaurants. It is not your dollars and is not added to anything above.' };
}

const range = (t) => (t.weeklyLow <= 0 ? `up to about ${$(t.weeklyHigh)} a week`
  : t.weeklyLow === t.weeklyHigh ? `about ${$(t.weeklyHigh)} a week` : `between ${$(t.weeklyLow)} and ${$(t.weeklyHigh)} a week`);

/**
 * Why there is no figure, said and with the one thing to do about it. The
 * reason is the labor line's own (`cannotSay[].why`): a cost that was never
 * entered, no record of servers by hour, or past days that show no saving.
 * Only the first asks for a cost.
 */
const NO_FIGURE = {
  no_costs: { say: 'I cannot put a number on your past days yet. I need what an hour short of a server costs you.', todo: 'Enter what an hour short of a server costs you.' },
  no_staffing: { say: 'I cannot put a number on your past days yet. I need covers and servers by hour for past services.', todo: 'Add covers and servers by hour on Data.' },
  no_saving: { say: 'On your past days, sizing servers from the forecast did not cost less than your usual rule. There is no saving to show.', todo: 'Nothing to do. I check again as new days come in.' },
};
/** Why the report has no total: 'no_costs', 'no_staffing' or 'no_saving'. Null when it has one, or not enough history. */
export function shadowWhyNot(report) {
  if (!report?.enough || report.total) return null;
  const why = (report.cannotSay || []).find((c) => c.lever === 'Labour')?.why;
  return NO_FIGURE[why] ? why : 'no_saving';
}

/** The report in one or two short spoken sentences. */
export function shadowSay(report) {
  if (!report) return '';
  if (!report.enough) return report.need;
  if (!report.total) return NO_FIGURE[shadowWhyNot(report)].say;
  return `On your past days, sizing servers from the forecast would have cost ${range(report.total)} less than your usual rule. That is simulated, not saved.`;
}

/** The report as a record Sous answers from. */
export function shadowFact(report) {
  if (!report) return null;
  const at = report.room ? ` at ${report.room}` : '';
  // Filed with the tests that would prove it: a simulation is never the answer to "what have we saved".
  const fact = { id: 'shadow', topic: 'tests', label: 'What we would have saved', go: 'proof' };
  if (!report.enough) return { ...fact, text: `What we would have saved${at}: ${report.need}`, say: shadowSay(report), todo: 'Keep your covers by hour coming in. This fills in on its own.' };
  const missing = report.cannotSay.length ? ` No figure yet for: ${report.cannotSay.map((c) => c.title.toLowerCase()).join(', ')}.` : '';
  if (!report.total) {
    const labor = report.cannotSay.find((c) => c.lever === 'Labour');
    return { ...fact, text: `What we would have saved${at}: no figure yet. ${labor?.needs ?? ''}${missing} ${CAVEATS[0]}`.replace(/\s+/g, ' ').trim(), say: shadowSay(report), todo: NO_FIGURE[shadowWhyNot(report)].todo };
  }
  const t = report.total;
  return {
    ...fact, claim: report.claim,
    text: `What we would have saved${at}, simulated on your own past days: ${range(t)} (about ${$(t.weekly)} a week at the sizing used, ${range({ weeklyLow: t.weeklyLow * report.weeks, weeklyHigh: t.weeklyHigh * report.weeks }).replace(' a week', '')} over ${report.weeks} weeks). ${report.lines.map((l) => `${l.title}: ${l.basis}`).join(' ')}${missing} ${CAVEATS[0]}`.replace(/\s+/g, ' ').trim(),
    say: shadowSay(report),
    todo: 'Start a test on servers by service to prove it.',
  };
}
