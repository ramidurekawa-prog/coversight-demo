// One number per thing, on every page. These tests fail when two pages can
// show a different price, value or state for the same move, or count the
// room's data health differently. Add a page's view here when it starts
// showing a figure another page already shows.
import { describe, expect, it } from 'vitest';
import { SEED } from '../lib/data/seed.js';
import { deriveRoom, feedHealth, priceMoveFor } from '../lib/data/model.js';
import { menuView } from '../lib/data/page/menu.js';
import { weekView, blockedReason, costVsNormal } from '../lib/data/page/week.js';
import { findingBlocked } from '../lib/data/findings.js';
import { sousMoves } from '../lib/ai/moves.js';
import { lineCheck } from '../lib/ai/playbook.js';

const ROOMS = Object.keys(SEED.rooms);
const D = Object.fromEntries(ROOMS.map((id) => [id, deriveRoom(SEED, id)]));

describe('a price move reads the same everywhere', () => {
  for (const id of ROOMS) {
    it(`${id}: the plan, This week and Menu prices agree on price, value and range`, () => {
      const d = D[id];
      const menu = menuView(d);
      const week = weekView(d);
      for (const c of d.candidates.filter((x) => x.kind === 'price')) {
        const onMenu = [...menu.moves, ...menu.later].find((m) => m.kind === 'price' && m.item === c.item);
        if (onMenu) {
          expect(onMenu.to, `${c.id} price`).toBe(c.to);
          expect(onMenu.value, `${c.id} value`).toBeCloseTo(c.value, 6);
          expect(onMenu.lo).toBeCloseTo(c.lo, 6);
          expect(onMenu.hi).toBeCloseTo(c.hi, 6);
          expect(onMenu.title).toBe(c.title);
          expect(onMenu.taskId).toBe(`price:${c.item}:${c.to}`);
          expect(!!onMenu.blocked).toBe(!!c.blocked);
        }
        const onWeek = week.plan.ranked.find((p) => p.id === c.id);
        if (onWeek) {
          expect(onWeek.value).toBe(c.value);
          expect(onWeek.title).toBe(c.title);
          expect(onWeek.approvalId).toBe(`price:${c.item}:${c.to}`);
        }
        // The approval sheet prices the move with the same engine.
        const dish = d.menu.menu.find((m) => m.key === c.item);
        expect(priceMoveFor(d, dish, c.to).delta).toBeCloseTo(c.value, 6);
      }
    });

    it(`${id}: Menu prices counts the same changes its headline adds up`, () => {
      const v = menuView(D[id]);
      expect(v.progress.of).toBe(v.ready.length);
      expect(v.sum).toBeCloseTo(v.ready.reduce((t, m) => t + m.value, 0), 6);
      expect(v.openSum).toBeLessThanOrEqual(v.sum + 1e-6); // "to go" never includes a change waiting on data
      for (const w of v.waiting) expect(v.ready).not.toContain(w);
    });
  }

  it('the scorecard fix on This week shows the plan’s own figure', () => {
    const week = weekView(D.oakland);
    for (const f of week.score) if (f.fix) expect(f.fix.worth).toBe(D.oakland.candidates.find((c) => c.id === f.fix.id).value);
  });
});

describe('a held move is held everywhere', () => {
  for (const id of ROOMS) {
    it(`${id}: one rule, never chosen, never suggested`, () => {
      const d = D[id];
      for (const c of d.candidates) {
        expect(findingBlocked(c, d.room) ?? null, c.id).toBe(blockedReason(c, d));
        if (c.blocked) expect(d.plan.chosen.has(c.id), `${c.id} chosen while held`).toBe(false);
      }
      const held = new Set(d.candidates.filter((c) => c.blocked).map((c) => c.id));
      const moves = sousMoves(d, {});
      for (const m of moves) if (m.source === 'plan') expect(held.has(m.goId), `Sous suggests held ${m.goId}`).toBe(false);
      const first = lineCheck('menu', d)?.checks.find((x) => x.id === 'price-room');
      const ready = d.plan.sorted.filter((c) => c.kind === 'price' && c.value > 0 && !c.blocked);
      if (first?.status === 'found') expect(first.weight).toBe(ready[0].value);
    });
  }
  it('Oakland’s salmon price waits on recipe costs and its hours go to something that can be done', () => {
    const d = D.oakland;
    expect(d.candidates.find((c) => c.id === 'salmon').blocked).toMatch(/recipe costs/);
    expect(d.plan.chosen.has('salmon')).toBe(false);
    expect(d.plan.chosen.size).toBeGreaterThan(0);
  });
});

describe('tonight’s send-home', () => {
  it('never names one of the room’s top sellers', () => {
    const d = D.oakland;
    const who = d.room.queue.find((q) => q.approval === d.room.service.approval)?.when?.replace(/^staff:/, '');
    const servers = d.room.staff.filter((p) => p.role === 'Server').sort((a, b) => b.sales - a.sales);
    expect(servers.map((p) => p.name)).toContain(who);
    expect(servers.slice(0, Math.ceil(servers.length / 3)).map((p) => p.name)).not.toContain(who);
  });
});

describe('data health is counted one way', () => {
  for (const id of ROOMS) {
    it(`${id}: the top bar, Data and Connections read feedHealth`, () => {
      const d = D[id];
      const h = feedHealth(d.feeds);
      expect(d.staleCount).toBe(h.stale);
      expect(d.feedHealth).toEqual(h);
      expect(h.healthy + h.stale + h.partial + h.off).toBe(h.total);
    });
  }
});

describe('labor against a normal week', () => {
  it('Labor shows the same dollars and shares as This week’s scorecard', () => {
    const d = D.oakland;
    const week = weekView(d);
    const tile = week.score.find((f) => f.key === 'labour');
    const vs = costVsNormal(d, 'labour');
    expect(-vs.change).toBeCloseTo(tile.effect, 6);
    expect(vs.now).toBeCloseTo(tile.rate.now, 9);
    expect(vs.then).toBeCloseTo(tile.rate.then, 9);
  });
  it('a cost that rose only with sales is not marked as costing you', () => {
    const food = weekView(D.oakland).score.find((f) => f.key === 'food');
    if (food.effect < 0 && food.rate.now <= food.rate.then) expect(food.even).toBe(true);
    for (const f of weekView(D.oakland).score) if (f.even) expect(f.good).toBe(false);
  });
});
