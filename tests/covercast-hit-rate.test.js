// The hit rate the public backtest reports (scripts/covercast-public-backtest.mjs): a plain count, changing no forecast.
import { describe, expect, it } from 'vitest';
import { hitRate } from '../lib/data/forecast/engine.js';

describe('hit rate', () => {
  it('counts forecasts within 10% and 20% of what happened', () => {
    const rows = [{ actual: 100, f: 105 }, { actual: 100, f: 115 }, { actual: 100, f: 130 }, { actual: 100, f: 90 }];
    expect(hitRate(rows, (r) => r.f)).toEqual({ n: 4, within10: 50, within20: 75 });
  });
  it('leaves out rows with nothing to hit or no forecast', () => {
    expect(hitRate([{ actual: 0, f: 3 }, { actual: 10, f: null }], (r) => r.f)).toBeNull();
  });
});
