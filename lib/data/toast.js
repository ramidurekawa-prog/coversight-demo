/**
 * Toast nightly data exports → Coversight inputs.
 *
 * Every Toast restaurant can turn on the nightly data export (Toast Web →
 * Reports → Data exports) or download the same CSVs by hand. This reads the
 * files by their real headers (doc.toasttab.com, "Data export field
 * reference") and turns them into the inputs the rest of the model already
 * understands, so a group's own Toast history drives every figure without API
 * credentials:
 *
 *   ItemSelectionDetails.csv → recipes (price, plates/week), priceHistory,
 *                              voids by server, channel sales
 *   OrderDetails.csv         → covers, parties per hour, turn times, reseat gaps,
 *                              discounts by server, weekly net
 *   TimeEntries.csv          → servers on the floor per hour, overtime, wage,
 *                              hours and pay per employee, weekly labour
 *   PaymentDetails.csv       → refunds by channel
 *   KitchenTimings.csv       → ticket times by station and hour
 *
 * Pure JS: the browser parses (files can be many MB; only the summary is
 * sent), the server re-validates the summary's shape and bounds.
 */

import { parseCSV } from './ingest.js';
import { staffShiftsFromExports } from './page/staff-pos.js';
import { parseToastDate } from './stamp.js';

export { parseToastDate };

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MS_DAY = 864e5;
const r2 = (n) => Math.round(n * 100) / 100;
const r1 = (n) => Math.round(n * 10) / 10;
const norm = (s) => String(s || '').trim().toLowerCase();
const sum = (a) => a.reduce((s, x) => s + x, 0);

/* ------------------------------------------------------------------ files */
/** Header fingerprints: a file is a kind when it carries every one of these. */
export const TOAST_FILES = {
  items: { file: 'ItemSelectionDetails.csv', needs: ['Order Id', 'Menu Item', 'Net Price', 'Qty', 'Void?'], feeds: 'menu prices and plates, price history, voids, channels' },
  orders: { file: 'OrderDetails.csv', needs: ['Order Id', 'Opened', '# of Guests', 'Server', 'Amount'], feeds: 'covers, parties per hour, turn times, discounts, weekly sales' },
  time: { file: 'TimeEntries.csv', needs: ['Employee', 'Job Title', 'In Date', 'Out Date', 'Wage'], feeds: 'servers on the floor, overtime, wages, weekly labour' },
  payments: { file: 'PaymentDetails.csv', needs: ['Payment Id', 'Order Id', 'Dining Option', 'Refund Amount'], feeds: 'refunds by channel' },
  kitchen: { file: 'KitchenTimings.csv', needs: ['Station', 'Fired Date', 'Fulfillment Time'], feeds: 'ticket times by station' },
};

export function detectToastFile(headers) {
  const set = new Set(headers.map((h) => h.trim()));
  return Object.entries(TOAST_FILES).find(([, f]) => f.needs.every((h) => set.has(h)))?.[0] ?? null;
}

/* ------------------------------------------------------------------ values */
/** "$1,234.50", "(12.00)", "12" → number; blank → 0. */
export function money(s) {
  const t = String(s ?? '').trim();
  if (!t) return 0;
  const neg = /^\(.*\)$/.test(t) || t.startsWith('-');
  const v = parseFloat(t.replace(/[^0-9.]/g, ''));
  return Number.isFinite(v) ? (neg ? -v : v) : 0;
}
const yes = (s) => /^(true|yes|y|1)$/i.test(String(s || '').trim());
/** Minutes in each unit Toast spells out ("2 weeks, 1 day, 22 hours, 1 minute and 6 seconds", KitchenTimings' Fulfillment Time). */
const SPELLED_UNITS = { week: 7 * 24 * 60, day: 24 * 60, hour: 60, hr: 60, minute: 1, min: 1, second: 1 / 60, sec: 1 / 60 };
/** Minutes from "0:58:12", "58:12", "14 minutes and 30 seconds", "1 day, 2 hours", "1.2 hours" or a bare number of minutes. */
export function minutes(s) {
  const t = String(s || '').trim();
  if (!t) return null;
  const hms = t.match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
  if (hms) return hms[3] != null ? +hms[1] * 60 + +hms[2] + +hms[3] / 60 : +hms[1] + +hms[2] / 60;
  // Spelled out, one or more parts: every part counts, not just the first number.
  const parts = [...t.toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*(weeks?|days?|hours?|hrs?|minutes?|mins?|seconds?|secs?)\b/g)];
  if (parts.length) return parts.reduce((m, [, n, u]) => m + +n * SPELLED_UNITS[u.replace(/s$/, '')], 0);
  const v = parseFloat(t);
  if (!Number.isFinite(v)) return null;
  return /hour|hr/i.test(t) ? v * 60 : /sec/i.test(t) ? v / 60 : v;
}

