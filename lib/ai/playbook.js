/**
 * What makes each page's agent a specialist: its *line check*. A line check is
 * the list of things a seasoned consultant in that area would look at in any
 * restaurant, run against this room's own data. Each check comes back as
 *   found  : there is something to fix, with what it is worth when the data
 *            can price it, and the fix a consultant would reach for
 *   clear  : looked, nothing to fix
 *   needs  : the agent knows to check it but the room has not given it the
 *            data yet, and it says exactly what is missing
 * A check of kind 'law' is a wage-and-hour or similar rule for where the room
 * is. Rules live in dated, sourced tables (lib/data/labor-law/, read through
 * lib/data/pay-rules.js) for every state, and every city and county with its
 * own rule, so nothing about the sample's rooms is hardcoded. They are
 * summaries, never legal advice, and no pay rate is typed here: a wage is only
 * checked against a rate the tables mark as confirmed.
 *
 * Pure. Every dollar is computed from the derived room and carries a claim.
 */
import { DRIFT_MIN, kitchenStatus } from '../data/page/kitchen.js';
import { money } from '../data/model.js';
import { dataChecks, openingChecks, serviceChecks } from './loop.js';
import { isTippedRole, longDate, rulesFor } from '../data/pay-rules.js';
import { CLOPEN_REST_HOURS, clopens } from '../data/page/staffing.js';
import { creditBook, deliveryDay, dollars } from '../data/receiving.js';
import { demandChecks } from '../data/demand.js';

export { rulesFor };

const $ = (n) => money(Math.round(n));
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

/** Who each specialist is, for the person and for the AI. Pages without an entry have no line check yet. */
export const EXPERT = {
  labour: { topic: 'labor', title: 'Labor specialist', covers: 'overtime, scheduling to demand, wage rules', say: 'On this page you are a restaurant labor consultant: scheduling to real demand, overtime, role mix and wage-and-hour rules. Go for the cheapest fix first (moving hours before cutting or adding them). State a legal rule only if it is in the records, name where it applies, and say it is a summary to confirm with payroll, not legal advice.' },
  purchasing: { topic: 'purchasing', title: 'Purchasing specialist', covers: 'supplier prices, short deliveries, credits, price holds', say: 'On this page you are a restaurant purchasing consultant: catching supplier price increases and short deliveries, asking for credits and price holds, and keeping a second quote in hand.' },
  inventory: { topic: 'stock', title: 'Inventory specialist', covers: 'usage against recipes, counts, portioning', say: 'On this page you are an inventory and waste consultant: telling waste from portioning from mis-rings, starting with a spot count.' },
  menu: { topic: 'menu', title: 'Menu specialist', covers: 'pricing, placement, what each plate earns', say: 'On this page you are a menu engineering consultant: price where demand barely moves, reposition what sells but earns little, one change at a time so it can be tested.' },
  controls: { topic: 'comps', title: 'Controls specialist', covers: 'comps, voids, discounts', say: 'On this page you are a restaurant controls consultant: patterns, never accusations. Never name a person.' },
  channels: { topic: 'delivery', title: 'Delivery specialist', covers: 'what each channel really leaves', say: 'On this page you are a delivery and channels consultant: what each order leaves after food, fees, packaging and refunds.' },
  today: { topic: 'today', title: 'Opening specialist', covers: 'last night, today’s plan, and every decision still open', say: 'On this page you are the sharpest opening manager the restaurant has ever had: before the doors open you know what happened last night against the forecast, what today needs, and which decisions were approved but never made. Close the loop on each one: decided, made, then confirmed by the data. Hold back any decision that rests on data that is behind.' },
  service: { topic: 'service', title: 'Service specialist', covers: 'covers against the floor, the rush, last night’s send-home', say: 'On this page you are a floor operations consultant: staff each hour to the covers Covercast expects (the top of its range, not the middle), fix a short rush before service, plan the send-home at pre-shift, and check the next morning that it happened.' },
  sources: { topic: 'data', title: 'Data specialist', covers: 'fresh feeds, missing days, numbers that look like typos', say: 'On this page you are the restaurant’s data steward: every figure is only as good as the day it came from, so fix stale feeds, fill missing days and question numbers that look like a typo before anyone acts on them. Always give the manual way when a connection is down.' },
  throughput: { topic: 'seats', title: 'Tables specialist', covers: 'full hours, quiet hours, moving guests between them', say: 'On this page you are a front-of-house and local marketing consultant: shape demand to fit the room. Move guests out of a rush into the hour next to it before adding tables or staff, and fill a quiet stretch with one offer aimed at those hours only. Never promote into a full hour, never discount a dish whose cost is rising, and call money potential until a test on the room’s own data shows it.' },
  kitchen: { topic: 'kitchen', title: 'Kitchen specialist', covers: 'ticket times, stations, the bottleneck', say: 'On this page you are a kitchen operations consultant: find the one station holding tickets up before adding people.' },
};

/* ------------------------------------------------------------------ rules */

/**
 * The pay rules a schedule change has to clear where this room is, for the
 * approval sheet. It lists the rules that apply from the tables above; it does
 * not decide whether one is triggered, because that depends on the person's
 * shift. A place with no table gets no rule, only the note to ask payroll.
 * @param {{ state?: string, city?: string }} profile
 * @param {{ sameDay?: boolean }} [change] sameDay: someone is cut or sent home on the day
 */
