/**
 * Apply hand-entered inputs to the dataset. Pure: returns a new dataset and
 * never mutates the seed.
 *
 * inputs shape: { [roomId]: { [kind]: { rows, date, label, n, opts? } } }
 * Kinds: toast, days, profile, recipes, invoices, counts, waste, channels, packaging (to-go specs), exceptions,
 * shifts (the staff schedule, with clock-ins once they're known) and services
 * (guests and servers by hour on past dates: the room's own service history).
 * `toast` is the summary of the group's own Toast data exports (lib/data/toast.js);
 * it goes first, so anything entered by hand still overrides it.
 * opts.replace (recipes, exceptions) swaps the sample menu or team for the
 * rows entered. When the menu is replaced, the sample figures that haven't
 * been entered yet (team, exceptions, channels, invoices, history) are scaled
 * to the new sales, so a restaurant of any size reads sensibly.
 *
 * A room built on `emptyRoom` (lib/data/empty.js, `ownBase`) has no sample
 * figures to replace or scale: each kind adds only the rows entered, a cost
 * nobody entered stays null (never the sample's rate, never a default), and
 * its weeks are the dated weeks that were entered, in date order.
 *
 * Verified packets are never touched here: their rates are frozen in the
 * packet. Inputs change menus, costs, counts and exceptions, which move
 * estimates, observed figures and detectors only.
 */

import { theoreticalUsage } from './seed.js';
import { specsFromRows } from './packaging.js';
import { measuredServiceRate } from './levers.js';
import { isBillRow, rollBills } from './bill-rows.js';

/** The US time zones a restaurant can pick on its profile, in plain words, and the clock each one is. */
export const TIME_ZONES = {
  Eastern: 'America/New_York', Central: 'America/Chicago', Mountain: 'America/Denver', Arizona: 'America/Phoenix',
  Pacific: 'America/Los_Angeles', Alaska: 'America/Anchorage', Hawaii: 'Pacific/Honolulu',
};

export const KIND_LABEL = {
  profile: 'Restaurant profile',
  recipes: 'Recipe costs',
  invoices: 'Invoice lines',
  deliveries: 'Deliveries checked',
  counts: 'Inventory count',
  waste: 'Waste log',
  channels: 'Sales by channel',
  packaging: 'Packaging specs',
  exceptions: 'Register exceptions',
  toast: 'Toast data export',
  days: 'Daily sales and labor',
  shifts: 'Staff schedule',
  services: 'Guests by hour',
};

/** Every kind the engine and the server accept: the hand-entered ones plus the Toast import. */
export const INPUT_KINDS = ['profile', 'recipes', 'invoices', 'deliveries', 'counts', 'waste', 'channels', 'packaging', 'exceptions', 'toast', 'days', 'shifts', 'services'];

const norm = (s) => String(s || '').trim().toLowerCase();

