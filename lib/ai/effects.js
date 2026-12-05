/**
 * How big each lever is. From results that were measured and held up (or
 * broke a guardrail, which counts too), learn how much a kind of change moved
 * weekly sales, per kind of place, with its spread.
 *
 * Cells come at three levels: the lever ("Labour"), the lever and kind of
 * move ("Labour:cut"), and that kind of move at one kind of place
 * ("Labour:cut:full_service"). Each child is pulled toward its parent in
 * proportion to how little it has seen (EFFECT_SHRINK results' worth), and the
 * lever toward zero, so three results never speak louder than they should.
 * The 80% range adds the parent's own uncertainty to the cell's.
 *
 * What counts: the room's own decision records (built from a real group's
 * test windows only, with overlapping tests' credit already split,
 * lib/ai/overlap.js), plus, once the network is on, shared records from other
 * groups (server/network-layer.ts pooling()). A pooled record is used only in
 * a cell that holds K_ANON restaurants and groups from the pool; never a
 * Simulated row, never the viewer's own group, never a price-setting lever,
 * and never a change the data says was not made.
 *
 * Everything is a share of weekly sales and Modeled. A cell that uses pooled
 * records never becomes dollars: results elsewhere are never this room's
 * dollars. Pure, no clock.
 */
import { CONSULTANTS } from './casebook.js';
import { creditedCases } from './overlap.js';
import { K_ANON } from './patterns.js';
import { FORMATS, PRIVATE_LEVERS, decisionRecords, formatOf, moveKind, notMade } from './record.js';
import { signalName } from './signals.js';

export const EFFECTS_VERSION = 'effects-1';
/** Results a cell needs before it is used. */
export const EFFECT_MIN = 3;
/** How many results' worth each cell is pulled toward its parent. */
export const EFFECT_SHRINK = 5;
/** The z for an 80% range. */
export const Z80 = 1.2816;

/** Endings that count: held up (with or without a caveat) or broke a guardrail. */
const COUNTED = new Set(['verified', 'limited', 'reversed']);
const LEVER_OF = Object.fromEntries(CONSULTANTS.map((c) => [c.topic, c.lever]));
const TOPIC_OF = Object.fromEntries(CONSULTANTS.map((c) => [c.lever, c.topic]));
const r4 = (n) => Math.round(n * 1e4) / 1e4;
const OWN = '\u0000own';

/** One usable result row, or null. */
function rowOf(r, { group, location, situation } = {}) {
  if (!r || !COUNTED.has(r.ending) || notMade(r)) return null;
  const x = r.measured?.point;
  if (!Number.isFinite(x) || !r.lever) return null;
  const w = Number.isFinite(r.w) && r.w > 0 ? r.w : 1;
  const kind = typeof r.kind === 'string' && r.kind ? r.kind : 'other';
  const format = r.situation?.format || situation?.format || 'full_service';
  return { lever: r.lever, kind, format, x, w, group, location };
}

function stats(rows) {
  const W = rows.reduce((s, r) => s + r.w, 0);
  const mean = rows.reduce((s, r) => s + r.w * r.x, 0) / W;
  let sd;
  if (rows.length > 1) {
    const v = rows.reduce((s, r) => s + r.w * (r.x - mean) ** 2, 0) / W;
    sd = Math.sqrt(v * (rows.length / (rows.length - 1)));
  } else {
    // One result says nothing about spread: take its own size as the spread.
    sd = Math.abs(mean);
  }
  return { W, mean, sd };
}

/**
 * Effect sizes per cell.
 * @param {{ own?: any[], pool?: any[], viewerGroup?: string|null, kAnon?: { restaurants: number, groups: number } }} [input]
 *   `own` the room's (or group's) own decision records; `pool` PoolRecords[] ({ group, location, situation?, records, simulated? })
 * @returns {{ version: string, cells: Record<string, { level: 'lever:kind:format'|'lever:kind'|'lever', lever: string, kind: string|null, format: string|null, n: number, own: number, pooled: boolean, restaurants: number, groups: number, raw: number, mean: number, sd: number, lo: number, hi: number, shrunk: boolean }> }}
 */
