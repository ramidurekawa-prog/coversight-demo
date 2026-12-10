// Tables: the lever page's own model. Pure; the browser, the server, Lever
// Check, All rooms and Sous all read it, so a table figure is never computed
// two ways.
//
// Everything comes from one list of seatings (a party at a table: when it
// arrived, when it sat, how long it stayed, how many guests, what it spent)
// and the floor (each table and its seats):
//
//   - Toast: OrderDetails.csv / the Standard API, dine-in checks with a table,
//     kept as `levers.seatings` by lib/data/toast.js. The floor's seats come
//     from the manager (`throughput.floor`); until then each table counts the
//     biggest party it held. Toast doesn't know who waited, so waits come from
//     a waitlist feed or a manager's hand count (`throughput.waits`).
//   - The sample: the generated hourly year (lib/data/dense.js, the same hours
//     Covercast and Week read) split into parties, seated on a sample floor by
//     a host who gives each party the smallest free table that fits. Turn
//     lengths come from the room's own turn log (`levers.turns`) and resets
//     from its reseat gaps, so who waited, and for how long, is *modeled*.
//     Labelled as a sample.
//
// "Full" is the platform's plain rule for a table room: a 15-minute slot in
// which 9 of every 10 tables are seated. A faster turn is only worth money in
// full slots when someone is waiting; elsewhere it is $0, and the page says so.

import { densify } from '../dense.js';

export const SLOT_MIN = 15;
export const WINDOW_DAYS = 28;
/** A 15-minute slot is full when this share of tables is seated. */
export const FULL_TABLES = 0.9;
/** Coversight's call on full slots: tables reset within this many minutes. The reset goal when someone is waiting. Chevys Fresh Mex (real timed resets, 2026-12-10 check) averaged 3 min 44 s; 4 is reachable, 5 left slack. */
export const PLAN_RESET_MIN = 4;
/** Lunch turns run this share of a dinner turn on the sample (no lunch turn log). */
const LUNCH_TURN = 0.72;
export const DOWS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const DAY_NAME = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };

const sum = (a) => a.reduce((s, x) => s + x, 0);
const mean = (a) => (a.length ? sum(a) / a.length : null);
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
export const quantile = (xs, q) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
};
const at = (iso) => Date.parse(`${iso}T12:00:00Z`);
const dowOf = (iso) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(at(iso)).getUTCDay()];
const addDays = (iso, n) => new Date(at(iso) + n * 864e5).toISOString().slice(0, 10);

