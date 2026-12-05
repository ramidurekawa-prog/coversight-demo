import { describe, expect, it } from 'vitest';
import { addDays, daysBetween } from '../lib/data/forecast/calendar.js';
import {
  PLACE_CHANGED, REGIME_HALF_LIFE_DAYS, detectRegime, regimeFact, regimeSeries,
} from '../lib/data/forecast/regime.js';
import { CAUSES } from '../lib/data/page/trends.js';
import { numbersOk } from '../lib/ai/sous.js';

const WD = [1.5, 0.8, 0.85, 0.9, 1.0, 1.4, 1.6]; // Sunday first
const END = '2026-11-29'; // last day on file (a Sunday)
const AS_OF = addDays(END, 1);

/** 30 weeks of covers with a weekly shape and an even wobble; `step` days before AS_OF the level moves by `jump`. */
function series({ weeks = 30, step = null, jump = 0.25, wobble = 0.08 } = {}) {
  const from = addDays(AS_OF, -7 * weeks);
  const days = [], hours = [];
  for (let i = 0; i < 7 * weeks; i++) {
    const iso = addDays(from, i);
    const after = step != null && iso >= addDays(AS_OF, -step);
    const covers = Math.round(120 * WD[new Date(`${iso}T12:00:00Z`).getUTCDay()] * (1 + wobble * Math.sin(i * 2.3)) * (after ? 1 + jump : 1));
    days.push({ iso, covers, net: covers * 40, source: 'pos' });
    hours.push({ iso, hour: 18, covers: Math.round(covers / 2), sales: covers * 20 });
  }
  return { days, hours, quarters: [], items: [], itemWeeks: [], source: 'pos' };
}

describe('detectRegime', () => {
  it('finds a +25% step five weeks ago, with since near the step', () => {
    const s = series({ step: 35 });
    const r = detectRegime(s, { asOf: AS_OF });
    expect(r.shifted).toBe(true);
    expect(r.cause).toBe('level');
    expect(r.size).toBeGreaterThan(0.15);
    expect(Math.abs(daysBetween(r.since, addDays(AS_OF, -35)))).toBeLessThanOrEqual(7);
    expect(Math.abs(r.t)).toBeGreaterThanOrEqual(3);
  });

  it('keeps recognising the change as its weeks pile up (no flip back at 8 weeks)', () => {
    for (const step of [42, 56, 84, 112]) {
      const r = detectRegime(series({ step }), { asOf: AS_OF });
      expect(r.shifted, `step ${step} days ago`).toBe(true);
      expect(Math.abs(daysBetween(r.since, addDays(AS_OF, -step)))).toBeLessThanOrEqual(7);
    }
  });

  it('finds a drop just the same', () => {
    const r = detectRegime(series({ step: 35, jump: -0.25 }), { asOf: AS_OF });
    expect(r.shifted).toBe(true);
    expect(r.size).toBeLessThan(-0.15);
  });

  it('does not call noise or a small move a shift', () => {
    expect(detectRegime(series({ wobble: 0.15 }), { asOf: AS_OF }).shifted).toBe(false);
    expect(detectRegime(series({ step: 35, jump: 0.08 }), { asOf: AS_OF }).shifted).toBe(false);
    // Too little history for a base.
    expect(detectRegime(series({ weeks: 5, step: 14 }), { asOf: AS_OF }).shifted).toBe(false);
  });

  it('never triggers on a note alone', () => {
    const notes = { [`${addDays(AS_OF, -35)}:covers`]: { cause: 'change', text: 'New menu', at: '2026-10-27T10:00:00Z' } };
    expect(detectRegime(series(), { asOf: AS_OF, notes }).shifted).toBe(false);
  });

  it('a note that the place changed explains the change but never moves where the series is cut', () => {
    const noteDay = addDays(AS_OF, -38);
    const notes = { [`${noteDay}:covers`]: { cause: 'change', text: 'New chef started', at: '2026-10-25T10:00:00Z' } };
    const plain = detectRegime(series({ step: 35 }), { asOf: AS_OF });
    const r = detectRegime(series({ step: 35 }), { asOf: AS_OF, notes });
    expect(r).toMatchObject({ shifted: true, cause: 'said', noted: noteDay, said: 'We changed something' });
    // The browser reads no notes: the day the forecast learns from must be the same with and without one.
    expect(r.since).toBe(plain.since);
    expect(regimeSeries(series({ step: 35 }), r, { minDays: 1 }).days.length).toBe(regimeSeries(series({ step: 35 }), plain, { minDays: 1 }).days.length);
    // A one-off note never moves it.
    const oneOff = detectRegime(series({ step: 35 }), { asOf: AS_OF, notes: { [`${noteDay}:covers`]: { cause: 'one-off', text: 'Party', at: '2026-10-25T10:00:00Z' } } });
    expect(oneOff.cause).toBe('level');
  });

  it('leaves blocked days out', () => {
    const s = series({ step: 35 });
    const blocked = new Set(s.days.filter((d) => d.iso >= addDays(AS_OF, -35)).map((d) => d.iso));
    expect(detectRegime(s, { asOf: AS_OF, blocked }).shifted).toBe(false);
  });

  it('maps only the "we changed something" cause to a change of place', () => {
    expect(PLACE_CHANGED).toEqual(['change']);
    expect(CAUSES.map((c) => c.value)).toContain('change');
  });
});

describe('regimeSeries', () => {
  it('drops older days only once there are enough days since the change', () => {
    const s5 = series({ step: 35 });
    const r5 = detectRegime(s5, { asOf: AS_OF });
    expect(regimeSeries(s5, r5, { minDays: 42 })).toBe(s5);
    const s8 = series({ step: 56 });
    const r8 = detectRegime(s8, { asOf: AS_OF });
    expect(r8.shifted).toBe(true);
    const cut = regimeSeries(s8, r8, { minDays: 42 });
    expect(cut).not.toBe(s8);
    const from = addDays(r8.since, -REGIME_HALF_LIFE_DAYS);
    expect(cut.days[0].iso).toBe(from);
    expect(cut.hours.every((h) => h.iso >= from)).toBe(true);
    expect(cut.days.at(-1).iso).toBe(END);
    expect(regimeSeries(s8, { ...r8, shifted: false }, { minDays: 42 })).toBe(s8);
  });
});

describe('regimeFact', () => {
  it('is null with no shift and otherwise says it in plain words with backed figures', () => {
    expect(regimeFact({ shifted: false })).toBeNull();
    const f = regimeFact({ shifted: true, since: '2026-10-06', size: 0.18, t: 5, cause: 'level', weeks: 4 });
    expect(f.say).toBe('Your covers moved up about 18% since Oct 6. I am relearning from the weeks since then.');
    expect(f.todo).toBe('If something changed (menu, chef, hours), add a note on Trends so I know why.');
    expect(numbersOk(f.say, f.text)).toBe(true);
    expect(regimeFact({ shifted: true, since: '2026-10-06', size: -0.2, t: -5, cause: 'level', weeks: 4 }, { relearning: false }).say).toMatch(/down about 20%.*once there are enough/);
  });
});
