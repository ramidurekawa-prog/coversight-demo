// What to fix, found in a real restaurant's own data. The sample's rooms carry
// written findings (seed `room.candidates`); a room on its own data
// (lib/data/empty.js, `room.ownBase`) gets these instead, one detector per
// lever, each turning the room's own rows into a finding spec of a shape
// `valueCandidates` (model.js) already values: vendor, usage, voids, comps,
// trim, markup, or fixed (a figure the detector priced itself, or nothing yet).
//
// Every spec carries:
//   id, kind, lever, title, why     what it is, in owner language
//   claim                           'est' or 'mod', never Bookable
//   p, persist, hours               the plan's odds, how long it lasts, manager time
//   needs                           the input it rests on: when that feed is
//                                   not current the finding is held (heldReason)
//   testLever                       the Proof test that reads it, where one does
//   own: true, detector             which detector made it
//
// Rules every detector keeps:
//   - a pattern by day or hour needs the room's usual-night rule: at least
//     MIN_SAME_WEEKDAYS earlier nights of the same weekday;
//   - a feed that is stale holds the finding (via `needs`), never fires it as ready;
//   - no person is named in a title or reason: names stay on the pages that
//     may show them (staff privacy by role);
//   - every figure is read from the room's rows, never typed.
//
// Pure.
import { kitchenStatus } from './page/kitchen.js';
import { demandChecks } from './demand.js';
import { rulesFor } from './pay-rules.js';
import { DAY_NAME } from './page/throughput.js';
import { trimWindow } from './model.js';

/** The usual-night rule: a pattern on a weekday needs at least 3 earlier nights of that weekday. */
export const MIN_SAME_WEEKDAYS = 3;

/** The ids a room's own findings can take, so every one has a route (allFindingIds). */
export const OWN_FINDING_IDS = ['own-vendor', 'own-usage', 'own-voids', 'own-comps', 'own-trim', 'own-ot-worked', 'own-delivery', 'own-kitchen', 'own-fill', 'own-shift', 'own-workhorse'];

