/**
 * Messy, realistic exports for one restaurant, the way they really arrive:
 *
 *  - Toast's nightly data export, one set of files per business day, plus
 *    the problems real uploads have:
 *      late file     one night's files come in a day late, on their own
 *      corrections   a night is re-exported after a manager fixed it: one
 *                    check's amount edited, one dish voided, one clock-out
 *                    moved (same Order Id / Item Selection Id / GUID)
 *      overlap       last week's files uploaded again with this week's
 *      past midnight Friday and Saturday orders until 1:30 am and closers
 *                    clocked out at 2 am, which belong to the night before
 *                    (the 4 am business-day cutoff)
 *      holidays      closed on Labor Day, open on the Sunday before
 *      DST           the Saturday night US clocks fall back (Nov 1, 2026):
 *                    a 5 pm to 2 am shift shows 9 hours of wall clock and is
 *                    paid for 10 (Toast's Payable Hours and Total Pay)
 *  - A 7shifts schedule export for the same weeks (shifts past midnight
 *    included), with Toast's clock-ins and payroll hours alongside.
 *
 * Alongside the files comes `truth`: the ledger the files were written from,
 * kept by business day, so a test can check every figure to the cent
 * without trusting the reader that is under test. Synthetic, deterministic,
 * and never shown as a real restaurant's data.
 */
import { toCSV } from '../../lib/data/ingest.js';
import { parseToastDate } from '../../lib/data/toast.js';
import { toastDate } from './toast-fixture.js';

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
const DAY = 864e5, HOUR = 36e5, MIN = 6e4;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
/* Formats as Toast's data export field reference writes them: plain two-decimal money, orders/items/payments
   stamped MM/DD/YYYY HH:MM:SS (24-hour), time entries M/D/YY h:mm AM, kitchen MM/DD/YY h:mm AM and the
   fulfillment time spelled out in words. */
