import { describe, expect, it } from 'vitest';

import { casebook, casesFrom } from '../lib/ai/casebook.js';
import { EFFECTS_VERSION, EFFECT_MIN, EFFECT_SHRINK, Z80, effectFact, effectFor, effectRecords, effectSizes } from '../lib/ai/effects.js';
import { K_ANON } from '../lib/ai/patterns.js';
import { decisionRecords } from '../lib/ai/record.js';
import { numbersOk } from '../lib/ai/sous.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';
import { realisticNetwork } from './helpers/realistic-network.js';

const oak = deriveRoom(SEED, 'oakland');
const rec = (point, over = {}) => ({ v: 'record-1', lever: 'Labour', kind: 'cut', situation: { format: 'full_service' }, ending: 'verified', measured: { point }, exec: 'unknown', ...over });
const own3 = () => [rec(0.01), rec(0.012), rec(0.008)];
const cutMove = { id: 'm', topic: 'labor', title: 'Trim one server from Tuesday lunch' };
/** `n` restaurants across `g` groups, each with one labor cut. */
const poolOf = (n, g, over = {}) => Array.from({ length: n }, (_, i) => ({ group: `g${i % g}`, location: `g${i % g}:r${i}`, records: [rec(0.02, { situation: { format: 'bar' } })], ...over }));

describe('effect sizes', () => {
  it('has the agreed constants', () => {
    expect(EFFECTS_VERSION).toBe('effects-1');
    expect(EFFECT_MIN).toBe(3);
    expect(EFFECT_SHRINK).toBe(5);
    expect(Z80).toBe(1.2816);
  });

  it('pulls a small cell toward its parent, and the lever toward zero, with lo < mean < hi', () => {
    const { cells } = effectSizes({ own: own3() });
    const lever = cells.Labour, kind = cells['Labour:cut'], fmt = cells['Labour:cut:full_service'];
    expect(lever).toMatchObject({ level: 'lever', n: 3, raw: 0.01, pooled: false });
    expect(lever.mean).toBe(Math.round(((3 * 0.01) / (3 + EFFECT_SHRINK)) * 1e4) / 1e4);
    expect(kind.mean).toBeGreaterThan(lever.mean);
    expect(kind.mean).toBeLessThan(kind.raw);
    expect(fmt.mean).toBeGreaterThan(kind.mean);
    expect(fmt.mean).toBeLessThan(fmt.raw);
    for (const c of [lever, kind, fmt]) {
      expect(c.lo).toBeLessThan(c.mean);
      expect(c.mean).toBeLessThan(c.hi);
    }
    // The range widens down the levels: each adds its parent's uncertainty.
    expect(fmt.hi - fmt.lo).toBeGreaterThan(lever.hi - lever.lo);
  });

  it('drops changes the data says were not made, open tests and unmeasured results', () => {
    const { cells } = effectSizes({ own: [...own3(), rec(0.5, { exec: 'not_seen' }), rec(0.5, { ending: 'open' }), rec(0.5, { ending: 'directional' }), rec(null), rec(0.5, { measured: null })] });
    expect(cells.Labour.n).toBe(3);
    expect(cells.Labour.raw).toBe(0.01);
  });

  it('counts a broken guardrail with its measured point, and takes a per-record weight', () => {
    const { cells } = effectSizes({ own: [rec(0.01), rec(-0.01, { ending: 'reversed' })] });
    expect(cells.Labour.raw).toBe(0);
    const w = effectSizes({ own: [rec(0.01, { w: 3 }), rec(-0.01)] }).cells;
    expect(w.Labour.raw).toBe(0.005);
  });

  it('refuses a pooled cell below K_ANON restaurants and groups', () => {
    expect(K_ANON).toEqual({ restaurants: 5, groups: 3 });
    const few = effectSizes({ pool: poolOf(K_ANON.restaurants - 1, 3) }).cells;
    expect(few).toEqual({});
    const twoGroups = effectSizes({ pool: poolOf(6, 2) }).cells;
    expect(twoGroups).toEqual({});
    const ok = effectSizes({ pool: poolOf(5, 3) }).cells;
    expect(ok.Labour).toMatchObject({ n: 5, pooled: true, restaurants: 5, groups: 3, own: 0 });
  });

  it('ignores Simulated rows, the viewer\'s own group and price-setting levers', () => {
    expect(effectSizes({ pool: poolOf(6, 3, { simulated: true }) }).cells).toEqual({});
    expect(effectSizes({ pool: poolOf(6, 3), viewerGroup: 'g0' }).cells).toEqual({});
    const menu = poolOf(6, 3).map((p) => ({ ...p, records: [rec(0.05, { lever: 'Menu', kind: 'price' })] }));
    expect(effectSizes({ pool: menu }).cells).toEqual({});
    // A room's own price results still count for the room itself.
    expect(effectSizes({ own: [rec(0.02, { lever: 'Menu', kind: 'price' })] }).cells.Menu.n).toBe(1);
  });

  it('measures nothing on the Simulated realistic network (every pooled row there is Simulated)', () => {
    const net = realisticNetwork({});
    expect(net.records.every((p) => p.simulated === true)).toBe(true);
    expect(effectSizes({ pool: net.records }).cells).toEqual({});
  });
});

