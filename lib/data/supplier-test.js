/**
 * Proving a supplier price: what one item (or the few asked about together)
 * costs a week, read from the room's own dated invoices and checked deliveries.
 *
 * The figure is each item's price that week times the amount the room usually
 * buys, frozen when the test starts, so buying less is never counted as paying
 * less. Rules, each one erring against the claim:
 *  - Whatever the same supplier raised on the room's other items is added
 *    back (a discount on chicken paid for by dearer eggs is no saving), beyond
 *    what every other supplier's prices did.
 *  - The comparison is the room's items from other suppliers (all its other
 *    items when it has too few), at least MARKET_MIN of them. A market that fell
 *    is taken out of the result; one that rose is never credited to the change.
 *  - A week reads only when an invoice from any supplier is dated in it. An
 *    item not bought that week keeps its last price for up to CARRY_WEEKS.
 *  - The same item means the same name and the same unit: a case is never
 *    compared with a pound.
 *
 * Pure. lib/data/readers.js reads the series; server/proof.ts freezes the
 * basket with the test's baseline.
 */
const DAY = 864e5;
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const at = (d) => Date.parse(`${d}T00:00:00Z`);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const sum = (a) => a.reduce((t, x) => t + x, 0);
const r4 = (x) => Math.round(x * 1e4) / 1e4;

/** Weeks an item keeps its last price when none was bought. */
export const CARRY_WEEKS = 2;
/** Several items in one test are named together, as the test keeps them. */
export const ITEM_JOIN = '; ';
export const itemsOf = (names) => String(names ?? '').split(ITEM_JOIN.trim()).map((x) => x.trim()).filter(Boolean).slice(0, 5);
/** Other items a comparison needs: one or two items' prices say nothing about a market. */
export const MARKET_MIN = 3;
/** Items kept in a frozen basket, dearest first. */
const BASKET_MAX = 40;
/** Weeks before the start the usual price and amount are read over, as every test's baseline is. */
const BASE_WEEKS = 4;
const WEEKS = 26;

/**
 * The room's dated purchase lines, one shape for both sources: deliveries
 * checked at the door and invoice lines with a date. A line in both is one
 * purchase (the checked delivery). An invoice line with no invoice number is a
 * period's price list: its amount covers 28 days, not one delivery.
 * @param {any} room an applied room @param {{ own?: boolean }} [opts] own: only lines the room itself entered
 * @returns {{ date: string, item: string, key: string, vendor: string, unit: string, price: number, qty: number, period: boolean }[]}
 */
export function purchaseLines(room, { own = false } = {}) {
  const checked = !own || room?.deliveriesOwn ? room?.deliveries || [] : [];
  const billOf = (r) => `${norm(r.vendor)}|${norm(r.invoice)}`;
  const numbered = (r) => r.invoice != null && String(r.invoice).trim() !== '';
  const seen = new Set(checked.map(billOf));
  const rows = [
    ...checked.map((r) => ({ r, price: Number(r.price), qty: Number(r.billed), period: false })),
    ...(room?.invoiceRows || []).filter((r) => !numbered(r) || !seen.has(billOf(r))).map((r) => ({ r, price: Number(r.unit_price), qty: Number(r.qty), period: !numbered(r) })),
  ].filter(({ r, price, qty }) => ISO.test(String(r.date ?? '')) && price > 0 && qty > 0 && norm(r.item))
    .map(({ r, price, qty, period }) => ({ date: String(r.date), item: String(r.item).trim(), key: `${norm(r.item)}|${norm(r.unit || 'each')}`, vendor: String(r.vendor ?? '').trim(), unit: r.unit || 'each', price, qty, period }));
  // An item with real invoice lines is read from those alone.
  const billed = new Set(rows.filter((l) => !l.period).map((l) => l.key));
  return rows.filter((l) => !l.period || !billed.has(l.key)).sort((a, b) => a.date.localeCompare(b.date));
}

/** The price of one item in the week ending `weekEnd`: that week's average by amount, else its last price up to CARRY_WEEKS back. Null when neither. */
function priceIn(lines, weekEnd) {
  for (let back = 0; back <= CARRY_WEEKS; back++) {
    const to = iso(at(weekEnd) - back * 7 * DAY), from = iso(at(to) - 6 * DAY);
    const wk = lines.filter((l) => l.date >= from && l.date <= to);
    if (wk.length) return sum(wk.map((l) => l.price * l.qty)) / sum(wk.map((l) => l.qty));
  }
  return null;
}
const groupByItem = (lines) => { const m = new Map(); for (const l of lines) { if (!m.has(l.key)) m.set(l.key, []); m.get(l.key).push(l); } return m; };

/** An item's usual price and weekly amount over the four weeks ending `start`. Null when it was not bought in them. */
function usual(lines, start) {
  const from = iso(at(start) - (BASE_WEEKS * 7 - 1) * DAY);
  const mine = lines.filter((l) => l.date >= from && l.date <= start);
  if (!mine.length) return null;
  const weeks = [0, 1, 2, 3].map((k) => priceIn(lines, iso(at(start) - k * 7 * DAY))).filter((x) => x != null);
  const bought = mine.filter((l) => !l.period);
  // A period's list already covers 28 days: its newest line is the amount, never added to the others.
  const qty = bought.length ? sum(bought.map((l) => l.qty)) / BASE_WEEKS : mine[mine.length - 1].qty / BASE_WEEKS;
  return { base: r4(sum(weeks) / weeks.length), qty: r4(qty) };
}

/**
 * What a test freezes: the items, their usual amounts and prices, the same
 * suppliers' other items and the comparison's. Null when an item has no dated
 * price in the four weeks before the start.
 * @param {any} room @param {string} names the item as on the invoice, or a few joined with ITEM_JOIN @param {string} start YYYY-MM-DD @param {{ own?: boolean }} [opts]
 */