const slug = (s) => norm(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'dish';
/* A dish we have no history for gets the menu's typical elasticity, with a wide
   standard error, so any price move on it comes out Modelled with a wide band. */
const NEW_DISH_E = -1.0;
const NEW_DISH_SE = 0.45;

function applyRecipes(room, rows, opts = {}) {
  const match = (m, x) => norm(x.dish) === norm(m.name) || norm(x.dish) === norm(m.key);
  const updated = (m, r) => ({ ...m, price: r.price ?? m.price, cost: r.cost ?? m.cost, units: r.units ?? m.units, cat: r.category || m.cat, ...(r.cost != null && !r.estimated ? { costEstimated: undefined } : {}) });
  const used = new Set();
  const fresh = (r) => {
    let k = `own-${slug(r.dish)}`;
    while (used.has(k)) k += '-x';
    used.add(k);
    return { key: k, name: r.dish, cat: r.category || 'Food', price: r.price, cost: r.cost, units: r.units, e: NEW_DISH_E, se: NEW_DISH_SE, added: true };
  };
  let menu;
  if (opts.replace) {
    menu = rows.map((r) => {
      const m = room.menu.find((x) => !x.balancing && match(x, r));
      return m ? { ...updated(m, r), name: r.dish } : fresh(r);
    }).filter((m) => m.units > 0);
  } else {
    menu = room.menu.map((m) => {
      const r = rows.find((x) => match(m, x));
      return r ? updated(m, r) : m;
    });
    rows.filter((r) => !room.menu.some((m) => match(m, r)) && r.units > 0).forEach((r) => menu.push(fresh(r)));
  }
  /* Entered recipe costs are current: a change waiting on them is no longer blocked (findingBlocked). */
  return { ...room, menu, menuReplaced: !!opts.replace || room.menuReplaced, ...(rows.some((r) => r.cost != null) ? { recipesEntered: true } : {}) };
}

function applyProfile(room, rows) {
  const r = rows[0];
  if (!r) return room;
  const short = r.short || r.name.replace(/^the\s+/i, '').split(/\s+/).slice(0, 2).join(' ');
  return {
    ...room,
    profile: { ...room.profile, name: r.name, short, seats: r.seats, gm: r.gm || room.profile.gm, own: true, ...(/^[A-Za-z]{2}$/.test(String(r.state || '').trim()) ? { state: String(r.state).trim().toUpperCase() } : {}), ...(String(r.city || '').trim() ? { city: String(r.city).trim().replace(/\s+/g, ' ') } : {}), ...(r.laborTarget > 0 ? { laborTarget: r.laborTarget / 100 } : {}), ...(Number.isInteger(r.openDays) && r.openDays >= 1 && r.openDays <= 7 ? { openDays: r.openDays } : {}) },
    anchor: { ...room.anchor, covers: r.covers },
    coversSet: true,
    // The zone picked on the profile is the room's clock (Sous, the day loop, Today, tasks read room.tz). A register
    // that states its own zone still decides for the day pages (server/page/daily.ts).
    ...(TIME_ZONES[r.timeZone] && room.tzSource !== 'toast' ? { tz: TIME_ZONES[r.timeZone], tzSource: 'profile' } : {}),
  };
}

/* Deliveries checked at the door. Once a room has its own, the sample's are
   gone: only lines someone checked in count. The stored rows are already
   merged (page/inputs.js mergeRows), and a line entered twice keeps its last
   version. Nothing else in the room moves: what is owed back is read from
   these lines alone (lib/data/receiving.js). */
const deliveryKey = (r) => `${r.date}|${norm(r.vendor)}|${norm(r.invoice)}|${norm(r.item)}`;
function applyDeliveries(room, rows) {
  const byKey = new Map();
  rows.forEach((r) => {
    const line = { date: r.date, invoice: String(r.invoice), vendor: r.vendor, item: r.item, unit: r.unit || 'each', billed: r.billed, received: r.received, price: r.unit_price };
    byKey.set(deliveryKey(line), line);
  });
  return { ...room, deliveries: [...byKey.values()].sort((a, b) => String(a.date).localeCompare(String(b.date))) };
}

function applyInvoices(room, rows) {
  const invoices = room.invoices.map((s) => ({ ...s }));
  /* Real invoices (lines with an invoice number) become the two 28-day periods every supplier figure compares
     (lib/data/bills.js rollBills). An undated price typed for an item that now has invoices gives way to them. */
  const bills = rows.filter((r) => isBillRow(r) && r.date);
  const seen = new Set(bills.map((r) => norm(r.item)));
  const lines = bills.length ? [...rows.filter((r) => !r.date && !seen.has(norm(r.item))), ...rollBills(rows.filter((r) => r.date), room.invoices)] : rows;
  /* Earlier periods first (a line with no date counts as the earliest), so the latest line for an item is its price now. */
  const ordered = lines.map((r, i) => ({ r, i })).sort((a, b) => String(a.r.date ?? '').localeCompare(String(b.r.date ?? '')) || a.i - b.i).map((x) => x.r);
  ordered.forEach((r) => {
    const hit = invoices.find((s) => norm(s.item) === norm(r.item));
    if (hit) {
      /* An item the room added itself: its first line becomes the 28 days before, so "what you bought" compares two real quantities. */
      if (hit.added && !(hit.lines > 1)) hit.q0 = hit.q1;
      hit.p1 = r.unit_price;
      /* A few days of invoices are not a sample line's 28 days: its price moves, its quantity waits. */
      if (!(r.partial && !hit.added)) hit.q1 = r.qty;
      /* How many lines this item has: a price move needs at least two. */
      hit.lines = (hit.lines || 1) + 1;
      if (r.vendor) hit.vendor = r.vendor;
      /* The dates of the two prices compared, when entered: the market check reads the same months (findings-own.js). */
      if (hit.added && r.date) hit.d1 = r.date;
    } else {
      invoices.push({ item: r.item, unit: r.unit || 'each', vendor: r.vendor || 'Unknown vendor', p0: r.unit_price, p1: r.unit_price, q0: 0, q1: r.qty, added: true, ...(r.date ? { d0: r.date, d1: r.date } : {}) });
    }
  });
  return { ...room, invoices, ...(bills.length ? { bills, seedInvoices: room.invoices } : {}) };
}

function applyCounts(room, rows) {
  const match = (c, x) => norm(x.item) === norm(c.item) || norm(x.item) === norm(c.label);
  const counts = room.counts.map((c) => {
    const r = rows.find((x) => match(c, x));
    if (!r) return c;
    return { ...c, open: r.open ?? c.open, close: r.close, received: r.received ?? c.received, cost: r.unit_cost ?? c.cost, ...(r.expected != null ? { theo: r.expected } : {}), ...(r.area ? { cat: r.area } : {}), counted: true };
  });
  rows.filter((r) => !room.counts.some((c) => match(c, r))).forEach((r) => {
    counts.push({ item: r.item, unit: r.unit || 'each', open: r.open ?? 0, received: r.received ?? 0, close: r.close, cost: r.unit_cost ?? 0, theo: r.expected ?? 0, tol: 0.05, cat: r.area || 'Kitchen', counted: true, added: true });
  });
  return { ...room, counts };
}

function applyWaste(room, rows) {
  const toItem = (x) => room.counts.find((c) => norm(c.item) === norm(x) || norm(c.label) === norm(x))?.item || x;
  return { ...room, waste: [...(room.waste || []), ...rows.map((r) => ({ ...r, item: toItem(r.item) }))] };
}

function applyChannels(room, rows) {
  const channels = room.channels.map((c) => {
    const r = rows.find((x) => norm(x.channel) === norm(c.name) || norm(x.channel) === c.k);
    if (!r) return c;
    return { ...c, sales: r.sales, avg: r.orders ? r.sales / r.orders : c.avg, refunds: r.refunds ?? c.refunds, ...(r.fee_pct != null ? { fee: r.fee_pct / 100, feeEntered: true } : {}), ...(r.per_order_fee != null ? { perOrderFee: r.per_order_fee } : {}) };
  });
  /* A room on its own data has no channel list to update: add the channels entered, with the commission when it was entered. Packaging is not known until someone enters it. */
  if (room.ownBase) {
    const has = (r) => channels.some((c) => norm(r.channel) === norm(c.name) || norm(r.channel) === c.k);
    rows.filter((r) => r.channel && !has(r)).forEach((r) => {
      channels.push({ k: CHANNEL_KEY[norm(r.channel)] || `own-${slug(r.channel)}`, name: r.channel, sales: r.sales, avg: r.orders ? r.sales / r.orders : null, fee: null, pack: null, refunds: r.refunds ?? 0, added: true, ...(r.fee_pct != null ? { fee: r.fee_pct / 100, feeEntered: true } : {}), ...(r.per_order_fee != null ? { perOrderFee: r.per_order_fee } : {}) });
    });
  }
  return { ...room, channels };
}

/* Packaging specs: the rows for a dish or an order replace that spec. */
function applyPackaging(room, rows) {
  return { ...room, packSpecs: specsFromRows(room, rows) };
}

const CHANNEL_KEY = { 'dine-in': 'dine', takeout: 'take', doordash: 'dd', 'uber eats': 'ue' };

const DEFAULT_RATE = 16.5;
function applyExceptions(room, rows, opts = {}) {
  const sample = room.staff.map((s) => ({ ...s }));
  const staff = opts.replace ? [] : sample;
  rows.forEach((r) => {
    const hit = (opts.replace ? sample : staff).find((s) => norm(s.name) === norm(r.employee));
    const vals = { sales: r.sales, postVoid: r.post_send_voids, comps: r.comps, disc: r.discounts, ...(r.hours != null ? { hours: r.hours } : {}), ...(r.rate != null ? { rate: r.rate } : {}), ...(r.role ? { role: r.role } : {}) };
    if (hit) {
      Object.assign(hit, vals);
      if (opts.replace) staff.push(hit);
    } else staff.push({ name: r.employee, role: r.role || (r.sales > 0 ? 'Server' : 'Line cook'), rate: room.ownBase ? null : DEFAULT_RATE, hours: 0, ...vals, added: true });
  });
  return { ...room, staff, staffSet: true };
}

/* Toast export summary: the group's own sales, team, hours and timings replace
   the sample's. Dishes Toast sold but nobody has costed yet carry a plate cost
   at the room's sample food-cost rate, flagged costEstimated, until Recipe
   costs are entered for them. */
function applyToast(room, rows) {
  const t = rows[0];
  if (!t) return room;
  let out = { ...room, fromToast: { end: t.end, weeks: t.weeksCovered, files: t.files || [], ...(Array.isArray(t.toast?.openWeekdays) ? { openWeekdays: t.toast.openWeekdays } : {}) } };
  const recipes = t.rows?.recipes || [];
  if (recipes.length) {
    const sampleRate = room.menu.reduce((s, m) => s + m.cost * m.units, 0) / Math.max(1, room.menu.reduce((s, m) => s + m.price * m.units, 0));
    const priced = recipes.map((r) => {
      const m = room.menu.find((x) => !x.balancing && (norm(x.name) === norm(r.dish) || norm(x.key) === norm(r.dish)));
      if (room.ownBase) return { ...r, cost: r.cost ?? null };
      return m ? { ...r, cost: m.cost } : { ...r, cost: Math.round(r.price * sampleRate * 100) / 100, estimated: true };
    });
    out = applyRecipes(out, priced, { replace: true });
    const est = new Set(priced.filter((r) => r.estimated).map((r) => norm(r.dish)));
    out.menu = out.menu.map((m) => (est.has(norm(m.name)) ? { ...m, costEstimated: true } : m));
  }
  if (t.rows?.exceptions?.length) out = applyExceptions(out, t.rows.exceptions, { replace: true });
  if (t.rows?.channels?.length) {
    out = applyChannels(out, t.rows.channels);
    /* A channel Toast saw no sales on had none: never leave the sample's figures standing in for it. */
    const seen = new Set(t.rows.channels.map((c) => norm(c.channel)));
    out.channels = out.channels.map((c) => (seen.has(norm(c.name)) || seen.has(c.k) ? c : { ...c, sales: 0, refunds: 0, none: true }));
  }
  const T = t.toast || {};
  if (T.covers) out.anchor = { ...out.anchor, covers: T.covers };
  if (T.tieout) out.tieout = T.tieout;
  if (T.history?.length && room.ownBase && t.end) {
    let hist = out.history;
    for (const h of T.history) {
      const start = new Date(Date.parse(`${t.end}T00:00:00Z`) - (6 + 7 * h.ago) * 864e5).toISOString().slice(0, 10);
      hist = putWeek(hist, start, { net: h.net, covers: h.covers || null, ...(h.coversMissing ? { coversMissing: h.coversMissing } : {}), labour: h.labour ?? null, ...(h.turn != null ? { turn: h.turn } : {}), ...(h.otMin != null ? { otMin: h.otMin } : {}), ...(h.days != null ? { days: h.days } : {}) });
    }
    out.history = hist;
  } else if (T.history?.length) {
    const hist = out.history.map((h) => ({ ...h }));
    const foodRate = out.anchor.foodRate ?? 0.3;
    for (const h of T.history) {
      const row = hist[hist.length - 1 - h.ago];
      if (!row) continue;
      // A week whose guest counts were blank is missing, never the copied sample's guests (loop audit, stage 1).
      row.net = h.net; row.covers = h.covers == null ? null : h.covers || row.covers;
      if (h.coversMissing) row.coversMissing = h.coversMissing; else delete row.coversMissing;
      row.food = Math.round(h.net * foodRate);
      // No clock-ins that week (no TimeEntries.csv, or none dated then): labor is missing, never the sample's.
      row.labour = h.labour ?? null;
      row.earned = row.labour == null ? null : row.net - row.food - row.labour;
      if (h.turn != null) row.turn = h.turn;
      if (h.otMin != null) row.otMin = h.otMin;
      if (h.days != null) row.days = h.days;
      if (t.end) {
        const start = new Date(Date.parse(`${t.end}T00:00:00Z`) - (6 + 7 * h.ago) * 864e5);
        row.iso = start.toISOString().slice(0, 10);
        row.label = start.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
        row.month = start.getUTCMonth(); row.year = start.getUTCFullYear();
      }
      row.own = true;
    }
    out.history = hist;
  }
  if (T.history?.length) {
    /* The latest full week Toast has is the week: its own sales and clock-in pay, not the menu model's 4-week average (a week typed by hand still wins). */
    const w0 = T.history.find((h) => h.ago === 0);
    const open = Array.isArray(T.openWeekdays) && T.openWeekdays.length ? T.openWeekdays.length : 7;
    // Whole when the export reaches back past it (a holiday it closed for is still that week's sales), or every open day has orders.
    const whole = T.history.some((h) => h.ago >= 1) || (w0?.days ?? 0) >= open;
    if (w0 && w0.net > 0 && whole && !room.weekActual) out.weekActual = { net: w0.net, labour: w0.labour ?? null, days: w0.days, toast: true };
  }
  if (T.tickets) out.tickets = { ...out.tickets, ...T.tickets, ...(T.tickets.fri?.some((x) => x != null) ? {} : { fri: out.tickets.fri }), bottleneck: T.tickets.stations?.[0]?.[0] ?? out.tickets.bottleneck, own: true };
  const L = { ...out.levers };
  if (T.wage) L.wage = T.wage;
  if (T.wage) L.serverWage = T.serverWage ?? null;
  if (T.serviceHours?.length) L.serviceHours = T.serviceHours;
  if (T.ot) L.ot = T.ot;
  if (T.voidWeeks?.length) L.voidWeeks = T.voidWeeks;
  if (T.turns?.length) L.turns = T.turns;
  if (T.reseatGaps?.length) L.reseatGaps = T.reseatGaps;
  if (T.seatings?.rows?.length) L.seatings = T.seatings;
  if (T.priceHistory) {
    const ph = {};
    for (const [dish, hist] of Object.entries(T.priceHistory)) {
      const m = out.menu.find((x) => norm(x.name) === norm(dish));
      if (m) ph[m.key] = hist;
    }
    L.priceHistory = ph;
  }
  out.levers = L;
  /* wage: only when the register's time entries gave one (set on L above); otherwise levers.wage is still the sample's. */
  out.leversOwn = Object.keys(T).filter((k) => ['serviceHours', 'ot', 'voidWeeks', 'turns', 'reseatGaps', 'priceHistory', 'seatings'].includes(k) || (k === 'wage' && !!T.wage));
  return out;
}

/** How far back a room on its own data keeps weeks. */
const OWN_WEEKS = 104;

/**
 * Put one dated week into the history of a room on its own data: the row for
 * that start date is created or updated, and rows stay in date order. Only
 * weeks that were entered exist; a week nobody entered is not a row. Food and
 * what was earned are filled in at the end (ownFinish), once the menu is known.
 */
function putWeek(history, startIso, vals) {
  const start = new Date(`${startIso}T00:00:00Z`);
  const base = history.find((r) => r.iso === startIso) || {
    iso: startIso, label: start.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
    month: start.getUTCMonth(), year: start.getUTCFullYear(), net: null, covers: null, food: null, labour: null, earned: null,
  };
  const row = { ...base, ...Object.fromEntries(Object.entries(vals).filter(([, v]) => v != null)), own: true };
  return [...history.filter((r) => r.iso !== startIso), row].sort((a, b) => a.iso.localeCompare(b.iso)).slice(-OWN_WEEKS);
}

/**
 * Last step for a room on its own data. Food for each of its weeks is the food
 * cost typed in for that week's days when every day has it (what was spent,
 * the figure Day by day shows), else that week's sales at the menu's own
 * plate-cost rate, only when every dish on the menu is costed; what a week
 * earned needs sales, food and labor all known.
 */
function ownFinish(room) {
  const gross = room.menu.reduce((s, m) => s + m.price * m.units, 0);
  const costed = room.menu.length > 0 && room.menu.every((m) => m.cost != null);
  const rate = costed && gross > 0 ? room.menu.reduce((s, m) => s + m.cost * m.units, 0) / gross : null;
  const history = room.history.map((r) => {
    const food = r.foodTyped != null ? r.foodTyped : rate != null && r.net != null ? Math.round(r.net * rate) : null;
    return { ...r, food, earned: food == null || r.labour == null || r.net == null ? null : r.net - food - r.labour };
  });
  return { ...room, history, anchor: { ...room.anchor, foodRate: rate } };
}

/** A week of hand-entered days counts once this many of its seven days are in. */
export const DAYS_FOR_WEEK = 5;

/** Days a room serves in a week: what it said on its profile, else all seven. */
const openDaysOf = (room) => (Number.isInteger(room.profile?.openDays) && room.profile.openDays >= 1 && room.profile.openDays <= 7 ? room.profile.openDays : 7);
const typed = (x) => x !== '' && x != null && Number.isFinite(Number(x));

/**
 * Hand-entered days, grouped into the seven-day weeks the history uses. With
 * Toast data the weeks are Toast's; otherwise they end on the latest day entered.
 *
 * The lever figures a day may carry (overtime minutes, voids and comps, turn
 * time) become the week's own reading only for a whole week: every day the
 * room serves is in, and every day entered has the figure. A blank is unknown,
 * never zero, and a sum of fewer days is not a week, so anything less is null
 * and a test reading it waits (decision D1). Turn time is the days' averages
 * weighted by their guests.
 * @returns {{ ago: number, days: number, closed: number, net: number, covers: number|null, labour: number|null, food: number|null, otMin: number|null, excDollars: number|null, turn: number|null, start: string }[]} newest first
 */
export function dayWeeks(room, rows) {
  const dated = (rows || []).filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(String(r.date)) && r.sales != null);
  if (!dated.length) return [];
  const ms = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const last = room.history[room.history.length - 1];
  const end = last?.own && last.iso ? ms(last.iso) + 7 * 864e5 : Math.max(...dated.map((r) => ms(r.date))) + 864e5;
  const wage = room.levers?.wage;
  const open = openDaysOf(room);
  const weeks = new Map();
  for (const r of dated) {
    const ago = Math.floor((end - 1 - ms(r.date)) / (7 * 864e5));
    if (ago < 0 || ago >= (room.ownBase ? OWN_WEEKS : room.history.length)) continue;
    const w = weeks.get(ago) || { ago, days: 0, closed: 0, net: 0, covers: 0, coverDays: 0, labour: 0, labourDays: 0, food: 0, foodDays: 0, ot: 0, otDays: 0, exc: 0, excDays: 0, turnGuests: 0, turnSum: 0, turnGaps: 0 };
    /* A day marked closed is known, not missing: it fills the week but adds no sales, guests or gaps. */
    if (r.closed) { w.closed++; weeks.set(ago, w); continue; }
    w.days++; w.net += r.sales;
    if (r.covers != null) { w.covers += r.covers; w.coverDays++; }
    const lab = r.labor_cost != null ? r.labor_cost : r.labor_hours != null && wage ? r.labor_hours * wage : null;
    if (lab != null) { w.labour += lab; w.labourDays++; }
    if (typed(r.food_cost)) { w.food += Number(r.food_cost); w.foodDays++; }
    if (typed(r.overtime_minutes)) { w.ot += Number(r.overtime_minutes); w.otDays++; }
    if (typed(r.voids_comps)) { w.exc += Number(r.voids_comps); w.excDays++; }
    /* A day with guests needs its turn time; a day with none typed in as 0 guests has no tables to time. */
    if (r.covers > 0 && typed(r.turn_minutes)) { w.turnSum += Number(r.turn_minutes) * r.covers; w.turnGuests += r.covers; } else if (r.covers !== 0) w.turnGaps++;
    weeks.set(ago, w);
  }
  return [...weeks.values()].sort((a, b) => a.ago - b.ago).map((w) => {
    const whole = w.days + w.closed >= open;
    return {
      ago: w.ago, days: w.days, closed: w.closed, net: Math.round(w.net),
      covers: w.coverDays === w.days && w.covers > 0 ? w.covers : null,
      labour: w.labourDays === w.days ? Math.round(w.labour) : null,
      /* Food cost typed by the day counts for the week only when every day entered has it, like labor. */
      food: w.foodDays === w.days ? Math.round(w.food) : null,
      otMin: whole && w.otDays === w.days ? Math.round(w.ot) : null,
      excDollars: whole && w.excDays === w.days ? Math.round(w.exc * 100) / 100 : null,
      turn: whole && !w.turnGaps && w.turnGuests > 0 ? Math.round((w.turnSum / w.turnGuests) * 10) / 10 : null,
      start: new Date(end - (w.ago + 1) * 7 * 864e5).toISOString().slice(0, 10),
    };
  });
}

