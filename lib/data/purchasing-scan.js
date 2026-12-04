/**
 * The scan for better supplier options, read from the room's own invoices.
 * Pure: no fetch, no feed. There is no live supplier price feed and none is
 * faked here, so "better options" means only what the room's records hold:
 *
 *  - creep: prices that went up between the two invoice periods, and what
 *    each rise costs a week at what you buy now (the model's own price leg,
 *    `d.inv`, divided into weeks: one source, never a second calculation)
 *  - sameItemAcrossVendors: the same item bought from two suppliers at
 *    different prices, compared per pound, gallon or piece
 *  - packSizes: the same product bought in two pack sizes, where one costs
 *    less per piece than the other
 *  - concentration: each supplier's share of what you spend
 *  - compareQuote: a quote or price sheet the person added, line by line
 *    against what they pay now; a line that does not match one invoice item
 *    exactly is listed, never guessed, and never given a figure
 *  - quoteRequest: the email that asks another supplier for a price on the
 *    same spec you buy now
 *  - quoteRowsFrom: a quote pasted or dropped in a conversation (CSV, TSV or
 *    a paste from a spreadsheet, read by lib/data/sniff.js) as quote rows.
 *    A quote is kept with the person's conversation only, never written
 *    into the invoices input, so no invoice figure ever moves because of it
 *
 * Invoices hold two 28-day periods (p0/q0 the 28 days before, p1/q1 the last
 * 28 days) with no dates; a row that carries `date` or `movedAt` (own data)
 * keeps it. Invoice figures are Observed; anything from a quote is Estimated
 * until an invoice shows it, and so is any what-if worked out from them
 * (buying all of an item at the lower of two prices, another pack size): no
 * invoice shows that saving yet.
 */
import { gridToTable, mapColumns } from './ingest.js';
import { money } from './model.js';
import { readAny } from './sniff.js';

/** The two periods every invoice row compares, in plain words. */
export const PERIOD = { before: 'the 28 days before', now: 'the last 28 days', between: 'between the 28 days before and the last 28 days' };
/** Invoice periods are 28 days: four weeks. */
export const WEEKS_PER_PERIOD = 4;
/** What a quote row may hold, so a saved price sheet stays small (mirrors the invoices input's limits). */
export const QUOTE_LIMITS = { rows: 200, item: 60, vendor: 40, unit: 20, price: 5000 };

const $ = (n) => money(Math.round(n));
const $c = (n) => money(n, { cents: true });

/* ------------------------------------------------------------------ names and units */

/** Units a count reads in as they are ("24 lb", "3 oz"); any other unit is a container and takes a plural ("24 cases"). */
const MEASURE_WORDS = new Set(['lb', 'lbs', 'oz', 'kg', 'g', 'gal', 'qt', 'l', 'ml', 'ea', 'each', 'ct', 'pc', 'pcs', '#', 'dz', 'doz']);

/** A count and its unit as a person writes them: "24 cases", "388 lb", "1 case", "5 bags". */
export function unitsOf(n, unit) {
  const u = String(unit || '').trim();
  const k = Math.round(Number(n) || 0);
  if (!u) return String(k);
  if (k === 1 || MEASURE_WORDS.has(u.toLowerCase()) || /\d|\s|\/|s$/i.test(u)) return `${k} ${u}`;
  return `${k} ${/(x|ch|sh)$/i.test(u) ? `${u}es` : `${u}s`}`;
}

/** Words that never tell two products apart. Grades, cuts and brands are kept: they do. */
const FILLER = new Set(['the', 'of', 'and', 'a', 'an', 'fresh', 'whole', 'case', 'cs', 'each', 'ea', 'pack', 'pk']);

/**
 * An item name reduced to a matching key: lower case, no accents or
 * punctuation, filler and pack counts dropped, plurals folded, words sorted.
 * "Salmon Fillets" and "salmon fillet" match; "Smoked salmon" does not.
 */
