import { describe, expect, it } from 'vitest';
import { addDays } from '../lib/data/forecast/calendar.js';
import { missCostCard, missCostFact, nightMissCost, staffingMissCost } from '../lib/data/forecast/miss-cost.js';
import { numbersOk } from '../lib/ai/sous.js';

const costs = { shortHour: 60, idleHour: 20 };

describe('nightMissCost', () => {
  it('prices short and idle hours apart', () => {
    // 20 covers under the call at 10 covers a server-hour: 2 hours short at $60.
    expect(nightMissCost({ call: 100, actual: 120, rate: 10, costs })).toEqual({ shortHours: 2, idleHours: 0, shortCost: 120, idleCost: 0, cost: 120 });
    // The same miss the other way: 2 idle hours at $20.
    expect(nightMissCost({ call: 120, actual: 100, rate: 10, costs })).toEqual({ shortHours: 0, idleHours: 2, shortCost: 0, idleCost: 40, cost: 40 });
  });
  it('is null with no rate or either cost missing (never assumed)', () => {
    expect(nightMissCost({ call: 100, actual: 120, rate: null, costs })).toBeNull();
    expect(nightMissCost({ call: 100, actual: 120, rate: 10, costs: { shortHour: 60, idleHour: null } })).toBeNull();
    expect(nightMissCost({ call: 100, actual: 120, rate: 10, costs: null })).toBeNull();
  });
});

const night = (i, call, actual, service = 'day') => ({ iso: addDays('2026-09-01', i), dayType: 'weeknight', service, call, actual });

describe('missCostCard', () => {
  it('passes the claim through and needs costs and a rate', () => {
    const ns = [night(0, 100, 120), night(1, 120, 100)];
    expect(missCostCard(ns, { rate: 10, costs, claim: 'Simulated' })).toMatchObject({ claim: 'Simulated', n: 2, cost: 160, short: 120, idle: 40 });
    expect(missCostCard(ns, { rate: 10, costs, claim: 'Observed' }).claim).toBe('Observed');
    expect(missCostCard(ns, { rate: 10, costs: null, claim: 'Simulated' })).toBeNull();
    expect(missCostCard(ns, { rate: 0, costs, claim: 'Simulated' })).toBeNull();
    expect(missCostCard(ns, { rate: 10, costs, claim: 'Verified' })).toBeNull();
  });
  it('prices lunch and dinner apart when they are there, so they do not cancel', () => {
    const ns = [night(0, 100, 100), night(0, 30, 40, 'lunch'), night(0, 70, 60, 'dinner')];
    const c = missCostCard(ns, { rate: 10, costs, claim: 'Simulated' });
    expect(c.n).toBe(1);
    expect(c.byService).toBe(true);
    expect(c).toMatchObject({ short: 60, idle: 20, cost: 80 });
  });
});

describe('staffingMissCost', () => {
  const entries = [
    { date: '2026-09-01', service: 'dinner', kind: 'staff', recommended: 12, did: 10, followed: false, outcome: { covers: 120 } }, // needs 12, 2 short
    { date: '2026-09-02', service: 'dinner', kind: 'staff', recommended: 10, did: 13, followed: false, outcome: { covers: 100 } }, // needs 10, 3 idle
    { date: '2026-09-02', service: 'lunch', kind: 'prep', did: 50, followed: true, outcome: { covers: 40 } },
  ];
  it('prices logged staff entries, Observed, and is null with no costs', () => {
    const s = staffingMissCost(entries, { costs, rate: 10 });
    expect(s).toMatchObject({ claim: 'Observed', n: 2, from: 'entries', short: 120, idle: 60, cost: 180, shortHours: 2, idleHours: 3 });
    expect(staffingMissCost(entries, { costs: null, rate: 10 })).toBeNull();
    expect(staffingMissCost(entries, { costs, rate: null })).toBeNull();
  });
  it('reads worked hours by hour first, so a slow start and a rush both count', () => {
    const hours = [
      { iso: '2026-09-01', hour: 17, covers: 10, workedHours: 3, scheduledHours: 3, serversOn: 3 }, // needs 1: 2 idle
      { iso: '2026-09-01', hour: 19, covers: 60, workedHours: 4, scheduledHours: 4, serversOn: 4 }, // needs 6: 2 short
      { iso: '2026-09-01', hour: 20, covers: 50, workedHours: null, scheduledHours: 5, serversOn: null }, // nothing worked on file: left out
    ];
    const s = staffingMissCost(entries, { costs, hours, rate: 10 });
    expect(s.from).toBe('both');
    // Sep 1 dinner from hours (2 short, 2 idle) and Sep 2 dinner from its entry (3 idle).
    expect(s.byService.dinner).toMatchObject({ n: 2, shortHours: 2, idleHours: 5, short: 120, idle: 100 });
  });
});

describe('missCostFact', () => {
  const many = Array.from({ length: 28 }, (_, i) => night(i, 100, i % 2 ? 110 : 95));
  it('is null below SCORE_MIN nights or with no card', () => {
    expect(missCostFact(null)).toBeNull();
    expect(missCostFact(missCostCard(many.slice(0, 10), { rate: 10, costs, claim: 'Simulated' }))).toBeNull();
  });
  it('says what misses cost with its claim word, never savings', () => {
    const f = missCostFact(missCostCard(many, { rate: 10, costs, claim: 'Simulated' }));
    expect(f.say).toBe('Last 4 weeks, forecast misses cost about $980: $840 short, $140 idle (Simulated).');
    expect(f.todo).toBeTruthy();
    expect(f.claim).toBe('Simulated');
    expect(`${f.say} ${f.text}`).not.toMatch(/sav/i);
    expect(numbersOk(f.say, f.text)).toBe(true);
  });
});
