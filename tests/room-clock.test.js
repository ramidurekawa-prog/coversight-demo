// One "now" for a room, browser and server alike (simulated user test #12):
// the sample runs at its own moment, the moment the top bar shows, until real
// dates are typed in; a room on its own data runs on the real clock.
import { describe, expect, it } from 'vitest';
import { NOW } from '../lib/data/seed.js';
import { SEED } from '../lib/data/seed.js';
import { onRealClock, roomNow, sampleNow } from '../lib/data/room-clock.js';
import { ownDataset } from './helpers/own-rooms.js';

const AT = new Date('2026-12-08T20:00:00Z');

describe('room clock', () => {
  it('the sample reads its own moment, never the computer’s date', () => {
    const room = SEED.rooms.oakland;
    expect(onRealClock(room)).toBe(false);
    expect(roomNow(room, AT)).toEqual(sampleNow());
    expect(sampleNow()).toMatchObject({ date: NOW.iso, day: 'Tue', minutes: 19 * 60 + 15 });
  });
  it('a room on its own data reads the real clock in its time zone', () => {
    const room = ownDataset({}).rooms.oakland;
    expect(onRealClock(room)).toBe(true);
    expect(roomNow(room, AT, 'America/Los_Angeles')).toMatchObject({ date: '2026-12-08', minutes: 12 * 60 });
  });
  it('the sample with a schedule typed in runs on the real clock, so the typed dates line up', () => {
    const room = { ...SEED.rooms.oakland, shifts: [{ date: '2026-12-08' }] };
    expect(onRealClock(room)).toBe(true);
    expect(roomNow(room, AT, 'America/Los_Angeles').date).toBe('2026-12-08');
  });
});