/**
 * A week's lever figures typed in by the day, kept apart on the history row
 * (`hand`; `idleHours` joins it from Guests by hour, handIdle below) from the
 * register's own (`otMin`, `turn`, levers): the reader
 * (lib/data/readers.js weeklySeries) takes one only for a week the register
 * has no reading of that lever for. Never written over a register figure.
 */
function handOf(w) {
  const hand = Object.fromEntries(['otMin', 'excDollars', 'turn'].filter((k) => w[k] != null).map((k) => [k, w[k]]));
  return Object.keys(hand).length ? hand : null;
}

/* Days entered by hand: each week with enough days in becomes that week's sales, guests and labor. */
function applyDays(room, rows) {
  const out = { ...room, days: [...rows].sort((a, b) => String(a.date).localeCompare(String(b.date))) };
  const full = dayWeeks(room, rows).filter((w) => w.days >= DAYS_FOR_WEEK || (w.days > 0 && w.days + w.closed >= 7));
  if (!full.length) return out;
  if (room.ownBase) {
    for (const w of full) out.history = putWeek(out.history, w.start, { net: w.net, covers: w.covers, labour: w.labour, foodTyped: w.food, days: w.days, hand: handOf(w), byHand: true });
    const latest = out.history[out.history.length - 1];
    const now = full.find((w) => w.start === latest.iso);
    if (now) {
      out.weekActual = { net: now.net, labour: now.labour, food: now.food, days: now.days };
      if (now.covers != null) { out.anchor = { ...room.anchor, covers: now.covers }; out.coversSet = true; }
    }
    return out;
  }
  const hist = room.history.map((h) => ({ ...h }));
  const foodRate = room.anchor.foodRate ?? 0.3;
  for (const w of full) {
    const row = hist[hist.length - 1 - w.ago];
    if (!row) continue;
    row.net = w.net;
    if (w.covers != null) row.covers = w.covers;
    row.food = Math.round(w.net * foodRate);
    if (w.labour != null) row.labour = w.labour;
    row.earned = row.net - row.food - row.labour;
    if (!row.own) {
      const start = new Date(`${w.start}T00:00:00Z`);
      row.iso = w.start;
      row.label = start.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
      row.month = start.getUTCMonth(); row.year = start.getUTCFullYear();
    }
    const hand = handOf(w);
    if (hand) row.hand = hand;
    row.own = true; row.byHand = true; row.days = w.days;
  }
  out.history = hist;
  const now = full.find((w) => w.ago === 0);
  if (now) {
    out.weekActual = { net: now.net, labour: now.labour, food: now.food, days: now.days };
    if (now.covers != null) { out.anchor = { ...room.anchor, covers: now.covers }; out.coversSet = true; }
  }
  return out;
}

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/* The staff schedule as entered: one line per shift, in date and start order. Read by lib/data/page/staffing.js. */
function applyShifts(room, rows) {
  const shifts = [...rows].sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.start).localeCompare(String(b.start)));
  return { ...room, shifts };
}