export function itemKey(name) {
  const words = String(name || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9/]+/g, ' ').split(/\s+/).filter(Boolean)
    .filter((w) => !FILLER.has(w) && !/^\d+(ct|count|pc|pcs)$/.test(w))
    .map((w) => (w.length > 3 && w.endsWith('es') && !w.endsWith('ses') ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
  return [...new Set(words)].sort().join(' ');
}

const WEIGHT = { lb: 1, lbs: 1, pound: 1, pounds: 1, '#': 1, oz: 1 / 16, kg: 2.20462, g: 0.00220462 };
const VOLUME = { gal: 1, gallon: 1, gallons: 1, qt: 0.25, quart: 0.25, l: 0.264172, liter: 0.264172, litre: 0.264172, ml: 0.000264172 };
const COUNT = { each: 1, ea: 1, pc: 1, pcs: 1, piece: 1, pieces: 1, ct: 1, count: 1, unit: 1, dozen: 12, dz: 12, doz: 12 };
const MEASURE = Object.keys({ ...WEIGHT, ...VOLUME }).filter((k) => k !== '#').join('|');

function measure(word) {
  if (word in WEIGHT) return { base: 'lb', per: WEIGHT[word] };
  if (word in VOLUME) return { base: 'gal', per: VOLUME[word] };
  if (word in COUNT) return { base: 'each', per: COUNT[word] };
  return null;
}

/**
 * How a unit converts to a base the prices can be compared in. Pack
 * expressions are read ("6x5 lb", "40 lb case", "case of 24", "24/cs",
 * "200ct"); a plain container ("case", "tin", "keg") only compares with the
 * same container. Returns { base, per } where price ÷ per is the price per base.
 */
export function parseUnit(unit) {
  const u = String(unit || '').toLowerCase().trim();
  if (!u) return { base: 'each', per: 1 };
  let m = u.match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*x\\s*(\\d+(?:\\.\\d+)?)\\s*(${MEASURE})\\b`));
  if (m) { const k = measure(m[3]); return { base: k.base, per: +m[1] * +m[2] * k.per }; }
  m = u.match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${MEASURE})\\b`));
  if (m) { const k = measure(m[2]); return { base: k.base, per: +m[1] * k.per }; }
  m = u.match(/(?:case|cs|box|pack|pk)\s*(?:of|\/)\s*(\d+)/) || u.match(/(\d+)\s*(?:\/|per)\s*(?:case|cs|box|pack|pk)\b/) || u.match(/(\d+)\s*(?:ct|count|pc|pcs|each|ea)\b/);
  if (m) return { base: 'each', per: +m[1] };
  const k = measure(u.replace(/\.$/, ''));
  if (k) return k;
  return { base: u.replace(/s$/, ''), per: 1 };
}

/** The piece count printed in an item name ("CLAMSHELL HINGED 9X9 200CT" → 200), or null. */
export function packCount(name) {
  const m = String(name || '').match(/(\d+)\s*(?:ct|count|pc|pcs)\b/i);
  return m ? +m[1] : null;
}

/* ------------------------------------------------------------------ what the invoices already show */

/**
 * Prices that went up, biggest weekly cost first. `period` is the model's
 * own price leg over the invoice period; `weekly` is that divided into weeks.
 * @returns {{ item: string, vendor: string, unit: string, from: number, to: number, pct: number, period: number, weekly: number, qty: number, when: string, claim: 'obs' }[]}
 */
export function creep(d) {
  return (d?.inv?.invoices || []).filter((r) => r.p1 > r.p0 && r.priceLeg > 0)
    .map((r) => ({ item: r.item, vendor: r.vendor, unit: r.unit, from: r.p0, to: r.p1, pct: r.pct, period: r.priceLeg, weekly: r.priceLeg / WEEKS_PER_PERIOD, qty: r.q1, when: r.movedAt || r.date || PERIOD.between, claim: 'obs' }))
    .sort((a, b) => b.period - a.period);
}

/**
 * The same item bought from more than one supplier at different prices, per
 * comparable unit. `weekly` is what buying the dearer one's volume at the
 * cheaper price would save, at what you buy now. Both prices are on your
 * invoices, but the saving is a what-if (every case moves, nothing else
 * changes), so it is Estimated.
 */
