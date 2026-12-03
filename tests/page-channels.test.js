// Sales channels: every order is split to the cent and closes, packaging is
// costed supply by supply from the spec, invoices replace typical prices, hand
// entries move the figures, and the headline is the Lever Check card's.
import { describe, expect, it } from 'vitest';
import { SEED, PACK_SUPPLIES } from '../lib/data/seed.js';
import { deriveRoom, money } from '../lib/data/model.js';
import { applyInputs } from '../lib/data/apply.js';
import { validate } from '../lib/data/ingest.js';
import { leverSummary } from '../lib/data/page/summary.js';
import { PARTS, bridgeOf, channelsView, keptOf, feeInputRows, specInputRows, supplyInvoiceRows } from '../lib/data/page/channels.js';
import { OVER_TOL, matchSupply, packagingLines, piecesIn } from '../lib/data/packaging.js';

const ROOMS = Object.keys(SEED.rooms);
const D = Object.fromEntries(ROOMS.map((id) => [id, deriveRoom(SEED, id)]));
const opts = { windows: null, matchedWeeks: SEED.matchedWeeks, group: ROOMS.map((id) => D[id]) };
const cents = (v) => money(v, { cents: true });

describe('every order closes to the cent', () => {
  it.each(ROOMS)('%s: food + fees + packaging + refunds + left = the average order', (id) => {
    for (const c of D[id].chan.channels.filter((x) => x.per)) {
      const p = c.per;
      expect(p.food + p.rateFee + p.flatFee + p.packaging + p.refunds + p.left).toBeCloseTo(p.check, 9);
      expect(p.left * c.orders).toBeCloseTo(c.contrib, 6);
    }
    for (const g of channelsView(D[id]).groups) expect(PARTS.reduce((t, x) => t + g.parts[x.k], 0)).toBeCloseTo(g.check, 9);
  });
  it('three ways of selling: dine-in, takeout and the delivery apps together', () => {
    expect(D.oakland.chan.groups.map((g) => g.k)).toEqual(['dine', 'take', 'delivery']);
    const del = D.oakland.chan.groups[2];
    expect(del.orders).toBeCloseTo(D.oakland.chan.delivery.reduce((t, c) => t + c.orders, 0), 9);
  });
});

