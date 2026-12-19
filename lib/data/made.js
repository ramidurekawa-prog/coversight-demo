/**
 * Was the change made? The data check for fixes beyond price and staffing.
 *
 * A menu price shows up as the new price in the next Toast data and a
 * staffing change in the clock-ins (lib/data/writebacks.js checkExpect,
 * lib/data/page/staffing.js shiftCheck). Four more kinds of fix leave a mark
 * in data the room already sends, and this module reads it:
 *
 *   supplier  a credit or price hold: the next invoice line for the item is
 *             back down at least half of the way to the price asked for
 *   waste     prep to the forecast: the waste log for the item, from the day
 *             it was marked done, costs at least a quarter less a week
 *   counts    spot-count and portion: the next count's unexplained use of the
 *             item is at most half of what it was
 *   delivery  delivery prices raised: the next delivery statement's average
 *             order is up at least half of the rise on every delivery app
 *   kitchen   load taken off a station: rush tickets on the same weekdays and
 *             hours are at least a minute faster than in the six weeks before
 *
 * `madeExpect()` freezes what the data said when the fix was approved, so the
 * check compares against that and never against a figure that has since
 * moved. `checkMade()` says true (the data shows it), false (newer data that
 * does not show it) or null (no newer data yet, or too little to tell). It
 * never judges on a figure the room did not send: a room with no invoice,
 * waste log, count, statement or ticket times after the fix gets null.
 *
 * Pure. The server freezes the expectation when the task is made
 * (server/tasks.ts createTask) and reads it in the nightly check
 * (verifyTasks); evidence.js reads the status that check leaves.
 */
import { usageStats } from './model.js';
import { MARKUP } from './page/channels.js';
import { BUSY_HOURS, kitchenData, trialResult } from './page/kitchen.js';

export const MADE_VERSION = 'made-1';

/** A credit or hold counts once the price is back at least this share of the way. */
export const SUPPLIER_BACK = 0.5;
/** Waste counts as cut once a week of it costs at least this share less. */
export const WASTE_CUT = 0.25;
/** Waste is read over at least this many days after the fix. */
export const WASTE_DAYS = 14;
/** Unexplained use counts as fixed at no more than this share of what it was. */
export const USAGE_LEFT = 0.5;
/** The delivery rise counts once the average order is up at least this share of MARKUP; under a quarter of it, it was not made. */
export const DELIVERY_SHARE = 0.5;
/** Kitchen: nights after the fix before a call either way. */
export const KITCHEN_NIGHTS = 4;

/** Where each check's data comes from, in a person's words (evidence.js shows it). */
export const MADE_SOURCE = {
  supplier: 'Invoices',
  waste: 'Waste log',
  counts: 'Inventory counts',
  delivery: 'Delivery statements',
  kitchen: 'Kitchen ticket times',
};
/** The lever each check belongs to (casebook.js spelling). */
export const MADE_LEVER = { supplier: 'Purchasing', waste: 'Inventory', counts: 'Inventory', delivery: 'Channels', kitchen: 'Kitchen' };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const lower = (s) => String(s ?? '').trim().toLowerCase();
const day = (iso) => Date.parse(`${iso}T00:00:00Z`) / 864e5;
const isoOf = (at) => {
  const t = at instanceof Date ? at.getTime() : Date.parse(String(at ?? ''));
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
};
const r2 = (n) => Math.round(n * 100) / 100;
const money = (n) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;
const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** Delivery apps on the room's channel list (model.js keeps DoorDash as dd and Uber Eats as ue). */
const deliveryRows = (room) => (room?.channels || []).filter((c) => (c.k === 'dd' || c.k === 'ue') && c.avg > 0);

function wastePerWeek(room, item, fromIso, toIso) {
  const cost = (room?.counts || []).find((c) => lower(c.item) === lower(item) || lower(c.label) === lower(item))?.cost;
  if (!(cost > 0)) return null;
  const rows = (room?.waste || []).filter((w) => w && ISO.test(String(w.date)) && lower(w.item) === lower(item) && (!fromIso || w.date >= fromIso) && (!toIso || w.date < toIso));
  return { cents: Math.round(rows.reduce((s, w) => s + (+w.qty || 0) * cost, 0) * 100), rows: rows.length };
}

/**
 * What the data says now, frozen on the task when the fix is approved. Null for a finding no data can check here.
 * @param {{ id?: string, kind?: string, lever?: string, skus?: string[], market?: Record<string, number> }} c the room's finding (deriveRoom(...).candidates), or { kind: 'markup' } for the delivery rise
 * @param {any} room the applied room
 * @param {Date|string} [at] when it was approved
 */