export function payRuleCheck(profile = {}, { sameDay = false } = {}) {
  const law = rulesFor(profile);
  const where = [law.city, law.known ? law.where : ''].filter(Boolean).join(', ');
  if (!law.known) return { known: false, where: where || 'this location', rules: [], caveat: 'There is no pay-rule table for this location yet. Check the change with your payroll provider before you approve.' };
  const rules = [];
  if (sameDay && law.reporting) rules.push({ id: 'reporting', name: 'Sent home early', text: law.reporting });
  if (law.fairWorkweek) rules.push({ id: 'fair-workweek', name: 'Schedule notice', text: law.fairWorkweek });
  if (law.split) rules.push({ id: 'split', name: 'Split shifts', text: law.split });
  if (law.breaks) rules.push({ id: 'breaks', name: 'Breaks', text: law.breaks });
  rules.push({ id: 'overtime', name: 'Overtime', text: `Overtime starts after ${law.weekly} hours in a week${law.daily ? ` or ${law.daily} in a day` : ''}, so moved hours must not push anyone past it.` });
  return { known: true, where, rules, caveat: `${law.where} rules, summarized. Confirm with your payroll provider before acting.` };
}

/* ------------------------------------------------------------------ labor */

const usd2 = (n) => `$${n.toFixed(2)}`;

/**
 * Every wage on file against the minimum where the room is (lib/data/pay-rules.js
 * wageAt: state, region, county or city, whichever is higher, on today's date).
 * Only a rate the tables mark as confirmed is used to flag anyone; a reported
 * one is said as reported. Tipped staff are held to the tipped cash wage only
 * where the place allows a tip credit and that cash wage is confirmed; where it
 * is not, they are left out and that is said. A size tier is never assumed:
 * someone between the lowest tier and the main rate is "depends on your size".
 * The next scheduled step is checked too, so a raise that starts on January 1
 * shows up before payroll runs.
 */
export function minWageChecks(law, staff, name) {
  const mw = law?.wage;
  if (!law?.known || !mw?.current) return [];
  const caveat = `A summary from the published rate; confirm with your payroll provider before acting.${law.staleSay ? ` ${law.staleSay}` : ''}`;
  const t = mw.current.trusted ? mw.current : mw.sure;
  const place = mw.current.where;
  if (!t) {
    return [{ id: 'min-wage', name: `${place}’s minimum wage`, status: 'needs', say: `${place}’s minimum wage is reported as ${usd2(mw.current.rate)}, but not yet confirmed.`, todo: 'Confirm the rate with the city or your payroll provider.', text: `${law.minWage} I only check wages against a confirmed rate.`, needs: `The confirmed minimum wage for ${place}`, needsGo: 'connect', rule: caveat }];
  }
  const tippedLeftOut = [];
  const floorOf = (s, v) => {
    if (isTippedRole(s.role) && v.tipCredit !== false) {
      if (v.cashTrusted && v.cashFloor != null) return { least: v.cashFloor, main: v.cash };
      tippedLeftOut.push(s);
      return null;
    }
    return { least: v.floor, main: v.rate };
  };
  const pay = (staff || []).filter((s) => s.rate > 0);
  const under = [];
  const maybe = [];
  for (const s of pay) {
    const f = floorOf(s, t);
    if (!f) continue;
    if (s.rate < f.least - 0.005) under.push({ s, owed: f.least });
    else if (s.rate < f.main - 0.005) maybe.push({ s, owed: f.main });
  }
  const first = (s) => String(s.name || 'Someone').split(' ')[0];
  const roles = (xs) => list([...new Set(xs.map((x) => String(x.s.role || 'staff').toLowerCase()))]);
  const n = mw.next;
  const nt = n && (n.trusted ? n : n.sure && n.sure.rate > t.rate ? n.sure : null);
  const nextUnder = nt ? pay.filter((s) => !under.some((u) => u.s === s) && !(isTippedRole(s.role) && nt.tipCredit !== false) && s.rate < nt.floor - 0.005) : [];
  const ahead = nt ? ` From ${longDate(n.from)} the minimum here goes to ${usd2(nt.rate)}${nt === n ? '' : ` (${nt.where}; the local rate is reported, not confirmed)`}${nextUnder.length ? `, and ${plural(nextUnder.length, 'more person', 'more people')} ${nextUnder.length === 1 ? 'is' : 'are'} paid under that` : ''}.` : mw.later ? ` ${mw.later}` : '';
  const left = tippedLeftOut.length ? ` ${plural(tippedLeftOut.length, 'tipped person', 'tipped people')} ${tippedLeftOut.length === 1 ? 'is' : 'are'} not checked, because the tipped cash wage here is not confirmed.` : '';
  const sizeNote = t.tiers.some((x) => x.rate) ? ` Smaller employers may pay less here: ${t.tiers.filter((x) => x.rate).map((x) => `${x.who.charAt(0).toLowerCase()}${x.who.slice(1)}, ${usd2(x.rate)}`).join('; ')}.` : '';
  const raise = 'Raise the base rate in payroll and in the scheduling tool together, so every page prices labor at the new rate.';
  if (under.length) {
    return [{ id: 'min-wage', name: 'Pay under the minimum wage', status: 'found', weight: 400 + under.length, do: `Raise ${list(under.map((u) => first(u.s)))} to at least the minimum`,
      say: `${plural(under.length, 'person', 'people')} at ${name} ${under.length === 1 ? 'is' : 'are'} paid under ${place}’s minimum wage of ${usd2(t.rate)}.`, todo: 'Raise them before the next payroll runs.',
      text: `${plural(under.length, 'person', 'people')} at ${name} ${under.length === 1 ? 'is' : 'are'} paid under the minimum (${usd2(t.rate)}${t.tipCredit && t.cashTrusted ? `, or ${usd2(t.cashFloor)} in cash for tipped staff` : ''}): ${list(under.slice(0, 4).map((u) => `${first(u.s)} (${String(u.s.role || 'staff').toLowerCase()}) at ${usd2(u.s.rate)}`))}${under.length > 4 ? `, and ${under.length - 4} more` : ''}.${ahead}${left}`,
      how: raise, rule: `${law.minWage}${sizeNote} ${caveat}` }];
  }
  if (maybe.length) {
    return [{ id: 'min-wage', name: 'Pay near the minimum wage', status: 'needs', weight: 1,
      say: `${plural(maybe.length, 'person', 'people')} ${maybe.length === 1 ? 'is' : 'are'} paid under ${place}’s main minimum of ${usd2(t.rate)}, which is fine only for a smaller employer.`, todo: 'Check which size of employer you count as.',
      text: `${roles(maybe)} at ${name} ${maybe.length === 1 ? 'is' : 'are'} under ${usd2(t.rate)} but at or above the lowest size tier.${ahead}${left}`, needs: 'How many people the group employs', needsGo: 'team', rule: `${law.minWage}${sizeNote} ${caveat}` }];
  }
  if (!pay.length) return [];
  return [{ id: 'min-wage', name: `${place}’s minimum wage`, status: nextUnder.length ? 'found' : 'clear', weight: nextUnder.length ? 300 + nextUnder.length : 0,
    ...(nextUnder.length ? { do: `Raise ${list(nextUnder.map(first))} before ${longDate(n.from)}`, say: `${place}’s minimum goes to ${usd2(nt.rate)} on ${longDate(n.from)}. ${plural(nextUnder.length, 'person', 'people')} at ${name} ${nextUnder.length === 1 ? 'is' : 'are'} paid under that.`, todo: `Raise them in payroll before ${longDate(n.from)}.`, how: raise } : {}),
    text: `Everyone at ${name} with a wage on file is paid at least ${place}’s minimum of ${usd2(t.rate)}.${ahead}${left}`, rule: `${law.minWage}${sizeNote} ${caveat}` }];
}


