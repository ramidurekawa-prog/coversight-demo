/**
 * Packaging: what every to-go order costs in boxes, bags, napkins, cutlery,
 * sauce cups and labels, down to the cent. Pure; the model and every page read it.
 *
 * Each supply's cost per piece comes from, in order:
 *   1. the restaurant's invoice line for it (seed invoices, an invoice upload
 *      or an entry on Sales channels): Observed;
 *   2. otherwise a typical distributor case price: Estimated, and said so.
 * The spec (what goes in each dish, what every order gets) is the standard
 * process the line follows: the sample's standard until the restaurant enters
 * its own (`packaging` input kind, applied as room.packSpecs).
 * Per order = the order kit + dishes per order × the average dish's spec,
 * weighted by what sells. Dishes per order is Modeled: the channel's average
 * order ÷ the average to-go dish price.
 */

import { PACK_CAT, PACK_DISH, PACK_ORDER, PACK_SUPPLIES } from './seed.js';

const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const ORDER_FOR = { take: 'Every takeout order', delivery: 'Every delivery order' };
export const ORDER_LINES = Object.values(ORDER_FOR);
export const orderKindOf = (channelKey) => (channelKey === 'take' ? 'take' : channelKey === 'dd' || channelKey === 'ue' ? 'delivery' : null);

/** Pieces in one invoice unit: "case of 200", "200 ct", "200/cs" or "each". null when it can't be told. */
export function piecesIn(text) {
  const t = String(text || '').toLowerCase();
  if (/^\s*(ea|each|pc|piece|unit)s?\s*$/.test(t)) return 1;
  const m = t.match(/(\d[\d,]*)\s*(ct|count|pcs?|pieces|\/\s*cs|\/\s*case|per case|each)\b/) || t.match(/(?:case|cs|box|roll|pack)\s*(?:of)?\s*(\d[\d,]*)/);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return n > 0 ? n : null;
}

/** The invoice line that prices a supply, if the restaurant has one. */
function invoiceFor(supply, invoices) {
  const names = [supply.name, ...(supply.aliases || [])].map(key);
  return (invoices || []).find((r) => names.includes(key(r.item))) || null;
}

/** Every supply with its cost per piece and where that cost came from. */
export function suppliesFor(room) {
  const list = PACK_SUPPLIES.map((s) => {
    const inv = invoiceFor(s, room.invoices);
    if (inv && inv.p1 > 0) {
      const n = piecesIn(inv.unit) ?? piecesIn(inv.item);
      const per = n ?? s.per;
      return { ...s, unitCost: inv.p1 / per, src: 'invoice', claim: 'obs', vendor: inv.vendor, invoiceUnit: inv.unit, piecesAssumed: n == null, casePrice: inv.p1, per };
    }
    return { ...s, unitCost: s.casePrice / s.per, src: 'standard', claim: 'est' };
  });
  /* A spec can name a supply the catalog doesn't have, priced from its own invoice line. */
  const named = new Set(Object.values(room.packSpecs || {}).flat().map(([id]) => id));
  named.forEach((id) => {
    if (list.some((s) => s.id === id)) return;
    const inv = (room.invoices || []).find((r) => key(r.item) === key(id));
    if (!inv) return;
    const n = piecesIn(inv.unit) ?? piecesIn(inv.item);
    list.push({ id, name: inv.item, size: inv.unit || '', per: n ?? 1, casePrice: inv.p1, unitCost: inv.p1 / (n ?? 1), src: 'invoice', claim: 'obs', vendor: inv.vendor, invoiceUnit: inv.unit, piecesAssumed: n == null, own: true });
  });
  return list;
}

/** Find a supply by id, name or alias. */
export function findSupply(supplies, text) {
  const k = key(text);
  return supplies.find((s) => key(s.id) === k || key(s.name) === k || (s.aliases || []).some((a) => key(a) === k)) || null;
}

/** Dishes that go out the door: anything with a spec that isn't empty. */
const goesOut = (spec) => spec.length > 0;

/** The spec for one dish: the restaurant's own, else the standard one, else its category's. */
export function dishSpec(room, dish) {
  const own = room.packSpecs?.[dish.key];
  if (own) return { items: own, src: 'yours' };
  if (PACK_DISH[dish.key]) return { items: PACK_DISH[dish.key], src: 'standard' };
  return { items: PACK_CAT[dish.cat] ?? PACK_CAT.Food, src: 'standard' };
}
export function orderSpec(room, kind) {
  const own = room.packSpecs?.[`order:${kind}`];
  return own ? { items: own, src: 'yours' } : { items: PACK_ORDER[kind] || [], src: 'standard' };
}

