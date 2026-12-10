import { describe, expect, it } from 'vitest';

import { t90 } from '../lib/data/pilot.js';
import {
  SWITCHBACK_VERSION, MIN_PAIRS, SWITCHBACK_BILLABLE, SWITCHBACK_CLAIM, switchbackLabel, switchbackExplain,
  planSwitchback, analyzeSwitchback, minDetectable, bookable, carryoverCheck,
} from '../lib/data/switchback.js';

/* A small seeded generator so the tests' noise is the same on every run (the module itself never draws a random number). */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
/* Roughly normal noise, mean 0, sd 1. */
const noise = (r) => r() + r() + r() + r() + r() + r() + r() + r() + r() + r() + r() + r() - 6;

const ALL = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAY_BASE = [900, 520, 540, 600, 700, 1100, 1250];
/** Daily readings for a plan: a weekday level, noise, and `effect` added on 'on' days. */
function readingsFor(plan, { effect = 0, sd = 20, seed = 7, carry = 0 } = {}) {
  const r = rng(seed);
  return plan.days.map((d, i) => ({
    date: d.date,
    value: WEEKDAY_BASE[d.weekday] + sd * noise(r) + (d.arm === 'on' ? effect : 0) + (d.arm === 'off' && i > 0 && plan.days[i - 1].arm === 'on' ? carry : 0),
    services: 2,
  }));
}

describe('planSwitchback', () => {
  const plan = planSwitchback({ start: '2026-11-02', weeks: 4, openDays: ALL, seed: 'room-a:labor' });

  it('names its version and method label', () => {
    expect(SWITCHBACK_VERSION).toBe('switchback-1');
    expect(MIN_PAIRS).toBe(6);
    expect(plan.version).toBe('switchback-1');
    expect(switchbackLabel).toBe('Alternating days at this restaurant');
    expect(switchbackExplain).toMatch(/\.$/);
    expect(switchbackExplain).not.toMatch(/—/);
  });

  it('is balanced within every weekday', () => {
    expect(plan.days).toHaveLength(28);
    expect(plan.pairs).toHaveLength(14);
    for (const wd of ALL) {
      const days = plan.days.filter((d) => d.weekday === wd);
      expect(days).toHaveLength(4);
      expect(days.filter((d) => d.arm === 'on')).toHaveLength(2);
      expect(days.filter((d) => d.arm === 'off')).toHaveLength(2);
    }
    for (const p of plan.pairs) {
      const on = plan.days.find((d) => d.date === p.on);
      const off = plan.days.find((d) => d.date === p.off);
      expect(on.arm).toBe('on');
      expect(off.arm).toBe('off');
      expect(on.weekday).toBe(off.weekday);
      expect(on.pair).toBe(p.id);
      expect(off.pair).toBe(p.id);
      /* Consecutive weeks of the same weekday. */
      expect(Math.abs(Date.parse(p.on) - Date.parse(p.off))).toBe(7 * 86_400_000);
    }
  });

  it('reads weekdays from the date (0 is Sunday) and keeps to open days', () => {
    const p = planSwitchback({ start: '2026-11-02', weeks: 2, openDays: [2, 3, 4, 5, 6], seed: 's' });
    expect(p.days).toHaveLength(10);
    expect(p.days[0]).toMatchObject({ date: '2026-11-03', weekday: 2 });
    expect(p.days.every((d) => new Date(`${d.date}T12:00:00Z`).getUTCDay() === d.weekday)).toBe(true);
    expect(p.pairs).toHaveLength(5);
  });

  it('is the same plan for the same seed, and a different one for another seed', () => {
    const again = planSwitchback({ start: '2026-11-02', weeks: 4, openDays: ALL, seed: 'room-a:labor' });
    expect(again).toEqual(plan);
    const arms = (p) => p.days.map((d) => d.arm).join('');
    const others = ['a', 'b', 'c', 'd', 'e', 'f'].map((s) => arms(planSwitchback({ start: '2026-11-02', weeks: 4, openDays: ALL, seed: s })));
    expect(new Set(others).size).toBeGreaterThan(1);
    /* Across many seeds the first week of a pair is on about half the time: the hash does not favor a week. */
    let firstOn = 0;
    let total = 0;
    for (let i = 0; i < 200; i++) {
      for (const p of planSwitchback({ start: '2026-11-02', weeks: 2, openDays: ALL, seed: `seed-${i}` }).pairs) {
        total += 1;
        if (p.on < p.off) firstOn += 1;
      }
    }
    expect(firstOn / total).toBeGreaterThan(0.42);
    expect(firstOn / total).toBeLessThan(0.58);
  });

  it('leaves an odd week off and unpaired', () => {
    const p = planSwitchback({ start: '2026-11-02', weeks: 3, openDays: [5], seed: 'x' });
    expect(p.days).toHaveLength(3);
    expect(p.pairs).toHaveLength(1);
    expect(p.days[2]).toMatchObject({ arm: 'off', pair: null });
  });

  it('clamps weeks to 2..8 and gives an empty plan for a bad start or no open days', () => {
    expect(planSwitchback({ start: '2026-11-02', weeks: 1, openDays: ALL, seed: 's' }).weeks).toBe(2);
    expect(planSwitchback({ start: '2026-11-02', weeks: 20, openDays: ALL, seed: 's' }).days).toHaveLength(56);
    expect(planSwitchback({ start: '2026-02-30', weeks: 4, openDays: ALL, seed: 's' }).days).toEqual([]);
    expect(planSwitchback({ start: 'soon', weeks: 4, openDays: ALL, seed: 's' }).pairs).toEqual([]);
    expect(planSwitchback({ start: '2026-11-02', weeks: 4, openDays: [], seed: 's' }).days).toEqual([]);
  });
});

