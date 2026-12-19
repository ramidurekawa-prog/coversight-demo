/**
 * Restaurants like yours, as a forecast prior (docs/NETWORK_LAYER.md 4.1).
 *
 * A young room (a few weeks of its own history) has too few same weekdays to
 * know its own weekly rhythm well. Restaurants of the same kind, size and
 * region share theirs as pooled patterns (lib/ai/patterns.js PatternRecord:
 * indexes against each room's own average, never a count or a dollar). This
 * module turns one cohort's patterns into a prior: the pooled weekday shape,
 * the season shape and the hour shape, each a median across restaurants.
 *
 * The prior is only a hook. It is never in METHODS (that would move V1 and
 * every pinned figure). The wiring step adds it as a day candidate, and like
 * any candidate it is used only when select.js `choose()` says it beat V1 on
 * the room's own past and held up on days that played no part in the pick.
 *
 * Privacy: a prior is built only from a cell with at least `minRestaurants`
 * distinct restaurants from `minGroups` distinct groups (K_ANON). Each group
 * counts once in every median (its restaurants are first summed up into one
 * group shape), so a chain with most of a cell's restaurants cannot make the
 * prior its own shape. It holds no id,
 * name or count finer than those two totals, and carries `simulated: true`
 * when any row it was built from was made by the synthetic network.
 *
 * Point in time: patterns cover each restaurant's last 52 weeks up to the
 * month the prior records as `through`. A day forecast uses the prior only
 * from an origin in a later month than `through` (`knownAt`), so every pooled
 * number behind it was seen before the origin. The rule is one rule for the
 * whole prior and the same in the young-room check and live: what the check
 * judges is exactly what is served, and a check on the room's past never uses
 * what other restaurants saw in the weeks it is scoring. A prior refitted
 * from this month's patterns is therefore not used this month; the server has
 * to keep one fitted before the room's days to serve it (see priorFor).
 * The pooled season is kept in the prior but no day forecast uses it: on a
 * day ahead it measured as no help (docs/MODEL_BENCHMARK.md, Simulated).
 *
 * Pure and deterministic: no clock, no randomness, no I/O.
 */
import { buildDays, dayContext, normalizeSignals, TUNING, walk } from './engine.js';
import { V1_KEYS } from './methods.js';
import { choose, split } from './select.js';
import { FORMATS, SIZE_BANDS } from '../../ai/record.js';

export const PRIOR_VERSION = 'prior-1';
/**
 * Weeks of the room's own same-weekday history that weigh as much as the
 * prior. Small: on the Simulated network a cohort's weekday shape was no help
 * once a room had six weeks of its own (prior-1 used 4 and lost to V1).
 */
export const PRIOR_STRENGTH = 0.25;
/** Days of the room's own data that set its level (newest weigh most, PRIOR_LEVEL_ALPHA). */
export const PRIOR_LEVEL_DAYS = 56;
/** Smoothing of the level: each newer known day moves it by this share. */
export const PRIOR_LEVEL_ALPHA = 0.1;
/** Groups at a finer cohort level that weigh as much as the coarser level it is pulled toward. */
export const LADDER_GROUPS = 6;
/** Known days before the prior forecasts at all. */
export const PRIOR_MIN_DAYS = 7;
/** Days of history before the young-room check can run. */
export const YOUNG_FROM = 42;
/** Same-weekday days of the room's own that count toward its weekday shape. */
const OWN_CAP = 8;
const LABEL = 'Restaurants like yours: weekday shape';
const LEVELS = ['cell', 'format_size', 'format'];

/**
 * Defaults for constants owned by other builders (section 1 of the contract).
 * They are parameters, never imported across steps; tests/network-layer.test.ts
 * (wiring) checks they equal their owners' values.
 */
export const DEFAULT_K_ANON = { restaurants: 5, groups: 3 }; // lib/ai/patterns.js K_ANON
export const DEFAULT_REGIONS = ['west', 'midwest', 'south', 'northeast', 'unknown']; // lib/ai/patterns.js REGIONS
export const DEFAULT_NEED = { restaurants: 20, groups: 5 }; // lib/ai/casebook.js NETWORK (locations, groups)
const INDEX_MAX = 5; // lib/ai/patterns.js INDEX_MAX: an index outside [0, 5] is not a pattern
const PLACES = 1e4;