const lineOf = (supplies, id, qty) => {
  const s = supplies.find((x) => x.id === id);
  const unitCost = s ? s.unitCost : 0;
  return { id, name: s ? s.name : id, size: s?.size || '', qty, unitCost, cost: qty * unitCost, claim: s ? s.claim : 'est', src: s ? s.src : 'missing' };
};
const costOf = (supplies, items) => items.reduce((t, [id, q]) => t + q * (supplies.find((x) => x.id === id)?.unitCost || 0), 0);

/**
 * The room's packaging: supplies, each dish's spec and cost, the order kits, and
 * per-order lines for takeout and delivery at a given average order.
 */
export function packagingModel(room) {
  const supplies = suppliesFor(room);
  const dishes = (room.menu || []).filter((m) => !m.balancing).map((m) => {
    const spec = dishSpec(room, m);
    return { key: m.key, name: m.name, cat: m.cat, price: m.price, units: m.units || 0, items: spec.items, src: spec.src, out: goesOut(spec.items), cost: costOf(supplies, spec.items) };
  });
  const out = dishes.filter((x) => x.out && x.units > 0);
  const plates = out.reduce((t, x) => t + x.units, 0);
  const avgPrice = plates ? out.reduce((t, x) => t + x.price * x.units, 0) / plates : 0;
  /* Pieces of each supply in the average dish that goes out, weighted by what sells. */
  const perDish = new Map();
  out.forEach((x) => x.items.forEach(([id, q]) => perDish.set(id, (perDish.get(id) || 0) + (q * x.units) / plates)));
  const kits = { take: orderSpec(room, 'take'), delivery: orderSpec(room, 'delivery') };

  /** One order's packaging, supply by supply. */
  const perOrder = (kind, avgOrder) => {
    const kit = kits[kind];
    if (!kit) return null;
    const dishesPer = avgPrice ? avgOrder / avgPrice : 0;
    const qty = new Map();
    kit.items.forEach(([id, q]) => qty.set(id, (qty.get(id) || 0) + q));
    perDish.forEach((q, id) => qty.set(id, (qty.get(id) || 0) + q * dishesPer));
    const lines = [...qty.entries()].map(([id, q]) => lineOf(supplies, id, q)).sort((a, b) => b.cost - a.cost);
    const total = lines.reduce((t, l) => t + l.cost, 0);
    const estimated = lines.filter((l) => l.claim === 'est').reduce((t, l) => t + l.cost, 0);
    return { kind, dishesPer, lines, total, claim: estimated > total / 2 ? 'est' : 'mod', estimatedShare: total ? estimated / total : 0, kitSrc: kit.src };
  };

  const fromInvoice = supplies.filter((s) => s.src === 'invoice').length;
  return {
    supplies, dishes, kits, avgPrice, perOrder,
    priced: { invoice: fromInvoice, standard: supplies.length - fromInvoice },
    ownSpecs: Object.keys(room.packSpecs || {}).length,
  };
}

/** Rows of the `packaging` input kind → room.packSpecs ({ dishKey | 'order:take' | 'order:delivery': [[supplyId, qty]] }). */
export function specsFromRows(room, rows) {
  const supplies = suppliesFor({ ...room, packSpecs: {} });
  const specs = { ...(room.packSpecs || {}) };
  const fresh = new Set();
  rows.forEach((r) => {
    const f = key(r.for);
    const forKey = f === key(ORDER_FOR.take) ? 'order:take' : f === key(ORDER_FOR.delivery) ? 'order:delivery'
      : (room.menu || []).find((m) => key(m.name) === f || key(m.key) === f)?.key;
    if (!forKey) return;
    if (!fresh.has(forKey)) { specs[forKey] = []; fresh.add(forKey); }
    const sup = findSupply(supplies, r.supply);
    const id = sup ? sup.id : String(r.supply || '').trim();
    if (!id || !(r.qty > 0)) return;
    specs[forKey] = [...specs[forKey].filter(([x]) => x !== id), [id, r.qty]];
  });
  return specs;
}

/** The room's specs as `packaging` rows (the template and the page's editor start from these). */
export function specRows(room) {
  const pm = packagingModel(room);
  const name = (id) => pm.supplies.find((s) => s.id === id)?.name || id;
  const rows = [];
  [['take', ORDER_FOR.take], ['delivery', ORDER_FOR.delivery]].forEach(([k, label]) => pm.kits[k].items.forEach(([id, q]) => rows.push({ for: label, supply: name(id), qty: q })));
  pm.dishes.filter((d) => d.out).forEach((d) => d.items.forEach(([id, q]) => rows.push({ for: d.name, supply: name(id), qty: q })));
  return rows;
}
