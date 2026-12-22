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
import { money, trimWindow } from './model.js';
import { changeOver } from './industry/index.js';
import { invoiceCategory } from './industry/categories.js';

/** The usual-night rule: a pattern on a weekday needs at least 3 earlier nights of that weekday. */
export const MIN_SAME_WEEKDAYS = 3;

/** The ids a room's own findings can take, so every one has a route (allFindingIds). */
export const OWN_FINDING_IDS = ['own-vendor', 'own-usage', 'own-voids', 'own-comps', 'own-trim', 'own-ot-worked', 'own-delivery', 'own-kitchen', 'own-fill', 'own-shift', 'own-workhorse',
  // Engine pass (2026-12-10): more of what plain POS, timesheet and invoice data can show, several by joining two of them.
  'own-disc', 'own-waste', 'own-labor-share', 'own-check', 'own-refunds', 'own-slow', 'own-recost',
  // Real-data pass (2026-12-10): a supplier price that held while its market fell.
  'own-market-drop'];

/**
 * Planning assumptions behind the newer detectors, each a share of what the
 * room's own rows show that a fix usually wins back. They are why those
 * findings are Estimated, never Bookable, and a test replaces each with a
 * measured figure.
 */
export const WIN_BACK = {
  /** Waste a prep par set to the forecast and first-in-first-out usually takes away. */
  waste: 0.5,
  /** A slide in spend per guest a pre-shift add-on push usually wins back. */
  check: 0.3,
  /** Delivery refunds a dispute with the order record in hand usually gets back. */
  refunds: 0.4,
};
/** Weeks compared for a trend: the latest TREND_WEEKS against up to 2x before, at least TREND_WEEKS of each. */
export const TREND_WEEKS = 4;
/** Labor share of sales up at least this many points before it is a finding. */
export const LABOR_SHARE_MIN = 0.015;
/** Spend per guest down at least this share before it is a finding. */
export const CHECK_SLIDE_MIN = 0.03;
/** Refunds at least this share of a delivery channel's sales before they are worth disputing. */
export const REFUND_MIN = 0.02;
/** A waste log spanning fewer days than this can't say what a week of waste costs. */
export const WASTE_MIN_DAYS = 14;

