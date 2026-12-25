/**
 * The savings beside the books, month by month (pure). SKC spec, "P&L bridge":
 * each month's sales, food and labor as the room's own weeks show them, next to
 * the verified savings that accrued that month, so an accountant can see what
 * the month would have looked like without the verified changes.
 *
 * Only verified results that count (verifiedRecord's `counted`: a result with a
 * comparison) are used, in the record's own cents, for one room. Each saving is
 * put on the P&L line its lever moves: labor and overtime on Labor, everything
 * else (prices, menu mix, giveaways, turns) on what is kept after food. Nothing
 * here estimates or pro-rates: a month with no verified saving shows none, and a
 * saving is never spread over a month it did not accrue in.
 *
 * Months: the record counts savings by calendar month; the P&L's "months of whole
 * weeks" put each week in the month it ends in. The two can differ by up to six
 * days at a month's edges, which the screen says. On a 4-4-5 style calendar the
 * periods are not months at all, so no bridge is drawn (null).
 */

/** The P&L line a tested lever moves. */
export const LEVER_LINE = Object.freeze({ labour: 'labour', overtime: 'labour', void_comp: 'margin', menu_margin: 'margin', mix: 'margin', turns: 'margin' });
export const BRIDGE_VERSION = 'bridge-1';

/**
 * @param {{ rows?: { roomId: string, lever?: string|null, counted?: boolean, months?: { period: string, cents: number }[] }[] } | null} record verifiedRecord()
 * @param {{ id: string, labour: number, earned: number }[]} periods periodPnl(rows, 'month')
 * @param {{ roomId: string, calendar?: string }} opts
 * @returns {null | Record<string, { labourCents: number, marginCents: number, totalCents: number, labourWithout: number, earnedWithout: number }>}
 *   per P&L period id; dollars for the "without" figures (the P&L's own unit), cents for the savings (the record's).
 */
export function booksBridge(record, periods, { roomId, calendar = 'month' } = {}) {
  if (calendar !== 'month' || !record || !Array.isArray(record.rows)) return null;
  const by = new Map();
  for (const r of record.rows) {
    if (!r || r.roomId !== roomId || !r.counted) continue;
    const line = LEVER_LINE[r.lever] ?? 'margin';
    for (const m of Array.isArray(r.months) ? r.months : []) {
      if (!m || typeof m.period !== 'string' || !(m.cents > 0)) continue;
      const o = by.get(m.period) ?? { labourCents: 0, marginCents: 0 };
      if (line === 'labour') o.labourCents += Math.round(m.cents); else o.marginCents += Math.round(m.cents);
      by.set(m.period, o);
    }
  }
  const out = {};
  for (const p of Array.isArray(periods) ? periods : []) {
    const o = by.get(p.id);
    if (!o) continue;
    const total = o.labourCents + o.marginCents;
    // Without the verified changes: labor would have been higher by the labor savings, and what was kept lower by all of them.
    out[p.id] = { labourCents: o.labourCents, marginCents: o.marginCents, totalCents: total, labourWithout: p.labour + o.labourCents / 100, earnedWithout: p.earned - total / 100 };
  }
  return out;
}