describe('a move\'s size', () => {
  it('uses the most specific cell with enough results, as a Modeled share with dollars for own-only cells', () => {
    const sizes = effectSizes({ own: own3() });
    const e = effectFor(cutMove, oak, sizes);
    expect(e).toMatchObject({ level: 'lever:kind:format', key: 'Labour:cut:full_service', n: 3, claim: 'mod', pooled: false });
    expect(e.share).toBe(sizes.cells['Labour:cut:full_service'].mean);
    expect(e.dollars).toEqual({ week: Math.round(e.share * oak.week.net), lo: Math.round(e.lo * oak.week.net), hi: Math.round(e.hi * oak.week.net), claim: 'mod' });
  });

  it('falls back up the levels, and gives nothing below the floor', () => {
    expect(effectFor(cutMove, oak, effectSizes({ own: own3().slice(0, 2) }))).toBeNull();
    const add = { id: 'a', topic: 'labor', title: 'Add a host on Friday' };
    const mixed = effectSizes({ own: [...own3().slice(0, 2), rec(0.01, { kind: 'add' })] });
    expect(effectFor(add, oak, mixed)).toMatchObject({ level: 'lever', n: 3 });
    expect(effectFor({ id: 'x', topic: 'today', title: 'Trim' }, oak, mixed)).toBeNull();
  });

  it('never turns a pooled cell into dollars', () => {
    const bar = { ...oak, profile: { ...oak.profile, format: 'bar' } };
    const e = effectFor(cutMove, bar, effectSizes({ pool: poolOf(5, 3) }));
    expect(e).toMatchObject({ pooled: true, claim: 'mod', level: 'lever:kind:format' });
    expect(e.dollars).toBeUndefined();
  });
});

describe('what Sous says', () => {
  it('says nothing below the floor', () => {
    expect(effectFact({ cells: {} }, oak)).toBeNull();
    expect(effectFact(effectSizes({ own: own3().slice(0, 2) }), oak)).toBeNull();
  });

  it('says the size as a Modeled share, never savings for this room from elsewhere', () => {
    const f = effectFact(effectSizes({ own: own3() }), oak);
    expect(f).toMatchObject({ id: 'learn:effects', topic: 'track', go: 'consultants', claim: 'mod' });
    expect(f.say).toMatch(/^Labor cuts at full-service restaurants moved about/);
    expect(f.text).toMatch(/Results from elsewhere are never this room's dollars/);
    expect(f.todo).toBeTruthy();
    expect(numbersOk(f.say, f.text)).toBe(true);
    expect(f.text).not.toMatch(/—/);
  });
});

describe('the sample', () => {
  it('learns nothing on the sample rooms', () => {
    for (const id of Object.keys(SEED.rooms)) {
      const d = deriveRoom(SEED, id);
      const book = casebook(d, { windows: [] });
      expect(casesFrom(d, { windows: [] })).toEqual([]);
      const own = effectRecords(d, book, { asOf: '2026-12-01' });
      expect(own).toEqual([]);
      const sizes = effectSizes({ own });
      expect(sizes.cells).toEqual({});
      expect(effectFor(cutMove, d, sizes)).toBeNull();
      expect(effectFact(sizes, d)).toBeNull();
    }
  });

  it('builds the same records as decisionRecords when nothing overlapped', () => {
    const windows = [{ id: 'w1', roomId: 'oakland', lever: 'labor', title: 'Trim one server', status: 'verified', estCents: 40000, pointCents: 40000, lowCents: 20000, startedAt: '2026-06-01T00:00:00Z', closedAt: '2026-06-28T00:00:00Z' }];
    const book = casebook(oak, { windows, today: '2026-12-01' });
    expect(effectRecords(oak, book, { asOf: '2026-12-01' })).toEqual(decisionRecords(oak, book));
    const two = [...windows, { ...windows[0], id: 'w2', startedAt: '2026-06-10T00:00:00Z', closedAt: '2026-07-05T00:00:00Z' }];
    const book2 = casebook(oak, { windows: two, today: '2026-12-01' });
    const credited = effectRecords(oak, book2, { asOf: '2026-12-01' });
    // Jun 10-28 shared (19 of w1's 28 days), equal estimates: w1 keeps 9 + 19 / 2 of 28.
    expect(credited[0].measured.point).toBeCloseTo(decisionRecords(oak, book2)[0].measured.point * (18.5 / 28), 4);
  });
});
