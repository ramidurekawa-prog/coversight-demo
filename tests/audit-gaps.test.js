/** The smaller gaps the December 22 audit found: questions Sous could not answer, and pages giving the wrong reason. */
import { describe, expect, it } from 'vitest';
import { SEED } from '../lib/data/seed.js';
import { deriveRoom } from '../lib/data/model.js';
import { floorNeeds } from '../lib/data/page/floor-needs.js';
import { outlookGap } from '../lib/data/page/trends-outlook.js';
import { testGap } from '../lib/data/testable.js';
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
    expect(ask(ownRoom(OWN_SETS['days and menu']), 'What is my food cost?').short).toMatch(/^Food took \d/);
    expect(ask(ownRoom(OWN_SETS['days only']), 'What is my food cost?').short).toMatch(/not known yet: it needs what each dish costs/);
  });
});

describe('reasons that are true', () => {
  it('Trends says which cost is missing when the forecast itself is ready', () => {
    const cc = { sales: { weeks: [{ start: '2026-12-28', value: 1, low: 1, high: 1 }] } };
    const t = trendsFor(ownRoom(OWN_SETS['days only']).hist.rows);
    expect(outlookGap(t, cc, 'Harbor')).toMatch(/what your dishes cost to make/);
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
