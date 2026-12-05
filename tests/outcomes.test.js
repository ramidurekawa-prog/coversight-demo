import { describe, expect, it } from 'vitest';

import { casesFrom } from '../lib/ai/casebook.js';
import { OUTCOMES_VERSION, OUTCOME_MIN, outcomeFact, outcomeStats, rankByOutcomes } from '../lib/ai/outcomes.js';
import { rankBySignals, signalStats, addSignal } from '../lib/ai/signals.js';
import { numbersOk } from '../lib/ai/sous.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';

const ASOF = '2026-12-01';
const NET = 40_000;
const oak = deriveRoom(SEED, 'oakland');

/** A real group's test window (server/proof.ts shape), one month apart so nothing overlaps unless asked. */
const win = (id, { status = 'verified', title = 'Trim one server from Tuesday lunch', lever = 'labor', month = 1, start, end, est = 400, point = 400, room = 'r1' } = {}) => ({
  id, roomId: room, lever, title, status,
  estCents: est * 100, pointCents: point * 100, lowCents: point * 50,
  startedAt: start || `2026-0${month}-01T00:00:00Z`, closedAt: end || `2026-0${month}-28T00:00:00Z`,
});
const cases = (windows) => casesFrom(oak, { windows, today: ASOF });

const moves = () => [
  { id: 'urgent', topic: 'labor', title: 'Add a server tonight', source: 'today' },
  { id: 'add', topic: 'labor', title: 'Add a host on Friday' },
  { id: 'other', topic: 'purchasing', title: 'Ask for the old produce price' },
  { id: 'cut', topic: 'labor', title: 'Trim one server from Tuesday lunch' },
];

/** Taps that make labor additions trusted (three approvals). */
const trustAdds = () => {
  let log = [];
  for (let i = 0; i < 3; i++) log = addSignal(log, { id: `t${i}`, topic: 'labor', title: 'Add a host', act: 'approved' }, Date.parse('2026-11-01T12:00:00Z') + i * 864e5);
  return signalStats(log);
};

describe('what held up', () => {
  it('has the agreed constants', () => {
    expect(OUTCOMES_VERSION).toBe('outcomes-1');
    expect(OUTCOME_MIN).toBe(3);
  });

  it('counts clear reads per area and kind, with the mean credited share of weekly sales', () => {
    const s = outcomeStats(cases([win('a', { month: 1 }), win('b', { month: 3 }), win('c', { month: 5, status: 'reversed', point: -200 }), win('d', { month: 7, status: 'rejected' })]), { net: NET, asOf: ASOF });
    expect(s['labor:cut']).toMatchObject({ topic: 'labor', kind: 'cut', reads: 3, held: 2, reversed: 1, verified: 2, measured: 3 });
    expect(s['labor:cut'].meanShare).toBe(Math.round(((400 + 400 - 200) / 3 / NET) * 1e4) / 1e4);
    expect(s['labor:cut'].heldRate).toBeCloseTo(2 / 3, 10);
    expect(s['labor:cut'].score).toBeCloseTo((2 / 3) * s['labor:cut'].meanShare, 4);
  });

  it('splits the credit of the days two tests shared in one room', () => {
    const alone = outcomeStats(cases([win('a', { month: 1, est: 400 })]), { net: NET, asOf: ASOF });
    const both = outcomeStats(cases([win('a', { month: 1, est: 400 }), win('b', { start: '2026-01-10T00:00:00Z', end: '2026-02-05T00:00:00Z', est: 400 })]), { net: NET, asOf: ASOF });
    expect(alone['labor:cut'].meanShare).toBe(0.01);
    // a (Jan 1-28) and b (Jan 10-Feb 5) shared 19 days at equal estimates: a keeps 18.5 of 28, b 17.5 of 27.
    expect(both['labor:cut'].meanShare).toBeCloseTo(0.01 * (18.5 / 28 + 17.5 / 27) / 2, 4);
  });

  it('reads each test against its own room’s weekly sales, never this room’s', () => {
    // Three Berkeley tests each measured $800 a week: 2% of Berkeley's $40k, whichever room asks.
    const brk = [1, 3, 5].map((m) => win(`b${m}`, { month: m, point: 800, est: 800, room: 'berkeley' }));
    const onBerkeley = outcomeStats(cases(brk), { net: 40_000, room: 'berkeley', asOf: ASOF });
    const onOakland = outcomeStats(cases(brk), { net: 80_000, room: 'oakland', nets: { berkeley: 40_000 }, asOf: ASOF });
    expect(onBerkeley['labor:cut'].meanShare).toBe(0.02);
    expect(onOakland['labor:cut'].meanShare).toBe(0.02);
    // With Berkeley's sales unknown, Oakland counts the reads but adds no share from them.
    const blind = outcomeStats(cases(brk), { net: 80_000, room: 'oakland', asOf: ASOF });
    expect(blind['labor:cut']).toMatchObject({ reads: 3, measured: 0, meanShare: null });
  });

  it('gives no score below the floor', () => {
    const s = outcomeStats(cases([win('a', { month: 1 }), win('b', { month: 3 })]), { net: NET, asOf: ASOF });
    expect(s['labor:cut'].reads).toBe(2);
    expect(s['labor:cut'].score).toBeNull();
  });
});

