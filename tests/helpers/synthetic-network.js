/**
 * SIMULATED. A made-up network of restaurants for tests only
 * (docs/NETWORK_LAYER.md section 6.3).
 *
 * Nothing here is a real restaurant, a real group or an industry figure. The
 * weekday and hour shapes below are invented so a test can tell a model that
 * learns a cohort's shape from one that does not; they are not how any real
 * kind of place trades. Every row carries `simulated: true`, and anything
 * built from it must carry it too and be shown as Simulated or refused.
 *
 * Deterministic: seeded with mulberry32, never Math.random, no clock.
 * Never imported by app code (lib/, server/, app/, components/); the wiring
 * test greps for it.
 *
 * Constants owned by other modules (PATTERN_VERSION, REGIONS) are taken as
 * options with the defaults the contract names in section 1, not imported.
 */
import { CONSULTANTS } from '../../lib/ai/casebook.js';
import { MOVE_KINDS, PRIVATE_LEVERS } from '../../lib/ai/record.js';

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

const SCALE = 1000;
const round3 = (x) => Math.round(x * SCALE) / SCALE;
const round4 = (x) => Math.round(x * 1e4) / 1e4;

/** Shares rounded to 3 places that sum to exactly 1 (largest remainder). */
function shares(values) {
  const total = values.reduce((s, v) => s + Math.max(0, v), 0);
  if (!(total > 0)) return values.map(() => 0);
  const raw = values.map((v) => (Math.max(0, v) / total) * SCALE);
  const base = raw.map(Math.floor);
  let left = SCALE - base.reduce((s, v) => s + v, 0);
  const order = raw.map((v, i) => [v - base[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (left <= 0) break; base[i] += 1; left -= 1; }
  return base.map((v) => v / SCALE);
}
/** Indexes of the mean (mean 1), clamped to [0, 5], 3 places. */
function indexes(values) {
  const m = values.reduce((s, v) => s + v, 0) / values.length;
  return values.map((v) => round3(Math.min(5, Math.max(0, v / m))));
}

/* Invented shapes (Simulated, not industry figures). Index 0 = Sunday. */
const DOW_SHAPE = {
  full_service: [1.2, 0.6, 0.7, 0.8, 1.0, 1.4, 1.5],
  bar: [0.7, 0.4, 0.5, 0.7, 1.1, 1.8, 1.9],
  cafe: [1.3, 1.0, 0.9, 0.9, 0.9, 1.0, 1.3],
  quick_service: [0.8, 1.1, 1.1, 1.0, 1.0, 1.1, 0.9],
  pizza: [1.1, 0.8, 0.8, 0.9, 1.0, 1.3, 1.3],
};
/** Busy hours per format: [from, to, weight] bumps over the local day. */
const HOUR_SHAPE = {
  full_service: [[11, 14, 2], [17, 21, 4]],
  bar: [[16, 19, 1], [20, 24, 4]],
  cafe: [[7, 11, 4], [12, 15, 1]],
  quick_service: [[11, 14, 4], [17, 20, 2]],
  pizza: [[11, 14, 2], [17, 22, 3]],
};
const DAYPART_SHAPE = {
  full_service: [0.05, 0.3, 0.6, 0.05],
  bar: [0, 0.1, 0.5, 0.4],
  cafe: [0.6, 0.35, 0.05, 0],
  quick_service: [0.1, 0.5, 0.4, 0],
  pizza: [0.02, 0.38, 0.5, 0.1],
};
const DAYPARTS = ['morning', 'lunch', 'dinner', 'late'];
const STATE_OF = { west: 'CA', midwest: 'IL', south: 'TX', northeast: 'NY', unknown: null };
const SIZES = ['s1', 's2', 's3', 's4'];
const COVERS = ['250-499', '500-999', '1000-1999', '2000-3999'];
const MONTHS = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10'];
const LEVERS = CONSULTANTS.map((c) => c.lever).filter((l) => !PRIVATE_LEVERS.includes(l));
const KINDS = MOVE_KINDS.filter((k) => k !== 'price');
const ENDINGS = ['verified', 'limited', 'directional', 'inconclusive', 'open'];

const pick = (rand, list) => list[Math.floor(rand() * list.length) % list.length];
const flat = (n, fill) => Array.from({ length: n }, fill);

function hoursRow(rand, format, signal) {
  if (signal === 'none') return shares(flat(24, (_, h) => (h >= 7 && h < 23 ? rand() : 0)));
  const bumps = HOUR_SHAPE[format] || HOUR_SHAPE.full_service;
  return shares(flat(24, (_, h) => {
    const w = bumps.reduce((s, [a, b, k]) => s + (h >= a && h < b ? k : 0), 0);
    return w > 0 ? w * (0.9 + 0.2 * rand()) : 0;
  }));
}

/**
 * A seeded, Simulated network.
 * @param {{ seed: number, restaurants?: number, groups?: number, formats?: string[], signal?: 'cohort'|'none',
 *           regions?: string[], patternVersion?: string, recordsPer?: [number, number] }} opts
 */
export function syntheticNetwork({
  seed, restaurants = 40, groups = 10, formats = ['full_service', 'bar', 'cafe'], signal = 'cohort',
  regions = ['west', 'midwest', 'south', 'northeast'], patternVersion = 'pattern-1', recordsPer = [8, 16],
} = /** @type {any} */ ({})) {
  const rand = mulberry32(Number(seed) || 0);
  // The tested rate for each lever x format, drawn once from its own stream.
  const rateRand = mulberry32(((Number(seed) || 0) ^ 0x9e3779b9) >>> 0);
  const rate = {};
  for (const l of LEVERS) for (const f of formats) rate[`${l}|${f}`] = signal === 'cohort' ? 0.1 + 0.8 * rateRand() : 0.5;
  const groupRegion = flat(groups, () => pick(rand, regions));
  // Opaque ids shaped like the real ones (random, so the group hash spreads them); still marked sim-.
  const hex = () => Math.floor(rand() * 2 ** 32).toString(16).padStart(8, '0');
  const groupIds = flat(groups, (_, gi) => `sim-g${gi}-${hex()}${hex()}`);

  const patterns = [];
  const records = [];
  for (let i = 0; i < restaurants; i++) {
    const gi = i % groups;
    const group = groupIds[gi];
    const location = `${group}:sim-r${i}-${hex()}`;
    const format = formats[Math.floor(i / groups) % formats.length];
    const region = groupRegion[gi];
    const size = pick(rand, SIZES);
    const cohort = { format, region, size, key: `${format}|${region}|${size}` };
    const base = DOW_SHAPE[format] || DOW_SHAPE.full_service;
    const dowRaw = signal === 'cohort' ? base.map((v) => v * (0.95 + 0.1 * rand())) : flat(7, () => 0.7 + 0.6 * rand());
    const dp = signal === 'cohort' ? (DAYPART_SHAPE[format] || DAYPART_SHAPE.full_service).map((v) => v * (0.9 + 0.2 * rand())) : flat(4, () => rand());
    const daypart = Object.fromEntries(DAYPARTS.map((k, j) => [k, shares(dp)[j]]));
    const dps = shares(dp.map((v) => v * (0.9 + 0.2 * rand())));
    const pattern = {
      v: patternVersion,
      cohort,
      month: pick(rand, MONTHS),
      weeks: '27-52',
      covers: pick(rand, COVERS),
      dow: indexes(dowRaw),
      dowSales: indexes(dowRaw.map((v) => v * (0.95 + 0.1 * rand()))),
      season: null,
      daypart,
      daypartSales: Object.fromEntries(DAYPARTS.map((k, j) => [k, dps[j]])),
      hours: flat(7, () => hoursRow(rand, format, signal)),
      mix: null,
      labor: null,
      compsVoids: null,
      gaps: ['season', 'mix', 'labor', 'compsVoids'],
    };
    patterns.push({ group, location, pattern, simulated: true });

    const situation = { industry: 'restaurant', format, size, state: STATE_OF[region] ?? null };
    const n = recordsPer[0] + Math.floor(rand() * (recordsPer[1] - recordsPer[0] + 1));
    const recs = flat(n, () => {
      const lever = pick(rand, LEVERS);
      const kind = pick(rand, KINDS);
      const month = pick(rand, MONTHS);
      const tested = rand() < (rate[`${lever}|${format}`] ?? 0.5);
      if (!tested) return { v: 'record-1', lever, kind, situation: { ...situation }, month, done: 'set_aside', ending: null, est: null, measured: null, design: null, heldWeeks: 0, exec: 'unknown' };
      const ending = pick(rand, ENDINGS);
      const est = round4(0.002 + 0.02 * rand());
      const read = ending !== 'open' && ending !== 'inconclusive';
      const point = round4(est * (0.5 + rand()));
      return {
        v: 'record-1', lever, kind, situation: { ...situation }, month, done: 'tested', ending,
        est, measured: read ? { point, lo: round4(point * 0.6), hi: round4(point * 1.4) } : null,
        design: read ? pick(rand, ['matched', 'before_after']) : null,
        heldWeeks: read ? Math.floor(rand() * 14) : 0, exec: 'unknown',
      };
    });
    records.push({ group, location, situation, records: recs, simulated: true });
  }
  return { simulated: /** @type {true} */ (true), patterns, records };
}
