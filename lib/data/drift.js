// A slow slide no single week shows (teardown P1-03): prime cost (food plus
// labor as a share of sales) by month, read across the last six months. It
// flags only when the latest month is the worst of the six and sits at least
// a full point above the best of the three months before it. The dollars are
// that gap on the last four weeks' sales, worked out from the room's own rows
// (Calculated), never a forecast.
//
// Pure.
import { periodPnl } from './periods.js';

export const DRIFT_MIN_PTS = 1;

/**
 * @param {{ iso: string, net: number, food: number, labour: number }[]} rows  weekly rows (d.hist.rows)
 * @returns {null | { pts: number, from: { label: string, prime: number }, to: { label: string, prime: number }, months: { label: string, prime: number }[], dollars: number }}
 */
export function primeDrift(rows) {
  const all = periodPnl(rows || [], 'month').filter((p) => p.weeks.length >= 4 && p.prime != null);
  const months = all.slice(-6);
  if (months.length < 4) return null;
  const last = months.at(-1);
  if (months.some((m) => m.prime > last.prime)) return null;
  const before = months.slice(-4, -1);
  const best = before.reduce((b, m) => (m.prime < b.prime ? m : b), before[0]);
  const pts = (last.prime - best.prime) * 100;
  if (pts < DRIFT_MIN_PTS) return null;
  const recent = (rows || []).filter((r) => r.net > 0).slice(-4);
  const net4 = recent.reduce((t, r) => t + r.net, 0);
  const short = (m) => m.label.split(' ')[0];
  return {
    pts: Math.round(pts * 10) / 10,
    from: { label: short(best), prime: best.prime }, to: { label: short(last), prime: last.prime },
    months: months.map((m) => ({ label: short(m), prime: m.prime })),
    dollars: Math.round((pts / 100) * net4),
  };
}
