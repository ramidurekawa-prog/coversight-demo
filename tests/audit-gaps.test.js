/** The smaller gaps the December 22 audit found: questions Sous could not answer, and pages giving the wrong reason. */
import { describe, expect, it } from 'vitest';
import { SEED } from '../lib/data/seed.js';
import { deriveRoom } from '../lib/data/model.js';
import { foodNeed, menuFood } from '../lib/data/food-cost.js';
import { floorNeeds } from '../lib/data/page/floor-needs.js';
import { outlookGap } from '../lib/data/page/trends-outlook.js';
import { testGap } from '../lib/data/testable.js';
import { coachingResult } from '../lib/data/page/staff.js';
import { trendsFor } from '../lib/data/page/trends.js';
import { numbersOk, sousAnswer, sousFacts } from '../lib/ai/sous.js';
import { OWN_SETS, ownRoom } from './helpers/own-rooms.js';

const TUESDAY = Date.parse('2026-12-22T20:00:00Z');
const ask = (d, q) => sousAnswer(q, sousFacts(d, { now: TUESDAY }));

describe('“How many people do I need Friday night?”', () => {
  const d = deriveRoom(SEED, 'oakland');
  const need = (day, meal) => floorNeeds(d.room).find((x) => x.day === day).meals.find((m) => m.meal === meal);
  it('answers with Labor’s own figure for that dinner', () => {
    const top = Math.max(...d.room.labour.fri.need);
    expect(need('Fri', 'dinner').need).toBe(top);
    for (const q of ['How many people do I need Friday night?', 'how many servers on Friday?', 'Do I need more staff Friday']) {
      const a = ask(d, q);
      expect(a.short).toContain(`Friday dinner needs ${top} servers`);
      expect(numbersOk(a.short, a.text)).toBe(true);
    }
  });
  it('reads tonight and tomorrow off the calendar, and “this month” is not Monday', () => {
    expect(ask(d, 'how many servers do I need tonight?').short).toContain('Tuesday dinner');
    expect(ask(d, 'how many servers do I need?').short).toContain('Tuesday dinner');
    expect(ask(d, 'how many people do I need this month?').short ?? '').not.toContain('Monday');
  });
  it('without hours, says what is missing instead of nothing', () => {
    const a = ask(ownRoom(OWN_SETS['days and menu']), 'How many people do I need Friday night?');
    expect(a.short).toMatch(/not known yet/);
    expect(a.todo).toMatch(/on Data/);
  });
});

describe('“What is my food cost?”', () => {
  it('gives the share, or says what it needs', () => {
    const noLabor = ownRoom({ ...OWN_SETS['days and menu'], days: OWN_SETS['days and menu'].days.map((x) => Object.fromEntries(Object.entries(x).filter(([k]) => !/labor/.test(k)))) });
    expect(noLabor.week.labour).toBeNull();
    expect(ask(noLabor, 'What is my food cost?').short).toMatch(/^Food cost at .+ was about \d+\.\d% of sales/);
    expect(ask(ownRoom(OWN_SETS['days and menu']), 'What is my food cost?').short).toMatch(/^Food took \d/);
    expect(ask(ownRoom(OWN_SETS['days only']), 'What is my food cost?').short).toMatch(/not known yet: it needs recipe costs/);
  });
});

describe('food cost with a few dishes nobody costed', () => {
  const dish = (name, price, units, cost = null) => ({ name, price, units, cost });
  it('shows once the costed dishes make nine tenths of the menu’s sales, the rest at their share', () => {
    expect(menuFood([dish('Sub', 10, 95, 3), dish('Chips', 1, 50)])).toBeCloseTo(300, 0);
    expect(menuFood([dish('Sub', 10, 80, 3), dish('Chips', 1, 200)])).toBeNull();
    expect(menuFood([dish('Sub', 10, 80), dish('Chips', 1, 200)])).toBeNull();
    expect(menuFood([])).toBe(0);
  });
  it('names the fewest dishes that get it there, never “recipe costs” to someone who added them', () => {
    const menu = [dish('Sub', 10, 80, 3), dish('Chips', 1, 150), dish('Cookie', 1, 50)];
    expect(foodNeed({ menu })).toBe('a cost for Chips');
    expect(menuFood(menu.map((m) => (m.name === 'Chips' ? { ...m, cost: 0.4 } : m)))).not.toBeNull();
    expect(foodNeed({ menu: menu.map((m) => ({ ...m, cost: null })) })).toBe('recipe costs');
  });
});