export function madeExpect(c, room, at = new Date()) {
  if (!c || !room) return null;
  const since = isoOf(at);
  const base = { type: 'made', v: MADE_VERSION, finding: c.id ?? null, since };
  if (c.lever === 'Purchasing' && c.kind === 'vendor') {
    const skus = (c.skus || []).map((k) => {
      const r = (room.invoices || []).find((x) => x.item === k);
      if (!r || !(r.p0 > 0) || !(r.p1 > 0)) return null;
      // A market drop the supplier kept: the price asked for is the old one moved with the market; a rise: the old one.
      const m = c.market?.[k];
      const target = c.id === 'own-market-drop' && Number.isFinite(m) ? r.p0 * (1 + m / 100) : r.p0;
      if (!(r.p1 > target)) return null;
      return { item: k, was: r.p1, target: r2(target), lines: r.lines || 1, d1: r.d1 ?? null };
    }).filter(Boolean);
    return skus.length ? { ...base, check: 'supplier', skus } : null;
  }
  if (c.lever === 'Inventory' && c.id === 'own-waste' && c.skus?.[0]) {
    const item = c.skus[0];
    // The log before the fix: its own days, first entry to last, any item (a quiet day for this item still counts).
    const ds = (room.waste || []).filter((w) => w && ISO.test(String(w.date)) && (!since || w.date < since)).map((w) => w.date).sort();
    if (ds.length < 2) return null;
    const span = day(ds[ds.length - 1]) - day(ds[0]) + 1;
    const w = wastePerWeek(room, item, ds[0], since);
    if (!w || !w.rows || !(span >= 7)) return null;
    return { ...base, check: 'waste', item, weekCents: Math.round((w.cents / span) * 7) };
  }
  if (c.lever === 'Inventory' && c.kind === 'usage') {
    const u = usageStats(room);
    const skus = (c.skus || []).map((k) => {
      const r = u.rows.find((x) => x.item === k);
      return r && r.pct > 0 ? { item: k, pct: r2(r.pct), count: [r.open, r.received, r.close] } : null;
    }).filter(Boolean);
    return skus.length ? { ...base, check: 'counts', skus } : null;
  }
  if (c.kind === 'markup' || c.id === 'own-delivery') {
    const apps = deliveryRows(room).map((x) => ({ k: x.k, avg: r2(x.avg), sales: x.sales }));
    return apps.length ? { ...base, check: 'delivery', apps } : null;
  }
  if (c.lever === 'Kitchen') {
    const K = kitchenData(room);
    if (K.source !== 'toast' || !K.nights.length) return null;
    // The weekdays the room's rush runs on: those with nights in the feed.
    const days = [...new Set(K.nights.map((x) => x.dow))];
    return { ...base, check: 'kitchen', days, from: BUSY_HOURS[0], to: BUSY_HOURS[BUSY_HOURS.length - 1] };
  }
  return null;
}

/**
 * Does the room's data show the fix? `doneAt` is when a person marked it done: newer data is read from that day.
 * @returns {{ ok: boolean|null, note: string }}
 */