/** 5 pm, 12 pm, 11 am. */
export function hourLabel(h) {
  return `${((h + 11) % 12) + 1} ${h % 24 >= 12 ? 'pm' : 'am'}`;
}
/** "7 to 9 pm" for the hours 19 and 20. */
export function hourRange(from, to) {
  const end = (to + 1) % 24;
  const a = (from >= 12) === (end >= 12) ? String(((from + 11) % 12) + 1) : hourLabel(from);
  return `${a} to ${hourLabel(end)}`;
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ the floor */

/**
 * The sample's floor: about a quarter of the seats at two-tops, a few six-tops,
 * the rest four-tops, adding up exactly to the room's seats.
 * @param {number} seats
 */
export function sampleFloor(seats) {
  const six = Math.max(1, Math.round((seats * 0.14) / 6));
  let two = Math.max(2, Math.round((seats * 0.25) / 2));
  let left = seats - six * 6 - two * 2;
  const four = Math.max(0, Math.floor(left / 4));
  left -= four * 4;
  two += Math.round(left / 2);
  const sizes = [...Array(two).fill(2), ...Array(four).fill(4), ...Array(six).fill(6)];
  return sizes.map((n, i) => ({ id: `t${i + 1}`, name: `Table ${i + 1}`, seats: n }));
}

/**
 * The floor in use: the manager's own (hand-entered) wins; then the tables
 * Toast saw, each counted at the biggest party it held (rounded up to even);
 * then the sample's.
 */
export function floorFor(room, saved, seatings) {
  const own = Array.isArray(saved) ? saved.filter((t) => t && t.name && t.seats > 0) : [];
  if (own.length) return { tables: own.map((t, i) => ({ id: t.id || `h${i + 1}`, name: String(t.name), seats: Math.round(t.seats) })), source: 'hand' };
  if (room?.levers?.seatings?.tables?.length) {
    const big = new Map();
    for (const s of seatings || []) big.set(s.table, Math.max(big.get(s.table) || 0, s.guests));
    return { tables: room.levers.seatings.tables.map((name, i) => ({ id: `p${i}`, name, seats: Math.max(2, Math.ceil((big.get(`p${i}`) || 2) / 2) * 2) })), source: 'guessed' };
  }
  return { tables: sampleFloor(room?.profile?.seats || 80), source: 'sample' };
}

/* ------------------------------------------------------------------ seatings */

/**
 * Seat arrivals on a floor, day by day: each party takes the smallest free
 * table that fits; if none is free it waits for the first one that does.
 * `resetOf(i)` is the minutes a table takes to reset after arrival i leaves.
 * @param {{ iso: string, arrive: number, guests: number, sales: number, dur: number }[]} arrivals
 * @param {{ id: string, seats: number }[]} tables
 */
export function seat(arrivals, tables, resetOf) {
  const out = [];
  const byDay = new Map();
  for (const a of arrivals) (byDay.get(a.iso) ?? byDay.set(a.iso, []).get(a.iso)).push(a);
  const biggest = Math.max(...tables.map((t) => t.seats));
  /* The tables a party of g fits, smallest first (the floor's order among equals), worked out once per size. */
  const bySize = tables.map((t, i) => ({ t, i })).sort((x, y) => x.t.seats - y.t.seats || x.i - y.i).map((x) => x.t);
  const fitFor = new Map();
  const fitOf = (g) => fitFor.get(g) ?? fitFor.set(g, bySize.filter((t) => t.seats >= g)).get(g);
  for (const [, list] of byDay) {
    list.sort((a, b) => a.arrive - b.arrive);
    const free = new Map(tables.map((t) => [t.id, 0]));
    list.forEach((a) => {
      const g = Math.min(a.guests, biggest);
      /* The smallest free table that fits, the one free soonest among equals: one pass, no sort per party. */
      let best = null;
      for (const t of fitOf(g)) {
        const f = free.get(t.id);
        if (f > a.arrive) continue;
        if (!best || t.seats < best.seats || (t.seats === best.seats && f < free.get(best.id))) best = t;
      }
      const now = best ? [best] : [];
      // No single table free: a host pushes two free tables together before making anyone wait.
      let join = null;
      if (!now.length) {
        const open = tables.filter((x) => free.get(x.id) <= a.arrive);
        for (let i = 0; i < open.length; i++) for (let j = i + 1; j < open.length; j++) {
          const n = open[i].seats + open[j].seats;
          if (n >= g && (!join || n < join[0].seats + join[1].seats)) join = [open[i], open[j]];
        }
      }
      const t = now[0] ?? join?.[0] ?? [...fitOf(g)].sort((x, y) => free.get(x.id) - free.get(y.id) || x.seats - y.seats)[0];
      const start = Math.max(a.arrive, free.get(t.id));
      const wait = start - a.arrive;
      const openNow = wait > 0 ? tables.filter((x) => free.get(x.id) <= a.arrive).length : 0;
      const reset = resetOf(a);
      free.set(t.id, start + a.dur + reset);
      if (join) free.set(join[1].id, start + a.dur + reset);
      out.push({ ...a, table: t.id, join: join ? join[1].id : null, seats: t.seats + (join ? join[1].seats : 0), start, wait, openNow });
    });
  }
  return out;
}

/** Dine-in's share of sales, from the room's channels (1 when unknown). */
export function dineShareOf(room) {
  const chans = room?.channels || [];
  const total = sum(chans.map((c) => c.sales || 0));
  const dine = chans.find((c) => c.k === 'dine' || /dine/i.test(c.name || ''));
  return dine && total > 0 ? dine.sales / total : 1;
}

/** The sample's arrivals: the last 28 days of the dense hours, split into parties. */
function sampleArrivals(room) {
  const dense = densify(room);
  if (!dense?.hours?.length) return null;
  const last = dense.hours.at(-1).iso;
  const from = addDays(last, -(WINDOW_DAYS - 1));
  const hours = dense.hours.filter((h) => h.iso >= from && h.covers > 0);
  const r = rng(hash(`tables:${room.profile?.id ?? 'room'}`));
  const dineShare = dineShareOf(room);
  const turns = room.levers?.turns || [];
  const fri = turns.filter((t) => t.fri).map((t) => t.min);
  const rest = turns.filter((t) => !t.fri).map((t) => t.min);
  const ix = { fri: 0, rest: 0 };
  const turnOf = (dow, hour) => {
    if (!turns.length) return 75;
    if (dow === 'Fri' && hour >= 17 && fri.length) return fri[ix.fri++ % fri.length];
    const list = rest.length ? rest : fri;
    return list[ix.rest++ % list.length];
  };
  // Party sizes as a host sees them: mostly twos, then fours.
  const SIZES = [[1, 0.08], [2, 0.45], [3, 0.14], [4, 0.21], [5, 0.06], [6, 0.06]];
  const draw = () => { let x = r(); for (const [n, w] of SIZES) { if ((x -= w) <= 0) return n; } return 2; };
  const out = [];
  for (const h of hours) {
    const parties = [];
    let left = h.covers;
    while (left > 0) { const g = Math.min(left, draw()); parties.push(g); left -= g; }
    const w = parties.map((g) => g * (0.85 + 0.3 * r()));
    const W = sum(w);
    const sales = h.sales * dineShare;
    let given = 0;
    parties.forEach((g, i) => {
      const s = i === parties.length - 1 ? r2(sales - given) : r2((sales * w[i]) / W);
      given += s;
      const base = turnOf(h.dow, h.hour) * (h.hour < 16 ? LUNCH_TURN : 1);
      out.push({ iso: h.iso, dow: h.dow, arrive: h.hour * 60 + Math.floor(r() * 60), guests: g, sales: s, dur: r1(base * (0.85 + 0.06 * g)) });
    });
  }
  return { arrivals: out, from, last };
}

/** Toast's seatings: [iso, start minute, minutes, guests, amount, table index] rows. */
function toastSeatings(room) {
  const S = room?.levers?.seatings;
  if (!S?.rows?.length) return null;
  const rows = S.rows.map(([iso, start, dur, guests, sales, t]) => ({ iso, dow: dowOf(iso), arrive: start, start, dur, guests, sales, table: `p${t}`, wait: null, openNow: 0 }));
  const last = rows.reduce((m, s) => (s.iso > m ? s.iso : m), rows[0].iso);
  const from = addDays(last, -(WINDOW_DAYS - 1));
  return { seatings: rows.filter((s) => s.iso >= from), from, last };
}

/* ------------------------------------------------------------------ the read */

/** Per day and 15-minute slot: tables seated, guests seated, parties waiting. */
function slotsOf(seatings, tables) {
  const days = new Map();
  for (const s of seatings) (days.get(s.iso) ?? days.set(s.iso, []).get(s.iso)).push(s);
  const nT = tables.length;
  const out = [];
  for (const [iso, list] of days) {
    const open = Math.floor(Math.min(...list.map((s) => s.arrive)) / 60) * 60;
    const close = Math.ceil(Math.max(...list.map((s) => s.start + s.dur)) / 60) * 60;
    /* Each seating adds to the slots whose midpoint it spans: a range found by arithmetic, then checked exactly at its edges. */
    const n = Math.max(0, Math.ceil((close - open) / SLOT_MIN));
    const T = new Array(n).fill(0), G = new Array(n).fill(0), W = new Array(n).fill(0);
    const midOf = (k) => open + k * SLOT_MIN + SLOT_MIN / 2;
    const span = (from, to, add) => {
      let k = Math.max(0, Math.floor((from - open - SLOT_MIN / 2) / SLOT_MIN) - 1);
      const last = Math.min(n - 1, Math.ceil((to - open - SLOT_MIN / 2) / SLOT_MIN) + 1);
      for (; k <= last; k++) { const mid = midOf(k); if (from <= mid && mid < to) add(k); }
    };
    for (const s of list) {
      span(s.start, s.start + s.dur, (k) => { T[k] += s.join ? 2 : 1; G[k] += s.guests; });
      if (s.wait > 0) span(s.arrive, s.start, (k) => { W[k]++; });
    }
    for (let k = 0, m = open; m < close; m += SLOT_MIN, k++) {
      out.push({ iso, dow: dowOf(iso), min: m, hour: Math.floor(m / 60), tables: T[k], guests: G[k], waiting: W[k], full: T[k] >= FULL_TABLES * nT });
    }
  }
  return out;
}

/** Usual (average over the window) per weekday and hour. */
function byDayHour(slots, seatings, seats, nT) {
  const out = {};
  for (const dow of DOWS) {
    const ds = slots.filter((s) => s.dow === dow);
    const nDays = new Set(ds.map((s) => s.iso)).size || 1;
    const hours = [...new Set(ds.map((s) => s.hour))].sort((a, b) => a - b);
    out[dow] = hours.map((hour) => {
      const hs = ds.filter((s) => s.hour === hour);
      const sea = seatings.filter((s) => s.dow === dow && Math.floor(s.arrive / 60) === hour);
      const perWeek = new Map();
      for (const s of sea) perWeek.set(s.iso, (perWeek.get(s.iso) || 0) + s.sales);
      /* Guests seated that hour on each of the window's days of this weekday (0 when none): lets a lull be checked week by week (lib/data/demand.js). */
      const byDate = new Map([...new Set(ds.map((s) => s.iso))].map((iso) => [iso, 0]));
      for (const s of sea) byDate.set(s.iso, (byDate.get(s.iso) || 0) + s.guests);
      return {
        weekly: [...byDate.values()],
        hour, label: hourLabel(hour),
        seatUse: (sum(hs.map((s) => s.guests)) / hs.length / seats) * 100,
        tableUse: (sum(hs.map((s) => s.tables)) / hs.length / nT) * 100,
        open: nT - sum(hs.map((s) => s.tables)) / hs.length,
        waiting: sum(hs.map((s) => s.waiting)) / hs.length,
        fullShare: hs.filter((s) => s.full).length / hs.length,
        turn: sea.length ? mean(sea.map((s) => s.dur)) : null,
        parties: sea.length / nDays,
        covers: sum(sea.map((s) => s.guests)) / nDays,
        revpash: sum(sea.map((s) => s.sales)) / nDays / seats,
        bestRevpash: perWeek.size ? Math.max(...perWeek.values()) / seats : 0,
      };
    });
  }
  return out;
}

/** Full slots grouped into the stretch of hours that runs fullest each day. */
function busiestStretch(slots) {
  const byKey = new Map();
  for (const s of slots.filter((x) => x.full)) {
    const k = `${s.dow}|${s.hour}`;
    byKey.set(k, (byKey.get(k) || 0) + 1);
  }
  if (!byKey.size) return null;
  const [top] = [...byKey.entries()].sort((a, b) => b[1] - a[1]);
  const [dow, h] = top[0].split('|');
  const hour = +h;
  let from = hour, to = hour;
  const has = (x) => (byKey.get(`${dow}|${x}`) || 0) >= Math.max(1, top[1] / 3);
  while (has(from - 1)) from--;
  while (has(to + 1)) to++;
  return { dow, from, to, count: sum([...byKey.entries()].filter(([k]) => k.startsWith(`${dow}|`)).map(([, v]) => v)) };
}

/** A slot is busy when 3 of every 4 tables are seated or someone is waiting: where a quick reset and a held turn matter. */
export const BUSY_TABLES = 0.75;
const busyKeys = (slots, nT) => new Set(slots.filter((s) => s.tables >= BUSY_TABLES * nT || s.waiting > 0).map((s) => `${s.iso}|${s.min}`));
const slotKey = (iso, m) => `${iso}|${Math.floor(m / SLOT_MIN) * SLOT_MIN}`;

function readTables(tables, seatings, slots) {
  const nDays = new Set(slots.map((s) => s.iso)).size || 1;
  const openMin = slots.length * SLOT_MIN;
  const busy = busyKeys(slots, tables.length);
  const byT = new Map(tables.map((t) => [t.id, []]));
  for (const s of seatings) { byT.get(s.table)?.push(s); if (s.join) byT.get(s.join)?.push({ ...s, guests: 0, sales: 0, joined: true }); }
  return tables.map((t) => {
    const list = (byT.get(t.id) || []).sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : a.start - b.start));
    const used = sum(list.map((s) => s.dur));
    const gaps = [];
    for (let i = 1; i < list.length; i++) if (list[i].iso === list[i - 1].iso && busy.has(slotKey(list[i].iso, list[i].start))) gaps.push(list[i].start - (list[i - 1].start + list[i - 1].dur));
    const own = list.filter((s) => !s.joined);
    const guests = sum(own.map((s) => s.guests));
    return {
      ...t,
      seatings: own.length,
      turnsPerDay: own.length / nDays,
      use: openMin ? (used / openMin) * 100 : 0,
      dwell: mean(own.map((s) => s.dur)),
      /* A seating read from Toast carries no seat count of its own: it sat at this table. */
      fit: own.length ? (guests / sum(own.map((s) => s.seats ?? t.seats))) * 100 : null,
      sales: sum(own.map((s) => s.sales)),
      perSeatDay: sum(own.map((s) => s.sales)) / t.seats / nDays,
      gap: gaps.length ? quantile(gaps, 0.5) : null,
      gaps,
    };
  });
}