export function effectSizes({ own = [], pool = [], viewerGroup = null, kAnon = K_ANON } = {}) {
  const mine = (Array.isArray(own) ? own : []).map((r) => rowOf(r, { group: OWN, location: OWN })).filter(Boolean);
  const theirs = [];
  for (const p of Array.isArray(pool) ? pool : []) {
    if (!p || p.simulated === true || typeof p.group !== 'string' || !p.group || typeof p.location !== 'string' || !p.location) continue;
    if (viewerGroup != null && p.group === viewerGroup) continue;
    for (const r of Array.isArray(p.records) ? p.records : []) {
      if (!r || r.simulated === true || PRIVATE_LEVERS.includes(r.lever)) continue;
      const row = rowOf(r, { group: p.group, location: p.location, situation: p.situation });
      if (row) theirs.push(row);
    }
  }
  if (!mine.length && !theirs.length) return { version: EFFECTS_VERSION, cells: {} };

  const keysOf = (r) => [
    ['lever', r.lever],
    ['lever:kind', `${r.lever}:${r.kind}`],
    ['lever:kind:format', `${r.lever}:${r.kind}:${r.format}`],
  ];
  const by = new Map();
  for (const [src, list] of [['own', mine], ['pool', theirs]]) {
    for (const r of list) {
      for (const [level, key] of keysOf(r)) {
        const c = by.get(key) ?? { level, key, lever: r.lever, kind: level === 'lever' ? null : r.kind, format: level === 'lever:kind:format' ? r.format : null, own: [], pool: [] };
        c[src].push(r);
        by.set(key, c);
      }
    }
  }

  const cells = {};
  const order = ['lever', 'lever:kind', 'lever:kind:format'];
  const parentKey = (c) => (c.level === 'lever:kind:format' ? `${c.lever}:${c.kind}` : c.level === 'lever:kind' ? c.lever : null);
  for (const level of order) {
    for (const c of [...by.values()].filter((x) => x.level === level).sort((a, b) => a.key.localeCompare(b.key))) {
      const poolRest = new Set(c.pool.map((r) => r.location)).size;
      const poolGroups = new Set(c.pool.map((r) => r.group)).size;
      const pooled = c.pool.length > 0 && poolRest >= kAnon.restaurants && poolGroups >= kAnon.groups;
      const rows = pooled ? [...c.own, ...c.pool] : c.own;
      if (!rows.length) continue;
      const s = stats(rows);
      const pk = parentKey(c);
      const parent = pk ? cells[pk] : null;
      const pMean = parent ? parent.mean : 0;
      const pVar = parent ? ((parent.hi - parent.mean) / Z80) ** 2 : 0;
      const mean = (s.W * s.mean + EFFECT_SHRINK * pMean) / (s.W + EFFECT_SHRINK);
      const half = Z80 * Math.sqrt(s.sd ** 2 / s.W + pVar);
      cells[c.key] = {
        level: c.level, lever: c.lever, kind: c.kind, format: c.format,
        n: rows.length, own: c.own.length, pooled,
        restaurants: (c.own.length ? 1 : 0) + (pooled ? poolRest : 0), groups: (c.own.length ? 1 : 0) + (pooled ? poolGroups : 0),
        raw: r4(s.mean), mean: r4(mean), sd: r4(s.sd), lo: r4(mean - half), hi: r4(mean + half), shrunk: true,
      };
    }
  }
  return { version: EFFECTS_VERSION, cells };
}

/**
 * The room's own records for learning effect sizes: decisionRecords() on a
 * casebook whose cases have their overlapping credit split. Learning only:
 * the casebook itself, billing and the verified record keep what was measured.
 * @param {any} d a derived room @param {any} book casebook() built from a real group's windows
 * @param {{ asOf?: string, tasks?: any[] }} [ctx]
 */
export function effectRecords(d, book, { asOf, tasks = [] } = {}) {
  if (!book?.cases?.length) return [];
  return decisionRecords(d, { ...book, cases: creditedCases(book.cases, asOf) }, { tasks });
}

/**
 * How big this move's kind of change has been, from the most specific cell
 * with EFFECT_MIN results: this kind of move at this kind of place, then this
 * kind of move, then the lever. A share of weekly sales, Modeled. Only a cell
 * built from this room's group alone also gives weekly dollars.
 * @param {any} move @param {any} d a derived room @param {ReturnType<typeof effectSizes>} sizes
 */
export function effectFor(move, d, sizes) {
  const cells = sizes?.cells;
  const lever = LEVER_OF[move?.topic];
  if (!cells || !lever) return null;
  const kind = move.moveKind || moveKind(move.title);
  const format = formatOf(d?.profile);
  for (const key of [`${lever}:${kind}:${format}`, `${lever}:${kind}`, lever]) {
    const c = cells[key];
    if (!c || c.n < EFFECT_MIN) continue;
    const out = { share: c.mean, lo: c.lo, hi: c.hi, n: c.n, level: c.level, key, pooled: c.pooled, claim: 'mod' };
    const net = Number.isFinite(d?.week?.net) && d.week.net > 0 ? d.week.net : null;
    if (!c.pooled && net) out.dollars = { week: Math.round(c.mean * net), lo: Math.round(c.lo * net), hi: Math.round(c.hi * net), claim: 'mod' };
    return out;
  }
  return null;
}

const pct = (share) => `${(Math.round(share * 1000) / 10).toFixed(1)}%`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * What the effect sizes say, as a record Sous answers from. Null until some
 * cell has EFFECT_MIN results.
 * @param {ReturnType<typeof effectSizes>} sizes @param {any} d a derived room
 */
export function effectFact(sizes, d) {
  const format = formatOf(d?.profile);
  const depth = { 'lever:kind:format': 0, 'lever:kind': 1, lever: 2 };
  // One line per lever and kind: the most specific cell with enough results, this room's kind of place first.
  const best = new Map();
  for (const c of Object.values(sizes?.cells || {})) {
    if (c.n < EFFECT_MIN || c.level === 'lever' || (c.format && c.format !== format)) continue;
    const k = `${c.lever}:${c.kind}`;
    const prev = best.get(k);
    if (!prev || depth[c.level] < depth[prev.level]) best.set(k, c);
  }
  const rows = [...best.values()].sort((a, b) => b.n - a.n || `${a.lever}:${a.kind}`.localeCompare(`${b.lever}:${b.kind}`));
  if (!rows.length) return null;
  const where = (c) => (c.format ? ` at ${FORMATS[c.format].toLowerCase()}s` : '');
  const line = (c) => `${cap(signalName(TOPIC_OF[c.lever] || c.lever, c.kind))}${where(c)} moved about ${pct(c.mean)} of weekly sales (80% range ${pct(c.lo)} to ${pct(c.hi)}, from ${c.n} results${c.pooled ? ', some from restaurants like yours in other groups' : ''}).`;
  const lead = rows[0];
  return {
    id: 'learn:effects', topic: 'track', label: 'How big each change is', go: 'consultants',
    text: `How much each kind of change has moved weekly sales, from results that were measured. ${rows.map(line).join(' ')} These are Modeled shares, not savings. Results from elsewhere are never this room's dollars: only a test here is.`,
    say: line(lead),
    todo: 'Test a change here before you count on its size.',
    claim: 'mod',
  };
}
