// Covercast on real, public restaurant sales: the same backtest the sample
// report runs (scripts/covercast-report.mjs), on three free datasets from
// Maven Analytics' Data Playground. Each one is read into the same order rows
// a Toast sync stores, then through the same reader (seriesFromOrders), the
// same model pick and the same backtest. Nothing here is sample data.
//
//   Pizza Place Sales   one pizza shop, 2015, every order with its time
//   Restaurant Orders   one restaurant, Jan to Mar 2023, every item with its time
//   Coffee Shop Sales   three coffee shops, Jan to Jun 2023, every sale with its time
//
// None of the three records guests, so "covers" here are orders (one order,
// one party). Sales are the order's own prices.
//
// Day parts follow Covercast's services: lunch is before 4 pm, dinner from
// 4 pm. A hit is a forecast within 10% (or 20%) of what happened; every
// forecast is made from the days before it only, and when a model was picked,
// only days that played no part in the pick or its confirm are scored.
//
// Run, with the unzipped downloads:
//   node scripts/covercast-public-backtest.mjs --pizza <dir with orders.csv, order_details.csv, pizzas.csv> \
//     --orders <dir with order_details.csv, menu_items.csv> --coffee <Coffee Shop Sales.xlsx> [--json out.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseCSV } from '../lib/data/ingest.js';
import { readXlsx, excelDate } from '../lib/data/xlsx.js';
import { backtestDays, backtestHours } from '../lib/data/forecast/engine.js';
import { seriesFromOrders } from '../lib/data/forecast/series.js';
import { pickModels } from '../lib/data/forecast/select.js';

const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : null; };
const csv = (p) => parseCSV(readFileSync(p, 'utf8').replace(/^﻿/, '')).rows;
const pad = (n) => String(n).padStart(2, '0');

/** Orders grouped into the stored-day shape: { day, orders: [{ Opened, '# of Guests', Amount }] }. */
function toPosDays(orders) {
  const byDay = new Map();
  for (const o of orders) {
    if (!byDay.has(o.day)) byDay.set(o.day, []);
    byDay.get(o.day).push({ Opened: `${o.day} ${o.time}`, '# of Guests': '1', Amount: o.amount.toFixed(2), Voided: 'false' });
  }
  return [...byDay.entries()].map(([day, list]) => ({ day, orders: list }));
}