const sum = (a) => a.reduce((s, x) => s + x, 0);
const round = (x) => Math.round(x * PLACES) / PLACES;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const isIndexRow = (a, n) => Array.isArray(a) && a.length === n && a.every((x) => fin(x) && x >= 0 && x <= INDEX_MAX);
const isShareRow = (a) => Array.isArray(a) && a.length === 24 && a.every((x) => fin(x) && x >= 0 && x <= 1);
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const SIZE_IDS = SIZE_BANDS.map((b) => b.id);
/** A cohort key as patterns.js writes it: `${format}|${region}|${size ?? 'na'}`. Anything else is refused. */
export function parseCohort(key, { regions = DEFAULT_REGIONS } = {}) {
  const parts = typeof key === 'string' ? key.split('|') : [];
  if (parts.length !== 3) return null;
  const [format, region, size] = parts;
  if (!FORMATS[format] || !regions.includes(region) || !(size === 'na' || SIZE_IDS.includes(size))) return null;
  return { format, region, size: size === 'na' ? null : size, key };
}

/** Scale a row so its mean is 1 (null when it has no weight at all). */
function meanOne(row) {
  const m = sum(row) / row.length;
  return m > 0 ? row.map((x) => round(x / m)) : null;
}
/** Scale a row so it sums to 1, or all zeros when it has nothing. */
function sumOne(row) {
  const s = sum(row);
  return s > 0 ? row.map((x) => round(x / s)) : row.map(() => 0);
}

/** Distinct restaurants and groups among rows. */
function counts(rows) {
  return { restaurants: new Set(rows.map((r) => r.location)).size, groups: new Set(rows.map((r) => r.group)).size };
}
const enough = (rows, minRestaurants, minGroups) => {
  const c = counts(rows);
  return c.restaurants >= minRestaurants && c.groups >= minGroups;
};

/**
 * The per-coordinate median across groups, each group first reduced to the
 * per-coordinate median of its own restaurants. One group, however many
 * restaurants it has, is one voice of at least minGroups (never more than a
 * third of a cell's say).
 */
function groupMedian(rows, len, get) {
  const byGroup = new Map();
  for (const r of rows) {
    if (!byGroup.has(r.group)) byGroup.set(r.group, []);
    byGroup.get(r.group).push(get(r));
  }
  const shapes = [...byGroup.keys()].sort().map((g) => {
    const vs = byGroup.get(g);
    return Array.from({ length: len }, (_, i) => median(vs.map((v) => v[i])));
  });
  return Array.from({ length: len }, (_, i) => median(shapes.map((v) => v[i])));
}

/**
 * The pooled prior for one cohort cell, or null below the minimums.
 * Rows are deduplicated by restaurant (the last row of a location wins), so
 * one restaurant can never stand in for several. A part (dow, season, hours)
 * is built only from rows that hold it, and only when those rows alone meet
 * the minimums; otherwise that part is null (dow null means no prior at all).
 * @param {{ group: string, location: string, pattern: any, simulated?: true }[]} rows one cohort cell, chosen by the caller
 * @param {{ cohort: string, level: 'cell'|'format_size'|'format', minRestaurants?: number, minGroups?: number, regions?: string[] }} opt
 */
