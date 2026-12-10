import { describe, expect, it } from 'vitest';

import { roomMoves } from '../lib/ai/room-moves.js';
import { numbersOk } from '../lib/ai/sous.js';
import { DEFAULT_WEEKS, TEST_PLAN_VERSION, nextStart, openWeekdays, seedFor, testDesignFor, testPlanFact, testPlanSay } from '../lib/ai/test-plan.js';
import { deriveRoom } from '../lib/data/model.js';
import { LEVER_METRIC, dataEnd } from '../lib/data/readers.js';
import { SEED } from '../lib/data/seed.js';
import { MAX_WEEKS, MIN_WEEKS, SWITCHBACK_BILLABLE, planSwitchback } from '../lib/data/switchback.js';
import { SWITCHBACK_LEVERS } from '../lib/data/switchback-room.js';

/* Make every week teach it something (item 9): a move on a lever kept by the
 * day gets an alternating-day test proposed by default. A proposal only: a
 * person starts it from Proof, and it books nothing. */
const seedNow = SEED.now.iso;
const NOW = Date.parse('2026-10-28T03:00:00Z');
const TODAY = '2026-12-05';
const rooms = Object.keys(SEED.rooms);
const oak = deriveRoom(SEED, 'oakland');
const trim = { id: 'do:plan:trim', topic: 'labor', title: 'Trim Tuesday lunch by one server', source: 'plan' };

/** The rules the server holds for a saved plan (server/actions.ts 'brain.switchback' and guardSwitchback), written out here. */
function expectSavable(p, room, today) {
  expect(p.id).toMatch(/^[\w-]+$/);
  expect(p.id.length).toBeLessThanOrEqual(40);
  expect(Object.keys(LEVER_METRIC)).toContain(p.lever);
  expect(typeof p.title).toBe('string');
  expect(p.title.trim().length).toBeLessThanOrEqual(200);
  expect(p.start).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(p.start > dataEnd(room, seedNow)).toBe(true);
  expect(p.start >= today).toBe(true);
  expect(new Date(`${p.start}T12:00:00Z`).getUTCDay()).toBe(1);
  expect(Number.isInteger(p.weeks)).toBe(true);
  expect(p.weeks).toBeGreaterThanOrEqual(MIN_WEEKS);
  expect(p.weeks).toBeLessThanOrEqual(MAX_WEEKS);
  expect(p.openDays.length).toBeGreaterThanOrEqual(1);
  expect(p.openDays.length).toBeLessThanOrEqual(7);
  expect(new Set(p.openDays).size).toBe(p.openDays.length);
  for (const n of p.openDays) expect(Number.isInteger(n) && n >= 0 && n <= 6).toBe(true);
  expect(p.seed.length).toBeGreaterThanOrEqual(1);
  expect(p.seed.length).toBeLessThanOrEqual(80);
  expect(p).not.toHaveProperty('at');
  expect(p).not.toHaveProperty('stoppedAt');
}

describe('the days a room is open and the first day a test can start', () => {
  it('reads the weekdays with a reading in at least 3 of the last 4 weeks, from the lever’s days when covers are not kept by the day', () => {
    expect(openWeekdays(oak.room, { seedNow })).toEqual([]);
    expect(openWeekdays(oak.room, { seedNow, metric: 'idleServerHours' })).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(openWeekdays(null, { seedNow })).toEqual([]);
  });

  it('a weekday read in only 2 of the last 4 weeks is not an open day', () => {
    const end = dataEnd(oak.room, seedNow);
    const day = (back) => new Date(Date.parse(`${end}T12:00:00Z`) - back * 864e5).toISOString().slice(0, 10);
    // Covers by the day for every day of the last 4 weeks, except the end's weekday in two of them.
    const days = Array.from({ length: 28 }, (_, i) => i).filter((b) => b !== 7 && b !== 14).map((b) => ({ date: day(b), covers: 100 }));
    const open = openWeekdays({ ...oak.room, days }, { seedNow });
    const endWd = new Date(`${end}T12:00:00Z`).getUTCDay();
    expect(open).not.toContain(endWd);
    expect(open).toHaveLength(6);
  });

  it('starts on the first Monday after both today and the last day in the data', () => {
    const end = dataEnd(oak.room, seedNow); // a Sunday
    expect(end).toBe('2026-10-25');
    expect(nextStart(oak.room, { today: '2026-10-01', seedNow })).toBe('2026-10-26');
    expect(nextStart(oak.room, { today: TODAY, seedNow })).toBe('2026-12-07');
    // Today a Monday: strictly after, so the next one.
    expect(nextStart(oak.room, { today: '2026-12-07', seedNow })).toBe('2026-12-14');
    expect(nextStart(oak.room, { seedNow })).toBeNull();
  });

  it('the seed is deterministic, 8 hex characters, and different by lever, room and first day', () => {
    const a = seedFor('oakland', 'labour', '2026-12-07');
    expect(a).toMatch(/^[0-9a-f]{8}$/);
    expect(seedFor('oakland', 'labour', '2026-12-07')).toBe(a);
    expect(seedFor('oakland', 'overtime', '2026-12-07')).not.toBe(a);
    expect(seedFor('berkeley', 'labour', '2026-12-07')).not.toBe(a);
    expect(seedFor('oakland', 'labour', '2026-12-14')).not.toBe(a);
    expect(TEST_PLAN_VERSION).toBe('test-plan-1');
  });
});

