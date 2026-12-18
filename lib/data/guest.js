// Guest Pulse: how guests found each kind of service, read from what the room's
// POS already records. Pure; no new feed and no new figure typed anywhere.
//
// Two signals, both the room's own rows:
//   - Tips as a share of sales: the guest's own rating of the service, from the
//     sellers' rows behind the Staff page (staffSource).
//   - Ticket time: the average minutes from order to plate, ticket-weighted,
//     from the Kitchen speed page's nights (kitchenData), so both pages read
//     the same numbers and the same target.
// A service is "as usual" unless last week fell clearly outside the range of
// the four weeks before (past a small margin) (the rule Today's last-service chart uses). The Pulse is how
// many of the room's services were as usual: the aim is every guest, every
// time, so a steady week beats one great night and three poor ones.
// Nothing here is money, so nothing here is ever counted as saved or billed.

import { kitchenData } from './page/kitchen.js';
import { staffSource, SLOT_LABEL, SLOT_SHORT } from './page/staff.js';

export const PRIOR_WEEKS = 4;
/** How far past the range of the 4 weeks before counts as a slip, so a hair's difference never turns a service amber. */
export const TIP_MARGIN = 0.003; // 0.3 points of sales
export const MIN_MARGIN = 0.5; // half a minute order to plate
const DOW_IX = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 0 };
const DINNER_FROM = 16;

/** The Staff page's service slot for an hour on a weekday: 0 weekday lunch, 1 Mon–Thu dinner, 2 Fri–Sat dinner, 3 weekend day and Sun dinner. */
export function slotOf(dow, hour) {
  const d = typeof dow === 'number' ? dow : DOW_IX[dow];
  const dinner = hour >= DINNER_FROM;
  if (d === 0) return 3;
  if (d === 6) return dinner ? 2 : 3;
  if (d === 5) return dinner ? 2 : 0;
  return dinner ? 1 : 0;
}

const sum = (xs) => xs.reduce((t, x) => t + x, 0);

/** Tips over sales per week and slot, from the sellers' rows. null where the POS rows carry no tips. */
function tipGrid(src) {
  const ix = Object.fromEntries(src.cols.map((k, i) => [k, i]));
  const weeks = src.weeks || src.labels?.length || 13;
  const g = Array.from({ length: weeks }, () => Array.from({ length: 4 }, () => ({ tips: 0, sales: 0, comps: 0, voids: 0, seen: false })));
  for (const r of src.rows) {
    const w = r[ix.w], slot = r[ix.slot];
    const cell = g[w]?.[slot];
    if (!cell || !(r[ix.sales] > 0)) continue;
    cell.sales += r[ix.sales];
    cell.comps += +r[ix.comps] || 0;
    cell.voids += +r[ix.voids] || 0;
    if (r[ix.tips] != null && r[ix.tips] !== '') { cell.tips += +r[ix.tips] || 0; cell.seen = true; }
  }
  return g;
}

/** Ticket minutes per week and slot (summed with their ticket counts). Weeks count back from the last night. */
function lateGrid(k, weeks) {
  if (!k.nights.length) return null;
  const end = Date.parse(`${k.nights.at(-1).iso}T12:00:00Z`);
  const g = Array.from({ length: weeks }, () => Array.from({ length: 4 }, () => ({ min: 0, all: 0 })));
  for (const n of k.nights) {
    const back = Math.floor((end - Date.parse(`${n.iso}T12:00:00Z`)) / (7 * 864e5));
    const w = weeks - 1 - back;
    if (w < 0) continue;
    for (const [h, c] of Object.entries(n.hours)) {
      if (!(c.n > 0)) continue;
      const cell = g[w][slotOf(n.dow, +h)];
      if (!(c.min > 0)) continue;
      cell.all += c.n;
      cell.min += c.min * c.n;
    }
  }
  return g;
}

/**
 * The room's Guest Pulse.
 * @param {any} ds    the dataset (seed-shaped)
 * @param {string} roomId
 * @returns {null | { from: string, week: string|null, weeks: string[], target: number, steady: number, total: number, tip: number|null, tipUsual: number|null, tipSeries: (number|null)[], slots: any[], worst: any|null, best: any|null }}
 */
