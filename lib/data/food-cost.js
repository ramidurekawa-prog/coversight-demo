/**
 * When the menu says what food costs, and what it still needs. Pure.
 *
 * Food cost is read once the dishes with a plate cost make FOOD_COSTED of what the menu sells: a real menu always
 * has a few odd items nobody costs (an open-item key, an extra sauce), and waiting for every one of them would keep
 * food cost blank forever. The rest is taken at the same share of its price, so it is a Modeled figure, and below
 * that share there is none: never a low one.
 */
export const FOOD_COSTED = 0.9;

const sold = (m) => m.price * m.units;
const total = (rows, f) => rows.reduce((s, m) => s + f(m), 0);

/** The menu's food cost for the week it is read over, or null until enough of what it sells has a plate cost. */
export function menuFood(rows) {
  if (rows.every((m) => m.cost != null)) return total(rows, (m) => m.cost * m.units);
  const costed = rows.filter((m) => m.cost != null);
  const gross = total(rows, sold), of = total(costed, sold);
  return of > 0 && of >= gross * FOOD_COSTED ? (total(costed, (m) => m.cost * m.units) / of) * gross : null;
}

/**
 * What to add for food cost to show, to follow "Add ": "recipe costs", or, once most dishes have one, the fewest
 * best sellers that get it there ("a cost for Chips and Small drink").
 * @param {{ menu?: { name: string, price: number, units: number, cost: number | null }[] } | null | undefined} menuS d.menu
 */
export function foodNeed(menuS) {
  const rows = menuS?.menu || [];
  const missing = rows.filter((m) => m.cost == null).sort((a, b) => sold(b) - sold(a));
  if (!missing.length || missing.length === rows.length) return 'recipe costs';
  let of = total(rows.filter((m) => m.cost != null), sold);
  const names = [];
  for (const m of missing) { if (of >= total(rows, sold) * FOOD_COSTED) break; names.push(m.name); of += sold(m); }
  if (!names.length || names.length > 8) return 'recipe costs for your best sellers';
  if (names.length > 3) return `a cost for ${names.slice(0, 2).join(', ')} and ${names.length - 2} more best sellers`;
  return `a cost for ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`}`;
}