describe('packaging, supply by supply', () => {
  it('pins Oakland’s packaging per order (standard spec, typical prices)', () => {
    const ch = (k) => D.oakland.chan.channels.find((c) => c.k === k);
    expect(cents(ch('take').per.packaging)).toBe('$0.76');
    expect(cents(ch('dd').per.packaging)).toBe('$0.86');
    expect(ch('dine').per.packaging).toBe(0);
    expect(ch('dd').box.lines.reduce((t, l) => t + l.cost, 0)).toBeCloseTo(ch('dd').per.packaging, 12);
  });
  it('a supply with no invoice line is a typical case price, Estimated', () => {
    for (const x of D.oakland.pack.supplies) expect(x.claim).toBe(x.src === 'invoice' ? 'obs' : 'est');
    const bare = deriveRoom(SEED, 'oakland').pack.supplies.find((x) => x.id === 'seal');
    expect(bare.unitCost).toBeCloseTo(PACK_SUPPLIES.find((x) => x.id === 'seal').casePrice / 1000, 12);
    expect(D.oakland.chan.channels.find((c) => c.k === 'dd').box.claim).toBe('mod');
  });
  it('reads the count per case from the invoice unit', () => {
    expect(piecesIn('case of 200')).toBe(200);
    expect(piecesIn('250 ct')).toBe(250);
    expect(piecesIn('each')).toBe(1);
    expect(piecesIn('case')).toBeNull();
  });
  it('an invoice line for the delivery bag replaces its typical price and moves the order', () => {
    const rows = supplyInvoiceRows([], { name: 'Delivery bag', casePrice: 75, per: 250, cases: 2 });
    expect(validate('invoices', rows, SEED.rooms.oakland, null).errors).toBe(0);
    const d = deriveRoom(applyInputs(SEED, { oakland: { invoices: { rows } } }), 'oakland');
    const bag = d.pack.supplies.find((s) => s.id === 'bag-del');
    expect(bag.src).toBe('invoice');
    expect(bag.unitCost).toBeCloseTo(0.3, 9);
    const dd = (x) => x.chan.channels.find((c) => c.k === 'dd');
    expect(dd(d).per.packaging - dd(D.oakland).per.packaging).toBeCloseTo(0.1, 9);
    expect(dd(d).box.lines.find((l) => l.id === 'bag-del').claim).toBe('obs');
  });
  it('a packing spec entered for a dish replaces the standard one', () => {
    const rows = specInputRows([], 'Margherita Pizza', [['Large to-go box', 1], ['Sauce cup with lid', 2]]);
    expect(validate('packaging', rows, SEED.rooms.oakland, null).errors).toBe(0);
    const d = deriveRoom(applyInputs(SEED, { oakland: { packaging: { rows } } }), 'oakland');
    const pizza = d.pack.dishes.find((x) => x.key === 'pizza');
    expect(pizza.src).toBe('yours');
    expect(pizza.items).toEqual([['box-lg', 1], ['sauce', 2]]);
    expect(d.chan.channels.find((c) => c.k === 'take').per.packaging).not.toBeCloseTo(D.oakland.chan.channels.find((c) => c.k === 'take').per.packaging, 6);
  });
  it('a dish set to nothing stops going out the door', () => {
    const rows = specInputRows([], 'Heirloom Tomato Soup', []);
    const d = deriveRoom(applyInputs(SEED, { oakland: { packaging: { rows } } }), 'oakland');
    expect(d.pack.dishes.find((x) => x.key === 'soup').out).toBe(false);
  });
  it('the packaging template is the room’s spec and validates clean', async () => {
    const { parseCSV, templateCSV, mapColumns } = await import('../lib/data/ingest.js');
    const { headers, rows } = parseCSV(templateCSV('packaging', SEED.rooms.oakland));
    expect(rows.length).toBeGreaterThan(20);
    expect(validate('packaging', rows, SEED.rooms.oakland, mapColumns(headers, 'packaging').map).errors).toBe(0);
  });
  it('refuses a spec for a dish that isn’t on the menu', () => {
    expect(validate('packaging', [{ for: 'Lobster thermidor', supply: 'Napkin', qty: '2' }], SEED.rooms.oakland, null).errors).toBe(1);
  });
});