export function fitPrior(rows, { cohort, level, minRestaurants = DEFAULT_K_ANON.restaurants, minGroups = DEFAULT_K_ANON.groups, regions = DEFAULT_REGIONS } = {}) {
  // Never fewer than 3, whatever a caller passes.
  const minR = Math.max(3, minRestaurants), minG = Math.max(3, minGroups);
  if (!parseCohort(cohort, { regions }) || !LEVELS.includes(level)) return null;
  const byLoc = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r.location !== 'string' || !r.location || typeof r.group !== 'string' || !r.group || !r.pattern || typeof r.pattern !== 'object') continue;
    byLoc.set(r.location, r);
  }
  const all = [...byLoc.values()];
  const withDow = all.filter((r) => isIndexRow(r.pattern.dow, 7) && sum(r.pattern.dow) > 0);
  if (!enough(withDow, minR, minG)) return null;
  const dow = meanOne(groupMedian(withDow, 7, (r) => r.pattern.dow));
  if (!dow) return null;
  const withSeason = all.filter((r) => isIndexRow(r.pattern.season, 12) && sum(r.pattern.season) > 0);
  const season = enough(withSeason, minR, minG) ? meanOne(groupMedian(withSeason, 12, (r) => r.pattern.season)) : null;
  const withHours = all.filter((r) => Array.isArray(r.pattern.hours) && r.pattern.hours.length === 7 && r.pattern.hours.every(isShareRow));
  let hours = null;
  if (enough(withHours, minR, minG)) {
    hours = Array.from({ length: 7 }, (_, wd) => {
      // A weekday's shape only from restaurants open that day, and only when enough of them are.
      const open = withHours.filter((r) => sum(r.pattern.hours[wd]) > 0);
      if (!enough(open, minR, minG)) return new Array(24).fill(0);
      return sumOne(groupMedian(open, 24, (r) => r.pattern.hours[wd]));
    });
    if (hours.every((row) => sum(row) === 0)) hours = null;
  }
  const c = counts(withDow);
  // The latest month any row covers (patterns carry only a month): the prior is not used from an origin in or before it (knownAt).
  const months = all.map((r) => r.pattern.month).filter((m) => typeof m === 'string' && MONTH_RE.test(m)).sort();
  const through = months.length ? months[months.length - 1] : null;
  const prior = { v: PRIOR_VERSION, cohort, level, restaurants: c.restaurants, groups: c.groups, through, dow, season, hours };
  if (all.some((r) => r.simulated === true)) prior.simulated = true;
  return prior;
}

/**
 * Is the prior known at origin o? Only when every pattern behind it ended in
 * a month before o's month. A prior that does not say when it was seen is
 * never known. One rule for every part of the prior, in the check and live.
 */
export function knownAt(prior, D, o) {
  if (typeof prior?.through !== 'string' || !MONTH_RE.test(prior.through) || !Array.isArray(D) || o < 0) return false;
  const at = D[Math.min(o, D.length - 1)]?.iso;
  return typeof at === 'string' && prior.through < at.slice(0, 7);
}

/** The room's own mean per weekday from known, normal days <= o (newest OWN_CAP of each), and how many. */
function ownWeekdays(D, o) {
  const vals = Array.from({ length: 7 }, () => []);
  for (let i = Math.min(o, D.length - 1); i >= 0; i--) {
    const x = D[i];
    if (x.v == null || x.skip || vals[x.wd].length >= OWN_CAP) continue;
    vals[x.wd].push(x.v);
  }
  return vals.map((a) => ({ n: a.length, m: a.length ? sum(a) / a.length : null }));
}

/**
 * The weekday shape to forecast with: the room's own shape and the prior's,
 * weighted by how many same weekdays the room has (up to 8) against
 * PRIOR_STRENGTH. Mean 1. Reads nothing after o.
 * @param {any} prior @param {any[]} D buildDays().D @param {number} o
 */
export function blendDow(prior, D, o) {
  const pd = prior.dow;
  const own = ownWeekdays(D, o);
  // The room's own index, on the prior's scale over the weekdays the room has.
  const have = own.map((x, wd) => (x.n > 0 && pd[wd] > 0 ? wd : -1)).filter((wd) => wd >= 0);
  const scale = have.length ? sum(have.map((wd) => own[wd].m)) / sum(have.map((wd) => pd[wd])) : 0;
  const out = pd.map((p, wd) => {
    const n = own[wd].n;
    const o1 = n > 0 && scale > 0 ? own[wd].m / scale : p;
    return (n * o1 + PRIOR_STRENGTH * p) / (n + PRIOR_STRENGTH);
  });
  const m = sum(out) / 7;
  return m > 0 ? out.map((x) => x / m) : [...pd];
}

/**
 * One day's forecast from the prior: the room's own level times the blended
 * weekday shape. The level is the room's last PRIOR_LEVEL_DAYS known, normal
 * days, each taken out of its weekday, smoothed oldest to newest so the
 * newest weigh most (a young room is still finding its level). Null with no
 * prior, a prior not known at o, or too little of the room's own data. Reads
 * nothing after o.
 * @param {any[]} D @param {number} o origin (last known day) @param {number} t target day @param {any} prior
 */