function laborChecks(d) {
  const out = [];
  const name = d.profile?.short || d.profile?.name || 'this room';
  const staff = (d.room?.staff || []).filter((s) => s.hours > 0 && s.rate > 0);
  const law = rulesFor(d.profile);
  const caveat = `${law.where} rule, summarized. Confirm with your payroll provider before acting.`;
  const put = (c) => out.push({ kind: 'play', go: 'labour', value: null, unit: '', claim: null, how: '', rule: '', needs: '', weight: 0, ...c });
  if (!staff.length) {
    put({ id: 'hours', name: 'Hours and wages', status: 'needs', text: `${name} has no hours or wages on file, so nothing about labor can be checked yet.`, needs: 'Time entries from your POS or scheduling tool', needsGo: 'inputs' });
    return out;
  }
  const first = (s) => String(s.name || 'Someone').split(' ')[0];

  // 1. Overtime that has not happened yet: the only labor cost that can be removed without cutting anyone's week.
  const coming = staff.filter((s) => s.projected > law.weekly);
  // Where the plan already prices this person's overtime, that figure is used, so every screen says the same number.
  const planned = (s) => (d.plan?.sorted || []).find((c) => c.prevent && c.who === s.name && c.value > 0)?.value;
  const comingCost = coming.reduce((a, s) => a + (planned(s) ?? (s.projected - law.weekly) * s.rate * law.premium), 0);
  const room = staff.filter((s) => !s.projected && s.hours < law.weekly - 4 && coming.some((c) => c.role === s.role));
  put(coming.length ? {
    tags: 'overtime heading tracking', id: 'ot-coming', name: 'Overtime about to happen', do: `Move ${plural(Math.round(coming.reduce((a, s) => a + s.projected - law.weekly, 0)), 'hour')} off ${list(coming.map((s) => `${first(s)}’s`))} week before overtime starts`, status: 'found', say: `${list(coming.map(first))} ${coming.length === 1 ? 'is' : 'are'} about to hit overtime. That costs you ${$(comingCost)} this week.`, todo: `Give ${plural(Math.round(coming.reduce((a, s) => a + s.projected - law.weekly, 0)), 'hour')} to someone who is under ${law.weekly}.`, value: $(comingCost), unit: 'overtime premium avoided this week', claim: 'obs', weight: 100000 + comingCost, // overtime that starts this week leads the labor checks however big the room's other stakes get
    text: `${list(coming.map((s) => `${first(s)} is tracking to ${s.projected} hours`))} this week. Every hour past ${law.weekly} costs time and a half.`,
    how: `Move the extra ${plural(Math.round(coming.reduce((a, s) => a + s.projected - law.weekly, 0)), 'hour')} to someone in the same role who is under ${law.weekly} before the shift is worked. ${room.length ? `${plural(room.length, 'person', 'people')} in the same role at ${name} ${room.length === 1 ? 'has' : 'have'} room.` : ''} This is prevented cost, so it is never counted as saved.`,
    rule: `Overtime starts after ${law.weekly} hours in a week${law.daily ? ` or ${law.daily} in a day` : ''}. ${caveat}`,
  } : { id: 'ot-coming', name: 'Overtime about to happen', status: 'clear', text: `Nobody at ${name} is tracking past ${law.weekly} hours this week.` });

  // 2. Overtime already in the week, and whether the people working it are classified right.
  const over = staff.filter((s) => s.hours > law.weekly);
  const overHours = over.reduce((a, s) => a + s.hours - law.weekly, 0);
  const overCost = over.reduce((a, s) => a + (s.hours - law.weekly) * s.rate * law.premium, 0);
  const roles = [...new Set(over.map((s) => String(s.role).toLowerCase()))];
  put(over.length ? {
    tags: 'overtime salaried exempt classif', id: 'ot-worked', name: 'Hours past 40 last week', do: 'Settle who is working past 40 hours, and how they are paid', status: 'found', say: `${plural(over.length, 'person', 'people')} worked past ${law.weekly} hours last week. If they are hourly, that is overtime.`, todo: 'Check how they are paid, then spread the extra hours.', value: $(overCost), unit: 'overtime premium a week if paid hourly', claim: 'est', weight: 500 + overCost,
    text: `${plural(over.length, 'person', 'people')} worked past ${law.weekly} hours last week (${list(roles)}), ${overHours.toFixed(1)} hours over in total. The wage file shows base pay only, so the premium is estimated.`,
    how: 'Two things to settle. If they are hourly, spread the hours over 40 across the rest of the kitchen. If they are salaried, check that they are classified correctly, because a wrong classification is the most expensive labor mistake a restaurant makes.',
    rule: law.exempt ? `${law.exempt} ${caveat}` : `Overtime starts after ${law.weekly} hours in a week. ${caveat}`,
  } : { id: 'ot-worked', name: 'Hours past 40 last week', status: 'clear', text: `Nobody at ${name} worked past ${law.weekly} hours last week.` });

  // 2b. Closing then opening with too little rest: a schedule check (people quit over it), not a legal rule.
  const named = (d.room?.shifts || []).filter((r) => r?.name);
  if (named.length) {
    // A local rest rule longer than the operating check wins (Berkeley 11 hours, for example).
    const restH = Math.max(CLOPEN_REST_HOURS, law.restHours || 0);
    const cl = clopens(d.room, { restHours: restH });
    const people = [...new Set(cl.map((c) => c.name.split(' ')[0]))];
    const restOf = (m) => `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`;
    put(cl.length ? {
      tags: 'clopen close open rest turnaround schedule fatigue', id: 'clopen', name: 'Closing, then opening', do: `Give ${list(people)} at least ${restH} hours between a close and the next shift`, status: 'found',
      say: `${plural(cl.length, 'time')} on the schedule, someone closes and is back in under ${restH} hours. Tired people quit.`, todo: `Swap ${people.length === 1 ? 'that shift' : 'those shifts'} with someone who is off the night before.`, weight: 150 + cl.length,
      text: `${list(cl.slice(0, 3).map((c) => `${c.name.split(' ')[0]} closes ${c.date} and is back ${restOf(c.restMin)} later`))}${cl.length > 3 ? `, and ${cl.length - 3} more` : ''}.`,
      how: 'Build the schedule so a closer is not the next opener. Where a swap is not possible, ask the person first.',
      rule: law.rest ? `${law.rest} ${caveat}` : '',
    } : { id: 'clopen', name: 'Closing, then opening', status: 'clear', text: `Nobody on ${name}'s schedule closes and comes back within ${restH} hours.` });
  }

  // 3 and 4. Hours against the covers that actually came, from the room's own pace.
  const lab = d.room?.labour;
  const servers = staff.filter((s) => s.role === 'Server');
  const serverRate = mean((servers.length ? servers : staff).map((s) => s.rate));
  const services = [lab?.tue, lab?.sat].filter((s) => s?.sched?.length && s.need?.length === s.sched.length);
  const gaps = services.map((s) => ({
    label: s.label,
    spare: s.sched.reduce((a, x, i) => a + Math.max(0, x - s.need[i]), 0), spareAt: s.hours.filter((_, i) => s.sched[i] > s.need[i]),
    short: s.sched.reduce((a, x, i) => a + Math.max(0, s.need[i] - x), 0), shortAt: s.hours.filter((_, i) => s.need[i] > s.sched[i]),
  }));
  const idle = lab?.kpis?.idle;
  const short = lab?.kpis?.short;
  if (Number.isFinite(idle) && Number.isFinite(short)) {
    const spareSvc = [...gaps].sort((a, b) => b.spare - a.spare)[0];
    const shortSvc = [...gaps].sort((a, b) => b.short - a.short)[0];
    put(idle > 0 ? {
      tags: 'overstaffed idle spare send home early cut', id: 'spare', name: 'Paid hours with nobody to serve', do: `Take ${plural(idle, 'spare server-hour')} out of next week’s schedule`, status: 'found', say: `You are paying for ${plural(idle, 'server-hour')} a week with nobody to serve. That is about ${$(idle * serverRate)} a week, estimated.`, todo: 'Start people later on slow nights. Don’t send them home early: that can cost you extra pay.', value: $(idle * serverRate), unit: 'potential a week', claim: 'est', weight: 300 + idle * serverRate,
      text: `${name} schedules ${plural(idle, 'server-hour')} a week more than its covers need.${spareSvc?.spare ? ` ${spareSvc.label} alone carries ${spareSvc.spare} of them, at ${list(spareSvc.spareAt)}.` : ''}`,
      how: 'Stagger the start times and write shorter shifts into the schedule, instead of sending people home on the night.',
      rule: law.reporting ? `${law.reporting} That is why the fix belongs in the schedule, not on the floor. ${caveat}` : '',
    } : { id: 'spare', name: 'Paid hours with nobody to serve', status: 'clear', text: `${name} is not scheduling more server-hours than its covers need.` });
    put(short > 0 ? {
      tags: 'short understaffed peak busy', id: 'short', name: 'Short at the peak', do: 'Move spare hours to the peak before adding any', status: 'found', say: `You are ${plural(short, 'server-hour')} short a week when you are busiest. Slow tables cost you guests.`, todo: idle > 0 ? 'Move your spare hours to the busy nights first.' : 'Add a short shift at the peak.', weight: 250 + short,
      text: `${name} is ${plural(short, 'server-hour')} a week short when it is busiest.${shortSvc?.short ? ` ${shortSvc.label} is ${shortSvc.short} short, at ${list(shortSvc.shortAt)}.` : ''} Being short at the peak slows turns, and that costs covers.`,
      how: idle > 0 ? `Move before you add: ${Math.min(idle, short)} of the ${short} short hours can come from the ${idle} spare ones at no extra cost.` : 'Add the hours at the peak only, as a short shift.',
    } : { id: 'short', name: 'Short at the peak', status: 'clear', text: `${name} has enough servers on at its peak.` });
  } else {
    put({ id: 'spare', name: 'Hours against covers, by hour', status: 'needs', text: 'I check every hour of the schedule against the covers that actually came, and find the paid hours with nobody to serve and the peaks that are short.', needs: 'Clock-ins by hour (time entries) and covers by hour', needsGo: 'inputs' });
  }

  // 5. Labor as a share of sales against the room's own normal.
  const rows = (d.hist?.rows || []).filter((r) => Number.isFinite(r.labourRate));
  const cur = rows[rows.length - 1];
  const prior = rows.slice(-9, -1);
  // Only when the latest week has labor on file: an older week is never read as last week.
  const latest = (d.hist?.rows || []).filter((r) => Number.isFinite(r.net)).at(-1);
  if (cur && cur === latest && prior.length >= 4) {
    const mu = mean(prior.map((r) => r.labourRate));
    const extra = (cur.labourRate - mu) * cur.net;
    const high = cur.labourRate > mu * 1.03;
    put({
      id: 'rate', name: 'Labor as a share of sales', status: high ? 'found' : 'clear', ...(high ? { value: $(extra), unit: 'above your own normal last week', claim: 'obs', weight: 200 + extra } : {}),
      text: `Labor was ${pct(cur.labourRate)} of sales in the week of ${cur.label}. Over the ${prior.length} weeks before, ${name} averaged ${pct(mu)}. That is hourly wages only: payroll taxes, benefits and salaried managers come on top, so it reads lower than a full labor cost.`,
      how: high ? 'When the share rises, look at sales first: the same schedule on a slower week is the usual cause, and the fix is flexing hours to the forecast, not cutting wages.' : '',
    });
  }

  // 6. Where the labor dollar goes.
  const total = staff.reduce((a, s) => a + s.hours * s.rate, 0);
  const foh = new Set(['Server', 'Bartender', 'Host', 'Busser']);
  const front = staff.filter((s) => foh.has(s.role)).reduce((a, s) => a + s.hours * s.rate, 0);
  const hours = staff.reduce((a, s) => a + s.hours, 0);
  if (d.week?.net > 0 && hours > 0) put({ id: 'mix', name: 'Sales per labor hour', status: 'clear', text: `Each labor hour at ${name} brought in ${$(d.week.net / hours)} of sales last week.${total > 0 && front > 0 && front < total ? ` The kitchen is ${pct((total - front) / total)} of labor cost and the front of house ${pct(front / total)}.` : ''}` });

  // Rules that need punches, schedules or payroll the room has not shared.
  const law_ = (c) => put({ kind: 'law', status: 'needs', needsGo: 'connect', ...c });
  if (!law.known) {
    law_({ id: 'state', name: 'Your state’s wage rules', text: 'Overtime by the day, meal and rest breaks, split shifts and local minimum wages differ by state and city. I check the rules for where each room is.', needs: 'The state and city this room is in', needsGo: 'team' });
  } else {
    if (law.breaks) law_({ tags: 'meal rest break lunch', id: 'breaks', name: 'Meal and rest breaks', say: law.breaksSay, todo: 'Put the break in the schedule. Send me your break punches and I will check every shift.', text: law.breaksPenalty ? `A missed or late break is the most common wage claim in ${law.where} restaurants, and it adds up a shift at a time: at ${name}’s average wage each one costs ${money(mean(staff.map((s) => s.rate)), { cents: true })}.` : `${law.where} sets a break rule. Breaks left off the schedule are the usual way it gets missed.`, rule: `${law.breaks} ${caveat}`, how: law.breaksPenalty ? 'Schedule the break into the shift and have the clock prompt for it. A signed waiver covers shifts of six hours or less.' : 'Schedule the break into the shift and have the clock prompt for it.', needs: 'Break punches from your time clock' });
    if (law.daily) law_({ tags: 'daily overtime double', id: 'daily-ot', name: 'Overtime by the day', say: `In ${law.where}, overtime starts after ${law.daily} hours in one day, not only after ${law.weekly} in a week.`, todo: 'Send me clock-in times by day and I will find it.', text: `Weekly totals hide daily overtime. A cook on ${law.daily === 8 ? 'four ten-hour days' : `a ${law.daily + 1}-hour double`} is under ${law.weekly} for the week and still owed overtime${law.daily === 8 ? ' every day' : ' that day'}.`, rule: `In ${law.where}, overtime starts after ${law.daily} hours in a day${law.doubleAfter ? `, double time after ${law.doubleAfter}` : ''}${law.seventhDay ? ', and the seventh day worked in a row is overtime from the first hour' : ''}.${law.dailyNote ? ` ${law.dailyNote}` : ''} ${caveat}`, needs: 'Clock-in and clock-out times by day' });
    if (law.split) law_({ tags: 'split double shift spread', id: 'split', name: 'Split shifts', say: law.splitSay, todo: law.splitTodo, text: 'Lunch-then-dinner doubles are the usual place this hides.', rule: `${law.split} ${caveat}`, how: law.splitTodo, needs: 'The schedule with start and end times' });
    for (const c of minWageChecks(law, staff, name)) put({ kind: 'law', tags: 'minimum wage tipped tip credit pay rate', ...c });
    if (law.fairWorkweek) law_({ tags: 'schedule notice fair workweek predictab', id: 'fair-week', name: 'Schedule notice', say: `${law.fairWorkweekInfo.place} can require you to post schedules ${law.fairWorkweekInfo.noticeDays === 14 ? 'two weeks' : `${law.fairWorkweekInfo.noticeDays} days`} ahead, if your group is big enough.`, todo: 'Post schedules two weeks out as a habit.', text: law.fairWorkweek, how: 'Post schedules two weeks out as a habit. It also cuts last-minute call-outs.', needs: 'How many people the group employs', rule: `${law.fairWorkweekInfo.place === law.where ? 'State' : 'Local'} rule, summarized. Confirm with your payroll provider before acting.` });
  }
  put({ tags: 'tax credit tips fica', id: 'tip-credit', name: 'Payroll tax credit on tips', say: 'There is a federal tax credit on tips that many restaurants never claim.', todo: 'Ask your accountant if Form 8846 is filed each year.', status: 'needs', text: 'The federal FICA tip credit gives back the employer’s payroll tax on most reported tips. Many independent restaurants never claim it.', how: 'Ask your accountant whether Form 8846 is filed each year. It is a credit, so it comes straight off the tax bill.', needs: 'Reported tips from payroll', needsGo: 'connect' });
  return out;
}

