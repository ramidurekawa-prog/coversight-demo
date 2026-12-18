/**
 * A guest count for a POS that never sends one (Square, Clover: their APIs carry no cover count).
 *
 * Estimated, never read from the POS: the guests on a dine-in check are taken to be the mains rung on it. A main
 * is a food line priced near the room's usual main, which is the middle value, across its dine-in checks, of the
 * dearest food line on each check. Drinks, desserts, sides and starters are left out when the POS names the
 * category. Every check counts at least one guest; a takeout or delivery order counts one.
 *
 * What it gets wrong, and says: a shared main reads as one guest too few, a guest who orders two mains as one too
 * many, and a table that only drinks as one guest. So the room is marked (`estimated` checks) and every screen
 * says guests are Estimated; a result is never billed against an estimated guest count (readers.js guestFit).
 *
 * Only for a room with no guest count on any order. A room whose POS sends counts and left some blank is never
 * touched: those stay missing (lib/data/toast.js). Pure JS.
 */

import { channelOf } from '../toast.js';

/** A line at or above this share of the room's usual main price is a main. */
export const MAIN_SHARE = 0.7;
/** No estimate puts more than this many guests on one check. */
export const MAX_PARTY = 30;

const blank = (v) => String(v ?? '').trim() === '';
const yes = (v) => /^(true|yes|y|1)$/i.test(String(v ?? '').trim());
const num = (v) => { const n = Number(String(v ?? '').replace(/[$,]/g, '')); return Number.isFinite(n) ? n : 0; };
/* The same split the summary uses (channelOf), and a delivery order is never a seated table. */
const dineIn = (v) => channelOf(v) === 'Dine-in' && !/deliver/i.test(String(v ?? ''));
const NOT_A_MAIN = /drink|beverage|bar\b|wine|beer|liquor|spirit|cocktail|coffee|tea\b|soda|juice|dessert|sweet|side|starter|appetizer|appetiser|snack|kids|retail|merch|gift/i;

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * @param {Record<string,string>[]} orders export-shaped order rows ('Order Id', '# of Guests', 'Dining Options', Voided)
 * @param {Record<string,string>[]} items export-shaped item rows ('Order Id', 'Menu Group', 'Sales Category', Qty, 'Net Price', 'Void?')
 * @returns {{ rows: Record<string,string>[], estimated: number, of: number, mainPrice: number|null }} new order rows;
 *   `estimated` = orders whose guest count was worked out here, `of` = live orders. Untouched (estimated 0) when any
 *   order has a guest count or the room has no priced food line to read a main from.
 */
export function estimateGuests(orders, items) {
  const rows = Array.isArray(orders) ? orders : [];
  const live = rows.filter((r) => !yes(r.Voided));
  const none = { rows, estimated: 0, of: live.length, mainPrice: null };
  if (!live.length || live.some((r) => !blank(r['# of Guests']))) return none;

  /* Food lines per order: [unit price, quantity]. */
  const food = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    if (yes(it['Void?'])) continue;
    const qty = Math.max(1, Math.round(num(it.Qty) || 1));
    const unit = num(it['Net Price']) / qty;
    if (!(unit > 0) || NOT_A_MAIN.test(`${it['Sales Category'] ?? ''} ${it['Menu Group'] ?? ''}`)) continue;
    const id = String(it['Order Id'] ?? '');
    if (!food.has(id)) food.set(id, []);
    food.get(id).push([unit, qty]);
  }
  const seated = live.filter((r) => dineIn(r['Dining Options']));
  const tops = seated.map((r) => food.get(String(r['Order Id'] ?? ''))).filter(Boolean).map((ls) => Math.max(...ls.map((l) => l[0])));
  const mainPrice = median(tops);
  if (mainPrice == null) return none;

  const floor = mainPrice * MAIN_SHARE;
  let estimated = 0;
  const out = rows.map((r) => {
    if (yes(r.Voided)) return r;
    estimated += 1;
    if (!dineIn(r['Dining Options'])) return { ...r, '# of Guests': '1' };
    const mains = (food.get(String(r['Order Id'] ?? '')) || []).reduce((t, [unit, qty]) => t + (unit >= floor ? qty : 0), 0);
    return { ...r, '# of Guests': String(Math.min(MAX_PARTY, Math.max(1, mains))) };
  });
  return { rows: out, estimated, of: live.length, mainPrice: Math.round(mainPrice * 100) / 100 };
}