export function priorDay(D, o, t, prior) {
  if (!prior || !Array.isArray(prior.dow) || !Array.isArray(D) || !D[t] || o < 0 || t <= o) return null;
  if (!knownAt(prior, D, o)) return null;
  const dow = blendDow(prior, D, o);
  const z = [];
  for (let i = Math.min(o, D.length - 1); i >= 0 && z.length < PRIOR_LEVEL_DAYS; i--) {
    const x = D[i];
    if (x.v == null || x.skip) continue;
    if (dow[x.wd] > 0) z.push(x.v / dow[x.wd]);
  }
  if (z.length < PRIOR_MIN_DAYS) return null;
  z.reverse();
  let level = sum(z.slice(0, PRIOR_MIN_DAYS)) / PRIOR_MIN_DAYS;
  for (const v of z.slice(PRIOR_MIN_DAYS)) level = PRIOR_LEVEL_ALPHA * v + (1 - PRIOR_LEVEL_ALPHA) * level;
  return level * dow[D[t].wd];
}

/** The prior as a METHODS-shaped entry, for the wiring step's walk and solo use. Never put in METHODS. */
export function priorMethod(prior) {
  return { label: LABEL, fn: (D, o, t) => priorDay(D, o, t, prior) };
}

/**
 * The hour shape of a weekday from the prior: the fallback when the room has
 * no hours of its own (engine.shapeFor() returns null). Null with no hours or
 * a weekday the cohort has no shape for.
 */
export function priorShape(prior, wd) {
  const row = prior?.hours?.[wd];
  if (!Array.isArray(row) || !(sum(row) > 0)) return null;
  return { shares: new Map(row.map((x, h) => [h, x]).filter(([, x]) => x > 0)), from: 'network' };
}

/**
 * Young rooms only (YOUNG_FROM days on file, short of pickModels' own floor):
 * should the day forecast use the prior? V1 and the prior are walked a day
 * ahead on the room's own days and select.js `choose()` decides, with its own
 * rules unchanged (beat V1 by MARGIN on the pick period and each quarter, hold
 * up on the confirm period, at least 10 rows each); the last third is the
 * report period, so the accuracy returned is on days the choice never read.
 * @param {{ days: any[] }} series @param {{ prior: any, signals?: any }} opt
 */