/** Dining option → one of the four channels the model knows. */
export function channelOf(option) {
  const o = norm(option);
  if (/door\s*dash/.test(o)) return 'DoorDash';
  if (/uber/.test(o)) return 'Uber Eats';
  if (/take|pick|to ?go|online|curbside/.test(o)) return 'Takeout';
  return 'Dine-in';
}
/** The channels an app delivers for a commission. */
const DELIVERY = ['DoorDash', 'Uber Eats'];
const isDineIn = (option) => channelOf(option) === 'Dine-in';

/** Job title → overtime group the overtime lever reads. */
export function jobGroup(title) {
  const t = norm(title);
  if (/bar(?!back)|bartend|mixolog/.test(t)) return 'bar';
  if (/cook|chef|kitchen|line|prep|dish|sous|pastry|boh|expo|porter/.test(t)) return 'boh';
  return 'foh';
}
const isServer = (title) => /server|waiter|waitress|captain/.test(norm(title));

/* ------------------------------------------------------------------ summary */
/**
 * @param {{ kind: string, rows: Record<string,string>[] }[]} files parsed exports (any subset)
 * @returns the summary: weeks covered, inputs for existing kinds, and the `toast` kind (levers, history, tickets)
 */
/** The column that names one row in each export (Toast's data export field reference): a row seen again in a later file is that row corrected, never a second sale. */
export const TOAST_ROW_KEY = { items: ['Item Selection Id'], orders: ['Order Id'], time: ['GUID', 'Id'], payments: ['Payment Id'], kitchen: [] };
/** KitchenTimings' ID names the check, not the ticket: a ticket is its check, station and times together. */
const kitchenKey = (r) => ['ID', 'Station', 'Fired Date', 'Fulfilled Date'].map((k) => String(r[k] ?? '').trim()).join('|');
/** Hours after midnight a business day still runs: an order at 1 am belongs to the night before (the 4 am cutoff Toast and lib/data/pos use). */
export const BUSINESS_DAY_HOURS = 4;

/**
 * One copy of every row, the last file's: Toast's nightly export re-sends a
 * day when it is corrected (an edited check, a fixed clock-out), and a
 * restaurant often uploads overlapping exports (last week again with this
 * week, or a late day on its own). Files are read in the order given, so the
 * later file's row replaces the earlier one. Rows with no key are all kept.
 */
export function latestRows(files, kind) {
  const keys = TOAST_ROW_KEY[kind] || [];
  const out = new Map();
  let anon = 0;
  for (const f of files) {
    if (f.kind !== kind) continue;
    for (const r of f.rows) {
      const col = keys.find((k) => String(r[k] ?? '').trim() !== '');
      const id = kind === 'kitchen' && String(r.ID ?? '').trim() ? `ticket:${kitchenKey(r)}` : col ? `${col}:${String(r[col]).trim()}` : `#${anon++}`;
      out.delete(id); // re-inserted last, so a corrected row sits where the correction came in
      out.set(id, r);
    }
  }
  return [...out.values()];
}