/**
 * The whole Tables read for one room.
 * @param {any} room  the room (seed-shaped)
 * @param {{ floor?: any[], waits?: { date: string, hour: number, waiting: number, left: number }[], plan?: boolean }} [opts]
 */
export function tablesModel(room, opts = {}) {
  const own = toastSeatings(room);
  const sample = own ? null : sampleArrivals(room);
  if (!own && !sample) return { ready: false, why: 'Tables needs dine-in checks with a table number: Toast’s order export or sync carries them.', source: null };
  const floor = floorFor(room, opts.floor, own?.seatings);
  const tables = floor.tables;
  const seats = sum(tables.map((t) => t.seats));
  const nT = tables.length;
  const gaps = (room.levers?.reseatGaps || []).filter((g) => g != null && g <= 12);
  const resetNow = (() => { let i = 0; return () => (gaps.length ? gaps[i++ % gaps.length] : 6); })();
  const seatings = own ? own.seatings : seat(sample.arrivals, tables, resetNow);
  const slots = slotsOf(seatings, tables);
  const from = own?.from ?? sample.from, last = own?.last ?? sample.last;
  const lastWeekFrom = addDays(last, -6);
  const nDays = new Set(slots.map((s) => s.iso)).size || 1;

  // The room's own turn log sets the goal: its quickest quarter of tables (the Lever pilots' turn target).
  const turnLog = (room.levers?.turns || []).map((t) => t.min);
  const goal = turnLog.length >= 20 ? r1(quantile(turnLog, 0.25)) : null;
  const fullSlots = slots.filter((s) => s.full);
  const fullSet = new Set(fullSlots.map((f) => `${f.iso}|${f.min}`));
  const atFull = seatings.filter((s) => fullSet.has(slotKey(s.iso, s.arrive)));
  const turnAtFull = atFull.length ? mean(atFull.map((s) => s.dur)) : null;

  // Coversight's call: on full slots, hold the turn goal and reset within PLAN_RESET_MIN. Same guests, same arrivals.
  // Busy slots (3 in 4 tables seated, or a wait): where Coversight holds the turn. Quiet hours are never rushed.
  const busy = busyKeys(slots, nT);
  const atBusy = seatings.filter((s) => busy.has(slotKey(s.iso, s.arrive)));
  const turnAtBusy = atBusy.length ? mean(atBusy.map((s) => s.dur)) : null;
  let plan = null;
  if (!own && goal && turnAtBusy && turnAtBusy > goal && busy.size) {
    const arrivals = sample.arrivals.map((a) => (busy.has(slotKey(a.iso, a.arrive)) ? { ...a, dur: r1(Math.min(a.dur, Math.max(goal, a.dur * (goal / turnAtBusy)))), held: true } : a));
    const resetPlan = (() => { let i = 0; return (a) => { const g = gaps.length ? gaps[i++ % gaps.length] : 6; return a.held ? Math.min(g, PLAN_RESET_MIN) : g; }; })();
    const s2 = seat(arrivals, tables, resetPlan);
    plan = { seatings: s2, slots: slotsOf(s2, tables) };
  }

  const usual = byDayHour(slots, seatings, seats, nT);
  const call = plan ? byDayHour(plan.slots, plan.seatings, seats, nT) : null;
  const waited = seatings.filter((s) => s.wait > 0);
  const waitedOpen = waited.filter((s) => s.openNow > 0);
  const handWaits = (opts.waits || []).filter((w) => w.date >= from && w.date <= last);

  // Target for seats in use: the fullest hour the room ran with nobody waiting (its own best).
  const flowing = Object.values(usual).flat().filter((h) => h.waiting < 0.05);
  const bestFlow = flowing.length ? Math.max(...flowing.map((h) => h.seatUse)) : null;

  // Money: only full slots with someone waiting. Extra parties a held turn could seat, capped by the parties who waited then.
  const items = (room.menu || []).filter((m) => !m.balancing);
  const cmRate = items.length ? sum(items.map((m) => (m.price - m.cost) * m.units)) / sum(items.map((m) => m.price * m.units)) : 0;
  const partyCheck = seatings.length ? sum(seatings.map((s) => s.sales)) / seatings.length : 0;
  const freedParties = goal && turnAtFull ? sum(fullSlots.map((f) => f.tables * SLOT_MIN * Math.max(0, 1 - goal / turnAtFull))) / goal : 0;
  const waitedAtFull = own
    ? sum(handWaits.map((w) => w.left || 0))
    : waited.filter((s) => fullSet.has(slotKey(s.iso, s.arrive)) || fullSet.has(slotKey(s.iso, s.arrive + SLOT_MIN)) || fullSet.has(slotKey(s.iso, s.arrive + 2 * SLOT_MIN))).length;
  const extraParties = Math.min(freedParties, waitedAtFull);
  const perDay = (extraParties * partyCheck * cmRate) / nDays;
  const ceiling = Math.round(perDay * (365 / 12));
  /* The same potential a week: the unit every other lever's money uses (pages, Lever Check, Sous). */
  const ceilingWeek = Math.round(perDay * 7);

  const stretch = busiestStretch(slots);
  const lastWeekFull = slots.filter((s) => s.full && s.iso >= lastWeekFrom).length;
  const lastWeekSlots = slots.filter((s) => s.iso >= lastWeekFrom).length;
  const services = (() => {
    const keyOf = (s) => `${s.iso}|${s.arrive < 16 * 60 ? 'L' : 'D'}`;
    const m = new Map();
    for (const s of seatings) m.set(keyOf(s), (m.get(keyOf(s)) || 0) + s.sales);
    return m;
  })();
  const svcVals = [...services.values()].filter((v) => v > 0);
  const perService = new Set(seatings.map((s) => `${s.iso}|${s.arrive < 16 * 60 ? 'L' : 'D'}`)).size || 1;
  const guests = sum(seatings.map((s) => s.guests));
  const sales = sum(seatings.map((s) => s.sales));
  const occupiedSeatMin = sum(seatings.map((s) => s.guests * s.dur));
  const heldSeatMin = sum(seatings.map((s) => s.seats * s.dur));
  const perTable = readTables(tables, seatings, slots);
  const gapsAll = perTable.flatMap((t) => t.gaps);
  const bySize = [1, 2, 3, 4, 5, 6].map((g) => {
    const list = seatings.filter((s) => (g === 6 ? s.guests >= 6 : s.guests === g));
    return { guests: g, parties: list.length, dwell: mean(list.map((s) => s.dur)), check: list.length ? sum(list.map((s) => s.sales)) / list.length : null, goal: list.length >= 8 ? quantile(list.map((s) => s.dur), 0.25) : null };
  }).filter((x) => x.parties > 0);
  // Big tables holding small parties at full slots: seats lost to a poor fit.
  const smallOnBig = atFull.filter((s) => s.seats - s.guests >= 2).length;

  const kpis = {
    seatUse: Math.round((sum(slots.map((s) => s.guests)) / (slots.length * seats)) * 100),
    tableUse: Math.round((sum(slots.map((s) => s.tables)) / (slots.length * nT)) * 100),
    turnsPerTable: r1(seatings.length / perService / nT),
    turn: seatings.length ? Math.round(mean(seatings.map((s) => s.dur))) : null,
    turnAtFull: turnAtFull != null ? Math.round(turnAtFull) : null,
    turnAtBusy: turnAtBusy != null ? Math.round(turnAtBusy) : null,
    goal,
    fit: heldSeatMin ? Math.round((occupiedSeatMin / heldSeatMin) * 100) : null,
    checkGuest: guests ? r2(sales / guests) : null,
    checkParty: seatings.length ? r2(partyCheck) : null,
    party: seatings.length ? r1(guests / seatings.length) : null,
    revpash: r2(sales / ((slots.length * SLOT_MIN) / 60) / seats),
    reset: gapsAll.length ? Math.round(quantile(gapsAll, 0.5)) : null,
    idle: Math.round(100 - (sum(slots.map((s) => s.tables)) / (slots.length * nT)) * 100),
    waited: own ? (handWaits.length ? sum(handWaits.map((w) => w.waiting || 0)) : null) : waited.length,
    waitedPct: own ? null : seatings.length ? Math.round((waited.length / seatings.length) * 100) : 0,
    waitMin: own ? null : waited.length ? Math.round(mean(waited.map((s) => s.wait))) : 0,
    waitedOpen: own ? null : waitedOpen.length,
    left: own ? (handWaits.length ? sum(handWaits.map((w) => w.left || 0)) : null) : null,
    bestWorst: svcVals.length ? r1(Math.max(...svcVals) / Math.min(...svcVals)) : null,
    coversPerSeat: r1(guests / seats / nDays),
    smallOnBig,
  };

  return {
    ready: true,
    source: own ? 'toast' : 'sample',
    floorSource: floor.source,
    waitsSource: own ? (handWaits.length ? 'hand' : null) : 'modeled',
    from, last, days: nDays,
    tables: perTable, seats, nTables: nT,
    seatings: seatings.length,
    full: { lastWeek: lastWeekFull, lastWeekSlots, window: fullSlots.length, stretch },
    kpis, bySize,
    usual, call, bestFlow,
    ceiling, ceilingWeek, extraParties: r1(extraParties), cmRate, waitedAtFull, dineShare: dineShareOf(room),
    handWaits,
  };
}

