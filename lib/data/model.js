/**
 * Every figure in the demo, derived from a room's data. Pure functions, no
 * React: route files, tests and the browser all use them, and an upload or a
 * room switch is just a re-derive.
 *
 * Verified packets are frozen: their bookable rates come from the packet,
 * never from current data, so new inputs can change estimates, observed
 * figures and detectors but never a number that's already been proven.
 */

import { NOW, RECIPES, ROOM_IDS, theoreticalUsage } from './seed.js';
import { stockNow } from './stock-now.js';
import { balance, learn, predict } from './page/menu-lab.js';
import { findingTest, heldReason } from './findings.js';
import { MARKUP } from './page/channels.js';
import { tablesModel } from './page/throughput.js';
import { blendedRate, overtimePremium } from './pay-rules.js';
import { measuredServiceRate } from './levers.js';
import { orderKindOf, packagingModel, packagingRises, packagingUse } from './packaging.js';
import { receivingStats } from './receiving.js';
import { OWN_FINDING_IDS, ownFindingSpecs } from './findings-own.js';
import { testClock } from './tests.js';
import { DEFAULT_PRICING } from './billing.js';
import { clashWith } from './clash.js';
import { fullPotential } from './potential.js';
import { learnedP, ODDS_VERSION } from './odds.js';
import { dataThrough } from './freshness.js';

export const SUBSCRIPTION = 349;
export const DAYS_TO_DATE = 127; // Jun 22 → Oct 26 inclusive
export const ACCRUAL_START = 'Jun 22';

/* ------------------------------------------------------------------ format */
export const money = (n, opts = {}) => {
  const { cents = false, sign = false } = opts;
  const abs = Math.abs(n);
  const s = abs.toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 });
  const pre = n < 0 ? '−' : sign && n > 0 ? '+' : '';
  return `${pre}$${s}`;
};
const minus = (n, d = 2) => `${n < 0 ? '−' : ''}${Math.abs(n).toFixed(d)}`;
const pct = (n, d = 1) => `${(n * 100).toFixed(d)}%`;

/* ------------------------------------------------------------------ menu */
export const PERSIST = {
  structural: { w: 1.0, label: 'Structural' },
  holds: { w: 0.8, label: 'Holds until next change' },
  upkeep: { w: 0.6, label: 'Needs upkeep' },
  week: { w: 0.4, label: 'Last week only' },
};

/** Weekly contribution change from moving one item to `newPrice`, constant-elasticity demand. */
export function priceMove(item, newPrice, e = item.e) {
  if (e == null) return null;
  const cm = item.price - item.cost;
  const q1 = item.units * Math.pow(newPrice / item.price, e);
  const before = cm * item.units;
  const after = (newPrice - item.cost) * q1;
  return { q1, before, after, delta: after - before, lost: item.units - q1 };
}
/** Point and interval (elasticity ± 1.64 se ≈ 90%) for a price move. */
export function priceMoveInterval(item, newPrice) {
  const p = priceMove(item, newPrice);
  if (!p) return null;
  const a = priceMove(item, newPrice, item.e - 1.64 * item.se).delta;
  const b = priceMove(item, newPrice, Math.min(-0.05, item.e + 1.64 * item.se)).delta;
  return { ...p, lo: Math.min(a, b), hi: Math.max(a, b) };
}

/**
 * a / b, or null when there is nothing to divide by. A room with no data of
 * its own (lib/data/empty.js) has no rate, margin or average: null says so,
 * where 0 would be a claim and NaN would be a bug on screen.
 */
export const ratio = (a, b) => (a == null || !b ? null : a / b);
/** a + b + …, or null when any part is unknown: an unknown cost never counts as zero. */
export const known = (...xs) => (xs.some((x) => x == null) ? null : xs.reduce((s, x) => s + x, 0));

export function menuStats(menu) {
  /* A dish with no plate cost yet has no margin; while any dish is uncosted the menu has no food cost (null), never a low one. */
  const rows = menu.map((m) => ({ ...m, cm: m.cost == null ? null : +(m.price - m.cost).toFixed(2) }));
  const units = rows.reduce((s, m) => s + m.units, 0);
  const costed = rows.filter((m) => m.cost != null);
  return {
    menu: rows,
    cmUnweighted: ratio(costed.reduce((s, m) => s + m.cm, 0), costed.length),
    cmWeighted: ratio(costed.reduce((s, m) => s + m.cm * m.units, 0), costed.reduce((s, m) => s + m.units, 0)),
    gross: rows.reduce((s, m) => s + m.price * m.units, 0),
    food: costed.length === rows.length ? rows.reduce((s, m) => s + m.cost * m.units, 0) : null,
    uncosted: rows.length - costed.length,
    units,
  };
}

/* ------------------------------------------------------------------ purchasing
   price leg = (p1 − p0) × q1; mix leg = (q1 − q0) × p0; they sum to the total. */
/** A line a room typed in once is a price on file, not a change: it has no "before" to compare (lib/data/apply.js). */
export const invoiceCompared = (r) => !(r.added && !(r.lines > 1));
/**
 * The longest stretch between two prices that still counts as a jump worth a
 * credit ask. On real US Foods invoices (2026-12-10 check) an item first and
 * last bought 30 months apart read as a 10% "jump" and drafted a credit email
 * for it: over that long a rise is drift, a reason for a second quote, not a
 * credit. Lines with no dates are taken as the two periods they stand for.
 */
export const JUMP_MAX_DAYS = 92;
const dayGap = (a, b) => {
  const x = Date.parse(`${String(a).slice(0, 10)}T12:00:00Z`), y = Date.parse(`${String(b).slice(0, 10)}T12:00:00Z`);
  return Number.isFinite(x) && Number.isFinite(y) ? Math.round((y - x) / 864e5) : null;
};
export function invoiceStats(invoices) {
  const rows = invoices.map((r) => (invoiceCompared(r) ? {
    ...r,
    compared: true,
    priceLeg: (r.p1 - r.p0) * r.q1,
    mixLeg: (r.q1 - r.q0) * r.p0,
    total: r.p1 * r.q1 - r.p0 * r.q0,
    pct: (r.p1 / r.p0 - 1) * 100,
    gapDays: r.d0 && r.d1 ? dayGap(r.d0, r.d1) : null,
    sudden: !(r.d0 && r.d1) || (dayGap(r.d0, r.d1) ?? 0) <= JUMP_MAX_DAYS,
  } : { ...r, compared: false, priceLeg: 0, mixLeg: 0, total: 0, pct: 0, gapDays: null, sudden: true }));
  const cmp = rows.filter((r) => r.compared);
  const byVendor = {};
  cmp.forEach((r) => { byVendor[r.vendor] = (byVendor[r.vendor] || 0) + r.priceLeg; });
  return {
    invoices: rows,
    priceLeg: cmp.reduce((s, r) => s + r.priceLeg, 0),
    mixLeg: cmp.reduce((s, r) => s + r.mixLeg, 0),
    before: cmp.reduce((s, r) => s + r.p0 * r.q0, 0),
    after: cmp.reduce((s, r) => s + r.p1 * r.q1, 0),
    byVendor: Object.entries(byVendor).map(([vendor, leg]) => ({ vendor, leg })).sort((a, b) => b.leg - a.leg),
  };
}

/* ------------------------------------------------------------------ register controls
   Per person, per exception type: a p-chart limit for their volume,
   p̄ ± 3·√(p̄(1−p̄)/n), n = checks. Above the upper limit is a signal. */
export const AVG_CHECK = 64;
export const EXCEPTION_TYPES = [
  { k: 'postVoid', label: 'Post-send voids', short: 'post-send voids', note: 'voids after the kitchen fired the order' },
  { k: 'comps', label: 'Comps', short: 'comps', note: 'comps' },
  { k: 'disc', label: 'Discounts', short: 'discounts', note: 'discounts' },
];
export function staffStats(staff, hidden = null) {
  /* A viewer who may not see people (lib/data/people.js) gets the room's totals as this same function
     computed them from everyone's rows, and no rows: the totals are read back here, never recomputed. */
  if (hidden) {
    const types = {};
    EXCEPTION_TYPES.forEach(({ k }) => { types[k] = { ...hidden.types[k], signals: [] }; });
    return { people: [], hidden: true, counted: hidden.counted, sales: hidden.sales, types, weekTotal: hidden.weekTotal, compsDiscWeek: hidden.compsDiscWeek, signalCount: hidden.signalCount, overPeople: hidden.overPeople };
  }
  const people = staff.filter((s) => s.sales > 0).map((s) => ({ ...s, checks: Math.round(s.sales / AVG_CHECK) }));
  const sales = people.reduce((s, p) => s + p.sales, 0);
  const types = {};
  EXCEPTION_TYPES.forEach(({ k }) => {
    const total = people.reduce((s, p) => s + p[k], 0);
    const pbar = ratio(total, sales);
    people.forEach((p) => {
      p[`${k}Rate`] = p[k] / p.sales;
      /* Each person is held against everyone else's rate, never one that includes their own figures: on a small team one
         person far out pulls the room's rate up and would widen their own limit (a server at 8.7 times the others' rate
         read as inside on a team of five). With nobody else to compare with, the room's own rate stands. */
      const others = sales - p.sales;
      const q = others > 0 ? (total - p[k]) / others : pbar;
      p[`${k}Ucl`] = q + 3 * Math.sqrt((q * (1 - q)) / p.checks);
      p[`${k}Signal`] = p[`${k}Rate`] > p[`${k}Ucl`];
    });
    const signals = people.filter((p) => p[`${k}Signal`]);
    const rest = people.filter((p) => !p[`${k}Signal`]);
    const base = ratio(rest.reduce((s, p) => s + p[k], 0), rest.reduce((s, p) => s + p.sales, 0));
    const excess = signals.reduce((s, p) => s + (p[`${k}Rate`] - base) * p.sales, 0);
    types[k] = { total, pbar, base, signals, over: signals.length, excess, week: total / 4 };
  });
  return {
    people, sales, types,
    /* How many people the limits were worked out for, and how many are past one: the two counts a screen may show without anyone's row. */
    counted: people.length,
    overPeople: new Set(EXCEPTION_TYPES.flatMap(({ k }) => types[k].signals.map((p) => p.name))).size,
    weekTotal: (types.postVoid.total + types.comps.total + types.disc.total) / 4,
    compsDiscWeek: (types.comps.total + types.disc.total) / 4,
    signalCount: EXCEPTION_TYPES.reduce((s, { k }) => s + types[k].signals.length, 0),
  };
}

