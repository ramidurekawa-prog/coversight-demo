/**
 * Pooled patterns: one anonymous pattern per room, for restaurants like yours.
 *
 * A pattern is a room's weekly rhythm as shares and indexes of its own
 * average (busy days, busy hours, seasons, lunch and dinner, food and drink,
 * labor and comps as a share of sales), with a coarse cohort (kind of place,
 * US region, sales band). It is built nightly over the room's recent history,
 * never one per day: a dated daily record would fingerprint a restaurant.
 *
 * Contract: docs/NETWORK_LAYER.md section 3.1. Privacy: section 8.
 *  - Nothing here holds a name, an address, a city, a dollar amount, a price,
 *    a check average, a menu item or category name, a channel mix, an id, a
 *    date finer than a month, or a count finer than a bucket.
 *  - `shareablePattern()` is the strict allow-list. It rejects, never trims.
 *  - Aggregates are built only from cells that meet `K_ANON` (distinct
 *    restaurants and groups), never below 3, and never count the viewer's own group.
 *  - Figures come from lib/data/model.js (the derived room `d`) and from the
 *    Covercast series (lib/data/forecast/series.js); nothing is computed
 *    another way and nothing is typed from memory.
 *
 * Pure: no I/O, no clock (`today` is a parameter), no Math.random.
 */
import { FORMATS, SIZE_BANDS, situationOf } from './record.js';
import { addDays, daysBetween, isIso, wdOf } from '../data/forecast/calendar.js';

export const PATTERN_VERSION = 'pattern-1';
export const REGIONS = ['west', 'midwest', 'south', 'northeast', 'unknown'];
/** Smallest cell any aggregate is built from. */
export const K_ANON = { restaurants: 5, groups: 3 };
/** Never fewer than this many restaurants or groups behind anything from the pool, whatever a caller passes. */
const FLOOR = 3;

/**
 * Two-letter state codes (and DC) to the four US Census Bureau regions.
 * Source: US Census Bureau, "Census Regions and Divisions of the United
 * States", https://www2.census.gov/geo/pdfs/maps-data/maps/reference/us_regdiv.pdf
 * Geography only. Territories and anything not listed are 'unknown'.
 */
export const STATE_REGION = Object.freeze(Object.fromEntries([
  ...['CT', 'ME', 'MA', 'NH', 'RI', 'VT', 'NJ', 'NY', 'PA'].map((s) => [s, 'northeast']),
  ...['IL', 'IN', 'MI', 'OH', 'WI', 'IA', 'KS', 'MN', 'MO', 'NE', 'ND', 'SD'].map((s) => [s, 'midwest']),
  ...['DE', 'DC', 'FL', 'GA', 'MD', 'NC', 'SC', 'VA', 'WV', 'AL', 'KY', 'MS', 'TN', 'AR', 'LA', 'OK', 'TX'].map((s) => [s, 'south']),
  ...['AZ', 'CO', 'ID', 'MT', 'NV', 'NM', 'UT', 'WY', 'AK', 'CA', 'HI', 'OR', 'WA'].map((s) => [s, 'west']),
]));

/** Cohort ladder, tried in order. Never coarser than format: a cafe is never compared with a bar. */
export const COHORT_LADDER = [
  { id: 'cell', match: (a, b) => a.key === b.key },
  { id: 'format_size', match: (a, b) => a.format === b.format && (a.size ?? null) === (b.size ?? null) },
  { id: 'format', match: (a, b) => a.format === b.format },
];