/* ------------------------------------------------------------------ the other specialists */

/**
 * The delivery check: every short delivery is on record (billed against what
 * arrived), so what is owed back is exact. ctx.credits is the room's
 * `receiving.credits` (who asked, what came back); without it every short
 * invoice reads as not asked yet.
 */
function deliveryChecks(d, ctx = {}) {
  const recv = d.recv;
  if (!recv) return [];
  if (!recv.lines.length) {
    return [{ tags: 'short delivery receiving credit weight', id: 'short', name: 'Short deliveries', status: 'needs', say: 'I can catch deliveries that came in short, but nobody is checking them in yet.', todo: 'Tick each invoice line against what arrived, on the Data page.', text: 'Checking each delivery against its invoice at the door catches cases that never came and meat that weighed light. Whatever is short is owed back, to the cent.', needs: 'Deliveries checked at the door: what each invoice line billed and what arrived', needsGo: 'inputs' }];
  }
  const book = creditBook(recv, ctx.credits);
  const open = book.items.filter((i) => i.state === 'open');
  const out = [];
  if (open.length) {
    const names = list([...new Set(open.map((i) => i.vendor))]);
    out.push({
      tags: 'short delivery receiving credit weight missing case', id: 'short', name: 'Short deliveries', do: 'Ask for a credit on each short delivery', status: 'found',
      value: dollars(book.openCents), unit: 'owed back, not asked for yet', claim: 'obs', weight: book.openCents / 100,
      say: `${plural(open.length, 'delivery', 'deliveries')} came in short. ${names} owe${open.length === 1 && !names.includes(' and ') ? 's' : ''} you ${dollars(book.openCents)}.`,
      todo: 'Send each supplier its credit request. It is already written from the invoice.',
      text: `${plural(open.length, 'delivery', 'deliveries')} short, ${dollars(book.openCents)} owed back: ${list(open.map((i) => `${i.vendor} invoice ${i.invoice} (${deliveryDay(i.date)}, ${dollars(i.owedCents)})`))}. Each is billed minus what arrived, at the invoice’s own price.`,
      how: 'Send the request the same day, with the invoice number and what was counted at the door. Suppliers credit a short case far more readily that week than a month later.',
    });
  } else {
    out.push({ id: 'short', name: 'Short deliveries', status: 'clear', text: book.items.length
      ? `Every short delivery has been handled: ${dollars(book.askedCents)} asked for and waiting, ${dollars(book.creditedCents)} credited back.`
      : `All ${plural(recv.invoices.length, 'delivery', 'deliveries')} checked in matched their invoices.` });
  }
  const dups = book.dups.filter((x) => x.state === 'open');
  if (dups.length) {
    const x = dups[0];
    out.push({
      tags: 'duplicate invoice billed twice paid twice', id: 'twice', name: 'Invoice entered twice', do: 'Make sure the invoice is paid once', status: 'found',
      value: dollars(x.billedCents), unit: 'billed again', claim: 'obs', weight: x.billedCents / 100,
      say: `Invoice ${x.invoice} from ${x.vendor} shows up twice. Make sure you only pay it once.`,
      todo: 'Check it against your payments before the next payment run.',
      text: `Invoice ${x.invoice} from ${x.vendor} is entered for ${list(x.dates.map(deliveryDay))}${dups.length > 1 ? `, and ${plural(dups.length - 1, 'other invoice')} too` : ''}. If it is one invoice, paying both would pay ${dollars(x.billedCents)} twice.`,
      how: 'Look it up in your payments. If it was paid twice, ask the supplier to credit the second payment.',
    });
  }
  return out;
}