/* ------------------------------------------------------------------ usage
   Theoretical = Σ plates × recipe quantity (28 days). Actual = open + received
   − close. Logged waste explains part of any gap; the unexplained part is
   what's compared with the count tolerance. */
export function usageStats(room) {
  const rows = room.counts.map((c) => {
    /* A hand-entered item carries its own expected use; sample items use the recipe map. */
    const theo = c.theo != null ? c.theo : theoreticalUsage(room.menu, c.item);
    const actual = c.open + c.received - c.close;
    const waste = (room.waste || []).filter((w) => w.item === c.item).reduce((s, w) => s + (+w.qty || 0), 0);
    const over = actual - theo;
    const unexplained = over - waste;
    const pctGap = theo ? unexplained / theo : 0;
    return {
      ...c, label: c.label || c.item, theo, actual, over, waste, unexplained,
      pct: pctGap, dollars: unexplained * c.cost, wasteDollars: waste * c.cost,
      flag: theo > 0 && pctGap > c.tol,
      typedUse: c.theo != null,
      why: c.theo != null ? 'your expected use, entered by hand' : usageWhy(room.menu, c.item),
    };
  });
  const flagged = rows.filter((r) => r.flag);
  const week = (cat) => flagged.filter((r) => !cat || r.cat === cat).reduce((s, r) => s + r.dollars, 0) / 4;
  return { rows, flagged, week: week(), kitchenWeek: week('Kitchen'), barWeek: week('Bar'), wasteWeek: rows.reduce((s, r) => s + r.wasteDollars, 0) / 4 };
}
function usageWhy(menu, sku) {
  const parts = [];
  menu.forEach((m) => (RECIPES[m.key] || []).forEach(([s, q]) => { if (s === sku) parts.push(`${m.units} ${m.name.toLowerCase()} a week`); }));
  return parts.slice(0, 2).join(' + ') || 'not on the recipe map';
}

/* ------------------------------------------------------------------ channels
   Contribution before labour = sales − food − fees − packaging − refunds.
   Fees are the channel's rate × sales (card rate, or the app's commission) plus
   any flat fee per order. Packaging per order is the room's packaging model
   (lib/data/packaging.js): the order kit plus each dish's spec, supply by supply.
   Each channel also carries its average order split down to the cent. */
const GROUP_OF = { dine: 'dine', take: 'take', dd: 'delivery', ue: 'delivery' };
export const CHANNEL_GROUPS = [
  { k: 'dine', name: 'Dine-in', icon: 'UtensilsCrossed' },
  { k: 'take', name: 'Takeout', icon: 'ShoppingBag' },
  { k: 'delivery', name: 'Delivery apps', icon: 'Bike' },
];
export function channelStats(channels, foodRate, pack = null) {
  const rows = channels.map((c) => {
    const orders = c.avg ? c.sales / c.avg : 0;
    const kind = pack ? orderKindOf(c.k) : null;
    const box = kind ? pack.perOrder(kind, c.avg || 0) : null;
    const packPer = box ? box.total : 0;
    const flat = c.perOrderFee || 0;
    const food = c.sales * foodRate;
    /* Commission, packaging or food cost not known yet (a room on its own data): contribution is unknown, not high.
       Packaging is known for the sample (typical prices, Estimated) and once a room enters a packing spec or a packaging invoice line. */
    const packKnown = !kind || c.pack !== null || (pack && (pack.ownSpecs > 0 || pack.priced.invoice > 0));
    if (c.fee == null || !packKnown || foodRate == null) return { ...c, group: GROUP_OF[c.k] || 'dine', orders, food: null, fees: null, packaging: null, contrib: null, per100: null, per: null, box: null };
    const fees = c.sales * c.fee + orders * flat;
    const packaging = orders * packPer;
    const contrib = c.sales - food - fees - packaging - c.refunds;
    const avg = c.avg || 0;
    const per = orders ? {
      check: avg, food: avg * foodRate, rateFee: avg * c.fee, flatFee: flat, packaging: packPer,
      refunds: c.refunds / orders, left: contrib / orders,
    } : null;
    return { ...c, group: GROUP_OF[c.k] || 'dine', orders, food, fees, packaging, contrib, per100: c.sales ? (contrib / c.sales) * 100 : 0, per, box };
  });
  const delivery = rows.filter((c) => c.k === 'dd' || c.k === 'ue');
  const groups = CHANNEL_GROUPS.map((g) => {
    const rs = rows.filter((c) => c.group === g.k && !c.none && c.contrib != null);
    const sum = (f) => rs.reduce((t, c) => t + f(c), 0);
    const orders = sum((c) => c.orders), sales = sum((c) => c.sales);
    const contrib = sum((c) => c.contrib);
    const by = (f) => (orders ? sum(f) / orders : 0);
    return {
      ...g, channels: rs, orders, sales, contrib,
      per100: sales ? (contrib / sales) * 100 : 0,
      per: orders ? {
        check: sales / orders, food: by((c) => c.food), rateFee: by((c) => c.sales * c.fee), flatFee: by((c) => c.orders * (c.perOrderFee || 0)),
        packaging: by((c) => c.packaging), refunds: by((c) => c.refunds), left: contrib / orders,
      } : null,
    };
  }).filter((g) => g.channels.length);
  const contribAt = (m, v) => delivery.reduce((s, c) => {
    const keep = 1 - v;
    const sales = c.sales * (1 + m) * keep;
    return s + sales - c.food * keep - sales * c.fee - c.packaging * keep - c.refunds * keep;
  }, 0);
  const sized = delivery.length > 0 && delivery.every((c) => c.contrib != null);
  const base = contribAt(0, 0);
  const total = rows.reduce((s, c) => s + c.sales, 0);
  return {
    channels: rows, delivery, groups,
    deliverySales: delivery.reduce((s, c) => s + c.sales, 0),
    deliveryShare: ratio(delivery.reduce((s, c) => s + c.sales, 0), total),
    deliveryRefunds: delivery.reduce((s, c) => s + c.refunds, 0),
    /* A delivery markup is only sized when every delivery channel's costs are known. The sample always is. */
    markupHi: sized || !delivery.length ? contribAt(MARKUP, 0) - base : null,
    markupLo: sized || !delivery.length ? contribAt(MARKUP, 1 / 6) - base : null,
    total,
  };
}

/* ------------------------------------------------------------------ the week */
/** True for a room on its own Toast exports that came without TimeEntries.csv: no clock-ins, so no labor. */
export const labourMissing = (room) => !!room?.fromToast && !(room.fromToast.files || []).includes('time');

export function weekStats(room, menuS, staffS) {
  if (room.ownBase) return ownWeek(room, menuS, staffS);
  /* A full week of days entered by hand is the week's sales and labor; food keeps the menu's food rate. */
  const actual = room.weekActual;
  const modelNet = menuS.gross - staffS.compsDiscWeek;
  const net = actual ? actual.net : modelNet;
  const food = actual && modelNet > 0 ? menuS.food * (net / modelNet) : menuS.food;
  /* A room on Toast exports with no TimeEntries has no hours on file: its labor is missing, never the team's template hours. */
  const noClockIns = labourMissing(room);
  const labour = actual?.labour != null ? actual.labour : noClockIns ? null : room.staff.reduce((s, p) => s + p.hours * p.rate, 0);
  const earned = labour == null ? null : net - food - labour;
  const covers = room.anchor.covers;
  return { gross: menuS.gross, net, food, labour, earned, covers, marginPerCover: ratio(earned, covers), foodRate: ratio(food, net), labourRate: ratio(labour, net), exceptions: staffS.weekTotal, ...(labour == null ? { labourMissing: true } : {}) };
}

/**
 * The week of a room that stands on its own data (lib/data/empty.js). Each
 * figure comes from what was entered, or is null:
 *   sales   the week of days entered by hand, else the menu's plates x prices, else unknown
 *   food    the week's food cost typed by the day (every day has it), else the menu's plate costs at that
 *           week's sales, only when every dish is costed
 *   labor   the week's entered labor, else the team's hours x rates, else unknown
 *   earned  only when all three are known
 */
function ownWeek(room, menuS, staffS) {
  const actual = room.weekActual;
  const modelNet = menuS.menu.length ? menuS.gross - staffS.compsDiscWeek : null;
  const net = actual ? actual.net : modelNet;
  const menuRate = ownFoodRate(menuS);
  const food = actual?.food != null ? actual.food : net != null && menuRate != null ? net * menuRate : null;
  const paid = room.staff.filter((p) => p.hours > 0 && p.rate > 0);
  const labour = actual?.labour != null ? actual.labour : paid.length ? paid.reduce((s, p) => s + p.hours * p.rate, 0) : null;
  const earned = net == null || food == null || labour == null ? null : net - food - labour;
  const covers = room.anchor.covers || null;
  return { gross: menuS.gross, net: net ?? 0, food, labour, earned, covers, marginPerCover: ratio(earned, covers), foodRate: ratio(food, net), labourRate: ratio(labour, net), exceptions: staffS.weekTotal, netKnown: net != null };
}
/** Food cost as a share of sales from the menu's own plate costs; null until every dish is costed. */
export const ownFoodRate = (menuS) => (menuS.food == null ? null : ratio(menuS.food, menuS.gross));

