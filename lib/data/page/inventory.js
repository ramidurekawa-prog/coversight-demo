/* Food & drink used: the page's reader (pure). Everything the page draws, read
 * from the derived room (lib/data/model.js usageStats); the headline figure per
 * side is the Lever Check card's (lib/data/page/summary.js), so the two never
 * disagree. Nothing here types a figure: the counting allowance comes from the
 * rows (3% or 4% on the sample, 5% on an item a restaurant added itself). */

/** Kitchen or Bar: an item is on the bar side only when it says so. */
export const sideOf = (r) => (r.cat === 'Bar' ? 'Bar' : 'Kitchen');

const pctWord = (x) => `${+(x * 100).toFixed(1)}%`;

/** The allowance for counting error on a set of rows, in words: "3%", "3% to 5%", or null with no rows. */
export function allowanceOf(rows) {
  const tols = [...new Set(rows.map((r) => r.tol).filter((t) => t != null))].sort((a, b) => a - b);
  if (!tols.length) return null;
  return tols.length === 1 ? pctWord(tols[0]) : `${pctWord(tols[0])} to ${pctWord(tols[tols.length - 1])}`;
}

/** The item's plain name: "Salmon fillet" from "Salmon fillet (lb)", "Ribeye" from "Ribeye, choice". */
export const plainLabel = (r) => String(r.label || r.item).replace(/\s*\(.*\)$/, '').split(',')[0];

/**
 * No lever test (lib/data/readers.js LEVER_METRIC) measures usage, so nothing on this page is ever proven or
 * counted as saved. Said on the page instead of a promise (finish-inventory, 2026-12-08).
 */
export const PROOF_NOTE = 'No test can prove a usage fix yet. Your next count shows whether the gap closed, and nothing here counts as saved.';

/**
 * @param {any} d the derived room
 * @param {'Kitchen'|'Bar'|null} [side] the side the person picked; falls back to the one that needs looking at
 */
export function inventoryView(d, side = null) {
  const U = d.usage;
  const flagged = [...U.flagged].sort((a, b) => b.dollars - a.dollars);
  const top = flagged[0] || null;
  const has = { Kitchen: U.rows.some((r) => sideOf(r) === 'Kitchen'), Bar: U.rows.some((r) => sideOf(r) === 'Bar') };
  /* Open on the worst item's side; with nothing flagged, on a side that has rows (a bar-only count opens on Bar). */
  const start = top ? sideOf(top) : has.Kitchen || !has.Bar ? 'Kitchen' : 'Bar';
  const cat = side && has[side] ? side : start;
  const rows = U.rows.filter((r) => sideOf(r) === cat);
  const max = Math.max(0.12, ...rows.map((r) => r.pct)) * 1.15;
  const shown = [...rows]
    .sort((a, b) => (b.flag ? 1 : 0) - (a.flag ? 1 : 0) || (a.flag ? b.dollars - a.dollars : b.pct / b.tol - a.pct / a.tol))
    .slice(0, 5)
    .map((r) => ({ key: r.item, label: plainLabel(r), frac: Math.max(0, r.pct) / max, tick: r.tol / max, tickLabel: `Allowance ${pctWord(r.tol)}`, text: `${(r.pct * 100).toFixed(0)}% over`, tone: r.flag ? 'bad' : 'good' }));
  const typed = U.rows.filter((r) => r.typedUse).length;
  return {
    rows: U.rows,
    flagged,
    top,
    has,
    both: has.Kitchen && has.Bar,
    cat,
    shown,
    allowance: allowanceOf(rows),
    /* Where "should have used" comes from: the menu and recipes, the restaurant's own typed expected use, or both. */
    expectedFrom: !U.rows.length ? null : typed === U.rows.length ? 'typed' : typed ? 'both' : 'menu',
    week: U.week,
    wasteWeek: U.wasteWeek,
    /* A sample room whose sales were swapped for Toast's still counts the sample's stock. Never true on a real group's room. */
    sampleCounts: !!d.room.fromToast && !d.room.ownBase && !d.inputs.counts,
    testable: false,
  };
}
