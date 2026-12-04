/**
 * SIMULATED. A realistic made-up network of restaurants, for scoring the
 * network models honestly (docs/MODEL_BENCHMARK.md). Tests and scripts only.
 *
 * Nothing here is a real restaurant, a real group or an industry figure.
 * Every number below is an invented simulation parameter, chosen to look like
 * how restaurants trade in broad strokes, never taken from a source and never
 * shown to an owner. Every pooled row carries `simulated: true`; anything
 * built from it must say Simulated or be refused. Never imported by app code
 * (lib/, server/, app/, components/).
 *
 * Deterministic: its own seeded generator (mulberry32 on named streams), no
 * Math.random, no clock. The same options give the same network, byte for byte.
 *
 * It was written first, from how restaurants work, and the models were then
 * measured on it. It is not shaped to what our models can learn: much of what
 * moves a restaurant's covers here (neighborhood type, its own quirks, its
 * group, weather, one-off events, opening buzz) is invisible to a cohort key,
 * and the decision records depend on things no pooled feature carries.
 *
 * What it emits (the same shapes the app pools):
 *  - `patterns`: PoolPattern rows. Each pattern is built by the app's own
 *    `buildPattern()` (lib/ai/patterns.js) from the restaurant's daily and
 *    hourly series as of `end`, so it passes `shareablePattern()` by
 *    construction and holds exactly what a real room's would.
 *  - `records`: PoolRecords rows of decision records put through the app's own
 *    `shareable()` (lib/ai/record.js).
 *  - `restaurants`: per restaurant, its Covercast series (`{ days, hours,
 *    quarters, ... }`, the lib/data/forecast/series.js shape) through `end +
 *    horizon` days, so a forecast made as of `end` can be scored on days no
 *    pattern saw. Plus its cohort and whether it is young.
 * Ids are opaque `sim-` strings like tests/helpers/synthetic-network.js.
 *
 * The realities written in, and why:
 *
 * Weekly rhythm. A full-service room in a neighborhood is busiest Friday and
 * Saturday, quiet Monday and Tuesday, with a Sunday brunch bump; downtown, the
 * same format lives on weekday lunches and after-work Fridays and is quiet at
 * the weekend; a tourist spot is flatter. Bars lean hard on Thursday to
 * Saturday (downtown bars on after-work weekdays). Coffee shops near offices
 * die at the weekend; neighborhood ones peak then. Counter service is flat;
 * pizza has a Friday night. The neighborhood type is NOT in the cohort key, so
 * two cafes in one cohort can have opposite weeks. Each group adds its own
 * twist (a concept and a clientele) and each restaurant its own, and some
 * close one weekday (Mondays for sit-down rooms, Sundays for office cafes).
 *
 * Seasons by region. Cold regions dip in winter and peak with patios in
 * summer; the south dips in the hottest months; the west is mild. Tourist
 * spots swing twice as hard, bars get a December lift, cafes swing less.
 *
 * Trend and steps. Each room drifts up or down over the year (sisters share
 * part of it), and some take a step (a competitor opens, a menu change).
 *
 * Holidays (the app's own calendar, lib/data/forecast/calendar.js): what a
 * holiday does depends on the format (Valentine's fills dining rooms, the
 * Super Bowl fills bars and pizza ovens, the Fourth empties dining rooms), and
 * most rooms close Thanksgiving and Christmas.
 *
 * Weather. Each group sits in a market with its own rain, storms and, in cold
 * regions, snow; two groups can share a market. Rain thins sit-down rooms more
 * than counters and can lift pizza. Sisters feel the same weather.
 *
 * Shocks. Market events (a festival) lift every room in the market, private
 * parties and buyouts lift one room, an outage or a short-staffed night cuts
 * one. None of these is marked for the forecaster.
 *
 * Gaps. Renovation closures, a POS outage run of missing days, the odd
 * missing day. A quarter of rooms have no order times, so no hours.
 *
 * Young rooms. A share of restaurants open 6 to 12 weeks before `end`: some
 * with opening buzz that fades, some that build slowly.
 *
 * Day-to-day noise has a lasting part (a good week tends to follow a good
 * week) and a one-day part; bars are noisier than counters.
 *
 * Decisions. Each restaurant gets calls on the levers its format has (never
 * the price-setting levers, which never pool). Whether the operator takes a
 * call to a test depends on how much that lever matters to that kind of place
 * (pour cost at a bar, crew by hour at a counter; this per-network lever x
 * format table is perturbed by seed so no fixed list is the truth), the kind
 * of move (cuts are easier to say yes to than adds), how big the estimate is
 * (operators chase bigger estimates; the pooled form hides the estimate on a
 * call that was set aside), the group's own habit of testing (base rates
 * differ a lot by group), room size, a busy season (too busy to test), and
 * what worked for that room before on that lever. Outcomes: what a change
 * really earns depends on lever x format, shrinks as estimates get bigger
 * (big estimates over-promise), is zero when the change was not really made
 * (which the data can show only sometimes), is zero on one or two levers per
 * network where nothing works, and is read with noise that is wider for a
 * before-and-after read than for a matched one.
 *
 * Knobs:
 *  - `signal: 'realistic'` as above; `'none'` the pure-noise control: every
 *    room still has a steady week of its own (so its own forecast works), but
 *    nothing about it is shared with its format, region, size or group, and
 *    whether a call is tested is a coin with the same odds for every call.
 *  - `difficulty` (default 1) scales noise, deviations and shock rates.
 */