export function historyStats(room, week, matchedWeeks) {
  const rows = room.history.map((r) => ({ ...r }));
  const last = rows[rows.length - 1];
  /* No weeks yet: nothing to compare, and nothing is claimed. */
  if (!last) return { rows, matchedMean: null, marginMove: null };
  /* On the sample the latest week is the model's week. A room on its own data keeps each week exactly as it was entered. */
  if (!room.ownBase) {
    const exc = ratio(week.exceptions, week.net);
    const rd = (x) => (x == null ? null : Math.round(x));
    /* Toast weeks: one food method for every week, the menu's plate-cost rate on that week's own sales (the rate the latest week uses). */
    if (room.fromToast && week.foodRate != null) {
      for (const r of rows) {
        if (!r.own || r === last || r.net == null) continue;
        r.food = Math.round(r.net * week.foodRate);
        r.earned = r.labour == null ? null : r.net - r.food - r.labour;
      }
    }
    Object.assign(last, { net: rd(week.net), food: rd(week.food), labour: rd(week.labour), earned: rd(week.earned), excPct: exc == null ? null : +(exc * 100).toFixed(2) });
  }
  rows.forEach((r) => {
    r.prime = ratio(known(r.food, r.labour), r.net);
    r.foodRate = ratio(r.food, r.net);
    r.labourRate = ratio(r.labour, r.net);
    r.check = ratio(r.net, r.covers);
  });
  /* Matched weeks are positions in the sample's history. A room on its own data has none until they are chosen from its own weeks. */
  const matched = room.ownBase ? [] : (matchedWeeks || []).filter((i) => rows[i]);
  const matchedMean = ratio(matched.reduce((s, i) => s + rows[i].earned, 0), matched.length);
  return { rows, matchedMean, marginMove: matchedMean == null ? null : last.earned - matchedMean };
}

/** Mean ± 3σ from a baseline window of a series. */
export function controlLimits(values, baseline = values.length - 1) {
  const b = values.slice(0, baseline);
  const mean = b.reduce((s, v) => s + v, 0) / b.length;
  const sd = Math.sqrt(b.reduce((s, v) => s + (v - mean) ** 2, 0) / (b.length - 1));
  return { mean, sd, ucl: mean + 3 * sd, lcl: mean - 3 * sd };
}

/* ------------------------------------------------------------------ proof */
export const OUTCOMES = ['verified', 'limited', 'testing', 'data', 'reversed', 'inconclusive', 'directional'];

/** All packets, with input-driven status changes applied (never their rates). */
/* A running test's length and the day it is on come from its own dates (lib/data/tests.js), so its bar, its
   "day N of M" and its "week N of M" agree on every page and never run past the day it closes. */
function withClock(p, nowIso) {
  if (p.outcome !== 'testing') return { ...p };
  const c = testClock(p, nowIso);
  if (!c) return { ...p };
  const passed = /passed/i.test(p.checkpoint || '');
  return { ...p, clock: c, progress: c.pct, checkpoint: `${p.trial ? 'Trial, never booked · ' : ''}Week ${c.week} of ${c.weeks}${passed && c.week > 1 ? ' · last checkpoint passed' : ''}` };
}