describe('the order', () => {
  it('puts a kind with three held real results ahead of a tap-trusted kind, and never moves the urgent move', () => {
    const byTaps = rankBySignals(moves(), trustAdds());
    expect(byTaps.map((m) => m.id)).toEqual(['urgent', 'add', 'other', 'cut']);
    const stats = outcomeStats(cases([win('a', { month: 1 }), win('b', { month: 3 }), win('c', { month: 5 })]), { net: NET, asOf: ASOF });
    const out = rankByOutcomes(byTaps, stats);
    expect(out.map((m) => m.id)).toEqual(['urgent', 'cut', 'add', 'other']);
    expect(out[0]).toBe(byTaps[0]);
    expect(out[1].learnedResult).toMatchObject({ kind: 'held', reads: 3, held: 3, meanShare: 0.01 });
    expect(out[1].learnedResult.text).toMatch(/3 of 3 labor cuts held up/);
  });

  it('never moves urgent, looped, flagged or record-ranked moves', () => {
    const list = [
      { id: 'cut1', topic: 'labor', title: 'Trim a cook', urgent: true },
      { id: 'cut2', topic: 'labor', title: 'Trim a busser', loop: true },
      { id: 'cut3', topic: 'labor', title: 'Trim a host', learned: { kind: 'worked' } },
      { id: 'x', topic: 'menu', title: 'Rename a dish' },
      { id: 'cut4', topic: 'labor', title: 'Trim one server' },
    ];
    const stats = outcomeStats(cases([win('a', { month: 1 }), win('b', { month: 3 }), win('c', { month: 5 })]), { net: NET, asOf: ASOF });
    const out = rankByOutcomes(list, stats);
    expect(out.slice(0, 3)).toEqual(list.slice(0, 3));
    expect(out.map((m) => m.id)).toEqual(['cut1', 'cut2', 'cut3', 'cut4', 'x']);
  });

  it('sinks a kind that mostly broke guardrails', () => {
    const stats = outcomeStats(cases([1, 3, 5].map((m, i) => win(`r${i}`, { month: m, status: 'reversed', point: -100 }))), { net: NET, asOf: ASOF });
    const out = rankByOutcomes(moves(), stats);
    expect(out.map((m) => m.id)).toEqual(['urgent', 'add', 'other', 'cut']);
    const list = [moves()[3], moves()[1], moves()[2]];
    expect(rankByOutcomes(list, stats).map((m) => m.id)).toEqual(['add', 'other', 'cut']);
    expect(rankByOutcomes(list, stats)[2].learnedResult.kind).toBe('sank');
  });

  it('returns the very same array below the floor or with nothing learned', () => {
    const m = moves();
    expect(rankByOutcomes(m, {})).toBe(m);
    const two = outcomeStats(cases([win('a', { month: 1 }), win('b', { month: 3 })]), { net: NET, asOf: ASOF });
    expect(rankByOutcomes(m, two)).toBe(m);
  });
});

describe('what Sous says', () => {
  it('says nothing below the floor', () => {
    expect(outcomeFact({})).toBeNull();
    expect(outcomeFact(outcomeStats(cases([win('a', { month: 1 })]), { net: NET, asOf: ASOF }))).toBeNull();
  });

  it('names the kind that held up, calls verified results Observed and never says savings', () => {
    const f = outcomeFact(outcomeStats(cases([win('a', { month: 1 }), win('b', { month: 3 }), win('c', { month: 5 })]), { net: NET, asOf: ASOF }));
    expect(f).toMatchObject({ id: 'learn:outcomes', topic: 'track', label: 'What made money here', go: 'consultants' });
    expect(f.say).toBe('Labor cuts work here: 3 of 3 held up. I offer them first.');
    expect(f.text).toMatch(/1\.0% of weekly sales \(Observed, from verified tests\)/);
    expect(f.text + f.say + f.todo).not.toMatch(/saving/i);
    expect(f.todo).toBeTruthy();
    expect(numbersOk(f.say, f.text)).toBe(true);
  });

  it('does not call a mix of verified and pointed-the-right-way results Observed', () => {
    const f = outcomeFact(outcomeStats(cases([win('a', { month: 1 }), win('b', { month: 3 }), win('c', { month: 5, status: 'reversed', point: 100 })]), { net: NET, asOf: ASOF }));
    expect(f.text).not.toMatch(/Observed/);
  });
});

describe('the sample', () => {
  it('learns nothing from the sample rooms and leaves every order as it was', () => {
    for (const id of Object.keys(SEED.rooms)) {
      const d = deriveRoom(SEED, id);
      const stats = outcomeStats(casesFrom(d, { windows: [] }), { net: d.week.net, asOf: ASOF });
      expect(stats).toEqual({});
      const m = moves();
      expect(rankByOutcomes(m, stats)).toBe(m);
      expect(outcomeFact(stats)).toBeNull();
    }
  });
});