import { addDays, daysBetween, holidayOn, wdOf } from '../../lib/data/forecast/calendar.js';
import { buildPattern, cohortOf, STATE_REGION } from '../../lib/ai/patterns.js';
import { PRIVATE_LEVERS, SIZE_BANDS, shareable } from '../../lib/ai/record.js';
import { FORMAT_PROFILES } from '../../lib/ai/formats.js';

/* ------------------------------------------------------------------ randomness */

/** Seeded generator in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function fnv(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
/** A named, independent stream: the same seed and name always give the same draws. */
function stream(seed, name) {
  const u = mulberry32(fnv(`${seed}:${name}`));
  let spare = null;
  const r = {
    u,
    range: (a, b) => a + (b - a) * u(),
    int: (a, b) => a + Math.floor(u() * (b - a + 1)),
    chance: (p) => u() < p,
    pick: (list) => list[Math.floor(u() * list.length) % list.length],
    normal: () => {
      if (spare != null) { const s = spare; spare = null; return s; }
      let x = 0, y = 0;
      while (x <= 1e-12) x = u();
      y = u();
      const m = Math.sqrt(-2 * Math.log(x));
      spare = m * Math.sin(2 * Math.PI * y);
      return m * Math.cos(2 * Math.PI * y);
    },
    logRange: (a, b) => Math.exp(Math.log(a) + (Math.log(b) - Math.log(a)) * u()),
    weighted: (items, weights) => {
      const t = weights.reduce((s, w) => s + w, 0);
      let x = u() * t;
      for (let i = 0; i < items.length; i++) { x -= weights[i]; if (x <= 0) return items[i]; }
      return items[items.length - 1];
    },
  };
  return r;
}
const hex = (r) => Math.floor(r.u() * 2 ** 32).toString(16).padStart(8, '0');
const round4 = (x) => Math.round(x * 1e4) / 1e4;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/* ------------------------------------------------------------------ invented shapes */
/* Simulation parameters, not industry figures. Index 0 = Sunday. */

export const FORMATS_SIM = ['full_service', 'bar', 'cafe', 'quick_service', 'pizza'];
export const PLACES = ['neighborhood', 'downtown', 'tourist'];
export const REGIONS_SIM = ['west', 'midwest', 'south', 'northeast', 'unknown'];

