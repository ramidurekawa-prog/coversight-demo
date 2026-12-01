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

/*
 * Reading a distributor's line ("CLAMSHELL HINGED 9X9 200CT") as a supply.
 * Exact names and aliases first, then these patterns, first match wins; every
 * pattern in a rule must match. Food lines match none of them.
 */
const RULES = [
  ['bag-del', [/\bbags?\b/, /deliver|tamper|fold|seal/]],
  ['bag-take', [/\bbags?\b/]],
  ['seal', [/seal|tamper/, /sticker|label/]],
  ['kit', [/cutlery|utensil|flatware/]],
  ['napkin', [/napkin/]],
  ['label', [/\blabels?\b/]],
  ['pizza', [/pizza/, /box/]],
  ['soup', [/soup|deli cup/]],
  ['sauce', [/portion|souffle|sauce cup|ramekin|\b[1-4] ?oz cup/]],
  ['cup', [/cold cup|drink cup|\bcups?\b.*(lid|straw)|(lid|straw).*\bcups?\b/]],
  ['bowl', [/bowl/]],
  ['box-lg', [/clam|hinged|to ?go box|takeout box/, /9 ?x ?9|\b9 ?in|large|\blg\b/]],
  ['box-md', [/clam|hinged|to ?go box|takeout box|burger box/, /6 ?x ?6|\b6 ?in|medium|\bmed\b|burger/]],
  ['box-sm', [/clam|hinged|container|to ?go box|dessert box/, /\b[5-8] ?oz|5 ?x ?5|small|\bsm\b|side|dessert/]],
];

/** Which supply an invoice line is, if any: by name or alias, then by the patterns above. */
export function matchSupply(text) {
  const k = key(text);
  const exact = PACK_SUPPLIES.find((s) => key(s.name) === k || key(s.id) === k || (s.aliases || []).some((a) => key(a) === k));
  if (exact) return { id: exact.id, how: 'name' };
  const t = String(text || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ');
  const hit = RULES.find(([, res]) => res.every((re) => re.test(t)));
  return hit ? { id: hit[0], how: 'read' } : null;
}

/** The invoice lines packaging is read from: the sample's own (sample rooms only), then the restaurant's. Later wins. */
export function packagingLines(room) {
  const own = room.fromToast || room.menuReplaced;
  const lines = [...(own ? [] : room.packBuys || []).map((r) => ({ ...r, sample: true })), ...(room.invoices || [])];
  return lines.map((r) => ({ ...r, match: matchSupply(r.item) })).filter((r) => r.match);
}

/** The invoice line that prices a supply, if the restaurant has one. */
function invoiceFor(supply, lines) {
  return [...lines].reverse().find((r) => r.match.id === supply.id) || null;
}

/** Every supply with its cost per piece and where that cost came from. */
export function suppliesFor(room) {
  const lines = packagingLines(room);
  const list = PACK_SUPPLIES.map((s) => {
    const inv = invoiceFor(s, lines);
    if (inv && inv.p1 > 0) {
      const n = piecesIn(inv.unit) ?? piecesIn(inv.item);
      const per = n ?? s.per;
      return {
        ...s, unitCost: inv.p1 / per, src: 'invoice', claim: 'obs', vendor: inv.vendor, invoiceUnit: inv.unit, piecesAssumed: n == null, casePrice: inv.p1, per,
        line: { item: inv.item, how: inv.match.how, p0: inv.p0 ?? inv.p1, p1: inv.p1, q0: inv.q0 ?? 0, q1: inv.q1 ?? 0, sample: !!inv.sample },
      };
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

/*
 * Packaging used against packaging bought, over the last 28 days. Bought is
 * invoice cases × pieces a case; needed is 4 weeks of orders × each order's
 * pieces (its kit plus its dishes' specs). A supply is flagged only when it is
 * more than 20% over AND over by more than one case, because one case bought
 * this month can simply sit on the shelf. Estimated: shelf stock isn't
 * counted, and dishes per order is modeled.
 */
export const OVER_TOL = 0.2;
const ON_REQUEST = new Set(['kit', 'napkin', 'sauce']);
export function packagingUse(pack, channels) {
  const need = new Map();
  (channels || []).filter((c) => c.box && c.orders > 0).forEach((c) => c.box.lines.forEach((l) => need.set(l.id, (need.get(l.id) || 0) + l.qty * c.orders * 4)));
  const rows = pack.supplies.filter((s) => s.line && need.has(s.id)).map((s) => {
    const bought = s.line.q1 * s.per;
    const needed = need.get(s.id);
    const over = bought - needed;
    const flagged = needed > 0 && over > needed * OVER_TOL && over > s.per;
    return { id: s.id, name: s.name, bought, needed, over, ratio: needed ? bought / needed : 0, flagged, week: flagged ? (over * s.unitCost) / 4 : 0, onRequest: ON_REQUEST.has(s.id), unitCost: s.unitCost };
  }).sort((a, b) => b.week - a.week || b.ratio - a.ratio);
  const flagged = rows.filter((r) => r.flagged);
  const unbought = pack.supplies.filter((s) => !s.line && need.has(s.id)).map((s) => s.name);
  return { rows, flagged, week: flagged.reduce((t, r) => t + r.week, 0), unbought, claim: 'est' };
}

/** Packaging prices that rose between the last two invoice periods. */
export function packagingRises(pack) {
  return pack.supplies.filter((s) => s.line && s.line.p1 > s.line.p0 + 0.005).map((s) => ({
    id: s.id, name: s.name, item: s.line.item, vendor: s.vendor, p0: s.line.p0, p1: s.line.p1, pct: (s.line.p1 / s.line.p0 - 1) * 100, cases: s.line.q1, extra: (s.line.p1 - s.line.p0) * s.line.q1,
  })).sort((a, b) => b.extra - a.extra);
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