describe('analyzeSwitchback', () => {
  const plan = planSwitchback({ start: '2026-11-02', weeks: 4, openDays: ALL, seed: 'room-a:labor' });

  it('recovers a planted effect inside the 90% range', () => {
    const r = analyzeSwitchback({ plan, readings: readingsFor(plan, { effect: 40 }), direction: 'up', centsPerUnitWeek: 100, daysPerWeek: 7 });
    expect(r.method).toBe('switchback');
    expect(r.n).toBe(14);
    expect(r.enough).toBe(true);
    expect(r.missing).toEqual([]);
    expect(r.lowUnits).toBeLessThan(40);
    expect(r.highUnits).toBeGreaterThan(40);
    expect(r.lowUnits).toBeGreaterThan(0);
    expect(r.pointCents).toBe(Math.round(r.pointUnits * 7 * 100));
    expect(r.lowCents).toBe(Math.round(r.lowUnits * 7 * 100));
    expect(r.highCents).toBe(Math.round(r.highUnits * 7 * 100));
    expect(r.weeklyCents).toBe(r.lowCents);
    expect(r.claim).toBe(SWITCHBACK_CLAIM);
    /* The range is the t interval on the pair differences. */
    expect((r.highUnits - r.lowUnits) / 2).toBeCloseTo((t90(13) * r.sdPair) / Math.sqrt(14), 9);
    expect(r.detectableUnits).toBeCloseTo((r.highUnits - r.lowUnits) / 2, 9);
  });

  it('signs a down-is-better metric as an improvement', () => {
    const r = analyzeSwitchback({ plan, readings: readingsFor(plan, { effect: -40 }), direction: 'down', centsPerUnitWeek: 100, daysPerWeek: 7 });
    expect(r.pointUnits).toBeGreaterThan(0);
    expect(r.lowUnits).toBeLessThan(40);
    expect(r.highUnits).toBeGreaterThan(40);
    const wrongWay = analyzeSwitchback({ plan, readings: readingsFor(plan, { effect: 40 }), direction: 'down', centsPerUnitWeek: 100, daysPerWeek: 7 });
    expect(wrongWay.highCents).toBeLessThan(0);
    expect(wrongWay.weeklyCents).toBe(0);
  });

  it('noise alone gives a range that includes zero and claims no dollars', () => {
    const r = analyzeSwitchback({ plan, readings: readingsFor(plan, { effect: 0 }), direction: 'up', centsPerUnitWeek: 100, daysPerWeek: 7 });
    expect(r.enough).toBe(true);
    expect(r.lowUnits).toBeLessThan(0);
    expect(r.highUnits).toBeGreaterThan(0);
    expect(r.weeklyCents).toBe(0);
  });

  it('shows no range and claims nothing below MIN_PAIRS', () => {
    const short = planSwitchback({ start: '2026-11-02', weeks: 2, openDays: [3, 4, 5, 6], seed: 'short' });
    expect(short.pairs.length).toBeLessThan(MIN_PAIRS);
    const r = analyzeSwitchback({ plan: short, readings: readingsFor(short, { effect: 400, sd: 1 }), direction: 'up', centsPerUnitWeek: 100, daysPerWeek: 4 });
    expect(r.n).toBe(4);
    expect(r.enough).toBe(false);
    expect(Number.isFinite(r.lowUnits)).toBe(false);
    expect(Number.isFinite(r.highUnits)).toBe(false);
    expect([r.pointCents, r.lowCents, r.highCents, r.weeklyCents]).toEqual([0, 0, 0, 0]);
    expect(r.claim).toBe('none');

    const one = planSwitchback({ start: '2026-11-02', weeks: 2, openDays: [5], seed: 'one' });
    const single = analyzeSwitchback({ plan: one, readings: readingsFor(one, { effect: 400 }), direction: 'up', centsPerUnitWeek: 100, daysPerWeek: 1 });
    expect(single.n).toBe(1);
    expect(single.sdPair).toBeNull();
    expect(single.detectableUnits).toBeNull();
    expect(single.weeklyCents).toBe(0);
  });

  it('reports missing days and leaves their pairs out instead of filling them in', () => {
    const all = readingsFor(plan, { effect: 40 });
    const gone = [plan.pairs[0].on, plan.pairs[3].off];
    const closed = plan.pairs[5].on;
    const readings = all.filter((x) => !gone.includes(x.date)).map((x) => (x.date === closed ? { ...x, services: 0 } : x));
    const r = analyzeSwitchback({ plan, readings, direction: 'up', centsPerUnitWeek: 100, daysPerWeek: 7 });
    expect([...r.missing].sort()).toEqual([...gone, closed].sort());
    expect(r.n).toBe(11);
    expect(r.pairs.map((p) => p.id)).not.toContain(plan.pairs[0].id);
    /* Exactly the mean of the pairs that have both readings. */
    const by = new Map(readings.map((x) => [x.date, x.value]));
    const kept = plan.pairs.filter((p) => ![0, 3, 5].includes(plan.pairs.indexOf(p)));
    const mean = kept.reduce((s, p) => s + by.get(p.on) - by.get(p.off), 0) / kept.length;
    expect(r.pointUnits).toBeCloseTo(mean, 9);
    /* A non-number is not a reading either. */
    const nan = analyzeSwitchback({ plan, readings: all.map((x, i) => (i === 0 ? { ...x, value: Number.NaN } : x)), direction: 'up', centsPerUnitWeek: 100, daysPerWeek: 7 });
    expect(nan.missing).toEqual([all[0].date]);
  });

  it('claims no dollars without a conversion, and handles no readings at all', () => {
    const r = analyzeSwitchback({ plan, readings: readingsFor(plan, { effect: 40 }), direction: 'up', centsPerUnitWeek: null, daysPerWeek: 7 });
    expect(r.lowUnits).toBeGreaterThan(0);
    expect([r.pointCents, r.weeklyCents]).toEqual([0, 0]);
    expect(r.claim).toBe('none');
    const empty = analyzeSwitchback({ plan, readings: [], direction: 'up', centsPerUnitWeek: 100, daysPerWeek: 7 });
    expect(empty.n).toBe(0);
    expect(empty.missing).toHaveLength(28);
    expect(empty.weeklyCents).toBe(0);
  });

  it('scales a per-day difference to the open days in a week', () => {
    const five = planSwitchback({ start: '2026-11-02', weeks: 4, openDays: [2, 3, 4, 5, 6], seed: 'five' });
    const readings = readingsFor(five, { effect: 40 });
    const a = analyzeSwitchback({ plan: five, readings, direction: 'up', centsPerUnitWeek: 100, daysPerWeek: 5 });
    const byDefault = analyzeSwitchback({ plan: five, readings, direction: 'up', centsPerUnitWeek: 100 });
    expect(a.pointCents).toBe(Math.round(a.pointUnits * 5 * 100));
    expect(byDefault.daysPerWeek).toBe(5);
    expect(byDefault.pointCents).toBe(a.pointCents);
  });
});

