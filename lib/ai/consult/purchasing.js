/**
 * The purchasing consultant: supplier prices, credits, price holds and a
 * second price in hand. The reference consultant for lib/ai/consult/contract.js;
 * every other area copies its shape. Pure.
 *
 * It reads the room's own invoices first (lib/data/purchasing-scan.js and the
 * purchasing line check), asks only what invoices cannot say (a contract and
 * what kind, the relationship, a second supplier, the kitchen's flexibility),
 * lays out the choices with their downside, and drafts the email. The next
 * invoice is the proof: it shows the price, so every price option is
 * checkable from data. A follow-up reads the row of the supplier the plan was
 * about (item and supplier, compared per pound, gallon or piece), never
 * another supplier's row for the same item.
 *
 * A rise is observed; getting it back is not, so the ask-back choices carry no
 * stake of their own: what the rise costs stays on the finding. Fresh fish and
 * produce follow the market, and the choices say so.
 *
 * One figure for what supplier prices cost a week: riseTotal(), the invoices'
 * own price change (lib/data/model.js `inv.priceLeg`, the figure the Supplier
 * prices page leads with over 28 days), by the week. The opener says it, the
 * whole-restaurant triage names it before it hands over, and the part that can
 * be won back stays the model's own move (`value`). tests/consistency.test.js
 * holds the three together.
 *
 * Questions: at most QUESTIONS_MAX in a conversation, counting the ones another
 * consultant asked before it handed the person here (thread `told`, read back
 * from the "You told me" records).
 */
import { money } from '../../data/model.js';
import { WEEKS_PER_PERIOD, compareQuote, concentration, creep, itemKey, packSizes, parseUnit, quoteRequest, sameItemAcrossVendors, scanFacts, unitsOf } from '../../data/purchasing-scan.js';
import { vendorDraft } from '../moves.js';
import { QUESTIONS_MAX } from './contract.js';

const $ = (n) => money(Math.round(n));
const $c = (n) => money(n, { cents: true });
const low = (s) => String(s || '').toLowerCase();
/** A sentence that ends in a name ending in a period ("Bay Fish Co.") gets one period, not two. */
const stop = (s) => `${String(s).replace(/\.$/, '')}.`;
/** Item names in a record, kept apart even when a name has a comma in it ("Ribeye, choice"). */
const names = (rows) => rows.map((r) => low(r.item)).join('; ');
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const pctOf = (r) => Math.round(Math.abs(Number(r?.pct) || 0));
/** A rise this big is worth a conversation on its own (the line check's own bar). */
const JUMP = 10;
/** Days a supplier is asked to hold a price: fresh items move with the market, so a short hold; the rest, a longer one. */
export const HOLD_DAYS = { fresh: 30, other: 90 };

const WORDS = [/\bsupplier/, /\bvendor/, /\binvoice/, /\bpurchas/, /\bbuy(ing)?\b/, /\border(ing)? (guide|from)\b/, /\bdistributor/, /\bquotes?\b/, /\bprice (list|sheet|increase|hike|hold|went up)/, /\bsysco\b/, /\bus ?foods\b/, /\bcheaper\b/, /\bpack size/, /\b(sales )?rep\b/, /\bfood cost/, /\bingredient/, /\bcredit\b/];
/** Spending words: with a category ("how much do we spend on produce?") the question is about the invoices. */
const SPEND = /\b(spend|spent|spending|cost|costs|pay|paying|paid|price|prices|bill|billed|buy|bought)\b/;

/**
 * What an invoice item is, by its name: used to word questions and cautions
 * and to answer "how much do we spend on produce?". Grouped by item name only.
 */
const CATS = [
  { id: 'seafood', say: 'seafood', item: /\b(salmon|cod|shrimp|prawns?|tuna|halibut|scallops?|oysters?|clams?|mussels?|crab|lobster|fish|trout|bass|snapper|squid|calamari|octopus)\b/, ask: /\b(seafood|fish)\b/ },
  { id: 'meat', say: 'meat', item: /\b(ribeye|steaks?|beef|chuck|brisket|chicken|turkey|duck|pork|bacon|pancetta|prosciutto|sausages?|lamb|veal|short rib|chops?|ham)\b/, ask: /\b(meats?|beef|pork|poultry|proteins?)\b/ },
  { id: 'dairy', say: 'dairy and eggs', item: /\b(butter|cream|milk|cheese|parmigiano|parmesan|mozzarella|ricotta|yogurt|eggs?)\b/, ask: /\b(dairy|cheese|eggs)\b/ },
  { id: 'produce', say: 'produce', item: /\b(romaine|lettuce|greens|tomato(es)?|mushrooms?|lemons?|limes?|avocados?|potato(es)?|onions?|garlic|herbs?|basil|carrots?|peppers?|spinach|kale|apples?|berries|citrus|fruit|cucumbers?)\b/, ask: /\b(produce|vegetables?|veggies|veg|fruits?)\b/ },
  { id: 'dry', say: 'dry goods', item: /\b(rice|flour|pasta|spaghetti|penne|oil|sugar|salt|beans|buns?|bread|canned|vinegar|spices?)\b/, ask: /\b(dry goods|pantry|staples)\b/ },
  { id: 'drinks', say: 'drinks', item: /\b(wine|red|white|bourbon|vodka|gin|rum|tequila|whiskey|beer|ipa|lager|keg|soda|coffee)\b/, ask: /\b(drinks?|beverages?|alcohol|liquor|booze|beers?|wines?)\b/ },
  { id: 'packaging', say: 'packaging', item: /\b(to-?go|containers?|cups?|lids?|napkins?|bags?|boxes|clamshells?|straws?|foil|wrap)\b/, ask: /\b(packaging|to-?go containers|disposables|paper goods)\b/ },
];
const catOf = (item) => CATS.find((c) => c.item.test(low(item)))?.id || null;
const isFresh = (item) => ['seafood', 'produce'].includes(catOf(item));
/** A protein bought by weight: the kitchen's levers are cut, size and frozen, not a pack or a brand. */
const isProteinByWeight = (r) => !!r && ['seafood', 'meat'].includes(catOf(r.item)) && parseUnit(r.unit).base === 'lb';

