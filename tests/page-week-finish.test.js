// This week, finished (finish-week, 2026-12-08): the headline never says green over a red number, a cost that rose
// only with sales reads as fine, a new restaurant's plan picks something, the plan holds a price move past the
// room's own limit, and Sous's strip line is short. Sim-user findings #3, #20, #21 and the agent file's gaps.
import { describe, expect, it } from 'vitest';

import { SEED } from '../lib/data/seed.js';
import { deriveRoom } from '../lib/data/model.js';
import { emptyRoom } from '../lib/data/empty.js';
import { miseLine } from '../lib/ai/mise.js';
import { DEFAULT_PRICE_FENCE, blockedReason, weekAnswer, weekView, withFence } from '../lib/data/page/week.js';
import { OWN_SETS, ownRoom, toastSummary } from './helpers/own-rooms.js';

const NOW = new Date('2026-10-27T12:00:00Z');
const view = (id, opts = {}) => weekView(deriveRoom(SEED, id), { matchedWeeks: SEED.matchedWeeks, now: NOW, ...opts });
const redLines = (v) => (v.score || []).filter((f) => !f.missing && !f.good && !f.even);

describe('the headline', () => {
  it('names the line that ran over when the week was green (Oakland: labor over similar weeks)', () => {
    const v = view('oakland');
    const red = redLines(v);
    expect(v.decomposition.contribution.change).toBeGreaterThan(0);
    expect(red.length).toBeGreaterThan(0);
    const a = weekAnswer(v);
    expect(a).toMatch(/^A green week, but /);
    const worst = [...red].sort((x, y) => x.effect - y.effect)[0];
    expect(a).toContain(`${worst.name.toLowerCase()} ran $${Math.round(-worst.effect).toLocaleString('en-US')} over`);
  });

  it('never says green over a red scorecard line, in any room or comparison', () => {
    for (const id of Object.keys(SEED.rooms)) {
      for (const comparator of ['last', 'avg4', 'matched', 'prior']) {
        const v = view(id, { comparator });
        const a = weekAnswer(v);
        if (/^A green week/.test(a) && redLines(v).length) expect(a).toMatch(/, but /);
        expect(a).not.toMatch(/NaN|undefined|\$-/);
      }
    }
  });

  it('a red week stays red, and a week with no earlier one has no verdict', () => {
    const v = view('oakland');
    const flipped = { ...v, decomposition: { ...v.decomposition, contribution: { ...v.decomposition.contribution, change: -900 } } };
    expect(weekAnswer(flipped)).toMatch(/^A red week: you kept \$900 less than /);
    expect(weekAnswer({ ...v, decomposition: null })).toBe('Your week in review');
  });
});

describe('the scorecard', () => {
  it('a cost that rose only with sales is even (shown green, as a share of sales), never "costing you"', () => {
    for (const id of Object.keys(SEED.rooms)) {
      for (const f of view(id).score.filter((x) => x.even)) {
        expect(f.rate.now).toBeLessThanOrEqual(f.rate.then + 1e-9);
        expect(f.effect).toBeLessThan(0.5);
      }
    }
  });
});

describe('a new restaurant', () => {
  it('starts with manager hours, so its own findings make a plan without touching a slider', () => {
    expect(emptyRoom({ id: 'x', name: 'X' }).managerHours).toBeGreaterThan(0);
    const d = ownRoom({ toast: [toastSummary()] });
    const v = weekView(d, { windows: [], now: new Date('2026-12-08T12:00:00Z') });
    expect(v.plan.hours).toBe(d.room.managerHours);
    const doable = d.candidates.filter((c) => !c.blocked && c.perHour > 0 && c.hours <= d.room.managerHours);
    expect(doable.length).toBeGreaterThan(0);
    expect(v.plan.chosen.length).toBeGreaterThan(0);
    // What 0 hours did: the same findings, nothing picked.
    expect(weekView(d, { windows: [], hours: 0, now: new Date('2026-12-08T12:00:00Z') }).plan.chosen).toHaveLength(0);
  });

  it('every own-data stage draws a headline with no broken words', () => {
    for (const kinds of Object.values(OWN_SETS)) {
      const v = weekView(ownRoom(kinds), { windows: [], now: new Date('2026-12-08T12:00:00Z') });
      expect(weekAnswer(v)).not.toMatch(/NaN|undefined|null/);
    }
  });
});

describe('the price limit', () => {
  const d = deriveRoom(SEED, 'oakland');
  const price = d.candidates.filter((c) => c.kind === 'price');
  const pct = (c) => Math.abs(c.to / d.room.menu.find((m) => m.key === c.item).price - 1) * 100;

  it('changes nothing at the default limit (the sample is unchanged)', () => {
    expect(price.length).toBeGreaterThan(0);
    expect(withFence(d.candidates, d.room.menu, DEFAULT_PRICE_FENCE).every((c) => !c.overFence)).toBe(true);
  });

  it('holds a price move past the room’s own limit, with its reason, and the plan never picks it', () => {
    const tight = Math.min(...price.map(pct)) / 2;
    const v = view('oakland', { fence: tight });
    for (const c of price) {
      const item = v.plan.ranked.find((x) => x.id === c.id);
      if (item) expect(item.blocked).toMatch(/limit for one price change/);
      expect(v.plan.chosen.some((x) => x.id === c.id)).toBe(false);
    }
    const held = withFence(d.candidates, d.room.menu, tight).find((c) => c.kind === 'price');
    expect(blockedReason(held, d)).toBe(held.overFence);
  });
});

describe('Sous’s strip line', () => {
  it('shows the verdict only; the counts stay behind Why', () => {
    const l = miseLine({ risks: [], aim: { text: 'My estimates run high: across 3 measured changes, what was measured came to 86% of what I estimated.' } });
    expect(l).toMatchObject({ tone: 'info', text: 'My estimates have run high, so expect a little less.' });
    expect(l.full).toMatch(/86%/);
    expect(miseLine({ risks: [], aim: { text: 'My estimates in menu prices have come in at 70% of what I said, so expect nearer $40.' } }).text).toBe('My estimates here have run high.');
    expect(miseLine({ risks: [], aim: { text: 'My estimates in labor have come in at 101% of what I said, so expect nearer $40.' } }).text).toBe('My estimates here have been close.');
  });
});
