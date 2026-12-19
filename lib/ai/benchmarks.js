/**
 * Benchmarks: where this room sits among restaurants like it, as a fifth.
 *
 * Contract: docs/NETWORK_LAYER.md section 3.2. Read from pooled patterns
 * (lib/ai/patterns.js) of other groups only.
 *  - Off until the pool holds NETWORK (lib/ai/casebook.js) and the cohort
 *    cell holds BENCH_MIN; then a metric shows only with BENCH_MIN values.
 *  - A row says which fifth the room is in, by rank. Never a cut point,
 *    median, min, max or any other restaurant's value.
 *  - Shares, never dollars, and never "you could save".
 *  - Off means no rows at all, not a partial.
 *  - Built from a simulated row: `simulated: true`, and every sentence says so.
 *  - Counts are shown coarse (`shownCount`): a lower bound in steps of 5, and
 *    nothing below the floor. An exact count would let a viewer tell, read
 *    to read, that one restaurant joined and which side of them it sits, or
 *    that one known group is the only one of its kind sharing.
 *  - The cohort moves in steps (`heldMembers`): restaurants of the room's kind that joined since the benchmark
 *    was last drawn count only once REFRESH_MIN of them have, so a band that moves never tells the viewer
 *    where one newcomer sits. One that left is taken out at once (a no always wins).
 *  - No single group carries a cell (`notDominated`): without its largest
 *    group the rest still meets K_ANON, so one owner's rooms can never fill a
 *    cell around one other restaurant.
 *
 * Pure.
 */
import { NETWORK } from './casebook.js';
import { K_ANON, cellOf, notDominated, shareablePattern } from './patterns.js';

/** Smallest cell a benchmark is shown from. */
export const BENCH_MIN = { restaurants: 10, groups: 3 };
export const BANDS = ['bottom fifth', 'second fifth', 'middle fifth', 'fourth fifth', 'top fifth'];

/** Shown counts move in steps of this many. */
export const COUNT_STEP = 5;

/**
 * A count as a viewer may see it: 0 below `floor`, else a lower bound in
 * steps of COUNT_STEP (never below the floor). "At least this many."
 * @param {number} n @param {number} floor
 */
export function shownCount(n, floor) {
  if (!(n >= floor)) return 0;
  return Math.max(floor, Math.floor(n / COUNT_STEP) * COUNT_STEP);
}
const shownHave = (c) => ({ restaurants: shownCount(c.restaurants, K_ANON.restaurants), groups: shownCount(c.groups, K_ANON.groups) });

/** Restaurants of the room's kind that must have joined before a benchmark is drawn again with them. */
export const REFRESH_MIN = 3;

/** A pooled row's member key (the server keeps only a hash of it). */
export const memberKey = (r) => `${r.group}|${r.location}`;

/**
 * Who a benchmark is drawn from: the members it was last drawn with that are still there, until REFRESH_MIN
 * new ones have joined, then everyone. `held` is null the first time. Keys may be hashed: compared as given.
 * @param {string[]} current @param {string[] | null} held @param {number} [min]
 * @returns {{ use: string[], refreshed: boolean, waiting: number }}
 */
export function heldMembers(current, held, min = REFRESH_MIN) {
  const now = [...new Set(current)].sort();
  if (!Array.isArray(held)) return { use: now, refreshed: true, waiting: 0 };
  const was = new Set(held);
  const joined = now.filter((k) => !was.has(k)).length;
  if (joined >= min) return { use: now, refreshed: true, waiting: 0 };
  return { use: now.filter((k) => was.has(k)), refreshed: false, waiting: joined };
}

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const round3 = (x) => Math.round(x * 1000) / 1000;

export const BENCH_METRICS = [
  { k: 'labor', label: 'Labor, share of sales', short: 'labor share', better: 'low', of: (p) => p.labor, topic: 'labor', go: 'labour' },
  { k: 'compsVoids', label: 'Comps and voids, share of sales', short: 'comps and voids share', better: 'low', of: (p) => p.compsVoids, topic: 'comps', go: 'controls' },
  { k: 'weekend', label: 'Covers on Friday and Saturday', short: 'Friday and Saturday share of covers', better: 'neutral', of: (p) => p.dow && (p.dow[5] + p.dow[6]) / 7, topic: 'track', go: 'how' },
  { k: 'dinner', label: 'Dinner share of covers', short: 'dinner share of covers', better: 'neutral', of: (p) => p.daypart?.dinner, topic: 'track', go: 'how' },
  { k: 'drink', label: 'Drinks, share of sales', short: 'drinks share of sales', better: 'neutral', of: (p) => p.mix?.drink, topic: 'track', go: 'how' },
];

const valueOf = (m, p) => {
  const v = p ? m.of(p) : null;
  return fin(v) ? round3(v) : null;
};
const counts = (rows) => ({ restaurants: new Set(rows.map((r) => r.location)).size, groups: new Set(rows.map((r) => r.group)).size });

/** The room's fifth among the cohort's values, by rank (ties count half). */
function bandOf(own, values) {
  const below = values.filter((v) => v < own).length;
  const equal = values.filter((v) => v === own).length;
  const pos = (below + equal / 2) / values.length;
  return Math.min(4, Math.max(0, Math.floor(pos * 5)));
}

