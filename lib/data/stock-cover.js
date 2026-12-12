/**
 * How many plates a count covers. "12 lb of salmon" → 24 salmon plates, from
 * the room's own recipe (each plate's portion) and, when Covercast has a call
 * for the day, whether that is short of what it expects to sell.
 *
 * Every figure is the count said, divided by a portion on the room's own
 * recipes, against Covercast's own plates: an estimate, never a measured
 * result. A count with no recipe, or in a unit the recipe can't take, says
 * what is missing instead of guessing.
 *
 * Pure: no React, no server.
 */

/* Weights convert; everything else must match the recipe's unit. */
const LB = { lb: 1, oz: 1 / 16, kg: 2.20462, g: 0.00220462 };
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
const key = (s) => String(s || '').toLowerCase().replace(/\s*\(.*?\)\s*/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').trim();

/** The quantity in the recipe's unit, or null when one can't become the other. */
export function inUnit(qty, from, to) {
  if (!from || !to || same(from, to)) return qty;
  const a = LB[String(from).toLowerCase()], b = LB[String(to).toLowerCase()];
  // A recipe in oz of a drink ("House red (oz)") isn't a weight: only convert when the said unit is a weight too.
  return a && b ? qty * (a / b) : null;
}

/**
 * @param {{ item: string, qty: number|string, unit?: string }} line  a counted line, as read from what was said
 * @param {{ counts?: any[], menu?: any[], recipes?: Record<string, [string, number][]>, prep?: { item: string, forecast: number }[] }} room
 * @returns {null | { item: string, sku: string, unit: string, qty: number, dishes: { name: string, per: number, plates: number, need: number|null }[], need: number|null, short: boolean|null, shortBy: number|null, missing?: string }}
 */
export function stockCovers(line, { counts = [], menu = [], recipes = {}, prep = [] } = {}) {
  const said = Number(line?.qty);
  if (!line?.item || !(said > 0)) return null;
  // The stock item the recipes use: "House red" on the count sheet is the sku "House red (oz)".
  const row = counts.find((c) => same(c.item, line.item) || same(c.label, line.item)) || counts.find((c) => key(c.item) === key(line.item));
  const sku = row?.item || line.item;
  const unit = row?.unit || line.unit || '';
  const base = { item: line.item, sku, unit, qty: said, dishes: [], need: null, short: null, shortBy: null };
  const uses = menu.map((m) => ({ m, per: (recipes[m.key] || []).find(([s]) => same(s, sku))?.[1] })).filter((x) => x.per > 0);
  // A new item has no recipe yet by definition: nothing to say. One already on the count sheet says its recipe is missing.
  if (!uses.length) return row ? { ...base, missing: 'recipe' } : null;
  const qty = inUnit(said, line.unit || unit, unit);
  if (qty == null) return { ...base, qty: said, unit: line.unit || unit, missing: 'unit', recipeUnit: unit };
  const plates = new Map(prep.map((p) => [p.item, Number(p.forecast) || 0]));
  const dishes = uses.map(({ m, per }) => ({ name: m.name, per, plates: Math.floor(qty / per + 1e-9), need: plates.has(m.name) ? Math.round(plates.get(m.name)) : null }));
  const called = dishes.filter((d) => d.need != null);
  // What Covercast expects to use of this item across its dishes, in the recipe's unit.
  const need = called.length ? called.reduce((t, d) => t + d.need * d.per, 0) : null;
  const short = need == null ? null : qty + 1e-9 < need;
  return { ...base, qty, dishes, need: need == null ? null : Math.round(need * 100) / 100, short, shortBy: short ? Math.round((need - qty) * 100) / 100 : 0 };
}

/** Every counted line said, with what it covers: only lines with a recipe or a reason to say why not. */
export function coversFor(rows = [], room = {}, qk = 'close') {
  return rows.map((r) => stockCovers({ item: r.item, qty: r[qk], unit: r.unit }, room)).filter(Boolean);
}

const n2 = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 });

/**
 * The line said back: "12 lb of Salmon fillet makes 24 Grilled Salmon.
 * Covercast expects 47 tonight, so you're 11.5 lb short." `on` is how the
 * forecast day is said ("tonight", "Monday").
 */
export function coverWords(c, on = null) {
  if (!c) return null;
  const amt = `${n2(c.qty)}${c.unit ? ` ${c.unit}` : ''} of ${c.item}`;
  if (c.missing === 'recipe') return { say: `No recipe on file uses ${c.item}, so I can’t say how many plates it makes.`, tone: 'none' };
  if (c.missing === 'unit') return { say: `Your recipes measure ${c.item} in ${c.recipeUnit}, and this count is in ${c.unit}, so I can’t turn it into plates.`, tone: 'none' };
  const makes = c.dishes.length === 1
    ? `${amt} makes ${n2(c.dishes[0].plates)} ${c.dishes[0].name}.`
    : `${amt} makes ${c.dishes.map((d) => `${n2(d.plates)} ${d.name}`).join(' or ')}, if it all went to one dish.`;
  if (c.need == null || !on) return { say: makes, tone: 'none' };
  const called = c.dishes.filter((d) => d.need != null);
  const expects = called.map((d) => `${n2(d.need)} ${d.name}`).join(' and ');
  if (c.short) return { say: `${makes} Covercast expects ${expects} ${on}: about ${n2(c.shortBy)} ${c.unit} short.`, tone: 'short' };
  return { say: `${makes} Covercast expects ${expects} ${on}, so that’s covered.`, tone: 'ok' };
}
