/**
 * The sample restaurant group, as one deterministic dataset.
 *
 * Rosewood Restaurant Group: three rooms (Oakland, Berkeley, Walnut Creek),
 * a 40-dish catalog, 8 vendors and 30 invoice lines, a named staff list per
 * room, 52 weeks of weekly history, channel splits, usage counts, ticket
 * times, plan candidates and verification packets.
 *
 * Rules this file keeps:
 *  - Oakland's original figures are anchors, not outputs: its 15 original
 *    dishes, 7 original invoice lines, 6 named front-of-house people and the
 *    base week of Oct 19 (net $41,620, food $12,130, hourly labour $10,550,
 *    times VOLUME below) are exactly as before. New rows are added around them, and a balancing
 *    "sides and add-ons" line per room closes menu sales and food cost to the
 *    room's week, so every total is the sum of its rows.
 *  - Generated rows use a seeded PRNG, so the dataset is identical on every
 *    build and in every test.
 *  - Nothing here is real. Names, prices and quantities are invented.
 *
 * Pure JS (no React): route files, tests and the browser all import it.
 */
import { blendedRate, isServerRole } from './pay-rules.js';
import { measuredServiceRate } from './levers.js';
import { mealOf, servicePlan } from './page/service.js';

/* ------------------------------------------------------------------ PRNG */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(rand) {
  const u = Math.max(rand(), 1e-9), v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const r2 = (n) => Math.round(n * 100) / 100;
const r1 = (n) => Math.round(n * 10) / 10;

/* ------------------------------------------------------------------ volume
   How busy the sample is. The hand-written figures in this file describe a
   base room (Oakland's base: 84 seats, 1,412 covers and $41,620 a week).
   VOLUME scales everything that counts: seats, covers, sales, plates, cases
   bought, people on the team, people on the floor each hour, hours and the
   dollars a test measured. It leaves every price, pay rate, share, minute and
   per-person figure as written, so food and labor stay the same share of
   sales and every figure is bigger only because the restaurant is busier.
   At 3 each room is a busy 200-to-250-seat restaurant (Oakland: about
   $125,000 a week, $6.5M a year). Nothing on a screen is ever multiplied. */
export const VOLUME = 3;
const vol = (n) => n * VOLUME;

/* ------------------------------------------------------------------ calendar */
export const NOW = { label: 'Tuesday, October 27, 2026', week: 'Week of Oct 19 – 25', time: '7:15 pm', iso: '2026-10-27' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 52 week-start Mondays, Oct 27 2025 → Oct 19 2026. */
export const HISTORY_WEEKS = Array.from({ length: 52 }, (_, i) => {
  const d = new Date(Date.UTC(2025, 9, 27 + i * 7));
  return { i, iso: d.toISOString().slice(0, 10), label: `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`, month: d.getUTCMonth(), year: d.getUTCFullYear() };
});
/** The savings ledger runs from the first accrual. */
export const LEDGER_WEEKS = HISTORY_WEEKS.slice(34).map((w) => w.label); // Jun 22 → Oct 19 (18 weeks)

const MONTH_FACTOR = [0.9, 0.93, 0.97, 1.0, 1.02, 1.04, 1.05, 1.04, 1.0, 1.0, 0.98, 1.08];
const EVENT_FACTOR = { '2025-11-24': 0.86, '2025-12-22': 1.16, '2025-12-29': 1.05, '2026-02-09': 1.08, '2026-05-04': 1.09, '2026-07-06': 0.95 };
const seasonality = (w) => MONTH_FACTOR[w.month] * (EVENT_FACTOR[w.iso] || 1);

/* ------------------------------------------------------------------ rooms */
export const LOCS = [
  { id: 'oakland', name: 'Rosewood Oakland', short: 'Oakland', seats: vol(84), addr: '4801 Telegraph Ave', city: 'Oakland', state: 'CA', gm: 'Marcus Rivera' },
  { id: 'berkeley', name: 'Rosewood Berkeley', short: 'Berkeley', seats: vol(64), addr: '2120 Shattuck Ave', city: 'Berkeley', state: 'CA', gm: 'Devon Clarke' },
  { id: 'walnut', name: 'Rosewood Walnut Creek', short: 'Walnut Creek', seats: vol(72), addr: '1380 N Main St', city: 'Walnut Creek', state: 'CA', gm: 'Priya Shah' },
  { id: 'all', name: 'All three rooms', short: 'All rooms', seats: vol(220), addr: 'Rosewood Restaurant Group' },
];
export const ROOM_IDS = ['oakland', 'berkeley', 'walnut'];

/* Each room's week of Oct 19, the anchor every series and total closes to.
   earned = net − food − hourly labour; margin per cover = earned ÷ covers. */
const ANCHOR_BASE = {
  oakland: { net: 41620, food: 12130, labour: 10550, covers: 1412, growth: 0.03, foodRate: 0.291, labourRate: 0.253, matchedEarned: 18530 },
  berkeley: { net: 33180, food: 9713, labour: 9257, covers: 1176, growth: -0.02, foodRate: 0.293, labourRate: 0.279, matchedEarned: 14470 },
  walnut: { net: 37350, food: 11469, labour: 9001, covers: 1213, growth: 0.05, foodRate: 0.307, labourRate: 0.241, matchedEarned: 16340 },
};
const ANCHOR = Object.fromEntries(Object.entries(ANCHOR_BASE).map(([id, a]) => [id, { ...a, net: vol(a.net), food: vol(a.food), labour: vol(a.labour), covers: vol(a.covers), matchedEarned: vol(a.matchedEarned) }]));
/** Week indexes compared with this week: early Nov last year and late Sep–early Oct this year. */
export const MATCHED_WEEKS = [0, 1, 2, 47, 48, 49];

/* ------------------------------------------------------------------ vendors and SKUs */
export const VENDORS = [
  { name: 'Bay Fish Co.', cat: 'Seafood', terms: 'Net 14', rep: 'Lena Ortiz' },
  { name: 'Hollis Meats', cat: 'Proteins', terms: 'Net 21', rep: 'Sam Hollis' },
  { name: 'Valley Greens', cat: 'Produce and butter', terms: 'Net 14', rep: 'Ari Patel' },
  { name: 'Bayline Dairy', cat: 'Dairy and eggs', terms: 'Net 14', rep: 'June Park' },
  { name: 'Coast Dry Goods', cat: 'Dry goods and bakery', terms: 'Net 30', rep: 'Marco Bellini' },
  { name: 'Golden Gate Beverage', cat: 'Wine and spirits', terms: 'Net 30', rep: 'Tess Wong' },
  { name: 'Fog Line Brewing', cat: 'Beer', terms: 'COD', rep: 'Rob Diaz' },
  { name: 'Pacific Paper & Supply', cat: 'Packaging and disposables', terms: 'Net 30', rep: 'Kim Lee' },
];

/* Group contract prices: p0 = the 28 days before, p1 = the last 28 days.
   q = Oakland's last-28-day quantity; the other rooms scale from it. The
   first seven rows are Oakland's original invoice lines, unchanged. */
const SKUS = [
  { item: 'Salmon fillet', unit: 'lb', vendor: 'Bay Fish Co.', p0: 11.4, p1: 13.65, q0: 410, q1: 388 },
  { item: 'Romaine hearts', unit: 'case', vendor: 'Valley Greens', p0: 38.0, p1: 49.29, q0: 26, q1: 24 },
  { item: 'Ribeye, choice', unit: 'lb', vendor: 'Hollis Meats', p0: 14.2, p1: 14.64, q0: 300, q1: 289 },
  { item: 'Butter, unsalted', unit: 'lb', vendor: 'Valley Greens', p0: 4.1, p1: 4.35, q0: 220, q1: 230 },
  { item: 'Arborio rice', unit: 'lb', vendor: 'Coast Dry Goods', p0: 2.6, p1: 2.6, q0: 90, q1: 84 },
  { item: 'Heirloom tomatoes', unit: 'lb', vendor: 'Valley Greens', p0: 3.8, p1: 3.55, q0: 160, q1: 170 },
  { item: 'Chicken, whole', unit: 'lb', vendor: 'Hollis Meats', p0: 3.15, p1: 3.15, q0: 640, q1: 660 },
  { item: 'Shrimp, 16/20', unit: 'lb', vendor: 'Bay Fish Co.', p0: 9.8, p1: 10.4, q0: 72, q1: 75 },
  { item: 'Cod fillet', unit: 'lb', vendor: 'Bay Fish Co.', p0: 8.9, p1: 9.6, q0: 118, q1: 112 },
  { item: 'Ground chuck', unit: 'lb', vendor: 'Hollis Meats', p0: 4.6, p1: 4.6, q0: 320, q1: 334 },
  { item: 'Pancetta', unit: 'lb', vendor: 'Hollis Meats', p0: 9.2, p1: 9.45, q0: 48, q1: 50 },
  { item: 'Short rib, bone-in', unit: 'lb', vendor: 'Hollis Meats', p0: 7.8, p1: 8.4, q0: 104, q1: 98 },
  { item: 'Pork chop, frenched', unit: 'lb', vendor: 'Hollis Meats', p0: 6.1, p1: 6.1, q0: 58, q1: 60 },
  { item: 'Turkey breast', unit: 'lb', vendor: 'Hollis Meats', p0: 5.4, p1: 5.4, q0: 30, q1: 28 },
  { item: 'Eggs, large', unit: 'case', vendor: 'Bayline Dairy', p0: 52.0, p1: 47.5, q0: 9, q1: 9 },
  { item: 'Parmigiano', unit: 'lb', vendor: 'Bayline Dairy', p0: 16.8, p1: 17.3, q0: 34, q1: 35 },
  { item: 'Mozzarella, fresh', unit: 'lb', vendor: 'Bayline Dairy', p0: 6.9, p1: 6.9, q0: 118, q1: 122 },
  { item: 'Heavy cream', unit: 'gal', vendor: 'Bayline Dairy', p0: 14.2, p1: 14.9, q0: 26, q1: 26 },
  { item: 'Mixed mushrooms', unit: 'lb', vendor: 'Valley Greens', p0: 7.4, p1: 7.1, q0: 62, q1: 64 },
  { item: 'Lemons', unit: 'case', vendor: 'Valley Greens', p0: 42.0, p1: 44.0, q0: 6, q1: 6 },
  { item: 'Avocados', unit: 'case', vendor: 'Valley Greens', p0: 58.0, p1: 66.0, q0: 5, q1: 5 },
  { item: 'Yukon potatoes', unit: 'sack', vendor: 'Valley Greens', p0: 31.0, p1: 31.0, q0: 14, q1: 15 },
  { item: 'Flour, 00', unit: 'bag', vendor: 'Coast Dry Goods', p0: 38.0, p1: 38.0, q0: 12, q1: 12 },
  { item: 'Spaghetti, bronze-cut', unit: 'case', vendor: 'Coast Dry Goods', p0: 34.0, p1: 35.0, q0: 9, q1: 9 },
  { item: 'Olive oil, EVOO', unit: 'tin', vendor: 'Coast Dry Goods', p0: 41.0, p1: 44.5, q0: 10, q1: 10 },
  { item: 'Burger buns', unit: 'dozen', vendor: 'Coast Dry Goods', p0: 7.2, p1: 7.2, q0: 66, q1: 69 },
  { item: 'House red, bottle', unit: 'case', vendor: 'Golden Gate Beverage', p0: 112.0, p1: 112.0, q0: 30, q1: 31 },
  { item: 'Bourbon, 1L', unit: 'bottle', vendor: 'Golden Gate Beverage', p0: 37.0, p1: 38.5, q0: 34, q1: 35 },
  { item: 'IPA, half barrel', unit: 'keg', vendor: 'Fog Line Brewing', p0: 189.0, p1: 189.0, q0: 9, q1: 9 },
  { item: 'To-go containers', unit: 'case', vendor: 'Pacific Paper & Supply', p0: 64.0, p1: 69.0, q0: 11, q1: 12 },
];
/* Deliveries checked in at the door (Oakland): each invoice line as billed,
   what arrived, and the invoice's unit price. lib/data/receiving.js works out
   what is owed back. Three came in short; invoice 11870 was entered twice. */
const DELIVERIES = {
  oakland: [
    { date: '2026-10-16', invoice: '11870', vendor: 'Bayline Dairy', item: 'Heavy cream', unit: 'gal', billed: 6, received: 6, price: 14.9 },
    { date: '2026-10-16', invoice: '11870', vendor: 'Bayline Dairy', item: 'Mozzarella, fresh', unit: 'lb', billed: 30, received: 30, price: 6.9 },
    { date: '2026-10-19', invoice: 'CD-2207', vendor: 'Coast Dry Goods', item: 'Flour, 00', unit: 'bag', billed: 3, received: 3, price: 38 },
    { date: '2026-10-19', invoice: 'CD-2207', vendor: 'Coast Dry Goods', item: 'Olive oil, EVOO', unit: 'tin', billed: 3, received: 3, price: 44.5 },
    { date: '2026-10-20', invoice: '48213', vendor: 'Hollis Meats', item: 'Short rib, bone-in', unit: 'lb', billed: 40, received: 36.4, price: 8.4 },
    { date: '2026-10-20', invoice: '48213', vendor: 'Hollis Meats', item: 'Ground chuck', unit: 'lb', billed: 80, received: 80, price: 4.6 },
    { date: '2026-10-20', invoice: '48213', vendor: 'Hollis Meats', item: 'Chicken, whole', unit: 'lb', billed: 160, received: 160, price: 3.15 },
    { date: '2026-10-21', invoice: 'GG-5520', vendor: 'Golden Gate Beverage', item: 'Bourbon, 1L', unit: 'bottle', billed: 12, received: 12, price: 38.5 },
    { date: '2026-10-21', invoice: 'GG-5520', vendor: 'Golden Gate Beverage', item: 'House red, bottle', unit: 'case', billed: 4, received: 4, price: 112 },
    { date: '2026-10-22', invoice: 'VG-7731', vendor: 'Valley Greens', item: 'Avocados', unit: 'case', billed: 2, received: 1, price: 66 },
    { date: '2026-10-22', invoice: 'VG-7731', vendor: 'Valley Greens', item: 'Lemons', unit: 'case', billed: 2, received: 2, price: 44 },
    { date: '2026-10-22', invoice: 'VG-7731', vendor: 'Valley Greens', item: 'Mixed mushrooms', unit: 'lb', billed: 16, received: 16, price: 7.1 },
    { date: '2026-10-23', invoice: '30981', vendor: 'Bay Fish Co.', item: 'Shrimp, 16/20', unit: 'lb', billed: 20, received: 20, price: 10.4 },
    { date: '2026-10-23', invoice: '30981', vendor: 'Bay Fish Co.', item: 'Cod fillet', unit: 'lb', billed: 28, received: 26.5, price: 9.6 },
    { date: '2026-10-23', invoice: '11870', vendor: 'Bayline Dairy', item: 'Heavy cream', unit: 'gal', billed: 6, received: 6, price: 14.9 },
    { date: '2026-10-23', invoice: '11870', vendor: 'Bayline Dairy', item: 'Mozzarella, fresh', unit: 'lb', billed: 30, received: 30, price: 6.9 },
  ],
};
/* Room purchase scale vs Oakland, and the SKUs a room doesn't buy. */
const ROOM_BUY = {
  oakland: { scale: 1, skip: ['Turkey breast', 'Eggs, large'], only7: false },
  berkeley: { scale: 0.79, skip: ['Turkey breast', 'Pork chop, frenched'] },
  walnut: { scale: 0.9, skip: [] },
};

/* ------------------------------------------------------------------ menu catalog
   price/cost are Oakland's; e = elasticity fitted from price history, se its
   standard error, null = not enough price changes to learn from. The first
   15 are Oakland's original menu, unchanged. */
const CATALOG = [
  { key: 'salmon', name: 'Grilled Salmon', cat: 'Food', price: 28, cost: 11.9, units: 142, e: -0.8, se: 0.3 },
  { key: 'ribeye', name: 'Ribeye Steak', cat: 'Food', price: 42, cost: 17.6, units: 64, e: -0.31, se: 0.14 },
  { key: 'chicken', name: 'Roast Half Chicken', cat: 'Food', price: 24, cost: 7.4, units: 118, e: -0.9, se: 0.3 },
  { key: 'carbonara', name: 'Pasta Carbonara', cat: 'Food', price: 21, cost: 5.1, units: 142, e: -0.85, se: 0.25 },
  { key: 'pizza', name: 'Margherita Pizza', cat: 'Food', price: 19, cost: 4.2, units: 166, e: -1.2, se: 0.3 },
  { key: 'caesar', name: 'Caesar Salad', cat: 'Food', price: 15, cost: 3.9, units: 120, e: -1.1, se: 0.35 },
  { key: 'burger', name: 'Rosewood Burger', cat: 'Food', price: 18, cost: 5.8, units: 188, e: -1.4, se: 0.3 },
  { key: 'tacos', name: 'Fish Tacos', cat: 'Food', price: 17, cost: 5.95, units: 96, e: -1.3, se: 0.4 },
  { key: 'risotto', name: 'Mushroom Risotto', cat: 'Food', price: 22, cost: 6.2, units: 58, e: -1.0, se: 0.5 },
  { key: 'soup', name: 'Heirloom Tomato Soup', cat: 'Food', price: 9, cost: 2.1, units: 44, e: null, se: null },
  { key: 'red', name: 'House Red (glass)', cat: 'Alcohol', price: 14, cost: 3.92, units: 210, e: -0.7, se: 0.2 },
  { key: 'oldf', name: 'Barrel Old Fashioned', cat: 'Alcohol', price: 15, cost: 3.0, units: 132, e: -0.6, se: 0.2 },
  { key: 'ipa', name: 'Fog Line IPA (draft)', cat: 'Alcohol', price: 9, cost: 2.25, units: 176, e: -0.8, se: 0.25 },
  { key: 'lemonade', name: 'Sparkling Lemonade', cat: 'Non-alc', price: 6, cost: 1.1, units: 70, e: -1.5, se: 0.6 },
  { key: 'torte', name: 'Chocolate Torte', cat: 'Dessert', price: 11, cost: 3.1, units: 62, e: -1.1, se: 0.4 },
  { key: 'calamari', name: 'Fried Calamari', cat: 'Food', price: 16, cost: 3.9, units: 32, e: -1.2, se: 0.4 },
  { key: 'burrata', name: 'Burrata & Stone Fruit', cat: 'Food', price: 17, cost: 4.6, units: 28, e: -0.9, se: 0.45 },
  { key: 'wings', name: 'Smoked Wings', cat: 'Food', price: 15, cost: 3.4, units: 36, e: -1.3, se: 0.35 },
  { key: 'fries', name: 'Truffle Fries', cat: 'Food', price: 9, cost: 1.4, units: 70, e: -0.6, se: 0.3 },
  { key: 'brussels', name: 'Crispy Brussels Sprouts', cat: 'Food', price: 11, cost: 2.1, units: 40, e: -1.0, se: 0.5 },
  { key: 'shrimp', name: 'Garlic Shrimp Linguine', cat: 'Food', price: 26, cost: 7.6, units: 30, e: -0.95, se: 0.35 },
  { key: 'shortrib', name: 'Braised Short Rib', cat: 'Food', price: 34, cost: 10.9, units: 24, e: -0.55, se: 0.3 },
  { key: 'porkchop', name: 'Grilled Pork Chop', cat: 'Food', price: 29, cost: 8.2, units: 18, e: null, se: null },
  { key: 'veggie', name: 'Roasted Vegetable Bowl', cat: 'Food', price: 19, cost: 4.0, units: 22, e: -1.1, se: 0.5 },
  { key: 'club', name: 'Turkey Club', cat: 'Food', price: 17, cost: 5.2, units: 12, e: -0.6, se: 0.3 },
  { key: 'kale', name: 'Kale & Quinoa Salad', cat: 'Food', price: 14, cost: 3.0, units: 18, e: -1.2, se: 0.6 },
  { key: 'flatbread', name: 'Mushroom Flatbread', cat: 'Food', price: 16, cost: 3.2, units: 24, e: -1.0, se: 0.4 },
  { key: 'kidsmac', name: 'Kids Mac & Cheese', cat: 'Food', price: 9, cost: 1.8, units: 16, e: null, se: null },
  { key: 'benedict', name: 'Crab Benedict', cat: 'Brunch', price: 24, cost: 8.1, units: 0, e: -0.5, se: 0.25 },
  { key: 'pancakes', name: 'Lemon Ricotta Pancakes', cat: 'Brunch', price: 16, cost: 3.4, units: 0, e: -0.8, se: 0.35 },
  { key: 'cheesecake', name: 'Basque Cheesecake', cat: 'Dessert', price: 11, cost: 2.3, units: 28, e: -1.0, se: 0.45 },
  { key: 'affogato', name: 'Affogato', cat: 'Dessert', price: 8, cost: 1.7, units: 18, e: -1.2, se: 0.6 },
  { key: 'white', name: 'House White (glass)', cat: 'Alcohol', price: 13, cost: 2.9, units: 70, e: -0.75, se: 0.25 },
  { key: 'spritz', name: 'Aperol Spritz', cat: 'Alcohol', price: 14, cost: 2.6, units: 38, e: -0.9, se: 0.35 },
  { key: 'margarita', name: 'Spicy Margarita', cat: 'Alcohol', price: 15, cost: 2.7, units: 42, e: -0.7, se: 0.3 },
  { key: 'martini', name: 'Gin Martini', cat: 'Alcohol', price: 16, cost: 2.8, units: 24, e: -0.5, se: 0.3 },
  { key: 'lager', name: 'Bay Lager (draft)', cat: 'Alcohol', price: 8, cost: 1.6, units: 54, e: -0.9, se: 0.3 },
  { key: 'zero', name: 'Zero-proof Spritz', cat: 'Non-alc', price: 10, cost: 1.8, units: 16, e: null, se: null },
  { key: 'coffee', name: 'Coffee & Espresso', cat: 'Non-alc', price: 5, cost: 0.7, units: 70, e: -0.4, se: 0.3 },
  { key: 'sides', name: 'Sides & add-ons', cat: 'Food', price: 6, cost: 2, units: 160, e: null, se: null, balancing: true },
];
const ORIGINAL_15 = CATALOG.slice(0, 15).map((m) => m.key);

/* Per-room menu adjustments vs Oakland: price delta, unit multiplier by
   category, and dish-level overrides. Berkeley prices a dollar lower on
   mains and sells more burgers and delivery-friendly dishes; Walnut Creek
   runs weekend brunch and sells more cocktails. */
const ROOM_MENU = {
  berkeley: {
    priceDelta: { Food: -1, Alcohol: -1, Brunch: 0 }, unitMult: { Food: 0.82, Alcohol: 0.7, 'Non-alc': 0.95, Dessert: 0.8, Brunch: 0 },
    over: { burger: { units: 196 }, chicken: { units: 124 }, salmon: { price: 27, units: 96 }, ribeye: { price: 40, units: 34, e: -0.35, se: 0.16 }, risotto: { units: 38 }, porkchop: { units: 0 }, club: { units: 0 }, kale: { units: 30 }, veggie: { units: 34 } },
    sidesUnits: 150, costMult: 0.965, // smaller portions on the bowls and salads
  },
  walnut: {
    priceDelta: { Food: 0, Alcohol: 1, Brunch: 0 }, unitMult: { Food: 0.9, Alcohol: 1.05, 'Non-alc': 1.0, Dessert: 1.0, Brunch: 1 },
    over: { benedict: { units: 58 }, pancakes: { units: 64 }, club: { units: 46, e: -0.6, se: 0.25 }, spritz: { units: 66 }, margarita: { units: 70 }, oldf: { units: 150 }, tacos: { units: 70 }, coffee: { units: 120 } },
    sidesUnits: 170, costMult: 1.085, // premium proteins and a delivery surcharge from two vendors
  },
};

/* Recipe quantities per plate, in the SKU's count unit. Used for
   theoretical usage = Σ plates × qty. */
export const RECIPES = {
  salmon: [['Salmon fillet', 0.5], ['Butter, unsalted', 0.06]],
  ribeye: [['Ribeye, choice', 1.0], ['Butter, unsalted', 0.06]],
  chicken: [['Chicken, whole', 1.4]],
  carbonara: [['Pancetta', 0.08], ['Spaghetti, bronze-cut', 0.016], ['Parmigiano', 0.05]],
  pizza: [['Mozzarella, fresh', 0.22], ['Flour, 00', 0.006]],
  caesar: [['Romaine hearts', 0.04375], ['Parmigiano', 0.03]],
  burger: [['Ground chuck', 0.4], ['Burger buns', 0.0833]],
  tacos: [['Cod fillet', 0.28], ['Avocados', 0.01]],
  risotto: [['Arborio rice', 0.3], ['Mixed mushrooms', 0.25]],
  shrimp: [['Shrimp, 16/20', 0.5]],
  shortrib: [['Short rib, bone-in', 1.0]],
  porkchop: [['Pork chop, frenched', 0.75]],
  club: [['Turkey breast', 0.3]],
  flatbread: [['Mixed mushrooms', 0.15], ['Mozzarella, fresh', 0.12]],
  benedict: [['Eggs, large', 0.0111]],
  red: [['House red (oz)', 6]],
  oldf: [['Bourbon (oz)', 2]],
};

/* ------------------------------------------------------------------ staff
   Oakland's six named front-of-house people are the originals. Everyone else
   is generated. sales/postVoid/comps/disc are last-28-day totals; hours are
   this week; rate is the loaded hourly rate. */
const FIRST = ['Ana', 'Luis', 'Marisol', 'Theo', 'Priya', 'Dani', 'Noah', 'Iris', 'Caleb', 'Mei', 'Jonah', 'Rosa', 'Eli', 'Grace', 'Omar', 'Lucia', 'Ben', 'Hana', 'Felix', 'Tara', 'Quinn', 'Ivy', 'Hugo', 'Nia', 'Rafa', 'Sol', 'Wren', 'Zoe', 'Kai', 'Lena', 'Milo', 'Ada', 'Cruz', 'Bea', 'Leo', 'Maya', 'Ezra', 'Nora', 'Arlo', 'June'];
const LAST_I = 'ABCDEFGHJKLMNPRSTVWY';
const ORIGINAL_FOH = [
  { name: 'Tomás R.', role: 'Server', sales: 24100, postVoid: 140, comps: 210, disc: 310 },
  { name: 'Jess M.', role: 'Server', sales: 22400, postVoid: 120, comps: 180, disc: 290 },
  { name: 'Kayla P.', role: 'Server', sales: 21300, postVoid: 610, comps: 240, disc: 280 },
  { name: 'Sam O.', role: 'Server', sales: 19800, postVoid: 95, comps: 160, disc: 260 },
  { name: 'Rina D.', role: 'Bartender', sales: 26900, postVoid: 70, comps: 520, disc: 190 },
  { name: 'Owen L.', role: 'Bartender', sales: 18200, postVoid: 60, comps: 330, disc: 150 },
];
/* Oakland's "everyone else (11)" totals from the original controls screen. */
const OAK_REST = { n: 11, sales: 33780, postVoid: 180, comps: 400, disc: 620 };

const STAFF_PLAN = {
  oakland: { servers: 7, bartenders: 2, hosts: 3, bussers: 3, boh: [['Chef de cuisine', 1], ['Sous chef', 1], ['Line cook', 5], ['Prep cook', 2], ['Dishwasher', 3]] },
  berkeley: { servers: 7, bartenders: 2, hosts: 2, bussers: 2, boh: [['Chef de cuisine', 1], ['Sous chef', 1], ['Line cook', 4], ['Prep cook', 2], ['Dishwasher', 2]] },
  walnut: { servers: 8, bartenders: 3, hosts: 2, bussers: 2, boh: [['Chef de cuisine', 1], ['Sous chef', 1], ['Line cook', 5], ['Prep cook', 1], ['Dishwasher', 2]] },
};
/* Servers, bartenders and bussers are paid the San Francisco-Oakland median for their job (BLS OEWS, May 2025):
   California has no tip credit, so no role may sit below the state minimum ($16.90 in 2026). */
const RATE = { Server: 18.69, Bartender: 19.07, Host: 17.5, Busser: 18.9, 'Chef de cuisine': 34, 'Sous chef': 27, 'Line cook': 22, 'Prep cook': 20, Dishwasher: 18.5 };
/* A room in a city with its own higher minimum pays at least that: Berkeley $19.61 from July 1, 2026
   (berkeleyca.gov, Workforce Standards). Oakland ($17.34) and Walnut Creek (state $16.90) are already cleared. */
const PAY_FLOOR = { berkeley: 19.61 };
/* Oakland's Tuesday dinner test: one server fewer (at the base size) for the six-hour dinner. */
const TUE_TEST_SAVES = { role: 'Server', people: 1, hours: 6 };
const HOURS = { Server: 26, Bartender: 30, Host: 20, Busser: 22, 'Chef de cuisine': 48, 'Sous chef': 46, 'Line cook': 36, 'Prep cook': 34, Dishwasher: 30 };

/* ------------------------------------------------------------------ build */
function buildMenu(roomId) {
  const base = CATALOG.map((m) => ({ ...m, units: vol(m.units) }));
  if (roomId === 'oakland') return base.filter((m) => m.units > 0 || m.balancing);
  const cfg = ROOM_MENU[roomId];
  return base
    .map((m) => {
      if (m.balancing) return { ...m, units: vol(cfg.sidesUnits) };
      const o = cfg.over[m.key] || {};
      const price = o.price ?? m.price + (cfg.priceDelta[m.cat] || 0);
      const units = o.units != null ? vol(o.units) : Math.round(m.units * (cfg.unitMult[m.cat] ?? 1));
      return { ...m, price, units, cost: r2(m.cost * (cfg.costMult || 1)), e: o.e ?? m.e, se: o.se ?? m.se };
    })
    .filter((m) => m.units > 0 || m.balancing);
}

function buildInvoices(roomId, rand) {
  const cfg = ROOM_BUY[roomId];
  return SKUS.filter((s) => !cfg.skip.includes(s.item)).map((s, i) => {
    if (roomId === 'oakland') return { ...s, q0: vol(s.q0), q1: vol(s.q1) };
    const jit = () => 1 + gauss(rand) * 0.04;
    const scale = VOLUME * cfg.scale * (s.item === 'Eggs, large' || s.item === 'Turkey breast' ? 1.6 : 1);
    const q0 = Math.max(1, Math.round(s.q0 * scale * jit()));
    const q1 = Math.max(1, Math.round(s.q1 * scale * jit()));
    return { ...s, q0, q1 };
  });
}

function nameGen(rand, used) {
  for (;;) {
    const n = `${FIRST[Math.floor(rand() * FIRST.length)]} ${LAST_I[Math.floor(rand() * LAST_I.length)]}.`;
    if (!used.has(n)) { used.add(n); return n; }
  }
}

/* Split `total` into n positive parts with mild variation. */
function split(total, n, rand, spread = 0.35) {
  const w = Array.from({ length: n }, () => 1 + (rand() - 0.5) * 2 * spread);
  const s = w.reduce((a, b) => a + b, 0);
  const parts = w.map((x) => Math.round((x / s) * total));
  parts[n - 1] += total - parts.reduce((a, b) => a + b, 0);
  return parts;
}

/* The people VOLUME adds beyond the base team (kept out of the data itself). */
const ADDED = new WeakSet();

function buildStaff(roomId, rand, foh4wk, labourTarget, schedServerHours = 0) {
  const plan = STAFF_PLAN[roomId];
  const used = new Set(['Kayla P.', 'Jess M.', 'Tomás R.', 'Sam O.', 'Rina D.', 'Owen L.', 'Ana B.', 'Luis F.']);
  const staff = [];
  /* The base team takes 1/VOLUME of the room's front-of-house totals, so every
     named person keeps their own figures; the people VOLUME adds share the rest. */
  const baseFoh = foh4wk && { sales: Math.round(foh4wk.sales / VOLUME), postVoid: Math.round(foh4wk.postVoid / VOLUME), comps: Math.round(foh4wk.comps / VOLUME), disc: Math.round(foh4wk.disc / VOLUME) };
  if (roomId === 'oakland') {
    ORIGINAL_FOH.forEach((p) => staff.push({ ...p }));
    const sales = split(OAK_REST.sales, OAK_REST.n, rand, 0.3);
    const pv = split(OAK_REST.postVoid, OAK_REST.n, rand, 0.25);
    const co = split(OAK_REST.comps, OAK_REST.n, rand, 0.25);
    const di = split(OAK_REST.disc, OAK_REST.n, rand, 0.25);
    /* Part-timers: their small 28-day sales come from about a quarter of the usual hours. */
    for (let i = 0; i < OAK_REST.n; i++) staff.push({ name: nameGen(rand, used), role: i < 8 ? 'Server' : 'Bartender', sales: sales[i], postVoid: pv[i], comps: co[i], disc: di[i], partTime: 0.25 });
  } else {
    const n = plan.servers + plan.bartenders;
    const sales = split(baseFoh.sales, n, rand, 0.3);
    const pv = split(baseFoh.postVoid, n, rand, 0.25);
    const co = split(baseFoh.comps, n, rand, 0.25);
    const di = split(baseFoh.disc, n, rand, 0.25);
    for (let i = 0; i < n; i++) staff.push({ name: nameGen(rand, used), role: i < plan.servers ? 'Server' : 'Bartender', sales: sales[i], postVoid: pv[i], comps: co[i], disc: di[i] });
    if (roomId === 'walnut') {
      /* The bartender behind Walnut Creek's comp excursions: same person on 4 of 5. */
      const b = staff.find((s) => s.role === 'Bartender');
      b.name = 'Dani K.';
      const extra = 900;
      b.comps += extra;
      const others = staff.filter((s) => s !== b);
      const take = split(extra, others.length, rand, 0.1);
      others.forEach((s, i) => { s.comps = Math.max(10, s.comps - take[i]); });
    }
  }
  for (let i = 0; i < plan.hosts; i++) staff.push({ name: nameGen(rand, used), role: 'Host' });
  for (let i = 0; i < plan.bussers; i++) staff.push({ name: nameGen(rand, used), role: 'Busser' });
  plan.boh.forEach(([role, n]) => {
    for (let i = 0; i < n; i++) {
      let name = nameGen(rand, used);
      if (roomId === 'oakland' && role === 'Prep cook') name = i === 0 ? 'Ana B.' : 'Luis F.';
      staff.push({ name, role });
    }
  });
  /* Hours and rates, then scale hours so Σ hours × rate = the room's hourly labour exactly. */
  const hoursFor = (s, rnd) => {
    s.rate = Math.max(RATE[s.role], PAY_FLOOR[roomId] ?? 0);
    s.hours = r1(HOURS[s.role] * (1 + (rnd() - 0.5) * 0.3) * (s.partTime || 1));
    s.postVoid ??= 0; s.comps ??= 0; s.disc ??= 0; s.sales ??= 0;
  };
  staff.forEach((s) => hoursFor(s, rand));
  /* The rest of the team at VOLUME: (VOLUME − 1) more of every role, full time,
     from their own random stream so the base team and the rest of the room are
     drawn exactly as before. */
  if (VOLUME > 1) {
    const xrand = mulberry32(5150 + ROOM_IDS.indexOf(roomId) * 7919);
    const more = VOLUME - 1;
    const base = roomId === 'oakland'
      ? ['sales', 'postVoid', 'comps', 'disc'].reduce((o, k) => ({ ...o, [k]: ORIGINAL_FOH.reduce((t, p) => t + p[k], 0) + OAK_REST[k] }), {})
      : baseFoh;
    const roles = [...Array(more * plan.servers).fill('Server'), ...Array(more * plan.bartenders).fill('Bartender')];
    const total = (k) => (roomId === 'oakland' ? more * base[k] : foh4wk[k] - base[k]);
    const sales = split(total('sales'), roles.length, xrand, 0.3);
    const pv = split(total('postVoid'), roles.length, xrand, 0.25);
    const co = split(total('comps'), roles.length, xrand, 0.25);
    const di = split(total('disc'), roles.length, xrand, 0.25);
    const added = roles.map((role, i) => ({ name: nameGen(xrand, used), role, sales: sales[i], postVoid: pv[i], comps: co[i], disc: di[i] }));
    for (let i = 0; i < more * plan.hosts; i++) added.push({ name: nameGen(xrand, used), role: 'Host' });
    for (let i = 0; i < more * plan.bussers; i++) added.push({ name: nameGen(xrand, used), role: 'Busser' });
    /* One chef de cuisine runs any size of kitchen. */
    plan.boh.forEach(([role, n]) => { if (role === 'Chef de cuisine') return; for (let i = 0; i < more * n; i++) added.push({ name: nameGen(xrand, used), role }); });
    added.forEach((s) => { hoursFor(s, xrand); ADDED.add(s); staff.push(s); });
  }
  /* Servers are paid for the hours the schedule has them on (teardown P1-18: payroll hours come from the schedule);
     everyone else is scaled so Σ hours × rate is still the room's hourly labor exactly. */
  const servers = staff.filter((s) => s.role === 'Server');
  const serverHours = servers.reduce((a, s) => a + s.hours, 0);
  if (schedServerHours > 0 && serverHours > 0) {
    const ks = schedServerHours / serverHours;
    servers.forEach((s) => { s.hours = r2(s.hours * ks); });
  }
  const fixed = schedServerHours > 0 ? servers.reduce((a, s) => a + s.hours * s.rate, 0) : 0;
  const rest = schedServerHours > 0 ? staff.filter((s) => s.role !== 'Server') : staff;
  const cost = rest.reduce((a, s) => a + s.hours * s.rate, 0);
  const k = (labourTarget - fixed) / cost;
  rest.forEach((s) => { s.hours = r2(s.hours * k); });
  const drift = labourTarget - staff.reduce((a, s) => a + s.hours * s.rate, 0);
  const last = staff[staff.length - 1];
  last.hours = +(last.hours + drift / last.rate).toFixed(4);
  const rename = (role, name, projected) => {
    const p = staff.find((x) => x.role === role && !x.renamed);
    if (p) { p.name = name; p.renamed = true; if (projected) p.projected = projected; }
  };
  if (roomId === 'berkeley') rename('Server', 'Theo S.', 43);
  if (roomId === 'walnut') rename('Line cook', 'Iris N.', 44);
  if (roomId === 'oakland') {
    const ana = staff.find((s) => s.name === 'Ana B.');
    ana.projected = 44; // tracking to 44 hours this week, the overtime the plan prevents
  }
  return staff;
}

/** Scale the un-overridden dishes so the balancing line lands near a $6 side. */
function fitVolumes(menu, gross, over) {
  const sides = menu.find((m) => m.balancing);
  const fixed = menu.filter((m) => !m.balancing && over[m.key]);
  const free = menu.filter((m) => !m.balancing && !over[m.key]);
  const want = gross - sides.units * 6 - fixed.reduce((s, m) => s + m.price * m.units, 0);
  const k = want / free.reduce((s, m) => s + m.price * m.units, 0);
  free.forEach((m) => { m.units = Math.max(4, Math.round(m.units * k)); });
}

/** Close menu sales and food cost to the room's week with the balancing line. */
function balanceMenu(menu, gross, food) {
  const sides = menu.find((m) => m.balancing);
  const rest = menu.filter((m) => !m.balancing);
  const sales = rest.reduce((s, m) => s + m.price * m.units, 0);
  const cost = rest.reduce((s, m) => s + m.cost * m.units, 0);
  sides.price = (gross - sales) / sides.units;
  sides.cost = (food - cost) / sides.units;
  return menu;
}

/* Per-room room-level exceptions (4 weeks) for generated staff. */
const FOH_4WK = {
  berkeley: { postVoid: 740, comps: 1880, disc: 2240 },
  walnut: { postVoid: 690, comps: 3120, disc: 2310 },
};

function buildHistory(roomId, rand, a, menuNow, excNow) {
  const g = a.growth;
  const last = seasonality(HISTORY_WEEKS[51]);
  const rows = HISTORY_WEEKS.map((w) => {
    const trend = Math.pow(1 + g, (w.i - 51) / 52);
    const noise = w.i === 51 ? 1 : 1 + gauss(rand) * 0.03;
    const net = Math.round((a.net * seasonality(w)) / last * trend * noise);
    const covers = Math.round(a.covers * (net / a.net) * (1 + gauss(rand) * 0.015));
    /* Oakland's food rate steps up after Bay Fish Co.'s increase (week of Sep 14). */
    const fr = a.foodRate + (roomId === 'oakland' && w.i < 46 ? -0.006 : 0) + gauss(rand) * 0.006;
    const lr = a.labourRate + (roomId === 'berkeley' && w.i >= 36 ? 0.008 : 0) + gauss(rand) * 0.008;
    return { ...w, net, covers, food: Math.round(net * fr), labour: Math.round(net * lr) };
  });
  const lw = rows[51];
  lw.net = a.net; lw.covers = a.covers; lw.food = a.food; lw.labour = a.labour;
  rows.forEach((r) => { r.earned = r.net - r.food - r.labour; });
  /* Matched weeks average to the room's stated comparison figure. */
  const mean = MATCHED_WEEKS.reduce((s, i) => s + rows[i].earned, 0) / MATCHED_WEEKS.length;
  const d = a.matchedEarned - mean;
  MATCHED_WEEKS.forEach((i) => { rows[i].labour -= d; rows[i].earned += d; });
  /* Weighted margin per item: flat, then Berkeley slides over the last 13 weeks. */
  rows.forEach((r) => {
    const slide = roomId === 'berkeley' ? Math.max(0, 51 - r.i) <= 13 ? (0.73 * (51 - r.i)) / 13 : 0.73 : 0;
    r.wcm = r2(menuNow + slide + gauss(rand) * 0.08 * (r.i === 51 ? 0 : 1));
    /* Register exceptions as a share of sales: steady around this week's level. */
    r.excPct = r2(excNow * (1 + gauss(rand) * 0.045) * (roomId === 'walnut' && r.i >= 49 ? 1.04 : 1));
  });
  return rows;
}

/* ------------------------------------------------------------------ packaging
   The to-go supplies a restaurant buys, the standard spec of what goes in each
   to-go dish, and what every takeout and delivery order gets. The case prices
   are typical distributor prices, shown as Estimated everywhere until the
   restaurant's own invoice line or entry replaces them (lib/data/packaging.js).
   A spec is the standard process the line follows; the restaurant edits it. */
export const PACK_SUPPLIES = [
  { id: 'box-lg', name: 'Large to-go box', size: '9 in, hinged', per: 200, casePrice: 46, aliases: ['large to go box', 'large clamshell', '9x9 clamshell', '9 in clamshell', 'clamshell 9'] },
  { id: 'box-md', name: 'Medium to-go box', size: '6 in, burger or tacos', per: 250, casePrice: 40, aliases: ['medium to go box', 'medium clamshell', '6x6 clamshell', 'burger box'] },
  { id: 'box-sm', name: 'Small to-go box', size: 'side or dessert', per: 500, casePrice: 50, aliases: ['small to go box', 'small clamshell', 'side container', 'dessert box'] },
  { id: 'bowl', name: 'Bowl with lid', size: '32 oz', per: 300, casePrice: 78, aliases: ['32 oz bowl', 'bowl and lid', 'pasta bowl', 'salad bowl'] },
  { id: 'soup', name: 'Soup cup with lid', size: '16 oz', per: 500, casePrice: 65, aliases: ['16 oz soup cup', 'soup container', 'deli cup 16 oz'] },
  { id: 'pizza', name: 'Pizza box', size: '12 in', per: 50, casePrice: 21, aliases: ['12 in pizza box', 'pizza boxes'] },
  { id: 'sauce', name: 'Sauce cup with lid', size: '2 oz', per: 2500, casePrice: 70, aliases: ['2 oz sauce cup', 'portion cup', 'souffle cup', 'ramekin to go'] },
  { id: 'cup', name: 'Drink cup, lid and straw', size: '16 oz', per: 1000, casePrice: 95, aliases: ['16 oz cup', 'drink cup', 'cold cup'] },
  { id: 'bag-take', name: 'Takeout bag', size: 'paper, handles', per: 250, casePrice: 42, aliases: ['paper bag', 'handle bag', 'to go bag', 'takeout bags'] },
  { id: 'bag-del', name: 'Delivery bag', size: 'fold-over, sealable', per: 250, casePrice: 50, aliases: ['delivery bags', 'sealable bag', 'tamper bag'] },
  { id: 'seal', name: 'Seal sticker', size: 'tamper-evident', per: 1000, casePrice: 28, aliases: ['tamper sticker', 'tamper evident label', 'seal stickers'] },
  { id: 'napkin', name: 'Napkin', size: 'dinner', per: 6000, casePrice: 45, aliases: ['napkins', 'dinner napkin', 'paper napkins'] },
  { id: 'kit', name: 'Cutlery kit', size: 'fork, knife, napkin', per: 500, casePrice: 38, aliases: ['utensil kit', 'cutlery kits', 'wrapped cutlery', 'utensils'] },
  { id: 'label', name: 'Order label', size: 'printed', per: 1000, casePrice: 11, aliases: ['labels', 'order labels', 'sticker labels'] },
];
/* The sample's packaging invoice lines (last 28 days), named the way a paper
   distributor prints them. Kept apart from the food invoices so Supplier
   prices' food figures don't move; Sales channels, Supplier prices and Food
   used read them through lib/data/packaging.js. Seal stickers and labels have
   no line, so they stay on a typical price. */
const PACK_LINES = [
  ['box-lg', 'CLAMSHELL HINGED 9X9 200CT', 41.5], ['box-md', 'CLAMSHELL HINGED 6X6 250CT'], ['box-sm', 'CONTAINER SIDE 8OZ 500CT'],
  ['bowl', 'BOWL 32OZ W/LID 300CT'], ['soup', 'SOUP CUP 16OZ W/LID 500CT'], ['pizza', 'PIZZA BOX 12IN KRAFT 50CT'],
  ['sauce', 'PORTION CUP 2OZ W/LID 2500CT'], ['cup', 'COLD CUP 16OZ LID+STRAW 1000CT'], ['bag-take', 'BAG PAPER HANDLE 250CT'],
  ['bag-del', 'BAG DELIVERY FOLD-OVER 250CT', 46], ['napkin', 'NAPKIN DINNER 6000CT'], ['kit', 'CUTLERY KIT WRAPPED 500CT'],
];
/** Cases bought in the last 28 days, per room, at the sample's VOLUME (3): about
   what the to-go orders use, rounded up to a case (a case of soup cups or drink
   cups still lasts the month), with the over-buying the sample is known for on
   napkins and cutlery kits. */
const PACK_CASES = {
  oakland: { 'box-lg': 6, 'box-md': 3, 'box-sm': 2, bowl: 3, soup: 1, pizza: 12, sauce: 2, cup: 1, 'bag-take': 5, 'bag-del': 3, napkin: 6, kit: 9 },
  berkeley: { 'box-lg': 6, 'box-md': 6, 'box-sm': 2, bowl: 6, soup: 1, pizza: 16, sauce: 2, cup: 1, 'bag-take': 6, 'bag-del': 6, napkin: 6, kit: 12 },
  walnut: { 'box-lg': 6, 'box-md': 3, 'box-sm': 1, bowl: 3, soup: 1, pizza: 9, sauce: 1, cup: 1, 'bag-take': 4, 'bag-del': 3, napkin: 6, kit: 4 },
};
function buildPackBuys(roomId) {
  const cases = PACK_CASES[roomId] || {};
  return PACK_LINES.filter(([id]) => cases[id]).map(([id, item, before]) => {
    const sup = PACK_SUPPLIES.find((x) => x.id === id);
    return { item, unit: 'case', vendor: 'Pacific Paper & Supply', p0: before ?? sup.casePrice, p1: sup.casePrice, q0: cases[id], q1: cases[id] };
  });
}
/** Standard spec per dish: [supply id, how many]. A dish not listed takes its category's spec. */
export const PACK_DISH = {
  salmon: [['box-lg', 1], ['sauce', 1]], ribeye: [['box-lg', 1], ['sauce', 1]], chicken: [['box-lg', 1], ['sauce', 1]],
  carbonara: [['bowl', 1]], pizza: [['pizza', 1]], caesar: [['bowl', 1], ['sauce', 1]], burger: [['box-md', 1], ['sauce', 1]],
  tacos: [['box-md', 1], ['sauce', 2]], risotto: [['bowl', 1]], soup: [['soup', 1]], lemonade: [['cup', 1]], torte: [['box-sm', 1]],
  calamari: [['box-md', 1], ['sauce', 2]], burrata: [['box-md', 1]], wings: [['box-md', 1], ['sauce', 2]], fries: [['box-sm', 1], ['sauce', 1]],
  brussels: [['box-sm', 1]], shrimp: [['bowl', 1]], shortrib: [['box-lg', 1]], porkchop: [['box-lg', 1], ['sauce', 1]],
  veggie: [['bowl', 1], ['sauce', 1]], club: [['box-md', 1]], kale: [['bowl', 1], ['sauce', 1]], flatbread: [['pizza', 1]],
  kidsmac: [['box-sm', 1]], benedict: [['box-lg', 1]], pancakes: [['box-lg', 1], ['sauce', 1]],
};
/** By category, for dishes with no spec of their own. Drinks with alcohol don't go out. */
export const PACK_CAT = { Food: [['box-lg', 1], ['sauce', 1]], Brunch: [['box-lg', 1]], Dessert: [['box-sm', 1]], 'Non-alc': [['cup', 1]], Alcohol: [] };
/** What every order gets, whatever is in it. */
export const PACK_ORDER = {
  take: [['bag-take', 1], ['napkin', 4], ['label', 1], ['kit', 1]],
  delivery: [['bag-del', 1], ['seal', 1], ['napkin', 4], ['label', 1], ['kit', 1]],
};

/* ------------------------------------------------------------------ hand-written room content */
const CONTENT = {
  oakland: {
    channels: [
      { k: 'dine', name: 'Dine-in', sales: 34180, avg: 64, fee: 0.029, refunds: 0 },
      { k: 'take', name: 'Takeout', sales: 3940, avg: 38, fee: 0.029, refunds: 12 },
      { k: 'dd', name: 'DoorDash', sales: 2610, avg: 41, fee: 0.25, refunds: 96 },
      { k: 'ue', name: 'Uber Eats', sales: 890, avg: 43, fee: 0.3, refunds: 38 },
    ],
    /* Opening count, received, closing count over the last 28 days, per SKU (count units). */
    counts: [
      { item: 'Salmon fillet', unit: 'lb', open: 40, received: 388, close: 121, tol: 0.03, cat: 'Kitchen', cost: 13.65 },
      { item: 'Romaine hearts', unit: 'case', open: 2.5, received: 24, close: 3.4, tol: 0.03, cat: 'Kitchen', cost: 49.29 },
      { item: 'Ribeye, choice', unit: 'lb', open: 22, received: 289, close: 48, tol: 0.03, cat: 'Kitchen', cost: 14.64 },
      { item: 'Chicken, whole', unit: 'lb', open: 70, received: 660, close: 58, tol: 0.03, cat: 'Kitchen', cost: 3.15 },
      { item: 'Ground chuck', unit: 'lb', open: 36, received: 334, close: 64, tol: 0.03, cat: 'Kitchen', cost: 4.6 },
      { item: 'Shrimp, 16/20', unit: 'lb', open: 8, received: 75, close: 22, tol: 0.03, cat: 'Kitchen', cost: 10.4 },
      { item: 'Cod fillet', unit: 'lb', open: 10, received: 112, close: 12, tol: 0.03, cat: 'Kitchen', cost: 9.6 },
      { item: 'Mozzarella, fresh', unit: 'lb', open: 44, received: 122, close: 6, tol: 0.03, cat: 'Kitchen', cost: 6.9 },
      { item: 'House red (oz)', unit: 'oz', open: 1520, received: 4720, close: 910, tol: 0.04, cat: 'Bar', cost: 112 / (12 * 25.36) /* a $112 case of twelve 750 ml bottles (25.36 oz each) */, label: 'House red' },
      { item: 'Bourbon (oz)', unit: 'oz', open: 340, received: 1180, close: 418, tol: 0.04, cat: 'Bar', cost: 38.5 / 33.81 /* a $38.50 one-litre bottle (33.81 oz) */, label: 'Bourbon' },
    ],
    waste: [],
    tickets: { target: 14, fri: [11.2, 13.1, 17.6, 18.4, 14.0, 10.8], sat: [11.8, 13.9, 18.9, 19.6, 15.2, 11.1], stations: [['Grill', 58], ['Sauté', 21], ['Fry', 9], ['Garde manger', 7], ['Pizza', 5]], friLunch: 14, bottleneck: 'Grill',
      manager: 'Saturday at 8 the grill is the bottleneck. Tickets reach {peakTicket} at the peak while sauté has room. Nobody\'s slow on purpose; the salmon and the ribeye both land on one station.',
      fix: 'Move the salmon to sauté on Friday and Saturday from 7 to 9 pm, and pre-fire ribeye sides when the ticket prints.' },
    labour: {
      note: 'This room\'s own pace is {pace} covers a server-hour, far below the 14 a rule of thumb assumes. Measured that way it\'s {idleH} hours idle and {shortH} hours short a week, the short hours {shortWhere}.',
      tue: { label: 'Tuesday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [3, 5, 5, 5, 5, 5], covers: [6, 14, 21, 26, 18, 9] },
      sat: { label: 'Saturday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [4, 6, 7, 7, 7, 6], covers: [12, 30, 41, 46, 40, 24] },
      /* The rest of the week (Labor page). */
      mon: { label: 'Monday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [3, 4, 5, 5, 4, 3], covers: [10, 20, 25, 29, 26, 15] },
      wed: { label: 'Wednesday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [4, 5, 5, 6, 5, 4], covers: [15, 25, 30, 35, 31, 20] },
      thu: { label: 'Thursday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [3, 5, 6, 6, 5, 4], covers: [15, 25, 35, 40, 36, 20] },
      fri: { label: 'Friday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [4, 6, 7, 7, 7, 6], covers: [26, 41, 51, 51, 47, 36] },
      sun: { label: 'Sunday service', hours: ['11 am', '12 pm', '1 pm', '2 pm', '3 pm', '4 pm', '5 pm', '6 pm', '7 pm', '8 pm'], sched: [2, 3, 3, 2, 2, 2, 3, 4, 4, 4], covers: [12, 22, 20, 12, 7, 8, 17, 28, 28, 25] },
      draft: { approval: 'draft-schedule', day: 'Friday', why: 'It moves servers from Tuesday\'s quiet close onto Friday\'s peak, which is {friShort} server-hours short of what its covers need.', changes: [{ when: 'Tue 8–10 pm', day: 'tue', at: [20, 22], role: 'Server', from: 5, to: 4, hours: 2 }, { when: 'Fri 6–8 pm', day: 'fri', at: [18, 20], role: 'Server', from: 7, to: 8, hours: 2 }] },
    },
    service: {
      day: 'Tuesday dinner', mode: 'cut',
      comp: [3, 4, 5, 6, 7, 8, 8, 9, 9, 8, 7, 6, 5, 4, 4, 3, 2, 2, 1, 1], actual: [3, 3, 4, 5, 5, 6, 6, 7, 7], now: 9, approval: 'tue-cut', cutSlot: 12,
      tiles: [['Ticket time', '14 min', 'goal 14'], ['Turn time', '47 min', 'guard 52'], ['Servers on', '5']],
    },
    queue: [
      { id: 'cut', when: 'staff:Arlo Y.', tone: 'accent', icon: 'UserMinus', title: 'Approve: cut one server at {cutAt} tonight', mins: 2, claim: 'est', value: '{cutTonight} tonight', means: 'Potential gross labor cost reduction tonight', unit: 'potential tonight', body: 'From {cutAt} to close the forecast needs one server fewer than are on, even at the top of its range.', primary: 'Review', approval: 'tue-cut', touches: { lever: 'Labour', day: 'Tue', meal: 'dinner' } },
      { id: 'recipes', when: 'stale:Recipe costs', tone: 'warn', icon: 'FileSpreadsheet', title: 'Upload this week\'s recipe costs', affects: 'Food cost is out of date', mins: 5, claim: 'none', value: '{recipeHeld}', body: 'Recipe costs were last updated {ageRecipes}. {recipeHeldList}, and the salmon test is quarantined until they arrive.', primary: 'Upload CSV', go: 'inputs', input: 'recipes' },
      { id: '7shifts', tone: 'bad', icon: 'PlugZap', title: 'Reconnect 7shifts', affects: 'Labor checks are paused', mins: 1, claim: 'none', value: 'Protects the Tuesday test', body: 'The last sync was {age7shifts}. Labor verification is degraded until it\'s reconnected.', primary: 'Reconnect' },
      { id: 'salmon', when: 'cand:salmon', tone: '', icon: 'Fish', title: 'Decide on the salmon price', mins: 4, claim: 'mod', value: '{salmonWk}', means: 'Extra profit a week, if it works', body: '{salmonFrom} to {salmonTo}. You\'d sell about {salmonLost} fewer a week, and each one left earns {salmonStep} more.', primary: 'Open simulator', go: 'menu', refuse: true },
      { id: 'ot', when: 'staff:Ana B.', tone: 'good', icon: 'CalendarClock', title: 'Review Ana\'s overtime before Thursday', change: 'Move {otHours} hours to Luis', mins: 1, claim: 'obs', value: '{otPrevented} prevented', means: 'Overtime pay avoided this week', unit: 'avoided this week', body: 'Ana is tracking to {otProjected} hours. Moving {otHours} to Luis avoids the overtime premium. Prevented cost is never counted as saved.', primary: 'Apply' },
      { id: 'count', when: 'flagged', tone: '', icon: 'ClipboardList', title: 'Spot-count {flaggedList}', mins: 15, claim: 'est', value: 'Separates waste from portions', body: '{flaggedLead} past tolerance on theoretical vs actual usage. A count this week tells us whether it\'s portions, waste or something rung in wrong.', primary: 'Enter the count', go: 'inputs', input: 'counts' },
    ],
    alarms: [],
    areas: {
      labour: ['verify', 'Thursday prep verified; Tuesday dinner in testing'], demand: ['act', 'Cut one server at {cutAt}, ready on the phone'], menu: ['act', 'Salmon, ribeye and carbonara ranked'],
      purchasing: ['act', 'Two vendor calls drafted'], inventory: ['detect', 'Salmon and romaine flagged; needs a spot count'], bar: ['detect', 'House red over-pouring'],
      kitchen: ['understand', 'Grill bottleneck Fri and Sat 7–9 pm'], foh: ['understand', 'Ceiling {ceiling}/mo; needs the waitlist'], controls: ['act', 'One server above their limit'],
      channels: ['act', '10% delivery markup ready to review'],
    },
    feeds: { '7shifts': ['stale', '18 hours ago', labourSaving(TUE_TEST_SAVES, 'oakland'), 'The access token expired. Labor verification is degraded, which puts the Tuesday dinner test at risk.'], 'Recipe costs': ['stale', '18 days ago', 'salmon', 'Too old to price the salmon from. The plate-cost test is quarantined and the salmon price move can\'t verify.'], 'Kitchen display': ['partial', '1 hour ago', 0, 'Exporting hourly averages by station, not each ticket. Ticket-time changes can be estimated, not measured.'] },
    autonomy: { Labour: [2, 3], Menu: [1, 1], Purchasing: [1, 2], Controls: [1, 1], Throughput: [0, 0] },
    managerHours: 2, bankedPerHour: 48,
  },
  berkeley: {
    channels: [
      { k: 'dine', name: 'Dine-in', sales: 23900, avg: 52, fee: 0.029, refunds: 0 },
      { k: 'take', name: 'Takeout', sales: 3880, avg: 34, fee: 0.029, refunds: 18 },
      { k: 'dd', name: 'DoorDash', sales: 4150, avg: 38, fee: 0.25, refunds: 162 },
      { k: 'ue', name: 'Uber Eats', sales: 1250, avg: 39, fee: 0.3, refunds: 58 },
    ],
    counts: [
      { item: 'Salmon fillet', unit: 'lb', open: 30, received: 0, close: 26, tol: 0.03, cat: 'Kitchen', gap: 0.022 },
      { item: 'Romaine hearts', unit: 'case', open: 2, received: 0, close: 2.1, tol: 0.03, cat: 'Kitchen', gap: 0.026 },
      { item: 'Ribeye, choice', unit: 'lb', open: 14, received: 0, close: 20, tol: 0.03, cat: 'Kitchen', gap: 0.019 },
      { item: 'Chicken, whole', unit: 'lb', open: 60, received: 0, close: 52, tol: 0.03, cat: 'Kitchen', gap: 0.012 },
      { item: 'Ground chuck', unit: 'lb', open: 40, received: 0, close: 38, tol: 0.03, cat: 'Kitchen', gap: 0.071 },
      { item: 'Shrimp, 16/20', unit: 'lb', open: 6, received: 0, close: 9, tol: 0.03, cat: 'Kitchen', gap: 0.015 },
      { item: 'Cod fillet', unit: 'lb', open: 9, received: 0, close: 8, tol: 0.03, cat: 'Kitchen', gap: 0.024 },
      { item: 'Mozzarella, fresh', unit: 'lb', open: 12, received: 0, close: 6, tol: 0.03, cat: 'Kitchen', gap: 0.054 },
      { item: 'House red (oz)', unit: 'oz', open: 1100, received: 0, close: 760, tol: 0.04, cat: 'Bar', gap: 0.031, label: 'House red', cost: 112 / (12 * 25.36) /* a $112 case of twelve 750 ml bottles (25.36 oz each) */ },
      { item: 'Bourbon (oz)', unit: 'oz', open: 220, received: 0, close: 260, tol: 0.04, cat: 'Bar', gap: 0.028, label: 'Bourbon', cost: 38.5 / 33.81 },
    ],
    waste: [],
    tickets: { target: 14, fri: [12.4, 15.2, 18.8, 19.4, 16.1, 12.0], sat: [12.9, 15.8, 19.2, 20.3, 16.8, 12.6], stations: [['Expo', 41], ['Grill', 27], ['Fry', 17], ['Pizza', 9], ['Garde manger', 6]], friLunch: 19, bottleneck: 'Expo',
      manager: 'Food is coming up on time; it\'s waiting at the pass. Expo is where {bottleneckShare} of late tickets sit on Friday and Saturday nights, mostly delivery bags waiting to be checked while dine-in plates die under the lamp.',
      fix: 'Give delivery its own bag-check station from 6 to 9 pm on weekends, so expo only runs the dining room.' },
    labour: {
      note: 'Berkeley runs {labourRate} labor. It\'s {idleH} hours idle a week, {idleWhere}, and {shortH} hours short, {shortWhere}. Friday cuts are off the table after August\'s reversal.',
      tue: { label: 'Tuesday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [3, 4, 5, 5, 4, 3], covers: [5, 11, 18, 19, 14, 7] },
      sat: { label: 'Saturday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [3, 5, 6, 6, 6, 5], covers: [10, 24, 34, 39, 33, 19] },
      /* The rest of the week (Labor page). */
      mon: { label: 'Monday lunch', hours: ['11 am', '12 pm', '1 pm', '2 pm', '3 pm', '4 pm'], sched: [3, 4, 4, 3, 3, 3], covers: [9, 13, 13, 8, 9, 9] },
      wed: { label: 'Wednesday lunch', hours: ['11 am', '12 pm', '1 pm', '2 pm', '3 pm', '4 pm'], sched: [3, 4, 4, 3, 3, 2], covers: [9, 13, 13, 8, 9, 9] },
      thu: { label: 'Thursday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [3, 4, 5, 5, 4, 3], covers: [14, 18, 23, 27, 19, 9] },
      fri: { label: 'Friday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [3, 5, 6, 6, 6, 4], covers: [19, 33, 42, 42, 38, 23] },
      sun: { label: 'Sunday service', hours: ['11 am', '12 pm', '1 pm', '2 pm', '3 pm', '4 pm', '5 pm', '6 pm', '7 pm', '8 pm'], sched: [3, 3, 3, 3, 2, 2, 3, 4, 4, 3], covers: [10, 18, 16, 10, 6, 6, 13, 23, 24, 19] },
      draft: { approval: 'bk-draft', day: 'Friday', why: 'It moves Wednesday-lunch hours onto Friday night, which is {friShort} server-hours short. Monday lunch is already in a test.', changes: [{ when: 'Wed 12–2 pm', day: 'wed', at: [12, 14], role: 'Server', from: 4, to: 3, hours: 2 }, { when: 'Fri 6–8 pm', day: 'fri', at: [18, 20], role: 'Server', from: 6, to: 7, hours: 2 }] },
    },
    service: {
      day: 'Tuesday dinner', mode: 'quiet',
      comp: [2, 3, 4, 5, 6, 6, 7, 7, 6, 6, 5, 4, 4, 3, 3, 2, 2, 1, 1, 1], actual: [2, 3, 5, 5, 6, 7, 7, 8, 7], now: 9,
      tiles: [['Ticket time', '15 min', 'goal 14'], ['Turn time', '49 min', 'guard 52'], ['Servers on', '4']],
    },
    queue: [
      { id: 'kds', tone: 'bad', icon: 'MonitorCog', title: 'Restore kitchen data', affects: 'Ticket times are missing', mins: 5, claim: 'none', value: 'Unblocks the expo retest', body: 'The KDS last exported {ageKds}. The expo coaching test came back inconclusive for lack of data, and it can\'t be re-run until ticket times flow again.', primary: 'Fix export', go: 'sources' },
      { id: 'mix', when: 'cand:bk-mix', tone: 'accent', icon: 'LayoutList', title: 'Test higher menu placement for burger & chicken', mins: 4, claim: 'mod', value: '{bk-mix}', means: 'Extra profit a week, if it works', body: 'Weighted margin per dish slid {wcmSlide} in {wcmWeeks} while plate costs held. Guests are drifting to lower-earning dishes; placement is the lever, not price.', primary: 'See the menu', go: 'menu' },
      { id: 'delivery', tone: '', icon: 'Bike', title: 'Review delivery pricing', mins: 3, claim: 'est', value: '{markupRange}', means: 'Change in delivery profit a week, range', body: 'Delivery is {deliveryShare} of Berkeley\'s sales and keeps about half what dine-in does. A 10% markup is a test, not a sure thing.', primary: 'Review', go: 'channels' },
      { id: 'ot', when: 'staff:Theo S.', tone: 'good', icon: 'CalendarClock', title: 'Review Theo\'s overtime before Saturday', change: 'Move {otHours} hours to a weekday server', mins: 1, claim: 'obs', value: '{otPrevented} prevented', means: 'Overtime pay avoided this week', unit: 'avoided this week', body: 'Theo is tracking to {otProjected} hours. Moving {otHours} to a weekday server avoids the overtime premium. Prevented, never saved.', primary: 'Apply' },
      { id: 'refunds', tone: 'warn', icon: 'PackageX', title: 'Add a bag check for delivery orders', mins: 2, claim: 'obs', value: '{refunds}/wk in refunds', means: 'Paid back in refunds each week', claimLabel: 'Refunds observed', unit: '/wk refunded', body: 'Missing-item refunds on DoorDash and Uber Eats are the highest in the group. Most start on orders with modifiers.', primary: 'Add to expo checklist' },
    ],
    alarms: [],
    areas: {
      labour: ['act', 'Friday cut reversed; Monday lunch in testing'], demand: ['understand', 'Pacing inside the band tonight; nothing to do'], menu: ['act', 'Mix slide; placement move ranked'],
      purchasing: ['act', 'Same vendor rises as the group'], inventory: ['detect', 'Ground chuck and mozzarella flagged'], bar: ['detect', 'Pours inside tolerance'],
      kitchen: ['detect', 'Expo backs up; KDS export broken'], foh: ['understand', 'Ceiling {ceiling}/mo; needs the waitlist'], controls: ['understand', 'Everyone inside their limits'],
      channels: ['act', 'Highest delivery share in the group'],
    },
    feeds: { 'Kitchen display': ['stale', '6 days ago', 0, 'No export since Oct 21. Ticket times and the expo retest are blocked.'], 'Recipe costs': ['healthy', '4 days ago', 0, null], '7shifts': ['healthy', '1 hour ago', 0, null] },
    autonomy: { Labour: [1, 1], Menu: [1, 1], Purchasing: [1, 1], Controls: [1, 1], Throughput: [0, 0] },
    managerHours: 2, bankedPerHour: 0,
  },
  walnut: {
    channels: [
      { k: 'dine', name: 'Dine-in', sales: 31200, avg: 61, fee: 0.029, refunds: 0 },
      { k: 'take', name: 'Takeout', sales: 3100, avg: 36, fee: 0.029, refunds: 9 },
      { k: 'dd', name: 'DoorDash', sales: 2250, avg: 42, fee: 0.25, refunds: 71 },
      { k: 'ue', name: 'Uber Eats', sales: 800, avg: 44, fee: 0.3, refunds: 26 },
    ],
    counts: [
      { item: 'Salmon fillet', unit: 'lb', open: 34, received: 0, close: 30, tol: 0.03, cat: 'Kitchen', gap: 0.018 },
      { item: 'Romaine hearts', unit: 'case', open: 2, received: 0, close: 2.4, tol: 0.03, cat: 'Kitchen', gap: 0.021 },
      { item: 'Ribeye, choice', unit: 'lb', open: 18, received: 0, close: 26, tol: 0.03, cat: 'Kitchen', gap: 0.024 },
      { item: 'Chicken, whole', unit: 'lb', open: 62, received: 0, close: 49, tol: 0.03, cat: 'Kitchen', gap: 0.016 },
      { item: 'Ground chuck', unit: 'lb', open: 34, received: 0, close: 40, tol: 0.03, cat: 'Kitchen', gap: 0.02 },
      { item: 'Turkey breast', unit: 'lb', open: 10, received: 0, close: 7, tol: 0.03, cat: 'Kitchen', gap: 0.062 },
      { item: 'Eggs, large', unit: 'case', open: 1.5, received: 0, close: 1.2, tol: 0.03, cat: 'Kitchen', gap: 0.027 },
      { item: 'Mozzarella, fresh', unit: 'lb', open: 12, received: 0, close: 10, tol: 0.03, cat: 'Kitchen', gap: 0.019 },
      { item: 'House red (oz)', unit: 'oz', open: 1400, received: 0, close: 980, tol: 0.04, cat: 'Bar', gap: 0.036, label: 'House red', cost: 112 / (12 * 25.36) /* a $112 case of twelve 750 ml bottles (25.36 oz each) */ },
      { item: 'Bourbon (oz)', unit: 'oz', open: 380, received: 0, close: 300, tol: 0.04, cat: 'Bar', gap: 0.094, label: 'Bourbon', cost: 38.5 / 33.81 },
    ],
    waste: [],
    tickets: { target: 14, fri: [10.9, 12.8, 15.1, 15.9, 13.2, 10.4], sat: [11.2, 13.4, 16.0, 16.4, 13.8, 10.9], stations: [['Grill', 36], ['Sauté', 30], ['Fry', 14], ['Garde manger', 12], ['Pizza', 8]], friLunch: 15, bottleneck: 'Grill',
      manager: 'Weekend dinner runs a couple of minutes over at the peak, split between grill and sauté. It\'s close to target and the room is rarely full, so there\'s no money in it yet.',
      fix: 'Nothing this week. Re-check after the brunch staffing change, which moves one line cook earlier on Sundays.' },
    labour: {
      note: 'Walnut Creek runs {labourRate} labor, after the Tuesday close change verified in August. Its {shortH} short server-hours a week are {shortWhere}.',
      tue: { label: 'Tuesday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [2, 4, 4, 5, 4, 3], covers: [6, 12, 20, 22, 17, 8] },
      sat: { label: 'Saturday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [3, 5, 7, 7, 6, 5], covers: [12, 27, 38, 42, 36, 21] },
      /* The rest of the week (Labor page). */
      mon: { label: 'Monday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [2, 3, 4, 4, 3, 2], covers: [10, 15, 20, 20, 16, 10] },
      wed: { label: 'Wednesday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [3, 4, 4, 5, 4, 3], covers: [10, 15, 20, 26, 22, 10] },
      thu: { label: 'Thursday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [2, 4, 5, 5, 4, 3], covers: [10, 21, 26, 26, 22, 15] },
      fri: { label: 'Friday dinner', hours: ['4 pm', '5 pm', '6 pm', '7 pm', '8 pm', '9 pm'], sched: [3, 5, 6, 7, 6, 5], covers: [16, 27, 37, 42, 33, 21] },
      sun: { label: 'Sunday service', hours: ['11 am', '12 pm', '1 pm', '2 pm', '3 pm', '4 pm', '5 pm', '6 pm', '7 pm', '8 pm'], sched: [2, 2, 2, 2, 2, 2, 2, 3, 3, 3], covers: [10, 19, 17, 10, 6, 7, 14, 24, 25, 20] },
      draft: { approval: 'wc-draft', day: 'Sunday', why: 'It opens Sunday with a line cook and a server for brunch\'s first wave.', changes: [{ when: 'Sun 9:30–10 am', role: 'Line cook', name: 'Iris N.', from: 0, to: 1, hours: 0.5, label: 'Line cook (Iris N.) starts 9:30, not 10:00' }, { when: 'Sun 9:30–10 am', role: 'Server', from: 0, to: 1, hours: 0.5, label: 'Brunch-open server starts 9:30, not 10:00' }] },
    },
    service: {
      day: 'Tuesday dinner', mode: 'wait',
      comp: [3, 4, 5, 6, 7, 7, 8, 8, 8, 7, 6, 5, 5, 4, 3, 3, 2, 2, 1, 1], actual: [3, 3, 4, 5, 6, 6, 6, 7, 6], now: 9,
      tiles: [['Ticket time', '13 min', 'goal 14'], ['Turn time', '45 min', 'guard 52'], ['Servers on', '5']],
    },
    queue: [
      { id: 'comps', when: 'signal:comps', tone: 'bad', icon: 'Siren', title: 'Talk to the bar about comps', mins: 10, claim: 'obs', value: '{compsExcess} over limit, 28 days', means: 'Comps over the limit, last 28 days', unit: 'over limit, 28 days', body: 'Bar comps crossed the control limit on the Oct 17 close. {compsLead} is past their own limit. The comp reset\'s accrual is paused until comps are back inside.', primary: 'See the numbers', go: 'controls' },
      { id: 'pour', when: 'flag:Bourbon (oz)', tone: 'accent', icon: 'Wine', title: 'Approve measured pours on bourbon', mins: 2, claim: 'est', value: 'Bourbon gap {bourbonGap}', body: 'Bourbon usage is {bourbonGap} over what the Old Fashioneds sold need, past the {bourbonTol} tolerance. Measured pour spouts are a 6-week test.', primary: 'Review', go: 'inventory' },
      { id: 'brunch', when: 'cand:wc-brunch', tone: '', icon: 'Sunrise', title: 'Publish the Sunday brunch schedule', mins: 2, claim: 'none', value: 'Ready to review', body: 'One line cook and one server 30 minutes earlier on Sunday, for brunch\'s first wave.', primary: 'Review', approval: 'wc-draft' },
      { id: 'ot', when: 'staff:Iris N.', tone: 'good', icon: 'CalendarClock', title: 'Review Iris\'s overtime before Sunday', change: 'Move {otHours} hours to a weekday cook', mins: 1, claim: 'obs', value: '{otPrevented} prevented', means: 'Overtime pay avoided this week', unit: 'avoided this week', body: 'Iris is tracking to {otProjected} hours. Moving {otHours} to a weekday cook avoids the overtime premium. Prevented, never saved.', primary: 'Apply' },
    ],
    alarms: [{ when: 'signal:comps', title: 'Bar comps crossed the control limit', body: 'Started on the Saturday Oct 17 close. The comp policy reset from September is drifting, so accrual on it pauses until it\'s back inside the limit.', go: 'controls' }],
    areas: {
      labour: ['verify', 'Tuesday close verified; brunch staffing ranked'], demand: ['understand', 'Watching tonight; band still too wide'], menu: ['act', 'Benedict and club price moves ranked'],
      purchasing: ['act', 'Same vendor rises as the group'], inventory: ['detect', 'Turkey breast over; needs a count'], bar: ['act', 'Bourbon {bourbonGap} over; pour spouts in test'],
      kitchen: ['understand', 'Near target; nothing to claim'], foh: ['understand', 'Brunch is the only full room'], controls: ['verify', 'Comp reset verified, now paused'],
      channels: ['understand', 'Smallest delivery share; low priority'],
    },
    feeds: { '7shifts': ['healthy', '40 min ago', 0, null], 'Recipe costs': ['healthy', '2 days ago', 0, null], 'Kitchen display': ['healthy', '3 min ago', 0, null], Waitlist: ['partial', 'Sundays only', 0, 'Connected for brunch reservations only. Weeknight walk-ins aren\'t captured.'] },
    autonomy: { Labour: [3, 3], Menu: [1, 1], Purchasing: [1, 2], Controls: [2, 2], Throughput: [0, 1] },
    managerHours: 2, bankedPerHour: 71,
  },
};

/* ------------------------------------------------------------------ plan candidates
   Specs, valued by the model from the room's own data. kind 'price' values a
   price move on the menu; 'vendor' wins back 60% of the named SKUs' price
   leg; 'usage' is the weekly cost of named SKUs' unexplained gap; 'voids' is
   the weekly post-send excess; 'comps' the weekly comp excess; 'markup' is
   the delivery markup range; 'fixed' carries its own numbers. */
const CANDIDATES = {
  oakland: [
    { id: 'ribeye', kind: 'price', item: 'ribeye', to: 44, lever: 'Menu', p: 0.58, persist: 'structural', hours: 0.5, claim: 'mod', why: 'Demand for the ribeye barely moves with price here (elasticity {e}).' },
    { id: 'salmon', kind: 'price', item: 'salmon', to: 30, lever: 'Menu', p: 0.61, persist: 'structural', hours: 0.5, claim: 'mod', needs: 'recipes', why: 'Food cost on the salmon is {fc} since Bay Fish Co. raised prices. At {to} you\'d sell about {lost} fewer a week, and each one left earns {step} more. Needs current recipe costs to verify.' },
    { id: 'vendor', kind: 'vendor', skus: ['Salmon fillet', 'Romaine hearts'], title: 'Renegotiate salmon and romaine', lever: 'Purchasing', p: 0.85, persist: 'holds', hours: 1.0, claim: 'obs', why: 'Bay Fish Co. raised salmon {pct0} and Valley Greens raised romaine {pct1}. Winning back {share} of that is typical.' },
    { id: 'satpeak', kind: 'fixed', title: 'Add one server back, Friday 6–8 pm', lever: 'Labour', value: 0, lo: 0, hi: 0, p: 0, persist: 'upkeep', hours: 0.25, claim: 'obs', why: 'Friday\'s peak is {friShort} server-hours short of what its covers need. Without a waitlist, no guest can be shown to have walked, so it is worth nothing until one counts them.' },
    { id: 'ot', who: 'Ana B.', kind: 'overtime', before: 'Thursday', to: 'Luis', lever: 'Labour', p: 0.95, persist: 'week', hours: 0.25 },
    { id: 'carb', kind: 'price', item: 'carbonara', to: 22, lever: 'Menu', p: 0.52, persist: 'structural', hours: 0.5, claim: 'mod', why: 'Smaller lift and a looser elasticity estimate. Worth doing once the two bigger price moves have read out.' },
    { id: 'shoulder', kind: 'trim', days: ['Wed'], from: 16, to: 18, source: 'serviceHours', lever: 'Labour', p: 0.66, persist: 'upkeep', hours: 0.5 },
    { id: 'paystage', kind: 'fixed', title: 'Speed up the Friday pay stage', lever: 'Throughput', value: 0, lo: 0, hi: 0, p: 0, persist: 'structural', hours: 1.0, claim: 'obs', why: 'The room was full for {fullLastWeek} last week. A faster turn there seats nobody new, so it is worth nothing yet.' },
    { id: 'voids', kind: 'voids', title: 'Reason code on post-send voids', lever: 'Controls', p: 0.5, persist: 'upkeep', hours: 0.5, claim: 'obs', why: 'One server\'s post-send voids run well above their limit. A manager PIN and reason code usually settles the rate inside a month.' },
    { id: 'spotcount', kind: 'usage', skus: ['Salmon fillet', 'Romaine hearts'], title: 'Spot-count and portion salmon and romaine', lever: 'Inventory', p: 0.45, persist: 'holds', hours: 0.5, claim: 'est', why: 'Both are past tolerance on theoretical vs actual usage. A count separates portions from waste; a scale on the grill fixes portions.' },
    { id: 'delivery', kind: 'markup', title: 'Raise delivery prices 10%', lever: 'Channels', p: 0.4, persist: 'structural', hours: 0.5, claim: 'est', why: 'Delivery charges dine-in prices on a channel that keeps far less. No delivery price has moved here, so the range is wide and only a test can narrow it.' },
    { id: 'grill', kind: 'fixed', title: 'Move the salmon to sauté on weekend nights', lever: 'Kitchen', value: 0, lo: 0, hi: 0, p: 0, persist: 'structural', hours: 0.5, claim: 'obs', why: 'The grill is the bottleneck at the same hours the room is full. Without a waitlist, faster tickets there can\'t be shown to seat anyone new.' },
  ],
  berkeley: [
    { id: 'bk-mix', kind: 'fixed', title: 'Move the burger and half chicken to the top of the menu', lever: 'Menu', value: 0, lo: 0, hi: 0, p: 0, persist: 'structural', hours: 0.5, claim: 'obs', why: 'Weighted margin per dish slid {wcmSlide} in {wcmWeeks} while plate costs held: a mix problem. Moving dishes on the card has no measured effect here yet, so it is worth nothing until a menu test reads it.' },
    { id: 'bk-ribeye', kind: 'price', item: 'ribeye', to: 42, lever: 'Menu', p: 0.55, persist: 'structural', hours: 0.5, claim: 'mod', why: 'Berkeley\'s ribeye demand is nearly as insensitive to price as Oakland\'s (elasticity {e}).' },
    { id: 'bk-salmon', kind: 'price', item: 'salmon', to: 29, lever: 'Menu', p: 0.5, persist: 'structural', hours: 0.5, claim: 'mod', needs: 'recipes', why: 'Same Bay Fish Co. increase as Oakland; salmon food cost is {fc} at {from}.' },
    { id: 'bk-vendor', kind: 'vendor', skus: ['Salmon fillet', 'Romaine hearts'], title: 'Renegotiate salmon and romaine (group contract)', lever: 'Purchasing', p: 0.8, persist: 'holds', hours: 0.75, claim: 'obs', why: 'Berkeley buys on the group contract, so the same two increases hit here: salmon {pct0}, romaine {pct1}.' },
    { id: 'bk-lunch', kind: 'trim', days: ['Mon'], from: 11, to: 15, source: 'lunchHours', lever: 'Labour', p: 0.6, persist: 'upkeep', hours: 0.25 },
    { id: 'bk-ot', who: 'Theo S.', kind: 'overtime', before: 'Saturday', to: 'a weekday server', lever: 'Labour', p: 0.95, persist: 'week', hours: 0.25 },
    { id: 'bk-delivery', kind: 'markup', title: 'Raise delivery prices 10%', lever: 'Channels', p: 0.45, persist: 'structural', hours: 0.5, claim: 'est', why: 'Delivery is the biggest share of sales in the group here. A markup is the most valuable channel test in the group, and the least certain.' },
    { id: 'bk-chuck', kind: 'usage', skus: ['Ground chuck', 'Mozzarella, fresh'], title: 'Portion burgers and pizza cheese', lever: 'Inventory', p: 0.45, persist: 'holds', hours: 0.5, claim: 'est', why: 'Ground chuck and mozzarella are both past tolerance. Burger patties are hand-formed here; Oakland uses a press.' },
    { id: 'bk-expo', kind: 'fixed', title: 'Separate delivery bag check from expo', lever: 'Kitchen', value: 0, lo: 0, hi: 0, p: 0, persist: 'structural', hours: 0.5, claim: 'obs', why: 'Worth nothing until the kitchen display export is fixed, because nothing about ticket times can be measured right now.' },
  ],
  walnut: [
    { id: 'wc-comps', kind: 'comps', title: 'Coach the bar on the comp policy', lever: 'Controls', p: 0.7, persist: 'upkeep', hours: 0.25, claim: 'obs', why: 'Bar comps are over the control limit, with {compsLead} past their own limit. Getting back inside also restarts the paused {pausedBanked} a week.' },
    { id: 'wc-benedict', kind: 'price', item: 'benedict', to: 26, lever: 'Menu', p: 0.6, persist: 'structural', hours: 0.5, claim: 'mod', why: 'Brunch demand barely moves with price here (elasticity {e}). The benedict is the best seller on Sunday.' },
    { id: 'wc-club', kind: 'price', item: 'club', to: 18, lever: 'Menu', p: 0.55, persist: 'structural', hours: 0.5, claim: 'mod', why: 'The club sells well at lunch and its demand is steady (elasticity {e}). The portion-trim test closed directional, so price is the cleaner move.' },
    { id: 'wc-vendor', kind: 'vendor', skus: ['Salmon fillet', 'Romaine hearts'], title: 'Renegotiate salmon and romaine (group contract)', lever: 'Purchasing', p: 0.8, persist: 'holds', hours: 0.75, claim: 'obs', why: 'Same group-contract increases as the other rooms: salmon {pct0}, romaine {pct1}.' },
    { id: 'wc-brunch', kind: 'fixed', title: 'Start Sunday brunch staff 30 minutes earlier', lever: 'Labour', value: 0, lo: 0, hi: 0, p: 0, persist: 'upkeep', hours: 0.5, claim: 'obs', why: 'Without walk-ins counted, starting brunch staff earlier can\'t be shown to seat or keep anyone, so it is worth nothing yet.' },
    { id: 'wc-ot', who: 'Iris N.', kind: 'overtime', before: 'Sunday', to: 'a weekday cook', lever: 'Labour', p: 0.95, persist: 'week', hours: 0.25 },
    { id: 'wc-pours', kind: 'usage', skus: ['Bourbon (oz)', 'Turkey breast'], title: 'Measured pours on bourbon, portion the turkey', lever: 'Inventory', p: 0.5, persist: 'holds', hours: 0.5, claim: 'est', why: 'Bourbon is {bourbonGap} over what the Old Fashioneds need, past the bar\'s {bourbonTol} tolerance; turkey breast is over too.' },
    { id: 'wc-delivery', kind: 'markup', title: 'Raise delivery prices 10%', lever: 'Channels', p: 0.4, persist: 'structural', hours: 0.5, claim: 'est', why: 'Smallest delivery share in the group, so the smallest prize. Worth testing after the bigger moves read out.' },
    { id: 'wc-host', kind: 'fixed', title: 'Add a host for Sunday brunch, 10:30–12:30', lever: 'Throughput', value: 0, lo: 0, hi: 0, p: 0, persist: 'structural', hours: 0.5, claim: 'obs', why: 'Brunch is the only time the room is full, and the waitlist only captures reservations. Worth nothing until walk-ins are counted.' },
  ],
};

/* ------------------------------------------------------------------ verification packets (all rooms)
   ledger: [first ledger week index, last index or null for ongoing, weekly value]. */
/* `est`: what the area's consultant estimated the change was worth a week when it
   recommended it, before any test. The casebook (lib/ai/casebook.js) scores
   each consultant's estimates against what was later measured. */
const PROOF_BASE = [
  { id: 'thu-prep', loc: 'oakland', lever: 'Labour', saves: { role: 'Prep cook', people: 1, hours: 6 }, title: 'Pull Thursday prep start back to 8:00', est: 130, outcome: 'verified', bookable: 97, point: 112, lo: 97, hi: 127, since: 'Jun 22', held: '18 weeks', persist: 'Needs upkeep', method: 'Difference-in-differences vs 9 matched Thursdays', owner: 'Maria Reyes', ledger: [0, null, 97],
    evidence: { registered: 'registered 14 days before', happened: '7shifts diff, 9 of 9 services', window: '6 of 6 weeks', controls: '9 services · balance 0.06', trends: 'placebo p = 0.71', mde: 40, guard: 'covers +0.4% · ticket 13.8 min', complete: '99.2% of services', competing: 'no other change on the lever', overlap: 'no overlapping claim', hash: 'hash 7f3a…c21',
      diffHead: 'Thursday', diff: [['Prep start', '6:30 am', '8:00 am'], ['Prep hours', `${vol(14).toFixed(1)} h`, `${vol(8).toFixed(1)} h`], ['Covers', String(vol(118)), String(vol(118.5))]] },
    accrualDays: 127, septDays: 30, q3Days: 92, octDays: 26 },
  { id: 'wc-close', loc: 'walnut', lever: 'Labour', saves: { role: 'Line cook', people: 1, hours: 6 }, title: `Trim Tuesday close, back of house, by ${vol(6)} hours`, est: 520, outcome: 'limited', bookable: 382, point: 445, lo: 382, hi: 508, since: 'Aug 24', held: '9 weeks', persist: 'Needs upkeep', method: 'Matched control services, 4-week window', limitation: 'Shorter window than policy (4 weeks, not 6)', owner: 'Priya Shah', ledger: [9, null, 382], accrualDays: 64, septDays: 30, q3Days: 38, octDays: 26 },
  { id: 'wc-comps', loc: 'walnut', lever: 'Controls', title: 'Reset the bar comp policy', est: 110, outcome: 'verified', bookable: 88, point: 101, lo: 88, hi: 114, since: 'Sep 28', held: 'Paused Oct 19', paused: true, reason: 'Comps crossed the control limit on the Oct 17 close, so accrual is paused until they are back inside it.', persist: 'Needs upkeep', method: 'Control chart, 1 false alarm per quarter', owner: 'Priya Shah', ledger: [14, 16, 88], accrualDays: 21, septDays: 3, q3Days: 3, octDays: 18 },
  { id: 'tue-dinner', loc: 'oakland', lever: 'Labour', saves: TUE_TEST_SAVES, title: `Run Tuesday dinner with ${vol(5)} servers, not ${vol(6)}`, est: 300, outcome: 'testing', bookable: 0, point: 288, lo: -40, hi: 610, since: 'Oct 13', held: 'Window closes Nov 3', persist: '—', method: 'Matched control services, 3-week window', checkpoint: 'Checkpoint 1 of 2 passed', owner: 'Maria Reyes', closes: 'Nov 3', progress: 55, scope: { lever: 'Labour', day: 'Tue', meal: 'dinner' } },
  { id: 'salmon-plate', loc: 'oakland', lever: 'Menu', title: 'Trim the salmon plate cost', est: 70, outcome: 'data', bookable: 0, point: null, since: 'Oct 6', held: 'Quarantined', persist: '—', method: 'Recipe-cost delta × units', reason: 'Recipe costs are out of date. We can\'t tell what the plate costs now.', owner: 'Maria Reyes', unblockedBy: 'recipes' },
  { id: 'oak-pars', loc: 'oakland', lever: 'Inventory', title: 'Cut Monday prep pars by 15%', est: 55, outcome: 'testing', bookable: 0, point: 41, lo: -18, hi: 96, since: 'Oct 19', held: 'Window closes Nov 30', persist: '—', method: 'Usage variance vs 6 matched Mondays (a trial: food used is measured in pounds, never booked)', trial: true, checkpoint: 'Week 1 of 6', owner: 'Marcus Rivera', closes: 'Nov 30', progress: 15 },
  { id: 'oak-wine', loc: 'oakland', lever: 'Menu', title: 'Feature the house red by the glass', est: 60, outcome: 'directional', bookable: 0, point: 22, since: 'Aug 31', held: 'Closed Oct 12', persist: '—', method: 'Difference-in-differences vs 5 comparable drinks', ciLo: -9, ciHi: 53, reason: 'Glasses rose, but the interval crosses zero ({ci}). No claim.', owner: 'Marcus Rivera' },
  { id: 'oak-brunch', loc: 'oakland', lever: 'Throughput', title: 'Seat the 7:30 Saturday rush in two waves', est: 80, outcome: 'inconclusive', bookable: 0, point: 35, since: 'Aug 1', held: 'Closed Sep 12', persist: '—', method: 'Matched control services', have: 4, need: 10, reason: 'Only {have} full-room intervals in the window; the design needed {need}. Says nothing about whether waves work.', owner: 'Marcus Rivera' },
  { id: 'bk-friday', loc: 'berkeley', lever: 'Labour', saves: { role: 'Server', people: 1, hours: 6 }, title: VOLUME === 1 ? 'Cut one Friday dinner server' : `Cut ${VOLUME} Friday dinner servers`, est: 210, outcome: 'reversed', bookable: 0, point: 185, removed: 555, since: 'Aug 3', held: 'Reversed Aug 24', persist: '—', method: 'Matched control services', guardMin: 52, observedMin: 54, reason: 'Table turns breached the {guardMin}-minute guardrail ({observedMin} min observed). {removed} removed from every figure, back to {since}.', owner: 'Maria Reyes', ledger: [6, 8, -185] },
  { id: 'bk-expo', loc: 'berkeley', lever: 'Throughput', title: 'Coach the Thursday expo hand-off', est: 90, outcome: 'inconclusive', bookable: 0, point: 64, since: 'Sep 21', held: 'Closed Oct 19', persist: '—', method: 'Matched control services', have: 4, need: 9, reason: 'Underpowered. The design needed {need} comparable services and had {have}. This says nothing about whether coaching works.', owner: 'Devon Clarke' },
  { id: 'bk-lunch', loc: 'berkeley', lever: 'Labour', saves: { role: 'Server', people: 1, hours: 5 }, title: VOLUME === 1 ? 'Monday lunch with one server fewer' : `Monday lunch with ${VOLUME} servers fewer`, est: 70, outcome: 'testing', bookable: 0, point: 52, lo: -8, hi: 112, since: 'Oct 12', held: 'Window closes Nov 9', persist: '—', method: 'Matched control services, 4-week window', checkpoint: 'Week 2 of 4', owner: 'Devon Clarke', closes: 'Nov 9', progress: 50, scope: { lever: 'Labour', day: 'Mon', meal: 'lunch' } },
  { id: 'bk-tickets', loc: 'berkeley', lever: 'Kitchen', title: 'Fire appetizers on seat, not on order', est: 45, outcome: 'data', bookable: 0, point: null, since: 'Oct 5', held: 'Quarantined', persist: '—', method: 'Ticket time vs 6 matched services', reason: 'The kitchen display stopped exporting on Oct 21. No ticket times, no test.', owner: 'Devon Clarke' },
  { id: 'bk-happy', loc: 'berkeley', lever: 'Menu', title: 'Move happy hour from 3–5 to 4–6', est: 75, outcome: 'directional', bookable: 0, point: 48, since: 'Aug 17', held: 'Closed Sep 28', persist: '—', method: 'Difference-in-differences vs Oakland and Walnut Creek', ciLo: -21, ciHi: 117, reason: 'Bar sales rose, but the interval crosses zero ({ci}). No claim; it raises the prior for timing moves.', owner: 'Devon Clarke' },
  { id: 'wc-club', loc: 'walnut', lever: 'Menu', title: 'Trim the club sandwich portion', est: 50, outcome: 'directional', bookable: 0, point: 41, since: 'Sep 14', held: 'Closed Oct 12', persist: '—', method: 'Difference-in-differences vs 6 comparable items', ciLo: -12, ciHi: 94, reason: 'Moved the right way, but the interval crosses zero ({ci}). No claim; it raises the prior for portion trims.', owner: 'Priya Shah' },
  { id: 'wc-pours', loc: 'walnut', lever: 'Inventory', title: 'Measured pours on well spirits', est: 70, outcome: 'testing', bookable: 0, point: 60, lo: -5, hi: 125, since: 'Oct 19', held: 'Window closes Nov 30', persist: '—', method: 'Pour variance vs 6 matched weeks (a trial: pours are measured in ounces, never booked)', trial: true, checkpoint: 'Week 1 of 6', owner: 'Priya Shah', closes: 'Nov 30', progress: 15 },
  { id: 'wc-romaine', loc: 'walnut', lever: 'Purchasing', title: 'Switch romaine to a second supplier', est: 85, outcome: 'ended', bookable: 0, point: 64, since: 'Sep 7', held: 'Stopped Sep 21', persist: '—', method: 'Invoice unit price vs group contract (a trial: supplier changes are never booked)', reason: 'Stopped after two weeks: quality complaints on the Caesar doubled (the limit is 1.5×). Back on Valley Greens. Nothing was booked, so nothing was taken back.', owner: 'Priya Shah' },
];

/* Each packet's dollars at VOLUME (estimates, measured effects, intervals and
   ledger amounts); weeks, days, counts of services and minutes stay as written. */
const PROOF_MONEY = ['est', 'bookable', 'point', 'lo', 'hi', 'removed', 'ciLo', 'ciHi'];
/* A labor change's dollars are the hours it takes off times what those hours are paid (`saves`: the role, the
   people at the base size and each one's hours a week, so VOLUME scales the people). Its measured point is that
   figure; every other dollar on the record (estimate, interval, booked, removed, ledger) keeps its written ratio
   to the point. So $ a week ÷ hours is always the role's pay, never more (the teardown found a trim of 6 hours
   booked at $74 an hour). */
function payOf(role, roomId) { return Math.max(RATE[role], PAY_FLOOR[roomId] ?? 0); }
export function labourSaving(saves, roomId) { return Math.round(vol(saves.people) * saves.hours * payOf(saves.role, roomId)); }
const PROOF = PROOF_BASE.map((p) => {
  const out = { ...p };
  const k = p.saves && p.point ? labourSaving(p.saves, p.loc) / vol(p.point) : 1;
  const money = (v) => Math.round(vol(v) * k);
  PROOF_MONEY.forEach((f) => { if (typeof out[f] === 'number') out[f] = money(out[f]); });
  if (out.ledger) out.ledger = [out.ledger[0], out.ledger[1], money(out.ledger[2])];
  if (out.evidence?.mde != null) out.evidence = { ...out.evidence, mde: money(out.evidence.mde) };
  if (p.saves) out.saves = { ...p.saves, people: vol(p.saves.people), pay: payOf(p.saves.role, p.loc), hoursWeek: vol(p.saves.people) * p.saves.hours };
  return out;
});

/* ------------------------------------------------------------------ the live platform (pilot)
   How a restaurant meets the real platform today: its own Toast connection
   (Standard API), and one change measured by the daily proof loop. A window
   opens when the owner presses Start, freezes a baseline from the four weeks
   before, records a checkpoint every 7 days and closes at day 28. Checkpoint
   values are generated from a stated true effect, a shared drift (what the
   season did to every service) and noise, with their own PRNG so the rest of
   the dataset is untouched. Controls are matched services that didn't change. */
const PILOT_SPEC = {
  oakland: {
    action: 'Stop line-cook overtime on Saturday close', lever: 'Labour', reader: 'overtime',
    metric: 'Line-cook overtime, minutes a week', unit: 'min', direction: 'down',
    baseline: vol(312), effect: vol(-170), drift: vol(24), noise: vol(26), controlNoise: vol(9),
    /* Overtime premium at the line cook's own wage (RATE): $22/h × 0.5 = $11/h, about 18¢ a minute (teardown P2-06). */
    centsPerUnitWeek: (RATE['Line cook'] * 0.5 * 100) / 60, convert: `about ${Math.round((RATE['Line cook'] * 0.5 * 100) / 60)}¢ per minute (the half-time premium on a $${RATE['Line cook']}/h line cook)`,
    controls: 'Line-cook overtime on the other five closes', services: [6, 6, 7, 6],
  },
  berkeley: {
    action: 'Manager sign-off on comps over $25', lever: 'Controls', reader: 'void_comp',
    metric: 'Comps, dollars a week', unit: '$', direction: 'down',
    baseline: vol(640), effect: vol(-118), drift: vol(-22), noise: vol(34), controlNoise: vol(14),
    centsPerUnitWeek: 100, convert: '$1 of comps is $1',
    controls: 'Comps on lunch services, where the rule didn\'t apply', services: [11, 12, 12, 11],
  },
  walnut: {
    action: 'Raise the Margherita Pizza by $1', lever: 'Menu', reader: 'menu_margin', item: 'pizza',
    metric: 'Margin per plate, Margherita Pizza', unit: '$', direction: 'up',
    effect: 0.86, drift: 0.04, noise: 0.11, controlNoise: 0.05,
    controls: 'Margin per plate on the other pizzas', services: [13, 14, 13, 14],
  },
};
const PILOT_START = { iso: '2026-10-06', label: 'Oct 6' };
const PILOT_CHECKPOINT_LABELS = ['Oct 13', 'Oct 20', 'Oct 27', 'Nov 3'];
/** Guardrails set at the room's first window: average check may not fall more than 5%, turn time may not rise more than 15%. */
const PILOT_GUARDRAILS = { avgCheck: { label: 'Average check', maxDropPct: 5 }, turn: { label: 'Turn time', maxRisePct: 15 } };

function buildPilot(id, n, menu, history, staffCount) {
  const rand = mulberry32(31337 + n * 104729);
  const spec = { ...PILOT_SPEC[id] };
  if (spec.item) {
    const dish = menu.find((m) => m.key === spec.item);
    spec.baseline = r2(dish.price - dish.cost);
    spec.centsPerUnitWeek = dish.units * 100;
    spec.convert = `${dish.units} plates a week, so $1 of margin per plate is ${'$'}${dish.units} a week`;
  }
  const sign = spec.direction === 'up' ? 1 : -1;
  const round = spec.unit === '$' && Math.abs(spec.baseline) < 100 ? r2 : r1;
  const checkpoints = PILOT_CHECKPOINT_LABELS.map((date, i) => {
    const drift = spec.drift * (1 + 0.15 * gauss(rand));
    const controlDelta = round(drift + spec.controlNoise * gauss(rand));
    const observed = round(spec.baseline + spec.effect + drift + spec.noise * gauss(rand));
    return { day: (i + 1) * 7, date, observed, controlDelta, services: spec.services[i] };
  });
  /* Guardrail readings: the room's own average check and turn time, weekly. */
  const last = history[history.length - 1];
  const avgCheckBase = r2((last.net / last.covers) * 2.1);
  const turnBase = { oakland: 74, berkeley: 68, walnut: 81 }[id];
  const guard = [0, 1, 2, 3, 4].map(() => ({
    avgCheck: r2(avgCheckBase * (1 + 0.012 * gauss(rand))),
    turn: r1(turnBase * (1 + 0.025 * gauss(rand))),
  }));
  const guid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const v = Math.floor(rand() * 16);
    return (c === 'x' ? v : (v & 0x3) | 0x8).toString(16);
  });
  /* 13 weeks of history pulled at connect: one check per 2.1 covers, and
     about four shifts a week per person on the staff list. */
  const weeks13 = history.slice(-13);
  const checks = Math.round(weeks13.reduce((s, w) => s + w.covers, 0) / 2.1);
  const shifts = staffCount * 4 * weeks13.length;
  return {
    start: PILOT_START, ...spec, sign, checkpoints, windowDays: 28, checkpointEvery: 7,
    guardrails: { ...PILOT_GUARDRAILS, avgCheckBase, turnBase, weekly: guard },
    toast: {
      guid: guid(), host: 'ws-api.toasttab.com', tz: 'America/Los_Angeles',
      connectedAt: 'Sep 14, 10:42 am', backfilledAt: 'Sep 14, 10:58 am', lastSyncAt: '7:00 pm',
      backfill: { weeks: weeks13.length, checks, shifts },
    },
  };
}

/* ------------------------------------------------------------------ lever inputs
   The raw observations each lever's math reads (lib/data/levers.js), the way
   the platform's readers see a room: dinner service-hours (covers and servers
   on the floor), weekly overtime per role, 12 weeks of voids and comps per
   server, each dish's weekly paid price and plates, and how fast tables were
   reseated after a party left a full room. Generated from stated room
   profiles with their own PRNG, so nothing else in the dataset moves. */
const LEVER_SPEC = {
  oakland: {
    covers: [18, 22, 26, 30, 58, 62, 40], scale: 1.0, pace: 5.29, overstaff: { day: 1, extra: 2 },
    ot: { boh: [330, 290, 360, 310], foh: [40, 0, 55, 30], bar: [0, 0, 20, 0] },
    voids: { hot: 'Kayla P.', from: 8, rate: 0.045 }, normRate: 0.012, reseatFast: 0.62,
  },
  berkeley: {
    covers: [16, 18, 22, 26, 48, 52, 36], scale: 0.9, pace: 4.88, overstaff: { day: 3, extra: 1 },
    ot: { boh: [120, 0, 90, 60], foh: [0, 0, 0, 0], bar: [0, 0, 0, 0] },
    voids: { room: true, from: 8, rate: 0.024 }, normRate: 0.011, reseatFast: 0.48,
  },
  walnut: {
    covers: [20, 24, 28, 34, 64, 70, 46], scale: 1.1, pace: 5.61, overstaff: { day: 0, extra: 2 },
    ot: { boh: [260, 240, 300, 280], foh: [80, 60, 90, 70], bar: [30, 0, 40, 20] },
    voids: null, normRate: 0.013, reseatFast: 0.71,
  },
};
const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const HOUR_OF = (label) => { const m = /^(\d{1,2})\s*(am|pm)$/i.exec(String(label).trim()); return m ? (+m[1] % 12) + (m[2].toLowerCase() === 'pm' ? 12 : 0) : null; };
/**
 * Four weeks of hours from the room's schedule: the scheduled servers on, bar
 * the odd call-out (at most one a week-hour, so the usual count is still the
 * schedule's); one week (a different one each hour) had the listed guests, the
 * other three a little fewer. Dinner (4 pm on) and lunch come back apart.
 */
function scheduleHistory(labour, n) {
  const rand = mulberry32(31337 + n * 7919);
  const dinner = [], lunch = [];
  for (const [key, v] of Object.entries(labour || {})) {
    if (!v || !Array.isArray(v.sched)) continue;
    const day = DAY_NAMES.find((d) => d.toLowerCase() === key);
    v.hours.forEach((label, i) => {
      const hour = HOUR_OF(label), busiest = Math.floor(rand() * 4);
      const callOut = rand() < 0.1 ? Math.floor(rand() * 4) : -1;
      for (let w = 0; w < 4; w++) {
        const covers = w === busiest ? v.covers[i] : Math.max(1, Math.round(v.covers[i] * (1 - 0.2 * rand())));
        const servers = w === callOut && w !== busiest ? Math.max(1, v.sched[i] - 1) : v.sched[i];
        (hour >= 16 ? dinner : lunch).push({ week: w, day, hour, covers, servers, parties: Math.max(1, Math.round(covers / (2.2 + 0.6 * rand()))) });
      }
    });
  }
  return { dinner, lunch };
}

/**
 * Servers needed on the Labor page, by the rule Service plans with
 * (servicePlan: the busiest recent week at that meal's measured pace), and
 * the week's short and spare server-hours from them. Nothing here is typed.
 */
function fillSchedule(room) {
  const L = room.labour;
  let short = 0, idle = 0;
  for (const [key, v] of Object.entries(L)) {
    if (!v || !Array.isArray(v.sched)) continue;
    const day = DAY_NAMES.find((d) => d.toLowerCase() === key);
    const plan = { lunch: servicePlan(room, day, null, 'lunch'), dinner: servicePlan(room, day, null, 'dinner') };
    const at = v.hours.map((label) => plan[mealOf(HOUR_OF(label))]);
    v.need = v.hours.map((label, i) => at[i].hours.find((h) => h.hour === HOUR_OF(label)).need);
    v.pace = at.map((p) => p.rate);
    v.sched.forEach((s, i) => { short += Math.max(0, v.need[i] - s); idle += Math.max(0, s - v.need[i]); });
  }
  L.kpis = { idle, short, rate: measuredServiceRate(room.levers.serviceHours).coversPerServerHour };
  return room;
}

function buildLevers(id, n, menu, staff, labour) {
  const rand = mulberry32(90210 + n * 7919);
  const xrand = mulberry32(90211 + n * 7919);
  const base = LEVER_SPEC[id];
  /* Lunch guests and overtime minutes grow with the room; the pace, the voids rate and the turns stay the room's own. */
  const spec = { ...base, covers: base.covers.map(vol), ot: Object.fromEntries(Object.entries(base.ot).map(([k, v]) => [k, v.map(vol)])) };
  /* These draws once made the dinner hours; they are still taken so the voids,
     prices and turns below come out of the stream exactly as before. */
  for (let i = 0; i < 4 * 7 * 5; i++) { gauss(rand); if (rand() < 0.12) rand(); rand(); }
  /* The last four weeks of service, hour by hour, are the schedule the Labor
     page shows: the servers it puts on and, in its busiest week, the guests it
     lists. So Labor, Service, the lever math and Covercast read one set of hours. */
  const { dinner: serviceHours, lunch: scheduledLunch } = scheduleHistory(labour, n);
  // Voids and comps: 12 weeks × each server; the last 4 are "the window".
  /* The base team's servers draw from the lever stream as before; the servers VOLUME adds draw from their own. */
  const servers = staff.filter((s) => s.role === 'Server').map((s) => [s.name, ADDED.has(s) ? xrand : rand]);
  const voidWeeks = [];
  for (let w = 0; w < 12; w++) {
    for (const [name, rnd] of servers) {
      const checks = Math.round(70 + 15 * gauss(rnd));
      const sales = r2(checks * 58 * (1 + 0.05 * gauss(rnd)));
      let rate = spec.normRate * (1 + 0.25 * gauss(rnd));
      if (spec.voids && w >= spec.voids.from && (spec.voids.room || spec.voids.hot === name)) rate = spec.voids.rate * (1 + 0.15 * gauss(rnd));
      voidWeeks.push({ week: w, server: name, checks, sales, exceptions: r2(Math.max(0, rate) * sales) });
    }
  }
  // Weekly paid price and plates, 8 weeks, for every dish with a known
  // elasticity. Two of every three dishes changed price twice (−$1, back).
  const priceHistory = {};
  menu.filter((m) => !m.balancing && m.e != null).forEach((m, i) => {
    const moved = i % 3 !== 2;
    priceHistory[m.key] = Array.from({ length: 8 }, (_, w) => {
      const price = moved && (w === 2 || w === 3 || w === 6) ? m.price - 1 : m.price;
      const units = Math.round(m.units * Math.pow(price / m.price, m.e) * (1 + 0.03 * gauss(rand)));
      return { price, units };
    });
  });
  // Full-room departures over 4 weeks: minutes until that table was reseated (null: not that night).
  const reseatGaps = Array.from({ length: 64 }, () => {
    if (rand() < spec.reseatFast) return r1(2 + 10 * rand());
    return rand() < 0.5 ? r1(16 + 40 * rand()) : null;
  });
  // Seated → departed minutes for Friday dinner tables, and for the room's other dinners.
  const turnBase = { oakland: 78, berkeley: 70, walnut: 84 }[id];
  const turns = Array.from({ length: 160 }, (_, i) => ({ fri: i < 60, min: r1(Math.max(35, (i < 60 ? turnBase + 9 : turnBase) + 13 * gauss(rand))) }));
  const lunch = buildLunch(spec, n);
  /* Lunch the schedule covers (Sunday's open, a lunch-only day) comes from the schedule; the rest from the lunch profile. */
  const onSchedule = new Set(scheduledLunch.map((h) => `${h.day} ${h.hour}`));
  const lunchHours = [...scheduledLunch, ...lunch.hours.filter((h) => !onSchedule.has(`${h.day} ${h.hour}`) && !(labour[h.day.toLowerCase()]?.hours || []).some((l) => HOUR_OF(l) === h.hour))];
  // Pay rates come from the room's own team: the blended rate for overtime, servers' own for a server cut.
  return { wage: blendedRate(staff), serverWage: blendedRate(staff, (p) => isServerRole(p.role)), serviceHours, ot: spec.ot, voidWeeks, priceHistory, reseatGaps, turns, lunchHours, lunchToday: lunch.today };
}

/*
 * Lunch, 11 am–3 pm. Its own random stream so the dinner figures (and every
 * lever built from them) stay exactly where they were. Kept apart from
 * serviceHours for the same reason: the levers read dinner only; the Service
 * page reads both. lunchToday is this Tuesday's lunch, already over at the
 * sample's 7:15 pm, as guests per 15 minutes and servers on.
 */
const LUNCH_SHAPE = [0.7, 1.0, 0.85, 0.4];
const LUNCH_SHARE = 0.8;
const SLOT_WEIGHT = [0.22, 0.27, 0.28, 0.23];
function buildLunch(spec, n) {
  const rand = mulberry32(4242 + n * 104729);
  const covers = (d, h) => Math.max(1, Math.round(spec.covers[d] * spec.scale * LUNCH_SHARE * LUNCH_SHAPE[h] * (1 + 0.14 * gauss(rand))));
  const staffFor = (d) => Math.max(2, Math.ceil((spec.covers[d] * spec.scale * LUNCH_SHARE) / 11.5) + (d === spec.overstaff.day ? Math.min(1, spec.overstaff.extra) : 0));
  const hours = [];
  for (let w = 0; w < 4; w++) {
    for (let d = 0; d < 7; d++) {
      for (let h = 0; h < LUNCH_SHAPE.length; h++) {
        const c = covers(d, h);
        const jitter = rand() < 0.1 ? (rand() < 0.5 ? -1 : 1) : 0;
        hours.push({ week: w, day: DAY_NAMES[d], hour: 11 + h, covers: c, servers: Math.max(1, staffFor(d) + jitter), parties: Math.max(1, Math.round(c / (2.1 + 0.6 * rand()))) });
      }
    }
  }
  const tue = 1;
  const slots = [];
  for (let h = 0; h < LUNCH_SHAPE.length; h++) {
    const c = covers(tue, h);
    let left = c;
    SLOT_WEIGHT.forEach((wt, i) => { const v = i === 3 ? left : Math.min(left, Math.round(c * wt)); slots.push(v); left -= v; });
  }
  return { hours, today: { day: DAY_NAMES[tue], start: 11 * 60, slots, servers: staffFor(tue) } };
}

/* ------------------------------------------------------------------ staff, shift by shift (the Staff page)
   What a POS records about each person, summed by week and service, for the
   last 13 weeks: hours, sales, guests, checks, items, starters, desserts,
   drinks, tips, table minutes, giveaways, cancellations after the kitchen,
   refunds and late clock-ins. Its own random stream, so nothing else in the
   sample moves. The last 4 weeks add up exactly to each person's 28-day totals
   in `staff`, the latest week's hours to their hours this week, and the
   sellers' guests to the room's covers, so Staff, Labor and Giveaways agree.
   Stored as columns and rows to keep the copy each account gets small. */
export const STAFF_SLOTS = ['lunch', 'dinner', 'peak', 'weekend']; // weekday lunch · Mon–Thu dinner · Fri–Sat dinner · weekend day and Sun dinner
export const STAFF_COLS = ['p', 'w', 'slot', 'shifts', 'hours', 'sales', 'guests', 'checks', 'items', 'starters', 'desserts', 'drinks', 'tips', 'tableMin', 'comps', 'disc', 'voids', 'refunds', 'noReason', 'late', 'ot'];
const SLOT_HOURS = [4.5, 6, 7, 6];
const SLOT_PACE = [0.72, 0.95, 1.4, 1.08]; // sales per hour against an average shift
const SLOT_SPEND = [0.8, 1, 1.08, 0.95]; // spend per guest
const SLOT_TABLE = [0.8, 1, 1.12, 0.95]; // minutes a table stays
const SLOT_DESSERT = [0.55, 1, 1.2, 1.05];
const MIX = { sell: [0.24, 0.34, 0.27, 0.15], floor: [0.25, 0.33, 0.27, 0.15], kitchen: [0.25, 0.33, 0.27, 0.15] };
/* The sample's people with a story the Staff page should find (by name, or by
   position among the room's generated servers / bartenders). */
const STAFF_STORY = {
  oakland: {
    'Sam O.': { mix: [0.62, 0.3, 0.03, 0.05] }, // looks slow in the POS report; works weekday lunches
    'Kayla P.': { voidsBefore: 0.3 }, // cancellations after the kitchen jumped in the last 4 weeks
    'Rina D.': { blank: 0.46, peakTilt: 1.3 }, // the top seller, whose giveaways are also high
    'server:0': { dessert: 0.05 }, // rarely offers dessert
    'server:1': { start: 11, perWeek: 3 }, // new: two weeks in
    'server:2': { mix: [0.2, 0.68, 0.04, 0.08], upsell: 1.08 }, // strong, almost never on a Friday or Saturday
    'server:3': { before: 1.3 }, // slipped over the last month
    'server:4': { mix: [0.92, 0.08, 0, 0] }, // looks slow in the POS report; works almost only weekday lunches
    'bartender:0': { late: 0.32 },
  },
  berkeley: {
    team: { dessert: 0.5 }, // every server here is light on desserts: a team habit
    'server:2': { before: 0.78 }, // getting better
    'server:4': { starter: 0.11 },
  },
  walnut: {
    'Dani K.': { compsBefore: 0.35, blank: 0.5 }, // the bartender behind the comp excursions
    'server:0': { upsell: 1.12, tip: 0.215 },
    'server:5': { mix: [0.06, 0.22, 0.58, 0.14] }, // top number, resting on Friday and Saturday nights
  },
};
function buildStaffShifts(id, n, staff, anchor) {
  const rand = mulberry32(6060 + n * 15485863);
  const story = STAFF_STORY[id] || {};
  const kindOf = (s) => (s.sales > 0 ? 'sell' : s.role === 'Host' || s.role === 'Busser' ? 'floor' : 'kitchen');
  const gen = { Server: 0, Bartender: 0 };
  const originals = new Set(ORIGINAL_FOH.map((p) => p.name));
  const traits = staff.map((s) => {
    const kind = kindOf(s);
    let pos = null;
    if (kind === 'sell' && !originals.has(s.name) && !s.renamed && s.name !== 'Dani K.') pos = `${s.role.toLowerCase()}:${gen[s.role]++}`;
    const t = { kind, mix: MIX[kind], upsell: 1 + 0.05 * gauss(rand), dessert: 0.16 * (1 + 0.18 * gauss(rand)), starter: 0.27 * (1 + 0.15 * gauss(rand)), drink: (s.role === 'Bartender' ? 1.7 : 0.85) * (1 + 0.12 * gauss(rand)), tip: 0.185 + 0.012 * gauss(rand), table: (s.role === 'Bartender' ? 46 : 74) * (1 + 0.07 * gauss(rand)), late: 0.035 + 0.02 * rand(), blank: 0.1 + 0.05 * rand(), start: 0, perWeek: null, before: 1, voidsBefore: 1, compsBefore: 1, peakTilt: 1 };
    /* Part-timers (Oakland's 11 beyond the original six): two shorter shifts a week, mostly lunches and weekends. */
    if (s.partTime) Object.assign(t, { perWeek: 2, mix: [0.42, 0.24, 0.16, 0.18] });
    if (kind === 'sell' && s.role === 'Server') Object.assign(t, story.team?.dessert ? { dessert: t.dessert * story.team.dessert } : {});
    Object.assign(t, story[s.name] || {}, pos ? story[pos] || {} : {});
    if (t.peakTilt !== 1) { const m = [...t.mix]; m[2] *= t.peakTilt; const k = m.reduce((a, b) => a + b, 0); t.mix = m.map((x) => x / k); }
    return t;
  });
  const pick = (mix) => { let u = rand(), i = 0; while (i < 3 && u > mix[i]) { u -= mix[i]; i++; } return i; };
  /* Shifts and hours: 13 weeks, the latest week exactly this week's hours. */
  const cells = []; // [{ p, w, slot, shifts, hours }]
  staff.forEach((s, p) => {
    const t = traits[p];
    for (let w = t.start; w < 13; w++) {
      const target = w === 12 ? s.hours : Math.max(4, s.hours * (1 + 0.08 * gauss(rand)));
      const list = [];
      let h = 0;
      while (t.perWeek ? list.length < t.perWeek : h < target - 1.5 || !list.length) { const sl = pick(t.mix); list.push(sl); h += SLOT_HOURS[sl]; }
      const k = target / h;
      const bySlot = new Map();
      list.forEach((sl) => { const c = bySlot.get(sl) || { p, w, slot: sl, shifts: 0, hours: 0 }; c.shifts += 1; c.hours += SLOT_HOURS[sl] * k; bySlot.set(sl, c); });
      const wk = [...bySlot.values()].sort((a, b) => a.slot - b.slot);
      const sumH = wk.reduce((a, c) => a + c.hours, 0);
      wk.forEach((c) => { c.hours = r2(c.hours); });
      wk[wk.length - 1].hours = r2(wk[wk.length - 1].hours + (w === 12 ? s.hours : sumH) - wk.reduce((a, c) => a + c.hours, 0));
      wk.forEach((c) => { c.late = 0; for (let i = 0; i < c.shifts; i++) if (rand() < t.late) c.late += 1; });
      const total = wk.reduce((a, c) => a + c.hours, 0);
      wk.forEach((c, i) => { c.ot = i === wk.length - 1 ? r2(Math.max(0, total - 40)) : 0; });
      cells.push(...wk);
    }
  });
  /* Money: the last 4 weeks share out each person's 28-day totals; earlier weeks run at their own rate. */
  const exact = (list, total, weight) => {
    const ws = list.map(weight); const sw = ws.reduce((a, b) => a + b, 0) || 1;
    list.forEach((c, i) => { c._v = r2((total * ws[i]) / sw); });
    if (list.length) list[list.length - 1]._v = r2(list[list.length - 1]._v + total - list.reduce((a, c) => a + c._v, 0));
    return list.map((c) => c._v);
  };
  staff.forEach((s, p) => {
    const t = traits[p];
    const mine = cells.filter((c) => c.p === p);
    const recent = mine.filter((c) => c.w >= 9), before = mine.filter((c) => c.w < 9);
    mine.forEach((c) => { c.sales = 0; c.comps = 0; c.disc = 0; c.voids = 0; c.refunds = 0; c.noReason = 0; });
    if (t.kind !== 'sell' || !recent.length) return;
    const noise = new Map(mine.map((c) => [c, 1 + 0.06 * gauss(rand)]));
    exact(recent, s.sales, (c) => c.hours * SLOT_PACE[c.slot] * noise.get(c)).forEach((v, i) => { recent[i].sales = v; });
    const paceUnits = recent.reduce((a, c) => a + c.hours * SLOT_PACE[c.slot], 0);
    const rate = s.sales / paceUnits;
    before.forEach((c) => { c.sales = r2(c.hours * SLOT_PACE[c.slot] * rate * t.before * noise.get(c)); });
    [['comps', s.comps, t.compsBefore], ['disc', s.disc, 1], ['voids', s.postVoid, t.voidsBefore]].forEach(([k, total, was]) => {
      exact(recent, total, (c) => c.sales * Math.max(0.2, 1 + 0.3 * gauss(rand))).forEach((v, i) => { recent[i][k] = v; });
      before.forEach((c) => { c[k] = r2(Math.max(0, (total / s.sales) * was * c.sales * (1 + 0.3 * gauss(rand)))); });
    });
    mine.forEach((c) => {
      c.refunds = r2(c.sales * 0.0016 * rand() * 2);
      c.noReason = r2((c.comps + c.disc) * Math.min(0.95, Math.max(0, t.blank * (1 + 0.25 * gauss(rand)))));
      c.tips = r2(c.sales * Math.max(0.1, t.tip + 0.008 * gauss(rand)));
    });
  });
  /* Guests: spend per guest by person and service, scaled so the sellers' last 4 weeks seat the room's covers. */
  const sellCells = cells.filter((c) => traits[c.p].kind === 'sell');
  const spend = (c) => traits[c.p].upsell * SLOT_SPEND[c.slot] * (staff[c.p].role === 'Bartender' ? 0.62 : 1);
  const recentSell = sellCells.filter((c) => c.w >= 9);
  const K = recentSell.reduce((a, c) => a + c.sales / spend(c), 0) / (anchor.covers * 4);
  sellCells.forEach((c) => { c.guests = Math.max(1, Math.round(c.sales / (spend(c) * K))); });
  const drift = anchor.covers * 4 - recentSell.reduce((a, c) => a + c.guests, 0);
  const big = recentSell.reduce((m, c) => (c.guests > m.guests ? c : m), recentSell[0]);
  if (big) big.guests += drift;
  cells.forEach((c) => {
    const t = traits[c.p];
    if (t.kind !== 'sell') { Object.assign(c, { guests: 0, checks: 0, items: 0, starters: 0, desserts: 0, drinks: 0, tips: 0, tableMin: 0 }); return; }
    const party = staff[c.p].role === 'Bartender' ? 1.5 : c.slot === 0 ? 1.9 : 2.4;
    c.checks = Math.max(1, Math.round(c.guests / (party * (1 + 0.05 * gauss(rand)))));
    c.items = Math.round(c.guests * 2.3 * t.upsell ** 1.5 * (1 + 0.05 * gauss(rand)));
    c.starters = Math.round(c.guests * Math.max(0.02, t.starter * (1 + 0.1 * gauss(rand))));
    c.desserts = Math.round(c.guests * Math.max(0.01, t.dessert * SLOT_DESSERT[c.slot] * (1 + 0.12 * gauss(rand))));
    c.drinks = Math.round(c.guests * Math.max(0.1, t.drink * (1 + 0.08 * gauss(rand))));
    c.tableMin = Math.round(c.checks * t.table * SLOT_TABLE[c.slot] * (1 + 0.05 * gauss(rand)));
  });
  cells.sort((a, b) => a.p - b.p || a.w - b.w || a.slot - b.slot);
  return {
    weeks: 13,
    slots: STAFF_SLOTS,
    names: staff.map((s) => [s.name, s.role]),
    cols: STAFF_COLS,
    rows: cells.map((c) => STAFF_COLS.map((k) => c[k] ?? 0)),
  };
}

/* ------------------------------------------------------------------ the dataset */
/* The sample group's September close: what its books showed for each claim
   (QuickBooks, the group controller's ledger). These are the books' own
   figures, the only typed money in the package; every operational figure is
   computed from the verification packets (lib/data/sample-close.js). */
const CLOSE = {
  period: '2026-09', approvedOn: '2026-10-27',
  gl: { 'thu-prep': '6020 Hourly labor, BOH', 'wc-close': '6020 Hourly labor, BOH', 'wc-comps': '4090 Comps and discounts', 'bk-friday': '6010 Hourly labor, FOH' },
  books: {
    // Sep claim for the trimmed close (its own bookable rate, typed here as the books showed it): $1,457 = $1,269 on the books + $131 timing + $57 (2 overtime hours at time and a half).
    'wc-close': { ledger: 1269, timing: 131, variance: 57, varianceNote: '2 unscheduled overtime hours, Sep 14' },
    'thu-prep': { ledger: vol(416) },
  },
};

/** A room's hand-written content at VOLUME: channel sales and refunds, counts,
 * guests and servers on each hour, tonight's pacing and the dollars at stake
 * scale; times, prices and words stay as written. */
function atVolume(c) {
  const out = structuredClone(c);
  out.channels.forEach((ch) => { ch.sales = vol(ch.sales); ch.refunds = vol(ch.refunds); });
  out.counts.forEach((ct) => { ct.open = vol(ct.open); ct.close = vol(ct.close); ct.received = vol(ct.received); });
  Object.values(out.labour).forEach((v) => {
    if (!v || !Array.isArray(v.sched)) return;
    v.sched = v.sched.map(vol); v.covers = v.covers.map(vol);
  });
  /* A schedule draft moves VOLUME servers where the base room moved one; a named person's change stays theirs. */
  (out.labour.draft?.changes || []).forEach((ch) => { if (!ch.name) { const step = ch.to - ch.from; ch.from = vol(ch.from); ch.to = ch.from + (ch.from ? vol(step) : step); } });
  out.service.comp = out.service.comp.map(vol); out.service.actual = out.service.actual.map(vol);
  out.service.tiles = out.service.tiles.map((t) => (t[0] === 'Servers on' ? [t[0], String(vol(+t[1]))] : t));
  Object.values(out.feeds).forEach((f) => { if (typeof f[2] === 'number') f[2] = vol(f[2]); });
  out.bankedPerHour = vol(out.bankedPerHour);
  return out;
}

export function buildSeed() {
  const rooms = {};
  ROOM_IDS.forEach((id, n) => {
    const rand = mulberry32(20261027 + n * 7919);
    const a = ANCHOR[id];
    const menu = buildMenu(id);
    const content = atVolume(CONTENT[id]);
    const foh = id === 'oakland' ? null : { postVoid: vol(FOH_4WK[id].postVoid), comps: vol(FOH_4WK[id].comps), disc: vol(FOH_4WK[id].disc), sales: 0 };
    /* Weekly exceptions from staff; gross = net + comps + discounts. */
    const staff4wk = id === 'oakland'
      ? { comps: vol(ORIGINAL_FOH.reduce((s, p) => s + p.comps, 0) + OAK_REST.comps), disc: vol(ORIGINAL_FOH.reduce((s, p) => s + p.disc, 0) + OAK_REST.disc) }
      : { comps: foh.comps, disc: foh.disc };
    const gross = a.net + (staff4wk.comps + staff4wk.disc) / 4;
    if (id !== 'oakland') fitVolumes(menu, gross, ROOM_MENU[id].over);
    balanceMenu(menu, gross, a.food);
    if (foh) foh.sales = a.net * 4;
    const schedHours = Object.values(content.labour || {}).reduce((t, v) => t + (v && Array.isArray(v.sched) ? v.sched.reduce((a, b) => a + (b || 0), 0) : 0), 0);
    const staff = buildStaff(id, rand, foh, a.labour, schedHours);
    const invoices = buildInvoices(id, rand);
    const wcm = menu.reduce((s, m) => s + (m.price - m.cost) * m.units, 0) / menu.reduce((s, m) => s + m.units, 0);
    const excNow = (staff.reduce((s, p) => s + p.postVoid + p.comps + p.disc, 0) / 4 / a.net) * 100;
    const history = buildHistory(id, rand, a, wcm, excNow);
    /* Counts for the generated rooms: received from invoices, close set so the
       usage gap matches the room's stated gap. Oakland's are the originals. */
    const counts = content.counts.map((c) => {
      if (id === 'oakland') return { ...c };
      const inv = invoices.find((r) => r.item === c.item);
      const theo = theoreticalUsage(menu, c.item);
      const want = theo * (1 + c.gap);
      /* Use the invoice quantity when it's a plausible match for usage; otherwise the SKU also feeds dishes outside the recipe map. */
      const received = inv && inv.q1 > want * 0.85 && inv.q1 < want * 1.15 ? inv.q1 : r1(want + c.close - c.open);
      const close = r2(c.open + received - theo * (1 + c.gap));
      return { ...c, received, close, cost: c.cost ?? (inv ? inv.p1 : 0) };
    });
    rooms[id] = {
      id, profile: LOCS.find((l) => l.id === id), anchor: { ...a },
      menu, invoices, packBuys: buildPackBuys(id), staff, history, counts,
      deliveries: (DELIVERIES[id] || []).map((r) => ({ ...r, billed: vol(r.billed), received: r1(vol(r.received)) })),
      channels: content.channels.map((c) => ({ ...c })), waste: content.waste.map((w) => ({ ...w })),
      tickets: content.tickets, labour: structuredClone(content.labour), service: content.service,
      queue: content.queue, alarms: content.alarms, areas: content.areas,
      feeds: content.feeds, autonomy: content.autonomy, managerHours: content.managerHours, bankedPerHour: content.bankedPerHour,
      candidates: CANDIDATES[id],
      pilot: buildPilot(id, n, menu, history, staff.length),
      levers: buildLevers(id, n, menu, staff, content.labour),
      staffShifts: buildStaffShifts(id, n, staff, a),
    };
    fillSchedule(rooms[id]);
  });
  return { version: 1, now: NOW, locs: LOCS, vendors: VENDORS, recipes: RECIPES, weeks: HISTORY_WEEKS, ledgerWeeks: LEDGER_WEEKS, matchedWeeks: MATCHED_WEEKS, rooms, proof: PROOF.map((p) => ({ ...p })), close: CLOSE, originals: { menu: ORIGINAL_15 } };
}

/** Σ plates × recipe quantity, over 28 days. */
export function theoreticalUsage(menu, sku) {
  let q = 0;
  menu.forEach((m) => {
    (RECIPES[m.key] || []).forEach(([s, qty]) => { if (s === sku) q += m.units * 4 * qty; });
  });
  return q;
}

/** The one shared seed. Built once per process. */
export const SEED = buildSeed();
