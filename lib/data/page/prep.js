/* The dish-by-dish prep list (pure). It only shapes what Covercast already
 * sized (lib/data/forecast/index.js prepFor: each dish's forecast plates,
 * prepped to the point where waste and running out cost the same); it never
 * forecasts on its own. Each dish's ingredients come from the recipe map and
 * are held against what is on the shelf now (lib/data/stock-now.js), so a dish
 * that can't be prepped in full says so before service, not during it. */

import { RECIPES } from '../seed.js';
import { safeCell } from '../csv.js';

const r1 = (x) => Math.round(x * 10) / 10;
const norm = (s) => String(s || '').toLowerCase().trim();

/**
 * @param {any} d the derived room (d.room.menu, d.stock)
 * @param {{ cc: any, iso?: string|null, done?: Record<string, any> }} opts
 *   cc: Covercast for the room; iso: the day to show (its first forecast day when missing); done: dishes ticked off for that day
 */
export function prepList(d, { cc, iso = null, done = {} } = {}) {
  const days = Array.isArray(cc?.prepDays) && cc.prepDays.length ? cc.prepDays : cc?.prep?.length ? [{ iso: cc.covers?.days?.[0]?.iso ?? null, weekday: cc.covers?.days?.[0]?.weekday ?? null, covers: cc.covers?.days?.[0]?.value ?? null, rows: cc.prep }] : [];
  const day = days.find((x) => x.iso === iso) || days[0] || null;
  if (!cc) return { ready: false, needs: 'A guest forecast', days: [], rows: [], short: [], pulls: [] };
  if (!day?.rows?.length) return { ready: false, needs: 'Dish sales by day from your POS', days: days.map((x) => ({ iso: x.iso, weekday: x.weekday })), rows: [], short: [], pulls: [] };
  const menu = new Map((d?.room?.menu || []).map((m) => [m.name, m]));
  const onHand = new Map((d?.stock?.rows || []).map((r) => [norm(r.item), r]));
  // Every ingredient the whole list pulls, against what is on the shelf now.
  const totals = new Map();
  const rows = day.rows.map((x) => {
    const recipe = RECIPES[menu.get(x.item)?.key] || null;
    const pulls = (recipe || []).map(([sku, qty]) => {
      const need = qty * x.prep;
      const st = onHand.get(norm(sku)) || null;
      const t = totals.get(sku) || { sku, need: 0, unit: st?.unit ?? null, onHand: st?.onHand ?? null, dishes: [] };
      t.need += need; t.dishes.push(x.item); totals.set(sku, t);
      return { sku, qty: r1(need), unit: st?.unit ?? null };
    });
    return {
      item: x.item, forecast: x.forecast, prep: x.prep, extra: Math.max(0, x.prep - x.forecast),
      sizedBy: x.sizedBy, measured: !!x.measured, pulls, recipe: !!recipe, done: done?.[x.item] || null,
    };
  });
  const pulls = [...totals.values()].map((t) => ({ ...t, need: r1(t.need), short: t.onHand != null && t.need > t.onHand ? r1(t.need - t.onHand) : 0 }))
    .sort((a, b) => b.short - a.short || b.need - a.need);
  const short = pulls.filter((p) => p.short > 0);
  const shortSkus = new Set(short.map((p) => p.sku));
  rows.forEach((r) => { r.short = r.pulls.filter((p) => shortSkus.has(p.sku)).map((p) => p.sku); });
  return {
    ready: true, needs: null, claim: 'mod',
    iso: day.iso, weekday: day.weekday, covers: day.covers ?? null,
    days: days.map((x) => ({ iso: x.iso, weekday: x.weekday })),
    rows, pulls, short,
    plates: rows.reduce((t, r) => t + r.prep, 0),
    left: rows.filter((r) => !r.done).length,
    measured: rows.some((r) => r.measured),
    noRecipe: rows.filter((r) => !r.recipe).map((r) => r.item),
  };
}

/** The list as CSV for a printed sheet: one line per dish, with what it pulls. */
export function prepCsv(list, { room = '' } = {}) {
  const lines = [['Location', 'Day', 'Dish', 'Prep', 'Forecast plates', 'Pulls', 'Done']];
  for (const r of list?.rows || []) {
    lines.push([room, list.iso, r.item, r.prep, r.forecast, r.pulls.map((p) => `${p.sku} ${p.qty}${p.unit ? ` ${p.unit}` : ''}`).join('; '), r.done ? 'yes' : '']);
  }
  return lines.map((l) => l.map(safeCell).join(',')).join('\n');
}
