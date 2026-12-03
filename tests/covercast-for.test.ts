// Release record B2.1: the kept forecast (covercastFor, server/page/service.ts)
// is shared by Today, Service, staffing, live pacing and Sous. These fail if
// the room check moves behind the cache, if a forecast worked out before a
// save is published after it, or if a save stops dropping what is kept.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { resolve: (f: unknown) => void; orgId: string; roomId: string }[] = [];
vi.mock('../server/forecast', () => ({
  loadForecast: vi.fn((_db: unknown, v: { orgId: string }, roomId: string) => new Promise((resolve) => {
    calls.push({ orgId: v.orgId, roomId, resolve: (f) => resolve({ forecast: f }) });
  })),
}));

import { clearServiceCache, covercastFor, dropCasts } from '../server/page/service';

const db = {} as never;
const NOW = new Date('2026-11-24T20:00:00Z');
const DATE = '2026-11-24';
const viewer = (orgId: string, rooms: string[] | null = null) => ({ orgId, userId: 'u', role: 'owner', rooms }) as never;
const cast = (tag: string) => ({ ready: true, tag });
const ask = (v: never, room = 'oakland', now = NOW, date = DATE) => covercastFor(db, v, room, date, now, fetch);

beforeEach(() => { clearServiceCache(); calls.length = 0; });

describe('the kept forecast for a room', () => {
  it('is worked out once, then reused for the same group, room and day', async () => {
    const first = ask(viewer('A'));
    calls[0].resolve(cast('one'));
    expect(await first).toEqual(cast('one'));
    expect(await ask(viewer('A'))).toEqual(cast('one'));
    expect(calls.length).toBe(1);
  });

  it('checks the room before the cache: a person the room is not open to gets nothing, even when it is kept', async () => {
    const first = ask(viewer('A'));
    calls[0].resolve(cast('one'));
    await first;
    expect(await ask(viewer('A', ['berkeley']))).toBeNull();
    expect(await ask(viewer('A', ['oakland']))).toEqual(cast('one'));
    expect(calls.length).toBe(1);
  });

  it('never hands one group another group’s forecast for a room with the same id', async () => {
    const a = ask(viewer('A'));
    calls[0].resolve(cast('A'));
    await a;
    const b = ask(viewer('B'));
    expect(calls.length).toBe(2);
    expect(calls[1].orgId).toBe('B');
    calls[1].resolve(cast('B'));
    expect(await b).toEqual(cast('B'));
    expect(await ask(viewer('A'))).toEqual(cast('A'));
  });

  it('a save drops what is kept, for that room only', async () => {
    const o = ask(viewer('A')); calls[0].resolve(cast('old')); await o;
    const k = ask(viewer('A'), 'berkeley'); calls[1].resolve(cast('berkeley')); await k;
    dropCasts('A', 'oakland');
    const again = ask(viewer('A'));
    expect(calls.length).toBe(3);
    calls[2].resolve(cast('new'));
    expect(await again).toEqual(cast('new'));
    expect(await ask(viewer('A'), 'berkeley')).toEqual(cast('berkeley'));
    expect(calls.length).toBe(3);
  });

  it('a save during the work wins: the forecast started before it is not kept', async () => {
    const slow = ask(viewer('A'));
    dropCasts('A', 'oakland'); // the save lands while the forecast is being worked out
    calls[0].resolve(cast('before the save'));
    await slow;
    const after = ask(viewer('A'));
    expect(calls.length).toBe(2); // not served from the cache
    calls[1].resolve(cast('after the save'));
    expect(await after).toEqual(cast('after the save'));
    expect(await ask(viewer('A'))).toEqual(cast('after the save'));
  });

  it('is worked out again on a new day and after ten minutes', async () => {
    const a = ask(viewer('A')); calls[0].resolve(cast('one')); await a;
    const nextDay = ask(viewer('A'), 'oakland', NOW, '2026-11-25');
    expect(calls.length).toBe(2);
    calls[1].resolve(cast('two')); await nextDay;
    const late = ask(viewer('A'), 'oakland', new Date(NOW.getTime() + 11 * 60_000), '2026-11-25');
    expect(calls.length).toBe(3);
    calls[2].resolve(cast('three'));
    expect(await late).toEqual(cast('three'));
  });

  it('a forecast that is not ready, or fails, is null and never a made-up number', async () => {
    const a = ask(viewer('A'));
    calls[0].resolve({ ready: false });
    expect(await a).toBeNull();
  });
});