describe('testDesignFor', () => {
  it('proposes an alternating-day test by default for a labor move, in every sample room, that the server would accept', () => {
    expect(SWITCHBACK_LEVERS).toContain('labour');
    for (const id of rooms) {
      const d = deriveRoom(SEED, id);
      const x = testDesignFor(trim, d, { today: TODAY, seedNow });
      expect(x.design, id).toBe('switchback');
      expect(x).toMatchObject({ claim: 'Causal', books: false, starts: 'person', lever: 'labour', moveId: trim.id });
      expect(x.proposal).toMatchObject({ lever: 'labour', title: trim.title, weeks: DEFAULT_WEEKS, start: '2026-12-07' });
      expect(x.proposal.id).toBe(`sb-${x.proposal.seed}`);
      expectSavable(x.proposal, d.room, TODAY);
      expect(x.power).toMatchObject({ lever: 'labour', claim: 'mod' });
      // The same plan comes back every time.
      expect(testDesignFor(trim, d, { today: TODAY, seedNow })).toEqual(x);
      // The plan it proposes lays out real On and Off days.
      expect(planSwitchback(x.proposal).pairs.length).toBeGreaterThan(0);
    }
  });

  it('a switchback already running on the lever: matched weeks instead', () => {
    const running = [{ id: 'sb-old', lever: 'labour', start: '2026-11-02', weeks: 4, openDays: [1, 2], seed: 'x', at: '2026-10-30T00:00:00.000Z' }];
    const x = testDesignFor(trim, oak, { today: TODAY, seedNow, running });
    expect(x.design).toBe('matched');
    expect(x.proposal).toBeUndefined();
    // A stopped one does not block a new plan.
    const stopped = [{ ...running[0], stoppedAt: '2026-11-10T00:00:00.000Z' }];
    expect(testDesignFor(trim, oak, { today: TODAY, seedNow, running: stopped }).design).toBe('switchback');
  });

  it('never reuses the id of a saved plan: it moves to the next Monday', () => {
    const first = testDesignFor(trim, oak, { today: TODAY, seedNow }).proposal;
    const running = [{ ...first, at: '2026-12-01T00:00:00.000Z', stoppedAt: '2026-12-02T00:00:00.000Z' }];
    const next = testDesignFor(trim, oak, { today: TODAY, seedNow, running }).proposal;
    expect(next.id).not.toBe(first.id);
    expect(next.start).toBe('2026-12-14');
    expectSavable(next, oak.room, TODAY);
  });

  it('the room’s six plans are full: matched weeks', () => {
    const running = Array.from({ length: 6 }, (_, i) => ({ id: `sb-${i}`, lever: 'labour', stoppedAt: '2026-11-01T00:00:00.000Z' }));
    expect(testDesignFor(trim, oak, { today: TODAY, seedNow, running }).design).toBe('matched');
  });

  it('a lever not kept by the day is tested against matched weeks; a move that changes no lever has no test', () => {
    expect(testDesignFor({ id: 'a', topic: 'labor', title: 'Move 4 hours off a week before overtime starts' }, oak, { today: TODAY, seedNow }).design).toBe('matched');
    expect(testDesignFor({ id: 'b', topic: 'kitchen', title: 'Take load off grill at the peak' }, oak, { today: TODAY, seedNow }).design).toBe('matched');
    expect(testDesignFor({ id: 'c', topic: 'data', title: 'Bring 7shifts up to date' }, oak, { today: TODAY, seedNow }).design).toBe('none');
    expect(testDesignFor({ id: 'd', topic: 'stock', title: 'Spot-count salmon before the next order' }, oak, { today: TODAY, seedNow }).design).toBe('none');
    expect(testDesignFor({ id: 'e', topic: 'today', title: 'Cut one server at 8:00 tonight' }, oak, { today: TODAY, seedNow }).design).toBe('none');
    for (const x of [testDesignFor({ id: 'c', topic: 'data', title: 'x' }, oak, { today: TODAY }), testDesignFor(trim, oak, { today: TODAY, seedNow })]) {
      expect(x).toMatchObject({ claim: 'Causal', books: false, starts: 'person' });
    }
  });

  it('no today, no plan: there is no clock here', () => {
    expect(testDesignFor(trim, oak, { seedNow }).design).toBe('matched');
  });

  it('never moves or changes a move on the sample, and books nothing itself', () => {
    expect(SWITCHBACK_BILLABLE).toBe(true);
    for (const id of rooms) {
      const d = deriveRoom(SEED, id);
      const moves = roomMoves(d, {}, { now: NOW });
      const before = JSON.stringify(moves);
      const designs = moves.map((m) => testDesignFor(m, d, { today: TODAY, seedNow }));
      expect(JSON.stringify(moves)).toBe(before);
      expect(JSON.stringify(roomMoves(d, {}, { now: NOW }))).toBe(before);
      expect(designs.every((x) => x.books === false && x.claim === 'Causal')).toBe(true);
    }
    // Berkeley's plan to trim Monday lunch is a labor change the days can read.
    const bk = deriveRoom(SEED, 'berkeley');
    const lunch = roomMoves(bk, {}, { now: NOW }).find((m) => m.id === 'do:plan:bk-lunch');
    expect(testDesignFor(lunch, bk, { today: TODAY, seedNow }).design).toBe('switchback');
  });
});

