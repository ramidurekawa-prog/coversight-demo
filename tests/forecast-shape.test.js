// Covercast grades when in the evening guests come (lib/data/forecast/shape-check.js).
import { describe, expect, it } from 'vitest';
import { addDays } from '../lib/data/forecast/calendar.js';
import { hourMap, reshapeHours, shapeCheck, shapeCorrection, shapeNights, SHAPE_CAP } from '../lib/data/forecast/shape-check.js';

const sum = (a) => a.reduce((s, x) => s + x, 0);

/** 120 days of a lunch and a dinner, guests drifting later every week (late dinner from 20% to 45% of the evening). */
function laterAndLater(days = 120) {
  const hours = [], isos = [];
  for (let i = 0; i < days; i++) {
    const iso = addDays('2026-05-04', i);
    isos.push(iso);
    const late = 0.2 + (0.25 * i) / days;
    const dinner = 100;
    hours.push({ iso, hour: 12, covers: 40 });
    hours.push({ iso, hour: 17, covers: Math.round(dinner * 0.25) });
    hours.push({ iso, hour: 18, covers: Math.round(dinner * (0.55 - late) / 2) });
    hours.push({ iso, hour: 19, covers: Math.round(dinner * (0.55 - late) / 2) });
    hours.push({ iso, hour: 20, covers: Math.round(dinner * late * 0.6) });
    hours.push({ iso, hour: 21, covers: Math.round(dinner * late * 0.4) });
  }
  return { hours, isos };
}

describe('the shape of the evening', () => {
  it('finds the late dinner it keeps under-calling, and moves guests later', () => {
    const { hours, isos } = laterAndLater();
    const nights = shapeNights(isos, hourMap(hours));
    const corr = shapeCorrection(nights);
    const late = Object.entries(corr).filter(([k]) => k.endsWith(':late'));
    expect(late.length).toBeGreaterThan(0);
    for (const [, c] of late) {
      expect(c.mult).toBeGreaterThan(1);
      expect(c.mult).toBeLessThanOrEqual(1 + SHAPE_CAP);
      expect(c.missAfter).toBeLessThan(c.missBefore);
    }
    const check = shapeCheck(isos, hours);
    expect(check.fact.say).toMatch(/I kept putting too (few|many) guests in/);
    expect(check.fact.text).toMatch(/late dinner on weeknights up/);
    expect(check.fact.claim).toBe('Simulated');
  });

  it('a steady evening is left alone', () => {
    const hours = [];
    const isos = [];
    for (let i = 0; i < 120; i++) {
      const iso = addDays('2026-05-04', i);
      isos.push(iso);
      for (const [hour, covers] of [[12, 40], [17, 25], [18, 30], [19, 25], [20, 12], [21, 8]]) hours.push({ iso, hour, covers });
    }
    expect(shapeCorrection(shapeNights(isos, hourMap(hours)))).toEqual({});
  });

  it('moves guests inside dinner only: lunch and the dinner total stay put', () => {
    const day = { iso: '2026-09-02', hours: [12, 17, 18, 19, 20, 21].map((hour, i) => ({ hour, value: [40, 25, 30, 25, 12, 8][i], low: 1, high: 60 })) };
    const out = reshapeHours(day, { 'weeknight:late': { mult: 1.15 } });
    expect(out).not.toBe(day.hours);
    expect(out[0]).toBe(day.hours[0]);
    const dinner = (hs) => sum(hs.filter((h) => h.hour >= 16).map((h) => h.value));
    expect(Math.abs(dinner(out) - dinner(day.hours))).toBeLessThanOrEqual(2);
    expect(out.find((h) => h.hour === 20).value).toBeGreaterThan(12);
    // A night of another kind is untouched.
    expect(reshapeHours({ ...day, iso: '2026-09-05' }, { 'weeknight:late': { mult: 1.15 } })).toBe(day.hours);
  });

  it('days with an unknown hour are left out', () => {
    const m = hourMap([{ iso: '2026-09-01', hour: 18, covers: 10 }, { iso: '2026-09-01', hour: 19, covers: null }, { iso: '2026-09-02', hour: 18, covers: 5 }]);
    expect([...m.keys()]).toEqual(['2026-09-02']);
  });
});