const DOW = {
  full_service: { neighborhood: [1.15, 0.65, 0.7, 0.8, 0.95, 1.35, 1.4], downtown: [0.6, 0.9, 1.0, 1.05, 1.15, 1.3, 0.9], tourist: [1.15, 0.85, 0.85, 0.9, 1.0, 1.15, 1.2] },
  bar: { neighborhood: [0.75, 0.45, 0.55, 0.8, 1.15, 1.6, 1.7], downtown: [0.4, 0.75, 0.9, 1.15, 1.45, 1.4, 0.95], tourist: [1.0, 0.7, 0.7, 0.8, 1.0, 1.3, 1.4] },
  cafe: { neighborhood: [1.25, 0.9, 0.9, 0.9, 0.95, 1.0, 1.3], downtown: [0.45, 1.15, 1.2, 1.2, 1.15, 1.05, 0.55], tourist: [1.2, 0.9, 0.85, 0.9, 0.95, 1.05, 1.25] },
  quick_service: { neighborhood: [0.95, 0.95, 1.0, 1.0, 1.05, 1.15, 1.05], downtown: [0.5, 1.15, 1.2, 1.2, 1.2, 1.1, 0.6], tourist: [1.15, 0.9, 0.9, 0.95, 1.0, 1.1, 1.15] },
  pizza: { neighborhood: [1.1, 0.8, 0.8, 0.85, 0.95, 1.35, 1.3], downtown: [0.6, 0.95, 1.0, 1.05, 1.15, 1.25, 0.95], tourist: [1.1, 0.85, 0.85, 0.9, 1.0, 1.2, 1.25] },
};
/** Month multipliers, Jan..Dec. */
const SEASON = {
  northeast: [0.82, 0.85, 0.93, 0.98, 1.05, 1.1, 1.12, 1.1, 1.03, 1.0, 0.95, 1.05],
  midwest: [0.8, 0.84, 0.93, 0.99, 1.06, 1.12, 1.13, 1.1, 1.03, 0.99, 0.93, 1.03],
  south: [0.96, 1.0, 1.08, 1.08, 1.05, 0.97, 0.92, 0.92, 0.95, 1.03, 1.0, 1.03],
  west: [0.94, 0.95, 1.0, 1.0, 1.02, 1.04, 1.06, 1.05, 1.0, 0.99, 0.96, 1.0],
  unknown: [0.9, 0.92, 0.99, 1.01, 1.04, 1.06, 1.07, 1.06, 1.0, 1.0, 0.96, 1.02],
};
/** Wet-day odds by region and month (invented). */
const RAIN = {
  northeast: [0.3, 0.28, 0.3, 0.3, 0.3, 0.28, 0.27, 0.27, 0.25, 0.25, 0.28, 0.3],
  midwest: [0.25, 0.25, 0.3, 0.33, 0.35, 0.33, 0.3, 0.28, 0.27, 0.25, 0.25, 0.25],
  south: [0.25, 0.25, 0.27, 0.25, 0.27, 0.33, 0.37, 0.35, 0.28, 0.2, 0.22, 0.25],
  west: [0.3, 0.28, 0.24, 0.15, 0.08, 0.03, 0.02, 0.02, 0.04, 0.1, 0.2, 0.28],
  unknown: [0.27, 0.26, 0.27, 0.26, 0.25, 0.24, 0.24, 0.23, 0.21, 0.2, 0.23, 0.27],
};
const SNOWY = { northeast: true, midwest: true };
/** What a wet day does to covers, by format (pizza can gain: delivery and takeout). */
const RAIN_HIT = { full_service: [-0.25, -0.08], bar: [-0.2, -0.06], cafe: [-0.12, -0.03], quick_service: [-0.15, -0.04], pizza: [-0.03, 0.1] };
const NOISE = { full_service: 0.09, bar: 0.14, cafe: 0.08, quick_service: 0.07, pizza: 0.11 };
/** Holiday multipliers by format (invented, from the reasoning in the header). */
const HOLIDAY = {
  valentines: { full_service: 1.5, bar: 1.1, cafe: 1.0, quick_service: 0.95, pizza: 0.9 },
  mothers: { full_service: 1.4, bar: 0.8, cafe: 1.15, quick_service: 1.0, pizza: 0.85 },
  fathers: { full_service: 1.15, bar: 1.05, cafe: 1.05, quick_service: 1.0, pizza: 1.0 },
  'super-bowl': { full_service: 0.75, bar: 1.5, cafe: 0.9, quick_service: 1.1, pizza: 1.6 },
  'st-patricks': { full_service: 1.05, bar: 1.6, cafe: 1.0, quick_service: 1.0, pizza: 1.0 },
  cinco: { full_service: 1.1, bar: 1.3, cafe: 1.0, quick_service: 1.05, pizza: 1.0 },
  'july-4': { full_service: 0.7, bar: 1.1, cafe: 0.7, quick_service: 0.85, pizza: 0.9 },
  'thanksgiving-eve': { full_service: 1.0, bar: 1.5, cafe: 0.9, quick_service: 0.95, pizza: 1.15 },
  'black-friday': { full_service: 1.0, bar: 1.1, cafe: 1.05, quick_service: 1.15, pizza: 1.1 },
  'christmas-eve': { full_service: 0.75, bar: 0.6, cafe: 0.8, quick_service: 0.7, pizza: 0.8 },
  'new-years-eve': { full_service: 1.35, bar: 1.8, cafe: 0.8, quick_service: 0.85, pizza: 1.1 },
  'new-year': { full_service: 0.75, bar: 0.6, cafe: 0.7, quick_service: 0.8, pizza: 1.1 },
  halloween: { full_service: 0.85, bar: 1.3, cafe: 0.95, quick_service: 1.0, pizza: 1.2 },
  easter: { full_service: 1.25, bar: 0.7, cafe: 1.1, quick_service: 0.85, pizza: 0.85 },
  memorial: { full_service: 0.85, bar: 1.1, cafe: 0.8, quick_service: 0.9, pizza: 1.0 },
  labor: { full_service: 0.85, bar: 1.1, cafe: 0.8, quick_service: 0.9, pizza: 1.0 },
};
/** Share of rooms that close on Thanksgiving and Christmas, by format. */
const HOLIDAY_CLOSE = { full_service: 0.7, bar: 0.5, cafe: 0.8, quick_service: 0.6, pizza: 0.6 };
/** Hour bumps [center, width, weight], open hours [from, to). Hours past midnight are 0 and 1. */
const HOURS = {
  full_service: { open: [11, 23], bumps: [[12.5, 1.2, 0.8], [19, 1.6, 2.2]], weekend: [[11.5, 1.6, 1.3], [19.2, 1.6, 2.4]] },
  bar: { open: [15, 26], bumps: [[17.5, 1.2, 1.0], [22, 2.0, 2.0]], weekend: [[18, 1.5, 0.8], [23, 2.0, 2.8]] },
  cafe: { open: [6, 16], bumps: [[8, 1.3, 2.5], [12.5, 1.5, 1.0]], weekend: [[9.5, 1.8, 2.3], [13, 1.5, 1.0]] },
  quick_service: { open: [10, 22], bumps: [[12.2, 1.1, 2.5], [18, 1.4, 1.6]], weekend: [[12.8, 1.6, 2.0], [18, 1.6, 1.6]] },
  pizza: { open: [11, 23], bumps: [[12.3, 1.1, 1.2], [18.6, 1.6, 2.4]], weekend: [[13, 1.6, 1.2], [19, 2.0, 2.8]] },
};
/** Relative check by daypart (morning, lunch, dinner, late). */
const CHECK_BY_HOUR = (h) => (h >= 5 && h < 11 ? 0.6 : h >= 11 && h < 16 ? 0.85 : h >= 16 && h < 22 ? 1.15 : 1.0);
/** Weekly covers for a $1M-a-year room, a range per format (invented; sets the size of a room only). */
const COVERS_PER_MILLION = { full_service: [350, 650], bar: [450, 900], cafe: [1600, 3200], quick_service: [1300, 2600], pizza: [900, 1800] };