export function sameItemAcrossVendors(d) {
  const groups = {};
  (d?.inv?.invoices || d?.room?.invoices || []).forEach((r) => { (groups[itemKey(r.item)] ||= []).push(r); });
  const out = [];
  Object.values(groups).forEach((rows) => {
    if (new Set(rows.map((r) => r.vendor)).size < 2) return;
    const priced = rows.map((r) => ({ r, u: parseUnit(r.unit) })).map(({ r, u }) => ({ r, base: u.base, per: r.p1 / u.per, qty: r.q1 * u.per }));
    const bases = new Set(priced.map((p) => p.base));
    if (bases.size !== 1) return;
    const sorted = [...priced].sort((a, b) => a.per - b.per);
    const cheap = sorted[0];
    sorted.slice(1).filter((p) => p.r.vendor !== cheap.r.vendor && p.per > cheap.per).forEach((dear) => out.push({
      item: dear.r.item, base: dear.base,
      cheaper: { vendor: cheap.r.vendor, item: cheap.r.item, price: cheap.r.p1, unit: cheap.r.unit, perBase: cheap.per },
      dearer: { vendor: dear.r.vendor, item: dear.r.item, price: dear.r.p1, unit: dear.r.unit, perBase: dear.per },
      gap: dear.per - cheap.per, weekly: ((dear.per - cheap.per) * dear.qty) / WEEKS_PER_PERIOD, when: dear.r.date || PERIOD.now, claim: 'est',
    }));
  });
  return out.sort((a, b) => b.weekly - a.weekly);
}

/**
 * The same product bought in two pack sizes (same name once the piece count
 * is taken out, same supplier or not), where the bigger or smaller pack costs
 * less per piece. Food invoices and packaging buys are both read. The
 * saving is a what-if (Estimated): no invoice shows the other pack yet.
 */
export function packSizes(d) {
  const rows = [...(d?.room?.invoices || []), ...(d?.room?.packBuys || [])];
  const groups = {};
  rows.forEach((r) => {
    const n = packCount(r.item) || (parseUnit(r.unit).base === 'each' && parseUnit(r.unit).per > 1 ? parseUnit(r.unit).per : null);
    if (!n) return;
    const stem = itemKey(String(r.item).replace(/(\d+)\s*(?:ct|count|pc|pcs)\b/gi, ' '));
    (groups[stem] ||= []).push({ r, n, perPiece: r.p1 / n });
  });
  const out = [];
  Object.values(groups).forEach((g) => {
    if (new Set(g.map((x) => x.n)).size < 2) return;
    const sorted = [...g].sort((a, b) => a.perPiece - b.perPiece);
    const best = sorted[0];
    sorted.slice(1).filter((x) => x.n !== best.n && x.perPiece > best.perPiece).forEach((x) => out.push({
      item: x.r.item, vendor: x.r.vendor, pieces: x.n, perPiece: x.perPiece,
      better: { item: best.r.item, vendor: best.r.vendor, pieces: best.n, perPiece: best.perPiece, price: best.r.p1 },
      weekly: ((x.perPiece - best.perPiece) * x.n * x.r.q1) / WEEKS_PER_PERIOD, claim: 'est',
    }));
  });
  return out.sort((a, b) => b.weekly - a.weekly);
}

/** Each supplier's share of what you spent in the last 28 days, biggest first. */
export function concentration(d) {
  const rows = d?.inv?.invoices || [];
  const total = rows.reduce((s, r) => s + r.p1 * r.q1, 0);
  if (!(total > 0)) return [];
  const by = {};
  rows.forEach((r) => { const v = (by[r.vendor] ||= { vendor: r.vendor, spend: 0, items: 0 }); v.spend += r.p1 * r.q1; v.items += 1; });
  return Object.values(by).map((v) => ({ ...v, share: v.spend / total, claim: 'obs' })).sort((a, b) => b.spend - a.spend);
}

/* ------------------------------------------------------------------ a quote the person added */

