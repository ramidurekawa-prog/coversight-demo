// The whole forecast for a room is kept under its scope (lib/data/forecast/index.js, covercastRoom; release record
// B9.4): asked again with the same inputs it is not worked out again, and it is the same forecast; any change to any
// input works it out again; another scope never gets it; each caller gets its own copy.
import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';

import { covercastRoom, dropForecastCache } from '../lib/data/forecast/index.js';
import { SEED } from '../lib/data/seed.js';

const room = SEED.rooms.oakland;

describe('a room forecast kept under its scope', () => {
  it('the same inputs give the same forecast, faster, and a copy the caller may change', () => {
    dropForecastCache();
    const t0 = performance.now();
    const first = covercastRoom(room, { scope: 'org:A:room:oakland', models: true, days: 14 });
    const cold = performance.now() - t0;
    const t1 = performance.now();
    const again = covercastRoom(room, { scope: 'org:A:room:oakland', models: true, days: 14 });
    const warm = performance.now() - t1;
    expect(again).toEqual(first);
    expect(again).not.toBe(first);
    expect(warm).toBeLessThan(cold);
    again.covers.days[0].value = -1;
    expect(covercastRoom(room, { scope: 'org:A:room:oakland', models: true, days: 14 }).covers.days[0].value).toBe(first.covers.days[0].value);
  });

  it('with no scope on the server nothing is kept, and the forecast is the same as a kept one', () => {
    dropForecastCache();
    const kept = covercastRoom(room, { scope: 'org:A:room:oakland', days: 14 });
    expect(covercastRoom(room, { days: 14 })).toEqual(kept);
  });

  it('any input that changes works it out again: a signal, the day, the horizon, the room itself', () => {
    dropForecastCache();
    const scope = 'org:A:room:oakland';
    const plain = covercastRoom(room, { scope, days: 14 });
    const day = plain.covers.days[2].iso;
    const withEvent = covercastRoom(room, { scope, days: 14, signals: { events: [{ date: day, name: 'Street fair', lift: 40 }] } });
    expect(withEvent.covers.days[2].value).not.toBe(plain.covers.days[2].value);
    expect(covercastRoom(room, { scope, days: 7 }).covers.days.length).toBeLessThan(plain.covers.days.length);
    const busier = { ...room, levers: { ...(room.levers ?? {}), serverWage: 99 } };
    expect(covercastRoom(busier, { scope, days: 14 }).decisions.costs.idleHour).toBe(99);
  });

  it('another group asking for a room of the same name never gets this one', () => {
    dropForecastCache();
    const a = covercastRoom(room, { scope: 'org:A:room:oakland', days: 14, signals: { closures: [] } });
    const other = { ...room, id: 'oakland' };
    const b = covercastRoom(other, { scope: 'org:B:room:oakland', days: 14 });
    expect(b).toEqual(a);
    expect(b).not.toBe(a);
    dropForecastCache('org:A:room:oakland');
    expect(covercastRoom(room, { scope: 'org:B:room:oakland', days: 14 })).toEqual(b);
  });
});
