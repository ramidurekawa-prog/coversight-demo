import { describe, expect, it } from 'vitest';
import { addDays, holidayOn, wdOf } from '../lib/data/forecast/calendar.js';
import {
  DRIFT_CAP, DRIFT_MIN, SCORE_MIN, dayTypeOf, driftCorrection, nightlyCalls, scorecard, scorecardFact,
} from '../lib/data/forecast/scorecard.js';
import { numbersOk } from '../lib/ai/sous.js';

/** A deterministic, even wobble in [-1, 1] (no Math.random). */
const wob = (i) => Math.sin(i * 1.7);
const isWeekend = (iso) => [5, 6, 0].includes(wdOf(iso));
const START = '2026-06-22'; // a Monday; July 4 (a Saturday) is a holiday, marked special as the engine does

/**
 * Day-ahead rows shaped like the engine's walk: weeknights called right,
 * weekends called 12% low from week `underFrom` on (12% under-call: call = 0.88 × usual).
 */
function rowsFor({ weeks = 10, underFrom = 4, from = START } = {}) {
  const rows = [];
  for (let i = 0; i < weeks * 7; i++) {
    const iso = addDays(from, i);
    const usual = isWeekend(iso) ? 180 : 100;
    const actual = Math.round(usual * (1 + 0.04 * wob(i)));
    const under = isWeekend(iso) && i >= underFrom * 7;
    rows.push({ t: i, iso, h: 1, final: usual * (under ? 0.88 : 1), actual, special: !!holidayOn(iso), censored: false, q: [0.9, 1.1], calibrated: true });
  }
  return rows;
}
const wape = (ns, mult = 1) => ns.reduce((s, x) => s + Math.abs(x.actual - x.call * mult), 0) / ns.reduce((s, x) => s + x.actual, 0);

describe('dayTypeOf', () => {
  it('splits weeknights, weekends (Fri to Sun) and holidays', () => {
    expect(dayTypeOf('2026-06-22')).toBe('weeknight'); // Mon
    expect(dayTypeOf('2026-06-26')).toBe('weekend'); // Fri
    expect(dayTypeOf('2026-06-28')).toBe('weekend'); // Sun
    expect(dayTypeOf('2026-12-25')).toBe('holiday');
  });
});

describe('nightlyCalls', () => {
  it('scores day-ahead plain nights only, and never a blocked day', () => {
    const rows = rowsFor();
    rows[3].special = true; rows[4].censored = true; rows[5].actual = null;
    rows.push({ ...rows[10], h: 7 }); // a week-ahead call is not a day-before call
    const blocked = new Set([rows[8].iso, rows[9].iso]);
    const all = nightlyCalls(rows);
    const kept = nightlyCalls(rows, { blocked });
    expect(all).toHaveLength(70 - 1 - 3); // July 4, then the three plain exclusions
    expect(kept).toHaveLength(70 - 1 - 5);
    expect(kept.some((x) => blocked.has(x.iso))).toBe(false);
    expect(kept.every((x) => x.service === 'day')).toBe(true);
    const n = kept[0];
    expect(n.logRatio).toBeCloseTo(Math.log(n.call / n.actual), 10);
    expect(n.low).toBeCloseTo(n.call * 0.9, 10);
  });

  it('adds lunch and dinner only with services on file, split by the usual share and never the night itself', () => {
    const rows = rowsFor({ weeks: 6 });
    expect(nightlyCalls(rows).every((x) => x.service === 'day')).toBe(true);
    const services = rows.flatMap((r) => {
      const weird = r.iso === rows[35].iso; // this night's own split is 90/10
      return [{ iso: r.iso, service: 'lunch', covers: Math.round(r.actual * (weird ? 0.9 : 0.3)) }, { iso: r.iso, service: 'dinner', covers: Math.round(r.actual * (weird ? 0.1 : 0.7)) }];
    });
    const ns = nightlyCalls(rows, { services });
    const lunch = ns.filter((x) => x.service === 'lunch');
    expect(lunch.length).toBeGreaterThan(0);
    // The first three weeks of each weekday have no 3 past same weekdays to learn a share from.
    expect(lunch.some((x) => x.iso < addDays(START, 21))).toBe(false);
    const odd = ns.find((x) => x.iso === rows[35].iso && x.service === 'lunch');
    const day = ns.find((x) => x.iso === rows[35].iso && x.service === 'day');
    expect(odd.call / day.call).toBeCloseTo(0.3, 2);
  });
});