export function guestPulse(ds, roomId) {
  const room = ds.rooms?.[roomId];
  const src = staffSource(ds, roomId);
  if (!room || !src) return null;
  const weeks = src.weeks || src.labels.length;
  const tips = tipGrid(src);
  const k = kitchenData(room);
  const late = lateGrid(k, weeks);
  const last = weeks - 1;
  const prior = Array.from({ length: PRIOR_WEEKS }, (_, i) => last - PRIOR_WEEKS + i).filter((w) => w >= 0);
  if (prior.length < PRIOR_WEEKS) return null;

  const tipOf = (w, s) => { const c = tips[w][s]; return c.seen && c.sales > 0 ? c.tips / c.sales : null; };
  const lateOf = (w, s) => { const c = late?.[w]?.[s]; return c && c.all > 0 ? Math.round((c.min / c.all) * 10) / 10 : null; };

  const slots = [0, 1, 2, 3].map((s) => {
    const tip = tipOf(last, s), was = prior.map((w) => tipOf(w, s)).filter((v) => v != null);
    const lt = lateOf(last, s), lwas = prior.map((w) => lateOf(w, s)).filter((v) => v != null);
    const has = tip != null || lt != null;
    if (!has) return null;
    const tipLo = was.length ? Math.min(...was) : null;
    const lateHi = lwas.length ? Math.max(...lwas) : null;
    const tipDown = tip != null && tipLo != null && tip < tipLo - TIP_MARGIN;
    /* Slower than every one of the 4 weeks before, and past the kitchen's target. */
    const lateUp = lt != null && lateHi != null && lt > lateHi + MIN_MARGIN && lt > k.target;
    const tipUsual = was.length ? sum(was) / was.length : null;
    const lateUsual = lwas.length ? sum(lwas) / lwas.length : null;
    const why = tipDown && lateUp ? 'tips fell and food came out slower'
      : tipDown ? 'tips fell below the 4 weeks before'
      : lateUp ? 'food came out slower than the 4 weeks before'
      : null;
    const sales = tips[last][s].sales;
    return {
      slot: s, label: SLOT_LABEL[s], short: SLOT_SHORT[s], ok: !why, why, sales,
      tip, tipUsual, tipLo, tipHi: was.length ? Math.max(...was) : null,
      late: lt, lateUsual, lateHi,
      give: sales > 0 ? ((tips[last][s].comps + tips[last][s].voids) / sales) * 100 : null,
    };
  }).filter(Boolean);
  if (!slots.length) return null;

  const weekTip = (w) => { const cs = tips[w].filter((c) => c.seen); const sl = sum(cs.map((c) => c.sales)); return sl > 0 ? sum(cs.map((c) => c.tips)) / sl : null; };
  const tipSeries = Array.from({ length: weeks }, (_, w) => weekTip(w));
  const priorTips = prior.map(weekTip).filter((v) => v != null);
  /* The service that needs the team most: off its usual, the most sales riding on it. */
  const off = slots.filter((x) => !x.ok).sort((a, b) => b.sales - a.sales);
  /* The best: tips furthest above their own usual. */
  const up = slots.filter((x) => x.ok && x.tip != null && x.tipUsual != null).sort((a, b) => (b.tip - b.tipUsual) - (a.tip - a.tipUsual));
  return {
    from: src.from,
    week: src.labels?.[last] ?? null,
    weeks: src.labels || [],
    target: k.target,
    steady: slots.filter((x) => x.ok).length,
    total: slots.length,
    tip: tipSeries[last],
    tipUsual: priorTips.length ? sum(priorTips) / priorTips.length : null,
    tipSeries,
    slots,
    worst: off[0] || null,
    best: up[0] && up[0].tip > up[0].tipUsual ? up[0] : null,
  };
}

/** Tonight's service slot, from a weekday name and the hour service starts (dinner by default). */
export const tonightSlot = (dow, hour = 18) => slotOf(dow, hour);

/** The room's servers that guests tipped best on one kind of shift, against the others on it (same shifts only, never across). */
export function guestFavourites(ds, roomId, slot, { weeks = PRIOR_WEEKS, minSales = 1000 } = {}) {
  const src = staffSource(ds, roomId);
  if (!src) return [];
  const ix = Object.fromEntries(src.cols.map((k, i) => [k, i]));
  const last = (src.weeks || src.labels.length) - 1;
  const by = new Map();
  for (const r of src.rows) {
    if (r[ix.slot] !== slot || r[ix.w] <= last - weeks || !(r[ix.sales] > 0) || r[ix.tips] == null || r[ix.tips] === '') continue;
    const p = by.get(r[ix.p]) || { p: r[ix.p], tips: 0, sales: 0 };
    p.tips += +r[ix.tips] || 0; p.sales += r[ix.sales];
    by.set(r[ix.p], p);
  }
  const rows = [...by.values()].filter((p) => p.sales >= minSales).map((p) => ({ name: src.names[p.p]?.[0] || '', rate: p.tips / p.sales }));
  if (rows.length < 3) return [];
  const avg = sum(rows.map((x) => x.rate)) / rows.length;
  return rows.sort((a, b) => b.rate - a.rate).map((x) => ({ ...x, vsAvg: x.rate - avg }));
}