/*
 * Guests and servers by hour on past dates: the room's own service history.
 * Kept apart from levers.serviceHours (the levers read that, and a pinned
 * figure must not move because someone typed in a lunch): Service and the
 * staffing check read serviceOwn first (allServiceHours in page/service.js).
 */
function applyServices(room, rows) {
  const sorted = [...rows].sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.hour).localeCompare(String(b.hour)));
  if (!sorted.length) return room;
  const hours = sorted.map((r) => ({ date: r.date, day: WEEKDAY[new Date(`${r.date}T12:00:00Z`).getUTCDay()], hour: +String(r.hour).slice(0, 2), covers: r.covers, servers: r.servers, own: true }));
  return { ...room, history: handIdle(room, hours), serviceOwn: { rows: sorted, hours, start: sorted[0].date, end: sorted[sorted.length - 1].date, dates: new Set(sorted.map((r) => r.date)).size } };
}

/**
 * Server-hours above what covers needed, for each of the room's own weeks
 * whose hours were typed in whole: the same sum the register's lane makes
 * (readers.js idleServerHours: servers on, less the servers the hour's guests
 * needed at the room's pace), kept on the week's row as `hand.idleHours` so
 * the reader takes it only for a week the register has no reading for.
 *
 * The pace is the register's when the room's register supplied hours, else
 * the one measured on the hours typed in (typedPace); with too few busy hours
 * to measure one there is no reading. This is the pace as measured today: it
 * moves as hours are added. A test never reads at it: the reader works the
 * same weeks out again at the pace frozen when the test started (typedIdle).
 */