/** A quote row as a person adds it: typed, read from a photo, or from a price sheet. */
export function cleanQuoteRows(rows) {
  return (Array.isArray(rows) ? rows : []).slice(0, QUOTE_LIMITS.rows).map((r) => ({
    item: String(r?.item || '').trim().slice(0, QUOTE_LIMITS.item),
    unit: String(r?.unit || '').trim().slice(0, QUOTE_LIMITS.unit),
    price: Number(r?.price ?? r?.unit_price),
    vendor: String(r?.vendor || '').trim().slice(0, QUOTE_LIMITS.vendor),
  })).filter((r) => r.item);
}

/** Most rows kept from one pasted quote: the conversation keeps quotes small. */
export const QUOTE_KEEP = 60;

/**
 * A quote or price sheet pasted or dropped in a conversation, as quote rows.
 * Any table sniff.js can read; the first ten rows are each tried as the
 * header, and the item and price columns are found by the invoice columns'
 * own names and aliases (Item / product / sku, Unit price / price / cost,
 * Unit / pack, Vendor / supplier). Nothing is guessed: no item or price
 * column, no rows.
 * @param {{ text?: string, name?: string, bytes?: Uint8Array }} file
 * @returns {{ rows: { item: string, unit: string, price: number, vendor: string }[], vendor: string, problem: string | null }}
 */
export function quoteRowsFrom(file = {}) {
  const r = readAny({ name: String(file.name || 'pasted quote'), ...(file.bytes ? { bytes: file.bytes } : { text: String(file.text || '') }) });
  for (const t of r.tables) {
    for (let h = 0; h < Math.min(10, t.grid.length - 1); h++) {
      const headers = (t.grid[h] || []).map((x) => String(x ?? '').trim());
      const m = mapColumns(headers, 'invoices');
      const cols = Object.values(m.map);
      if (!cols.includes('item') || !cols.includes('unit_price')) continue;
      const by = Object.fromEntries(Object.entries(m.map).map(([hd, k]) => [k, hd]));
      const rows = cleanQuoteRows(gridToTable(t.grid, h).rows.map((row) => ({
        item: row[by.item], unit: by.unit ? row[by.unit] : '', price: Number(String(row[by.unit_price] ?? '').replace(/[$,\s]/g, '')), vendor: by.vendor ? row[by.vendor] : '',
      }))).filter((x) => x.price > 0).slice(0, QUOTE_KEEP);
      if (rows.length) return { rows, vendor: rows.find((x) => x.vendor)?.vendor || '', problem: null };
    }
  }
  return { rows: [], vendor: '', problem: r.errors[0]?.msg || 'I could not find an item column and a price column in that.' };
}

/**
 * A supplier's quote or price sheet, line by line against what you pay now.
 * Matched by item name (itemKey) to exactly one invoice item, and only when
 * the units convert; everything else goes in `unmatched` with the reason and
 * no figure. A quote line with no unit is never assumed to be in the
 * invoice's unit unless its price is close to what you pay now (within
 * UNITLESS_BAND either way); then the line says so (`unitAssumed`). A price
 * far off is most likely a different unit (per ounce, per piece), so it is
 * listed as `no-unit`, with no figure. `weekly` > 0 means the quote is cheaper, at what you buy now.
 * Estimated: a quote is a price someone offered, not one you have paid.
 * @param {any} d a derived room
 * @param {{ item: string, unit?: string, price: number, vendor?: string }[]} quoteRows
 * @param {{ vendor?: string }} [opts]
 */
/** How far a quote line with no unit may be from the invoice price and still be read in the invoice's unit. */
export const UNITLESS_BAND = 1.5;