function purchasingChecks(d, ctx = {}) {
  return [...deliveryChecks(d, ctx), ...priceChecks(d)];
}

/*
 * The check's figure is a part, said as one: only the rises of 10% or more.
 * The whole (every price change, net: `inv.priceLeg`) is what the Supplier
 * prices page and the purchasing consultant lead with; the check's text names
 * it so the two never read as one number (tests/consistency.test.js).
 */
function priceChecks(d) {
  const jumps = (d.inv?.invoices || []).filter((i) => i.pct >= 10 && i.priceLeg > 0);
  const leg = jumps.reduce((a, i) => a + i.priceLeg, 0);
  if (!(d.inv?.invoices || []).length) return [];
  /* On a room's own data, a price move needs an item invoiced at least twice: one line is a price, not a change. */
  const compared = !d.room?.ownBase || (d.room.invoices || []).some((i) => i.lines > 1);
  return [
    !compared
      ? { id: 'jumps', name: 'Price increases of 10% or more', status: 'needs', text: 'One invoice gives each item’s price. A second one for the same items shows which prices moved.', needs: 'Invoice lines for the same items on a later date', needsGo: 'inputs' }
      : jumps.length
      ? { id: 'jumps', name: 'Price increases of 10% or more', do: `Ask for a credit and a price hold on the ${jumps.length === 1 ? 'rise' : `${jumps.length} rises`} of 10% or more`, status: 'found', value: $(leg), unit: `added by ${jumps.length === 1 ? 'that rise' : 'those rises'} over the invoice period`, claim: 'obs', weight: leg, text: `${plural(jumps.length, 'item')} went up 10% or more: ${list(jumps.slice(0, 4).map((i) => `${i.item.toLowerCase()} from ${i.vendor} (${Math.round(i.pct)}%)`))}.${d.inv.priceLeg > 0.5 ? ` Counting every price change, up and down, supplier prices added ${$(d.inv.priceLeg)} over the same 28 days. That is the figure Supplier prices leads with.` : ''}`, how: 'Ask for the credit and a 90-day price hold in the same email. Suppliers agree to a hold far more often than a rollback.' }
      : { id: 'jumps', name: 'Price increases of 10% or more', status: 'clear', text: 'No supplier raised a price by 10% or more on the last invoices.' },
    { id: 'quote', name: 'A second quote on your biggest items', status: 'needs', text: 'A current price from a second supplier is the strongest thing to bring to a price conversation, even if you never switch.', needs: 'A second supplier’s price list', needsGo: 'inputs' },
  ];
}

