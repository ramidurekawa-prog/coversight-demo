import { describe, expect, it } from 'vitest';
import { addDays } from '../lib/data/forecast/calendar.js';
import {
  CAL_MAX_WIDEN, CAL_MIN, CLAIM_BAND, CLAIM_MIN, calibrationFact, claimCalibration, rangeCalibration, toneEstimate, toneFor, widenFor,
} from '../lib/data/forecast/calibration.js';
import { AIM_BAND, MIN_RATE_N } from '../lib/ai/casebook.js';
import { numbersOk } from '../lib/ai/sous.js';

/** Nights called at 100 with a range of 95 to 105, landing at `actuals`. */
const nightsAt = (actuals) => actuals.map((actual, i) => ({
  iso: addDays('2026-05-01', i), dayType: 'weeknight', service: 'day', call: 100, low: 95, high: 105, actual, inside: actual >= 95 && actual <= 105, logRatio: Math.log(100 / actual),
}));
const repeat = (n, x) => Array.from({ length: n }, () => x);

describe('rangeCalibration and widenFor', () => {
  it('widens a range that clearly held too rarely, just enough, and never past the cap', () => {
    // 60 of 90 inside; 15 just over the top (106), 15 well under (93).
    const ns = nightsAt([...repeat(60, 100), ...repeat(15, 106), ...repeat(15, 93)]);
    const cal = rangeCalibration(ns);
    expect(cal).toMatchObject({ n: 90, inside: 60, state: 'too_narrow' });
    expect(cal.hi).toBeLessThan(0.8);
    const w = widenFor(ns, cal);
    // 1.05^1.2 ≥ 1.06 takes in the 106s (75 of 90 ≥ 8 in 10); 1.15 does not.
    expect(w).toBe(1.2);
    expect(w).toBeGreaterThan(1);
    expect(w).toBeLessThanOrEqual(CAL_MAX_WIDEN);
    // Far outside: capped.
    const far = nightsAt([...repeat(50, 100), ...repeat(40, 150)]);
    expect(widenFor(far, rangeCalibration(far))).toBe(CAL_MAX_WIDEN);
  });

  it('leaves a range that holds 8 in 10 alone, and never narrows a wide one', () => {
    const ok = nightsAt([...repeat(72, 100), ...repeat(18, 110)]);
    expect(rangeCalibration(ok).state).toBe('ok');
    expect(widenFor(ok, rangeCalibration(ok))).toBe(1);
    const wide = nightsAt(repeat(90, 100));
    expect(rangeCalibration(wide).state).toBe('too_wide');
    expect(widenFor(wide, rangeCalibration(wide))).toBe(1);
  });

  it('collects until CAL_MIN ranged nights, and reads only whole days with a range', () => {
    const few = nightsAt([...repeat(10, 100), ...repeat(19, 130)]);
    expect(CAL_MIN).toBe(30);
    expect(rangeCalibration(few).state).toBe('collecting');
    expect(widenFor(few, rangeCalibration(few))).toBe(1);
    const unranged = nightsAt(repeat(40, 130)).map((x) => ({ ...x, low: null, high: null, inside: null }));
    expect(rangeCalibration(unranged).n).toBe(0);
    const lunch = nightsAt(repeat(40, 130)).map((x) => ({ ...x, service: 'lunch' }));
    expect(rangeCalibration(lunch).n).toBe(0);
  });
});

describe('claim calibration', () => {
  const read = (est, point, extra = {}) => ({ outcome: 'verified', est, point, ...extra });
  it('keeps to the casebook rules', () => {
    expect(CLAIM_MIN).toBe(MIN_RATE_N);
    expect(CLAIM_BAND).toBe(AIM_BAND);
  });
  it('says estimates run high at 60% over 5 clear reads, and tones them down', () => {
    const cases = [...repeat(5, read(100, 60)), { outcome: 'inconclusive', est: 100, point: 5 }, { outcome: 'testing', est: 100, point: null }];
    const cal = claimCalibration(cases);
    expect(cal.Estimated).toEqual({ n: 5, ratio: 0.6, onTarget: 0 });
    expect(toneFor(cal.Estimated)).toBe('runs_high');
    expect(toneEstimate(500, cal, 'Estimated')).toMatchObject({ value: 300, tone: 'runs_high', claim: 'Estimated' });
    expect(cal.Causal).toEqual({ n: 0, ratio: null, onTarget: 0 });
  });
  it('collects below 5 reads, says as_said inside the band and runs_low above it, per claim strength', () => {
    expect(toneFor(claimCalibration(repeat(4, read(100, 60))).Estimated)).toBe('collecting');
    expect(toneFor(claimCalibration(repeat(5, read(100, 90))).Estimated)).toBe('as_said');
    const cal = claimCalibration(repeat(5, read(100, 140, { claim: 'Modelled' })));
    expect(toneFor(cal.Modelled)).toBe('runs_low');
    expect(cal.Estimated.n).toBe(0);
    expect(toneEstimate(100, claimCalibration(repeat(5, read(100, 90))), 'Estimated')).toBeNull();
  });
  it('reads the casebook\'s claim codes, not only spelled-out names', () => {
    const cal = claimCalibration([...repeat(5, read(100, 140, { claim: 'mod' })), ...repeat(5, read(100, 50, { claim: 'cau' }))]);
    expect(cal.Modelled.n).toBe(5);
    expect(cal.Causal.n).toBe(5);
    expect(cal.Estimated.n).toBe(0);
  });
});

describe('calibrationFact', () => {
  it('is null while collecting with nothing off', () => {
    expect(calibrationFact(rangeCalibration(nightsAt(repeat(10, 100))), claimCalibration([]))).toBeNull();
    const ok = nightsAt([...repeat(72, 100), ...repeat(18, 110)]);
    expect(calibrationFact(rangeCalibration(ok), claimCalibration([]))).toBeNull();
  });
  it('says the range held on so many nights and that it widened it, with figures backed', () => {
    const ns = nightsAt([...repeat(60, 100), ...repeat(15, 106), ...repeat(15, 93)]);
    const cal = rangeCalibration(ns);
    const f = calibrationFact(cal, claimCalibration(repeat(5, { outcome: 'verified', est: 100, point: 60 })), widenFor(ns, cal));
    expect(f.say).toMatch(/^Covercast's range held on 60 of 90 nights\. I widened it until it holds 8 in 10\./);
    // It describes; it never claims to change a figure it does not change.
    expect(f.say).toMatch(/Expect results below my Estimated figures for now\./);
    expect(f.say).not.toMatch(/toning|raising/);
    expect(f.todo).toBeTruthy();
    expect(f.claim).toBe('Simulated');
    expect(numbersOk(f.say, f.text)).toBe(true);
  });
});