export const DAYPARTS = [
  { id: 'morning', from: 5, to: 11 },
  { id: 'lunch', from: 11, to: 16 },
  { id: 'dinner', from: 16, to: 22 },
  { id: 'late', from: 22, to: 29 }, // to 5am the next day
];
export const MIX_CLASSES = ['food', 'drink', 'other'];
const DRINK = /drink|bev|wine|beer|liquor|cocktail/i;
export const PATTERN_MIN_WEEKS = 8;
export const PATTERN_WINDOW_WEEKS = 52;
export const INDEX_PLACES = 3;
export const INDEX_MAX = 5;
export const PATTERN_GAPS = ['covers', 'hours', 'season', 'mix', 'labor', 'compsVoids'];
export const WEEK_BUCKETS = [
  { id: '8-12', max: 12 },
  { id: '13-26', max: 26 },
  { id: '27-52', max: 52 },
  { id: '53+', max: Infinity },
];
export const COVER_BUCKETS = [
  { id: '<250', max: 250 },
  { id: '250-499', max: 500 },
  { id: '500-999', max: 1000 },
  { id: '1000-1999', max: 2000 },
  { id: '2000-3999', max: 4000 },
  { id: '4000+', max: Infinity },
];
export const PATTERN_KEYS = ['v', 'cohort', 'month', 'weeks', 'covers', 'dow', 'dowSales', 'season', 'daypart', 'daypartSales', 'hours', 'mix', 'labor', 'compsVoids', 'gaps'];

const SCALE = 10 ** INDEX_PLACES;
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const round3 = (x) => Math.round(x * SCALE) / SCALE;
const clampIndex = (x) => round3(Math.min(INDEX_MAX, Math.max(0, x)));

/**
 * Shares rounded to INDEX_PLACES that still sum to exactly 1 (largest
 * remainder), or all 0 when there is nothing to share.
 */