const r1 = (x) => Math.round(x * 10) / 10;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const lower = (s) => String(s).toLowerCase();
const DAY_OF = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
const WEEKDAY_OF_ISO = (iso) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${iso}T12:00:00Z`).getUTCDay()];

/* ------------------------------------------------------------------ purchasing */

/** Supplier price rises of 10% or more on items invoiced at least twice: the line check's "jumps", as a call to make. */
export const VENDOR_MIN_PCT = 10;
function vendorSpec(room, { invS }) {
  const compared = new Set((room.invoices || []).filter((i) => i.lines > 1).map((i) => i.item));
  const rises = (invS?.invoices || []).filter((r) => compared.has(r.item) && r.pct >= VENDOR_MIN_PCT && r.priceLeg > 0).sort((a, b) => b.priceLeg - a.priceLeg).slice(0, 2);
  if (!rises.length) return null;
  const vendors = [...new Set(rises.map((r) => r.vendor).filter(Boolean))];
  return {
    id: 'own-vendor', detector: 'vendor', kind: 'vendor', skus: rises.map((r) => r.item), lever: 'Purchasing', needs: 'invoices',
    title: `Ask ${vendors.length === 1 ? vendors[0] : 'your suppliers'} for a credit and price hold on ${list(rises.map((r) => lower(r.item)))}`,
    p: 0.7, persist: 'holds', hours: 0.75, claim: 'est',
    why: `${list(rises.map((r) => `${lower(r.item)} went up ${Math.round(r.pct)}%${r.vendor ? ` at ${r.vendor}` : ''}`))} on your own invoices. Suppliers usually give back about {share} of a rise when asked with the invoices in hand, so this is an estimate.`,
  };
}

/* ------------------------------------------------------------------ inventory */

function usageSpec(room, { usageS }) {
  const flagged = [...(usageS?.flagged || [])].filter((r) => r.dollars > 0).sort((a, b) => b.dollars - a.dollars).slice(0, 2);
  if (!flagged.length) return null;
  const names = flagged.map((r) => lower(String(r.label || r.item).replace(/\s*\(.*\)$/, '')));
  return {
    id: 'own-usage', detector: 'usage', kind: 'usage', skus: flagged.map((r) => r.item), lever: 'Inventory', needs: 'counts',
    title: `Spot-count and portion ${list(names)}`,
    p: 0.45, persist: 'holds', hours: 0.5, claim: 'est',
    why: `${list(names.map((n, i) => `${n} is ${Math.round(flagged[i].pct * 100)}% over`))} what sales and recipes explain, on your own count. A count tells portioning from waste; a scale on the station fixes portions.`,
  };
}

/* ------------------------------------------------------------------ controls */

/* Patterns, never people: neither title nor reason names anyone. */
function controlsSpecs(room, { staffS }) {
  const t = staffS?.types || {};
  const out = [];
  if (t.postVoid?.over > 0 && t.postVoid.excess > 0) out.push({
    id: 'own-voids', detector: 'controls', kind: 'voids', lever: 'Controls', needs: 'exceptions',
    title: 'Ask for a manager PIN and reason on voids after the order is sent',
    p: 0.5, persist: 'upkeep', hours: 0.5, claim: 'est', testLever: 'void_comp',
    why: `${plural(t.postVoid.over, 'person’s', 'people’s')} voids after the order is sent run above what is normal for their sales. A pattern, not proof: a manager PIN and a reason code usually bring the rate back inside a month.`,
  });
  if (t.comps?.over > 0 && t.comps.excess > 0) out.push({
    id: 'own-comps', detector: 'controls', kind: 'comps', lever: 'Controls', needs: 'exceptions',
    title: 'Go over the comp policy with the team',
    p: 0.6, persist: 'upkeep', hours: 0.25, claim: 'est', testLever: 'void_comp',
    why: `${plural(t.comps.over, 'person’s', 'people’s')} comps run above what is normal for their sales. A pattern, not proof: a short talk on who may comp what usually settles it.`,
  });
  return out;
}

/* ------------------------------------------------------------------ labor */

/**
 * One server off the 2-hour window with the most idle server-hours, from the
 * room's own hours (covers and servers on the floor), priced by trimWindow
 * exactly as the sample's written trims are. Only weekdays with at least
 * MIN_SAME_WEEKDAYS weeks of rows count.
 */
function trimSpec(room) {
  const hours = room.levers?.serviceHours || [];
  if (!(room.levers?.serverWage > 0) || !hours.length) return null;
  let best = null;
  for (const day of Object.keys(DAY_OF)) {
    const rows = hours.filter((h) => h.day === day && h.servers != null);
    if (new Set(rows.map((h) => h.week)).size < MIN_SAME_WEEKDAYS) continue;
    const hs = [...new Set(rows.map((h) => h.hour))].sort((a, b) => a - b);
    for (const from of hs) {
      if (!hs.includes(from + 1)) continue;
      const spec = { days: [day], from, to: from + 2, source: 'serviceHours' };
      const t = trimWindow(room, spec);
      if (t && t.idle >= 1 && (!best || t.value > best.t.value)) best = { spec, t };
    }
  }
  if (!best) return null;
  return {
    id: 'own-trim', detector: 'trim', kind: 'trim', ...best.spec, lever: 'Labour', needs: 'time',
    p: 0.6, persist: 'upkeep', hours: 0.5, claim: 'est', testLever: 'labour',
  };
}

/**
 * Hours past the weekly overtime line last week, priced as the labor line
 * check prices them (base pay × the place's premium), so both say one number.
 * The wage file holds base pay only, so it is an estimate: if those people
 * are salaried the cost is not there, and the fix is checking how they are paid.
 */
/**
 * Overtime worked last week, from each person's own hours and rate and the room's pay rules: how many people went
 * past the weekly line, the hours over in total and the premium. Null when nobody did.
 * A role that may not see people is given the room without anyone's row (lib/data/people.js reduceRoom), so that
 * room carries this figure worked out from everyone's rows (`room.overtimeWorked`), never a figure from its
 * job-group rows, whose hours are a whole team's.
 */
export function overtimeOver(staff, profile) {
  const law = rulesFor(profile);
  const over = (staff || []).filter((s) => s.hours > 0 && s.rate > 0 && s.hours > law.weekly);
  if (!over.length) return null;
  return {
    weekly: law.weekly,
    people: over.length,
    hours: r1(over.reduce((a, s) => a + s.hours - law.weekly, 0)),
    cost: over.reduce((a, s) => a + (s.hours - law.weekly) * s.rate * law.premium, 0),
  };
}

function overtimeWorkedSpec(room) {
  const o = room.peopleHidden ? room.overtimeWorked ?? null : overtimeOver(room.staff, room.profile);
  if (!o || !(o.cost > 0.5)) return null;
  const { weekly, people, hours: hrs, cost } = o;
  return {
    id: 'own-ot-worked', detector: 'overtime', kind: 'fixed', lever: 'Labour', needs: room.fromToast ? 'time' : 'exceptions',
    title: `Spread the hours past ${weekly} across the team`,
    value: cost, lo: 0, hi: cost, p: 0.7, persist: 'upkeep', hours: 0.5, claim: 'est', testLever: 'overtime',
    why: `${plural(people, 'person', 'people')} worked past ${weekly} hours last week, ${plural(hrs, 'hour')} over in total. If they are paid hourly that is {own-ot-worked} of overtime premium; if they are salaried, check they are classified right. Confirm with your payroll provider.`,
  };
}

/* ------------------------------------------------------------------ channels */

function markupSpec(room, { chanS }) {
  if (!chanS?.delivery?.length || chanS.markupLo == null || !(chanS.markupHi > 0.5)) return null;
  return {
    id: 'own-delivery', detector: 'channels', kind: 'markup', lever: 'Channels', needs: 'channels',
    title: 'Raise delivery prices 10%',
    p: 0.4, persist: 'structural', hours: 0.5, claim: 'est',
    why: 'Delivery charges dine-in prices on a channel that keeps far less, by your own statements. No delivery price has moved here yet, so the range is wide and only a test can narrow it.',
  };
}

/* ------------------------------------------------------------------ kitchen */

/** The station most late tickets wait at. Worth nothing in dollars until a waitlist shows a faster ticket seats someone. */
function kitchenSpec(room) {
  const t = room.tickets;
  if (!t?.bottleneck || !t.stations?.length) return null;
  // Only when the rush is drifting, the Kitchen speed page's own rule: an on-time kitchen gets no finding.
  if (kitchenStatus(t).status !== 'watch') return null;
  const byDay = {};
  for (const n of t.nights || []) if (n?.iso) byDay[WEEKDAY_OF_ISO(n.iso)] = (byDay[WEEKDAY_OF_ISO(n.iso)] || 0) + 1;
  if (!Object.values(byDay).some((n) => n >= MIN_SAME_WEEKDAYS)) return null;
  const top = t.stations.find((s) => s[0] === t.bottleneck);
  return {
    id: 'own-kitchen', detector: 'kitchen', kind: 'fixed', lever: 'Kitchen', needs: 'kitchen',
    title: `Take load off the ${lower(t.bottleneck)} at the peak`,
    value: 0, lo: 0, hi: 0, p: 0, persist: 'structural', hours: 0.5, claim: 'est',
    why: `${t.bottleneck} is where ${top ? `${top[1]}% of` : 'most'} late tickets wait, on your own kitchen timings. Move one dish off it at the peak before adding a cook. Faster tickets can’t be shown to seat anyone new until guests turned away are counted, so it is worth nothing in dollars yet.`,
  };
}

/* ------------------------------------------------------------------ tables (the demand layer) */

/** The Tables specialist's own demand checks, read before the room is derived: the same map, the same moves. */
function demandSpecs(room, ctx) {
  const tables = ctx.tables;
  if (!tables?.ready || !(tables.days >= MIN_SAME_WEEKDAYS * 7)) return [];
  const checks = demandChecks({ room, menu: ctx.menuS, week: ctx.week, hist: ctx.hist, inv: ctx.invS, tables });
  const out = [];
  const fill = checks.find((c) => c.id === 'demand:fill' && c.status === 'found')?.demand;
  if (fill && fill.worth > 0.5) out.push({
    id: 'own-fill', detector: 'demand', kind: 'fixed', lever: 'Throughput', needs: 'toast',
    title: fill.title, value: fill.worth, lo: 0, hi: fill.worth, p: 0.35, persist: 'upkeep', hours: 0.5, claim: 'est', testLever: 'turns',
    why: `${fill.why} Bringing about ${fill.guests} guests back is worth {own-fill} before the offer’s cost, estimated.`,
  });
  const shift = checks.find((c) => c.id === 'demand:shift' && c.status === 'found')?.demand;
  if (shift) out.push({
    id: 'own-shift', detector: 'demand', kind: 'fixed', lever: 'Throughput', needs: 'toast',
    title: shift.title, value: 0, lo: 0, hi: 0, p: 0, persist: 'upkeep', hours: 0.25, claim: 'mod',
    why: `${shift.why} Moving guests keeps the ones a rush makes wait; it is worth nothing in dollars until guests turned away are counted.`,
  });
  return out;
}

/* ------------------------------------------------------------------ menu */

/** The dish that sells most while earning under the menu's average plate: the line check's workhorse. Price moves come from Price Lab (ownPriceSpecs). */
function workhorseSpec(room, { menuS }) {
  const avg = menuS?.cmWeighted;
  if (!(avg > 0)) return null;
  const horse = (menuS.menu || []).filter((m) => m.cm != null && m.cm < avg && m.cat !== 'Bar' && !m.balancing && m.units > 0).sort((a, b) => b.units - a.units)[0];
  if (!horse) return null;
  return {
    id: 'own-workhorse', detector: 'menu', kind: 'fixed', lever: 'Menu', needs: 'recipes', item: horse.key,
    title: `Rework the ${lower(horse.name)} plate before touching its price`,
    value: 0, lo: 0, hi: 0, p: 0, persist: 'structural', hours: 0.5, claim: 'est',
    why: `${horse.name} sells the most of the dishes that earn under the menu’s average plate. Look at the portion, the costliest ingredient and the side first. A plate change has no measured effect here yet, so it is worth nothing in dollars until a menu test reads it.`,
  };
}

/* ------------------------------------------------------------------ all of them */

/** Each detector by lever, in the order the plan lists them. */
export const DETECTORS = {
  Purchasing: [vendorSpec],
  Inventory: [usageSpec],
  Controls: [controlsSpecs],
  Labour: [trimSpec, overtimeWorkedSpec],
  Channels: [markupSpec],
  Kitchen: [kitchenSpec],
  Throughput: [demandSpecs],
  Menu: [workhorseSpec],
};

/**
 * Every finding the room's own data supports. Empty for the sample's rooms,
 * which keep their written candidates byte for byte.
 * @param {any} room
 * @param {{ menuS: any, invS: any, staffS: any, usageS: any, chanS: any, week?: any, hist?: any, tables?: any }} ctx
 */
export function ownFindingSpecs(room, ctx) {
  if (!room?.ownBase || room.blank) return [];
  return Object.values(DETECTORS).flat().flatMap((f) => {
    const r = f(room, ctx);
    return (Array.isArray(r) ? r : [r]).filter(Boolean).map((s) => ({ own: true, ...s }));
  });
}