/**
 * How often the room had a free table last week, in words that never round a
 * full stretch away ("100% of the time" beside "ran out once" read as a lie).
 */
export function freeTablesText(v) {
  if (!v?.ready) return null;
  const full = v.full.lastWeek, slots = v.full.lastWeekSlots;
  if (!full) return 'A free table all of last week';
  const share = slots ? full / slots : 1;
  if (share <= 0.03) return `Free tables except ${full === 1 ? 'one 15-minute stretch' : `${full} 15-minute stretches`}`;
  return `Full ${Math.round(share * 100)}% of open hours last week`;
}

/** The busiest weekday by seats in use, for the page's first tab. */
export function busiestDay(v) {
  if (!v?.ready) return 'Sat';
  return DOWS.map((d) => [d, Math.max(0, ...(v.usual[d] || []).map((h) => h.seatUse))]).sort((a, b) => b[1] - a[1])[0][0];
}

/** One plain sentence on how full the room got last week (Sous reads it; its numbers are the model's). */
export function tablesSentence(v, name = 'The room') {
  if (!v?.ready) return null;
  const st = v.full.stretch;
  if (!v.full.lastWeek) return `${name} never ran out of tables last week. Seats were in use ${v.kpis.seatUse}% of open hours, so a faster turn adds nothing right now.`;
  return `${name} was full for ${v.full.lastWeek} fifteen-minute stretches last week${st ? `, mostly ${DAY_NAME[st.dow]} ${hourRange(st.from, st.to)}` : ''}. Seats were in use ${v.kpis.seatUse}% of open hours and the average table stayed ${v.kpis.turn} minutes.`;
}