export function compareQuote(d, quoteRows, { vendor = '' } = {}) {
  const inv = d?.inv?.invoices || [];
  const rows = cleanQuoteRows(quoteRows);
  const from = vendor || rows.find((r) => r.vendor)?.vendor || 'The quote';
  const lines = [];
  const unmatched = [];
  rows.forEach((q) => {
    if (!(q.price > 0) || q.price > QUOTE_LIMITS.price) { unmatched.push({ item: q.item, reason: 'price' }); return; }
    const k = itemKey(q.item);
    const hits = inv.filter((r) => itemKey(r.item) === k);
    if (!hits.length) { unmatched.push({ item: q.item, reason: 'no-match' }); return; }
    if (hits.length > 1) { unmatched.push({ item: q.item, reason: 'ambiguous' }); return; }
    const now = hits[0];
    const un = parseUnit(now.unit);
    const unitAssumed = !q.unit;
    if (unitAssumed && !(now.p1 > 0 && q.price <= now.p1 * UNITLESS_BAND && q.price >= now.p1 / UNITLESS_BAND)) { unmatched.push({ item: q.item, reason: 'no-unit' }); return; }
    const uq = parseUnit(q.unit || now.unit);
    if (un.base !== uq.base) { unmatched.push({ item: q.item, reason: 'unit' }); return; }
    const perNow = now.p1 / un.per;
    const perQuote = q.price / uq.per;
    const qty = now.q1 * un.per;
    lines.push({
      item: now.item, quoteItem: q.item, base: un.base,
      now: { vendor: now.vendor, price: now.p1, unit: now.unit }, quote: { vendor: q.vendor || from, price: q.price, unit: q.unit || now.unit },
      perNow, perQuote, gap: perNow - perQuote, qty, weekly: ((perNow - perQuote) * qty) / WEEKS_PER_PERIOD, claim: 'est',
      ...(unitAssumed ? { unitAssumed: true } : {}),
    });
  });
  lines.sort((a, b) => b.weekly - a.weekly);
  const cheaper = lines.filter((l) => l.weekly > 0.5);
  const dearer = lines.filter((l) => l.weekly < -0.5);
  return { vendor: from, lines, cheaper, dearer, unmatched, weekly: cheaper.reduce((s, l) => s + l.weekly, 0), claim: 'est' };
}

/* ------------------------------------------------------------------ drafts */

const rowsFor = (d, items) => {
  const inv = d?.inv?.invoices || [];
  return (items || []).map((x) => (typeof x === 'string' ? inv.find((r) => itemKey(r.item) === itemKey(x)) : x)).filter(Boolean);
};

/**
 * The email asking another supplier for a price: what you buy and how much,
 * from your invoices, and a request to quote the same spec (size, cut,
 * origin, fresh or frozen) so the answer compares like for like. It never
 * shares what you pay now. The person sends it. Which items go in one
 * request is the caller's choice: keep it to what that supplier sells.
 * Same shape as vendorDraft() in lib/ai/moves.js.
 */
export function quoteRequest(d, items, vendorName = '', { pack = false } = {}) {
  const room = d?.profile?.name || 'our restaurant';
  const rows = rowsFor(d, items).slice(0, 8);
  const lines = rows.map((r) => `- ${r.item}: about ${unitsOf(r.q1, r.unit)} every four weeks`).join('\n');
  return {
    to: vendorName || 'A second supplier',
    subject: `Price quote for ${room}`,
    body: `Hi${vendorName ? ` ${vendorName} team` : ''},\n\nWe are looking at prices for ${room} and would like a quote on:\n\n${lines}\n\nPlease quote the same spec we buy now (size, cut, origin, fresh or frozen) and tell us if yours differs. Please include the price per unit, the pack size${pack ? ' (and the price on a bigger pack, if it is cheaper per unit)' : ''}, your order minimum and your delivery days. A price you can hold for 90 days helps most.\n\nThanks,\n${d?.profile?.gm || 'Purchasing'}, ${room}`,
  };
}

/* ------------------------------------------------------------------ as records Sous reads */

const pctWord = (p) => `${Math.round(p)}%`;

/**
 * The scan as facts (same shape as sousFacts), so every figure a consultant
 * says is in a record, and the AI path reads them like any other record.
 * @param {any} d a derived room
 * @param {{ quotes?: { vendor?: string, rows: any[] }[] }} [ctx]
 */