/**
 * How much each lever matters to each kind of place: 1 central, 0.4 sometimes,
 * -0.4 rarely. Reasoning: a bar lives on its pour and its comps; a counter on
 * crew by hour and line speed; a sit-down room on labor, tables and comps; a
 * cafe on labor and waste; pizza on the oven and crew. Supplier prices matter
 * everywhere a bit. Perturbed per network (see `leverTable`).
 */
const RELEVANCE = {
  full_service: { Labour: 1, Throughput: 0.4, Kitchen: 0.4, Controls: 0.4, Inventory: 0.4, Purchasing: 0.4 },
  bar: { Inventory: 1, Controls: 1, Labour: 0.4, Purchasing: 0.4, Throughput: -0.4, Kitchen: -0.4 },
  quick_service: { Kitchen: 1, Labour: 1, Inventory: 0.4, Purchasing: 0.4, Controls: -0.4 },
  pizza: { Kitchen: 1, Labour: 1, Inventory: 0.4, Purchasing: 0.4, Controls: -0.4 },
  cafe: { Labour: 1, Inventory: 1, Purchasing: 0.4, Kitchen: -0.4, Controls: -0.4 },
};
/** The kinds of move a lever's calls take. */
const KINDS_OF = {
  Labour: ['cut', 'cut', 'move', 'move', 'add'],
  Throughput: ['move', 'policy', 'other', 'add'],
  Kitchen: ['move', 'par', 'other', 'add'],
  Controls: ['policy', 'policy', 'other'],
  Inventory: ['par', 'par', 'policy', 'cut'],
  Purchasing: ['other', 'policy', 'cut'],
};
/** Readiness to say yes to a kind of move: cuts and pars are easy, adds cost money now. */
const KIND_PULL = { cut: 0.3, par: 0.2, policy: 0.1, move: 0, other: -0.2, add: -0.35 };
/** Typical estimate size by lever, as a share of weekly sales (invented). */
const EST_RANGE = { Labour: [0.006, 0.03], Throughput: [0.004, 0.02], Kitchen: [0.003, 0.015], Controls: [0.002, 0.01], Inventory: [0.003, 0.018], Purchasing: [0.003, 0.02] };
/** Can the data show whether the change was made (a schedule shows, a supplier switch often does not)? */
const VISIBLE = { Labour: 0.65, Throughput: 0.35, Kitchen: 0.3, Controls: 0.4, Inventory: 0.35, Purchasing: 0.3 };

/* ------------------------------------------------------------------ helpers */