function handIdle(room, hours) {
  const typed = typedIdle(room, hours, typedPace(room, hours));
  if (!typed.size) return room.history;
  return room.history.map((row) => (typed.has(row.iso) && row.own ? { ...row, hand: { ...(row.hand || {}), idleHours: typed.get(row.iso) } } : row));
}

/** The pace a room's typed hours are read at today: its register's when the register supplied hours, else measured on the hours typed in. Null with too few busy hours. */
export function typedPace(room, hours = room.serviceOwn?.hours || []) {
  const register = (room.leversOwn || []).includes('serviceHours') ? room.levers?.serviceHours || [] : [];
  return (measuredServiceRate(register) ?? measuredServiceRate(hours))?.coversPerServerHour ?? null;
}

/**
 * Each of the room's own weeks whose hours were typed in whole, at a given
 * pace: week start (iso) to server-hours above need. A week is whole when it
 * has hours on every day the room serves (the profile's days open, else
 * seven) and on every day typed in with guests; anything less is no reading,
 * never a smaller sum. No pace, no reading.
 * @param {object} room @param {{ date: string, covers: number, servers: number|null }[]} hours @param {number|null} rate guests a server-hour
 * @returns {Map<string, number>}
 */
export function typedIdle(room, hours = room.serviceOwn?.hours || [], rate) {
  const out = new Map();
  if (!(Number.isFinite(rate) && rate > 0)) return out;
  const open = openDaysOf(room);
  const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
  for (const row of room.history || []) {
    if (!row.own || !row.iso) continue;
    const start = Date.parse(`${row.iso}T00:00:00Z`);
    const dates = new Set(Array.from({ length: 7 }, (_, i) => dayOf(start + i * 864e5)));
    const mine = hours.filter((h) => dates.has(h.date) && h.servers != null);
    const have = new Set(mine.map((h) => h.date));
    const served = (room.days || []).filter((r) => dates.has(String(r.date)) && r.covers > 0);
    if (have.size < open || served.some((r) => !have.has(String(r.date)))) continue;
    // A day's hours must seat at least the guests typed for that day: hours left out would read as server-hours cut.
    const seated = new Map();
    for (const h of mine) seated.set(h.date, (seated.get(h.date) || 0) + (Number(h.covers) || 0));
    if (served.some((r) => (seated.get(String(r.date)) || 0) < r.covers)) continue;
    const idle = mine.reduce((t, h) => t + Math.max(0, h.servers - Math.max(1, Math.ceil(h.covers / rate))), 0);
    out.set(row.iso, Math.round(idle * 100) / 100);
  }
  return out;
}