/**
 * The room's benchmarks against restaurants like it in other groups.
 * @param {any[]} pool PoolPattern[]
 * @param {any} own this room's PatternRecord
 * @param {{ group?: string, members?: string[] | null, key?: (r: any) => string }} [opts] the viewer's group, left out of everything; `members`, the keys (by `key`) of its kind it is drawn from
 */
export function benchmark(pool, own, { group, members = null, key = memberKey } = {}) {
  const need = { pool: { ...NETWORK }, cell: { ...BENCH_MIN } };
  const ok = (pool || []).filter((r) => r && typeof r.group === 'string' && r.group && typeof r.location === 'string' && r.location && (group == null || r.group !== group) && shareablePattern(r.pattern).ok);
  // Only the members it is drawn from (heldMembers), among restaurants of the room's kind; the pool-wide floor still counts everyone.
  const kind = shareablePattern(own).pattern?.cohort?.format;
  const use = members ? new Set(members) : null;
  const others = use ? ok.filter((r) => shareablePattern(r.pattern).pattern?.cohort?.format !== kind || use.has(key(r))) : ok;
  const simulated = others.some((r) => r.simulated === true);
  const off = (have, level, why) => ({ on: false, need, have, level, simulated, rows: [], why: simulated ? `Simulated. ${why}` : why });
  const mine = shareablePattern(own);
  if (!mine.ok) return off({ restaurants: 0, groups: 0 }, null, 'Your restaurant needs a few weeks of history before it can be compared.');
  const size = counts(ok);
  const cell = cellOf(others, mine.pattern.cohort, { group, min: BENCH_MIN, robust: true });
  // Never the exact count: below the floor it would name who joined.
  const have = shownHave(cell);
  if (size.restaurants < NETWORK.locations || size.groups < NETWORK.groups) {
    return off(have, null, `Not yet: this needs ${NETWORK.locations} restaurants from ${NETWORK.groups} groups sharing. Fewer than that share so far.`);
  }
  if (!cell.level) {
    return off(have, null, `Not enough restaurants like yours yet: this needs ${BENCH_MIN.restaurants} from ${BENCH_MIN.groups} groups, with no one group making up most of them. Fewer than that share so far.`);
  }
  const sim = simulated || cell.rows.some((r) => r.simulated === true);
  const rows = BENCH_METRICS.map((m) => {
    const withValue = cell.rows.filter((r) => valueOf(m, r.pattern) != null);
    const values = withValue.map((r) => valueOf(m, r.pattern));
    const ownV = valueOf(m, mine.pattern);
    const enough = notDominated(withValue, BENCH_MIN);
    const band = enough && ownV != null ? bandOf(ownV, values) : null;
    const row = {
      k: m.k, label: m.label, better: m.better, own: ownV, band, bandLabel: band == null ? null : BANDS[band],
      cohortN: enough ? shownCount(values.length, BENCH_MIN.restaurants) : 0, claim: 'Observed', say: '', simulated: sim,
    };
    row.say = benchmarkSay(row);
    delete row.simulated;
    return row;
  });
  return { on: true, need, have, level: cell.level, simulated: sim, rows, why: '' };
}

/**
 * The member keys a benchmark for `own` would be drawn from now: other groups' restaurants of its kind.
 * @param {any[]} pool @param {any} own @param {{ group?: string, key?: (r: any) => string }} [opts]
 */
export function membersOf(pool, own, { group, key = memberKey } = {}) {
  const kind = shareablePattern(own).pattern?.cohort?.format;
  if (!kind) return [];
  return (pool || []).filter((r) => r && r.group && r.location && (group == null || r.group !== group) && shareablePattern(r.pattern).pattern?.cohort?.format === kind).map(key);
}

/** The sentence a consultant may say about one row. Never dollars, never a saving. */
export function benchmarkSay(row) {
  if (!row) return '';
  const m = BENCH_METRICS.find((x) => x.k === row.k);
  const what = m?.short || String(row.label || '').toLowerCase();
  const sim = row.simulated ? 'Simulated, not real restaurants. ' : '';
  if (row.own == null) return `${sim}We do not have your ${what} yet, so it cannot be compared.`;
  if (row.band == null) return `${sim}Not enough restaurants like yours report their ${what} yet to compare.`;
  return `${sim}Among ${row.cohortN} or more restaurants like yours, your ${what} is in the ${row.bandLabel}.`;
}

/** One fact per row with a band. Nothing when the benchmark is off. */
export function benchmarkFacts(b) {
  if (!b?.on) return [];
  return (b.rows || []).filter((r) => r.band != null).map((r) => {
    const m = BENCH_METRICS.find((x) => x.k === r.k);
    const say = benchmarkSay({ ...r, simulated: b.simulated });
    const high = m.better === 'low' && r.band >= 3;
    return {
      id: `bench:${r.k}`, topic: m.topic, label: m.label, go: m.go,
      text: `${say} This compares shares of sales or covers, not dollars. It says where you sit, not what you would save.`,
      say,
      todo: high ? `Open ${m.go === 'labour' ? 'Labor' : 'Controls'} to see what drives it.` : '',
      claim: 'Observed',
    };
  });
}