const $ = (n) => n.toFixed(2);
const pad = (n) => String(n).padStart(2, '0');
const stamp24 = (ms) => { const d = new Date(ms); return `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; };
const spelled = (min, sec) => `${min} minute${min === 1 ? '' : 's'} and ${sec} second${sec === 1 ? '' : 's'}`;
const cents = (n) => Math.round(n * 100);

const DISHES = [
  { name: 'Grilled Salmon', price: 28, cat: 'Food' },
  { name: 'Ribeye Steak', price: 42, cat: 'Food' },
  { name: 'House Burger', price: 19, cat: 'Food' },
  { name: 'Caesar Salad', price: 14, cat: 'Food' },
  { name: 'Glass of Pinot', price: 15, cat: 'Wine' },
];
const SERVERS = ['Ana P.', 'Ben K.', 'Cara L.'];

/** Business days that never open: Labor Day 2026. */
export const CLOSED = new Set(['2026-09-07']);
/** The night the clocks fall back (its 5 pm shift ends at 2 am the next morning, an hour longer than the wall clock says). */
export const DST_NIGHT = '2026-10-31';
/** The night whose files come in late, and the night that is re-exported corrected. */
export const LATE_NIGHT = '2026-10-14';
export const CORRECTED_NIGHT = '2026-10-24';

/**
 * @param {{ start?: string, weeks?: number, seed?: number }} [opts]
 *   start: the first business day (a Monday); 13 weeks end on Sunday Nov 8, 2026 by default
 */
export function messyRestaurant({ start = '2026-08-10', weeks = 13, seed = 11 } = {}) {
  const rand = rng(seed);
  const t0 = Date.parse(`${start}T00:00:00Z`);
  /** nights[iso] = { orders, items, time, payments }: the rows Toast exports for that business day. */
  const nights = new Map();
  const truth = { days: new Map() }; // iso → { net (cents), pay (cents), orders, guests }
  let orderNo = 5000, sel = 0, punch = 0;
  for (let i = 0; i < weeks * 7; i++) {
    const day = t0 + i * DAY;
    const d = iso(day);
    if (CLOSED.has(d)) continue;
    const dow = new Date(day).getUTCDay();
    const late = dow === 5 || dow === 6; // Friday and Saturday run past midnight
    const rows = { orders: [], items: [], time: [], payments: [], kitchen: [] };
    const t = { net: 0, pay: 0, orders: 0, guests: 0 };
    // Clock-ins. Closers on late nights clock out at 2 am, the business day before.
    const crew = [
      ...SERVERS.map((emp) => ({ emp, job: 'Server', wage: 16.5, in: day + 16.5 * HOUR, out: day + (late ? 26 : 22.5) * HOUR })),
      { emp: 'Eli M.', job: 'Line Cook', wage: 24, in: day + 15 * HOUR, out: day + (late ? 25.5 : 23) * HOUR },
      { emp: 'Gus T.', job: 'Bartender', wage: 18, in: day + 17 * HOUR, out: day + (late ? 26 : 23) * HOUR },
    ];
    for (const c of crew) {
      const wall = (c.out - c.in) / HOUR;
      const hours = d === DST_NIGHT && c.out > day + 26 * HOUR - 1 ? wall + 1 : wall; // the hour that happens twice is paid
      const pay = Math.round(hours * c.wage * 100) / 100;
      t.pay += cents(pay);
      rows.time.push({
        Location: 'Messy Kitchen', 'Location Code': 'MK', Id: ++punch, GUID: `te-${punch}`, 'Employee Id': c.emp, 'Employee GUID': c.emp, 'Employee External Id': '', Employee: c.emp, 'Job Id': c.job, 'Job GUID': c.job, 'Job Code': '', 'Job Title': c.job,
        'In Date': toastDate(c.in), 'Out Date': toastDate(c.out), 'Total Hours': hours.toFixed(2), 'Unpaid Break Time': '0', 'Paid Break Time': '0', 'Payable Hours': hours.toFixed(2),
        'Cash Tips Declared': '0', 'Non Cash Tips': '0', 'Total Gratuity': '0', 'Total Tips': '0', 'Tips Withheld': '0', Wage: $(c.wage), 'Regular Hours': hours.toFixed(2), 'Overtime Hours': '0.00',
        'Regular Pay': $(pay), 'Overtime Pay': $(0), 'Total Pay': $(pay),
      });
    }
    // Orders: 5 pm to 10 pm, and on late nights on to 1:30 am.
    const lastHour = late ? 25 : 22;
    for (let h = 17; h <= lastHour; h++) {
      const parties = h >= 24 ? 2 : 3 + Math.floor(rand() * 4);
      for (let p = 0; p < parties; p++) {
        const opened = day + h * HOUR + Math.floor(rand() * (h === 25 ? 30 : 55)) * MIN;
        const guests = 1 + Math.floor(rand() * 4);
        const server = SERVERS[Math.floor(rand() * SERVERS.length)];
        const id = `mk-${++orderNo}`;
        let amount = 0;
        for (let g = 0; g < guests; g++) {
          const dish = DISHES[Math.floor(rand() * DISHES.length)];
          amount += dish.price;
          rows.items.push({
            Location: 'Messy Kitchen', 'Order Id': id, 'Order #': orderNo, 'Sent Date': stamp24(opened + 3 * MIN), 'Order Date': stamp24(opened), 'Check Id': `c-${orderNo}`, Server: server, Table: `T${1 + (orderNo % 12)}`, 'Dining Area': 'Main', Service: 'Dinner', 'Dining Option': 'Dine In',
            'Item Selection Id': `s-${++sel}`, 'Item Id': dish.name, 'Master Id': dish.name, SKU: '', 'Menu Item': dish.name, 'Menu Subgroup(s)': '', 'Menu Group': dish.cat, Menu: 'Dinner', 'Sales Category': dish.cat,
            'Gross Price': $(dish.price), Discnt: $(0), 'Net Price': $(dish.price), Qty: '1', Tax: $(dish.price * 0.09), 'Void?': 'false', Deferred: 'false', 'Tax Exempt': 'false', 'Tax Inclusion Option': '', 'Dining Option Tax': '', 'Tab Name': '',
          });
        }
        // One ticket per check (the Grill), timed in words; ID names the check, so a second station would share it.
        const tMin = 8 + Math.floor(rand() * 12), tSec = Math.floor(rand() * 60);
        rows.kitchen.push({ Location: 'Messy Kitchen', ID: `chk-${orderNo}`, Server: server, 'Check #': orderNo, Table: `T${1 + (orderNo % 12)}`, 'Check Opened': toastDate(opened), Station: 'Grill', 'Expediter Level': '1', 'Fired Date': toastDate(opened + 4 * MIN), 'Fulfilled Date': toastDate(opened + (4 + tMin) * MIN), 'Fulfillment Time': spelled(tMin, tSec), 'Fulfilled By': 'Expo' });
        rows.kitchen.push({ Location: 'Messy Kitchen', ID: `chk-${orderNo}`, Server: server, 'Check #': orderNo, Table: `T${1 + (orderNo % 12)}`, 'Check Opened': toastDate(opened), Station: 'Bar', 'Expediter Level': '1', 'Fired Date': toastDate(opened + 4 * MIN), 'Fulfilled Date': toastDate(opened + 7 * MIN), 'Fulfillment Time': spelled(3, 0), 'Fulfilled By': 'Expo' });
        t.tickets = (t.tickets || 0) + 2; t.grillMin = (t.grillMin || 0) + tMin + tSec / 60;
        t.net += cents(amount); t.orders += 1; t.guests += guests;
        const dur = 55 + Math.floor(rand() * 30);
        rows.orders.push({
          Location: 'Messy Kitchen', 'Order Id': id, 'Order #': orderNo, Checks: 1, Opened: stamp24(opened), '# of Guests': guests, 'Tab Names': '', Server: server, Table: `T${1 + (orderNo % 12)}`,
          'Revenue Center': 'Dining Room', 'Dining Area': 'Main', Service: 'Dinner', 'Dining Options': 'Dine In', 'Discount Amount': $(0), Amount: $(amount), Tax: $(amount * 0.09),
          Tip: $(amount * 0.18), Gratuity: $(0), Total: $(amount * 1.27), Voided: 'false', Paid: stamp24(opened + dur * MIN), Closed: stamp24(opened + (dur + 2) * MIN), 'Duration (Opened to Paid)': `${Math.floor(dur / 60)}:${String(dur % 60).padStart(2, '0')}:00`, 'Order Source': 'In store',
        });
        rows.payments.push({ Location: 'Messy Kitchen', 'Payment Id': `p-${orderNo}`, 'Order Id': id, 'Order #': orderNo, 'Paid Date': stamp24(opened + dur * MIN), 'Order Date': stamp24(opened), 'Dining Option': 'Dine In', Amount: $(amount), 'Refund Amount': '', 'Refund Date': '' });
      }
    }
    nights.set(d, rows);
    truth.days.set(d, t);
  }

  /* The correction: the night is re-exported with one check's amount lowered by $10 (a comp a manager added
     after close), one dish voided, and the bartender's clock-out an hour earlier. Truth is the corrected night. */
  const fixed = structuredClone(nights.get(CORRECTED_NIGHT));
  const t = truth.days.get(CORRECTED_NIGHT);
  const o = fixed.orders[0];
  const before = Number(o.Amount);
  o.Amount = $(before - 10); o['Discount Amount'] = $(10);
  t.net -= 1000;
  const v = fixed.items.find((x) => x['Order Id'] !== o['Order Id']);
  v['Void?'] = 'true'; v['Net Price'] = $(0);
  const vo = fixed.orders.find((x) => x['Order Id'] === v['Order Id']);
  const gross = Number(v['Gross Price']);
  vo.Amount = $(Number(vo.Amount) - gross);
  t.net -= cents(gross);
  const bar = fixed.time.find((x) => x['Job Title'] === 'Bartender');
  const oldPay = Number(bar['Total Pay']);
  const hrs = Number(bar['Payable Hours']) - 1;
  const newPay = Math.round(hrs * 18 * 100) / 100;
  bar['Out Date'] = toastDate(parseToastDate(bar['Out Date']) - HOUR);
  Object.assign(bar, { 'Total Hours': hrs.toFixed(2), 'Payable Hours': hrs.toFixed(2), 'Regular Hours': hrs.toFixed(2), 'Regular Pay': $(newPay), 'Total Pay': $(newPay) });
  t.pay += cents(newPay) - cents(oldPay);

  const csv = (rows) => toCSV(Object.keys(rows[0]), rows);
  const filesOf = (list, tag) => {
    const join = (k) => list.flatMap((n) => n[k]);
    return [
      { name: `${tag}/ItemSelectionDetails.csv`, text: csv(join('items')) },
      { name: `${tag}/OrderDetails.csv`, text: csv(join('orders')) },
      { name: `${tag}/TimeEntries.csv`, text: csv(join('time')) },
      { name: `${tag}/PaymentDetails.csv`, text: csv(join('payments')) },
      { name: `${tag}/KitchenTimings.csv`, text: csv(join('kitchen')) },
    ];
  };
  const all = [...nights.keys()].sort();
  const original = (d) => nights.get(d);
  const lastWeek = all.slice(-14, -7);
  /**
   * How the restaurant actually uploaded it, in order:
   *  1. everything but the late night, with the corrected night as first exported
   *  2. last week again (overlap), still the uncorrected night
   *  3. the late night, on its own
   *  4. the corrected night, re-exported
   */
  const uploads = [
    ...filesOf(all.filter((d) => d !== LATE_NIGHT).map(original), 'bulk'),
    ...filesOf(lastWeek.filter((d) => d !== LATE_NIGHT).map(original), 'overlap'),
    ...filesOf([original(LATE_NIGHT)], `late-${LATE_NIGHT}`),
    ...filesOf([fixed], `corrected-${CORRECTED_NIGHT}`),
  ];
  /** Every night exactly once, as finally corrected: what a clean export of the same weeks would be. */
  const clean = filesOf(all.map((d) => (d === CORRECTED_NIGHT ? fixed : original(d))), 'clean');
  /** Without the late night and the correction: what the room had before they arrived. */
  const early = filesOf(all.filter((d) => d !== LATE_NIGHT).map(original), 'early');

  /** Truth by week, Monday to Sunday business days, counting back from the last business day (week 0 = latest). */
  const endIso = all.at(-1);
  const end = Date.parse(`${endIso}T00:00:00Z`);
  const weeksTruth = new Map();
  for (const [d, x] of truth.days) {
    const ago = Math.floor((end - Date.parse(`${d}T00:00:00Z`)) / (7 * DAY));
    const w = weeksTruth.get(ago) || { ago, net: 0, pay: 0, orders: 0, guests: 0, days: 0 };
    w.net += x.net; w.pay += x.pay; w.orders += x.orders; w.guests += x.guests; w.days += 1;
    weeksTruth.set(ago, w);
  }
  truth.weeks = [...weeksTruth.values()].sort((a, b) => b.ago - a.ago);
  truth.end = endIso;
  return { uploads, clean, early, truth, nights: all };
}

/**
 * The same weeks' schedule as 7shifts exports it (Schedule → Export → CSV):
 * one row per shift with the location's local date and times. Closers past
 * midnight show an end time earlier than the start, as 7shifts writes them.
 * Clock-ins and payroll hours come from Toast's time entries.
 * Two shapes: a shift export with Start Time and End Time, and (report: true)
 * the Scheduled Hours & Wages report, whose items kb.7shifts.com lists as
 * Employee ID, Employee Name, Date, Shift Time, Location, Role and Wage. The
 * exact header spelling is unconfirmed until a real export is in hand; the
 * aliases in lib/data/ingest.js SCHEMAS.shifts read both.
 */
export function sevenShiftsSchedule(m, { from, to, report = false }) {
  const rows = [];
  const clock = (ms) => {
    const d = new Date(ms);
    let h = d.getUTCHours();
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${String(d.getUTCMinutes()).padStart(2, '0')} ${ap}`;
  };
  for (const d of m.nights) {
    if (d < from || d > to) continue;
    const day = Date.parse(`${d}T00:00:00Z`);
    const late = [5, 6].includes(new Date(day).getUTCDay());
    for (const [emp, role, start, end, wage] of [
      ...SERVERS.map((s) => [s, 'Server', 16.5, late ? 26 : 22.5, 16.5]),
      ['Eli M.', 'Line Cook', 15, late ? 25.5 : 23, 24],
      ['Gus T.', 'Bartender', 17, late ? 26 : 23, 18],
    ]) {
      // report: the Scheduled Hours & Wages report's shape (kb.7shifts.com), the whole shift in one "Shift Time" cell.
      rows.push(report
        ? { 'Employee ID': emp.replace(/\W/g, ''), 'Employee Name': emp, Date: d, 'Shift Time': `${clock(day + start * HOUR)} - ${clock(day + end * HOUR)}`, Location: 'Messy Kitchen', Role: role, Wage: wage.toFixed(2) }
        : { Date: d, Employee: emp, Role: role, Department: role === 'Line Cook' ? 'BOH' : 'FOH', Location: 'Messy Kitchen', 'Start Time': clock(day + start * HOUR), 'End Time': clock(day + end * HOUR), 'Hourly Wage': wage.toFixed(2) });
    }
  }
  return toCSV(Object.keys(rows[0]), rows);
}