function inventoryChecks(d) {
  const flagged = d.usage?.flagged || [];
  if (!d.usage) return [];
  return [
    !d.usage.rows?.length
      ? { id: 'over-use', name: 'Used faster than recipes explain', status: 'needs', text: 'A count of what is on the shelf, set against what recipes and sales should have used, shows what is running over.', needs: 'An inventory count', needsGo: 'inputs' }
      : flagged.length
      ? { id: 'over-use', name: 'Used faster than recipes explain', do: 'Count what is running over before the next order', status: 'found', value: $(d.usage.week), unit: 'unexplained a week', claim: 'est', weight: d.usage.week, text: `${plural(flagged.length, 'item')}: ${list(flagged.map((f) => `${f.label.toLowerCase()} (${pct(f.pct)} over)`))}.`, how: 'Count first, then decide. If the count matches, it is portioning, and a scale on the station fixes it. If it does not, it is waste or product leaving, and a waste sheet tells which.' }
      : { id: 'over-use', name: 'Used faster than recipes explain', status: 'clear', text: 'Everything counted is being used at the rate recipes and sales explain.' },
    { id: 'waste-log', name: 'A waste sheet on the line', status: 'needs', text: 'A week of written waste separates spoilage, mistakes and over-prep, which each have a different fix.', needs: 'A waste log', needsGo: 'inputs' },
  ];
}