export function summarizeToast(files) {
  const by = (k) => latestRows(files, k);
  const items = by('items'), orders = by('orders'), time = by('time'), payments = by('payments'), kitchen = by('kitchen');

  // The window ends at the newest timestamp in any file; weeks count back from there.
  const stamps = [
    ...items.map((r) => parseToastDate(r['Order Date'] || r['Sent Date'])),
    ...orders.map((r) => parseToastDate(r.Opened)),
    ...time.map((r) => parseToastDate(r['In Date'])),
    ...kitchen.map((r) => parseToastDate(r['Fired Date'])),
  ].filter((x) => x != null);
  if (!stamps.length) return { ok: false, error: 'No dated rows found in these files.' };
  // Business days run 4 am to 4 am: a stamp before 4 am is the night before, for every week, day and weekday below.
  const bd = (ms) => ms - BUSINESS_DAY_HOURS * 36e5;
  // A loop, never Math.max(...stamps): 13 weeks of a busy room is 200,000 stamps, past the engine's argument limit.
  let last = -Infinity, first = Infinity;
  for (const t of stamps) { if (t > last) last = t; if (t < first) first = t; }
  const end = bd(last);
  const endDay = Math.floor(end / MS_DAY) * MS_DAY + MS_DAY; // the business day after the last one
  const weekOf = (ms) => Math.floor((endDay - bd(ms)) / (7 * MS_DAY)); // 0 = the latest 7 business days
  const weeksCovered = Math.min(52, weekOf(first) + 1);
  const recent = (ms, w = 4) => ms != null && weekOf(ms) < w;
  const toWin = (w) => (w); // weeks back → index from oldest is (n-1-w)

  const out = { ok: true, end: new Date(end).toISOString().slice(0, 10), weeksCovered, files: [...new Set(files.map((f) => f.kind))], rows: {}, toast: {}, notes: [] };

  /* ---- menu: price and plates per week, last 4 weeks; price history, last 8 */
  if (items.length) {
    const live = items.filter((r) => !yes(r['Void?']));
    const dish = new Map();
    for (const r of live) {
      const t = parseToastDate(r['Order Date'] || r['Sent Date']);
      const name = String(r['Menu Item'] || '').trim();
      if (!name || t == null) continue;
      const qty = money(r.Qty) || 1;
      const net = money(r['Net Price']);
      const gross = money(r['Gross Price']) || net;
      const w = weekOf(t);
      if (!dish.has(name)) dish.set(name, { name, cat: r['Sales Category'] || r['Menu Group'] || '', weeks: new Map() });
      const wk = dish.get(name).weeks;
      const cell = wk.get(w) || { units: 0, gross: 0 };
      cell.units += qty; cell.gross += gross;
      wk.set(w, cell);
    }
    const recipes = [];
    const priceHistory = {};
    for (const d of dish.values()) {
      const last4 = [0, 1, 2, 3].map((w) => d.weeks.get(w) || { units: 0, gross: 0 });
      const units = sum(last4.map((c) => c.units)) / Math.min(4, weeksCovered);
      const gross = sum(last4.map((c) => c.gross));
      const qty = sum(last4.map((c) => c.units));
      if (qty <= 0) continue;
      recipes.push({ dish: d.name, price: r2(gross / qty), units: r1(units), category: /bev|drink|wine|beer|liquor|cocktail/i.test(d.cat) ? 'Drink' : 'Food' });
      const hist = [];
      for (let w = Math.min(8, weeksCovered) - 1; w >= 0; w--) {
        const c = d.weeks.get(w);
        if (c && c.units > 0) hist.push({ price: r2(c.gross / c.units), units: Math.round(c.units) });
      }
      if (hist.length >= 4) priceHistory[d.name] = hist;
    }
    recipes.sort((a, b) => b.units * b.price - a.units * a.price);
    out.rows.recipes = recipes.slice(0, 300);
    out.toast.priceHistory = Object.fromEntries(Object.entries(priceHistory).sort((a, b) => b[1].length - a[1].length).slice(0, 120));

    // Channels from items (orders and refunds added below when the files are there).
    const ch = {};
    for (const r of live) {
      const t = parseToastDate(r['Order Date'] || r['Sent Date']);
      if (!recent(t, 1)) continue;
      const c = channelOf(r['Dining Option']);
      ch[c] ??= { channel: c, sales: 0, orders: new Set(), refunds: 0 };
      ch[c].sales += money(r['Net Price']);
      ch[c].orders.add(r['Order Id']);
    }
    out._channels = ch;

    /* Delivery and takeout by week, with what was sold, last 12 weeks: a delivery price test reads what each week kept (lib/data/channel-test.js). */
    const cw = new Map();
    for (const r of live) {
      const t = parseToastDate(r['Order Date'] || r['Sent Date']);
      if (t == null || weekOf(t) >= 12) continue;
      const w = weekOf(t), channel = channelOf(r['Dining Option']), k = `${w}|${channel}`;
      if (!cw.has(k)) cw.set(k, { ago: w, channel, net: 0, orders: new Set(), dishes: new Map() });
      const c = cw.get(k), name = String(r['Menu Item'] || '').trim().slice(0, 80);
      c.net += money(r['Net Price']); c.orders.add(r['Order Id']);
      if (name && DELIVERY.includes(channel)) c.dishes.set(name, (c.dishes.get(name) || 0) + (money(r.Qty) || 1));
    }
    if ([...cw.values()].some((c) => DELIVERY.includes(c.channel))) {
      out.toast.channelWeeks = [...cw.values()].sort((a, b) => b.ago - a.ago || a.channel.localeCompare(b.channel)).map((c) => {
        const dishes = [...c.dishes].sort((a, b) => b[1] - a[1]);
        return { ago: c.ago, channel: c.channel, net: r2(c.net), orders: c.orders.size, ...(dishes.length ? { plates: r2(sum(dishes.map((x) => x[1]))), dishes: dishes.slice(0, 150).map(([n, q]) => [n, r2(q)]) } : {}) };
      });
    }
  }

  /* ---- employees: sales, voids, discounts (28 days), hours and wage */
  const emp = new Map();
  const E = (name) => {
    const k = String(name || '').trim();
    if (!k) return null;
    if (!emp.has(k)) emp.set(k, { employee: k, role: '', sales: 0, post_send_voids: 0, comps: 0, discounts: 0, hours: null, rate: null, checks: new Set() });
    return emp.get(k);
  };
  for (const r of items) {
    const t = parseToastDate(r['Order Date'] || r['Sent Date']);
    if (!recent(t)) continue;
    const e = E(r.Server); if (!e) continue;
    if (yes(r['Void?'])) { if (String(r['Sent Date'] || '').trim()) e.post_send_voids += Math.abs(money(r['Gross Price']) || money(r['Net Price'])); }
    else e.sales += money(r['Net Price']);
  }
  for (const r of orders) {
    const t = parseToastDate(r.Opened);
    if (!recent(t) || yes(r.Voided)) continue;
    const e = E(r.Server); if (!e) continue;
    e.discounts += Math.abs(money(r['Discount Amount']));
    e.checks.add(r['Order Id']);
    if (!items.length) e.sales += money(r.Amount);
  }

  /* ---- time entries: role, wage, hours/week; OT minutes by group; on-floor servers by hour */
  const onFloor = new Map(); // `${week}|${day}|${hour}` → Set(employee)
  const otWeeks = { boh: [0, 0, 0, 0], foh: [0, 0, 0, 0], bar: [0, 0, 0, 0] };
  const labourWeeks = new Map();
  const otWeekMin = new Map();
  // An export without the overtime column says nothing about overtime: unknown, never zero.
  const otKnown = time.some((r) => String(r['Overtime Hours'] ?? '').trim() !== '');
  let wagePay = 0, wageHours = 0, serverPay = 0, serverHours = 0;
  for (const r of time) {
    const tin = parseToastDate(r['In Date']); const tout = parseToastDate(r['Out Date']);
    if (tin == null) continue;
    const w = weekOf(tin);
    const pay = money(r['Total Pay']);
    labourWeeks.set(w, (labourWeeks.get(w) || 0) + pay);
    const otAll = money(r['Overtime Hours']);
    if (otAll > 0) otWeekMin.set(w, (otWeekMin.get(w) || 0) + Math.round(otAll * 60));
    if (w >= 4) continue;
    const hours = money(r['Payable Hours']) || money(r['Total Hours']) || (tout ? (tout - tin) / 36e5 : 0);
    const wage = money(r.Wage);
    const e = E(r.Employee);
    if (e) {
      e.role ||= r['Job Title'] || '';
      e.hours = (e.hours || 0) + hours / Math.min(4, weeksCovered);
      if (wage > 0) e.rate = wage;
    }
    if (wage > 0 && hours > 0) { wagePay += wage * hours; wageHours += hours; if (isServer(r['Job Title'])) { serverPay += wage * hours; serverHours += hours; } }
    const ot = money(r['Overtime Hours']);
    if (ot > 0) otWeeks[jobGroup(r['Job Title'])][3 - w] += Math.round(ot * 60);
    if (isServer(r['Job Title']) && tout != null && tout > tin) {
      for (let h = Math.floor(tin / 36e5); h * 36e5 < tout; h++) {
        const ms = h * 36e5;
        // On the floor for the hour if clocked in for at least half of it.
        const overlap = Math.min(tout, ms + 36e5) - Math.max(tin, ms);
        if (overlap < 18e5) continue;
        const d = new Date(ms);
        const key = `${weekOf(ms)}|${DAY[new Date(bd(ms)).getUTCDay()]}|${d.getUTCHours()}`;
        if (!onFloor.has(key)) onFloor.set(key, new Set());
        onFloor.get(key).add(r.Employee);
      }
    }
  }
  if (time.length) {
    if (otKnown) out.toast.ot = otWeeks;
    if (wageHours > 0) out.toast.wage = r2(wagePay / wageHours);
    // A server cut is priced at servers' own pay, not the kitchen's.
    if (serverHours > 0) out.toast.serverWage = r2(serverPay / serverHours);
  }
  const people = [...emp.values()].filter((e) => e.sales > 0 || e.hours > 0);
  if (people.length) {
    out.rows.exceptions = people.map((e) => ({
      employee: e.employee, role: e.role || (e.sales > 0 ? 'Server' : ''), sales: r2(e.sales), post_send_voids: r2(e.post_send_voids), comps: r2(e.comps), discounts: r2(e.discounts),
      ...(e.hours != null ? { hours: r1(e.hours) } : {}), ...(e.rate != null ? { rate: r2(e.rate) } : {}),
    })).slice(0, 400);
  }

  /* ---- staff: each person's orders and clock-ins by week and service (the Staff page; changes no other figure) */
  const staffShifts = staffShiftsFromExports({ items, orders, time }, { weekOf, weeksCovered, parse: parseToastDate, money, yes, minutes, isDineIn });
  if (staffShifts) out.toast.staffShifts = staffShifts;

  /* ---- orders: covers, parties, turns, reseat gaps, weekly net */
  if (orders.length) {
    const live = orders.filter((r) => !yes(r.Voided));
    const hours = new Map();
    const netWeeks = new Map(), coverWeeks = new Map(), dayWeeks = new Map(), guestGaps = new Map(), guestNet = new Map(), checkWeeks = new Map(), traded = new Set();
    const turns = [];
    const turnWeeks = new Map();
    const byTable = new Map();
    const seatRows = [];
    for (const r of live) {
      const t = parseToastDate(r.Opened);
      if (t == null) continue;
      const w = weekOf(t);
      // A blank guest count is missing, not zero guests (loop audit, stage 1): it is counted apart, so a week with no
      // guest counts at all reads "missing", and one with some reads as partial, never as a quiet night.
      const blank = String(r['# of Guests'] ?? '').trim() === '';
      const guests = blank ? 0 : Math.max(0, Math.round(money(r['# of Guests'])));
      netWeeks.set(w, (netWeeks.get(w) || 0) + money(r.Amount));
      if (!dayWeeks.has(w)) dayWeeks.set(w, new Set());
      dayWeeks.get(w).add(Math.floor(bd(t) / MS_DAY));
      if (w < 4) traded.add(Math.floor(bd(t) / MS_DAY));
      if (blank) guestGaps.set(w, (guestGaps.get(w) || 0) + 1);
      else { coverWeeks.set(w, (coverWeeks.get(w) || 0) + guests); guestNet.set(w, (guestNet.get(w) || 0) + money(r.Amount)); }
      checkWeeks.set(w, (checkWeeks.get(w) || 0) + 1);
      if (!isDineIn(r['Dining Options'])) continue;
      const durAll = minutes(r['Duration (Opened to Paid)']) ?? (parseToastDate(r.Paid) != null ? (parseToastDate(r.Paid) - t) / 6e4 : null);
      if (durAll != null && durAll > 5 && durAll < 360) { const tw = turnWeeks.get(w) || [0, 0]; tw[0] += durAll; tw[1] += 1; turnWeeks.set(w, tw); }
      const d = new Date(t);
      const day = DAY[new Date(bd(t)).getUTCDay()]; // the business day's weekday: 1 am Saturday is Friday night
      if (w < 4) {
        const key = `${w}|${day}|${d.getUTCHours()}`;
        const c = hours.get(key) || { week: 3 - w, day, hour: d.getUTCHours(), covers: 0, parties: 0 };
        c.covers += guests; c.parties += 1;
        hours.set(key, c);
        const dur = minutes(r['Duration (Opened to Paid)']) ?? (parseToastDate(r.Paid) != null ? (parseToastDate(r.Paid) - t) / 6e4 : null);
        if (dur != null && dur > 5 && dur < 360) turns.push({ fri: day === 'Fri' && d.getUTCHours() >= 17, min: r1(dur) });
        const table = String(r.Table || '').trim();
        const closed = parseToastDate(r.Paid) ?? parseToastDate(r.Closed);
        if (table && closed != null) {
          if (!byTable.has(table)) byTable.set(table, []);
          byTable.get(table).push({ open: t, close: closed });
          if (dur != null && dur > 5 && dur < 360 && guests > 0) seatRows.push({ table, t, dur: r1(dur), guests: Math.min(60, guests), amount: Math.round(money(r.Amount) * 100) / 100 });
        }
      }
    }
    const serviceHours = [...hours.entries()].map(([key, c]) => ({ ...c, servers: onFloor.get(key)?.size ?? 0 }))
      .filter((h) => h.covers > 0 && (h.servers > 0 || !time.length))
      .map((h) => (time.length ? h : { ...h, servers: null }))
      .sort((a, b) => a.week - b.week || DAY.indexOf(a.day) - DAY.indexOf(b.day) || a.hour - b.hour);
    if (time.length) out.toast.serviceHours = serviceHours.slice(0, 2000);
    else out.notes.push('Add TimeEntries.csv to measure servers on the floor per hour (the labor lever needs it).');
    if (turns.length) out.toast.turns = turns.slice(-400);
    const gaps = [];
    for (const list of byTable.values()) {
      list.sort((a, b) => a.open - b.open);
      for (let i = 0; i + 1 < list.length; i++) {
        const sameNight = Math.floor(bd(list[i].open) / MS_DAY) === Math.floor(bd(list[i + 1].open) / MS_DAY);
        const g = (list[i + 1].open - list[i].close) / 6e4;
        gaps.push(sameNight && g >= 0 && g <= 120 ? r1(g) : null);
      }
    }
    if (gaps.length) out.toast.reseatGaps = gaps.slice(-300);
    // Tables page: each dine-in check with a table (seated minute, minutes, guests, amount), last 4 weeks.
    if (seatRows.length) {
      const names = [...new Set(seatRows.map((x) => x.table))].slice(0, 300).map((x) => x.slice(0, 40));
      const ix = new Map(names.map((x, i) => [x, i]));
      const rows = seatRows.filter((x) => ix.has(x.table.slice(0, 40))).sort((a, b) => a.t - b.t).slice(-8000).map((x) => {
        const d = new Date(x.t);
        return [d.toISOString().slice(0, 10), d.getUTCHours() * 60 + d.getUTCMinutes(), x.dur, x.guests, Math.max(0, x.amount), ix.get(x.table.slice(0, 40))];
      });
      out.toast.seatings = { tables: names, rows };
    }
    const weeks = Math.min(52, weeksCovered);
    const history = [];
    for (let w = weeks - 1; w >= 0; w--) {
      if (!netWeeks.has(w)) continue;
      const tw = turnWeeks.get(w);
      history.push({
        ago: w, net: Math.round(netWeeks.get(w)), covers: coverWeeks.has(w) ? coverWeeks.get(w) : null, ...(guestGaps.get(w) ? { coversMissing: guestGaps.get(w), checks: checkWeeks.get(w), ...(guestNet.get(w) > 0 ? { guestNet: Math.round(guestNet.get(w)) } : {}) } : {}), labour: labourWeeks.has(w) ? Math.round(labourWeeks.get(w)) : null,
        turn: tw ? r1(tw[0] / tw[1]) : null, otMin: otKnown ? otWeekMin.get(w) || 0 : null,
        /* Days that week with at least one order: what a test counts as services compared. */
        days: dayWeeks.get(w)?.size ?? 0,
      });
    }
    out.toast.history = history;
    /* The week the owner checks against Toast's own report (lib/data/tieout.js): seven whole business days (4 am to
       4 am, as Toast files a late check), ending the day before the export's last business day, which may be partial. */
    const bday = (ms) => Math.floor((ms - 4 * 36e5) / MS_DAY);
    const lastB = bday(end) - 1;
    const inWeek = (ms) => ms != null && bday(ms) <= lastB && bday(ms) > lastB - 7;
    const wk = live.filter((r) => inWeek(parseToastDate(r.Opened)));
    if (wk.length) {
      const blank = wk.filter((r) => String(r['# of Guests'] ?? '').trim() === '').length;
      const pay = time.filter((r) => inWeek(parseToastDate(r['In Date'])));
      out.toast.tieout = {
        start: new Date((lastB - 6) * MS_DAY).toISOString().slice(0, 10), end: new Date(lastB * MS_DAY).toISOString().slice(0, 10),
        net: Math.round(wk.reduce((t, r) => t + money(r.Amount), 0) * 100) / 100,
        covers: blank ? null : wk.reduce((t, r) => t + Math.max(0, Math.round(money(r['# of Guests']))), 0),
        labour: pay.length ? Math.round(pay.reduce((t, r) => t + money(r['Total Pay']), 0) * 100) / 100 : null,
        days: new Set(wk.map((r) => bday(parseToastDate(r.Opened)))).size,
      };
    }
    /* The weekdays the room traded in its last 4 weeks (business days, 4 am to 4 am): a weekday it never opens is not a day missing (lib/data/freshness.js). */
    const tradedDays = [...traded];
    if (weeksCovered >= 3 && tradedDays.length) out.toast.openWeekdays = [0, 1, 2, 3, 4, 5, 6].filter((wd) => tradedDays.some((n) => new Date(n * MS_DAY).getUTCDay() === wd));
    const gapOrders = [...guestGaps.values()].reduce((a, b) => a + b, 0);
    if (gapOrders) out.notes.push(`${gapOrders} order${gapOrders === 1 ? '' : 's'} had no guest count in OrderDetails.csv. Those are counted as missing, not as zero guests, so guests and sales per guest show as incomplete for ${guestGaps.size === 1 ? 'that week' : `${guestGaps.size} weeks`}. Re-export with “# of Guests” filled in to complete them.`);
    const last4 = [0, 1, 2, 3].filter((w) => coverWeeks.has(w));
    if (last4.length) out.toast.covers = Math.round(sum(last4.map((w) => coverWeeks.get(w))) / last4.length);

    // Weekly per-server void/discount rates for the controls lever (12 weeks).
    const vw = new Map();
    for (const r of live) {
      const t = parseToastDate(r.Opened); if (t == null) continue;
      const w = weekOf(t); if (w >= 12) continue;
      const k = `${w}|${r.Server}`;
      const c = vw.get(k) || { week: 11 - w, server: String(r.Server || '').trim(), checks: 0, sales: 0, exceptions: 0 };
      c.checks += 1; c.sales += money(r.Amount); c.exceptions += Math.abs(money(r['Discount Amount']));
      vw.set(k, c);
    }
    for (const r of items) {
      if (!yes(r['Void?']) || !String(r['Sent Date'] || '').trim()) continue;
      const t = parseToastDate(r['Order Date'] || r['Sent Date']); if (t == null) continue;
      const w = weekOf(t); if (w >= 12) continue;
      const c = vw.get(`${w}|${r.Server}`);
      if (c) c.exceptions += Math.abs(money(r['Gross Price']) || money(r['Net Price']));
    }
    const voidWeeks = [...vw.values()].filter((c) => c.server && c.checks >= 5).map((c) => ({ ...c, sales: r2(c.sales), exceptions: r2(c.exceptions) }));
    if (weeksCovered >= 12 && voidWeeks.length) out.toast.voidWeeks = voidWeeks.sort((a, b) => a.week - b.week || a.server.localeCompare(b.server));
    else out.notes.push(`Voids and comps need 12 weeks of orders to compare against; these files cover ${weeksCovered}.`);

    // Channel orders and refunds.
    out._channels ??= {};
    for (const r of live) {
      const t = parseToastDate(r.Opened);
      if (!recent(t, 1)) continue;
      const c = channelOf(r['Dining Options']);
      out._channels[c] ??= { channel: c, sales: 0, orders: new Set(), refunds: 0 };
      if (!items.length) out._channels[c].sales += money(r.Amount);
      out._channels[c].orders.add(r['Order Id']);
    }
  } else {
    out.notes.push('Add OrderDetails.csv for covers, turn times and weekly sales.');
  }
  for (const r of payments) {
    const t = parseToastDate(r['Refund Date'] || r['Paid Date']);
    if (!recent(t, 1)) continue;
    const ref = Math.abs(money(r['Refund Amount']));
    if (!ref) continue;
    const c = channelOf(r['Dining Option']);
    out._channels ??= {};
    out._channels[c] ??= { channel: c, sales: 0, orders: new Set(), refunds: 0 };
    out._channels[c].refunds += ref;
  }
  if (out._channels) {
    out.rows.channels = Object.values(out._channels).filter((c) => c.sales > 0).map((c) => ({ channel: c.channel, sales: r2(c.sales), orders: Math.max(1, c.orders.size), refunds: r2(c.refunds) }));
  }
  delete out._channels;

  /* ---- kitchen: ticket minutes by station and hour, Fri and Sat dinner */
  if (kitchen.length) {
    const st = new Map();
    const slots = { Fri: [[], [], [], [], [], []], Sat: [[], [], [], [], [], []] };
    for (const r of kitchen) {
      const t = parseToastDate(r['Fired Date']);
      if (!recent(t)) continue;
      const m = minutes(r['Fulfillment Time']) ?? ((parseToastDate(r['Fulfilled Date']) ?? t) - t) / 6e4;
      if (!(m > 0 && m < 120)) continue;
      const s = String(r.Station || 'Kitchen').trim();
      st.set(s, (st.get(s) || 0) + 1);
      const d = new Date(t);
      const day = DAY[d.getUTCDay()], h = d.getUTCHours() - 17;
      if (slots[day] && h >= 0 && h < 6) slots[day][h].push(m);
    }
    const total = sum([...st.values()]);
    const avg = (a) => (a.length ? r1(sum(a) / a.length) : null);
    if (total) {
      out.toast.tickets = {
        stations: [...st.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => [k, Math.round((n / total) * 100)]),
        fri: slots.Fri.map(avg), sat: slots.Sat.map(avg),
        ...kitchenDetail(kitchen, recent),
      };
    }
  }

  const counted = { files: out.files.length, recipes: out.rows.recipes?.length || 0, employees: out.rows.exceptions?.length || 0, serviceHours: out.toast.serviceHours?.length || 0 };
  out.counted = counted;
  return out;
}

