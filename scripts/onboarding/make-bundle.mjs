/**
 * A new restaurant's files, the way an owner has them on day one, for timing setup
 * (scripts/onboarding/walk-before.cjs, walk-after.cjs). Synthetic and deterministic: never a real
 * restaurant's data. Two sets of POS files:
 *   A  Toast data exports, 13 weeks (the five CSVs Toast's data export writes, in one zip)
 *   B  Toast Web report downloads instead (Sales by day, Labor by day, Product mix)
 * and the same back-office files for both: plate costs, a distributor's invoice
 * lines, a 7shifts schedule and an inventory count.
 *
 *   node scripts/onboarding/make-bundle.mjs <out dir> [scale] [weeks]
 *
 * Scale 8 is about the sample Oakland room's size.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';

import { toastFixture, DISHES } from '../../tests/helpers/toast-fixture.js';
import { parseCSV, toCSV } from '../../lib/data/ingest.js';
import { parseToastDate, money } from '../../lib/data/toast.js';

const out = process.argv[2] || '/tmp/onboarding-bundle';
const scale = Number(process.argv[3] || 8);
const weeks = Number(process.argv[4] || 13); // 52 for a full year of history
const end = Date.UTC(2026, 11, 14); // the Monday after the last full week
for (const d of ['A', 'B', 'shared']) mkdirSync(join(out, d), { recursive: true });

/* Several copies of the fixture's dining room, each with its own ids and people, make one busy room. */
const files = {};
const PEOPLE = new Set(['Employee', 'Server', 'Employee Id', 'Employee GUID']);
for (let k = 0; k < scale; k++) {
  const f = toastFixture({ weeks, end, seed: 7 + k, dinnerServers: 3 });
  for (const [name, csv] of Object.entries(f)) {
    const t = parseCSV(csv);
    const rows = t.rows.map((r) => Object.fromEntries(Object.entries(r).map(([h, v]) => {
      if (/^(ord|sel|chk|pay|kt|te)-/.test(v)) return [h, v.replace('-', `${k}-`)];
      if (h === 'Id') return [h, `${k}-${v}`];
      if (PEOPLE.has(h) && k && v) return [h, `${v.replace('.', '')}${k}.`];
      return [h, v];
    })));
    (files[name] ??= { headers: t.headers, rows: [] }).rows.push(...rows);
  }
}
const zip = {};
for (const [name, t] of Object.entries(files)) zip[name] = strToU8(toCSV(t.headers, t.rows));
writeFileSync(join(out, 'A', `Toast data export ${weeks} weeks.zip`), zipSync(zip));

/* B: what Toast Web's report pages download. Headers follow Toast's support articles
   ("Net sales", "Total Guests", "Qty sold", "Net item amt"); unconfirmed until a real export is in hand. */