describe('scorecard and drift', () => {
  it('fires for a weekend under-call only, capped, and lowers the miss on later nights', () => {
    const rows = rowsFor({ weeks: 10, underFrom: 4 }); // weekends called 12% low for the last 6 weeks
    const ns = nightlyCalls(rows);
    const card = scorecard(ns);
    expect(card.n).toBe(69);
    expect(card.segments['weekend:day'].n).toBe(29);
    expect(card.segments['weekend:day'].bias).toBeLessThan(-5);
    const drift = driftCorrection(card, ns);
    expect(Object.keys(drift)).toEqual(['weekend:day']);
    expect(drift['weekend:day'].mult).toBe(1 + DRIFT_CAP);
    expect(Math.abs(drift['weekend:day'].t)).toBeGreaterThanOrEqual(2);
    // Later weekend nights it never saw: the correction cuts the miss.
    const later = nightlyCalls(rowsFor({ weeks: 4, underFrom: 0, from: addDays(START, 70) })).filter((x) => x.dayType === 'weekend');
    expect(later.length).toBeGreaterThan(6);
    expect(wape(later, drift['weekend:day'].mult)).toBeLessThan(wape(later));
  });

  it('stays out with too few nights, with noise only, or when the older half does not agree', () => {
    const short = nightlyCalls(rowsFor({ weeks: 6, underFrom: 0 })); // 18 weekend nights
    expect(DRIFT_MIN).toBe(21);
    expect(driftCorrection(scorecard(short), short)).toEqual({});
    const noise = nightlyCalls(rowsFor({ weeks: 12, underFrom: 99 }));
    expect(driftCorrection(scorecard(noise), noise)).toEqual({});
    // Older half ran high, newer half low: no correction fit on the past would have helped.
    const flip = nightlyCalls(rowsFor({ weeks: 10, underFrom: 5 }).map((r, i) => (isWeekend(r.iso) && i < 35 ? { ...r, final: r.final * 1.12 } : r)));
    expect(driftCorrection(scorecard(flip), flip)).toEqual({});
  });

  it('shows no rate below SCORE_MIN ranged nights', () => {
    const ns = nightlyCalls(rowsFor({ weeks: 4 })); // 16 weeknights, 11 weekend nights
    const card = scorecard(ns);
    expect(card.segments['weekend:day'].n).toBeLessThan(SCORE_MIN);
    expect(card.segments['weekend:day'].insideRate).toBeNull();
    expect(card.segments['weeknight:day'].insideRate).not.toBeNull();
  });
});

describe('scorecardFact', () => {
  it('is null below SCORE_MIN, and otherwise says and does in plain words with its figures backed', () => {
    const few = nightlyCalls(rowsFor({ weeks: 1 }));
    expect(scorecardFact(scorecard(few), {})).toBeNull();
    const ns = nightlyCalls(rowsFor({ weeks: 10, underFrom: 4 }));
    const card = scorecard(ns);
    const f = scorecardFact(card, driftCorrection(card, ns));
    expect(f.id).toBe('forecast:scorecard');
    expect(f.claim).toBe('Simulated');
    expect(f.say).toMatch(/weekends/);
    expect(f.say).toMatch(/up 10%/);
    expect(f.todo).toBeTruthy();
    expect(numbersOk(f.say, f.text)).toBe(true);
    expect(f.say).not.toMatch(/—/);
    expect(scorecardFact(scorecard(ns, { claim: 'Observed' }), {}).claim).toBe('Observed');
  });
});