/** Broadline distributors a person may name. A name is a supplier only when it is on the invoices. */
const DISTRIBUTORS = [['Sysco', /\bsysco\b/], ['US Foods', /\bus ?foods\b/], ['Gordon Food Service', /\b(gordon food|gfs)\b/], ['Performance Food Group', /\b(performance food|pfg)\b/], ['Shamrock Foods', /\bshamrock\b/], ['Ben E. Keith', /\bben e\.? keith\b/], ['Reinhart', /\breinhart\b/], ["Chefs' Warehouse", /\bchefs'? warehouse\b/], ['Baldor', /\bbaldor\b/]];
/** Warehouse stores: you check the shelf price there; you do not email them for a quote. */
const CASH_CARRY = [['Restaurant Depot', /\brestaurant depot\b/], ['Costco', /\bcostco\b/], ['Smart & Final', /\bsmart (and|&) final\b/], ['Jetro', /\bjetro\b/], ['Chefstore', /\bchef'?s? ?store\b/], ["Sam's Club", /\bsam'?s club\b/]];
const isCashCarry = (name) => CASH_CARRY.some(([n, re]) => n === name || re.test(low(name)));

/** Words that make a typed reply a sentence about something, never a supplier's name. */
const NOT_A_NAME = /\b(won'?t|wont|can'?t|cant|because|but|not|no|nope|guy|gal|rep|cousin|brother|sister|friend|sometimes|we|our|us|my|me|they|them|it|that|this|maybe|idk|dunno|work|here|someone|somebody|place|one)\b/;

/**
 * A supplier's name in a typed reply, or '' when the reply is not one: "yes,
 * Pacific Seafood" gives "Pacific Seafood", "we got a guy at restaurant depot
 * sometimes" gives "Restaurant Depot", "that won't work, our rep is my cousin"
 * gives ''. Pushback is context, never a name.
 */
export function nameFrom(text) {
  const raw = String(text || '').trim().replace(/[.!?]+$/, '');
  if (!raw) return '';
  const l = low(raw);
  for (const [n, re] of [...CASH_CARRY, ...DISTRIBUTORS]) if (re.test(l)) return n;
  const bare = raw.replace(/^(there'?s|there is|we (have|use|used|got|could use)|i (know|have|got)|maybe|probably|try)\s+/i, '');
  if (NOT_A_NAME.test(low(bare))) {
    const m = bare.match(/(?:^|\s)(?:at|from|called|named)\s+((?:[A-Z][\w&'.-]*\s?){1,4})/);
    return m ? m[1].trim().replace(/[.,!?]+$/, '') : '';
  }
  return bare.split(/\s+/).length <= 4 ? bare : '';
}

/**
 * What supplier prices added to the bills: the invoices' own price change
 * (lib/data/model.js `inv.priceLeg`, net of any price that came down), over
 * the last 28 days and by the week. The Supplier prices page leads with the
 * same `period` figure. Null when prices added nothing.
 */
export function riseTotal(d) {
  const period = Number(d?.inv?.priceLeg);
  if (!(period > 0.5)) return null;
  return { period, weekly: period / WEEKS_PER_PERIOD, claim: 'obs' };
}

/** Question ids this consultant asks: answers to any other id were given to another consultant first. */
const OWN_QUESTIONS = new Set(['contract', 'keep', 'second', 'pack']);
/**
 * Questions another consultant already asked in this conversation, before it
 * handed the person here: the "You told me" records (lib/ai/converse.js
 * threadFacts) that are not this consultant's, not a choice set aside, and
 * not answered from the notebook.
 */
function askedBefore(ctx) {
  return (ctx?.facts || []).filter((f) => {
    const id = String(f?.id || '');
    if (!id.startsWith('told:')) return false;
    const q = id.slice(5);
    return q && q !== 'chosen' && !q.startsWith('_') && !q.startsWith('aside:') && !OWN_QUESTIONS.has(q) && !/\(from your notebook\)/.test(String(f.text || ''));
  }).length;
}

/** The second supplier the person named, if they did ("yes, Pacific Seafood"); '' when they said something else. */
const secondName = (slots) => (slots.second === 'no' ? '' : nameFrom(slots.second === 'yes' ? slots['second:text'] : slots.second));

/** The quotes the person added, from ctx (each { vendor, rows }), compared once. */
const compared = (d, ctx) => (ctx?.quotes || []).map((q) => compareQuote(d, q.rows, { vendor: q.vendor })).filter((c) => c.lines.length);
const topRise = (d) => creep(d)[0] || null;
const invoices = (d) => d?.inv?.invoices || [];
const sameVendor = (a, b) => low(a).trim() === low(b).trim();
/** The invoice row for this item from this supplier (any supplier when none is named: older saved plans). */
const rowOf = (d, item, vendor) => invoices(d).find((r) => itemKey(r.item) === itemKey(item) && (!vendor || sameVendor(r.vendor, vendor))) || null;
const vendorsOf = (d) => [...new Set(invoices(d).map((r) => r.vendor))];

/** Words in supplier names that never tell one supplier apart on their own. */
const GENERIC_NAME = new Set(['valley', 'golden', 'pacific', 'coast', 'bay', 'fog', 'line', 'north', 'south', 'east', 'west', 'city', 'fresh', 'farm', 'farms', 'food', 'foods', 'the', 'and', 'supply', 'gate', 'co', 'inc', 'llc', 'paper', 'meats', 'dairy', 'goods', 'dry', 'fish', 'brewing', 'beverage']);
const nameStem = (v) => low(v).replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(co|inc|llc|company)\b/g, ' ').replace(/\s+/g, ' ').trim();
/** A supplier on the invoices that the message names ("hollis", "valley greens"), or null. */
function vendorNamed(d, text) {
  const t = ` ${nameStem(text)} `;
  return vendorsOf(d).find((v) => {
    const s = nameStem(v);
    if (s && t.includes(` ${s} `)) return true;
    const first = s.split(' ')[0];
    return first && first.length >= 4 && !GENERIC_NAME.has(first) && t.includes(` ${first} `);
  }) || null;
}
/** A distributor the message names that is not on the invoices ("our sysco rep"), or null. */
function namedOutside(d, text) {
  const l = low(text);
  const hit = [...DISTRIBUTORS, ...CASH_CARRY].find(([, re]) => re.test(l));
  if (!hit) return null;
  return vendorsOf(d).some((v) => low(v).includes(low(hit[0]))) ? null : hit[0];
}
/** Words in item names too common to tell items apart ("fillet", "house"). */
const GENERIC_ITEM = new Set(['house', 'bottle', 'mixed', 'large', 'heavy', 'fresh', 'whole', 'choice', 'ground', 'short', 'unsalted', 'bone', 'frenched', 'bronze', 'half', 'barrel', 'fillet', 'breast', 'hearts', 'containers']);
/** Invoice rows whose item the message names ("what about romaine?"). */
function itemsNamed(d, text) {
  const mine = new Set(itemKey(text).split(' '));
  return invoices(d).filter((r) => itemKey(r.item).split(' ').some((w) => w.length >= 4 && !GENERIC_ITEM.has(w) && !/\d/.test(w) && mine.has(w)));
}
/** The category a message asks about ("produce", "fish"), or null. */
const catAsked = (text) => CATS.find((c) => c.ask.test(low(text))) || null;

/** One invoice row's move, in words: "up 20%", "down 7%", "no change". */
const moveSay = (r) => (r.p1 > r.p0 ? `up ${pctOf(r)}%` : r.p1 < r.p0 ? `down ${pctOf(r)}%` : 'no change');

/**
 * The invoices as records, one per item, supplier and category, so a question
 * about any of them is answered from a record and every figure passes the
 * checks. Same sums as concentration(): price times what you bought.
 */
export function recordFacts(d) {
  const rows = invoices(d);
  const total = rows.reduce((s, r) => s + r.p1 * r.q1, 0);
  if (!rows.length || !(total > 0)) return [];
  const base = { topic: 'purchasing', label: 'Supplier prices', go: 'purchasing', claim: 'obs' };
  const out = [];
  rows.forEach((r, i) => {
    const rise = r.p1 > r.p0 && r.priceLeg > 0;
    out.push({
      ...base, id: `scan:item:${i}`,
      text: `${r.item} from ${r.vendor}: ${$c(r.p0)} a ${r.unit} in the 28 days before, ${$c(r.p1)} a ${r.unit} in the last 28 days (${moveSay(r)}). You bought ${unitsOf(r.q1, r.unit)} in the last 28 days, ${$(r.p1 * r.q1)}.${rise ? ` The rise costs about ${$(r.priceLeg / WEEKS_PER_PERIOD)} a week at what you buy now.` : ''}`,
      say: `${r.item} from ${r.vendor} is ${$c(r.p1)} a ${r.unit}, ${r.p1 === r.p0 ? 'the same as before' : `${r.p1 > r.p0 ? 'up' : 'down'} from ${$c(r.p0)}`}.`,
    });
  });
  concentration(d).forEach((v, i) => out.push({
    ...base, id: `scan:vendor:${i}`,
    text: `In the last 28 days you spent ${$(v.spend)} with ${v.vendor} on ${v.items} items, ${Math.round(v.share * 100)}% of what you spent: ${names(rows.filter((r) => r.vendor === v.vendor).slice(0, 6))}.`,
    say: `You spent ${$(v.spend)} with ${v.vendor} in the last 28 days. That is ${Math.round(v.share * 100)}% of your spend.`,
  }));
  CATS.forEach((c) => {
    const mine = rows.filter((r) => catOf(r.item) === c.id);
    if (!mine.length) return;
    const spend = mine.reduce((s, r) => s + r.p1 * r.q1, 0);
    out.push({
      ...base, id: `scan:cat:${c.id}`,
      text: `In the last 28 days you spent ${$(spend)} on ${c.say}, ${Math.round((spend / total) * 100)}% of what you spent, grouped by item name: ${names(mine.slice(0, 6))}.`,
      say: `You spent ${$(spend)} on ${c.say} in the last 28 days. That is ${Math.round((spend / total) * 100)}% of your spend.`,
    });
  });
  return out;
}

/** The email asking a supplier to hold its prices on what it raised: a short hold on fresh items, a longer one on the rest. The person sends it. */
export function holdDraft(d, vendor, rises) {
  const room = d?.profile?.name || 'our restaurant';
  const items = rises.filter((r) => r.vendor === vendor);
  const fresh = items.filter((r) => isFresh(r.item));
  const span = fresh.length === items.length ? `for the next ${HOLD_DAYS.fresh} days` : fresh.length ? `for ${HOLD_DAYS.fresh} days on the fresh items and ${HOLD_DAYS.other} days on the rest` : `for the next ${HOLD_DAYS.other} days`;
  return {
    to: vendor,
    subject: `Price hold for ${room}`,
    body: `Hi ${vendor} team,\n\nOn our last invoices for ${room} these went up:\n\n${items.map((r) => `- ${r.item}: ${$c(r.from)} to ${$c(r.to)} per ${r.unit}`).join('\n')}\n\nWe'd like to keep ordering from you. Can you hold these prices ${span}, and credit back what you can on the last delivery?${fresh.length ? ' If the fresh prices cannot be held, a fixed price on frozen would help too.' : ''}\n\nThanks,\n${d?.profile?.gm || 'Purchasing'}, ${room}`,
  };
}

/** The email asking a supplier why prices went up, and for a short hold. */
function askHoldDraft(d, vendor, rises) {
  const room = d?.profile?.name || 'our restaurant';
  const items = rises.filter((r) => r.vendor === vendor);
  const days = items.some((r) => isFresh(r.item)) ? HOLD_DAYS.fresh : HOLD_DAYS.other;
  return {
    to: vendor,
    subject: `Price increases on our last invoices`,
    body: `Hi ${vendor} team,\n\nOn our recent invoices for ${room} these went up:\n\n${items.map((r) => `- ${r.item}: ${$c(r.from)} to ${$c(r.to)} per ${r.unit}`).join('\n')}\n\nCan you tell us what changed? If it was the market, can you hold today's prices for the next ${days} days, and let us know when they come back down?\n\nThanks,\n${d?.profile?.gm || 'Purchasing'}, ${room}`,
  };
}

/** When the price is locked: ask the supplier to bill what the deal says and credit the difference. */
export function contractDraft(d, rise, term = '') {
  const room = d?.profile?.name || 'our restaurant';
  return {
    to: rise.vendor,
    subject: `${rise.item}: billed above our agreed price`,
    body: `Hi ${rise.vendor} team,\n\n${term ? `Our price agreement with you runs ${term}.` : 'We have a price agreement with you.'} On our last invoices for ${room}, ${rise.item.toLowerCase()} was billed at ${$c(rise.to)} per ${rise.unit}, against ${$c(rise.from)} before.\n\nPlease confirm the price in our agreement and credit the difference on what was billed above it.\n\nThanks,\n${d?.profile?.gm || 'Purchasing'}, ${room}`,
  };
}

/** When the deal is cost-plus: ask for the cost change behind the rise. */
function costDraft(d, rise) {
  const room = d?.profile?.name || 'our restaurant';
  return {
    to: rise.vendor,
    subject: `${rise.item}: the cost behind the increase`,
    body: `Hi ${rise.vendor} team,\n\nOur deal is your cost plus an agreed markup. On our last invoices for ${room}, ${rise.item.toLowerCase()} went from ${$c(rise.from)} to ${$c(rise.to)} per ${rise.unit}.\n\nCan you show us the change in your cost behind it, and confirm the markup is still the one we agreed?\n\nThanks,\n${d?.profile?.gm || 'Purchasing'}, ${room}`,
  };
}

/** The email asking the current supplier to match a quote the person has in hand. */
export function matchDraft(d, line, quoteVendor) {
  const room = d?.profile?.name || 'our restaurant';
  return {
    to: line.now.vendor,
    subject: `${line.item}: can you match this price?`,
    body: `Hi ${line.now.vendor} team,\n\nWe have a quote for ${line.item.toLowerCase()} at ${$c(line.quote.price)} per ${line.quote.unit} from ${quoteVendor}. We pay you ${$c(line.now.price)} per ${line.now.unit} now.\n\nWe'd rather stay with you. Can you match it, or come close, and hold it for ${isFresh(line.item) ? HOLD_DAYS.fresh : HOLD_DAYS.other} days?\n\nThanks,\n${d?.profile?.gm || 'Purchasing'}, ${room}`,
  };
}

/** The email starting an order with a new supplier at the price they quoted. */
function switchDraft(d, line) {
  const room = d?.profile?.name || 'our restaurant';
  return {
    to: line.quote.vendor,
    subject: `Starting an order for ${room}`,
    body: `Hi ${line.quote.vendor} team,\n\nThanks for the quote. We'd like to start buying ${line.item.toLowerCase()} from you at ${$c(line.quote.price)} per ${line.quote.unit}.\n\nBefore the first order, can you confirm the price for ${isFresh(line.item) ? HOLD_DAYS.fresh : HOLD_DAYS.other} days, your order minimum and your delivery days? We'll want to taste a sample first.\n\nThanks,\n${d?.profile?.gm || 'Purchasing'}, ${room}`,
  };
}

/** The quote request, with what the kitchen said it could take carried in ("also quote frozen"). */
function quoteAsk(d, items, name, slots, top) {
  const protein = isProteinByWeight(top);
  const q = quoteRequest(d, items, name, { pack: !protein && (slots.pack === 'yes' || slots.pack === 'depends') });
  const extra = !protein ? '' : slots.pack === 'cut' ? ' Please also quote whole sides, or a different portion size.' : slots.pack === 'frozen' ? ' Please also quote frozen.' : slots.pack === 'depends' ? ' If quality holds, please also quote whole sides and frozen.' : '';
  return extra ? { ...q, body: q.body.replace('\n\nThanks,', `${extra}\n\nThanks,`) } : q;
}

const FRESH_TRADEOFF = 'Fresh fish and produce follow the market. If the market moved, the answer is a second price, not a rollback.';
const PRODUCE_CAUTION = 'Produce like lettuce often jumps when the growing region changes. A long hold can cost more than waiting, so ask for a few weeks at most.';
const CLARIFY = /\b(what (do|does) (you|that|it) mean|not sure what you mean|don'?t (understand|follow|get it))\b/;

export const purchasing = {
  area: 'purchasing',
  page: 'purchasing',
  topics: ['purchasing', 'stock', 'menu'],
  name: 'supplier prices',

  /**
   * Does this message belong to supplier prices. A room (`d`, optional) lets
   * it also claim its own suppliers' and items' names ("what about romaine?").
   */
  matches(message, d = null) {
    const q = low(message);
    const hits = WORDS.filter((w) => w.test(q)).length;
    let s = Math.min(1, hits * 0.5 + (/\bsav(e|ing)\b/.test(q) && hits ? 0.25 : 0));
    if (catAsked(q) && SPEND.test(q)) s = Math.max(s, 0.5);
    if (d && (vendorNamed(d, q) || (itemsNamed(d, q).length && (SPEND.test(q) || /\bwhat about\b/.test(q))))) s = Math.max(s, 0.5);
    return s;
  },

  facts(d, ctx = {}) {
    const t = riseTotal(d);
    const total = t ? [{
      id: 'purchasing:total', topic: 'purchasing', label: 'Supplier prices', go: 'purchasing', claim: 'obs',
      text: `Altogether, supplier prices added ${$(t.period)} to your bills in the last 28 days, about ${$(t.weekly)} a week at what you buy now. That is the figure Supplier prices leads with, net of any price that came down.`,
      say: `Altogether, supplier prices added about ${$(t.weekly)} a week.`,
      todo: topRise(d) ? `Start with ${low(topRise(d).item)} from ${topRise(d).vendor}, the biggest rise.` : 'Open Supplier prices and start with the biggest rise.',
    }] : [];
    return [...scanFacts(d, { quotes: ctx.quotes || [] }), ...total, ...recordFacts(d)];
  },

  /**
   * A question about the room's own invoices ("how much do we spend on
   * produce?", "what about romaine?", "what about Sysco?"), answered in one
   * sentence from recordFacts(), or null when it is not one. A distributor
   * not on the invoices is said so, with the inputs screen to add one.
   */
  answer(d, ctx = {}, text = '') {
    const l = low(text);
    if (!l) return null;
    const outside = namedOutside(d, l);
    const top = topRise(d);
    if (outside) {
      const where = top ? `${stop(`Your biggest price rise is ${low(top.item)} from ${top.vendor}`)}` : concentration(d)[0] ? stop(`Your biggest supplier is ${concentration(d)[0].vendor}`) : '';
      return { say: `I don't see ${outside} on your invoices yet. ${where}`.trim(), detail: `Add a recent ${outside} invoice and I will check it line by line.`, act: { kind: 'go', page: 'inputs' }, cites: ['inputs'] };
    }
    const v = vendorNamed(d, l);
    const items = itemsNamed(d, l);
    if (items.length && (!v || items.every((r) => r.vendor === v))) {
      const r = items[0];
      const also = items.find((x) => x !== r && itemKey(x.item) === itemKey(r.item));
      const say = `${r.item} from ${r.vendor} is ${$c(r.p1)} a ${r.unit}, ${r.p1 === r.p0 ? 'the same as before' : `${r.p1 > r.p0 ? 'up' : 'down'} from ${$c(r.p0)}`}.`;
      return { say: also ? `${say} You also buy it from ${also.vendor} at ${$c(also.p1)} a ${also.unit}.` : say, detail: `You bought ${unitsOf(r.q1, r.unit)} in the last 28 days, ${$(r.p1 * r.q1)}.${r.p1 > r.p0 && r.priceLeg > 0 ? ` The rise costs about ${$(r.priceLeg / WEEKS_PER_PERIOD)} a week at what you buy now.` : ''}`, cites: ['purchasing'] };
    }
    if (v) {
      const s = concentration(d).find((x) => x.vendor === v);
      const rise = creep(d).find((r) => r.vendor === v);
      return { say: `You spent ${$(s.spend)} with ${v} in the last 28 days. That is ${Math.round(s.share * 100)}% of your spend.`, detail: rise ? `Their biggest rise: ${low(rise.item)}, ${moveSay({ p0: rise.from, p1: rise.to, pct: rise.pct })}.` : `Nothing from ${v} went up on your last invoices.`, cites: ['purchasing'] };
    }
    const c = catAsked(l);
    if (c) {
      const rows = invoices(d);
      const mine = rows.filter((r) => catOf(r.item) === c.id);
      const total = rows.reduce((s, r) => s + r.p1 * r.q1, 0);
      if (!mine.length || !(total > 0)) return { say: `I don't see any ${c.say} on your invoices yet.`, detail: 'Add a recent invoice and I will check it.', act: { kind: 'go', page: 'inputs' }, cites: ['inputs'] };
      const spend = mine.reduce((s, r) => s + r.p1 * r.q1, 0);
      const rise = creep(d).find((r) => catOf(r.item) === c.id);
      return { say: `You spent ${$(spend)} on ${c.say} in the last 28 days. That is ${Math.round((spend / total) * 100)}% of your spend.`, detail: `Grouped by item name: ${names(mine.slice(0, 6))}.${rise ? ` The biggest rise: ${low(rise.item)} from ${rise.vendor}, up ${pctOf(rise)}%.` : ''}`, cites: ['purchasing'] };
    }
    return null;
  },

  diagnose(d, ctx = {}) {
    const rises = creep(d);
    const jumps = rises.filter((r) => r.pct >= JUMP);
    const findings = [];
    if (rises.length) {
      const top = rises[0];
      // One figure for what supplier prices cost: the page's own, by the week. Only when that is not there, the top rise alone.
      const total = riseTotal(d);
      const weekly = total ? total.weekly : top.weekly;
      // The whole is net of prices that came down, so it can be smaller than the one rise named first: say why.
      const offset = !!total && total.weekly < top.weekly;
      findings.push({
        id: 'creep', title: 'Supplier prices went up',
        say: `${top.item} from ${top.vendor} went up ${Math.round(top.pct)}%. ${total ? `${offset ? 'Other prices came down, so altogether supplier prices added' : 'Altogether, supplier prices added'} about ${$(weekly)} a week.` : `That is about ${$(weekly)} a week.`}`,
        detail: `${total ? 'The weekly figure counts every price change on your invoices, the same as Supplier prices shows for 28 days. ' : ''}${top.item} went from ${$c(top.from)} to ${$c(top.to)} a ${top.unit}, ${top.when}.${jumps.length ? ` ${jumps.length} ${jumps.length === 1 ? 'item' : 'items'} went up ${JUMP}% or more on your last invoices${jumps.length > 1 ? `: ${list(jumps.slice(0, 3).map((r) => low(r.item)))}` : ''}.` : ''} Weekly figures are at what you buy now.`,
        stake: { value: weekly, unit: 'a week', claim: 'obs' }, cites: ['purchasing'],
      });
    }
    compared(d, ctx).forEach((c, i) => {
      if (!c.cheaper.length) return;
      findings.push({
        id: `quote:${i}`, title: `${c.vendor} is cheaper on some items`,
        say: `${c.vendor}'s quote is cheaper on ${c.cheaper.length === 1 ? low(c.cheaper[0].item) : `${c.cheaper.length} items`}. About ${$(c.weekly)} a week, if the invoices match.`,
        detail: c.unmatched.length ? `${c.unmatched.length} ${c.unmatched.length === 1 ? 'line' : 'lines'} on the quote did not match anything you buy, so I left ${c.unmatched.length === 1 ? 'it' : 'them'} out.` : 'Every line on the quote matched something you buy.',
        stake: { value: c.weekly, unit: 'a week', claim: 'est' }, cites: ['purchasing'],
      });
    });
    sameItemAcrossVendors(d).slice(0, 1).forEach((s) => findings.push({
      id: 'same', title: `Two prices for ${low(s.item)}`,
      say: `You pay two prices for ${low(s.item)}. Buying it all from ${s.cheaper.vendor} would save about ${$(s.weekly)} a week.`,
      detail: `${s.dearer.vendor} charges ${$c(s.dearer.price)} a ${s.dearer.unit}; ${s.cheaper.vendor} charges ${$c(s.cheaper.price)} a ${s.cheaper.unit}.`,
      stake: { value: s.weekly, unit: 'a week', claim: 'est' }, cites: ['purchasing'],
    }));
    packSizes(d).slice(0, 1).forEach((p) => findings.push({
      id: 'pack', title: `A cheaper pack of ${low(p.item)}`,
      say: `${p.better.item} costs less per piece than ${p.item}. That is about ${$(p.weekly)} a week.`,
      detail: `${$c(p.perPiece)} a piece against ${$c(p.better.perPiece)} a piece.`,
      stake: { value: p.weekly, unit: 'a week', claim: 'est' }, cites: ['purchasing'],
    }));
    const share = concentration(d)[0];
    if (share) findings.push({ id: 'share', title: `${share.vendor} is your biggest supplier`, say: `${share.vendor} gets ${Math.round(share.share * 100)}% of your spend. That is where a second price matters most.`, detail: `${$(share.spend)} in the last 28 days, on ${share.items} items.`, cites: ['purchasing'] });
    const needs = [];
    if (!compared(d, ctx).length) {
      needs.push('A price list or quote from a second supplier');
      findings.push({ id: 'second', title: 'No second price yet', say: 'I only see what your current suppliers charge. A second price is the strongest thing to bring to them.', cites: ['inputs'], needs: 'A price list or quote from a second supplier' });
    }
    if (!invoices(d).some((r) => r.date || r.movedAt)) needs.push('Invoice dates, to see the week each price moved');
    // A distributor the person named that is not on the invoices ("our sysco rep raised prices"): said first, never guessed at.
    const outside = ctx.heard ? namedOutside(d, ctx.heard) : null;
    let unseen = null;
    if (outside) {
      unseen = { id: 'unseen', title: `${outside} is not on your invoices`, say: `I don't see ${outside} on your invoices yet. ${rises.length ? stop(`Your biggest price rise is ${low(rises[0].item)} from ${rises[0].vendor}`) : 'Add a recent invoice and I will check it.'}`, detail: `Add a recent ${outside} invoice and I will check it line by line.`, cites: ['inputs'], needs: `A recent ${outside} invoice` };
      // It carries what the rises cost (observed) so the rest of the opening can name it.
      const creepF = findings.find((f) => f.id === 'creep');
      if (creepF) unseen.stake = creepF.stake;
      needs.unshift(`A recent ${outside} invoice`);
      findings.unshift(unseen);
    }
    const ranked = findings.filter((f) => f.stake).sort((a, b) => b.stake.value - a.stake.value);
    const lead = unseen || ranked[0] || findings[0] || null;
    return { findings: lead ? [lead, ...findings.filter((f) => f !== lead)] : [], lead, clear: !ranked.length && !unseen, needs };
  },

  questions(d, ctx = {}, slots = {}) {
    const top = topRise(d);
    const vendor = top?.vendor || concentration(d)[0]?.vendor || 'your main supplier';
    const item = top ? low(top.item) : 'your biggest items';
    const haveSecond = compared(d, ctx).length > 0 || sameItemAcrossVendors(d).length > 0;
    const unsure = [/\b(not sure|don'?t know|no idea|no clue|idk|dunno|maybe|unsure|check)\b/];
    const yes = [/^(yes|yeah|yep|yup|we are|we do|locked|signed)\b/, /\bcontract\b/, /\buntil\b/, /\blocked\b/, /\bfixed price\b/];
    const no = [/^(no|nope|nah|not really|we don'?t|we are not)\b/, /\bno contract\b/, /\bfree\b/];
    const costPlus = [/\bcost[- ]?plus\b/, /\bmark[- ]?up\b/, /\b(over|above|on top of) (their|the) cost\b/];
    const named = (text) => (text ? namedOutside(d, text) : null);
    const hint = `Look for "contract" or "market" next to the price on your last ${vendor} invoice, or ask your rep.`;
    const protein = isProteinByWeight(top);
    const all = [
      {
        id: 'contract', ask: `Do you have a price deal with ${vendor} that locks you in?`,
        why: 'A contract decides what we can ask for: a credit if you are locked in, a better price if you are free to shop.',
        answers: [{ id: 'locked', label: 'Yes, locked in', words: yes }, { id: 'free', label: 'No contract', words: no }, { id: 'cost-plus', label: 'Their cost plus a markup', words: costPlus }, { id: 'unsure', label: 'Not sure', words: unsure }],
        free: true, lasting: true,
        note: (a, text) => (a === 'locked' ? `We have a price deal with ${vendor}${text && /\b(until|through|till|ends?)\b/i.test(text) ? `: ${text.replace(/^(yes|yeah|yep)[,. ]*/i, '')}` : ''}` : a === 'free' ? `We have no price contract with ${vendor}` : a === 'cost-plus' ? `We buy from ${vendor} at their cost plus a markup` : null),
        ack: (a, text) => {
          const other = named(text);
          if (other) return `Got it. I don't see ${other} on your invoices yet, so add a recent one and I will check it.`;
          if (a === 'unsure' && text && CLARIFY.test(low(text))) return `${stop(`I mean a signed price deal with ${vendor}`)} ${hint}`;
          if (a === 'unsure' && (!text || unsure.some((w) => w.test(low(text))))) return `That's OK. ${hint}`;
          return null;
        },
      },
      {
        id: 'keep', ask: `Do you want to keep working with ${vendor}?`,
        why: 'If the relationship matters, we lead with a friendly ask and a price hold, not a threat to leave.',
        example: `I mean: would you stay with ${vendor} if the price is fair? Like "Yes, they are good" or "Ready to move".`,
        answers: [{ id: 'keep', label: 'Yes, they are good', words: [/^(yes|yeah|yep|sure|definitely)\b/, /\b(good|great|love|keep|like them)\b/] }, { id: 'open', label: 'If the price is right', words: [/\b(price is right|depends|if)\b/] }, { id: 'move', label: 'Ready to move', words: [/^(no|nope|nah)\b/, /\b(move|switch|leave|done with|ready)\b/] }, { id: 'unsure', label: 'Not sure', words: [...unsure, CLARIFY] }],
        free: true, skipIf: slots.contract === 'locked' || slots.contract === 'cost-plus', lasting: true,
        note: (a) => (a === 'keep' ? `We want to keep ${vendor}` : a === 'move' ? `We are ready to move off ${vendor}` : null),
        ack: (a, text) => (a === 'unsure' && text && CLARIFY.test(low(text)) ? `I mean: would you stay with ${vendor} if the price is fair? I will take it as not sure for now.` : null),
      },
      {
        id: 'second', ask: `Is there another supplier you would trust for ${item}?`,
        why: 'A real price from someone you would actually buy from is what gets a supplier to move.',
        example: `I mean another supplier you would buy ${item} from. Just the name is fine.`,
        answers: [{ id: 'yes', label: 'Yes, I have one', words: [/^(yes|yeah|yep|sure|we do|i do|we got|i got|there'?s|there is|i know|we use|we used)\b/, /\b(have one|another|used to)\b/] }, { id: 'no', label: 'Not yet', words: [/^(no|nope|nah|not)\b/, /\b(none|nobody|no one)\b/] }],
        free: true, skipIf: haveSecond, lasting: true,
        note: (a, text) => {
          const n = a === 'no' ? '' : nameFrom(String(text || '').replace(/^(yes|yeah|yep|yup|sure|i do|we do)\b[,. !]*/i, ''));
          return n ? `A second supplier we trust for ${item}: ${n}` : null;
        },
        ack: (a, text) => {
          if (a === 'no') return null;
          const rest = String(text || '').replace(/^(yes|yeah|yep|yup|sure|i do|we do)\b[,. !]*/i, '').trim();
          const n = nameFrom(rest);
          if (n && isCashCarry(n)) return `${n} is a warehouse store, so check the shelf price there instead of emailing.`;
          if (n) return `Got it: ${n}.`;
          if (rest) return 'Got it. I left their name off the email, so add it before you send.';
          return null;
        },
      },
      protein ? {
        id: 'pack', ask: `Could the kitchen take a different cut or size of ${item}, cut it in-house, or use frozen?`,
        why: 'For fish and meat bought by the pound, the cut, the size and fresh or frozen move the price most.',
        answers: [
          { id: 'cut', label: 'A different cut or size', words: [/^(yes|yeah|yep|sure|ok)\b/, /\b(cut|size|sides?|whole|portion|in-house|in house|butcher)\b/] },
          { id: 'frozen', label: 'Frozen is OK', words: [/\bfrozen\b/] },
          { id: 'depends', label: 'If quality holds', words: [/\b(depends|quality|maybe|taste)\b/] },
          { id: 'no', label: 'No', words: [/^(no|nope|nah)\b/, /\b(can'?t|won'?t|picky)\b/, /\b(no|never|not) frozen\b/] },
        ],
        free: true, skipIf: !top,
      } : {
        id: 'pack', ask: `Could the kitchen take ${item} in a bigger pack or another brand?`,
        why: 'A different pack or brand is often the quickest price cut, but only if the kitchen will use it.',
        answers: [{ id: 'yes', label: 'Yes', words: [/^(yes|yeah|yep|sure|ok)\b/, /\bcould\b/] }, { id: 'depends', label: 'If quality holds', words: [/\b(depends|quality|maybe|taste)\b/] }, { id: 'no', label: 'No', words: [/^(no|nope|nah)\b/, /\b(can'?t|won'?t)\b/] }],
        free: true, skipIf: !top,
      },
    ];
    // Never more than QUESTIONS_MAX in one conversation: what another consultant asked before the handoff counts.
    const before = askedBefore(ctx);
    const qs = all.filter((q) => !q.skipIf);
    return before ? qs.slice(0, Math.max(0, QUESTIONS_MAX - before)) : qs;
  },

  options(d, ctx = {}, slots = {}) {
    const rises = creep(d);
    const top = rises[0];
    const out = [];
    const fixed = slots.contract === 'locked';
    const costPlus = slots.contract === 'cost-plus';
    const tied = fixed || costPlus;
    if (top) {
      const row = rowOf(d, top.item, top.vendor);
      const vendorRises = rises.filter((r) => r.vendor === top.vendor && r.pct > 0);
      if (fixed) {
        const term = (String(slots['contract:text'] || '').match(/\b(until|through|thru|till|ends?)\b.*$/i) || [''])[0].replace(/[.!?]+$/, '');
        out.push({
          id: 'contract-check', title: `Check ${top.vendor}'s bill against your deal`,
          say: 'If your price is locked, a jump like this is most likely a billing mistake. Ask them to confirm the deal price and credit the difference.',
          tradeoff: 'Have your deal in hand first. If it turns out to be cost-plus, the price can move with their cost.',
          effort: 'a few minutes', risk: { level: 'low', why: 'You are only asking them to bill what you agreed.' },
          act: { kind: 'email', ...contractDraft(d, top, term) }, proves: `The next ${top.vendor} invoice shows the deal price, and a credit.`, testable: true,
          chosen: { item: top.item, vendor: top.vendor, price: top.to, unit: top.unit, aim: 'lower' },
        });
      } else if (costPlus) {
        out.push({
          id: 'cost-basis', title: `Ask ${top.vendor} what their cost did`,
          say: 'With a markup on their cost, the fair question is how much their own cost went up. Ask to see it.',
          tradeoff: 'If their cost really went up, the markup is fair, and the next step is a second price for when the deal ends.',
          effort: 'a few minutes', risk: { level: 'low', why: 'Asking to see the cost is normal on a cost-plus deal.' },
          act: { kind: 'email', ...costDraft(d, top) }, proves: `The next ${top.vendor} invoice shows the ${low(top.item)} price.`, testable: true,
          chosen: { item: top.item, vendor: top.vendor, price: top.to, unit: top.unit, aim: 'lower' },
        });
      } else {
        out.push({
          id: 'ask-back', title: `Ask ${top.vendor} why ${low(top.item)} went up ${pctOf(top)}%`,
          say: `The rise costs about ${$(top.weekly)} a week. Ask what changed, and for the old price or a credit.`,
          tradeoff: isFresh(top.item) ? FRESH_TRADEOFF : 'They may say no. Even then, asking usually gets you a price hold.',
          effort: 'a few minutes', risk: { level: 'low', why: 'You keep the supplier either way.' },
          act: { kind: 'email', ...vendorDraft(row, d) }, proves: `The next ${top.vendor} invoice shows the ${low(top.item)} price.`, testable: true,
          chosen: { item: top.item, vendor: top.vendor, price: top.to, unit: top.unit, aim: 'lower' },
        });
        const fresh = vendorRises.some((r) => isFresh(r.item));
        out.push({
          id: 'hold', title: `Ask ${top.vendor} to hold its prices`,
          say: `Ask for a price hold on ${vendorRises.length > 1 ? 'everything that went up' : low(top.item)}, and a credit on the last delivery.`,
          tradeoff: fresh ? 'It keeps today’s higher price and only stops the next rise. Fresh fish and produce are priced by the market, so most suppliers hold a few weeks at most, or give a fixed price on frozen.' : 'It keeps today’s higher price. It only stops the next rise.',
          effort: 'a few minutes', risk: { level: 'low', why: 'Suppliers say yes to a hold far more often than to a rollback.' },
          act: { kind: 'email', ...holdDraft(d, top.vendor, vendorRises) }, proves: `The next ${top.vendor} invoices show the same prices, not higher ones.`, testable: true,
          chosen: { item: top.item, vendor: top.vendor, price: top.to, unit: top.unit, aim: 'hold' },
        });
      }
      // The next supplier with a big rise gets its own ask: the deal (if any) is with the first one only.
      const other = rises.find((r) => r.vendor !== top.vendor && r.pct >= JUMP);
      if (other) {
        const otherRises = rises.filter((r) => r.vendor === other.vendor && r.pct > 0);
        out.push({
          id: 'ask-other', title: `Ask ${other.vendor} why ${low(other.item)} went up ${pctOf(other)}%`,
          say: `The rise costs about ${$(other.weekly)} a week. Ask what changed, and for a short price hold.`,
          tradeoff: catOf(other.item) === 'produce' ? PRODUCE_CAUTION : isFresh(other.item) ? FRESH_TRADEOFF : 'They may say no. Even then, asking usually gets you a price hold.',
          effort: 'a few minutes', risk: { level: 'low', why: 'You keep the supplier either way.' },
          act: { kind: 'email', ...askHoldDraft(d, other.vendor, otherRises) }, proves: `The next ${other.vendor} invoice shows the ${low(other.item)} price.`, testable: true,
          chosen: { item: other.item, vendor: other.vendor, price: other.to, unit: other.unit, aim: 'lower' },
        });
      }
    }
    compared(d, ctx).forEach((c) => {
      const best = c.cheaper[0];
      if (!best) return;
      out.push({
        id: 'match', title: `Ask ${best.now.vendor} to match ${c.vendor} on ${low(best.item)}`,
        say: 'Show your supplier the quote and ask them to match it.',
        tradeoff: 'Only use a real quote for the same product. If they match, you keep the supplier you know.',
        stake: { value: best.weekly, unit: 'a week', claim: 'est' }, effort: 'a few minutes', risk: { level: 'low', why: 'You stay with them if they match.' },
        act: { kind: 'email', ...matchDraft(d, best, c.vendor) }, proves: `The next ${best.now.vendor} invoice shows the ${low(best.item)} price.`, testable: true,
        chosen: { item: best.item, vendor: best.now.vendor, price: best.now.price, unit: best.now.unit, aim: 'lower' },
      });
      if (!tied) out.push({
        id: 'switch', title: `Move ${low(best.item)} to ${c.vendor}`,
        say: `Buy ${low(best.item)} from ${c.vendor} and keep everything else where it is.`,
        tradeoff: 'One more delivery to check in, a new rep, and a sample to taste first.',
        stake: { value: best.weekly, unit: 'a week', claim: 'est' }, effort: 'this week', risk: { level: 'medium', why: 'A new supplier can miss a delivery while you learn each other.' },
        act: { kind: 'email', ...switchDraft(d, best) }, proves: `Your next ${c.vendor} invoice shows the price you were quoted.`, testable: true,
        // The follow-up reads the new supplier's row at the quoted price, per base unit; `was` is what you paid per base unit before.
        chosen: { item: best.item, vendor: best.quote.vendor, price: best.quote.price, unit: best.quote.unit, aim: 'reach', was: best.perNow },
      });
    });
    sameItemAcrossVendors(d).slice(0, 1).forEach((s) => {
      if (tied) return;
      out.push({
        id: 'move-item', title: `Buy all your ${low(s.item)} from ${s.cheaper.vendor}`,
        say: `You already buy it from ${s.cheaper.vendor} for less.`,
        tradeoff: 'Check it is the same product and that they can cover your volume.',
        stake: { value: s.weekly, unit: 'a week', claim: 'est' }, effort: 'this week', risk: { level: 'low', why: 'You already buy from them.' },
        act: { kind: 'go', page: 'purchasing' }, proves: `Your next invoices show all ${low(s.item)} at the lower price.`, testable: true,
        chosen: { item: s.item, vendor: s.cheaper.vendor, price: s.cheaper.price, unit: s.cheaper.unit, aim: 'reach', was: s.dearer.perBase },
      });
    });
    if (top && !compared(d, ctx).length) {
      const cat = catOf(top.item);
      const items = rises.filter((r) => r.vendor === top.vendor && r.pct > 0 && catOf(r.item) === cat).slice(0, 4).map((r) => r.item);
      const name = secondName(slots);
      const shop = name && isCashCarry(name);
      const title = tied ? 'Line up a price for when the deal ends' : shop ? `Check the shelf price at ${name}` : slots.second === 'no' ? `Find a second supplier for ${low(top.item)}` : `Get a second price on ${low(top.item)}`;
      out.push(shop ? {
        id: 'quotes', title,
        say: 'Check the shelf price for the same spec next time you are there, and add it here.',
        tradeoff: 'Cash and carry means you pick it up and pay on the spot. No delivery, and shelf prices change week to week.',
        effort: 'this week', risk: { level: 'low', why: 'Looking at a shelf price costs nothing.' },
        act: { kind: 'go', page: 'inputs' },
        proves: 'Their shelf price, once you add it, is a quote. Only your next invoices prove a saving.', testable: false,
        chosen: { item: top.item, vendor: name, price: top.to, unit: top.unit, aim: 'quote' },
      } : {
        id: 'quotes', title,
        say: tied ? 'Ask another supplier for a quote now, so you have a real price in hand when the deal is up.' : 'Ask another supplier for a quote. Add it here and I will compare it line by line.',
        tradeoff: 'It takes a week or two, and the cheapest quote can come with bigger minimums or fewer delivery days.',
        effort: 'this week', risk: { level: 'low', why: 'Asking for a quote costs nothing.' },
        act: { kind: 'email', ...quoteAsk(d, items.length ? items : [top.item], name, slots, top) },
        proves: 'Their price, once you add it, is a quote. Only your next invoices prove a saving.', testable: false,
        chosen: { item: top.item, vendor: name || '', price: top.to, unit: top.unit, aim: 'quote' },
      });
    }
    const pk = packSizes(d)[0];
    if (pk) out.push({
      id: 'pack', title: `Switch to ${low(pk.better.item)}`,
      say: 'Same product in a pack that costs less per piece.',
      tradeoff: 'A bigger pack needs room on the shelf and can go off before you use it.',
      stake: { value: pk.weekly, unit: 'a week', claim: 'est' }, effort: 'a few minutes', risk: { level: 'low', why: 'You can switch back on the next order.' },
      act: { kind: 'go', page: 'purchasing' }, proves: 'Your next invoices show the cheaper pack.', testable: true,
      chosen: { item: pk.better.item, vendor: pk.better.vendor, price: pk.better.price, unit: 'pack', aim: 'pack', from: pk.item },
    });
    return out;
  },

  recommend(options, slots = {}) {
    const has = (id) => options.some((o) => o.id === id);
    const tied = slots.contract === 'locked' || slots.contract === 'cost-plus';
    if (slots.contract === 'locked' && has('contract-check')) return { id: 'contract-check', why: 'Your price is locked, so a jump like this is a billing mistake or a cost-plus deal. Check it against your deal first.' };
    if (slots.contract === 'cost-plus' && has('cost-basis')) return { id: 'cost-basis', why: 'On a cost-plus deal, the fair question is what their cost did. Ask to see it before anything else.' };
    if (has('match') && slots.keep !== 'move') return { id: 'match', why: 'A real quote is the strongest thing to bring, and you keep a supplier you like.' };
    if (has('switch') && slots.keep === 'move' && !tied) return { id: 'switch', why: 'You are ready to move, and the quote is cheaper on what you buy most.' };
    if (has('move-item') && !tied) return { id: 'move-item', why: 'You already buy it for less from another supplier. No new account needed.' };
    if (slots.second === 'yes' && slots.keep !== 'keep' && has('quotes')) return { id: 'quotes', why: 'A real second price makes the ask land.' };
    if (has('ask-back')) return { id: 'ask-back', why: 'It takes a few minutes and costs nothing. If they say the market moved, we get a second price next.' };
    return options[0] ? { id: options[0].id, why: 'It is the quickest of these to do.' } : null;
  },

  followUp(d, ctx = {}, slots = {}, chosen = null) {
    const aim = chosen?.aim || (chosen?.kind === 'quote' ? 'quote' : 'lower');
    if (aim === 'quote') {
      const got = compared(d, ctx);
      if (!got.length) return { say: 'No quote yet. When it comes in, add it and I will compare it line by line.', detail: 'A quote is a price someone offered. Only your next invoices prove a saving.', check: { status: 'waiting', proves: 'quote' } };
      const c = got[0];
      return c.cheaper.length
        ? { say: `${c.vendor}'s quote is in. It is cheaper on ${c.cheaper.length === 1 ? low(c.cheaper[0].item) : `${c.cheaper.length} items`}.`, stake: { value: c.weekly, unit: 'a week', claim: 'est' }, check: { status: 'quote-in', proves: 'quote' }, reopen: true }
        : { say: `${c.vendor}'s quote is in, and it is not cheaper on anything you buy. That is still useful: your prices are fair.`, check: { status: 'worked', proves: 'quote' } };
    }
    if (!chosen?.item) return { say: 'Nothing to check yet. Pick a choice and I will watch the invoices for it.', check: { status: 'unknown', proves: 'invoice' } };
    const vendor = chosen.vendor || '';
    if (aim === 'pack') {
      const still = invoices(d).find((r) => itemKey(r.item) === itemKey(chosen.from) && r.q1 > 0);
      const now = rowOf(d, chosen.item, vendor);
      if (still) return { say: `You still buy ${low(still.item)}. Switch on the next order and I will check the invoice.`, check: { status: 'waiting', proves: 'invoice', item: chosen.item } };
      if (now) return { say: `It worked. Your invoices show ${low(now.item)} now, not the dearer pack.`, check: { status: 'worked', proves: 'invoice', item: now.item } };
      return { say: `I can't see ${low(chosen.item)} on your invoices yet. Add the latest invoice and I will check.`, check: { status: 'unknown', proves: 'invoice', item: chosen.item }, act: { kind: 'go', page: 'inputs' } };
    }
    const row = rowOf(d, chosen.item, vendor);
    if (!row) {
      if (aim === 'reach') return { say: `No ${vendor} invoice for ${low(chosen.item)} yet. When one comes in, add it and I will check the price.`, detail: 'Until then nothing has changed, and nothing is counted.', check: { status: 'waiting', proves: 'invoice', item: chosen.item }, act: { kind: 'go', page: 'inputs' } };
      return { say: `I can't see ${low(chosen.item)}${vendor ? ` from ${vendor}` : ''} on your invoices any more. Add the latest invoice and I will check.`, check: { status: 'unknown', proves: 'invoice', item: chosen.item }, act: { kind: 'go', page: 'inputs' } };
    }
    const ur = parseUnit(row.unit);
    const uc = parseUnit(chosen.unit || row.unit);
    const price = Number(chosen.price);
    if (!Number.isFinite(price) || ur.base !== uc.base) {
      return { say: `${row.vendor} bills ${low(row.item)} by the ${row.unit}, not the way we planned, so I can't compare the two prices.`, detail: 'Check the unit on the invoice and the quote, and add the right one.', check: { status: 'unknown', proves: 'invoice', item: row.item }, act: { kind: 'go', page: 'inputs' } };
    }
    const nowPer = row.p1 / ur.per;
    const aimPer = price / uc.per;
    const qtyBase = row.q1 * ur.per;
    if (aim === 'reach') {
      const was = Number(chosen.was);
      const others = invoices(d).filter((r) => r !== row && itemKey(r.item) === itemKey(row.item) && !sameVendor(r.vendor, row.vendor) && r.q1 > 0);
      if (nowPer > aimPer + 0.004) {
        if (Number.isFinite(was) && nowPer > was + 0.004) return { say: `It went the wrong way. ${row.vendor} billed ${low(row.item)} at ${$c(row.p1)} a ${row.unit}, more than you paid before.`, detail: 'Ask them to bill the price they quoted, or move it back.', act: { kind: 'go', page: 'purchasing' }, check: { status: 'worse', proves: 'invoice', item: row.item, before: aimPer, now: nowPer } };
        return { say: `${row.vendor} billed ${low(row.item)} at ${$c(row.p1)} a ${row.unit}, above the ${$c(price)} you were after. Ask them to bill the price they quoted.`, check: { status: 'short', proves: 'invoice', item: row.item, before: aimPer, now: nowPer } };
      }
      if (others.length) return { say: `${row.vendor} billed ${low(row.item)} at ${$c(row.p1)} a ${row.unit}, the price you were after. You still buy some from ${others[0].vendor}.`, detail: 'Once it all comes from one supplier, I will count what it saves.', check: { status: 'waiting', proves: 'invoice', item: row.item, now: nowPer } };
      const weekly = Number.isFinite(was) && was > nowPer ? ((was - nowPer) * qtyBase) / WEEKS_PER_PERIOD : null;
      return {
        say: `It worked. ${row.item} from ${row.vendor} is ${$c(row.p1)} a ${row.unit} on the invoice, the price you were after.`,
        detail: weekly ? 'That is against what you paid before, at what you buy now. The invoice is the proof.' : 'The invoice is the proof.',
        ...(weekly ? { stake: { value: weekly, unit: 'a week', claim: 'obs' } } : {}),
        check: { status: 'worked', proves: 'invoice', item: row.item, before: Number.isFinite(was) ? was : aimPer, now: nowPer },
      };
    }
    if (nowPer < aimPer - 0.004) {
      const weekly = ((aimPer - nowPer) * qtyBase) / WEEKS_PER_PERIOD;
      return {
        say: `It worked. ${row.item} is ${$c(row.p1)} a ${row.unit} on the new invoice, down from ${$c(price)}.`,
        detail: `At what you buy now that is about ${$(weekly)} a week back. The invoice is the proof.`,
        stake: { value: weekly, unit: 'a week', claim: 'obs' },
        check: { status: 'worked', proves: 'invoice', item: row.item, before: price, now: row.p1 },
      };
    }
    if (nowPer > aimPer + 0.004) {
      return { say: `It went the wrong way. ${row.item} is ${$c(row.p1)} a ${row.unit} now, up from ${$c(price)}.`, detail: 'Time for a second price. I can draft the quote request.', act: { kind: 'email', ...quoteRequest(d, [row.item]) }, check: { status: 'worse', proves: 'invoice', item: row.item, before: price, now: row.p1 } };
    }
    if (aim === 'hold') {
      return { say: `No rise. ${row.item} is still ${$c(row.p1)} a ${row.unit} on your last invoice.`, detail: `A hold shows as the same price on the next ${row.vendor} invoices. I will keep watching.`, check: { status: 'waiting', proves: 'invoice', item: row.item, before: price, now: row.p1 } };
    }
    return {
      say: `No change yet. ${row.item} is still ${$c(row.p1)} a ${row.unit} on your last invoice.`,
      detail: `Give it until the next ${row.vendor} delivery. If it is the same, send a short nudge.`,
      act: { kind: 'email', ...vendorDraft(row, d) },
      check: { status: 'waiting', proves: 'invoice', item: row.item, before: price, now: row.p1 },
    };
  },
};

export default purchasing;