describe('what Sous says', () => {
  it('says it plainly, with the one thing to do', () => {
    const x = testDesignFor(trim, oak, { today: TODAY, seedNow });
    expect(testPlanSay(x)).toEqual({
      say: 'I would test this on alternating days: on some days and not on matching days, picked ahead of time. It shows what the change did here. It books nothing.',
      todo: 'Start the test from Proof when you are ready. You start it, not me.',
    });
    for (const design of ['matched', 'none']) {
      const s = testPlanSay({ design });
      expect(s.say.length).toBeGreaterThan(0);
      expect(s.todo.length).toBeGreaterThan(0);
    }
  });

  it('the fact is null with no alternating-day test, and otherwise passes the figure check with Modeled dollars only', () => {
    expect(testPlanFact([])).toBeNull();
    expect(testPlanFact([{ design: 'matched' }, { design: 'none' }])).toBeNull();
    const x = testDesignFor(trim, oak, { today: TODAY, seedNow });
    const f = testPlanFact([x, testDesignFor({ id: 'c', topic: 'data', title: 'x' }, oak, { today: TODAY })]);
    expect(f).toMatchObject({ id: 'test:alternating', topic: 'track', label: 'Tests that teach every week', go: 'proof' });
    expect(f.say && f.todo).toBeTruthy();
    expect(numbersOk(f.say, f.text)).toBe(true);
    expect(numbersOk(f.todo, f.text)).toBe(true);
    expect(f.text).toContain(`$${x.power.weekly} a week or more, 4 times in 5 (Modeled`);
    expect(f.text).toMatch(/not a saving/);
    expect(f.text).toMatch(/booked only if the change wins on its days and the guardrails hold/);
    expect(f.text).not.toMatch(/—/);
    expect(f.text).not.toMatch(/\bsav(ed|ings)\b/i);
  });
});