/* Menu replaced: scale what's still sample to the new sales. */
function scaleToMenu(room, seedRoom, kinds) {
  const gross = (menu) => menu.reduce((s, m) => s + m.price * m.units, 0);
  const k = gross(room.menu) / gross(seedRoom.menu);
  if (!Number.isFinite(k) || k <= 0) return room;
  const out = { ...room, scale: k };
  if (!kinds.exceptions) out.staff = room.staff.map((s) => ({ ...s, sales: s.sales * k, postVoid: s.postVoid * k, comps: s.comps * k, disc: s.disc * k, hours: s.hours * k }));
  if (!kinds.channels) out.channels = room.channels.map((c) => ({ ...c, sales: c.sales * k, refunds: c.refunds * k }));
  if (!kinds.invoices) out.invoices = room.invoices.map((r) => ({ ...r, q0: r.q0 * k, q1: r.q1 * k }));
  if (!kinds.profile && !kinds.toast && !room.weekActual) out.anchor = { ...room.anchor, covers: Math.max(1, Math.round(room.anchor.covers * k)) };
  /* Sample count items the new menu never uses would read as pure loss; keep only yours and the ones its dishes use. */
  out.counts = room.counts.filter((c) => c.added || c.counted || theoreticalUsage(room.menu, c.item) > 0);
  out.waste = (room.waste || []).filter((w) => out.counts.some((c) => c.item === w.item));
  if (!kinds.toast) out.history = room.history.map((r) => (r.byHand ? r : { ...r, net: r.net * k, food: r.food * k, labour: r.labour * k, earned: r.earned * k, covers: Math.max(1, Math.round(r.covers * k)) }));
  return out;
}