/** "Oct 27" plus n days, on the demo's own clock (never a calendar date outside the sample: teardown P0 clock). */
function closesAfter(day, nowIso, n) {
  const m = /([A-Z][a-z]{2}) (\d{1,2})/.exec(String(day || ''));
  const year = String(nowIso || '').slice(0, 4) || '2026';
  const at = m ? Date.parse(`${m[1]} ${m[2]}, ${year} 12:00 UTC`) : nowIso ? Date.parse(`${nowIso}T12:00:00Z`) : NaN;
  if (!Number.isFinite(at)) return null;
  return new Date(at + n * 864e5).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function proofList(ds) {
  return ds.proof.map((p0) => {
    /* A test's reason quotes its own record: interval, guardrail reading, what was removed and since when. */
    const p = p0.reason ? { ...p0, reason: tmpl(p0.reason, { ci: p0.ciLo != null ? `${money(p0.ciLo)} to ${money(p0.ciHi)}` : null, removed: p0.removed != null ? money(p0.removed) : null, since: p0.since, guardMin: p0.guardMin, observedMin: p0.observedMin, have: p0.have, need: p0.need }) } : p0;
    const unblocked = p.unblockedBy && ds.inputs?.[p.loc]?.[p.unblockedBy];
    if (!unblocked) return withClock(p, ds.now?.iso);
    return { ...p, outcome: 'testing', held: `Window restarted ${unblocked.date}`, reason: null, checkpoint: `${unblocked.label} uploaded ${unblocked.date}; the window restarted from the upload`, lo: -60, hi: 300, point: 120, closes: closesAfter(unblocked.date, ds.now?.iso, 28), progress: 2 };
  });
}

export function bankedStats(proofs) {
  const accruing = proofs.filter((p) => p.outcome === 'verified' || p.outcome === 'limited');
  const live = accruing.filter((p) => !p.paused);
  const week = live.reduce((s, p) => s + p.bookable, 0);
  const paused = accruing.filter((p) => p.paused).reduce((s, p) => s + p.bookable, 0);
  const toDate = accruing.reduce((s, p) => s + (p.bookable / 7) * (p.accrualDays || 0), 0);
  const sept = accruing.reduce((s, p) => s + (p.bookable / 7) * (p.septDays || 0), 0);
  const lead = [...live].sort((a, b) => b.bookable - a.bookable)[0] || null;
  // Coverage: what September's verified savings were against everything billed for it (subscription plus the fee on them).
  return { week, paused, toDate, sept, coverage: sept / (SUBSCRIPTION + sept * (DEFAULT_PRICING.feePct / 100)), daily: week / 7, lead, live, accruing, reversed: proofs.filter((p) => p.outcome === 'reversed') };
}

/* ------------------------------------------------------------------ candidates */
/* Up to two price moves on hand-entered dishes: the ones earning the most a
   week with food cost at or under 35%, priced up about 6% (at least $1).
   New dishes carry the menu's typical elasticity with a wide band, so these
   are Modelled with wide intervals, never more. */
export const OWN_PRICE_IDS = ['own-price-1', 'own-price-2'];
/** The default fence on one price move, in percent: the same 8% Price Lab and the approval sheet hold a move to. */
export const OWN_PRICE_FENCE = 8;
/* About 6% up, at least $1, but never past the fence: a step that would cross it stops at the last quarter-dollar inside. */
export function ownPriceStep(price, fence = OWN_PRICE_FENCE) {
  const to = Math.max(Math.ceil(price) + 1, Math.round(price * 1.06));
  const cap = Math.floor(price * (1 + fence / 100) * 4 + 1e-9) / 4;
  return to <= price * (1 + fence / 100) + 1e-9 ? to : cap > price ? cap : null;
}
function ownPriceSpecs(menu) {
  return menu
    .filter((m) => m.added && m.cost != null && m.cost / m.price <= 0.35 && m.units >= 5)
    .sort((a, b) => (b.price - b.cost) * b.units - (a.price - a.cost) * a.units)
    .filter((m) => ownPriceStep(m.price) != null)
    .slice(0, 2)
    .map((m, i) => ({
      id: OWN_PRICE_IDS[i], kind: 'price', item: m.key, to: ownPriceStep(m.price), short: m.name.toLowerCase(),
      lever: 'Menu', p: 0.5, persist: 'structural', hours: 0.5, claim: 'mod', own: true,
      why: 'One of your best earners at {fc} food cost. There is no price history here yet, so this uses how guests usually respond to a small rise, with a wide range. A 4-week test narrows it.',
    }));
}

/**
 * One price move, one set of numbers. Price Lab (page/menu-lab.js) is the
 * only engine that prices a dish: the plan, This week, the meeting, Sous and
 * Menu prices all read the price it picks and the money it expects, with its
 * bad and good case. The seed's `to` is used only when the Lab lists no move
 * for the dish, and is still valued by the Lab; the older single-elasticity
 * estimate is the last resort for a dish with no price history at all.
 * @returns {{ to: number, delta: number, lo: number, hi: number, lost: number, q1: number, e: number | null } | null}
 */
function priceLabMove(item, seedTo, priceLab) {
  const best = priceLab?.byKey?.[item.key];
  const r = best || (priceLab ? predict(priceLab.lab, item, seedTo) : null);
  if (r) return { to: best ? best.to : seedTo, delta: r.kept, lo: r.bad, hi: r.good, lost: r.lost, q1: r.plates, e: r.e ?? null };
  const pm = priceMoveInterval(item, seedTo);
  return pm ? { ...pm, to: seedTo, e: item.e } : null;
}

/**
 * What moving one dish to one price is expected to keep a week, from Price
 * Lab: the same numbers the plan, Menu prices and the approval sheet show.
 * @param {any} d deriveRoom(ds, roomId)
 * @returns {{ to: number, delta: number, lo: number, hi: number, lost: number, q1: number } | null}
 */
export function priceMoveFor(d, item, to) {
  const lab = d?.priceLab?.lab;
  const r = lab ? predict(lab, item, to) : null;
  if (r) return { to, delta: r.kept, lo: r.bad, hi: r.good, lost: r.lost, q1: r.plates };
  const pm = priceMoveInterval(item, to);
  return pm ? { ...pm, to } : null;
}

/** Price Lab's best move per dish for a room, at the default price fence. */
export function priceLabFor(room, menuS, hist) {
  const labD = { room, menu: menuS, hist };
  const lab = learn(labD);
  const bal = balance(labD, { lab });
  return { lab, byKey: Object.fromEntries([...bal.moves, ...bal.held].map((m) => [m.key, m])) };
}

/** Share of a supplier's price rise a call typically wins back: the planning assumption behind every vendor move. */
export const VENDOR_WIN_BACK = 0.6;

export function valueCandidates(room, ctx) {
  /* The figures a written move may quote, read once per room (the Tables read is the costly part). */
  let fill = null;
  const fillOf = () => (fill ??= fixedFill(room, ctx.tables));
  const { menuS, invS, staffS, usageS, chanS } = ctx;
  const out = [];
  const people = new Set(room.staff.map((s) => s.name));
  /* The sample's rooms carry written findings; a room on its own data finds its own (findings-own.js). */
  [...room.candidates, ...ownPriceSpecs(menuS.menu), ...ownFindingSpecs(room, ctx)].forEach((spec) => {
    let c = null;
    if (spec.who && !people.has(spec.who)) return;
    if (spec.kind === 'price') {
      const item = menuS.menu.find((m) => m.key === spec.item);
      const pm = item && priceLabMove(item, spec.to, ctx.priceLab);
      if (!pm) return;
      const to = pm.to;
      const short = spec.short || (item.key === 'benedict' ? 'crab benedict' : item.name.toLowerCase());
      const cents = (n) => money(n, { cents: n % 1 !== 0 });
      const fill = { e: minus(pm.e ?? item.e), fc: `${Math.round((item.cost / item.price) * 100)}%`, to: cents(to), from: cents(item.price), lost: Math.round(pm.lost), step: cents(Math.abs(to - item.price)) };
      c = { ...spec, to, title: `${to > item.price ? 'Raise' : 'Lower'} the ${short} from ${cents(item.price)} to ${cents(to)}`, value: pm.delta, lo: pm.lo, hi: pm.hi, why: tmpl(spec.why, fill), move: pm };
    } else if (spec.kind === 'vendor') {
      const rows = spec.skus.map((k) => invS.invoices.find((r) => r.item === k)).filter(Boolean);
      /* With the item's market move on the spec (findings-own.js marketMove), only the part of the price above the
         market's own path counts: what the market did is not the supplier's to give back. */
      const leg = (r) => (spec.market && Number.isFinite(spec.market[r.item]) ? Math.max(0, (r.p1 - r.p0 * (1 + spec.market[r.item] / 100)) * r.q1) : r.priceLeg);
      const v = rows.reduce((s, r) => s + (leg(r) / 4) * VENDOR_WIN_BACK, 0);
      /* What comes back is a share assumed from experience (VENDOR_WIN_BACK), so the amount is Estimated even though the rise itself was seen on the invoices. */
      c = { ...spec, claim: 'est', value: v, lo: v * 0.8, hi: v * 1.1, why: tmpl(spec.why, { pct0: `${rows[0]?.pct.toFixed(1)}%`, pct1: `${rows[1]?.pct.toFixed(1)}%`, share: `${Math.round(VENDOR_WIN_BACK * 100)}%` }) };
    } else if (spec.kind === 'usage') {
      const v = usageS.flagged.filter((r) => spec.skus.includes(r.item)).reduce((s, r) => s + r.dollars, 0) / 4;
      c = { ...spec, value: v, lo: v * 0.5, hi: v * 1.2 };
    } else if (spec.kind === 'voids' || spec.kind === 'comps' || spec.kind === 'disc') {
      const t = staffS.types[spec.kind === 'voids' ? 'postVoid' : spec.kind];
      const v = t.excess / 4;
      /* What a reason rule or a quiet word could bring back is an estimate (a range), though the excess itself was observed. */
      c = { ...spec, claim: 'est', value: v, lo: v * 0.4, hi: v * 1.1 };
    } else if (spec.kind === 'trim') {
      /* One server off a window: the idle server-hours the room's own service data shows there, at servers' average pay. */
      const t = trimWindow(room, spec);
      if (!t) return;
      const h = Math.round(t.idle * 10) / 10;
      const DAY = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
      const days = spec.days.map((x) => DAY[x]);
      const when = spec.source === 'lunchHours' && t.from !== 'schedule' ? `${days.join(' and ')} lunch` : `${days.join(' and ')} ${clockRange(spec.from, spec.to)}`;
      c = {
        ...spec, kind: 'fixed', claim: 'est', value: t.value, lo: 0, hi: t.value, trim: t,
        title: `Trim ${when} by one server`,
        why: `${when[0].toUpperCase()}${when.slice(1)} has ${h} idle server-hour${h === 1 ? '' : 's'} a week at this room’s own pace of ${t.rate.toFixed(1)} covers a server-hour, ${t.from === 'schedule' ? 'in this week’s schedule' : `over the last ${t.weeks} weeks`}. At servers’ average ${money(t.wage, { cents: t.wage % 1 !== 0 })} an hour that is ${money(Math.round(t.value))} a week, if the hours can go.`,
      };
    } else if (spec.kind === 'overtime') {
      /* Overtime that has not happened yet, priced from the person's own hours and rate and the room's pay rules. */
      const person = room.staff.find((s) => s.name === spec.who);
      const ot = overtimePremium(person, room.profile);
      if (!ot) return;
      const first = spec.who.split(' ')[0];
      const hrs = Math.round(ot.hours * 10) / 10;
      const h = `${hrs} hour${hrs === 1 ? '' : 's'}`;
      c = {
        ...spec, kind: 'fixed', prevent: true, claim: 'obs', value: ot.value, lo: ot.value, hi: ot.value, ot,
        title: `Move ${h} off ${first}’s week before ${spec.before}`,
        why: `${first} is tracking to ${person.projected} hours. Moving ${h}${spec.to ? ` to ${spec.to}` : ''} avoids ${money(Math.round(ot.value))} of overtime premium (${h} × ${money(ot.rate, { cents: ot.rate % 1 !== 0 })} × ${ot.premium}). This is prevented cost, so it is never counted as saved.`,
      };
    } else if (spec.kind === 'markup') {
      c = { ...spec, value: (chanS.markupLo + chanS.markupHi) / 2, lo: chanS.markupLo, hi: chanS.markupHi };
    } else {
      c = { ...spec, why: spec.why && tmpl(spec.why, fillOf()) };
    }
    /* On your own restaurant, sample-only moves go: typed labour and kitchen
       figures, vendor calls on sample invoices, and anything worth nothing. */
    if (ctx.own && !spec.own) {
      if (c.kind === 'fixed') return;
      if (c.kind === 'vendor' && !ctx.inputs.invoices) return;
      if (c.kind === 'usage' && !ctx.inputs.counts) return; // spot counts on sample stock, not yours
      if (!(c.value > 0.5)) return;
    }
    /* A real room's own closed tests of this kind move its odds (lib/data/odds.js); the sample has none. */
    const test = room.testRecord ? findingTest(c) : null;
    const lp = test ? learnedP(c.p, room.testRecord[test.lever]) : null;
    if (lp != null) c = { ...c, p: lp, odds: { version: ODDS_VERSION, prior: c.p, p: lp, reads: room.testRecord[test.lever].reads, verified: room.testRecord[test.lever].verified, lever: test.lever } };
    const w = PERSIST[c.persist].w;
    out.push({ ...c, edv: c.value * c.p * w, perHour: (c.value * c.p * w) / c.hours });
  });
  return out;
}

export function choosePlan(cands, hours) {
  const sorted = [...cands].sort((a, b) => b.perHour - a.perHour);
  let used = 0;
  const chosen = new Set();
  const picked = [];
  /* A held finding (stale input, guessed plate cost) is never chosen: its hours go to something that can be done.
     Nor is one that clashes with a fix already chosen (lib/data/clash.js): same dollars, same dish or same hours. */
  sorted.forEach((c) => {
    if ('clash' in c) delete c.clash;
    if (c.blocked || !(c.perHour > 0) || used + c.hours > hours + 1e-9) return;
    const clash = clashWith(c, picked);
    if (clash) { c.clash = clash; return; }
    chosen.add(c.id); picked.push(c); used += c.hours;
  });
  return { sorted, chosen, used };
}

/** Figures a written move may quote, read from the room's own data. */
function fixedFill(room, tables) {
  const full = (tables === undefined ? tablesModel(room) : tables)?.full?.lastWeek;
  /* Short server-hours by service ({friShort}, {satShort}, …), from the computed schedule. */
  const per = Object.fromEntries(Object.entries(room.labour || {}).filter(([, v]) => Array.isArray(v?.sched) && Array.isArray(v?.need))
    .map(([k, v]) => [`${k}Short`, String(v.need.reduce((t, n, i) => t + Math.max(0, n - v.sched[i]), 0))]));
  return {
    ...per,
    shortSun: per.sunShort ?? null,
    satShort: per.satShort ?? null,
    fullLastWeek: full == null ? null : `${full} fifteen-minute stretch${full === 1 ? '' : 'es'}`,
  };
}
/**
 * A drafted schedule, priced from its own changes: hours moved per change
 * (servers added or removed × hours), the net, and its cost at each role's
 * own average pay from the team. Nothing typed but the changes themselves.
 */
export function draftPlan(room, tables) {
  const dr = room?.labour?.draft;
  if (!dr?.changes) return dr ? { ...dr } : null;
  const rate = (role) => blendedRate(room.staff, (p) => String(p.role).toLowerCase() === String(role).toLowerCase());
  const changes = dr.changes.map((c) => { const hrs = (c.to - c.from) * c.hours; const r = rate(c.role); return { ...c, delta: hrs, rate: r, cost: r == null ? null : hrs * r }; });
  const net = changes.reduce((t, c) => t + c.delta, 0);
  const cost = changes.some((c) => c.cost == null) ? null : changes.reduce((t, c) => t + c.cost, 0);
  const h = (x) => `${Math.abs(x) % 1 ? Math.abs(x).toFixed(1) : Math.abs(x)} hour${Math.abs(x) === 1 ? '' : 's'}`;
  const netText = net === 0 ? 'Net hours don’t change' : `This draft ${net > 0 ? 'adds' : 'saves'} ${h(net)} net`;
  const costText = cost == null ? 'no pay rate on file for every role' : Math.abs(cost) < 0.5 ? 'about the same cost' : `${money(Math.abs(cost), { cents: Math.abs(cost) % 1 !== 0 })} ${cost > 0 ? 'more' : 'less'} a week at each role’s average pay`;
  return { ...dr, changes, net, cost, note: `${netText}, ${costText}. ${dr.why ? tmpl(dr.why, fixedFill(room, tables)) : ''}`.trim() };
}
const clock = (h) => `${h % 12 || 12}${h < 12 ? ' am' : ' pm'}`;
const clockRange = (a, b) => ((a < 12) === (b < 12) ? `${a % 12 || 12}–${clock(b)}` : `${clock(a)}–${clock(b)}`);
const HOUR_OF = (label) => { const m = /^(\d{1,2})\s*(am|pm)$/i.exec(String(label).trim()); return m ? (+m[1] % 12) + (m[2].toLowerCase() === 'pm' ? 12 : 0) : null; };
/**
 * Idle server-hours a week in a window (one server at most), at servers' average pay.
 * Read from the schedule the Labor page shows (scheduled against needed, hour by hour)
 * when it covers the window, so a trim never names hours Labor shows as short;
 * otherwise from the room's own service-hours over the last 4 weeks.
 */
export function trimWindow(room, spec) {
  const L = room.levers || {};
  const sched = spec.days.map((day) => room.labour?.[day.toLowerCase()]).filter((v) => v && Array.isArray(v.sched) && Array.isArray(v.need) && Array.isArray(v.hours));
  const covers = (v) => { const hrs = v.hours.map(HOUR_OF); return Array.from({ length: spec.to - spec.from }, (_, i) => hrs.indexOf(spec.from + i)).every((i) => i >= 0); };
  if (sched.length === spec.days.length && sched.every(covers) && L.serverWage > 0 && room.labour?.kpis?.rate > 0) {
    const idle = sched.reduce((t, v) => t + v.hours.map(HOUR_OF).reduce((s, h, i) => s + (h >= spec.from && h < spec.to ? Math.min(1, Math.max(0, v.sched[i] - v.need[i])) : 0), 0), 0);
    if (!(idle > 0)) return null;
    return { rate: room.labour.kpis.rate, wage: L.serverWage, idle, weeks: 1, from: 'schedule', value: idle * L.serverWage };
  }
  const all = L[spec.source] || [];
  const rate = measuredServiceRate(all)?.coversPerServerHour;
  const wage = L.serverWage;
  const hrs = all.filter((h) => spec.days.includes(h.day) && h.hour >= spec.from && h.hour < spec.to && h.servers != null);
  if (!rate || !(wage > 0) || !hrs.length) return null;
  const weeks = new Set(hrs.map((h) => h.week)).size || 1;
  const idle = hrs.reduce((s, h) => s + Math.min(1, Math.max(0, h.servers - Math.ceil(h.covers / rate))), 0) / weeks;
  if (!(idle > 0)) return null;
  return { rate, wage, idle, weeks, from: 'service', value: idle * wage };
}

/* ------------------------------------------------------------------ feeds */
const BASE_FEEDS = [
  { name: 'Toast', what: 'Sales, items, voids, comps, covers', last: '2 minutes ago', state: 'healthy', risk: 0 },
  { name: '7shifts', what: 'Schedules and clock-ins', last: '18 hours ago', state: 'healthy', risk: 0, fix: 'Reconnect' },
  { name: 'Recipe costs', what: 'Plate costs, uploaded as CSV', last: '4 days ago', state: 'healthy', risk: 0, fix: 'Upload CSV', input: 'recipes' },
  { name: 'Kitchen display', what: 'Ticket times by station', last: '1 hour ago', state: 'healthy', risk: 0, fix: 'Fix export' },
  { name: 'Inventory counts', what: 'Monthly manual count, entered in Toast', last: 'Oct 1 count', state: 'partial', risk: 0, note: 'Counted once a month by hand. A single count carries about ±3% error, so smaller usage gaps are noise.', fix: 'Add a spot count', input: 'counts' },
  { name: 'Waste log', what: 'Spoiled, dropped and remade food, logged by the kitchen', last: 'No entries yet', state: 'off', risk: 0, note: 'Without it, every usage gap is unexplained.', fix: 'Start a log', input: 'waste' },
  { name: 'Invoices', what: 'Vendor invoices from your inbox', last: '3 days ago', state: 'healthy', risk: 0, fix: 'Add invoice lines', input: 'invoices' },
  { name: 'Delivery statements', what: 'DoorDash and Uber Eats payouts, commissions, refunds', last: 'Monday payout', state: 'healthy', risk: 0, fix: 'Enter channel sales', input: 'channels' },
  { name: 'QuickBooks Online', what: 'Your books, to check our figures against', last: 'Sep 30 close', state: 'healthy', risk: 0 },
  { name: 'Waitlist', what: 'Guests turned away or waiting', last: 'Not connected', state: 'off', risk: 0, note: 'Without it, faster turns can never be claimed.', fix: 'Connect' },
];
const INPUT_FEED = { recipes: 'Recipe costs', counts: 'Inventory counts', waste: 'Waste log', invoices: 'Invoices', channels: 'Delivery statements', exceptions: 'Toast' };

/**
 * The one count of data health, read by the top bar, Data, Connections and
 * the Scoreboard: a feed "needs updating" when it is stale (it was coming in
 * and stopped). Partial and not-connected feeds are listed apart; they are
 * gaps in what is measured, not numbers gone out of date.
 * @param {{ state: string }[]} feeds
 */
/** A Toast export whose newest day is more than this many days old is stale, whatever else is true. */
export const EXPORT_STALE_DAYS = 8;
/** Whole days from an export's last day (end of that day, UTC) to `now`. */
export const exportAgeDays = (end, now = Date.now()) => Math.round((now - Date.parse(`${end}T23:59:59Z`)) / 864e5);
/**
 * The feeds as of `now`: a feed with a last day of data (an uploaded export)
 * goes stale once that day is more than EXPORT_STALE_DAYS old. The derived
 * room has no clock, so every screen that says whether data is fresh (the top
 * bar, Connections) reads its feeds through this, then feedHealth().
 * @param {{ state: string, dataEnd?: string }[]} feeds @param {number} [now]
 */
export function agedFeeds(feeds, now = Date.now()) {
  return (feeds || []).map((f) => {
    if (!f.dataEnd) return f;
    const age = exportAgeDays(f.dataEnd, now);
    return age > EXPORT_STALE_DAYS ? { ...f, state: 'stale', note: `The newest week is ${age} days old. Tests pause until the next export is uploaded.` } : f;
  });
}

export function feedHealth(feeds) {
  const n = (st) => (feeds || []).filter((f) => f.state === st).length;
  const stale = n('stale');
  return {
    total: (feeds || []).length, healthy: n('healthy'), stale, partial: n('partial'), off: n('off'),
    label: stale ? `${stale} ${stale === 1 ? 'needs' : 'need'} updating` : 'Up to date',
  };
}

export function feedsFor(room, inputs, riskSalmon) {
  return BASE_FEEDS.map((f) => {
    const o = room.feeds[f.name];
    /* A room with no data of its own has nothing coming in: every feed is off until something is entered or connected. */
    let feed = room.ownBase ? { ...f, state: 'off', last: 'Nothing yet', risk: 0, note: null } : { ...f };
    if (o) {
      const [state, last, risk, note] = o;
      feed = { ...feed, state, last, risk: risk === 'salmon' ? riskSalmon : risk, note: note ?? (state === 'healthy' ? null : feed.note) };
    }
    /* A room on its own Toast exports: each feed says what actually came in, and what isn't connected. */
    const t = room.fromToast;
    if (t) {
      const has = (k) => (t.files || []).includes(k);
      const own = {
        Toast: { state: 'healthy', last: `data export through ${t.end}`, risk: 0, note: `${t.weeks} weeks of ${['items', 'orders', 'payments'].filter(has).length ? 'orders and items' : 'exports'}, uploaded on the Data page.`, fix: 'Upload the latest', input: 'toast', dataEnd: t.end },
        '7shifts': has('time') ? { state: 'healthy', last: `Toast time entries through ${t.end}`, risk: 0, note: 'Clock-ins come from Toast’s TimeEntries export. Schedules need 7shifts, which isn’t connected.', fix: null } : { state: 'off', last: 'Not connected', risk: 0, note: 'Add TimeEntries.csv to your Toast upload for hours, overtime and servers on the floor.', fix: 'Add TimeEntries', input: 'toast' },
        'Kitchen display': has('kitchen') ? { state: 'healthy', last: `Toast kitchen timings through ${t.end}`, risk: 0, note: null, fix: null } : { state: 'off', last: 'Not connected', risk: 0, note: 'Add KitchenTimings.csv to your Toast upload for ticket times by station.', fix: 'Add KitchenTimings', input: 'toast' },
        'Delivery statements': { state: 'partial', last: `Toast sales by channel through ${t.end}`, risk: 0, note: 'Sales and refunds by channel come from Toast; commissions and payouts need the statements, entered by hand.', fix: 'Enter channel sales', input: 'channels' },
        'QuickBooks Online': { state: 'off', last: 'Not connected', risk: 0, note: 'Your accountant approves each month’s package instead, on the Accountant screen.', fix: null },
        Waitlist: { state: 'off', last: 'Not connected', risk: 0, note: 'Without it, faster turns can never be claimed.', fix: null },
        'Recipe costs': { state: room.menu.some((m) => m.costEstimated) ? 'partial' : 'healthy', last: room.menu.some((m) => m.costEstimated) ? `${room.menu.filter((m) => m.costEstimated).length} dishes on estimated costs` : 'every dish costed', risk: 0, note: null, fix: 'Upload CSV', input: 'recipes' },
        'Inventory counts': { state: 'off', last: 'No counts yet', risk: 0, note: 'Counts are entered by hand. Without them, usage gaps can’t be measured.', fix: 'Add a count', input: 'counts' },
        Invoices: { state: 'off', last: 'No invoices yet', risk: 0, note: 'Enter invoice lines by hand to see vendor price moves.', fix: 'Add invoice lines', input: 'invoices' },
      }[f.name];
      if (own) feed = { ...feed, ...own };
    }
    const kind = Object.keys(INPUT_FEED).find((k) => INPUT_FEED[k] === f.name && inputs?.[k]);
    if (kind) feed = { ...feed, state: 'healthy', last: `${inputs[kind].date} · manual entry`, risk: 0, note: `${inputs[kind].n} rows entered by hand. Figures that read this feed now use them.`, manual: true };
    return feed;
  });
}

/* ------------------------------------------------------------------ text */
export function tmpl(str, vals) {
  return String(str || '').replace(/\{([\w-]+)\}/g, (m, k) => (vals[k] != null ? vals[k] : m));
}

/* ------------------------------------------------------------------ operating areas */
const AREA_DEFS = [
  { id: 'labour', area: 'Labor & scheduling', icon: 'Users', examples: 'Overstaffed shoulders, overtime, shifts that miss demand', data: ['Toast', '7shifts'], view: 'Revenue per labor hour vs matched weeks', screen: 'labour' },
  { id: 'demand', area: 'Demand & tonight’s staffing', icon: 'CloudSun', examples: 'Slow nights not caught in time, rushes understaffed', data: ['Toast', '7shifts'], view: 'Covers nowcast vs comparable nights', screen: 'service' },
  { id: 'menu', area: 'Menu & pricing', icon: 'UtensilsCrossed', examples: 'Underpriced plates, stale recipe costs, weak mix', data: ['Toast', 'Recipe costs'], view: 'Contribution vs popularity, priced by elasticity', screen: 'menu' },
  { id: 'purchasing', area: 'Purchasing & vendors', icon: 'Truck', examples: 'Price creep, missed credits, emergency buys', data: ['Invoices'], view: 'Invoice change split into vendor price and your mix', screen: 'purchasing' },
  { id: 'inventory', area: 'Inventory, prep & waste', icon: 'Package', examples: 'Over-portioning, trim waste, spoilage, shrink', data: ['Toast', 'Invoices', 'Inventory counts', 'Waste log'], view: 'Theoretical vs actual usage', screen: 'inventory' },
  { id: 'bar', area: 'Bar & beverage', icon: 'Wine', examples: 'Over-pouring, untracked comps, high pour cost', data: ['Toast', 'Inventory counts'], view: 'Pour variance and bar comps vs limits', screen: 'inventory' },
  { id: 'kitchen', area: 'Kitchen flow & ticket times', icon: 'ChefHat', examples: 'Station bottlenecks, poor batching, remakes', data: ['Kitchen display', 'Toast'], view: 'Ticket time by hour and station vs target', screen: 'kitchen' },
  { id: 'foh', area: 'Tables & turns', icon: 'Armchair', examples: 'Empty tables while guests wait, slow resets and closeouts', data: ['Toast', 'Waitlist'], view: 'Share of time the room is full', screen: 'throughput' },
  { id: 'controls', area: 'Register controls', icon: 'ShieldCheck', examples: 'Voids after send, comps, discounts, overrides', data: ['Toast'], view: 'Per-person control limits', screen: 'controls' },
  { id: 'channels', area: 'Delivery & channels', icon: 'Bike', examples: 'Commission drag, refunds, delivery priced like dine-in', data: ['Toast', 'Delivery statements'], view: 'Contribution per $100 by channel', screen: 'channels' },
  { id: 'guests', area: 'Guest experience & retention', icon: 'Heart', examples: 'Order errors, repeat visits, reviews', data: ['Toast'], view: 'Comps and remakes on late tickets', screen: 'build', stage: 'none', note: 'Needs review and loyalty feeds (gap 20)', fig: 'Not built yet', claim: 'none' },
  { id: 'facilities', area: 'Facilities & compliance', icon: 'Wrench', examples: 'Equipment downtime, temperature logs, energy', data: [], view: '—', screen: 'build', stage: 'none', note: 'Risk more than recoverable margin; partner, don’t build', fig: 'Out of scope', claim: 'none' },
];

function areasFor(room, d) {
  /* No data of its own: no area has anything to say yet, and none borrows a figure. */
  if (room.blank) return AREA_DEFS.map((a) => (a.stage ? a : { ...a, stage: 'none', note: 'Needs your data', fig: 'No data yet', claim: 'none' }));
  if (room.ownBase) return ownAreas(room, d);
  const menuMoves = d.candidates.filter((c) => c.lever === 'Menu');
  const figs = {
    labour: d.banked.week > 0 ? [`${money(d.banked.week)}/wk banked`, 'book'] : ['$0 banked', 'none'],
    demand: room.service.mode === 'cut' ? (serviceCut(room)?.value != null ? [`${money(serviceCut(room).value)} tonight`, 'est'] : ['A cut tonight; no wage on file', 'none']) : room.service.mode === 'quiet' ? ['Nothing to do tonight', 'none'] : ['Watching tonight', 'none'],
    menu: [`${money(Math.round(menuMoves.reduce((s, c) => s + c.value, 0)))}/wk in ${menuMoves.length} moves`, 'mod'],
    purchasing: [`${money(Math.round(d.inv.priceLeg))} vendor rises, 28 days`, 'obs'],
    inventory: d.usage.kitchenWeek > 0 ? [`${money(Math.round(d.usage.kitchenWeek))}/wk past tolerance`, 'est'] : ['Inside tolerance', 'none'],
    bar: d.usage.barWeek > 0 ? [`${money(Math.round(d.usage.barWeek))}/wk past tolerance`, 'est'] : ['Inside tolerance', 'none'],
    kitchen: ['$0 claimable', 'none'],
    foh: ['$0 claimable', 'none'],
    controls: d.staff.signalCount ? [`${money(Math.round(d.staff.types.postVoid.excess + d.staff.types.comps.excess + d.staff.types.disc.excess))} over limit, 28 days`, 'obs'] : ['Everyone inside limits', 'none'],
    channels: [`${money(Math.round(d.chan.markupLo))} to ${money(Math.round(d.chan.markupHi))}/wk`, 'est'],
  };
  /* Sample notes describe the sample data; once inputs cover an area, its note is built from the figures. */
  const inp = d.inputs || {};
  const names = (cat) => listing(d.usage.flagged.filter((r) => r.cat === cat).map((r) => r.label.replace(/\s*\(.*\)$/, '').replace(/,.*$/, '').toLowerCase()));
  const live = {
    menu: (inp.recipes || room.menuReplaced) && [menuMoves.length ? 'act' : 'understand', menuMoves.length ? `${menuMoves.length} price move${menuMoves.length === 1 ? '' : 's'} ranked from your menu` : 'No price move clears the bar yet'],
    inventory: (inp.counts || inp.waste || room.menuReplaced) && (d.usage.kitchenWeek > 0 ? ['detect', `${names('Kitchen')} past tolerance; check portions and waste`] : ['understand', 'Counted kitchen items inside tolerance']),
    bar: (inp.counts || room.menuReplaced) && (d.usage.barWeek > 0 ? ['detect', `${names('Bar')} past tolerance`] : ['understand', 'Counted bar items inside tolerance']),
    controls: inp.exceptions && (d.staff.signalCount ? ['act', `${d.staff.signalCount} limit${d.staff.signalCount === 1 ? '' : 's'} crossed in 28 days`] : ['understand', 'Everyone inside their limits']),
  };
  return AREA_DEFS.map((a) => {
    if (a.stage) return a;
    const [stage, note] = live[a.id] || room.areas[a.id];
    const [fig, claim] = figs[a.id];
    return { ...a, stage, note: tmpl(note, { ceiling: money(d.tables?.ready ? d.tables.ceiling : 0) }), fig, claim };
  });
}

/**
 * Areas of a room on its own data: an area speaks only from what was entered
 * for it (the same notes the sample switches to once inputs cover an area),
 * and every other area says it needs data. No figure is carried over.
 */
function ownAreas(room, d) {
  const inp = d.inputs || {};
  const menuMoves = d.candidates.filter((c) => c.lever === 'Menu');
  const names = (cat) => listing(d.usage.flagged.filter((r) => r.cat === cat).map((r) => r.label.replace(/\s*\(.*\)$/, '').replace(/,.*$/, '').toLowerCase()));
  const kitchen = d.usage.rows.some((r) => r.cat !== 'Bar');
  const bar = d.usage.rows.some((r) => r.cat === 'Bar');
  const over = d.staff.types.postVoid.excess + d.staff.types.comps.excess + d.staff.types.disc.excess;
  const live = {
    menu: inp.recipes && (menuMoves.length
      ? ['act', `${menuMoves.length} price move${menuMoves.length === 1 ? '' : 's'} ranked from your menu`, `${money(Math.round(menuMoves.reduce((s, c) => s + c.value, 0)))}/wk in ${menuMoves.length} moves`, 'mod']
      : ['understand', d.menu.uncosted ? `${d.menu.uncosted} dish${d.menu.uncosted === 1 ? '' : 'es'} still need a plate cost` : 'No price move clears the bar yet', 'No moves yet', 'none']),
    /* One invoice line is a price, not a change: a rise is only reported once an item has been invoiced twice. */
    purchasing: inp.invoices && (room.invoices.some((i) => i.lines > 1)
      ? ['understand', 'Vendor price moves from your invoice lines', `${money(Math.round(d.inv.priceLeg))} vendor rises`, 'obs']
      : ['understand', 'Prices on file; a later invoice shows what moved', 'Prices on file', 'none']),
    inventory: inp.counts && kitchen && (d.usage.kitchenWeek > 0 ? ['detect', `${names('Kitchen')} past tolerance; check portions and waste`, `${money(Math.round(d.usage.kitchenWeek))}/wk past tolerance`, 'est'] : ['understand', 'Counted kitchen items inside tolerance', 'Inside tolerance', 'none']),
    bar: inp.counts && bar && (d.usage.barWeek > 0 ? ['detect', `${names('Bar')} past tolerance`, `${money(Math.round(d.usage.barWeek))}/wk past tolerance`, 'est'] : ['understand', 'Counted bar items inside tolerance', 'Inside tolerance', 'none']),
    controls: inp.exceptions && (d.staff.signalCount ? ['act', `${d.staff.signalCount} limit${d.staff.signalCount === 1 ? '' : 's'} crossed in 28 days`, `${money(Math.round(over))} over limit, 28 days`, 'obs'] : ['understand', 'Everyone inside their limits', 'Everyone inside limits', 'none']),
  };
  return AREA_DEFS.map((a) => {
    if (a.stage) return a;
    const [stage, note, fig, claim] = live[a.id] || ['none', 'Needs your data', 'No data yet', 'none'];
    return { ...a, stage, note, fig, claim };
  });
}

/* ------------------------------------------------------------------ narrative gates
   Room content is written for the sample data. A card or agenda line that
   names a condition carries `when`; once inputs clear that condition the line
   goes (or falls back to `alt`), so the story never contradicts the figures. */
export function whenOk(cond, d) {
  if (!cond) return true;
  const [k, arg] = cond.split(/:(.*)/s);
  switch (k) {
    case 'stale': return d.feeds.some((f) => f.name === arg && f.state !== 'healthy');
    case 'cand': return d.candidates.some((c) => c.id === arg && c.value > 0.5);
    case 'staff': return d.room.staff.some((s) => s.name === arg);
    case 'flagged': return d.usage.flagged.length > 0;
    case 'flag': return d.usage.flagged.some((r) => r.item === arg);
    case 'signal': return d.staff.types[arg === 'voids' ? 'postVoid' : arg].over > 0;
    default: return true;
  }
}
function gate(list, d) {
  return (list || []).flatMap((x) => (whenOk(x.when, d) ? [x] : x.alt ? [{ ...x, body: x.alt, decision: undefined, when: undefined }] : []));
}
const listing = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/* ------------------------------------------------------------------ one room, everything */
const ROOM_CACHE = new WeakMap();
/**
 * Tonight's pace, counted from the room's live covers: covers so far against
 * what a comparable night had by the same time. One source for every screen
 * (never a typed percentage).
 * @returns {{ so: number, usual: number, factor: number, pace: number } | null}
 */
/** Dinner service runs in 15-minute slots from 5:00 pm: slot i starts at serviceTimes(n)[i] ("5:00", "5:15", …). */
export function serviceTimes(n) {
  return Array.from({ length: n }, (_, i) => { const m = 17 * 60 + i * 15; const h = Math.floor(m / 60), mm = m % 60; return `${h - 12}:${mm ? mm : '00'}`; });
}

/**
 * Tonight's same-night cut on the sample's scene: one server off from the cut
 * slot to close, priced at servers' own average pay. One source for Service,
 * Today and the room's narrative. null when the room has no cut or no wage.
 */
export function serviceCut(room) {
  const sv = room?.service;
  if (!sv || sv.mode !== 'cut' || !Array.isArray(sv.comp)) return null;
  const start = 17 * 60, at = start + (sv.cutSlot ?? 12) * 15, end = start + sv.comp.length * 15;
  const wage = room.levers?.serverWage;
  const hours = (end - at) / 60;
  return { at, end, hours, wage: wage > 0 ? wage : null, value: wage > 0 ? Math.round(hours * wage) : null };
}

export function servicePace(sv) {
  if (!sv || !Array.isArray(sv.actual) || !Array.isArray(sv.comp)) return null;
  const n = sv.now ?? sv.actual.length;
  const so = sv.actual.slice(0, n).reduce((a, b) => a + b, 0);
  const usual = sv.comp.slice(0, n).reduce((a, b) => a + b, 0);
  if (!usual) return null;
  const factor = so / usual;
  return { so, usual, factor, pace: Math.round((factor - 1) * 100) };
}

export function deriveRoom(ds, roomId) {
  let byRoom = ROOM_CACHE.get(ds);
  if (!byRoom) { byRoom = new Map(); ROOM_CACHE.set(ds, byRoom); }
  if (!byRoom.has(roomId)) byRoom.set(roomId, deriveRoomUncached(ds, roomId));
  return byRoom.get(roomId);
}
function deriveRoomUncached(ds, roomId) {
  const room = ds.rooms[roomId];
  const inputs = ds.inputs?.[roomId] || {};
  const menuS = menuStats(room.menu);
  const invS = invoiceStats(room.invoices);
  const staffS = staffStats(room.staff, room.peopleHidden ? room.staffTotals : null);
  const week = weekStats(room, menuS, staffS);
  const usageS = usageStats(room);
  const pack = packagingModel(room);
  const chanS = channelStats(room.channels, week.foodRate, pack);
  pack.use = packagingUse(pack, chanS.channels);
  pack.rises = packagingRises(pack);
  const hist = historyStats(room, week, ds.matchedWeeks);
  const allProof = proofList(ds);
  const proofs = allProof.filter((p) => p.loc === roomId);
  const banked = bankedStats(proofs);
  const own = !!(room.ownBase || inputs.profile || inputs.exceptions || room.menuReplaced);
  const priceLab = priceLabFor(room, menuS, hist);
  // Tables: every seat and turn figure, read once (Lever Check, All rooms, Sous, the Tables page and a room's own findings share it).
  const tables = tablesModel(room);
  const candidates = valueCandidates(room, { menuS, invS, staffS, usageS, chanS, own, inputs, priceLab, week, hist, tables });
  const salmon = menuS.menu.find((m) => m.key === 'salmon');
  const salmonCand = candidates.find((c) => c.kind === 'price' && c.item === 'salmon');
  const salmonMove = salmonCand?.move || null;
  const feeds = feedsFor(room, inputs, salmonMove ? Math.round(salmonMove.delta) : 0);
  /* Held findings are stamped once, here, so the plan and every page agree on what may be acted on. */
  candidates.forEach((c) => { c.blocked = heldReason(c, room, feeds); });
  const plan = choosePlan(candidates, room.managerHours);
  /* Every change found, added up once (lib/data/potential.js): the one weekly total every page leads with. */
  const potential = fullPotential(candidates);
  const exposure = potential.value;
  const d = {
    id: roomId, room, profile: room.profile, inputs,
    menu: menuS, inv: invS, staff: staffS, week, usage: usageS, chan: chanS, pack, hist,
    /* Deliveries against their invoices: Observed, kept apart from exposure and savings (lib/data/receiving.js). */
    recv: receivingStats(room.deliveries || []),
    proofs, allProof, banked, candidates, plan, exposure, potential, feeds, priceLab,
    staleCount: feedHealth(feeds).stale, feedHealth: feedHealth(feeds),
    /* What each figure is complete through and when its source last came in (lib/data/freshness.js); pages add the clock. */
    dataThrough: dataThrough(room, inputs),
    salmon, salmonMove,
    /* Own restaurant entered: profile, team or a replaced menu. */
    ownData: own,
    /* True while the room holds no data of its own (lib/data/empty.js): every rate is null and nothing is recommended. */
    blank: !!room.blank,
    claimable: hist.marginMove == null ? 0 : Math.max(0, Math.min(banked.week, hist.marginMove)),
  };
  d.unexplained = hist.marginMove == null ? null : hist.marginMove - d.claimable;
  /* What is on the shelf now: the last count worked forward (lib/data/stock-now.js), read once for every page. */
  d.stock = stockNow(d, { today: ds.now?.iso || NOW.iso });
  d.queue = gate(room.queue, d);
  d.alarms = gate(room.alarms, d);
  d.tables = tables;
  d.areas = areasFor(room, d);
  d.draft = draftPlan(room, tables);
  const chosen = plan.sorted.filter((c) => plan.chosen.has(c.id));
  d.tokens = {
    salmonWk: salmonMove ? `about ${money(Math.round(salmonMove.delta))}/wk` : 'no estimate',
    salmonLost: salmonMove ? Math.round(salmonMove.lost) : 0,
    banked: money(banked.week),
    room: room.profile.short,
    planCount: ['No', 'One', 'Two', 'Three', 'Four', 'Five'][chosen.length] || chosen.length,
    planList: chosen.map((c) => c.title.charAt(0).toLowerCase() + c.title.slice(1)).join('; '),
    ceiling: money(d.tables?.ready ? d.tables.ceiling : 0),
    markupRange: chanS.markupLo == null ? 'no estimate' : `${money(Math.round(chanS.markupLo))} to ${money(Math.round(chanS.markupHi))}/wk`,
    deliveryShare: chanS.deliveryShare == null ? 'no data' : pct(chanS.deliveryShare, 0),
    refunds: money(chanS.deliveryRefunds),
    compsExcess: money(Math.round(staffS.types.comps.excess)),
    bourbonGap: pct(usageS.rows.find((r) => r.item === 'Bourbon (oz)')?.pct || 0),
    wcmWeeks: hist.rows[38] && hist.rows[51] ? `${51 - 38} weeks` : 'recent weeks',
    wcmSlide: hist.rows[38] && hist.rows[51] ? money(Math.max(0, hist.rows[38].wcm - hist.rows[51].wcm), { cents: true }) : 'no estimate',
    flaggedList: listing(usageS.flagged.map((r) => r.label.replace(/\s*\(.*\)$/, '').replace(/,.*$/, '').toLowerCase())),
    flaggedLead: usageS.flagged.length === 1 ? 'It is' : usageS.flagged.length === 2 ? 'Both are' : `All ${['', '', '', 'three', 'four', 'five', 'six'][usageS.flagged.length] || usageS.flagged.length} are`,
  };
  candidates.forEach((c) => { d.tokens[c.id] = `about ${money(Math.round(c.value))}/wk`; });
  /* The room's coming overtime, for its queue card: the same hours and dollars as the plan's move. */
  const cut = serviceCut(room);
  d.tokens.cutTonight = cut?.value != null ? money(cut.value) : 'no estimate';
  if (cut) d.tokens.cutAt = `${Math.floor(cut.at / 60) % 12 || 12}:${String(cut.at % 60).padStart(2, '0')}`;
  /* Figures the room's written cards quote, each read from the data it describes. */
  const feedAge = (name) => { const f = feeds.find((x) => x.name === name); return f ? f.last : 'unknown'; };
  const held = candidates.filter((c) => c.blocked && /recipe/i.test(String(c.blocked)));
  const t = room.tickets || {};
  const stations = t.stations || [];
  const top = stations.find((x) => x[0] === t.bottleneck) || stations[0];
  const bourbon = usageS.rows.find((r) => r.item === 'Bourbon (oz)');
  const comps = staffS.types.comps.signals || [];
  const sv = salmonMove && salmon ? { from: money(salmon.price), to: money(salmonMove.to), step: money(Math.abs(salmonMove.to - salmon.price)) } : null;
  /* Where the schedule's short and idle hours sit, from the room's own services: the fewest services that hold most of them. */
  const services = Object.values(room.labour || {}).filter((v) => v && Array.isArray(v.sched) && Array.isArray(v.need) && v.label);
  const where = (gap) => {
    const rows = services.map((v) => ({ label: v.label, h: v.sched.reduce((t, s, i) => t + Math.max(0, gap(s, v.need[i])), 0) })).filter((x) => x.h > 0).sort((a, b) => b.h - a.h);
    const total = rows.reduce((t, x) => t + x.h, 0);
    if (!total) return 'nowhere this week';
    const top = [];
    for (const x of rows) { top.push(x); if (top.reduce((t, y) => t + y.h, 0) / total >= 0.6) break; }
    return top.length > 3 ? 'spread across the week' : `mostly ${listing(top.map((x) => x.label))}`;
  };
  Object.assign(d.tokens, {
    shortWhere: where((s, n) => n - s), idleWhere: where((s, n) => s - n),
    ageRecipes: feedAge('Recipe costs'), age7shifts: feedAge('7shifts'), ageKds: feedAge('Kitchen display'),
    recipeHeld: held.length ? `Unblocks ${held.length} action${held.length === 1 ? '' : 's'}` : 'Keeps food cost current',
    recipeHeldList: held.length ? `${listing(held.map((c) => c.title.charAt(0).toLowerCase() + c.title.slice(1)))} ${held.length === 1 ? 'needs' : 'need'} them` : 'Nothing this week waits on them',
    salmonFrom: sv?.from ?? 'today’s price', salmonTo: sv?.to ?? 'a new price', salmonStep: sv?.step ?? 'more',
    pausedBanked: money(banked.paused),
    compsLead: comps[0]?.name ?? (staffS.types.comps.over > 0 ? 'someone' : 'Nobody'),
    bourbonTol: bourbon ? pct(bourbon.tol ?? 0.04, 0) : 'its',
    labourRate: week.labourRate == null ? 'no data' : pct(week.labourRate),
    idleH: String(room.labour?.kpis?.idle ?? 0), shortH: String(room.labour?.kpis?.short ?? 0), pace: String(room.labour?.kpis?.rate ?? ''),
    bottleneckShare: top ? `${top[1]}%` : 'most',
    peakTicket: t.sat?.length ? `${Math.round(Math.max(...t.sat))} minutes` : 'long',
  });
  /* A written move's reason quotes the room's own figures. */
  candidates.forEach((c) => { if (c.why) c.why = tmpl(c.why, d.tokens); });
  d.areas = d.areas.map((a) => (a.note ? { ...a, note: tmpl(a.note, d.tokens) } : a));
  const otMove = candidates.find((c) => c.ot);
  if (otMove) Object.assign(d.tokens, { otPrevented: money(Math.round(otMove.value)), otHours: String(Math.round(otMove.ot.hours * 10) / 10), otProjected: String(otMove.ot.hours + otMove.ot.weekly) });
  return d;
}

/* ------------------------------------------------------------------ the group */
const GROUP_CACHE = new WeakMap();
export function deriveGroup(ds) {
  if (!GROUP_CACHE.has(ds)) GROUP_CACHE.set(ds, deriveGroupUncached(ds));
  return GROUP_CACHE.get(ds);
}
function deriveGroupUncached(ds) {
  /* The group's own rooms (a GM sees only theirs). A room whose data can't be read is left out and named in
     `failed`, so the group totals say they cover fewer rooms instead of passing a partial sum off as the group's. */
  const failed = [];
  const rooms = Object.keys(ds.rooms).flatMap((id) => {
    try { return [deriveRoom(ds, id)]; } catch (err) { failed.push({ id, name: ds.rooms[id]?.profile?.short || ds.rooms[id]?.profile?.name || id, error: String(err?.message || err).slice(0, 200) }); return []; }
  });
  const row = (d) => {
    const testing = d.proofs.filter((p) => p.outcome === 'testing');
    return {
      id: d.id, name: d.profile.short, banked: d.banked.week, paused: d.banked.paused, earned: d.week.earned, net: d.week.net,
      alarms: d.alarms.length, tests: testing.length, stale: d.staleCount,
      note: d.alarms[0]?.title || (testing[0] ? `${testing[0].title}: ${testing[0].checkpoint || testing[0].held}` : d.banked.reversed[0] ? `${d.banked.reversed[0].title} reversed` : 'Quiet week'),
      d,
    };
  };
  const rows = rooms.map(row);
  /* A room with no data of its own has no value to compare: null, shown as "No data", never a zero that would rank it. */
  const pctOf = (x) => (x == null ? null : x * 100);
  const cmp = [
    { k: 'Labor, share of sales', better: 'low', v: rooms.map((d) => pctOf(d.week.labourRate)), f: (x) => `${x.toFixed(1)}%` },
    { k: 'Margin per cover', better: 'high', v: rooms.map((d) => d.week.marginPerCover), f: (x) => `$${x.toFixed(2)}` },
    { k: 'Comps and voids, share of sales', better: 'low', v: rooms.map((d) => pctOf(ratio(d.staff.types.comps.week + d.staff.types.postVoid.week, d.week.net))), f: (x) => `${x.toFixed(1)}%` },
    { k: 'Delivery, share of sales', better: 'neutral', v: rooms.map((d) => pctOf(d.chan.deliveryShare)), f: (x) => `${x.toFixed(1)}%` },
    { k: 'Friday lunch ticket time', better: 'low', v: rooms.map((d) => (d.room.ownBase ? (d.room.tickets.own ? d.room.tickets.friLunch ?? null : null) : d.room.tickets.friLunch)), f: (x) => `${x} min` },
    { k: 'Seats in use, open hours', better: 'high', v: rooms.map((d) => (d.tables?.ready ? d.tables.kpis.seatUse : null)), f: (x) => `${x}%`, none: '—' },
    { k: 'Usage past tolerance, per week', better: 'low', v: rooms.map((d) => (d.room.ownBase && !d.usage.rows.length ? null : d.usage.week)), f: (x) => money(Math.round(x)) },
    { k: 'Banked per manager-hour', better: 'high', v: rooms.map((d) => (d.room.ownBase ? null : d.room.bankedPerHour)), f: (x) => `$${x}` },
  ].map(({ none, ...c }) => ({ ...c, f: (x) => (x == null ? none ?? 'No data' : c.f(x)) }));
  return {
    rooms, rows, cmp, failed, matchedWeeks: ds.matchedWeeks || [],
    banked: rows.reduce((s, r) => s + r.banked, 0),
    paused: rows.reduce((s, r) => s + r.paused, 0),
    earned: rows.reduce((s, r) => s + r.earned, 0),
    alarms: rows.reduce((s, r) => s + r.alarms, 0),
    stale: rows.reduce((s, r) => s + r.stale, 0),
    proofs: proofList(ds),
  };
}

export { OWN_FINDING_IDS };
/** Every finding id in the dataset (for static routes). */
export function allFindingIds(ds) {
  /* Own-dish price moves are created by inputs, so their routes always exist. */
  return [...new Set([...ROOM_IDS.flatMap((id) => deriveRoom(ds, id).candidates.map((c) => c.id)), ...OWN_PRICE_IDS, ...OWN_FINDING_IDS])];
}