describe('minDetectable', () => {
  it('is the 90% half-width for that many pairs', () => {
    expect(minDetectable({ sdPair: 30, pairs: 9 })).toBeCloseTo((t90(8) * 30) / 3, 9);
    expect(minDetectable({ sdPair: 30, pairs: 16 })).toBeLessThan(minDetectable({ sdPair: 30, pairs: 9 }));
  });
  it('is null when it cannot be worked out', () => {
    expect(minDetectable({ sdPair: 30, pairs: 1 })).toBeNull();
    expect(minDetectable({ sdPair: Number.NaN, pairs: 8 })).toBeNull();
    expect(minDetectable({})).toBeNull();
  });
});

describe('bookable', () => {
  it('is the cautious end of a result with enough pairs (Ramidu, 2026-12-10: alternating-day results bill), and 0 otherwise', () => {
    const plan = planSwitchback({ start: '2026-11-02', weeks: 8, openDays: ALL, seed: 'big' });
    const r = analyzeSwitchback({ plan, readings: readingsFor(plan, { effect: 200, sd: 5 }), direction: 'up', centsPerUnitWeek: 100, daysPerWeek: 7 });
    expect(r.weeklyCents).toBeGreaterThan(0);
    expect(SWITCHBACK_BILLABLE).toBe(true);
    expect(bookable(r)).toBe(r.weeklyCents);
    expect(bookable(r)).toBeLessThan(r.pointCents);
    expect(bookable({ ...r, enough: false })).toBe(0);
    expect(bookable(null)).toBe(0);
    expect(r).not.toHaveProperty('bookableWeeklyCents');
  });
});