function shares(values) {
  const total = values.reduce((s, v) => s + v, 0);
  if (!(total > 0)) return values.map(() => 0);
  const raw = values.map((v) => (v / total) * SCALE);
  const base = raw.map(Math.floor);
  let left = SCALE - base.reduce((s, v) => s + v, 0);
  const order = raw.map((v, i) => [v - base[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (left <= 0) break; base[i] += 1; left -= 1; }
  return base.map((v) => v / SCALE);
}
/** Each value as an index of the mean of all values (mean 1), clamped and rounded; null when the mean is 0. */
function indexes(values) {
  const m = values.reduce((s, v) => s + v, 0) / values.length;
  return m > 0 ? values.map((v) => clampIndex(v / m)) : null;
}
const bucket = (list, n) => list.find((b) => n < b.max + (list === WEEK_BUCKETS ? 1 : 0)).id;

/** A two-letter state code (or nothing) to its US Census region. */
export function regionOf(state) {
  const s = String(state ?? '').trim().toUpperCase();
  return STATE_REGION[s] || 'unknown';
}

/** The room's cohort: kind of place, region, sales band. Nothing finer. */
export function cohortOf(d) {
  const s = situationOf(d);
  const format = FORMATS[s.format] ? s.format : 'full_service';
  const region = regionOf(s.state);
  const size = SIZE_BANDS.some((b) => b.id === s.size) ? s.size : null;
  return { format, region, size, key: `${format}|${region}|${size ?? 'na'}` };
}

/** Which daypart an hour (0..23) falls in. */
const daypartOf = (h) => DAYPARTS.find((p) => (h >= p.from && h < p.to) || (h + 24 >= p.from && h + 24 < p.to))?.id ?? null;
/** Sales class of a menu row from its category only, never its name. */
const classOf = (cat) => {
  const c = String(cat ?? '').trim();
  if (!c) return 'other';
  return DRINK.test(c) ? 'drink' : 'food';
};

/**
 * One room's pattern over its recent history.
 * @param {{ d: any, series: { days: any[], hours?: any[] } | null, today: string }} args
 *   d: derived room (lib/data/model.js). series: Covercast series. today: 'YYYY-MM-DD'.
 * @returns {{ pattern: any } | { pattern: null, why: string }}
 */
export function buildPattern({ d, series, today } = /** @type {any} */ ({})) {
  if (!isIso(today)) return { pattern: null, why: 'No date to build the pattern as of.' };
  if (!d) return { pattern: null, why: 'No restaurant to build a pattern for.' };
  const all = (series?.days || []).filter((x) => x && isIso(x.iso) && x.iso <= today);
  // Guests estimated from the mains (a POS with no guest count) are never pooled: covers are a gap for that room.
  const guessed = !!d.room?.fromToast?.guestsEstimated;
  const coversOf = (x) => (!guessed && fin(x.covers) && x.covers > 0 ? x.covers : null);
  const netOf = (x) => (fin(x.net) && x.net > 0 ? x.net : null);
  // Closed days (nothing sold, nobody seated) are skipped, never counted as zero.
  const open = all.filter((x) => coversOf(x) != null || netOf(x) != null).sort((a, b) => (a.iso < b.iso ? -1 : a.iso > b.iso ? 1 : 0));
  // One reading per date: a repeated date keeps its first row.
  const seen = new Set();
  const uniq = open.filter((x) => (seen.has(x.iso) ? false : (seen.add(x.iso), true)));
  if (!uniq.length) return { pattern: null, why: `Needs ${PATTERN_MIN_WEEKS} weeks of open days. There are none yet.` };
  const end = uniq[uniq.length - 1].iso;
  const start = addDays(end, -(PATTERN_WINDOW_WEEKS * 7 - 1));
  const days = uniq.filter((x) => x.iso >= start);
  const blockOf = (iso) => Math.floor(daysBetween(iso, end) / 7);
  const weeksOf = (xs) => new Set(xs.map((x) => blockOf(x.iso))).size;
  const weeksUsed = weeksOf(days);
  if (weeksUsed < PATTERN_MIN_WEEKS) return { pattern: null, why: `Needs ${PATTERN_MIN_WEEKS} weeks of open days. There ${weeksUsed === 1 ? 'is 1 week' : `are ${weeksUsed} weeks`} so far.` };

  const gaps = new Set();
  // Covers by weekday, by month, and the weekly bucket.
  const cDays = days.filter((x) => coversOf(x) != null);
  const cWeeks = weeksOf(cDays);
  let dow = null, season = null, covers = null;
  if (cWeeks >= PATTERN_MIN_WEEKS) {
    const by = Array.from({ length: 7 }, () => ({ s: 0, n: 0 }));
    for (const x of cDays) { const b = by[wdOf(x.iso)]; b.s += x.covers; b.n += 1; }
    dow = indexes(by.map((b) => (b.n ? b.s / b.n : 0)));
    covers = bucket(COVER_BUCKETS, cDays.reduce((s, x) => s + x.covers, 0) / cWeeks);
    if (weeksUsed >= PATTERN_WINDOW_WEEKS) {
      const bm = Array.from({ length: 12 }, () => ({ s: 0, n: 0 }));
      for (const x of cDays) { const b = bm[+x.iso.slice(5, 7) - 1]; b.s += x.covers; b.n += 1; }
      season = indexes(bm.map((b) => (b.n ? b.s / b.n : 0)));
    }
  }
  if (!dow) gaps.add('covers');
  if (!season) gaps.add('season');

  // Net sales by weekday.
  const sDays = days.filter((x) => netOf(x) != null);
  let dowSales = null;
  if (weeksOf(sDays) >= PATTERN_MIN_WEEKS) {
    const by = Array.from({ length: 7 }, () => ({ s: 0, n: 0 }));
    for (const x of sDays) { const b = by[wdOf(x.iso)]; b.s += x.net; b.n += 1; }
    dowSales = indexes(by.map((b) => (b.n ? b.s / b.n : 0)));
  }

  // Hours and dayparts, from order times only (never spread from a day).
  const inWindow = new Set(days.map((x) => x.iso));
  const hRows = (series?.hours || []).filter((h) => h && inWindow.has(h.iso) && Number.isInteger(h.hour) && h.hour >= 0 && h.hour < 24);
  let hours = null, daypart = null, daypartSales = null;
  const hDays = [...new Set(hRows.filter((h) => fin(h.covers) && h.covers > 0).map((h) => h.iso))].map((iso) => ({ iso }));
  if (weeksOf(hDays) >= PATTERN_MIN_WEEKS) {
    const grid = Array.from({ length: 7 }, () => Array(24).fill(0));
    const dc = Object.fromEntries(DAYPARTS.map((p) => [p.id, 0]));
    const ds = Object.fromEntries(DAYPARTS.map((p) => [p.id, 0]));
    for (const h of hRows) {
      const c = fin(h.covers) && h.covers > 0 ? h.covers : 0;
      const s = fin(h.sales) && h.sales > 0 ? h.sales : 0;
      grid[wdOf(h.iso)][h.hour] += c;
      const p = daypartOf(h.hour);
      dc[p] += c; ds[p] += s;
    }
    hours = grid.map(shares);
    const ids = DAYPARTS.map((p) => p.id);
    const toObj = (vals) => Object.fromEntries(ids.map((k, i) => [k, vals[i]]));
    daypart = toObj(shares(ids.map((k) => dc[k])));
    const sTot = ids.reduce((t, k) => t + ds[k], 0);
    daypartSales = sTot > 0 ? toObj(shares(ids.map((k) => ds[k]))) : null;
  }
  if (!hours) gaps.add('hours');

  // Sales by class, from the menu's own categories (never a dish name or price).
  let mix = null;
  const sums = { food: 0, drink: 0, other: 0 };
  for (const m of d?.menu?.menu || []) {
    const v = fin(m?.price) && fin(m?.units) ? m.price * m.units : 0;
    if (v > 0) sums[classOf(m.cat ?? m.category)] += v;
  }
  if (MIX_CLASSES.some((k) => sums[k] > 0)) {
    const s = shares(MIX_CLASSES.map((k) => sums[k]));
    mix = Object.fromEntries(MIX_CLASSES.map((k, i) => [k, s[i]]));
  } else gaps.add('mix');

  // Labor and comps plus voids as a share of the week's net sales (lib/data/model.js).
  const rate = d?.week?.labourRate;
  const labor = fin(rate) && rate >= 0 && rate <= 1 ? round3(rate) : null;
  if (labor == null) gaps.add('labor');
  const net = d?.week?.netKnown === false ? null : d?.week?.net;
  const t = d?.staff?.types;
  const cv = fin(net) && net > 0 && fin(t?.comps?.week) && fin(t?.postVoid?.week) ? (t.comps.week + t.postVoid.week) / net : null;
  const compsVoids = fin(cv) && cv >= 0 && cv <= 1 ? round3(cv) : null;
  if (compsVoids == null) gaps.add('compsVoids');

  const pattern = {
    v: PATTERN_VERSION,
    cohort: cohortOf(d),
    month: end.slice(0, 7),
    weeks: bucket(WEEK_BUCKETS, weeksUsed),
    covers,
    dow, dowSales, season, daypart, daypartSales, hours, mix, labor, compsVoids,
    gaps: PATTERN_GAPS.filter((g) => gaps.has(g)),
  };
  const ok = shareablePattern(pattern);
  return ok.ok ? { pattern: ok.pattern } : { pattern: null, why: `The pattern did not pass the sharing check (${ok.why}).` };
}

/* ------------------------------------------------------------------ the allow-list */

const isPlain = (x) => x != null && typeof x === 'object' && !Array.isArray(x) && [Object.prototype, null].includes(Object.getPrototypeOf(x));
const sameKeys = (o, keys) => {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => Object.prototype.hasOwnProperty.call(o, x)) && Object.getOwnPropertySymbols(o).length === 0;
};
const places = (x) => Math.abs(x * SCALE - Math.round(x * SCALE)) < 1e-6;
const okNum = (x, max) => fin(x) && x >= 0 && x <= max && places(x);
/** A real array of exactly n entries and nothing else on it. */
const okArr = (a, n) => Array.isArray(a) && a.length === n && Object.keys(a).length === n && Object.getOwnPropertySymbols(a).length === 0;
const sumsTo1 = (vals) => Math.abs(vals.reduce((s, v) => s + v, 0) - 1) <= 0.01;

function checkIndexes(a, n, name) {
  if (a === null) return null;
  if (!okArr(a, n)) return `${name} is not ${n} numbers`;
  if (!a.every((x) => okNum(x, INDEX_MAX))) return `${name} has a value outside 0 to ${INDEX_MAX} or too many decimals`;
  return null;
}
function checkShares(o, keys, name) {
  if (o === null) return null;
  if (!isPlain(o) || !sameKeys(o, keys)) return `${name} has the wrong keys`;
  const vals = keys.map((k) => o[k]);
  if (!vals.every((x) => okNum(x, 1))) return `${name} has a share outside 0 to 1 or too many decimals`;
  if (!sumsTo1(vals)) return `${name} does not sum to 1`;
  return null;
}

/**
 * The strict allow-list a pattern must pass to leave the group. Rejects,
 * never trims: one bad field and nothing is pooled. Returns a fresh copy.
 * @param {unknown} x
 * @returns {{ ok: true, pattern: any } | { ok: false, why: string }}
 */
export function shareablePattern(x) {
  const no = (why) => ({ ok: false, why });
  const p = /** @type {any} */ (x);
  if (!isPlain(p)) return no('not a pattern');
  if (!sameKeys(p, PATTERN_KEYS)) return no('wrong keys');
  if (p.v !== PATTERN_VERSION) return no('wrong version');
  const c = p.cohort;
  if (!isPlain(c) || !sameKeys(c, ['format', 'region', 'size', 'key'])) return no('cohort has the wrong keys');
  if (typeof c.format !== 'string' || !Object.prototype.hasOwnProperty.call(FORMATS, c.format)) return no('cohort format not allowed');
  if (!REGIONS.includes(c.region)) return no('cohort region not allowed');
  if (c.size !== null && !SIZE_BANDS.some((b) => b.id === c.size)) return no('cohort size not allowed');
  if (c.key !== `${c.format}|${c.region}|${c.size ?? 'na'}`) return no('cohort key does not match');
  if (typeof p.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(p.month)) return no('month not allowed');
  if (!WEEK_BUCKETS.some((b) => b.id === p.weeks)) return no('weeks not a bucket');
  if (p.covers !== null && !COVER_BUCKETS.some((b) => b.id === p.covers)) return no('covers not a bucket');
  const bad = checkIndexes(p.dow, 7, 'dow') || checkIndexes(p.dowSales, 7, 'dowSales') || checkIndexes(p.season, 12, 'season')
    || checkShares(p.daypart, DAYPARTS.map((q) => q.id), 'daypart') || checkShares(p.daypartSales, DAYPARTS.map((q) => q.id), 'daypartSales')
    || checkShares(p.mix, MIX_CLASSES, 'mix');
  if (bad) return no(bad);
  if (p.hours !== null) {
    if (!okArr(p.hours, 7)) return no('hours is not 7 rows');
    for (const row of p.hours) {
      if (!okArr(row, 24) || !row.every((v) => okNum(v, 1))) return no('hours row is not 24 shares');
      if (!row.every((v) => v === 0) && !sumsTo1(row)) return no('hours row does not sum to 1');
    }
  }
  for (const k of ['labor', 'compsVoids']) if (p[k] !== null && !okNum(p[k], 1)) return no(`${k} is not a share`);
  if (!okArr(p.gaps, p.gaps?.length ?? -1) || new Set(p.gaps).size !== p.gaps.length || !p.gaps.every((g) => PATTERN_GAPS.includes(g))) return no('gaps not allowed');
  return { ok: true, pattern: JSON.parse(JSON.stringify(p)) };
}

/* ------------------------------------------------------------------ cells */

const floorMin = (min) => ({ restaurants: Math.max(FLOOR, +min?.restaurants || 0), groups: Math.max(FLOOR, +min?.groups || 0) });
const counts = (rows) => ({ restaurants: new Set(rows.map((r) => r.location)).size, groups: new Set(rows.map((r) => r.group)).size });

/** Distinct restaurants and groups both meet the minimum (never below 3). */
export function kAnonymous(rows, min = K_ANON) {
  const m = floorMin(min);
  const c = counts((rows || []).filter((r) => r && r.group && r.location));
  return c.restaurants >= m.restaurants && c.groups >= m.groups;
}

/**
 * No single group carries the cell: the rows meet `min`, and without their
 * largest group the rest still meet K_ANON. One owner with many rooms (or a
 * few groups) can then never fill a cell around one other restaurant and read
 * where it sits. Fake groups are a server matter (who counts as a group).
 * @param {any[]} rows
 * @param {{ restaurants: number, groups: number }} [min]
 */
export function notDominated(rows, min = K_ANON) {
  const valid = (rows || []).filter((r) => r && r.group && r.location);
  if (!kAnonymous(valid, min)) return false;
  const per = new Map();
  for (const r of valid) {
    if (!per.has(r.group)) per.set(r.group, new Set());
    per.get(r.group).add(r.location);
  }
  let top = null, topN = -1;
  for (const [g, locs] of [...per.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    if (locs.size > topN) { top = g; topN = locs.size; }
  }
  return kAnonymous(valid.filter((r) => r.group !== top), K_ANON);
}

/**
 * The pool rows to compare a cohort with: the first ladder level whose rows
 * (other groups only, when `group` is given) meet `min`. Below it, no rows.
 * Rows come back with opaque per-call tokens in place of group and location,
 * so no real id leaves this function; counting still works. With `robust`,
 * a level also has to pass `notDominated()`. The counts are exact: they are
 * for code, and a caller that shows them must coarsen them first.
 * @param {any[]} pool PoolPattern[]
 * @param {{ format: string, size: string|null, key: string }} cohort
 */
export function cellOf(pool, cohort, { group, min = K_ANON, ladder = COHORT_LADDER, robust = false } = {}) {
  const valid = [];
  for (const r of pool || []) {
    if (!r || typeof r.group !== 'string' || !r.group || typeof r.location !== 'string' || !r.location) continue;
    if (group != null && r.group === group) continue;
    const ok = shareablePattern(r.pattern);
    if (ok.ok) valid.push({ ...r, pattern: ok.pattern });
  }
  const gTok = new Map(), lTok = new Map();
  const tok = (m, k, p) => { if (!m.has(k)) m.set(k, `${p}${m.size + 1}`); return m.get(k); };
  const anon = (r) => ({ group: tok(gTok, r.group, 'g'), location: tok(lTok, r.location, 'r'), pattern: r.pattern, ...(r.simulated === true ? { simulated: true } : {}) });
  let best = { restaurants: 0, groups: 0 };
  if (cohort && typeof cohort.key === 'string') {
    for (const lvl of ladder) {
      const rows = valid.filter((r) => lvl.match(r.pattern.cohort, cohort));
      const c = counts(rows);
      if (robust ? notDominated(rows, min) : kAnonymous(rows, min)) return { level: lvl.id, rows: rows.map(anon), ...c };
      if (c.restaurants > best.restaurants || (c.restaurants === best.restaurants && c.groups > best.groups)) best = c;
    }
  }
  return { level: null, rows: [], ...best };
}

/* ------------------------------------------------------------------ facts */

const HOLDS = [
  ['dow', 'busy days'], ['hours', 'busy hours'], ['season', 'busy months'], ['daypart', 'the split between lunch and dinner'],
  ['mix', 'the split between food and drinks'], ['labor', 'labor as a share of sales'], ['compsVoids', 'comps and voids as a share of sales'],
];
const listing = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * One fact on this room's pattern: whether it is shared and what it holds.
 * @param {{ pattern?: any, why?: string, sharing?: boolean } | null} result buildPattern()'s result, with `sharing` when known
 */
export function patternFacts(result) {
  const base = { id: 'network:pattern', topic: 'track', label: 'Your weekly rhythm', go: 'how' };
  const p = result?.pattern;
  if (!p) {
    const why = result?.why || 'There is not enough history yet.';
    return [{ ...base, text: `Your weekly rhythm is not ready to share yet. ${why}`, say: 'Your weekly rhythm is not ready to share yet.', todo: '' }];
  }
  const holds = HOLDS.filter(([k]) => p[k] != null).map(([, w]) => w);
  const what = holds.length ? `It holds ${listing(holds)}, each as a share of your own average.` : 'It holds very little yet.';
  const never = 'It never holds a name, a dollar, a price or a date.';
  if (result?.sharing === true) {
    return [{ ...base, text: `Your weekly rhythm is shared with restaurants like yours. ${what} ${never}`, say: 'Your weekly rhythm is shared, as shares of your own average. No names, dollars or prices.', todo: '' }];
  }
  return [{ ...base, text: `Your weekly rhythm is ready but not shared. ${what} ${never}`, say: 'Your weekly rhythm is ready, but sharing is off.', todo: 'Say yes to sharing on How We Work, if you want to count toward restaurants like yours.' }];
}
