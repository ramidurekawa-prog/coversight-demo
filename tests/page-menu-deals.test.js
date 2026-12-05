import { describe, expect, it } from 'vitest';

import { deriveRoom } from '../lib/data/model.js';
import { menuView } from '../lib/data/page/menu.js';
import { COST_RISE, costTrend, dealChecks, dealEconomics, dealPicks, supplierMoves } from '../lib/data/page/menu-deals.js';
import { SEED } from '../lib/data/seed.js';

const rooms = Object.keys(SEED.rooms);

describe('Coversight deal picks come from what the room buys and sells', () => {
  it.each(rooms)('%s: every pick is the builder\'s own math on the same draft', (id) => {
    const d = deriveRoom(SEED, id);
    const v = menuView(d);
    const { picks, avoid } = dealPicks(d, v.lab);
    if (process.env.PEEK) console.log(id, JSON.stringify(picks.map((p) => [p.econ.title, p.value, p.why, p.signals.map((s) => s.text)]), null, 1), avoid);
    expect(picks.length).toBeGreaterThan(0);
    expect(picks.length).toBeLessThanOrEqual(4);
    for (const p of picks) {
      const e = dealEconomics(d, v.lab, p.draft);
      expect(e.title).toBe(p.econ.title);
      expect(e.freeCost).toBe(p.econ.freeCost);
      if (p.kind === 'bundle') {
        expect(p.value).toBeCloseTo(e.kept);
        expect(p.value).toBeGreaterThan(0);
        expect(p.claim).toBe('mod');
      } else {
        expect(p.value).toBeNull(); // nothing claimed for a deal the room hasn't counted yet
      }
    }
  });

  it.each(rooms)('%s: never gives away a plate whose supplier costs are climbing', (id) => {
    const d = deriveRoom(SEED, id);
    const v = menuView(d);
    const moves = supplierMoves(d);
    const { picks, avoid } = dealPicks(d, v.lab);
    for (const p of picks) {
      const t = costTrend(moves[p.dish.key]);
      expect(t?.dir).not.toBe('up');
    }
    for (const a of avoid) expect(a.pct).toBeGreaterThanOrEqual(COST_RISE);
    // The sample's salmon rose ~20% at Bay Fish Co.: it is kept out of deals.
    expect(avoid.some((a) => a.key === 'salmon')).toBe(true);
  });

  it.each(rooms)('%s: the Plate Map call and target are the Price Lab moves', (id) => {
    const d = deriveRoom(SEED, id);
    const v = menuView(d);
    const open = v.ready.filter((m) => m.kind === 'price' && !m.done);
    expect(v.calls.map((c) => c.key).sort()).toEqual(open.map((m) => m.item).sort());
    for (const c of v.calls) expect(c.price).toBe(open.find((m) => m.item === c.key).to);
    if (v.calls.length) expect(v.target.cm).toBeGreaterThan(v.cmWeighted);
  });
});

describe('price road', () => {
  it.each(rooms)('%s: adds up the same changes as the headline', (id) => {
    const v = menuView(deriveRoom(SEED, id), { tasks: [], windows: null, fence: 8, keepOrders: 0.9 });
    const r = v.road;
    expect(r.round).toBeCloseTo(v.openSum, 6);
    expect(r.call).toBeCloseTo(v.doneSum + v.openSum, 6);
    expect(r.waiting).toBeCloseTo(v.waitingSum, 6);
    const ready = v.all.filter((m) => m.ready && !m.done).reduce((t, m) => t + m.value, 0);
    expect(r.target - r.done).toBeCloseTo(ready, 6);
    expect(r.now).toBe(v.bankedWeek);
  });
});

describe('first screen and deal checks', () => {
  it.each(rooms)('%s: the dishes add up to the contribution figure', (id) => {
    const d = deriveRoom(SEED, id);
    const v = menuView(d, { tasks: [], windows: null, fence: 8, keepOrders: 0.9 });
    expect(v.contribution.week).toBeCloseTo(v.list.reduce((t, m) => t + m.cm * m.units, 0), 6);
    expect(v.contribution.plates).toBe(v.list.reduce((t, m) => t + m.units, 0));
  });
  it.each(rooms)('%s: every pick says when it breaks even and what to count first', (id) => {
    const d = deriveRoom(SEED, id);
    const v = menuView(d, { tasks: [], windows: null, fence: 8, keepOrders: 0.9 });
    for (const p of dealPicks(d, v.lab).picks) {
      const ck = dealChecks(d, p.econ);
      expect(ck.measure).toBeTruthy();
      if (p.kind === 'bundle') expect(ck.breakEven).toMatch(/plates? a week at full price/);
    }
  });
});
