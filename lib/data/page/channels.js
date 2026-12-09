/**
 * Sales channels: how much of every dollar each way of selling keeps (cents
 * per $1, the same scale for an order of any size), and what every dine-in,
 * takeout and delivery order leaves the restaurant, down to the cent. Pure; the page and its test read it, and it only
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

import { orderKindOf } from '../packaging.js';

export const MARKUP = 0.1;
/** Is the delivery price rise worth offering? One rule for Lever Check, the Channels page and the server's approval check. */
export const markupOffered = (c) => !!c && c.kind === 'markup' && c.hi > 0.5;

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

/** Cents kept of every $1 a way of selling brings in, after every cost (Modeled), as the page and Lever Check print it. */
export const keptOf = (g) => `${Math.round(g.per100)}¢`;

/**
 * The bridge from one average order down to what it leaves you: the order, each
 * cost as a step down, then what's left. `leak` marks the app's cut on delivery,
 * the one step the page colours as a problem.
 */
export function bridgeOf(g) {
  const isDel = g.k === 'delivery';
  const steps = [
    { k: 'food', label: 'Food', v: g.parts.food },
    { k: 'fees', label: isDel ? 'The app’s cut' : 'Card fee', v: g.parts.fees, leak: isDel },
    { k: 'packaging', label: 'Packaging', v: g.parts.packaging },
    { k: 'refunds', label: 'Refunds', v: g.parts.refunds },
  ].filter((x) => x.v > 0.004);
  return { check: g.check, steps, left: g.left };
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
    : !dg ? `Delivery keeps ${keptOf(del)} of every $1`
    : gap > 0 ? `Delivery keeps ${keptOf(del)} of every $1. Dine-in keeps ${keptOf(dg)}.`
    : `Delivery keeps ${keptOf(del)} of every $1, as much as dine-in`;
  const scale = Math.max(1, ...groups.map((g) => Math.max(g.check, g.call || 0, g.target || 0)));
  /* Packaging: one order of each to-go kind, supply by supply. */
  const togo = chan.channels.filter((c) => c.box && c.orders > 0);
  const takeBox = togo.find((c) => c.k === 'take')?.box || null;
  const delBox = [...togo].filter((c) => c.k !== 'take').sort((a, b) => b.orders - a.orders)[0]?.box || null;
  const appCut = del ? del.parts.fees : 0;
  return { groups, del, dine: dg, gap, title, scale, takeBox, delBox, appCut, yard, priced: d.pack?.priced || { invoice: 0, standard: 0 } };
}

const names = (xs) => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * What a room on its own data still needs before a channel's order can be split to the cent, as steps in the
 * order the page asks for them. One rule for Lever Check's "Add ..." line and the page's setup list, read off
 * the same gaps `channelStats` (lib/data/model.js) leaves a channel uncosted for: no fee rate, no food cost
 * rate, or packaging not known yet (no packing spec and no packaging invoice line). Sample rooms need nothing.
 * @returns {{ k: 'sales'|'fees'|'packaging'|'food', need: string, done: boolean, channels?: string[] }[]}
 */
export function channelsNeeds(d) {
  const chans = (d.chan?.channels || []).filter((c) => !c.none && c.sales > 0);
  if (!chans.length) return [{ k: 'sales', need: 'sales by channel', done: false }];
  const noFee = chans.filter((c) => c.fee == null).map((c) => c.name);
  const togo = chans.some((c) => orderKindOf(c.k));
  const p = d.pack;
  const packKnown = !togo || chans.every((c) => !orderKindOf(c.k) || c.pack !== null) || !!(p && (p.ownSpecs > 0 || p.priced?.invoice > 0));
  return [
    { k: 'sales', need: 'sales by channel', done: true },
    { k: 'fees', need: noFee.length ? `the fee rate for ${names(noFee)}` : 'fee rates', done: !noFee.length, channels: noFee },
    togo && { k: 'packaging', need: 'one packaging price or packing spec', done: packKnown },
    { k: 'food', need: 'plate costs for your menu', done: d.week?.foodRate != null },
  ].filter(Boolean);
}

/** The steps still open, as Lever Check's "Add ..." list; never empty while a channel is uncosted. */
export function channelsMissing(d) {
  const open = channelsNeeds(d).filter((x) => !x.done).map((x) => x.need);
  return open.length ? open : ['every channel’s costs'];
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