const APPLY = { toast: applyToast, days: applyDays, shifts: applyShifts, services: applyServices, profile: applyProfile, recipes: applyRecipes, invoices: applyInvoices, deliveries: applyDeliveries, counts: applyCounts, waste: applyWaste, channels: applyChannels, packaging: applyPackaging, exceptions: applyExceptions };

/* A viewer who may not see people holds the team as role totals worked out from everyone's rows
   (lib/data/people.js). Nothing entered in the browser can rebuild them, so they stand as they came. */
const keepTeam = (room, fixed) => {
  if (!fixed.peopleHidden) return room;
  /* overtimeWorked: the room's overtime worked out from everyone's rows (people.js), or none: never rebuilt from group rows. */
  const { overtimeWorked: _ot, ...rest } = room;
  void _ot;
  return { ...rest, staff: fixed.staff, staffTotals: fixed.staffTotals, staffSet: fixed.staffSet, ...(fixed.overtimeWorked ? { overtimeWorked: fixed.overtimeWorked } : {}) };
};

export function applyInputs(seed, inputs = {}) {
  const rooms = { ...seed.rooms };
  Object.entries(inputs).forEach(([roomId, kinds]) => {
    if (!rooms[roomId]) return;
    let room = rooms[roomId];
    const present = kinds || {};
    let applied = false;
    /* Recipes before counts and waste (usage reads the menu); the rest in any order. */
    ['toast', 'profile', 'recipes', 'exceptions', 'invoices', 'deliveries', 'counts', 'waste', 'channels', 'packaging', 'days', 'shifts', 'services'].forEach((kind) => {
      const entry = present[kind];
      if (entry && APPLY[kind]) { room = APPLY[kind](room, entry.rows || [], entry.opts || {}); applied = true; }
    });
    if (room.ownBase) {
      /* Nothing here is sample, so nothing is rescaled. The room stops being blank once it holds any data of its own. */
      rooms[roomId] = keepTeam(applied ? { ...ownFinish(room), blank: false } : room, seed.rooms[roomId]);
      return;
    }
    if (room.menuReplaced) {
      /* What the Toast export already supplied is the group's own, not sample: never rescale it. */
      const t = present.toast?.rows?.[0];
      const own = { ...present, ...(t?.rows?.exceptions?.length ? { exceptions: true } : {}), ...(t?.rows?.channels?.length ? { channels: true } : {}) };
      room = scaleToMenu(room, seed.rooms[roomId], own);
    }
    rooms[roomId] = keepTeam(room, seed.rooms[roomId]);
  });
  return { ...seed, rooms, inputs };
}