export function scanFacts(d, { quotes = [] } = {}) {
  const out = [];
  const base = { topic: 'purchasing', label: 'Supplier prices', go: 'purchasing' };
  const rises = creep(d);
  if (rises.length) {
    const top = rises.slice(0, 3);
    out.push({
      ...base, id: 'scan:creep', claim: 'obs',
      text: top.map((r) => `${r.item} from ${r.vendor} went from ${$c(r.from)} to ${$c(r.to)} a ${r.unit} (up ${pctWord(r.pct)}) ${r.when}: ${$(r.period)} over the period, about ${$(r.weekly)} a week at what you buy now.`).join(' '),
      say: `${top[0].item} from ${top[0].vendor} went up ${pctWord(top[0].pct)}. That costs you about ${$(top[0].weekly)} a week.`,
      todo: `Ask ${top[0].vendor} for the old price back.`,
    });
  }
  const share = concentration(d);
  if (share.length) {
    const top = share.slice(0, 2);
    out.push({
      ...base, id: 'scan:share', claim: 'obs',
      text: `In the last 28 days ${top.map((v) => `${v.vendor} got ${pctWord(v.share * 100)} of what you spent (${$(v.spend)} on ${v.items} items)`).join(' and ')}.`,
      say: `${top[0].vendor} gets ${pctWord(top[0].share * 100)} of your spend. That is where a second price matters most.`,
    });
  }
  sameItemAcrossVendors(d).slice(0, 2).forEach((s, i) => out.push({
    ...base, id: `scan:same:${i}`, claim: 'est',
    text: `You buy ${s.item.toLowerCase()} from ${s.dearer.vendor} at ${$c(s.dearer.price)} a ${s.dearer.unit} and from ${s.cheaper.vendor} at ${$c(s.cheaper.price)} a ${s.cheaper.unit}. Buying it all at the lower price would save about ${$(s.weekly)} a week (estimated: no invoice shows that yet).`,
    say: `You pay two prices for ${s.item.toLowerCase()}. Buying it all from ${s.cheaper.vendor} could save about ${$(s.weekly)} a week.`,
  }));
  packSizes(d).slice(0, 2).forEach((p, i) => out.push({
    ...base, id: `scan:pack:${i}`, claim: 'est',
    text: `${p.item} costs ${$c(p.perPiece)} a piece; ${p.better.item} costs ${$c(p.better.perPiece)} a piece. At what you buy that could save about ${$(p.weekly)} a week (estimated: no invoice shows that yet).`,
    say: `A different pack of ${p.item.toLowerCase()} is cheaper per piece. It could save about ${$(p.weekly)} a week.`,
  }));
  (quotes || []).forEach((q, qi) => {
    const c = compareQuote(d, q.rows, { vendor: q.vendor });
    if (!c.lines.length && !c.unmatched.length) return;
    const lines = c.lines.slice(0, 4).map((l) => `${l.item}: ${c.vendor} quotes ${$c(l.quote.price)} a ${l.quote.unit}${l.unitAssumed ? ' (the quote gave no unit, so I read it as yours: check it)' : ''}, you pay ${l.now.vendor} ${$c(l.now.price)} a ${l.now.unit}`);
    out.push({
      ...base, id: `scan:quote:${qi}`, claim: 'est',
      text: [`${c.vendor}'s quote matched ${c.lines.length} of your items.`, lines.length ? `${lines.join('; ')}.` : '', c.cheaper.length ? `Where it is cheaper it would save about ${$(c.weekly)} a week at what you buy now (estimated until an invoice shows it).` : 'It is not cheaper on anything you buy.', c.unmatched.length ? `${c.unmatched.length} ${c.unmatched.length === 1 ? 'line' : 'lines'} did not match anything you buy, so I left ${c.unmatched.length === 1 ? 'it' : 'them'} out.` : ''].filter(Boolean).join(' '),
      say: c.cheaper.length ? `${c.vendor} is cheaper on ${c.cheaper.length === 1 ? c.cheaper[0].item.toLowerCase() : `${c.cheaper.length} items`}. About ${$(c.weekly)} a week, if the invoices match.` : `${c.vendor} is not cheaper on anything you buy.`,
    });
  });
  return out;
}