export function checkMade(expect, room, doneAt) {
  const none = (note = 'No newer data to check it against yet.') => ({ ok: null, note });
  if (expect?.type !== 'made' || !room) return none();
  const from = isoOf(doneAt) || expect.since;
  if (expect.check === 'supplier') {
    const read = expect.skus.map((s) => {
      const r = (room.invoices || []).find((x) => x.item === s.item);
      const fresh = r && ((r.lines || 1) > s.lines || (r.d1 && s.d1 && r.d1 > s.d1) || Math.abs(r.p1 - s.was) > 0.005);
      if (!fresh) return { s, state: 'none' };
      const back = s.was - s.target > 0 ? (s.was - r.p1) / (s.was - s.target) : 0;
      return { s, now: r.p1, state: back >= SUPPLIER_BACK ? 'yes' : r.p1 >= s.was - 0.005 ? 'no' : 'part' };
    });
    const seen = read.filter((x) => x.state !== 'none');
    if (!seen.length) return none('No invoice for these items since it was marked done.');
    const say = (xs) => list(xs.map((x) => `${lower(x.s.item)} ${money(x.s.was)} → ${money(x.now)}`));
    if (seen.every((x) => x.state === 'yes')) return { ok: true, note: `The latest invoices show the lower price: ${say(seen)}.` };
    if (read.every((x) => x.state === 'no')) return { ok: false, note: `The latest invoices still show the higher price: ${say(seen)}. Ask again with the invoices in hand.` };
    return none(`The latest invoices show part of it so far: ${say(seen)}.`);
  }
  if (expect.check === 'waste') {
    const rows = (room.waste || []).filter((w) => w && ISO.test(String(w.date)) && lower(w.item) === lower(expect.item) && w.date >= from);
    const last = (room.waste || []).filter((w) => w && ISO.test(String(w.date))).map((w) => w.date).sort().at(-1);
    if (!last || day(last) - day(from) + 1 < WASTE_DAYS) return none(`The waste log needs ${WASTE_DAYS} days after it was marked done.`);
    const span = day(last) - day(from) + 1;
    const w = wastePerWeek(room, expect.item, from, null);
    if (!w) return none('The count sheet has no cost for this item.');
    const week = Math.round((w.cents / span) * 7);
    const was = expect.weekCents;
    const words = `${lower(expect.item)} thrown away ${money(was / 100)} a week before, ${money(week / 100)} a week since`;
    if (week <= was * (1 - WASTE_CUT)) return { ok: true, note: `The waste log shows less thrown away: ${words}.` };
    if (week >= was) return { ok: false, note: `The waste log shows as much thrown away: ${words}.` };
    return none(`The waste log shows a little less so far: ${words}.`);
  }
  if (expect.check === 'counts') {
    const u = usageStats(room);
    const read = expect.skus.map((s) => {
      const r = u.rows.find((x) => x.item === s.item);
      const fresh = r && [r.open, r.received, r.close].some((v, i) => v !== s.count[i]);
      if (!fresh) return { s, state: 'none' };
      return { s, now: r.pct, state: r.pct <= s.pct * USAGE_LEFT ? 'yes' : r.pct >= s.pct * 0.9 ? 'no' : 'part' };
    });
    const seen = read.filter((x) => x.state !== 'none');
    if (!seen.length) return none('No new count for these items since it was marked done.');
    const say = (xs) => list(xs.map((x) => `${lower(x.s.item)} ${Math.round(x.s.pct * 100)}% over → ${Math.round(x.now * 100)}%`));
    if (seen.every((x) => x.state === 'yes')) return { ok: true, note: `The new count shows the gap closed: ${say(seen)}.` };
    if (read.every((x) => x.state === 'no')) return { ok: false, note: `The new count shows the same gap: ${say(seen)}.` };
    return none(`The new count shows part of it so far: ${say(seen)}.`);
  }
  if (expect.check === 'delivery') {
    const now = deliveryRows(room);
    const read = expect.apps.map((a) => {
      const r = now.find((x) => x.k === a.k);
      if (!r || (Math.abs(r.avg - a.avg) < 0.005 && r.sales === a.sales)) return { a, state: 'none' };
      const rise = r.avg / a.avg - 1;
      return { a, now: r.avg, state: rise >= MARKUP * DELIVERY_SHARE ? 'yes' : rise < MARKUP / 4 ? 'no' : 'part' };
    });
    const seen = read.filter((x) => x.state !== 'none');
    if (!seen.length) return none('No delivery statement since it was marked done.');
    const name = { dd: 'DoorDash', ue: 'Uber Eats' };
    const say = (xs) => list(xs.map((x) => `${name[x.a.k]} ${money(x.a.avg)} → ${money(x.now)} an order`));
    if (read.every((x) => x.state === 'yes')) return { ok: true, note: `The delivery statements show higher prices: ${say(seen)}.` };
    if (seen.length === read.length && read.every((x) => x.state === 'no')) return { ok: false, note: `The delivery statements show the same prices: ${say(seen)}. Check the price level was published to each app.` };
    return none(`The delivery statements show part of it so far: ${say(seen)}.`);
  }
  if (expect.check === 'kitchen') {
    const K = kitchenData(room);
    if (K.source !== 'toast' || !from) return none();
    const res = trialResult(K, { start: from, days: expect.days, from: expect.from, to: expect.to });
    if (res.nightsIn < KITCHEN_NIGHTS || res.change == null) return none(`Ticket times need ${KITCHEN_NIGHTS} rush nights after it was marked done (${res.nightsIn} so far).`);
    const words = `rush tickets ${res.before} min before, ${res.after} min since`;
    if (res.state === 'better') return { ok: true, note: `Ticket times show a faster rush: ${words}.` };
    return { ok: false, note: `Ticket times show no faster rush: ${words}. Check the dish really moved off the station.` };
  }
  return none();
}