describe('packaging read off invoices, and used against bought', () => {
  it('reads distributor lines as the right supply, and no food line as packaging', () => {
    const want = { 'CLAMSHELL HINGED 9X9 200CT': 'box-lg', 'CLAMSHELL HINGED 6X6 250CT': 'box-md', 'CONTAINER SIDE 8OZ 500CT': 'box-sm', 'BOWL 32OZ W/LID 300CT': 'bowl', 'SOUP CUP 16OZ W/LID 500CT': 'soup', 'PIZZA BOX 12IN KRAFT 50CT': 'pizza', 'PORTION CUP 2OZ W/LID 2500CT': 'sauce', 'COLD CUP 16OZ LID+STRAW 1000CT': 'cup', 'BAG PAPER HANDLE 250CT': 'bag-take', 'BAG DELIVERY FOLD-OVER 250CT': 'bag-del', 'NAPKIN DINNER 6000CT': 'napkin', 'CUTLERY KIT WRAPPED 500CT': 'kit', 'Tamper evident seal sticker': 'seal' };
    for (const [line, id] of Object.entries(want)) expect(matchSupply(line)?.id, line).toBe(id);
    for (const id of ROOMS) for (const r of SEED.rooms[id].invoices) expect(matchSupply(r.item), r.item).toBeNull();
  });
  it('prices 12 of 14 supplies from the sample’s invoices without moving a figure', () => {
    expect(D.oakland.pack.priced).toEqual({ invoice: 12, standard: 2 });
    expect(D.oakland.pack.supplies.filter((x) => x.src === 'standard').map((x) => x.id).sort()).toEqual(['label', 'seal']);
  });
  it('finds cutlery and napkins going out beyond the orders, and only past a case and 20%', () => {
    const u = D.oakland.pack.use;
    expect(u.flagged.map((r) => r.id).sort()).toEqual(['kit', 'napkin']);
    for (const r of u.rows) expect(r.flagged).toBe(r.over > r.needed * OVER_TOL && r.over > D.oakland.pack.supplies.find((x) => x.id === r.id).per);
    expect(u.week).toBeCloseTo(u.flagged.reduce((t, r) => t + (r.over * r.unitCost) / 4, 0), 9);
    expect(Math.round(u.week)).toBe(31);
  });
  it('names the packaging prices that rose', () => {
    expect(D.oakland.pack.rises.map((r) => r.id)).toEqual(['box-lg', 'bag-del']);
  });
  it('a Toast or own-menu room never reads the sample’s packaging lines', () => {
    expect(packagingLines({ ...SEED.rooms.oakland, fromToast: { end: 'x' } }).length).toBe(0);
  });
});

describe('fees from the statement', () => {
  it('a commission and flat fee entered for DoorDash become the order’s fees', () => {
    const dd = D.oakland.chan.channels.find((c) => c.k === 'dd');
    const rows = feeInputRows([], dd, { feePct: 20, perOrderFee: 0.5 });
    expect(validate('channels', rows, SEED.rooms.oakland, null).errors).toBe(0);
    const d = deriveRoom(applyInputs(SEED, { oakland: { channels: { rows } } }), 'oakland');
    const after = d.chan.channels.find((c) => c.k === 'dd');
    expect(after.fee).toBe(0.2);
    expect(after.feeEntered).toBe(true);
    expect(after.per.flatFee).toBe(0.5);
    expect(after.per.rateFee).toBeCloseTo(after.per.check * 0.2, 9);
  });
});

describe('the page and Lever Check say the same thing', () => {
  it.each(ROOMS)('%s: the big number is the cents delivery keeps of every $1, the same as the headline', (id) => {
    const card = leverSummary(D[id], opts).levers.find((l) => l.id === 'channels');
    const v = channelsView(D[id]);
    expect(card.name).toBe('Sales channels');
    expect(card.big.value).toBe(keptOf(v.del));
    expect(card.big.value).toBe(`${Math.round((v.del.left / v.del.check) * 100)}¢`);
    expect(v.title).toBe(`Delivery keeps ${card.big.value} of every $1. Dine-in keeps ${keptOf(v.dine)}.`);
    expect(card.good.text).toBe(`Dine-in keeps ${keptOf(v.dine)} of every $1`);
  });
  it('the bridge walks an order down to what it leaves, and only the app’s cut is the leak', () => {
    const v = channelsView(D.oakland);
    for (const g of v.groups) {
      const b = bridgeOf(g);
      expect(b.check - b.steps.reduce((t, x) => t + x.v, 0)).toBeCloseTo(b.left, 9);
      expect(b.steps.filter((x) => x.leak).map((x) => x.k)).toEqual(g.k === 'delivery' ? ['fees'] : []);
    }
  });
  it('three layers: Now, Coversight’s call on delivery, and a target at dine-in’s share', () => {
    const v = channelsView(D.oakland);
    expect(v.del.call).toBeGreaterThan(v.del.left);
    expect(v.del.target).toBeCloseTo(v.del.check * (v.dine.left / v.dine.check), 9);
    expect(v.dine.target).toBeNull();
    expect(v.dine.call).toBeNull();
  });
});