describe('reasons that are true', () => {
  it('Trends says which cost is missing when the forecast itself is ready', () => {
    const cc = { sales: { weeks: [{ start: '2026-12-28', value: 1, low: 1, high: 1 }] } };
    const t = trendsFor(ownRoom(OWN_SETS['days only']).hist.rows);
    expect(outlookGap(t, cc, 'Harbor')).toMatch(/Add recipe costs on Data/);
    expect(outlookGap(t, null, 'Harbor')).toMatch(/more of Harbor’s daily history/);
  });
  it('a real room’s test that would be refused says why, and the sample’s does not', () => {
    const week = (i, otMin) => ({ iso: `2026-11-${String(2 + i * 7).padStart(2, '0')}`, own: true, net: 100, covers: 10, days: 7, otMin });
    const room = (ot) => ({ ownBase: true, history: ot.map((x, i) => week(i, x)), levers: {}, leversOwn: [], menu: [] });
    expect(testGap({ lever: 'overtime' }, room([null, null, null, null]), { own: true })).toMatch(/overtime for two weeks/);
    expect(testGap({ lever: 'overtime' }, room([0, 0, 0, 0]), { own: true })).toMatch(/reads zero/);
    expect(testGap({ lever: 'overtime' }, room([30, 60, 20, 40]), { own: true })).toBeNull();
    expect(testGap({ lever: 'overtime' }, SEED.rooms.oakland)).toBeNull();
  });
});

it('the weeks behind Trends use the same food-cost rule as the latest week', () => {
  const small = { ...OWN_SETS['days and menu'].recipes[0], dish: 'Extra sauce', price: 0.5, units: 10 };
  delete small.cost;
  const d = ownRoom({ ...OWN_SETS['days and menu'], recipes: [...OWN_SETS['days and menu'].recipes, small] });
  expect(d.menu.uncosted).toBe(1);
  expect(d.week.food).toBeGreaterThan(0);
  expect(d.hist.rows.length).toBeGreaterThan(0);
  expect(d.hist.rows.every((r) => r.food > 0)).toBe(true);
});

describe('whether coaching helped', () => {
  const week = (desserts, guests = 100) => ({ shifts: 4, desserts, guests, starters: 0, drinks: 0 });
  const person = (id, before, after) => ({ id, name: id, job: 'Server', kind: 'sell', weekly: [...Array(5).fill(week(before)), ...Array(4).fill(week(after))] });
  const page = (...people) => ({ people, period: { end: '2026-12-20' } });
  // Nine weeks to Dec 20: the last four start on Nov 23.
  const task = (over = {}) => ({ approvalId: 'staff:ana:desserts', status: 'done', doneAt: '2026-11-22T20:00:00Z', ...over });
  const team = person('bo', 20, 20);
  it('says yes only when the person moved more than chance and more than their teammates', () => {
    expect(coachingResult(page(person('ana', 10, 30), team), 'ana', [task()])).toMatchObject({ state: 'up', habit: 'desserts' });
    expect(coachingResult(page(person('ana', 10, 30), team), 'ana', [task()]).line).toMatch(/from 10 to 30 desserts per 100 guests.*from 20 to 20/);
    expect(coachingResult(page(person('ana', 10, 11), team), 'ana', [task()]).state).toBe('same');
    expect(coachingResult(page(person('ana', 10, 30), person('bo', 10, 30)), 'ana', [task()]).state).toBe('same');
    expect(coachingResult(page(person('ana', 30, 10), team), 'ana', [task()]).state).toBe('down');
  });
  it('waits for enough shifts, and says nothing with no coaching done', () => {
    expect(coachingResult(page(person('ana', 10, 30), team), 'ana', [task({ doneAt: '2026-12-10T20:00:00Z' })])).toMatchObject({ state: 'waiting' });
    expect(coachingResult(page(person('ana', 10, 30), team), 'ana', [task({ status: 'open' })])).toBeNull();
    expect(coachingResult(page(person('ana', 10, 30), team), 'ana', [task({ approvalId: 'staff:bo:desserts' })])).toBeNull();
  });
});