const r1 = (x) => Math.round(x * 10) / 10;
const sum = (a) => a.reduce((t, x) => t + x, 0);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const lower = (s) => String(s).toLowerCase();
const DAY_OF = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
const WEEKDAY_OF_ISO = (iso) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${iso}T12:00:00Z`).getUTCDay()];

/* ------------------------------------------------------------------ purchasing */

/** Supplier price rises of 10% or more on items invoiced at least twice: the line check's "jumps", as a call to make. */
export const VENDOR_MIN_PCT = 10;
/**
 * A market move counts as explaining a rise when the item's producer index
 * rose at least this share of the supplier's rise over the same months. On
 * USDA wholesale prices (2026-12-10 check) eggs and pork jumped 10% or more in
 * a month 25-32% of months: a credit ask for a rise the whole market made
 * rarely lands, so it becomes a question instead.
 */
export const MARKET_EXPLAINS = 0.5;
/** A market fall this big (%) that the supplier's price did not follow is worth asking about. */
export const MARKET_DROP_PCT = 10;

const MONTH = /^(\d{4}-\d{2})/;
/**
 * The item's market move over the months its two prices span: its producer
 * index (lib/data/industry, fed or entered, never typed) from the first
 * price's month to the second's. Null when the item has no category, a price
 * has no date, the months are the same, or the index has no point for either.
 */
export function marketMove(room, r) {
  const points = room?.market;
  if (!Array.isArray(points) || !points.length) return null;
  const from = MONTH.exec(String(r?.d0 ?? ''))?.[1], to = MONTH.exec(String(r?.d1 ?? ''))?.[1];
  if (!from || !to || from >= to) return null;
  const category = invoiceCategory(r.item);
  if (!category) return null;
  const ch = changeOver(points, `food.index.${category}`, { from, to });
  return ch ? { category, pct: ch.pct, from, to, asOf: ch.asOf } : null;
}

function vendorSpec(room, { invS }) {
  const compared = new Set((room.invoices || []).filter((i) => i.lines > 1).map((i) => i.item));
  const raw = (invS?.invoices || []).filter((r) => compared.has(r.item) && r.pct >= VENDOR_MIN_PCT && r.priceLeg > 0).sort((a, b) => b.priceLeg - a.priceLeg);
  const withMarket = raw.map((r) => ({ r, m: marketMove(room, r) }));
  /* A rise the market made too is a question, not a credit ask; it is left out of this call. */
  const explained = withMarket.filter(({ r, m }) => m && m.pct >= MARKET_EXPLAINS * r.pct);
  const picked = withMarket.filter((x) => !explained.includes(x)).slice(0, 2);
  if (!picked.length) return null;
  const rises = picked.map((x) => x.r);
  const vendors = [...new Set(rises.map((r) => r.vendor).filter(Boolean))];
  const known = picked.filter((x) => x.m);
  const market = Object.fromEntries(known.map(({ r, m }) => [r.item, m.pct]));
  const marketSay = known.length === picked.length
    ? ` Over the same months the market price for ${list(known.map(({ r, m }) => `${lower(r.item)} moved ${m.pct > 0 ? '+' : ''}${m.pct}%`))}, so most of this rise is your supplier's.`
    : ' Coversight can\'t see the market price for this yet: if the whole market rose too, ask what changed rather than for a credit.';
  return {
    id: 'own-vendor', detector: 'vendor', kind: 'vendor', skus: rises.map((r) => r.item), lever: 'Purchasing', needs: 'invoices',
    ...(known.length ? { market } : {}),
    title: `Ask ${vendors.length === 1 ? vendors[0] : 'your suppliers'} for a credit and price hold on ${list(rises.map((r) => lower(r.item)))}`,
    /* Without the market in view, a rise may be the whole market's: lower odds than a rise checked against it. */
    p: known.length === picked.length ? 0.7 : 0.5, persist: 'holds', hours: 0.75, claim: 'est',
    // Ready to send from the plan (engine pass): the rise as the invoices show it, to the supplier who billed it.
    ...(vendors.length === 1 && rises.every((r) => r.p0 > 0 && r.p1 > 0) ? { draft: {
      to: vendors[0],
      subject: `Price increase on ${list(rises.map((r) => lower(r.item)))}`,
      body: `Hi ${vendors[0]} team,\n\nOn our recent invoices ${list(rises.map((r) => `${lower(r.item)} went from ${money(r.p0, { cents: true })} to ${money(r.p1, { cents: true })}${r.unit ? ` per ${r.unit}` : ''}`))}. Can you credit the difference on the last order and hold the earlier price, or tell us what changed and what volume would get us there? We'd like to keep ordering from you.\n\nThanks,\n${room.profile?.name || 'The restaurant'}`,
    } } : {}),
    why: `${list(rises.map((r) => `${lower(r.item)} went up ${Math.round(r.pct)}%${r.vendor ? ` at ${r.vendor}` : ''}`))} on your own invoices.${marketSay} Suppliers usually give back about {share} of a rise ${known.length ? 'above the market ' : ''}when asked with the invoices in hand, so this is an estimate.`,
  };
}

/**
 * A supplier price that held (or rose) while its market fell at least
 * MARKET_DROP_PCT over the same months: the drop the supplier kept. Needs the
 * item's market index (fed or entered) and dated invoice lines; with neither
 * it finds nothing. Valued like a rise (model.js), on the gap to the market.
 */
