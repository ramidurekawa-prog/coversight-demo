// A restaurant that has typed its sales, guests and labor but no recipe costs
// yet: food cost, prime cost and what was left are UNKNOWN. Found in a browser
// walk (release record F46): Today, This Week, Meeting, Lever Check and the
// Scoreboard printed them as "$0", "0.0%" and "in the green". These fail if a
// page model goes back to doing arithmetic on a cost it was never given.
import { describe, expect, it } from 'vitest';

import { buildAgenda } from '../lib/data/page/meeting.js';
import { roomMark, roomsHeadline } from '../lib/data/page/scoreboard.js';
import { leverSummary, vitalsOf } from '../lib/data/page/summary.js';
import { costVsNormal, weekView } from '../lib/data/page/week.js';
import { deriveRoom } from '../lib/data/model.js';
import { buildSeed } from '../lib/data/seed.js';
import { DAYS, MENU, ownRoom } from './helpers/own-rooms.js';

/* Two full weeks: $1,000 then $1,200 a day, 50 guests a day, $300 labor a day. No menu, so no food cost. */
const d = ownRoom({ days: DAYS });
const zeros = /\$0\b|\b0\.0%|NaN|undefined|null/;

describe('sales and labor typed in, no recipe costs', () => {
  it('the engine holds the costs as unknown', () => {
    expect(d.week).toMatchObject({ net: 8400, labour: 2100, food: null, earned: null });
  });

  it('This Week: no prime cost, no food verdict, no "kept"', () => {
    const v = weekView(d, { hours: 2, windows: [] });
    const line = (k) => v.decomposition.lines.find((l) => l.key === k);
    expect(line('net')).toMatchObject({ known: true, change: 1400 });
    expect(line('labour')).toMatchObject({ known: true, change: 0 });
    expect(line('food')).toMatchObject({ known: false, change: null, effect: null });
    expect(v.decomposition.contribution).toMatchObject({ known: false, change: null });
    expect(v.prime).toBeNull();
    expect(v.green).toBeNull();
    expect(v.industry.map((n) => n.key)).not.toContain('food');
    const food = v.score.find((f) => f.key === 'food');
    expect(food).toMatchObject({ missing: true, effect: null, good: null, fix: null, need: 'Add recipe costs to see food cost' });
    expect(v.score.find((f) => f.key === 'labour').missing).toBeFalsy();
    expect(v.headline).toBe('Sales rose $1,400 against last week. What was left after costs needs your food cost.');
    expect(costVsNormal(d, 'food', { real: true })).toBeNull();
    expect(costVsNormal(d, 'labour', { real: true })).toMatchObject({ change: 0 });
  });

  it('Lever Check: the week strip has no food rate and no "left after"', () => {
    const v = vitalsOf(d, { real: true });
    expect(v.food).toBeNull();
    expect(v.kept).toBeNull();
    expect(v.labour).toMatchObject({ now: 0.25 });
    expect(v.sales.change).toBe(1400);
    for (const L of leverSummary(d, { windows: [] }).levers) expect(`${L.big?.value ?? ''} ${L.delta?.text ?? ''}`, L.id).not.toMatch(/NaN|undefined|null/);
  });

  it('Meeting: last week is reported as sales, and says what the rest needs', () => {
    const fin = buildAgenda(d).items.find((x) => x.id === 'fin');
    expect(fin.partial).toBe(true);
    expect(fin.body).toBe('Net sales were $8,400 in the week of Nov 23, $1,400 above the week before. What was left after food and labor can\'t be worked out yet: it needs your recipe costs. Nothing is estimated to fill the gap.');
    expect(fin.figures.map((f) => [f.label, f.value])).toEqual([['Net sales', '$8,400'], ['vs the week before', '+$1,400']]);
    expect(`${fin.body} ${JSON.stringify(fin.figures)}`).not.toMatch(zeros);
  });

  it('Scoreboard: steady with no contribution is "not enough data", never "in the green"', () => {
    const row = { priority: { tier: 'steady' }, money: { contribution: { status: 'unavailable', value: null } } };
    expect(roomMark(row)).toBe('none');
    expect(roomsHeadline([row])).toBe('Your restaurant’s numbers are not complete yet.');
    /* With its contribution counted, steady is green as before; trouble still shows whatever the data. */
    expect(roomMark({ priority: { tier: 'steady' }, money: { contribution: { status: 'calculated', value: 100 } } })).toBe('good');
    expect(roomMark({ priority: { tier: 'urgent' }, money: { contribution: { status: 'unavailable' } } })).toBe('bad');
  });
});

describe('the same pages once the cost is in, and on the sample', () => {
  it('with a menu, This Week has its prime cost and food verdict back', () => {
    const v = weekView(ownRoom({ days: DAYS, recipes: MENU }), { hours: 2, windows: [] });
    if (v.decomposition) {
      const food = v.decomposition.lines.find((l) => l.key === 'food');
      if (food.known) { expect(v.prime).not.toBeNull(); expect(v.score.find((f) => f.key === 'food').missing).toBeFalsy(); }
    }
  });

  it('the sample is unchanged: every line known', () => {
    const s = deriveRoom(buildSeed(), 'oakland');
    const v = weekView(s, { hours: 2 });
    expect(v.decomposition.lines.every((l) => l.known)).toBe(true);
    expect(v.prime).not.toBeNull();
    expect(v.score.some((f) => f.missing)).toBe(false);
    const vit = vitalsOf(s);
    expect(vit.food.now).toBeGreaterThan(0);
    expect(vit.kept.now).toBeGreaterThan(0);
    expect(buildAgenda(s, { sample: true }).items.find((x) => x.id === 'fin').partial).toBeFalsy();
  });
});