/** Kitchen page detail (lib/data/page/kitchen.js): ticket times by night and hour over 13 weeks, and 2-minute histograms by station and by weekday-hour. */
const K_BUCKET = 2, K_BUCKETS = 21;
function kitchenDetail(kitchen, recent) {
  const nights = new Map(), byStation = new Map(), hist = {}, weekOfIso = new Map();
  const bucket = (m) => Math.min(K_BUCKETS - 1, Math.floor(m / K_BUCKET));
  for (const r of kitchen) {
    const t = parseToastDate(r['Fired Date']);
    if (!recent(t, 13)) continue;
    const m = minutes(r['Fulfillment Time']) ?? ((parseToastDate(r['Fulfilled Date']) ?? t) - t) / 6e4;
    if (!(m > 0 && m < 120)) continue;
    const d = new Date(t), iso = d.toISOString().slice(0, 10), hour = d.getUTCHours(), dow = DAY[d.getUTCDay()];
    const nt = nights.get(iso) || new Map();
    const c = nt.get(hour) || { n: 0, sum: 0, checks: new Set() };
    c.n++; c.sum += m; c.checks.add(String(r['Check #'] ?? r.ID ?? c.n));
    nt.set(hour, c); nights.set(iso, nt);
    if (!weekOfIso.has(iso)) weekOfIso.set(iso, recent(t, 4) ? 'recent' : 'older');
    const name = String(r.Station || 'Kitchen').trim().slice(0, 60);
    const s = byStation.get(name) || { name, sum: 0, h: Array(K_BUCKETS).fill(0) };
    s.sum += m; s.h[bucket(m)]++; byStation.set(name, s);
    const k = `${dow}|${hour}`;
    (hist[k] ??= Array(K_BUCKETS).fill(0))[bucket(m)]++;
  }
  if (!nights.size) return {};
  return {
    nights: [...nights.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-91).map(([iso, hs]) => ({ iso, ...(weekOfIso.get(iso) === 'recent' ? { recent: true } : {}), hours: Object.fromEntries([...hs.entries()].map(([h, c]) => [h, [c.n, r1(c.sum / c.n), c.checks.size]])) })),
    byStation: [...byStation.values()].sort((a, b) => sum(b.h) - sum(a.h)).slice(0, 8).map((s) => ({ ...s, sum: r1(s.sum) })),
    hist,
  };
}

/** Read File-like {name, text} objects, detect each, summarise. */
export function readToastExports(texts) {
  const files = [];
  const unknown = [];
  for (const { name, text } of texts) {
    const parsed = parseCSV(text);
    const kind = detectToastFile(parsed.headers);
    if (kind) files.push({ kind, name, rows: parsed.rows });
    else unknown.push(name);
  }
  if (!files.length) return { ok: false, error: 'None of these look like Toast data exports. Expected files such as ItemSelectionDetails.csv, OrderDetails.csv or TimeEntries.csv.', unknown };
  return { ...summarizeToast(files), unknown };
}
