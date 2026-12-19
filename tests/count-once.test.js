// Overlapping tests counted once (lib/data/count-once.js).
import { describe, expect, it } from 'vitest';
import { countOnce, sameDays, sharesMoney, spanOf } from '../lib/data/count-once.js';
import { beforeReversal } from '../lib/data/billing.js';

const win = (o) => ({ id: 'a', roomId: 'oak', metric: 'otMinutes', dish: null, startedAt: '2026-10-01', guard: {}, status: 'verified', bookedCents: 400, ...o });

describe('counted once', () => {
  it('the days a test measured: 28 from its start, or to its own close day', () => {
    expect(spanOf(win())).toEqual({ from: '2026-10-01', to: '2026-10-29' });
    expect(spanOf(win({ guard: { closeDay: '2026-10-15' } }))).toEqual({ from: '2026-10-01', to: '2026-10-15' });
    expect(spanOf({})).toBeNull();
  });
  it('the same money: the same metric, a dish inside the menu, overtime inside server-hours; never another room or another dish', () => {
    expect(sharesMoney(win(), win({ id: 'b' }))).toBe(true);
    expect(sharesMoney(win(), win({ id: 'b', metric: 'idleServerHours' }))).toBe(true);
    expect(sharesMoney(win({ metric: 'dishMargin', dish: 'ribeye' }), win({ id: 'b', metric: 'menuMargin' }))).toBe(true);
    expect(sharesMoney(win({ metric: 'dishMargin', dish: 'ribeye' }), win({ id: 'b', metric: 'dishMargin', dish: 'salmon' }))).toBe(false);
    expect(sharesMoney(win(), win({ id: 'b', roomId: 'bk' }))).toBe(false);
    expect(sharesMoney(win(), win({ id: 'b', metric: 'exceptionDollars' }))).toBe(false);
  });
  it('the same days', () => {
    expect(sameDays(win(), win({ id: 'b', startedAt: '2026-10-29' }))).toBe(true);
    expect(sameDays(win(), win({ id: 'b', startedAt: '2026-10-30' }))).toBe(false);
  });
  it('books only what it measured above the earlier verified tests, never below zero; one alone is unchanged', () => {
    const others = [win({ id: 'b', bookedCents: 150 }), win({ id: 'c', metric: 'idleServerHours', bookedCents: 100 }), win({ id: 'd', status: 'reversed', bookedCents: 0 }), win({ id: 'e', roomId: 'bk', bookedCents: 999 })];
    expect(countOnce(win(), 400, others)).toEqual({ bookedCents: 150, measuredCents: 400, with: ['b', 'c'], heldCents: 250 });
    expect(countOnce(win(), 200, others).bookedCents).toBe(0);
    expect(countOnce(win(), 400, [])).toEqual({ bookedCents: 400, measuredCents: 400, with: [], heldCents: 0 });
  });
  it('a reversed result counted once credits back only what it had booked', () => {
    expect(beforeReversal({ lowCents: 400 })).toBe(400);
    expect(beforeReversal({ lowCents: 400, guard: { countedOnce: { measuredCents: 400, heldCents: 250 } } })).toBe(150);
    expect(beforeReversal({ lowCents: -50 })).toBe(0);
  });
});
