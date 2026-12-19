/**
 * The public scorecard (/scorecard, Ramidu 2026-12-18): how accurate Coversight's forecast is and what its
 * proven savings add up to, across restaurants, shown to anyone. Two kinds of evidence, never mixed:
 *
 *  - Backtest: Covercast and Price Lab run on real restaurants' past receipts (lib/data/scorecard/backtest.json,
 *    written by scripts/scorecard-backtest.mjs). Nothing was changed, saved or billed there: Simulated.
 *  - Live: real groups only (never a sample), read from the database by server/scorecard.ts: forecasts as
 *    issued each night and scored against what happened (Observed), tests closed and what verified at the
 *    cautious end (Bookable), and statements an outside accountant signed. A figure built from restaurants is
 *    shown only once LIVE_FLOOR restaurants stand behind it, so no one restaurant can be read from it; below
 *    that the count is shown and the figure is not.
 *
 * Pure: the summaries here are the only arithmetic the page shows.
 */
export const LIVE_FLOOR = 3;

/**
 * Is the public scorecard ready to be linked and found (Ramidu, 2026-12-18: don't link it until pilots have
 * results)? Only once proven savings stand on LIVE_FLOOR real restaurants. Until then Proof shows no link and
 * the page asks search engines not to list it.
 * @param {{ database?: boolean, savings?: { shown?: boolean } | null } | null | undefined} live liveSummary()
 */
export const scorecardOpen = (live) => !!live?.database && !!live?.savings?.shown;

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const r1 = (x) => Math.round(x * 10) / 10;
export function median(xs) {
  const v = xs.filter(finite).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
const range = (xs) => { const v = xs.filter(finite); return v.length ? [r1(Math.min(...v)), r1(Math.max(...v))] : null; };

/** The backtest, summed up store by store. */
export function backtestSummary(bt) {
  const cc = (bt?.covercast || []).filter((s) => finite(s.wape) && finite(s.usualWape));
  const pl = (bt?.pricelab || []).filter((s) => finite(s.err) && finite(s.naiveErr) && finite(s.changes));
  const changes = pl.reduce((t, s) => t + s.changes, 0);
  return {
    source: bt?.source ?? null, run: bt?.run ?? null, method: bt?.method ?? null, claim: 'sim',
    covercast: cc.length ? {
      stores: cc.length,
      days: cc.reduce((t, s) => t + (s.days || 0), 0),
      wape: r1(median(cc.map((s) => s.wape))), usualWape: r1(median(cc.map((s) => s.usualWape))),
      wapeRange: range(cc.map((s) => s.wape)),
      beat: cc.filter((s) => s.wape < s.usualWape).length,
      within10: r1(median(cc.map((s) => s.within10))), within20: r1(median(cc.map((s) => s.within20))), usualWithin10: r1(median(cc.map((s) => s.usualWithin10))),
      range80: r1(median(cc.map((s) => s.range))),
      weekWape: r1(median(cc.map((s) => s.weekWape))), weekUsualWape: r1(median(cc.map((s) => s.weekUsualWape))),
      perStore: cc.map((s) => ({ store: s.store, wape: r1(s.wape), usualWape: r1(s.usualWape) })),
    } : null,
    pricelab: pl.length ? {
      stores: pl.length, changes,
      err: r1(median(pl.map((s) => s.err * 100))), naiveErr: r1(median(pl.map((s) => s.naiveErr * 100))),
      beatShare: r1((pl.reduce((t, s) => t + (s.beatNaive || 0), 0) / changes) * 100),
      inside: r1(median(pl.map((s) => s.inside * 100))),
    } : null,
  };
}

/**
 * The live half, with the floor applied. `rooms` is one entry per real restaurant whose day-ahead record is
 * ready (issuedRecord: enough scored days): { wape, coverage }. `tests` counts closed tests at real groups by
 * outcome, with `verifiedRooms` the restaurants a standing verified result belongs to and `verifiedWeeklyCents`
 * their sum at the cautious end. `statements` counts outside sign-offs.
 */
/**
 * @param {{ database?: boolean, restaurants?: number, rooms?: { wape: number, coverage: number|null }[], tests?: any, statements?: any }} [input]
 * @returns {{ database: boolean, restaurants: number, forecast: any, tests: any, savings: any, statements: any }}
 */
export function liveSummary({ database = true, restaurants = 0, rooms = [], tests = null, statements = null } = {}) {
  if (!database) return { database: false, restaurants: 0, forecast: null, tests: null, savings: null, statements: null };
  const fc = rooms.filter((r) => finite(r.wape));
  const t = tests ?? { verified: 0, rejected: 0, reversed: 0, running: 0, verifiedRooms: 0, verifiedWeeklyCents: 0 };
  const closed = t.verified + t.rejected + t.reversed;
  return {
    database: true,
    restaurants,
    forecast: {
      restaurants: fc.length, floor: LIVE_FLOOR, shown: fc.length >= LIVE_FLOOR, claim: 'obs',
      ...(fc.length >= LIVE_FLOOR ? { wape: r1(median(fc.map((r) => r.wape))), coverage: r1(median(fc.map((r) => r.coverage))) } : {}),
    },
    tests: {
      running: t.running, closed, verified: t.verified, rejected: t.rejected, reversed: t.reversed,
      // Share of closed tests that held up: shown with its count, failures included, never alone.
      heldShare: closed ? Math.round((t.verified / closed) * 100) : null,
    },
    savings: {
      restaurants: t.verifiedRooms, floor: LIVE_FLOOR, shown: t.verifiedRooms >= LIVE_FLOOR, claim: 'book',
      ...(t.verifiedRooms >= LIVE_FLOOR ? { weeklyCents: t.verifiedWeeklyCents, perRestaurantWeeklyCents: Math.round(t.verifiedWeeklyCents / t.verifiedRooms) } : {}),
    },
    statements: statements ?? { signed: 0, declined: 0, groups: 0 },
  };
}