const bd = (ms) => new Date(ms - 4 * 36e5).toISOString().slice(0, 10);
const byDay = new Map();
for (const o of files['OrderDetails.csv'].rows) {
  const d = bd(parseToastDate(o.Opened));
  const x = byDay.get(d) || { net: 0, guests: 0, orders: 0, pay: 0, hours: 0 };
  x.net += money(o.Amount); x.guests += Number(o['# of Guests']) || 0; x.orders++;
  byDay.set(d, x);
}
for (const t of files['TimeEntries.csv'].rows) {
  const x = byDay.get(bd(parseToastDate(t['In Date'])));
  if (!x) continue;
  x.pay += money(t['Total Pay']); x.hours += Number(t['Total Hours']) || 0;
}
const days = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b));
const mdy = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}/${iso.slice(0, 4)}`;
const $ = (n) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const sales = days.map(([d, x]) => ({ Date: mdy(d), 'Net sales': $(x.net), Orders: x.orders, 'Total Guests': x.guests, 'Avg/Guest': $(x.net / Math.max(1, x.guests)) }));
sales.push({ Date: 'Total', 'Net sales': $(days.reduce((s, [, x]) => s + x.net, 0)), Orders: '', 'Total Guests': days.reduce((s, [, x]) => s + x.guests, 0), 'Avg/Guest': '' });
writeFileSync(join(out, 'B', 'Sales by day.csv'), toCSV(Object.keys(sales[0]), sales));
const labor = days.map(([d, x]) => ({ 'Business Date': mdy(d), 'Total Hours': x.hours.toFixed(2), 'Total Pay': $(x.pay) }));
writeFileSync(join(out, 'B', 'Labor by day.csv'), toCSV(Object.keys(labor[0]), labor));
const pm = new Map();
for (const r of files['ItemSelectionDetails.csv'].rows) {
  if (r['Void?'] === 'true') continue;
  const x = pm.get(r['Menu Item']) || { group: r['Menu Group'], qty: 0, net: 0, gross: 0 };
  x.qty += Number(r.Qty) || 1; x.net += money(r['Net Price']); x.gross += money(r['Gross Price']);
  pm.set(r['Menu Item'], x);
}
const pmix = [...pm.entries()].map(([item, x]) => ({ 'Menu Group': x.group, 'Menu Item': item, 'Qty sold': x.qty, 'Gross item amt': $(x.gross), 'Net item amt': $(x.net) }));
writeFileSync(join(out, 'B', `Product mix ${days[0][0]} to ${days.at(-1)[0]}.csv`), toCSV(Object.keys(pmix[0]), pmix));

/* Shared back-office files. */
const costs = DISHES.map((d) => ({ Dish: d.name, 'Menu price': d.price.toFixed(2), 'Plate cost': (d.price * (d.cat === 'Wine' ? 0.24 : 0.31)).toFixed(2), Category: d.cat }));
writeFileSync(join(out, 'shared', 'Plate costs.csv'), toCSV(Object.keys(costs[0]), costs));
const goods = [['Salmon fillet', 'LB', 13.4], ['Ribeye, choice', 'LB', 16.9], ['Ground beef 80/20', 'LB', 5.2], ['Romaine hearts', 'CS', 38.5], ['Arborio rice', 'CS', 44.0], ['Pinot noir', 'CS', 132.0], ['Burger buns', 'CS', 24.75]];
const inv = [];
for (let w = 4; w >= 1; w--) {
  const date = new Date(end - w * 7 * 864e5 - 3 * 864e5).toISOString().slice(0, 10);
  goods.forEach(([name, unit, price], i) => {
    const qty = unit === 'LB' ? 10 * scale : Math.max(1, Math.round(scale / 2));
    const unitPrice = (price * (1 + (4 - w) * 0.01)).toFixed(2);
    inv.push({ invoice_date: date, invoice_reference: `INV-${9000 + w}`, vendor: 'US Foods', vendor_sku: `${7300000 + i}`, item_name: name, pricing_unit: unit, billed_quantity: qty, unit_price_usd: unitPrice, extended_price_usd: (qty * Number(unitPrice)).toFixed(2) });
  });
}
writeFileSync(join(out, 'shared', 'US Foods invoice lines.csv'), toCSV(Object.keys(inv[0]), inv));
const sched = [];
for (let i = -14; i < 7; i++) {
  const d = new Date(end + i * 864e5).toISOString().slice(0, 10);
  const late = [5, 6].includes(new Date(d).getUTCDay());
  for (let s = 0; s < Math.round(1.5 * scale); s++) sched.push({ Date: d, Employee: `Server ${s + 1}`, Role: 'Server', Department: 'FOH', Location: 'Main', 'Start Time': '4:30 PM', 'End Time': late ? '11:00 PM' : '10:30 PM', 'Hourly Wage': '16.50' });
  for (let s = 0; s < scale; s++) sched.push({ Date: d, Employee: `Cook ${s + 1}`, Role: 'Line Cook', Department: 'BOH', Location: 'Main', 'Start Time': '3:00 PM', 'End Time': '11:00 PM', 'Hourly Wage': '24.00' });
}
writeFileSync(join(out, 'shared', '7shifts schedule.csv'), toCSV(Object.keys(sched[0]), sched));
const count = goods.map(([name, unit, price]) => ({ Item: name, 'On hand': unit === 'LB' ? 22 : 3, Unit: unit === 'LB' ? 'lb' : 'case', 'Unit cost': price.toFixed(2) }));
writeFileSync(join(out, 'shared', 'Inventory count.csv'), toCSV(Object.keys(count[0]), count));
console.log(`Bundle in ${out}: ${files['OrderDetails.csv'].rows.length} orders, ${files['ItemSelectionDetails.csv'].rows.length} item rows, ${days.length} days, $${Math.round(days.reduce((s, [, x]) => s + x.net, 0) / weeks).toLocaleString('en-US')} a week`);