function menuChecks(d) {
  const menu = d.menu?.menu || [];
  if (!menu.length) return [];
  // A held price move (stale recipe costs, guessed plate cost) is never the suggestion: the first one is the first that can be done.
  const prices = (d.plan?.sorted || []).filter((c) => c.kind === 'price' && c.value > 0 && !c.blocked);
  // The figure is one dish's, not the page's total for every ready change: say which dish.
  const firstDish = prices.length ? menu.find((m) => m.key === prices[0].item) : null;
  const avg = d.menu.cmWeighted;
  const horse = [...menu].filter((m) => m.cm != null && m.cm < avg && m.cat !== 'Bar' && !m.balancing).sort((a, b) => b.units - a.units)[0];
  return [
    prices.length
      ? { id: 'price-room', name: 'Dishes with room on price', do: prices.every((c) => c.own) ? 'Test a small price rise on one of your best earners' : 'Raise one price where demand barely moves', status: 'found', value: $(prices[0].value), unit: `potential a week, from ${firstDish ? `the ${firstDish.name.toLowerCase()}` : 'one dish'}`, claim: prices[0].claim || 'mod', weight: prices[0].value, text: prices.every((c) => c.own) ? `${plural(prices.length, 'dish', 'dishes')} that earn well. There is no price history here yet, so this uses how guests typically respond and a wide range.` : `${plural(prices.length, 'dish', 'dishes')} where demand has barely moved with price here.`, how: 'Raise one at a time, in a small step, so a test can read each. Start where demand moves least.' }
      : { id: 'price-room', name: 'Dishes with room on price', status: 'clear', text: 'No dish has enough price history to show room on price yet.' },
    horse
      ? { id: 'workhorse', name: 'Sells a lot, earns little', status: 'found', claim: 'obs', weight: 1, text: `${horse.name} sold ${horse.units} last week and earns ${money(horse.cm, { cents: true })} a plate after food cost, under the menu’s average of ${money(avg, { cents: true })}.`, how: 'Before touching its price, look at the plate: the portion, the costliest ingredient and the side. Then give its menu spot to a better earner.' }
      : null,
  ].filter(Boolean);
}

function controlsChecks(d) {
  if (!d.staff) return [];
  const n = d.staff.signalCount || 0;
  if (!d.staff.people?.length && !d.staff.counted) return [{ id: 'patterns', name: 'Patterns above the normal range', status: 'needs', text: 'Comps, voids and discounts by person show whether anyone sits above what is normal for their volume.', needs: 'Register exceptions by person, from your POS or typed in', needsGo: 'inputs' }];
  return [n
    ? { id: 'patterns', name: 'Patterns above the normal range', do: 'Look at the register pattern by shift before talking to anyone', status: 'found', claim: 'obs', weight: n, text: `${plural(n, 'pattern')} in comps, voids or discounts sat above what is normal for that person’s volume. A pattern, not proof.`, how: 'Look at it by shift and by who approved it before talking to anyone. A manager code on voids after payment closes the most common gap.' }
    : { id: 'patterns', name: 'Patterns above the normal range', status: 'clear', text: 'Nobody’s comps, voids or discounts are outside the normal range for their volume.' }];
}