const STATES_OF = Object.fromEntries(REGIONS_SIM.map((g) => [g, Object.keys(STATE_REGION).filter((s) => STATE_REGION[s] === g)]));
const leversFor = (format) => FORMAT_PROFILES[format].levers.filter((l) => !PRIVATE_LEVERS.includes(l) && KINDS_OF[l]);
const meanOf = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const norm = (a) => { const m = meanOf(a); return a.map((x) => x / m); };
/** Month multiplier for a date, interpolated between month midpoints. */
function seasonAt(season, iso) {
  const m = +iso.slice(5, 7) - 1, d = +iso.slice(8, 10);
  const pos = m + (d - 15) / 30.5;
  const lo = Math.floor(pos), f = pos - lo;
  return season[(lo + 12) % 12] * (1 - f) + season[(lo + 13) % 12] * f;
}
/** Integers that sum to total, in proportion to weights (largest remainder). */
function allocate(total, weights) {
  const s = weights.reduce((a, b) => a + b, 0);
  if (!(s > 0) || total <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (w / s) * total);
  const base = raw.map(Math.floor);
  let left = total - base.reduce((a, b) => a + b, 0);
  const order = raw.map((v, i) => [v - base[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (left <= 0) break; base[i] += 1; left -= 1; }
  return base;
}

/** Group sizes: many one-room groups, a few with several (preferential growth, capped). */
function groupSizes(r, n, g) {
  const sizes = new Array(g).fill(1);
  for (let k = g; k < n; k++) {
    const w = sizes.map((s) => (s >= 10 ? 0 : s ** 1.1));
    sizes[r.weighted(sizes.map((_, i) => i), w)] += 1;
  }
  return sizes;
}

/* ------------------------------------------------------------------ the network */

/**
 * A seeded, Simulated, realistic network.
 * @param {{ seed?: number, restaurants?: number, groups?: number, signal?: 'realistic'|'none', difficulty?: number,
 *   end?: string, horizon?: number, historyWeeks?: [number, number], youngShare?: number, youngWeeks?: [number, number],
 *   hoursShare?: number, parts?: { series?: boolean, records?: boolean } }} [opts]
 */
export function realisticNetwork({
  seed = 1, restaurants = 80, groups = 24, signal = 'realistic', difficulty = 1,
  end = '2026-09-30', horizon = 28, historyWeeks = [56, 80], youngShare = 0.18, youngWeeks = [6, 12],
  hoursShare = 0.75, parts = {},
} = {}) {
  if (!['realistic', 'none'].includes(signal)) throw new Error(`signal must be 'realistic' or 'none', got ${signal}`);
  const real = signal === 'realistic';
  const k = Math.max(0, Number(difficulty) || 0);
  const want = { series: parts.series !== false, records: parts.records !== false };
  const N = Math.max(1, Math.floor(restaurants)), G = Math.max(1, Math.min(N, Math.floor(groups)));
  const S = String(seed);
  const rs = stream(S, 'structure');

  // ---- groups
  const sizes = groupSizes(rs, N, G);
  const gIds = sizes.map((_, gi) => `sim-g${gi}-${hex(rs)}${hex(rs)}`);
  const markets = [];
  const grp = sizes.map((size, gi) => {
    const region = rs.weighted(REGIONS_SIM, [0.3, 0.2, 0.28, 0.17, 0.05]);
    // Some groups share a city (a market) with an earlier group of the same region.
    const same = markets.filter((m) => m.region === region);
    const market = same.length && rs.chance(0.3) ? rs.pick(same) : (markets.push({ id: markets.length, region }), markets[markets.length - 1]);
    return {
      id: gIds[gi], size, region, market: market.id,
      state: STATES_OF[region].length ? rs.pick(STATES_OF[region]) : null,
      format: rs.weighted(FORMATS_SIM, [0.36, 0.18, 0.18, 0.16, 0.12]),
      mixed: size > 1 && rs.chance(0.2),
      place: rs.weighted(PLACES, [0.6, 0.28, 0.12]),
      band: rs.weighted([0, 1, 2, 3], [0.3, 0.35, 0.25, 0.1]),
      dowDev: Array.from({ length: 7 }, () => Math.exp(0.06 * k * rs.normal())),
      trend: 0.06 * k * rs.normal(),
      testBase: -0.4 + 0.7 * rs.normal(),
      discipline: rs.range(0.55, 0.95),
    };
  });

  // ---- restaurants
  const rooms = [];
  let i = 0;
  for (const g of grp) {
    for (let j = 0; j < g.size; j++, i++) {
      const format = g.mixed ? rs.weighted(FORMATS_SIM, [0.36, 0.18, 0.18, 0.16, 0.12]) : g.format;
      const place = rs.chance(0.7) ? g.place : rs.pick(PLACES);
      rooms.push({
        i, g, format, place,
        band: clamp(g.band + rs.pick([-1, 0, 0, 0, 1]), 0, 3),
        hasHours: rs.chance(hoursShare),
        location: `${g.id}:sim-r${i}-${hex(rs)}`,
      });
    }
  }
  const youngCount = want.series || want.records ? Math.round(youngShare * N) : 0;
  const order = rooms.map((r) => r.i).sort((a, b) => fnv(`${S}:young:${a}`) - fnv(`${S}:young:${b}`));
  const young = new Set(order.slice(0, youngCount));
  const maxWeeks = historyWeeks[1];
  const first = addDays(end, -(maxWeeks * 7 - 1));
  const last = addDays(end, horizon);
  const nDays = daysBetween(first, last) + 1;
  for (const r of rooms) {
    const rr = stream(S, `age:${r.i}`);
    const weeks = young.has(r.i) ? rr.int(youngWeeks[0], youngWeeks[1]) : rr.int(historyWeeks[0], historyWeeks[1]);
    r.young = young.has(r.i);
    r.open = addDays(end, -(weeks * 7 - 1));
  }

  // ---- weather by market (shared by every room in it)
  const weather = markets.map((m) => {
    const rw = stream(S, `weather:${m.id}`);
    const out = new Array(nDays);
    let wetRun = 0;
    for (let t = 0; t < nDays; t++) {
      const iso = addDays(first, t);
      const mo = +iso.slice(5, 7) - 1;
      const p = RAIN[m.region][mo] * (wetRun ? 1.6 : 1) * (0.6 + 0.4 * k);
      const wet = rw.chance(Math.min(0.8, p));
      wetRun = wet ? wetRun + 1 : 0;
      const storm = wet && rw.chance(0.15 * k);
      const snow = SNOWY[m.region] && (mo <= 1 || mo === 11) && rw.chance(0.05 * k);
      out[t] = { wet, storm, snow, sev: rw.u() };
    }
    // Market events: a few festival days a year.
    const fest = new Set();
    const nFest = Math.round((nDays / 365) * 3 * k);
    for (let e = 0; e < nFest; e++) fest.add(rw.int(0, nDays - 1));
    return { days: out, fest };
  });

  // ---- each room's shape and daily series
  const out = { simulated: /** @type {true} */ (true), seed, signal, difficulty: k, end, horizon, patterns: [], records: [], restaurants: [] };
  for (const r of rooms) {
    const rr = stream(S, `room:${r.i}`);
    const g = r.g;
    const region = g.region;
    // Weekday shape.
    let dow;
    if (real) {
      const base = DOW[r.format][r.place];
      dow = base.map((v, wd) => v * g.dowDev[wd] * Math.exp(0.07 * k * rr.normal()) * (region === 'south' && wd === 0 ? 1.05 : 1));
    } else {
      dow = Array.from({ length: 7 }, () => Math.exp(0.25 * rr.normal()));
    }
    // A closed weekday.
    let closedWd = -1;
    if (real) {
      if (r.format === 'full_service' && r.place !== 'downtown' && rr.chance(0.3)) closedWd = 1;
      else if (r.format === 'cafe' && r.place === 'downtown' && rr.chance(0.35)) closedWd = 0;
      else if (r.format === 'bar' && rr.chance(0.12)) closedWd = 1;
    } else if (rr.chance(0.15)) closedWd = rr.int(0, 6);
    if (closedWd >= 0) dow[closedWd] = 0;
    const openDays = dow.filter((x) => x > 0);
    const m = meanOf(openDays);
    dow = dow.map((x) => x / m);
    // Season.
    let season;
    if (real) {
      const amp = (r.place === 'tourist' ? 2 : 1) * (r.format === 'cafe' ? 0.6 : 1) * Math.exp(0.15 * k * rr.normal());
      season = SEASON[region].map((v, mo) => (1 + (v - 1) * amp) * (r.format === 'bar' && mo === 11 ? 1.06 : 1) * Math.exp(0.02 * k * rr.normal()));
    } else {
      season = Array.from({ length: 12 }, () => Math.exp(0.08 * rr.normal()));
    }
    season = norm(season);
    // Size: yearly sales inside the band, covers from an invented covers-per-million range.
    const bandIdx = real ? r.band : rr.int(0, 3);
    const lo = bandIdx ? SIZE_BANDS[bandIdx - 1].max : 300_000, hi = Number.isFinite(SIZE_BANDS[bandIdx].max) ? SIZE_BANDS[bandIdx].max : 6_000_000;
    const yearly = rr.logRange(lo * 1.02, hi * 0.98);
    const fmtCovers = real ? COVERS_PER_MILLION[r.format] : [400, 3000];
    const weeklyCovers = (yearly / 1e6) * rr.logRange(fmtCovers[0], fmtCovers[1]);
    const checkRel = yearly / 52 / weeklyCovers;
    const baseDaily = weeklyCovers / openDays.length;
    // Trend and a step.
    const trend = real ? g.trend + 0.08 * k * rr.normal() : 0.1 * rr.normal();
    const step = rr.chance(0.15 * k) ? { at: rr.int(0, nDays - 1), mult: rr.range(0.8, 1.2) } : null;
    // Holidays.
    const closesBig = rr.chance(real ? HOLIDAY_CLOSE[r.format] : 0.5);
    const holJit = Math.exp(0.1 * k * rr.normal());
    // Weather response.
    const hit = real ? RAIN_HIT[r.format] : [-0.2, 0.15];
    const wetEffect = rr.range(hit[0], hit[1]);
    // Opening buzz or slow build (young rooms), in days since opening.
    const ramp = r.young ? { a: rr.range(-0.35, 0.45), tau: rr.range(15, 45) } : null;
    // Gaps and closures.
    const reno = !r.young && rr.chance(0.08) ? { at: rr.int(0, nDays - 40), len: rr.int(5, 14) } : null;
    const outage = rr.chance(0.2 * k) ? { at: rr.int(0, nDays - 10), len: rr.int(3, 7) } : null;
    const missP = 0.012 * k;
    const ownEvents = new Map();
    const nEv = Math.round((nDays / 365) * 4 * k);
    for (let e = 0; e < nEv; e++) ownEvents.set(rr.int(0, nDays - 1), rr.chance(0.8) ? rr.range(1.3, r.format === 'cafe' || r.format === 'quick_service' ? 1.6 : 2.5) : rr.range(0.3, 0.7));
    // Hours: a weight row per weekday with this room's own jitter.
    const hp = HOURS[r.format];
    const hShift = real ? 0.6 * rr.normal() : 0;
    const hRows = Array.from({ length: 7 }, (_, wd) => {
      const weekend = wd === 0 || wd === 6 || (r.format === 'bar' && wd === 5);
      const bumps = real ? (weekend ? hp.weekend : hp.bumps) : [[rr.range(8, 21), rr.range(1, 3), 1], [rr.range(8, 21), rr.range(1, 3), rr.range(0.3, 1.5)]];
      const [from, to] = real ? hp.open : [rr.int(6, 11), rr.int(19, 25)];
      const w = new Array(24).fill(0);
      for (let x = from; x < to; x++) {
        const h = x % 24;
        const c = x + 0.5;
        const lunchBoost = r.place === 'downtown' && c < 15 ? 1.4 : 1;
        w[h] += 0.05 + bumps.reduce((s, [mu, sd, wt]) => s + wt * (mu < 13 ? lunchBoost : 1) * Math.exp(-0.5 * ((c - (mu + hShift)) / sd) ** 2), 0);
      }
      return w;
    });

    const days = [], hours = [];
    const noiseSd = (real ? NOISE[r.format] : 0.1) * k;
    let ar = 0;
    const tOpen = daysBetween(first, r.open);
    for (let t = Math.max(0, tOpen); t < nDays; t++) {
      const iso = addDays(first, t);
      const wd = wdOf(iso);
      ar = 0.6 * ar + 0.04 * k * rr.normal();
      const eps = noiseSd * rr.normal();
      const wx = weather[g.market].days[t];
      const evDraw = rr.u();
      const hourNoise = rr.u();
      if (dow[wd] === 0) continue;
      if (reno && t >= reno.at && t < reno.at + reno.len) continue;
      const hol = holidayOn(iso);
      if (hol && (hol.key === 'thanksgiving' || hol.key === 'christmas') && closesBig) continue;
      let v = baseDaily * dow[wd] * seasonAt(season, iso) * Math.exp(trend * (t / 365));
      if (step && t >= step.at) v *= step.mult;
      if (ramp) v *= 1 + ramp.a * Math.exp(-(t - tOpen) / ramp.tau);
      if (hol) {
        const base = hol.key === 'thanksgiving' || hol.key === 'christmas' ? 0.35 : (real ? HOLIDAY[hol.key]?.[r.format] ?? 1 : 0.7 + 0.6 * evDraw);
        v *= base === 1 ? 1 : base ** holJit;
        if (r.place === 'downtown' && (hol.key === 'mlk' || hol.key === 'presidents' || hol.key === 'memorial' || hol.key === 'labor')) v *= 0.7;
      }
      if (wx.wet) v *= 1 + wetEffect * (0.5 + wx.sev) * (wx.storm ? 1.8 : 1);
      if (wx.snow) v *= r.format === 'pizza' ? 0.9 : 0.4 + 0.3 * wx.sev;
      if (weather[g.market].fest.has(t)) v *= real ? (r.place === 'neighborhood' ? 1.15 : 1.5) : 1.2;
      if (ownEvents.has(t)) v *= ownEvents.get(t);
      v *= Math.exp(ar + eps);
      // Data that never arrived: the restaurant was open, the POS day is missing.
      if (outage && t >= outage.at && t < outage.at + outage.len) continue;
      if (hourNoise < missP) continue;
      const covers = Math.max(1, Math.round(v));
      if (r.hasHours) {
        const w = hRows[wd].map((x) => x * Math.exp(0.15 * rr.normal()));
        const alloc = allocate(covers, w);
        let net = 0;
        for (let h = 0; h < 24; h++) {
          if (!alloc[h]) continue;
          const sales = Math.round(alloc[h] * checkRel * CHECK_BY_HOUR(h) * Math.exp(0.05 * rr.normal()) * 100) / 100;
          net += sales;
          hours.push({ iso, hour: h, covers: alloc[h], sales });
        }
        days.push({ iso, covers, net: Math.round(net * 100) / 100, source: 'sim' });
      } else {
        days.push({ iso, covers, net: Math.round(covers * checkRel * Math.exp(0.05 * rr.normal()) * 100) / 100, source: 'sim' });
      }
    }
    const series = { days, hours, quarters: [], itemWeeks: [], items: [], source: 'sim' };
    // The derived room buildPattern needs: format and state for the cohort, the last four weeks' net for the size band.
    const recent = days.filter((x) => x.iso <= end && x.iso > addDays(end, -28));
    const weekNet = recent.reduce((s, x) => s + x.net, 0) / 4;
    const d = { profile: { format: r.format, state: g.state }, week: { net: weekNet > 0 ? weekNet : null, netKnown: weekNet > 0 }, staff: { types: {} }, menu: { menu: [] } };
    const cohort = cohortOf(d);
    const histDays = days.filter((x) => x.iso <= end).length;
    if (want.series) {
      const built = buildPattern({ d, series, today: end });
      if (built.pattern) out.patterns.push({ group: g.id, location: r.location, pattern: built.pattern, simulated: /** @type {true} */ (true) });
      out.restaurants.push({ group: g.id, location: r.location, cohort, format: r.format, young: r.young, opened: r.open, days: histDays, hasHours: r.hasHours, series, asOf: end, simulated: /** @type {true} */ (true) });
    }
    r.season = season;
    r.cohort = cohort;
    r.state = g.state;
  }

  // ---- decision records
  if (want.records) {
    const rl = stream(S, 'levers');
    const levers = [...new Set(FORMATS_SIM.flatMap(leversFor))].sort();
    // The lever x format table for this network: the reasoning above, perturbed.
    const rel = {}, works = {};
    const dead = new Set();
    const nDead = rl.int(1, 2);
    while (dead.size < nDead) dead.add(rl.pick(levers));
    for (const f of FORMATS_SIM) {
      for (const l of levers) {
        const base = RELEVANCE[f][l] ?? 0;
        rel[`${l}|${f}`] = base + 0.35 * k * rl.normal();
        works[`${l}|${f}`] = dead.has(l) ? 0 : clamp(0.45 + 0.35 * base + 0.2 * k * rl.normal(), 0.05, 1);
      }
    }
    const monthsBack = (iso, n) => { const y = +iso.slice(0, 4), mo = +iso.slice(5, 7) - 1 - n; const yy = y + Math.floor(mo / 12); return `${yy}-${String(((mo % 12) + 12) % 12 + 1).padStart(2, '0')}`; };
    for (const r of rooms) {
      const rr = stream(S, `calls:${r.i}`);
      const g = r.g;
      const roomPull = 0.3 * rr.normal();
      const span = r.young ? Math.max(1, Math.round(daysBetween(r.open, end) / 30)) : rr.int(3, 12);
      const n = Math.max(1, Math.round(span * rr.range(1.5, 3.5) * (real ? Math.exp(0.3 * g.testBase) : 1)));
      const calls = [];
      for (let c = 0; c < n; c++) calls.push({ back: rr.int(0, span - 1), u: rr.u() });
      calls.sort((a, b) => b.back - a.back || a.u - b.u);
      const history = new Map(); // lever -> score from what worked here before
      const situation = { industry: 'restaurant', format: r.format, size: r.cohort.size, state: r.state };
      const recs = [];
      for (const call of calls) {
        const lever = rr.pick(leversFor(r.format));
        const kind = rr.pick(KINDS_OF[lever]);
        const month = monthsBack(end, call.back);
        const [eLo, eHi] = EST_RANGE[lever];
        const est = round4(rr.logRange(eLo, eHi) * Math.exp(0.3 * rr.normal()));
        let p;
        if (real) {
          const busy = r.season[+month.slice(5, 7) - 1] > 1.05 ? -0.3 : 0;
          const z = g.testBase + roomPull + 0.9 * rel[`${lever}|${r.format}`] + KIND_PULL[kind] + 0.5 * Math.log(est / 0.01)
            + 0.15 * (r.cohort.size ? SIZE_BANDS.findIndex((b) => b.id === r.cohort.size) - 1.5 : 0) + busy + (history.get(lever) ?? 0) + 0.4 * k * rr.normal();
          p = sigmoid(z);
        } else {
          p = 0.42;
        }
        const tested = rr.u() < p;
        // Draws for the outcome are always taken, so a tested or not call never shifts later draws.
        const draws = { made: rr.u(), vis: rr.u(), state: rr.u(), design: rr.u(), noise: rr.normal(), het: rr.normal(), held: rr.int(2, 16), open: rr.u() };
        if (!tested) {
          recs.push({ v: 'record-1', lever, kind, situation, month, done: 'set_aside', ending: null, est: null, measured: null, design: null, heldWeeks: 0, exec: 'unknown' });
          continue;
        }
        const recent = call.back <= 1;
        if (recent && draws.open < 0.6) {
          recs.push({ v: 'record-1', lever, kind, situation, month, done: 'tested', ending: 'open', est, measured: null, design: null, heldWeeks: 0, exec: 'unknown' });
          continue;
        }
        const made = draws.made < (real ? g.discipline : 0.75);
        const visible = draws.vis < VISIBLE[lever];
        const exec = made ? (visible ? 'confirmed' : 'unknown') : visible ? ['not_seen', 'contradicted', 'waiting'][Math.floor(draws.state * 3)] : 'unknown';
        const realize = real ? works[`${lever}|${r.format}`] * Math.min(1, (0.008 / est) ** 0.35) * Math.exp(0.3 * draws.het) * (kind === 'policy' ? 0.7 : 1) : 0.5 * Math.exp(0.3 * draws.het);
        const effect = made ? est * realize : 0;
        const matched = draws.design < 0.55;
        const sd = est * (matched ? 0.45 : 0.75) * Math.max(0.2, k);
        const point = effect + (matched ? 0 : 0.2 * est) + sd * draws.noise;
        const hw = 1.645 * sd;
        let ending;
        if (point - hw > 0) ending = matched && draws.held >= 4 ? 'verified' : 'limited';
        else if (point + hw < 0 && point < -0.3 * est) ending = 'reversed';
        else ending = point > 0.5 * hw ? 'directional' : 'inconclusive';
        const read = ending !== 'inconclusive';
        const sh = (x) => round4(clamp(x, -1, 1));
        recs.push({
          v: 'record-1', lever, kind, situation, month, done: 'tested', ending, est,
          measured: read ? { point: sh(point), lo: sh(point - hw), hi: sh(point + hw) } : null,
          design: matched ? 'matched' : 'before_after', heldWeeks: draws.held, exec,
        });
        if (real) {
          const gain = ending === 'verified' || ending === 'limited' ? 0.5 : ending === 'reversed' ? -0.6 : -0.15;
          history.set(lever, clamp((history.get(lever) ?? 0) + gain, -1.2, 1.2));
        }
      }
      const pooled = shareable(recs);
      if (pooled.length) out.records.push({ group: g.id, location: r.location, situation: { ...situation }, records: pooled, simulated: /** @type {true} */ (true) });
    }
  }
  return out;
}