export function supplierBasket(room, names, start, { own = false } = {}) {
  const items = itemsOf(names);
  if (!items.length || !ISO.test(String(start))) return null;
  const by = groupByItem(purchaseLines(room, { own }).filter((l) => l.date <= start));
  const newest = (ls) => ls[ls.length - 1];
  const mine = [];
  for (const item of items) {
    const ls = [...by.values()].filter((x) => norm(x[0].item) === norm(item)).sort((a, b) => newest(b).date.localeCompare(newest(a).date))[0];
    const u = ls && usual(ls, start);
    if (!u) return null;
    mine.push({ key: ls[0].key, item: newest(ls).item, unit: newest(ls).unit, vendor: newest(ls).vendor, ...u });
  }
  const asked = new Set(mine.map((m) => norm(m.item))), vendors = new Set(mine.map((m) => norm(m.vendor)));
  const rest = [...by.values()].filter((ls) => !asked.has(norm(ls[0].item)))
    .map((ls) => ({ key: ls[0].key, vendor: norm(newest(ls).vendor), ...(usual(ls, start) || { base: 0, qty: 0 }) }))
    .filter((x) => x.base > 0 && x.qty > 0).sort((a, b) => b.base * b.qty - a.base * a.qty);
  const slim = (list) => list.slice(0, BASKET_MAX).map(({ key, base, qty }) => ({ key, base, qty }));
  const same = rest.filter((x) => vendors.has(x.vendor)), others = rest.filter((x) => !vendors.has(x.vendor));
  return { start, items: mine, same: slim(same), market: slim(others.length >= MARKET_MIN ? others : rest) };
}

/** How the comparison's prices stand against their usual, in the week ending `weekEnd`: 1 is unchanged. Null below MARKET_MIN items. */
function marketAt(basket, by, weekEnd) {
  const rows = basket.market.map((m) => ({ m, p: priceIn(by.get(m.key) || [], weekEnd) })).filter((x) => x.p != null);
  if (rows.length < MARKET_MIN) return null;
  const w = sum(rows.map(({ m }) => m.base * m.qty));
  return sum(rows.map(({ m, p }) => (p / m.base) * m.base * m.qty)) / w;
}

/** The week ends a basket is read at: every seventh day either side of its start, up to `end`. */
function weekEnds(basket, end) {
  const out = [];
  for (let k = -(WEEKS - 1); ; k++) { const d = iso(at(basket.start) + k * 7 * DAY); if (d > end || k > WEEKS * 2) break; out.push(d); }
  return out;
}
const boughtIn = (lines, weekEnd) => { const from = iso(at(weekEnd) - 6 * DAY); return new Set(lines.filter((l) => l.date >= from && l.date <= weekEnd).map((l) => l.date)).size; };

/**
 * The items' cost a week at the usual amount, plus what the supplier added on
 * the room's other items. `services` is the days with an invoice that week.
 * @returns {{ weekEnd: string, value: number, services: number }[]}
 */
export function supplierSeries(room, basket, end, { own = false } = {}) {
  if (!basket || !end) return [];
  const lines = purchaseLines(room, { own }), by = groupByItem(lines);
  return weekEnds(basket, end).flatMap((weekEnd) => {
    const services = boughtIn(lines, weekEnd);
    const prices = basket.items.map((m) => (services ? priceIn(by.get(m.key) || [], weekEnd) : null));
    if (prices.some((p) => p == null)) return [];
    const market = Math.max(1, marketAt(basket, by, weekEnd) ?? 1);
    const added = weekEnd <= basket.start ? 0 : Math.max(0, sum(basket.same.map((s) => { const p = priceIn(by.get(s.key) || [], weekEnd); return p == null ? 0 : (p - s.base * market) * s.qty; })));
    return [{ weekEnd, value: Math.round((sum(prices.map((p, i) => p * basket.items[i].qty)) + added) * 100) / 100, services }];
  });
}

/** The comparison's price level each week (100 is usual). After the start a rise reads as 100: it never adds to the result. */
export function supplierControl(room, basket, end, { own = false } = {}) {
  if (!basket || !end) return [];
  const lines = purchaseLines(room, { own }), by = groupByItem(lines);
  return weekEnds(basket, end).flatMap((weekEnd) => {
    const m = boughtIn(lines, weekEnd) ? marketAt(basket, by, weekEnd) : null;
    return m == null ? [] : [{ weekEnd, value: r4((weekEnd > basket.start ? Math.min(1, m) : m) * 100) }];
  });
}

/**
 * The items a test could read today, dearest first: bought in the last four
 * weeks, with a price in at least two weeks. `compared` is false when too few
 * other items carry a price, so a result would be shown and never billed.
 */
export function supplierItems(room, end, { own = false } = {}) {
  if (!end) return [];
  const by = groupByItem(purchaseLines(room, { own }).filter((l) => l.date <= end));
  return [...by.values()].map((ls) => ls[ls.length - 1].item).filter((x, i, a) => a.findIndex((y) => norm(y) === norm(x)) === i)
    .map((item) => ({ item, basket: supplierBasket(room, item, end, { own }) }))
    .filter((x) => x.basket && supplierSeries(room, x.basket, end, { own }).length >= 2)
    .map(({ item, basket }) => ({ item, vendor: basket.items[0].vendor, unit: basket.items[0].unit, weekly: Math.round(basket.items[0].base * basket.items[0].qty), compared: basket.market.length >= MARKET_MIN }))
    .sort((a, b) => b.weekly - a.weekly);
}