function channelsChecks(d) {
  const del = d.chan?.delivery || [];
  const dine = d.chan?.channels?.[0]?.per100;
  if (del.length && [dine, ...del.map((c) => c.per100)].some((x) => x == null)) return [{ id: 'gap', name: 'What delivery leaves against dine-in', status: 'needs', text: 'Delivery sales are on file, but not what each channel costs, so what it leaves cannot be set against dine-in yet.', needs: 'Each channel’s commission and packaging cost, and recipe costs', needsGo: 'inputs' }];
  if (!del.length || !Number.isFinite(dine)) return [];
  const worst = [...del].sort((a, b) => a.per100 - b.per100)[0];
  const togo = (d.chan?.channels || []).filter((c) => c.box && c.orders > 0);
  const est = d.pack?.priced?.standard || 0;
  const box = togo.length ? {
    id: 'packaging', name: 'Packaging priced from your own invoices', do: 'Add what you pay for boxes, bags and cups', status: est ? 'needs' : 'clear', claim: est ? 'est' : 'mod', weight: 1,
    text: est ? `${plural(est, 'packaging supply', 'packaging supplies')} still use a typical case price, so packaging per order is an estimate.` : 'Every packaging supply is priced from your invoices.',
    how: est ? 'Add the to-go box, bag and sauce cup lines from your last supplier invoice, with the count per case.' : '',
    ...(est ? { needs: 'your packaging invoice lines (box, bag, cup prices and the count per case)' } : {}),
  } : null;
  const use = d.pack?.use;
  const over = use && use.rows.length ? {
    id: 'packaging-use', name: 'Packaging bought against what orders need', do: 'Hand out cutlery and napkins only on request', status: use.flagged.length ? 'found' : 'clear', claim: 'est', weight: use.week,
    text: use.flagged.length ? `${use.flagged.map((r) => r.name).join(' and ')} ${use.flagged.length === 1 ? 'goes' : 'go'} out faster than orders need: about ${$(use.week)} a week, estimated.` : 'Packaging bought is in line with what orders need.',
    how: use.flagged.length ? 'Ask “Need cutlery?” on online orders and hand napkins and cutlery out only on request. Pack every bag to the spec.' : '',
  } : null;
  return [box, over, { id: 'gap', name: 'What delivery leaves against dine-in', do: 'Test a delivery menu priced to cover its fee', status: worst.per100 < dine ? 'found' : 'clear', claim: 'obs', weight: dine - worst.per100, text: `${worst.name} leaves about ${$(worst.per100)} of every $100 after food, fees and packaging. Dine-in leaves about ${$(dine)}.`, how: worst.per100 < dine ? 'Price the delivery menu above dine-in so the guest who chooses delivery covers its fee, and test it before rolling it out.' : '' }].filter(Boolean);
}

function kitchenChecks(d) {
  const t = d.room?.tickets;
  if (!t?.bottleneck) return [];
  const top = (t.stations || []).find((s) => s[0] === t.bottleneck);
  // "If it ain't broke, don't fix it": the same rule as the Kitchen speed page, so Sous never suggests a change the page says isn't needed.
  const { status, peak, target } = kitchenStatus(t);
  if (status !== 'watch') {
    return [{ id: 'bottleneck', name: 'The station holding tickets up', do: '', status: 'clear', claim: 'obs', weight: 1, text: peak == null ? 'No Saturday kitchen times yet.' : `The rush is within ${DRIFT_MIN} minutes of the ${target}-minute goal, so nothing on the line needs changing.`, how: '' }];
  }
  return [{ id: 'bottleneck', name: 'The station holding tickets up', do: `Take load off ${String(t.bottleneck).toLowerCase()} at the peak`, status: 'found', claim: 'obs', weight: top?.[1] || 1, text: `${t.bottleneck} is the bottleneck${top ? `: ${top[1]}% of late tickets wait there` : ''}.`, how: t.fix || 'Move one dish off that station at the peak before adding a cook.' }];
}

const CHECKS = { today: openingChecks, service: serviceChecks, sources: dataChecks, labour: laborChecks, purchasing: purchasingChecks, inventory: inventoryChecks, menu: menuChecks, controls: controlsChecks, channels: channelsChecks, kitchen: kitchenChecks, throughput: demandChecks };
const ORDER = { found: 0, needs: 1, clear: 2 };

/**
 * A specialist's line check for a room: every check, things to fix first.
 * @param {string} page the agent's own page id
 * @param {any} d a derived room
 * @returns {{ page: string, title: string, covers: string, checks: any[], found: number, clear: number, needs: number } | null}
 */
export function lineCheck(page, d, ctx = {}) {
  const run = CHECKS[page];
  if (!run || !d) return null;
  const checks = run(d, ctx || {}).map((c) => ({ kind: 'play', go: page, value: null, unit: '', claim: null, how: '', rule: '', needs: '', weight: 0, ...c, id: `${page}:${c.id}`, page }))
    .sort((a, b) => ORDER[a.status] - ORDER[b.status] || b.weight - a.weight);
  if (!checks.length) return null;
  const n = (s) => checks.filter((c) => c.status === s).length;
  return { page, title: EXPERT[page].title, covers: EXPERT[page].covers, checks, found: n('found'), clear: n('clear'), needs: n('needs') };
}

/** Pages whose agent has a line check. */
export const LINE_CHECK_PAGES = Object.keys(CHECKS);

/** Every specialist's checks as facts, so any agent can answer from them and the AI reads them like every other record. */
export function lineCheckFacts(d, ctx = {}) {
  return LINE_CHECK_PAGES.flatMap((page) => (lineCheck(page, d, ctx)?.checks || []).map((c) => ({
    id: `check:${c.id}`, topic: EXPERT[page].topic, kind: c.kind, tags: c.tags || '', label: EXPERT[page].title, go: c.go, ...(c.claim ? { claim: c.claim } : {}),
    status: c.status, weight: c.weight || 0, ...(c.stage ? { stage: c.stage } : {}), ...(c.do ? { do: c.do } : {}), ...(c.held ? { held: true } : {}),
    say: c.say || `${c.text.split(/(?<=[a-z)%\d])\.\s+(?=[A-Z])/)[0].replace(/\.$/, '')}.`, todo: c.todo || (c.how ? `${c.how.split(/(?<=[a-z)%\d])\.\s+(?=[A-Z])/)[0].replace(/\.$/, '')}.` : c.status === 'needs' ? `To check this I need: ${c.needs.charAt(0).toLowerCase()}${c.needs.slice(1)}.` : ''),
    short: c.text.split(/(?<=[a-z)%\d])\.\s+(?=[A-Z])/)[0].replace(/\.$/, '.').replace(/([^.])$/, '$1.'),
    text: [`${c.name}: ${c.text}`, c.value ? `Worth ${c.value} (${c.unit}).` : '', c.how ? `The fix: ${c.how}` : '', c.rule ? `The rule: ${c.rule}` : '', c.status === 'needs' ? `Not checked yet. It needs: ${c.needs}.` : ''].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(),
  })));
}