/**
 * The one thing to do. Only when the room ran full and the busy-time turn is
 * slower than the room's own goal: hold the goal on that stretch, reset fast,
 * and (if big tables held small parties) seat small parties at small tables
 * first. Quiet hours are never rushed. Null when nothing needs changing.
 */
export function tablesMove(v) {
  if (!v?.ready || !v.full.window || !v.full.stretch || v.kpis.goal == null || v.kpis.turnAtBusy == null || v.kpis.turnAtBusy <= v.kpis.goal) return null;
  const st = v.full.stretch;
  const when = `${DAY_NAME[st.dow]} ${hourRange(st.from, st.to)}`;
  const goal = Math.round(v.kpis.goal);
  const steps = [
    ['Clock', 'Bring the check when plates clear'],
    ['Timer', `Reset a table in ${PLAN_RESET_MIN} minutes`],
  ];
  if (v.kpis.smallOnBig > 0) steps.push(['Users', 'Seat twos at two-tops first']);
  return {
    id: `throughput:hold:${st.dow}:${st.from}-${st.to}`,
    when, dow: st.dow, from: st.from, to: st.to, goal,
    title: `Turn tables in ${goal} minutes on ${when}`,
    steps,
    worth: v.ceiling,
    week: v.ceilingWeek,
    diff: [
      ['Time at the table, busy stretch', `${v.kpis.turnAtBusy} min`, `${goal} min`],
      ['Empty between guests, busy stretch', v.kpis.reset != null ? `${v.kpis.reset} min` : '—', `${PLAN_RESET_MIN} min`],
      ...(v.kpis.smallOnBig > 0 ? [['Parties of 2', 'any free table', 'two-tops first']] : []),
    ],
  };
}