export function pickPrior(series, { prior, signals = {} } = {}) {
  if (!prior) return { ready: false, why: 'No forecast from restaurants like yours yet.' };
  const ctx = dayContext(normalizeSignals(signals));
  const { D, last } = buildDays(Array.isArray(series?.days) ? series.days : [], 'covers', ctx);
  const days = last + 1;
  if (days < YOUNG_FROM) return { ready: false, why: `The check needs ${YOUNG_FROM} days of history; ${days} on file.` };
  // pickModels runs from TUNING.minHistory + 60 on (last >= that), so this is exactly the stretch before it.
  if (last >= TUNING.minHistory + 60) return { ready: false, why: 'This room has enough history for the full model pick.' };
  // Both on the same days: a day the prior cannot forecast (not known yet, too few days) is not scored for either.
  const rows = [];
  for (const r of walk(D, 1, 0, last, V1_KEYS)) {
    if (r.special || r.actual == null || r.final == null) continue;
    const p = priorDay(D, r.t - 1, r.t, prior);
    if (p == null) continue;
    rows.push({ t: r.t, actual: r.actual, v1: r.final, prior: p });
  }
  // Three periods by date, as pickModels has them (B8.1 open point 3): picked on the first half of the first two thirds,
  // confirmed on the second half, and its accuracy read only on the last third, days the choice never saw. A room too
  // young for at least 10 scored days in each of the first two keeps V1 (choose()'s own floor).
  const res = choose(split(rows, { reportFrom: 0 }), ['v1', 'prior']);
  if (res.candidates.prior) res.candidates.prior.label = LABEL;
  if (res.pick === 'prior') res.label = LABEL;
  if (res.use === 'prior') res.useLabel = LABEL;
  return { ready: true, tasks: { day: { unit: 'covers per day', ...res } }, uses: { day: res.use === 'prior' ? 'prior' : 'v1' } };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Is the network prior on for this room, in one plain sentence. Never on for
 * a Simulated prior, and never on below the pool's floor.
 * @param {{ prior: any, have?: { restaurants: number, groups: number }, need?: { restaurants: number, groups: number } }} x
 */
export function priorStatus({ prior, have = { restaurants: 0, groups: 0 }, need = DEFAULT_NEED } = {}) {
  const r = fin(have?.restaurants) ? have.restaurants : 0, g = fin(have?.groups) ? have.groups : 0;
  if (prior?.simulated) return { on: false, simulated: true, say: 'Off: the only data so far is Simulated, so it is not used.' };
  if (r < need.restaurants || g < need.groups) return { on: false, say: `Off: ${r} of ${need.restaurants} restaurants like yours so far.` };
  if (!prior) return { on: false, say: 'Off: not enough restaurants like yours share their weekly rhythm yet.' };
  return { on: true, say: `On: your forecast can lean on the weekly rhythm of ${plural(prior.restaurants, 'restaurant')} like yours.` };
}

/** The status as a fact Sous can answer from. */
export function priorFact(status) {
  const s = status || priorStatus({ prior: null });
  return {
    id: 'forecast:network', topic: 'track', label: 'Forecast help from restaurants like yours', go: 'how',
    text: s.on
      ? `${s.say} It is used only while your own history is short, and only when it beat the usual forecast on your own past days.`
      : `${s.say} Until then your forecast uses your own history only.`,
    say: s.say,
    todo: '',
  };
}

/* --------------------------------------------------------------- trainer (section 6.1) */

const shapeMae = (prior, pattern) => {
  if (!prior || !isIndexRow(pattern?.dow, 7)) return null;
  const own = meanOne(pattern.dow);
  if (!own) return null;
  const dowMae = sum(own.map((x, wd) => Math.abs(x - prior.dow[wd]))) / 7;
  const ownHours = Array.isArray(pattern.hours) && pattern.hours.length === 7 && pattern.hours.every(isShareRow) ? pattern.hours : null;
  if (!prior.hours || !ownHours) return dowMae;
  const d = [];
  for (let wd = 0; wd < 7; wd++) {
    if (!(sum(prior.hours[wd]) > 0) || !(sum(ownHours[wd]) > 0)) continue;
    for (let h = 0; h < 24; h++) d.push(Math.abs(prior.hours[wd][h] - ownHours[wd][h]));
  }
  return d.length ? (dowMae + sum(d) / d.length) / 2 : dowMae;
};

/**
 * One prior from the levels that met the minimums, finest first: start from
 * the coarsest and pull toward each finer one by groups / (groups +
 * LADDER_GROUPS). On the Simulated network a cell of three groups was a worse
 * guess of a held-out restaurant's week than its whole format; this keeps a
 * cell only as far as its groups earn. The prior is named for the finest
 * level and counts that level's restaurants and groups (each level met the
 * floor); `through` is the latest month of any level used.
 */
export function shrinkLadder(fits) {
  const finest = fits[0];
  let dow = null, hours = null;
  for (const p of [...fits].reverse()) {
    if (!dow) { dow = [...p.dow]; hours = p.hours ? p.hours.map((r) => [...r]) : null; continue; }
    const w = p.groups / (p.groups + LADDER_GROUPS);
    dow = dow.map((x, i) => (1 - w) * x + w * p.dow[i]);
    if (p.hours) {
      hours = p.hours.map((row, wd) => {
        const base = hours?.[wd];
        if (!(sum(row) > 0)) return base ?? row;
        if (!base || !(sum(base) > 0)) return row;
        return base.map((x, h) => (1 - w) * x + w * row[h]);
      });
    }
  }
  const months = fits.map((p) => p.through).filter((m) => typeof m === 'string' && MONTH_RE.test(m)).sort();
  const out = { ...finest, through: months.length ? months[months.length - 1] : null, dow: meanOne(dow), hours: hours ? hours.map((r) => sumOne(r)) : null };
  if (fits.some((p) => p.simulated)) out.simulated = true;
  return out;
}

/**
 * The prior trainer. Defaults are the documented constants owned elsewhere.
 * A model is { version, priors: { [cohort key]: Prior } }, one entry per cohort
 * key a room could have (for the formats in training); keys no level can
 * serve are left out. Each key's shapes start from the coarsest ladder level
 * with enough restaurants and are pulled toward each finer level that has
 * enough, by how many groups back it (`ladder`). Every level is an aggregate
 * that met K_ANON on its own, so a blend of them holds nothing finer.
 */
export function priorTrainer({ kAnon = DEFAULT_K_ANON, regions = DEFAULT_REGIONS } = {}) {
  const opt = { minRestaurants: kAnon.restaurants, minGroups: kAnon.groups, regions };
  const rowsOf = (units) => units.flatMap((u) => (u.rows || []).map((pattern) => ({ group: u.group, location: u.unit, pattern, ...(u.simulated ? { simulated: true } : {}) })));
  const fitAll = (rows) => {
    const priors = {};
    const formats = [...new Set(rows.map((r) => r.pattern?.cohort?.format).filter((f) => FORMATS[f]))].sort();
    for (const format of formats) {
      for (const region of regions) {
        for (const size of [...SIZE_IDS, null]) {
          const key = `${format}|${region}|${size ?? 'na'}`;
          const ladder = [
            ['cell', (c) => c?.format === format && c?.region === region && (c?.size ?? null) === size],
            ['format_size', (c) => c?.format === format && (c?.size ?? null) === size],
            ['format', (c) => c?.format === format],
          ];
          const fits = ladder.map(([level, match]) => fitPrior(rows.filter((r) => match(r.pattern?.cohort)), { cohort: key, level, ...opt })).filter(Boolean);
          if (fits.length) priors[key] = shrinkLadder(fits);
        }
      }
    }
    return priors;
  };
  const scoreWith = (lookup, units) => {
    const errs = [];
    const seen = new Set();
    for (const u of units) {
      const prior = lookup(u);
      for (const pattern of u.rows || []) {
        const e = shapeMae(prior, pattern);
        if (e != null) { errs.push(e); seen.add(u.unit); }
      }
    }
    return { value: errs.length ? sum(errs) / errs.length : null, n: errs.length, restaurants: seen.size };
  };
  return {
    id: 'prior', version: PRIOR_VERSION, metric: 'shape_mae', better: 'lower',
    min: { restaurants: kAnon.restaurants, groups: kAnon.groups },
    toUnits(pool) {
      return (pool?.patterns || []).filter((p) => p && p.pattern && typeof p.location === 'string' && typeof p.group === 'string').map((p) => ({
        unit: p.location, group: p.group, cohort: String(p.pattern?.cohort?.key ?? ''), rows: [p.pattern], ...(p.simulated ? { simulated: true } : {}),
      }));
    },
    fit(units) {
      const rows = rowsOf(units);
      const model = { version: PRIOR_VERSION, priors: fitAll(rows) };
      if (rows.some((r) => r.simulated)) model.simulated = true;
      return model;
    },
    score(model, units) {
      if (!model || model.version !== PRIOR_VERSION || !model.priors) return { value: null, n: 0, restaurants: 0 };
      return scoreWith((u) => model.priors[u.cohort] ?? null, units);
    },
    baseline(trainUnits, testUnits) {
      const all = fitPrior(rowsOf(trainUnits), { cohort: 'full_service|unknown|na', level: 'format', ...opt });
      const s = scoreWith(() => all, testUnits);
      return { name: 'all', value: s.value, n: s.n };
    },
    shareable(model) {
      if (!model || typeof model !== 'object' || model.version !== PRIOR_VERSION || !model.priors || typeof model.priors !== 'object') return false;
      if (Object.keys(model).some((k) => !['version', 'priors', 'simulated'].includes(k))) return false;
      return Object.entries(model.priors).every(([key, p]) => validPrior(p, { key, kAnon, regions }));
    },
  };
}

/** A prior holds only its allowed keys, bounded numbers and aggregates over at least K_ANON. */
function validPrior(p, { key, kAnon, regions }) {
  if (!p || typeof p !== 'object') return false;
  const allowed = ['v', 'cohort', 'level', 'restaurants', 'groups', 'through', 'dow', 'season', 'hours', 'simulated'];
  if (Object.keys(p).some((k) => !allowed.includes(k))) return false;
  if (p.v !== PRIOR_VERSION || p.cohort !== key || !parseCohort(key, { regions }) || !LEVELS.includes(p.level)) return false;
  if (!Number.isInteger(p.restaurants) || !Number.isInteger(p.groups) || p.restaurants < Math.max(3, kAnon.restaurants) || p.groups < Math.max(3, kAnon.groups)) return false;
  if (!(p.through == null || (typeof p.through === 'string' && MONTH_RE.test(p.through)))) return false;
  if (!isIndexRow(p.dow, 7)) return false;
  if (p.season !== null && !isIndexRow(p.season, 12)) return false;
  if (p.hours !== null && !(Array.isArray(p.hours) && p.hours.length === 7 && p.hours.every(isShareRow))) return false;
  if ('simulated' in p && p.simulated !== true) return false;
  return true;
}

export const PRIOR_TRAINER = priorTrainer();
