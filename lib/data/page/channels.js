/**
 * Sales channels: what every dine-in, takeout and delivery order leaves the
 * restaurant, down to the cent. Pure; the page and its test read it, and it only
 * rearranges what `channelStats` (lib/data/model.js) and the packaging model
 * (lib/data/packaging.js) already computed, so it can never disagree with
 * Lever Check, Sous or Today.
 *
 * The picture has three labelled layers per way of selling:
 *   Now               what an order leaves today (Modeled: an average order).
 *   Coversight's call what a delivery order would leave with the ready move,
 *                     the 10% delivery menu, if orders held (Estimated).
 *   Target            keeping as much of every dollar as dine-in does (potential,
 *                     Estimated until a test proves it). Dine-in is the yardstick.
 */

export const MARKUP = 0.1;

/** The parts of an order, in the order the bar draws them. */
export const PARTS = [
  { k: 'food', label: 'Food', tone: 'food' },
  { k: 'fees', label: 'App or card fees', tone: 'fees' },
  { k: 'packaging', label: 'Packaging', tone: 'pack' },
  { k: 'refunds', label: 'Refunds', tone: 'refund' },
  { k: 'left', label: 'Left for you', tone: 'left' },
];

const partsOf = (per) => ({ food: per.food, fees: per.rateFee + per.flatFee, packaging: per.packaging, refunds: per.refunds, left: per.left });

/** What a channel's average order would leave at a higher menu price, if the same orders came in. */
export function leftAtMarkup(c, m = MARKUP) {
  if (!c.per) return null;
  return c.per.left + c.per.check * m * (1 - c.fee);
}

export function channelsView(d) {
  const chan = d.chan;
  const dine = chan.groups.find((g) => g.k === 'dine');
  const yard = dine?.per ? dine.per.left / dine.per.check : null;
  const groups = chan.groups.filter((g) => g.per).map((g) => {
    const per = g.per;
    const isDel = g.k === 'delivery';
    const call = isDel ? g.channels.reduce((t, c) => t + (leftAtMarkup(c) || 0) * c.orders, 0) / (g.orders || 1) : null;
    const target = yard != null && g.k !== 'dine' ? per.check * yard : null;
    return {
      k: g.k, name: g.name, icon: g.icon, orders: g.orders, sales: g.sales, check: per.check, left: per.left, per100: g.per100,
      parts: partsOf(per), call, target: target != null && target > per.left + 0.005 ? target : null,
      channels: g.channels.map((c) => ({ k: c.k, name: c.name, orders: c.orders, sales: c.sales, fee: c.fee, feeEntered: !!c.feeEntered, perOrderFee: c.perOrderFee || 0, per: c.per, parts: c.per ? partsOf(c.per) : null, box: c.box, none: !!c.none })),
    };
  });
  const del = groups.find((g) => g.k === 'delivery');
  const dg = groups.find((g) => g.k === 'dine');
  const gap = dg && del ? dg.per100 - del.per100 : 0;
  const title = !del ? 'No delivery orders this week'
    : gap > 0 ? 'Delivery orders leave you the least of any way you sell'
    : 'Delivery leaves you as much as the dining room';
  const scale = Math.max(1, ...groups.map((g) => Math.max(g.check, g.call || 0, g.target || 0)));
  /* Packaging: one order of each to-go kind, supply by supply. */
  const togo = chan.channels.filter((c) => c.box && c.orders > 0);
  const takeBox = togo.find((c) => c.k === 'take')?.box || null;
  const delBox = [...togo].filter((c) => c.k !== 'take').sort((a, b) => b.orders - a.orders)[0]?.box || null;
  const appCut = del ? del.parts.fees : 0;
  return { groups, del, dine: dg, gap, title, scale, takeBox, delBox, appCut, yard, priced: d.pack?.priced || { invoice: 0, standard: 0 } };
}

/** Rows that save one supply's price as an invoice line, merged over what was entered before. */
export function supplyInvoiceRows(prior, { name, vendor, casePrice, per, cases }) {
  const k = String(name).trim().toLowerCase();
  const kept = (prior || []).filter((r) => String(r.item).trim().toLowerCase() !== k);
  return [...kept, { item: name, ...(vendor ? { vendor } : {}), unit: per > 1 ? `case of ${per}` : 'each', unit_price: casePrice, qty: cases > 0 ? cases : 1 }];
}

/** Rows that replace one dish's (or order's) packing spec, merged over the earlier entry. */
export function specInputRows(prior, forLabel, items) {
  const k = String(forLabel).trim().toLowerCase();
  const kept = (prior || []).filter((r) => String(r.for).trim().toLowerCase() !== k);
  const rows = items.filter(([, q]) => q > 0).map(([supply, qty]) => ({ for: forLabel, supply, qty }));
  return [...kept, ...(rows.length ? rows : [{ for: forLabel, supply: 'None', qty: 0 }])];
}

/** Rows that set one channel's fee rate and flat fee, keeping its sales, orders and refunds. */
export function feeInputRows(prior, c, { feePct, perOrderFee }) {
  const kept = (prior || []).filter((r) => String(r.channel).toLowerCase() !== c.name.toLowerCase());
  return [...kept, { channel: c.name, sales: Math.round(c.sales * 100) / 100, orders: Math.max(1, Math.round(c.orders)), refunds: c.refunds ?? 0, fee_pct: feePct, per_order_fee: perOrderFee }];
}
