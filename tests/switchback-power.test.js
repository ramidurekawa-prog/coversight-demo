import { describe, expect, it } from 'vitest';

import { formatCalls } from '../lib/ai/formats.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';
import { minDetectable } from '../lib/data/switchback.js';
import { dailySeries } from '../lib/data/readers.js';
import { keepReadings, plannedAhead, switchbackPower, switchbackTests } from '../lib/data/switchback-room.js';

/* What the Proof screen says before an alternating-day test starts ("this test
 * can see a change of X or more") and the Data link on a call that is waiting. */
const room = SEED.rooms.oakland;
const all = [0, 1, 2, 3, 4, 5, 6];

describe('switchbackPower', () => {
  it('works the smallest visible change out from the room’s own past days', () => {
    const p = switchbackPower(room, { lever: 'labour', weeks: 4, openDays: all, seedNow: SEED.now.iso });
    expect(p).toMatchObject({ lever: 'labour', pairs: 14, daysPerWeek: 7, claim: 'mod' });
    expect(p.pastPairs).toBeGreaterThanOrEqual(6);
    expect(p.perDay).toBeGreaterThan(0);
    // Dollars are the per-day change over the open days at the room's own wage, never a typed rate.
    expect(Math.abs(p.weekly - p.perDay * 7 * room.levers.wage)).toBeLessThan(room.levers.wage);
  });

  it('a longer test sees a smaller change', () => {
    const short = switchbackPower(room, { lever: 'labour', weeks: 2, openDays: all, seedNow: SEED.now.iso });
    const long = switchbackPower(room, { lever: 'labour', weeks: 8, openDays: all, seedNow: SEED.now.iso });
    expect(long.pairs).toBe(28);
    expect(long.perDay).toBeLessThan(short.perDay);
    expect(minDetectable({ sdPair: 1, pairs: long.pairs })).toBeLessThan(minDetectable({ sdPair: 1, pairs: short.pairs }));
  });

  it('says nothing when it cannot know: a lever not kept by the day, no open days, too little history, no wage', () => {
    expect(switchbackPower(room, { lever: 'overtime', weeks: 4, openDays: all, seedNow: SEED.now.iso })).toBeNull();
    expect(switchbackPower(room, { lever: 'labour', weeks: 4, openDays: [], seedNow: SEED.now.iso })).toBeNull();
    expect(switchbackPower(room, { lever: 'labour', weeks: 4, openDays: [1], seedNow: SEED.now.iso })).toBeNull();
    expect(switchbackPower(null, { lever: 'labour', weeks: 4, openDays: all })).toBeNull();
    const noWage = switchbackPower({ ...room, levers: { ...room.levers, wage: undefined } }, { lever: 'labour', weeks: 4, openDays: all, seedNow: SEED.now.iso });
    expect(noWage).toMatchObject({ weekly: null, claim: 'none' });
  });
});

describe('formatCalls add', () => {
  it('names the input kind to add only on a call that is waiting on one', () => {
    for (const format of ['full_service', 'bar', 'quick_service', 'pizza', 'cafe']) {
      const d = deriveRoom({ ...SEED, rooms: { ...SEED.rooms, oakland: { ...room, profile: { ...room.profile, format } } } }, 'oakland');
      for (const c of formatCalls(d)) {
        if (c.status === 'ready') expect(c.add).toBeUndefined();
        else if (c.add) expect(typeof c.add).toBe('string');
      }
    }
  });
});

/* A room on Toast-shaped hours with its own pay rate (a real group's test is priced at its own pay, never the sample's): `weeks` are the week numbers that have rows (0 oldest, 3 the week ending on the last day). */
const hoursRoom = (weeks, end = '2026-11-29', servers = (w, d) => 3 + ((w + d) % 3)) => ({
  fromToast: { end }, leversOwn: ['serviceHours', 'wage'],
  levers: { wage: 18, serviceHours: weeks.flatMap((w) => ['Thu', 'Fri', 'Sat'].flatMap((day, d) => [17, 18, 19, 20].map((hour) => ({ week: w, day, hour, covers: 20, servers: servers(w, d), parties: 8 })))) },
});