function marketDropSpec(room, { invS }) {
  const compared = new Set((room.invoices || []).filter((i) => i.lines > 1).map((i) => i.item));
  const kept = (invS?.invoices || []).filter((r) => compared.has(r.item) && r.p0 > 0 && r.p1 > 0 && r.q1 > 0)
    .map((r) => ({ r, m: marketMove(room, r) }))
    .filter(({ r, m }) => m && m.pct <= -MARKET_DROP_PCT && r.pct > m.pct / 2)
    .map((x) => ({ ...x, gap: (x.r.p1 - x.r.p0 * (1 + x.m.pct / 100)) * x.r.q1 }))
    .filter((x) => x.gap > 0).sort((a, b) => b.gap - a.gap).slice(0, 2);
  if (!kept.length) return null;
  const vendors = [...new Set(kept.map(({ r }) => r.vendor).filter(Boolean))];
  const items = list(kept.map(({ r }) => lower(r.item)));
  return {
    id: 'own-market-drop', detector: 'vendor', kind: 'vendor', skus: kept.map(({ r }) => r.item), lever: 'Purchasing', needs: 'invoices',
    market: Object.fromEntries(kept.map(({ r, m }) => [r.item, m.pct])),
    title: `Ask ${vendors.length === 1 ? vendors[0] : 'your suppliers'} to pass on the market drop on ${items}`,
    p: 0.5, persist: 'holds', hours: 0.5, claim: 'est',
    ...(vendors.length === 1 ? { draft: {
      to: vendors[0],
      subject: `Market prices on ${items}`,
      body: `Hi ${vendors[0]} team,\n\n${list(kept.map(({ r, m }) => `The market price for ${lower(r.item)} fell about ${Math.abs(m.pct)}% between ${m.from} and ${m.to}, but our price went from ${money(r.p0, { cents: true })} to ${money(r.p1, { cents: true })}${r.unit ? ` per ${r.unit}` : ''}`))}. Can you bring our price in line with the market from the next order?\n\nThanks,\n${room.profile?.name || 'The restaurant'}`,
    } } : {}),
    why: `${list(kept.map(({ r, m }) => `the market price for ${lower(r.item)} fell ${Math.abs(m.pct)}% while yours ${r.pct > 0 ? `rose ${Math.round(r.pct)}%` : r.pct < 0 ? `fell only ${Math.round(Math.abs(r.pct))}%` : 'held'}`))}, over the same months on your own invoices. Suppliers usually give back about {share} of the gap when asked, so this is an estimate.`,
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
 * Hours past the weekly overtime line in a usual week, priced as the labor line
 * check prices them (base pay × the place's premium), so both say one number.
 * The wage file holds base pay only, so it is an estimate: if those people
 * are salaried the cost is not there, and the fix is checking how they are paid.
 */
/**
 * Overtime worked in a usual week (hours are averaged over the last four), from each person's own hours and rate and the room's pay rules: how many people went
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
  // The register's own overtime column reads zero in every recent week: nobody was paid a premium, so there is none to
  // save. Kept as a cost to avoid (they may be salaried, or owed it): never in the savings total and never tested.
  const seen = room.fromToast ? (room.history || []).filter((h) => h.own && h.otMin != null).slice(-4) : [];
  const unpaid = seen.length > 0 && seen.every((h) => h.otMin === 0);
  const { weekly, people, hours: hrs, cost } = o;
  return {
    id: 'own-ot-worked', detector: 'overtime', kind: 'fixed', lever: 'Labour', needs: room.fromToast ? 'time' : 'exceptions',
    title: unpaid ? `Check why ${plural(people, 'person', 'people')} past ${weekly} hours ${people === 1 ? 'shows' : 'show'} no overtime pay` : `Spread the hours past ${weekly} across the team`,
    value: cost, lo: 0, hi: cost, p: 0.7, persist: 'upkeep', hours: 0.5, claim: 'est', ...(unpaid ? { prevent: true } : { testLever: 'overtime' }),
    why: unpaid ? `${plural(people, 'person', 'people')} ${people === 1 ? 'works' : 'work'} past ${weekly} hours in a usual week, ${plural(hrs, 'hour')} over in total, and Toast shows no overtime for any of them. If they are paid hourly, {own-ot-worked} of overtime premium may be owed; if they are salaried, check they are classified right. Confirm with your payroll provider.` : `${plural(people, 'person', 'people')} ${people === 1 ? 'works' : 'work'} past ${weekly} hours in a usual week, ${plural(hrs, 'hour')} over in total. If they are paid hourly that is {own-ot-worked} of overtime premium; if they are salaried, check they are classified right. Confirm with your payroll provider.`,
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
    stretch: { dow: fill.dow, from: fill.from, to: fill.to, guests: fill.guests }, title: fill.title, value: fill.worth, lo: 0, hi: fill.worth, p: 0.35, persist: 'upkeep', hours: 0.5, claim: 'est', testLever: 'turns',
    why: `${fill.why} Bringing about ${fill.guests} guests back is worth {own-fill} before the offer’s cost, estimated.`,
  });
  const shift = checks.find((c) => c.id === 'demand:shift' && c.status === 'found')?.demand;
  if (shift) out.push({
    id: 'own-shift', detector: 'demand', kind: 'fixed', lever: 'Throughput', needs: 'toast',
    stretch: { dow: shift.dow, from: shift.from, to: shift.to, into: shift.into, guests: shift.guests }, title: shift.title, value: 0, lo: 0, hi: 0, p: 0, persist: 'upkeep', hours: 0.25, claim: 'mod',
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


/* ------------------------------------------------------------------ joins and trends (engine pass) */

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dayNo = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 864e5);
const pct1 = (x) => `${r1(x * 100)}%`;
const cents = (n) => money(n, { cents: true });

/** Discounts above what is normal for a person's sales: the register's third exception type, as voids and comps are read. */
function discSpec(room, { staffS }) {
  const t = staffS?.types?.disc;
  if (!(t?.over > 0) || !(t.excess > 0)) return null;
  return {
    id: 'own-disc', detector: 'controls', kind: 'disc', lever: 'Controls', needs: 'exceptions',
    title: 'Ask for a manager PIN on discounts over a set amount',
    p: 0.5, persist: 'upkeep', hours: 0.25, claim: 'est', testLever: 'void_comp',
    draft: {
      to: 'Your team',
      subject: 'Discounts: a manager PIN from this week',
      body: 'Hi team,\n\nFrom this week, a discount over the amount we agree on needs a manager PIN and a reason in the register. Nobody is in trouble: this is so we can see where discounts go and keep the ones that bring guests back.\n\nThanks',
    },
    why: `${plural(t.over, 'person’s', 'people’s')} discounts run above what is normal for their sales. A pattern, not proof: a PIN and a reason on larger discounts usually bring the rate back inside a month.`,
  };
}

/**
 * Waste priced from two of the room's own files: the waste log's quantities
 * at the unit cost on its count sheet. Only a dated log over WASTE_MIN_DAYS
 * can say what a week costs; the item that costs most leads.
 */
function wasteSpec(room) {
  const cost = new Map((room.counts || []).filter((c) => c.cost > 0).map((c) => [lower(c.item), c]));
  const rows = (room.waste || []).filter((w) => w && ISO.test(String(w.date)) && w.qty > 0 && cost.has(lower(w.item)));
  if (rows.length < 2) return null;
  const days = rows.map((w) => dayNo(w.date));
  const span = Math.max(...days) - Math.min(...days) + 1;
  if (span < WASTE_MIN_DAYS) return null;
  const weeks = span / 7;
  const by = new Map();
  for (const w of rows) {
    const c = cost.get(lower(w.item));
    const x = by.get(c.item) ?? { item: c.item, label: c.label || c.item, dollars: 0, reasons: {} };
    x.dollars += w.qty * c.cost;
    x.reasons[w.reason] = (x.reasons[w.reason] || 0) + w.qty * c.cost;
    by.set(c.item, x);
  }
  const top = [...by.values()].sort((a, b) => b.dollars - a.dollars)[0];
  const perWeek = top.dollars / weeks;
  if (!(perWeek * WIN_BACK.waste > 0.5)) return null;
  const reason = Object.entries(top.reasons).sort((a, b) => b[1] - a[1])[0][0];
  const name = lower(String(top.label).replace(/\s*\(.*\)$/, ''));
  const value = perWeek * WIN_BACK.waste;
  return {
    id: 'own-waste', detector: 'waste', kind: 'fixed', lever: 'Inventory', needs: 'waste', skus: [top.item],
    title: `Prep ${name} to the forecast and use the oldest first`,
    value, lo: perWeek * 0.25, hi: perWeek * 0.75, p: 0.5, persist: 'upkeep', hours: 0.5, claim: 'est',
    why: `${name.charAt(0).toUpperCase()}${name.slice(1)} thrown away cost ${money(Math.round(perWeek))} a week over ${plural(Math.round(span), 'day')} of your waste log, at the cost on your count sheet, mostly ${lower(reason)}. Prepping to Covercast’s call and using the oldest first usually halves it, so {own-waste} is an estimate.`,
  };
}

/** The room's own weeks with both figures, latest last. */
function weeksWith(hist, f) {
  return (hist?.rows || []).filter((r) => r && r.own !== false && f(r));
}
/** The latest TREND_WEEKS against up to 2x TREND_WEEKS before; null without TREND_WEEKS of each. */
function splitTrend(rows) {
  if (rows.length < TREND_WEEKS * 2) return null;
  const now = rows.slice(-TREND_WEEKS);
  const before = rows.slice(-TREND_WEEKS * 3, -TREND_WEEKS);
  return { now, before };
}

/**
 * Labor's share of sales creeping up: the room's own weekly labor against its
 * own weekly sales (a join of the timesheet and the register). Worth the
 * extra share on the latest weeks' sales. It covers the same dollars as a
 * window trim or overtime, so it never goes on a plan beside them (overlaps).
 */
function laborShareSpec(room, { hist }) {
  const t = splitTrend(weeksWith(hist, (r) => r.net > 0 && r.labour > 0 && !r.coversMissing));
  if (!t) return null;
  const share = (ws) => sum(ws.map((r) => r.labour)) / sum(ws.map((r) => r.net));
  const now = share(t.now), before = share(t.before);
  if (!(now - before >= LABOR_SHARE_MIN)) return null;
  const net = sum(t.now.map((r) => r.net)) / t.now.length;
  const value = (now - before) * net;
  return {
    id: 'own-labor-share', detector: 'labor-share', kind: 'fixed', lever: 'Labour', ...(room.fromToast ? { needs: 'time' } : {}),
    title: `Bring labor back to ${pct1(before)} of sales`,
    value, lo: value * 0.3, hi: value, p: 0.4, persist: 'upkeep', hours: 1, claim: 'est', testLever: 'labour',
    overlaps: ['own-trim', 'own-ot-worked'],
    why: `Labor took ${pct1(now)} of sales over your last ${plural(t.now.length, 'week')}, up from ${pct1(before)} in the ${plural(t.before.length, 'week')} before, on your own weeks. Setting each day’s schedule to Covercast’s call usually brings it back. {own-labor-share} is the gap at today’s sales, an estimate.`,
  };
}

/** Spend per guest sliding: the room's own weekly sales over its own weekly guests. */
function checkSpec(room, { hist }) {
  const t = splitTrend(weeksWith(hist, (r) => r.net > 0 && r.covers > 0 && !r.coversMissing));
  if (!t) return null;
  const check = (ws) => sum(ws.map((r) => r.net)) / sum(ws.map((r) => r.covers));
  const now = check(t.now), before = check(t.before);
  if (!((before - now) / before >= CHECK_SLIDE_MIN)) return null;
  const guests = sum(t.now.map((r) => r.covers)) / t.now.length;
  const gap = (before - now) * guests;
  const value = gap * WIN_BACK.check;
  if (!(value > 0.5)) return null;
  return {
    id: 'own-check', detector: 'check', kind: 'fixed', lever: 'Menu',
    title: 'Win back spend per guest with a pre-shift add-on push',
    value, lo: value * 0.5, hi: gap * 0.5, p: 0.45, persist: 'upkeep', hours: 0.5, claim: 'est',
    why: `Each guest spent ${cents(now)} over your last ${plural(t.now.length, 'week')}, down from ${cents(before)} in the ${plural(t.before.length, 'week')} before, on your own sales. Naming one starter, one dessert and one drink at pre-shift usually wins part of it back, so {own-check} is an estimate.`,
  };
}

/** Delivery refunds high enough to dispute, from the week's own statements. */
function refundsSpec(room, { chanS }) {
  const hit = (chanS?.channels || []).filter((c) => c.group === 'delivery' && !c.none && c.sales > 0 && c.refunds > 0 && c.refunds / c.sales >= REFUND_MIN)
    .sort((a, b) => b.refunds - a.refunds);
  if (!hit.length) return null;
  const refunds = sum(hit.map((c) => c.refunds));
  const value = refunds * WIN_BACK.refunds;
  if (!(value > 0.5)) return null;
  const top = hit[0];
  return {
    id: 'own-refunds', detector: 'refunds', kind: 'fixed', lever: 'Channels', needs: 'channels',
    title: `Dispute this week’s ${list(hit.map((c) => c.name))} refunds`,
    value, lo: value * 0.5, hi: refunds * 0.6, p: 0.6, persist: 'week', hours: 0.5, claim: 'est',
    draft: {
      to: `${top.name} merchant support`,
      subject: 'Disputing refunds on last week’s orders',
      body: `Hello,\n\nWe are disputing refunds on our ${top.name} orders from last week, ${money(Math.round(top.refunds))} in total. Our order records show these orders were made and handed over complete. Please send the order numbers and the reason given for each refund, and credit the ones that were not our error.\n\nThanks,\n${room.profile?.name || 'The restaurant'}`,
    },
    why: `${list(hit.map((c) => `${c.name} refunded ${pct1(c.refunds / c.sales)} of its sales`))} this week, on your own statements. Apps refund on the guest’s word; a dispute with the order record in hand usually gets part of it back, so {own-refunds} is an estimate.`,
  };
}

/** Dishes that hardly sell and earn under the menu's average plate: fewer dishes, less prep and waste. */
export const SLOW_SHARE = 0.01;
function slowSpec(room, { menuS }) {
  const menu = (menuS?.menu || []).filter((m) => m.cat !== 'Bar' && !m.balancing && m.units >= 0);
  const plates = sum(menu.map((m) => m.units || 0));
  const avg = menuS?.cmWeighted;
  if (menu.length < 12 || !(plates > 0) || !(avg > 0)) return null;
  const slow = menu.filter((m) => m.cm != null && m.cm < avg && (m.units || 0) / plates < SLOW_SHARE).sort((a, b) => (a.units || 0) - (b.units || 0));
  if (slow.length < 3) return null;
  const pick = slow.slice(0, 4);
  const share = sum(pick.map((m) => m.units || 0)) / plates;
  return {
    id: 'own-slow', detector: 'menu', kind: 'fixed', lever: 'Menu', needs: 'recipes', items: pick.map((m) => m.key),
    title: `Take ${plural(pick.length, 'slow dish', 'slow dishes')} off the menu`,
    value: 0, lo: 0, hi: 0, p: 0, persist: 'structural', hours: 0.5, claim: 'est',
    why: `${list(pick.map((m) => m.name))} together sold ${pct1(share)} of your plates and each earns under the menu’s average plate. Fewer dishes means less prep, less waste and a faster line. It is worth nothing in dollars until a menu test reads it.`,
  };
}

/** Words too general to tie an invoice line to a dish by name. */
const GENERIC = new Set(['fresh', 'frozen', 'whole', 'sliced', 'large', 'small', 'organic', 'case', 'ground', 'boneless', 'skinless', 'house', 'mixed', 'with', 'sauce']);
const wordsOf = (s) => lower(s).split(/[^a-z]+/).filter((w) => w.length >= 4 && !GENERIC.has(w));
/**
 * A supplier rise joined to the dishes that look like they use it (the item's
 * name in the dish's name): their plate cost on file is from before the rise,
 * so each may earn less than it shows. Worth nothing in dollars until the
 * recipe cost is updated, which is the fix.
 */
function recostSpec(room, { invS, menuS }) {
  const compared = new Set((room.invoices || []).filter((i) => i.lines > 1).map((i) => i.item));
  const rises = (invS?.invoices || []).filter((r) => compared.has(r.item) && r.pct >= VENDOR_MIN_PCT);
  const menu = (menuS?.menu || []).filter((m) => !m.balancing && m.cost > 0);
  const hits = [];
  for (const r of rises.sort((a, b) => b.pct - a.pct)) {
    const ws = wordsOf(r.item);
    if (!ws.length) continue;
    for (const m of menu) if (!hits.some((h) => h.dish.key === m.key) && wordsOf(m.name).some((w) => ws.includes(w))) hits.push({ rise: r, dish: m });
  }
  if (!hits.length) return null;
  const h = hits.sort((a, b) => (b.dish.units || 0) - (a.dish.units || 0))[0];
  return {
    id: 'own-recost', detector: 'recost', kind: 'fixed', lever: 'Menu', needs: 'invoices', item: h.dish.key, skus: [h.rise.item],
    title: `Re-cost the ${lower(h.dish.name)} now that ${lower(h.rise.item)} is up ${Math.round(h.rise.pct)}%`,
    value: 0, lo: 0, hi: 0, p: 0, persist: 'structural', hours: 0.25, claim: 'est',
    why: `${h.rise.item} went up ${Math.round(h.rise.pct)}% on your own invoices, and the ${lower(h.dish.name)} looks like it uses it. Its plate cost on file, ${cents(h.dish.cost)}, is from before the rise, so it may earn less than it shows. Update its recipe cost and Price Lab will price it again.`,
  };
}

/* ------------------------------------------------------------------ all of them */

/** Each detector by lever, in the order the plan lists them. */
export const DETECTORS = {
  Purchasing: [vendorSpec, marketDropSpec],
  Inventory: [usageSpec, wasteSpec],
  Controls: [controlsSpecs, discSpec],
  Labour: [trimSpec, overtimeWorkedSpec, laborShareSpec],
  Channels: [markupSpec, refundsSpec],
  Kitchen: [kitchenSpec],
  Throughput: [demandSpecs],
  Menu: [workhorseSpec, recostSpec, slowSpec, checkSpec],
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