/** "11:38:36", "11:38:36 AM", "1:05 PM" → "HH:MM:SS". */
function clock(t) {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?$/.exec(String(t).trim());
  if (!m) return null;
  let h = +m[1];
  if (m[4]) { const pm = /p/i.test(m[4]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  return `${pad(h)}:${m[2]}:${m[3] ?? '00'}`;
}

function pizza(dir) {
  const price = new Map(csv(join(dir, 'pizzas.csv')).map((r) => [r.pizza_id, +r.price]));
  const amount = new Map();
  for (const r of csv(join(dir, 'order_details.csv'))) amount.set(r.order_id, (amount.get(r.order_id) ?? 0) + (+r.quantity || 1) * (price.get(r.pizza_id) ?? 0));
  return csv(join(dir, 'orders.csv')).map((r) => ({ day: r.date, time: clock(r.time), amount: amount.get(r.order_id) ?? 0 })).filter((o) => o.time);
}

function restaurantOrders(dir) {
  const price = new Map(csv(join(dir, 'menu_items.csv')).map((r) => [String(r.menu_item_id).trim(), +r.price]));
  const orders = new Map();
  for (const r of csv(join(dir, 'order_details.csv'))) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(String(r.order_date).trim());
    const time = clock(r.order_time);
    if (!m || !time) continue;
    const y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    const day = `${y}-${pad(m[1])}-${pad(m[2])}`;
    const o = orders.get(r.order_id) ?? { day, time, amount: 0 };
    o.amount += price.get(String(r.item_id).trim()) ?? 0; // a blank item (no dish on the line) adds nothing
    orders.set(r.order_id, o);
  }
  return [...orders.values()];
}

/** Coffee Shop Sales: one sheet, a row per sale; returns orders per store. */
function coffee(file) {
  const [sheet] = readXlsx(new Uint8Array(readFileSync(file)), { maxRows: 400_000 });
  const [head, ...rows] = sheet.grid;
  const col = (name) => head.findIndex((h) => String(h).trim().toLowerCase() === name);
  const iDate = col('transaction_date'), iTime = col('transaction_time'), iQty = col('transaction_qty'), iPrice = col('unit_price'), iStore = col('store_location'), iId = col('transaction_id');
  const stores = new Map();
  for (const r of rows) {
    const d = r[iDate], t = r[iTime];
    const day = /^\d+(\.\d+)?$/.test(String(d)) ? excelDate(+d) : String(d).slice(0, 10);
    const frac = /^0?\.\d+$|^\d+(\.\d+)?$/.test(String(t)) ? +t % 1 : null;
    const time = frac != null ? (() => { const s = Math.round(frac * 86400); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`; })() : clock(t);
    if (!day || !time) continue;
    const store = String(r[iStore] || 'Store').trim();
    if (!stores.has(store)) stores.set(store, []);
    stores.get(store).push({ id: r[iId], day, time, amount: (+r[iQty] || 0) * (+r[iPrice] || 0) });
  }
  return stores;
}

const sets = [];
if (arg('pizza')) sets.push({ name: 'Pizza Place Sales (1 shop, 2015)', orders: pizza(arg('pizza')) });
if (arg('orders')) sets.push({ name: 'Restaurant Orders (1 restaurant, Q1 2023)', orders: restaurantOrders(arg('orders')) });
if (arg('coffee')) for (const [store, orders] of coffee(arg('coffee'))) sets.push({ name: `Coffee Shop Sales: ${store} (H1 2023)`, orders });
if (!sets.length) { console.error('Pass at least one of --pizza, --orders, --coffee.'); process.exit(1); }

const pct = (x) => (x == null ? 'n/a' : `${x.toFixed(1)}%`);
const result = [];
for (const set of sets) {
  const s = seriesFromOrders(toPosDays(set.orders));
  const days = s.days.length;
  // A model is picked only with ~88 days or more; with fewer, the whole late window is scored with V1 (the default).
  const p = pickModels(s, { evalDays: Math.min(182, Math.max(28, Math.floor(days / 2))) });
  const evalDays = Math.min(182, Math.max(14, days - 28 - 14));
  const row = { name: set.name, days, from: s.days[0]?.iso, through: s.days.at(-1)?.iso, picked: p.ready ? p.uses : null, metrics: {} };
  for (const m of ['covers', 'net']) {
    const opt = p.ready ? { from: p.reportFrom, model: m === 'covers' ? p.uses.day : 'v1' } : { evalDays };
    const b = backtestDays(s.days, m, opt);
    const hoursFrom = p.ready ? [p.reportFrom, p.tasks.service?.reportFrom, p.tasks.slot?.reportFrom].filter((x) => typeof x === 'string').sort().at(-1) : null;
    const h = backtestHours(s.days, s.hours, m, p.ready ? { from: hoursFrom, model: m === 'covers' ? p.uses.day : 'v1' } : {});
    row.metrics[m] = {
      scored: b ? `${b.from} to ${b.through}` : null,
      day: b ? { wape: b.horizons[1].covercast?.wape, usualWape: b.horizons[1].current?.wape, hit: b.horizons[1].hit, rangeHeld: b.horizons[1].coverage, n: b.horizons[1].covercast?.n } : null,
      week: b ? { wape: b.week.covercast?.wape, usualWape: b.week.current?.wape, n: b.week.n } : null,
      dayParts: h ? Object.fromEntries(Object.entries(h.byShift).map(([k, v]) => [k, { wape: v.covercast?.wape, usualWape: v.current?.wape, hit: v.hit }])) : null,
      hour: h ? { wape: h.hour.covercast?.wape, usualWape: h.hour.current?.wape } : null,
    };
  }
  result.push(row);
}

console.log('Covercast on public restaurant sales (Maven Analytics Data Playground). Covers = orders. Day ahead.\n');
console.log('| Dataset | Figure | Day part | Hit within 10% | Hit within 20% | Error (WAPE) | Usual-night error | Days scored |');
console.log('|---|---|---|---|---|---|---|---|');
for (const r of result) {
  for (const [m, x] of Object.entries(r.metrics)) {
    const label = m === 'covers' ? 'Orders' : 'Sales';
    if (x.day) console.log(`| ${r.name} | ${label} | Whole day | ${pct(x.day.hit?.covercast?.within10)} | ${pct(x.day.hit?.covercast?.within20)} | ${pct(x.day.wape)} | ${pct(x.day.usualWape)} | ${x.day.n} |`);
    for (const [k, v] of Object.entries(x.dayParts || {})) if (v.hit?.covercast) console.log(`| ${r.name} | ${label} | ${k === 'lunch' ? 'Lunch (before 4 pm)' : 'Dinner (4 pm on)'} | ${pct(v.hit.covercast.within10)} | ${pct(v.hit.covercast.within20)} | ${pct(v.wape)} | ${pct(v.usualWape)} | ${v.hit.covercast.n} |`);
  }
}
console.log('\n| Dataset | Days on file | Scored | Model | Week total error | Range held (80% range) |\n|---|---|---|---|---|---|');
for (const r of result) console.log(`| ${r.name} | ${r.days} (${r.from} to ${r.through}) | ${r.metrics.covers.scored ?? 'n/a'} | ${r.picked ? r.picked.day : 'V1 (too short to pick)'} | ${pct(r.metrics.covers.week?.wape)} | ${pct(r.metrics.covers.day?.rangeHeld)} |`);
if (arg('json')) writeFileSync(arg('json'), JSON.stringify(result, null, 2));