describe('dailySeries dates a day from its own week', () => {
  it('a closed week in the middle does not pull earlier weeks forward', () => {
    const days = dailySeries(hoursRoom([0, 1, 3]), 'idleServerHours', { own: true }).map((r) => r.date);
    // Week 0 is Nov 5 to 7, week 1 Nov 12 to 14, week 3 Nov 26 to 28. The closed week (Nov 19 to 21) has no reading.
    expect(days).toEqual(['2026-11-05', '2026-11-06', '2026-11-07', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-26', '2026-11-27', '2026-11-28']);
    expect(days.some((x) => x >= '2026-11-19' && x <= '2026-11-21')).toBe(false);
    // With every week present nothing moves.
    expect(dailySeries(hoursRoom([0, 1, 2, 3]), 'idleServerHours', { own: true }).map((r) => r.date).slice(0, 4)).toEqual(['2026-11-05', '2026-11-06', '2026-11-07', '2026-11-12']);
  });

  it('so an alternating-day pair reads each day on its own date', () => {
    const room = hoursRoom([0, 1, 3]);
    const plan = { id: 'p', lever: 'labour', start: '2026-11-05', weeks: 4, openDays: [4, 5, 6], seed: 's', at: '2026-11-01T00:00:00Z' };
    const [t] = switchbackTests(room, [plan], { own: true });
    // Weeks 1+2 pair and weeks 3+4 pair; the second week of the test (Nov 12 to 14) pairs with week one, and the closed third week leaves its pairs out.
    expect(t.result.pairs.every((p) => p.on < '2026-11-15' && p.off < '2026-11-15')).toBe(true);
    expect(t.result.n).toBe(3);
    expect(t.result.missing).toEqual(['2026-11-19', '2026-11-20', '2026-11-21']);
  });
});

describe('an alternating-day test is read only when it was planned ahead', () => {
  const room = hoursRoom([0, 1, 2, 3]);
  const base = { id: 'p', lever: 'labour', start: '2026-11-05', weeks: 4, openDays: [4, 5, 6], seed: 's' };

  it('a plan saved after its first day shows no result and no claim, whatever the seed', () => {
    expect(plannedAhead({ ...base, at: '2026-11-04T23:00:00Z' })).toBe(true);
    expect(plannedAhead({ ...base, at: '2026-11-05T02:00:00Z' })).toBe(true);
    expect(plannedAhead({ ...base, at: '2026-11-06T00:00:00Z' })).toBe(false);
    expect(plannedAhead({ ...base })).toBe(false);
    for (const seed of ['try-1', 'try-2', 'try-17']) {
      const [t] = switchbackTests(room, [{ ...base, seed, at: '2026-12-03T01:00:00Z' }], { own: true });
      expect(t).toMatchObject({ ahead: false, result: null, weekly: null, verdict: null, claim: 'none', daysRead: 0, bookableCents: 0 });
      expect(t.say).toMatch(/saved after its first day/);
    }
    const [ok] = switchbackTests(room, [{ ...base, at: '2026-11-01T00:00:00Z' }], { own: true });
    expect(ok.ahead).toBe(true);
    expect(ok.result.n).toBe(6);
  });

  it('says a start date in words', () => {
    // Dec 8 is a Tuesday and the plan's days are Thu, Fri and Sat: its first day is Thursday Dec 10.
    const [t] = switchbackTests(room, [{ ...base, start: '2026-12-08', at: '2026-12-03T01:00:00Z' }], { own: true });
    expect(t.status).toBe('planned');
    expect(t.say).toBe('Starts Dec 10. Nothing to read until then.');
    expect(t.say).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it('reads a stop on the restaurant’s own day, not the UTC date of the tap', () => {
    // Stopped at 5:10 pm Pacific on Thu Nov 12: the tap's UTC date is Nov 13, the room's day is Nov 12.
    const stopped = { ...base, at: '2026-11-01T00:00:00Z', stoppedAt: '2026-11-13T01:10:00Z', stoppedDay: '2026-11-12' };
    const [t] = switchbackTests(room, [stopped], { own: true });
    expect(t.status).toBe('stopped');
    expect(t.dataThrough).toBe('2026-11-12');
    expect(t.daysRead).toBe(4);
    // Without the room's day it falls back to the tap's date and reads a day more.
    const { stoppedDay: _d, ...plain } = stopped;
    expect(switchbackTests(room, [plain], { own: true })[0].daysRead).toBe(5);
  });
});

describe('an alternating-day result as it was measured', () => {
  const at = '2026-11-01T00:00:00Z';
  const plan = { id: 'p', lever: 'labour', start: '2026-11-05', weeks: 4, openDays: [4, 5, 6], seed: 's', at };
  /* Servers set per day so that On days carry `onExtra` more idle server-hours than Off days, with a little spread. */
  const withEffect = (onExtra) => {
    const [t0] = switchbackTests(hoursRoom([0, 1, 2, 3]), [plan], { own: true });
    const arm = new Map(t0.plan.days.map((x) => [x.date, x.arm]));
    const dated = dailySeries(hoursRoom([0, 1, 2, 3], '2026-11-29', () => 3), 'idleServerHours', { own: true });
    const dateOf = (w, d) => dated[w * 3 + d].date;
    return hoursRoom([0, 1, 2, 3], '2026-11-29', (w, d) => 4 + ((w * 3 + d) % 2) + (arm.get(dateOf(w, d)) === 'on' ? onExtra : 0));
  };

  it('a change that hurt says so, with the measured low end and not a clipped zero', () => {
    const [t] = switchbackTests(withEffect(3), [plan], { own: true });
    expect(t.result.enough).toBe(true);
    expect(t.verdict).toBe('worse');
    expect(t.weekly.high).toBeLessThan(0);
    expect(t.weekly.low).toBeLessThan(t.weekly.high);
    expect(t.weekly.low).toBe(Math.round(t.result.lowCents / 100));
    expect(t.weekly.floor).toBe(0);
    expect(t.say).toMatch(/did worse by at least \$[\d,]+ a week/);
    expect(t.say).toMatch(/Stop the change\./);
    expect(t.say).not.toMatch(/look the same|No clear change/);
    expect(t.claim).toBe('cau');
    expect(t.bookableCents).toBe(0);
  });

  it('a change that helped states the cautious end, and one in the noise says the range includes zero', () => {
    const [good] = switchbackTests(withEffect(-3), [plan], { own: true });
    expect(good.verdict).toBe('better');
    expect(good.weekly.floor).toBe(good.weekly.low);
    expect(good.say).toMatch(/did better by at least/);
    const [flat] = switchbackTests(withEffect(0), [plan], { own: true });
    expect(flat.verdict).toBe('unclear');
    expect(flat.weekly.low).toBeLessThanOrEqual(0);
    expect(flat.weekly.high).toBeGreaterThanOrEqual(0);
    expect(flat.say).toBe('No clear change so far. The range includes zero, so nothing is counted.');
  });
});

describe('an alternating-day result does not shrink as the data moves on', () => {
  const at = '2026-10-30T00:00:00Z';
  // Eight weeks from Thu Nov 5; the source keeps only the last four weeks of hours.
  const plan = { id: 'long', lever: 'labour', start: '2026-11-05', weeks: 8, openDays: [4, 5, 6], seed: 'k', at };
  const at4 = hoursRoom([0, 1, 2, 3], '2026-11-29');
  const at8 = hoursRoom([0, 1, 2, 3], '2026-12-27');
  const later = hoursRoom([0, 1, 2, 3], '2027-02-21');

  it('keeps each planned day as it lands and reads the kept days afterwards', () => {
    const first = keepReadings(at4, [plan], {}, { own: true });
    expect(first.long).toHaveLength(12);
    // Nothing new: the same object comes back, so there is nothing to write.
    expect(keepReadings(at4, [plan], first, { own: true })).toBe(first);
    const all = keepReadings(at8, [plan], first, { own: true });
    expect(all.long).toHaveLength(24);
    // Without the kept days the last day of the test reads only its last four weeks.
    const [bare] = switchbackTests(at8, [plan], { own: true });
    expect(bare.result.n).toBe(6);
    expect(bare.result.missing).toHaveLength(12);
    const [whole] = switchbackTests(at8, [plan], { own: true, kept: all });
    expect(whole.status).toBe('finished');
    expect(whole.result.n).toBe(12);
    expect(whole.result.missing).toEqual([]);
    // Two months on, the source holds none of the test's days: the result is exactly what it was.
    const [gone] = switchbackTests(later, [plan], { own: true });
    expect(gone.result).toBeNull();
    const [still] = switchbackTests(later, [plan], { own: true, kept: keepReadings(later, [plan], all, { own: true }) });
    expect(still.result).toEqual(whole.result);
    expect(still.weekly).toEqual(whole.weekly);
  });

  it('keeps nothing for a plan that was not planned ahead, and drops a plan that is no longer saved', () => {
    expect(keepReadings(at4, [{ ...plan, at: '2026-12-01T00:00:00Z' }], {}, { own: true })).toEqual({});
    const kept = keepReadings(at4, [plan], {}, { own: true });
    expect(keepReadings(at4, [], kept, { own: true })).toEqual({});
    // Kept readings never bring back a plan that was not planned ahead.
    expect(switchbackTests(at4, [{ ...plan, at: '2026-12-01T00:00:00Z' }], { own: true, kept })[0].result).toBeNull();
  });
});