describe('carryoverCheck', () => {
  /* One weekday level, so the comparison is not muddied by Fridays against Mondays. */
  const flat = (plan, { carry = 0, sd = 5, seed = 11 } = {}) => {
    const r = rng(seed);
    return plan.days.map((d, i) => ({ date: d.date, value: 600 + sd * noise(r) + (d.arm === 'on' ? 60 : 0) + (d.arm === 'off' && i > 0 && plan.days[i - 1].arm === 'on' ? carry : 0) }));
  };
  const plan = planSwitchback({ start: '2026-11-02', weeks: 8, openDays: ALL, seed: 'carry' });

  it('flags off days after on days that differ by more than the noise', () => {
    const c = carryoverCheck(plan, flat(plan, { carry: 40 }));
    expect(c.checked).toBe(true);
    expect(c.suspected).toBe(true);
    expect(c.diffUnits).toBeGreaterThan(c.halfUnits);
    expect(c.note).toMatch(/carrying into the next day/);
  });

  it('stays quiet when there is no carryover', () => {
    const c = carryoverCheck(plan, flat(plan, { carry: 0 }));
    expect(c.checked).toBe(true);
    expect(c.suspected).toBe(false);
    expect(c.after + c.other).toBe(plan.days.filter((d) => d.arm === 'off').length);
  });

  it('says so when there are too few off days to tell', () => {
    const c = carryoverCheck(plan, flat(plan).slice(0, 3));
    expect(c.checked).toBe(false);
    expect(c.suspected).toBe(false);
    expect(c.note).toMatch(/Not enough/);
  });
});
