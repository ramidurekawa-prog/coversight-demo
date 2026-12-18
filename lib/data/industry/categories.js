// Pure. Moved from server/network-layer.ts (2026-12-10) so findings can read it in the browser too.
import { FOOD_CATEGORIES } from './series.js';

/**
 * Invoice item words to the industry food categories (FOOD_CATEGORIES). A
 * word list, not a figure: an item that matches none has no category and is
 * never guessed. Alcohol is left out (the beverage index is not confirmed to
 * cover it), and so is anything that is not food. Checked in this order.
 */
/** @type {[string, RegExp][]} */
const CATEGORY_WORDS = [
  ['eggs', /\beggs?\b/],
  ['seafood', /\b(salmon|cod|shrimp|prawns?|tuna|halibut|scallops?|oysters?|clams?|mussels?|crab|lobster|fish|squid|calamari|trout|snapper|tilapia|anchov\w*|sardines?|sea bass)\b/],
  ['poultry', /\b(chicken|turkey|duck|poultry|quail)\b/],
  ['pork', /\b(pork|bacon|pancetta|ham|prosciutto|guanciale|chorizo)\b/],
  ['beef', /\b(beef|ribeye|rib eye|chuck|brisket|sirloin|short rib|steak|strip loin|ground round)\b/],
  ['fats_oils', /\b(oil|evoo|shortening|lard)\b/],
  ['dairy', /\b(butter|cream|milk|cheese|parmigiano|parmesan|mozzarella|ricotta|burrata|yogurt|cheddar|mascarpone)\b/],
  ['grains_bakery', /\b(flour|rice|pasta|spaghetti|penne|linguine|rigatoni|noodles?|bread|buns?|rolls?|baguettes?|tortillas?|oats|cornmeal|arborio)\b/],
  ['produce', /\b(lettuce|romaine|tomato(es)?|mushrooms?|lemons?|limes?|avocados?|potato(es)?|onions?|garlic|basil|parsley|cilantro|greens|spinach|kale|arugula|apples?|berries|carrots?|celery|peppers?|cucumbers?|oranges?|cabbage|herbs?)\b/],
  ['beverages', /\b(coffee|tea|juice|soda|sparkling water)\b/],
];
const ALCOHOL = /\b(wine|beer|ipa|lager|ale|keg|bourbon|whiskey|whisky|vodka|gin|rum|tequila|mezcal|liqueur|vermouth|sake|cider|spirits?)\b/;

/**
 * The food category of one invoice item, or null when its name says nothing certain.
 * @param {unknown} item
 * @returns {string | null}
 */
export function invoiceCategory(item) {
  const name = String(item ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!name || ALCOHOL.test(name)) return null;
  for (const [cat, re] of CATEGORY_WORDS) if (re.test(name) && FOOD_CATEGORIES.includes(cat)) return cat;
  return null;
}

