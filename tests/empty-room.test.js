// The numbers engine on a room with no data of its own (lib/data/empty.js).
// Nothing is borrowed from the sample, nothing is NaN, nothing is recommended,
// and a rate with nothing to divide by is null, never 0. The sample's own
// figures are pinned elsewhere (tests/figures.test.js) and must not move.
import { describe, expect, it } from 'vitest';

import { emptyRoom, isBlank } from '../lib/data/empty.js';
import { deriveGroup, deriveRoom, ratio } from '../lib/data/model.js';
import { buildSeed } from '../lib/data/seed.js';

const withBlank = () => {
  const ds = buildSeed();
  ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  ds.proof = ds.proof.filter((p) => p.loc !== 'oakland');
  return ds;
};
/** Every number anywhere in a derived room. */
function numbers(x, path = 'd', out = [], seen = new Set(), depth = 0) {
  if (depth > 8 || (x && typeof x === 'object' && seen.has(x))) return out;
  if (typeof x === 'number') out.push([path, x]);
  else if (Array.isArray(x)) { seen.add(x); x.forEach((y, i) => numbers(y, `${path}[${i}]`, out, seen, depth + 1)); }
  else if (x && typeof x === 'object') { seen.add(x); for (const [k, y] of Object.entries(x)) numbers(y, `${path}.${k}`, out, seen, depth + 1); }
  return out;
}

describe('a room with no data of its own', () => {
  it('derives without a crash and without a single NaN or Infinity', () => {
    const d = deriveRoom(withBlank(), 'oakland');
    expect(d.blank).toBe(true);
    expect(isBlank(d.room)).toBe(true);
    expect(numbers(d).filter(([, n]) => !Number.isFinite(n))).toEqual([]);
  });

  it('has no money and no rates: sums are 0, unknown costs and anything divided are null', () => {
    const d = deriveRoom(withBlank(), 'oakland');
    // Sales sum to 0; costs nobody entered are unknown (null), never 0.
    expect(d.week).toMatchObject({ gross: 0, net: 0, food: null, labour: null, earned: null, marginPerCover: null, foodRate: null, labourRate: null });
    expect(d.menu).toMatchObject({ menu: [], cmUnweighted: null, cmWeighted: null, units: 0 });
    expect(d.hist).toEqual({ rows: [], matchedMean: null, marginMove: null });
    expect(d.chan.deliveryShare).toBeNull();
    expect(d.banked.week).toBe(0);
    expect(d.claimable).toBe(0);
    expect(d.unexplained).toBeNull();
    expect(d.exposure).toBe(0);
  });

  it('recommends nothing and reports nothing: no findings, plan, queue, alarms or flagged items', () => {
    const d = deriveRoom(withBlank(), 'oakland');
    expect(d.candidates).toEqual([]);
    expect([...d.plan.chosen]).toEqual([]);
    expect(d.queue).toEqual([]);
    expect(d.alarms).toEqual([]);
    expect(d.usage.flagged).toEqual([]);
    expect(d.staff.signalCount).toBe(0);
    expect(d.salmonMove).toBeNull();
  });

  it('says every feed is off and every area needs data, instead of the sample’s statuses', () => {
    const d = deriveRoom(withBlank(), 'oakland');
    expect(d.feeds.every((f) => f.state === 'off')).toBe(true);
    expect(d.feedHealth).toMatchObject({ healthy: 0, stale: 0 });
    // Areas that are not built for anyone ('guests', 'facilities') keep their own fixed note.
    for (const a of d.areas.filter((x) => !['guests', 'facilities'].includes(x.id))) expect(a).toMatchObject({ stage: 'none', fig: 'No data yet', claim: 'none' });
    expect(d.areas.map((a) => `${a.fig} ${a.note}`).join(' ')).not.toMatch(/\$\d|banked|tonight|vendor rises/);
  });

  it('borrows nothing from the sample room it replaced', () => {
    const blank = deriveRoom(withBlank(), 'oakland');
    const sample = deriveRoom(buildSeed(), 'oakland');
    // The sample room has real money in it; none of those figures appear in the blank one.
    const big = new Set(numbers(sample.week).map(([, n]) => Math.round(n)).filter((n) => Math.abs(n) > 100));
    expect(numbers(blank.week).filter(([, n]) => big.has(Math.round(n)))).toEqual([]);
    expect(blank.tokens.room).toBe('Harbor');
  });

  it('sits in a group without breaking it or being ranked: its comparisons are null and read "No data"', () => {
    const ds = withBlank();
    const g = deriveGroup(ds);
    const i = g.rooms.findIndex((d) => d.id === 'oakland');
    for (const c of g.cmp) {
      expect(c.v[i], c.k).toBeNull();
      // 'Seats in use' keeps its own dash, which it also shows for a room whose tables are not read yet.
      expect(['No data', '\u2014'], c.k).toContain(c.f(c.v[i]));
      for (const [j, v] of c.v.entries()) if (j !== i && v != null) { expect(Number.isFinite(v), c.k).toBe(true); expect(c.f(v)).not.toBe('No data'); }
    }
    // Only the seats row may be empty for a room that has data.
    expect(g.cmp.filter((c) => c.v.some((v, j) => j !== i && v == null)).map((c) => c.k).filter((k) => k !== 'Seats in use, open hours')).toEqual([]);
    // The other rooms' totals are exactly what they are without the blank room.
    const others = deriveGroup(buildSeed()).rows.filter((r) => r.id !== 'oakland');
    expect(g.banked).toBeCloseTo(others.reduce((s, r) => s + r.banked, 0), 6);
    expect(g.earned).toBeCloseTo(others.reduce((s, r) => s + r.earned, 0), 6);
  });

  it('ratio: null when there is nothing to divide by, the plain quotient otherwise', () => {
    expect(ratio(5, 0)).toBeNull();
    expect(ratio(0, 0)).toBeNull();
    expect(ratio(5, null)).toBeNull();
    expect(ratio(6, 3)).toBe(2);
    expect(ratio(0, 4)).toBe(0);
  });
});
