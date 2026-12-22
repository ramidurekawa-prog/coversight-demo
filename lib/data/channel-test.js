/**
 * Proving a delivery price change: what the delivery apps' orders leave the
 * room in a week, after each app's fees and the food in the orders, read from
 * the room's own Toast orders. Boxes and bags cost the same per order before
 * and after, so they are left out of both.
 *
 *   kept per order = (sales - fee% x sales - flat fee x orders - food) / orders
 *   the week's figure = kept per order x the smaller of that week's orders and the usual orders
 *
 * Rules, each one erring against the claim:
 *  - Fees and food costs are frozen when the test starts, so only
 *    what guests ordered and paid moves the figure.
 *  - More orders than usual earn the change nothing (rain, not the price, may
 *    have sent them); fewer orders than usual cost it in full.
 *  - The comparison is what the room's other orders (dine-in and takeout) spend
 *    each, over the same weeks. When everyone spends more that share is taken
 *    out; when everyone spends less it is never credited to the change.
 *  - No commission entered, or food costs for too few of the plates, and there
 *    is no reading: never an assumed fee or cost.
 *
 * Pure. lib/data/readers.js reads the series; server/proof.ts freezes the basket.
 */
const DAY = 864e5;
const norm = (s) => String(s ?? '').trim().toLowerCase();
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const sum = (a) => a.reduce((t, x) => t + x, 0);
const r2 = (x) => Math.round(x * 100) / 100;

const APPS = ['DoorDash', 'Uber Eats'];
/** The share of a week's plates that must have a food cost for the week to be read. */
export const COSTED_MIN = 0.9;
/** Orders a week below which a week's average order says nothing. */
export const ORDERS_MIN = 10;

const rowsOf = (room, own) => (!own || (room?.leversOwn || []).includes('channelWeeks') ? room?.levers?.channelWeeks || [] : []);
const weekEndOf = (end, ago) => iso(Date.parse(`${end}T00:00:00Z`) - ago * 7 * DAY);

/** Why this room can't be read yet, in owner words; null when it can. */
export function channelGap(room, { own = false } = {}) {
  const rows = rowsOf(room, own);
  const used = APPS.filter((a) => rows.some((r) => r.channel === a && r.orders > 0));
  if (!used.length) return 'Load Toast\u2019s item export: it says which plates went out on DoorDash and Uber Eats each week.';
  const feeless = used.filter((a) => { const c = (room.channels || []).find((x) => norm(x.name) === norm(a)); return !c || c.fee == null || (own && !c.feeEntered); });
  if (feeless.length) return `Enter what ${feeless.join(' and ')} charge${feeless.length === 1 ? 's' : ''} you, from your statement, on the Sales channels page.`;
  const costed = costsOf(room);
  const plates = sum(rows.filter((r) => used.includes(r.channel)).map((r) => r.plates || 0));
  const known = sum(rows.filter((r) => used.includes(r.channel)).flatMap((r) => (r.dishes || []).filter(([n]) => costed[norm(n)] != null).map(([, q]) => q)));
  if (!(plates > 0) || known / plates < COSTED_MIN) return 'Add a food cost for the dishes your delivery orders carry, on the Data page.';
  return null;
}
const costsOf = (room) => Object.fromEntries((room.menu || []).filter((m) => !m.balancing && Number.isFinite(m.cost) && !m.costEstimated).map((m) => [norm(m.name), m.cost]));

/** What a test freezes: each app's fees, every delivered dish's food cost, and the usual orders a week. Null when the room can't be read. */
export function channelBasket(room, end, { own = false } = {}) {
  if (!end || channelGap(room, { own })) return null;
  const rows = rowsOf(room, own).filter((r) => APPS.includes(r.channel));
  const costs = costsOf(room);
  const sold = new Set(rows.flatMap((r) => (r.dishes || []).map(([n]) => norm(n))));
  const apps = (room.channels || []).filter((c) => APPS.some((a) => norm(a) === norm(c.name)) && c.fee != null).map((c) => ({ name: c.name, fee: c.fee, flat: c.perOrderFee || 0 }));
  const usual = [0, 1, 2, 3].map((ago) => sum(rows.filter((r) => r.ago === ago).map((r) => r.orders))).filter((x) => x > 0);
  if (!usual.length || !apps.length) return null;
  return { start: end, apps, costs: Object.fromEntries(Object.entries(costs).filter(([n]) => sold.has(n))), orders: r2(sum(usual) / usual.length) };
}

/** Kept a week after fees and food, at no more than the usual orders. @returns {{ weekEnd: string, value: number }[]} oldest first */
export function channelSeries(room, basket, end, { own = false } = {}) {
  if (!basket || !end) return [];
  const rows = rowsOf(room, own);
  const app = new Map(basket.apps.map((a) => [norm(a.name), a]));
  return [...new Set(rows.map((r) => r.ago))].sort((a, b) => b - a).flatMap((ago) => {
    const wk = rows.filter((r) => r.ago === ago && APPS.includes(r.channel) && r.orders > 0);
    const orders = sum(wk.map((r) => r.orders));
    if (orders < ORDERS_MIN || wk.some((r) => !app.has(norm(r.channel)))) return [];
    const plates = sum(wk.map((r) => r.plates || 0));
    const costed = wk.flatMap((r) => (r.dishes || []).filter(([n]) => basket.costs[norm(n)] != null));
    const known = sum(costed.map(([, q]) => q));
    if (!(plates > 0) || known / plates < COSTED_MIN) return [];
    // The few plates with no cost carry the average of the rest.
    const food = (sum(costed.map(([n, q]) => q * basket.costs[norm(n)])) * plates) / known;
    const kept = sum(wk.map((r) => { const a = app.get(norm(r.channel)); return r.net * (1 - a.fee) - r.orders * a.flat; })) - food;
    return [{ weekEnd: weekEndOf(end, ago), value: r2((kept / orders) * Math.min(orders, basket.orders)) }];
  });
}

/** What the room's other orders spent each, by week, against their usual (100). After the start a fall reads as 100: it is never credited to the change. */
export function channelControl(room, basket, end, { own = false } = {}) {
  if (!basket || !end) return [];
  const rows = rowsOf(room, own).filter((r) => !APPS.includes(r.channel));
  const weeks = [...new Set(rows.map((r) => r.ago))].sort((a, b) => b - a).flatMap((ago) => {
    const wk = rows.filter((r) => r.ago === ago), orders = sum(wk.map((r) => r.orders)), net = sum(wk.map((r) => r.net));
    return orders >= ORDERS_MIN && net > 0 ? [{ weekEnd: weekEndOf(end, ago), each: net / orders }] : [];
  });
  const base = weeks.filter((w) => w.weekEnd <= basket.start).slice(-4);
  if (!base.length) return [];
  const usual = sum(base.map((w) => w.each)) / base.length;
  return weeks.map((w) => ({ weekEnd: w.weekEnd, value: r2((w.weekEnd > basket.start ? Math.max(1, w.each / usual) : w.each / usual) * 100) }));
}
