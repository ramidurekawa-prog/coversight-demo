// The Lever math overstaff reads the one schedule Labor and Service plan with
// (servicePlan), whichever lane the hours came from: typed on Data, Toast, or
// the sample. A room whose hours were only typed in gets the same answer
// Labor shows, never a separate set of hours.
import { describe, expect, it } from 'vitest';
import { leverReport } from '../lib/data/levers.js';
import { servicePlan } from '../lib/data/page/service.js';
import { ownDataset } from './helpers/own-rooms.js';

// Four Fridays and four Saturdays, 5 pm to 10 pm (enough busy hours to measure a pace): Friday is busy, Saturday carries spare servers late.
const DATES = { Fri: ['2026-11-06', '2026-11-13', '2026-11-20', '2026-11-27'], Sat: ['2026-11-07', '2026-11-14', '2026-11-21', '2026-11-28'] };
const COVERS = { Fri: [30, 32, 36, 32, 30], Sat: [28, 30, 32, 14, 8] };
const rows = Object.entries(DATES).flatMap(([day, dates]) => dates.flatMap((date) => COVERS[day].map((covers, i) => ({ date, hour: `${17 + i}:00`, covers, servers: 5 }))));

const typedRoom = (wage) => {
  const ds = ownDataset({ services: rows });
  const room = ds.rooms.oakland;
  return wage ? { ...room, levers: { ...room.levers, serverWage: wage } } : room;
};
const spare = (room, day) => (servicePlan(room, day, null, 'dinner')?.hours || []).reduce((t, h) => t + h.idle, 0);

describe('the Lever math overstaff reads the one schedule', () => {
  it('a room with hours typed on Data gets the dinner Labor shows with the most spare hours, and those hours', () => {
    const room = typedRoom(18);
    expect(room.serviceOwn?.hours?.length).toBe(rows.length);
    const lab = leverReport(room).find((l) => l.key === 'labour');
    expect(lab, 'the lever reads the typed hours').toBeTruthy();
    const best = Math.max(spare(room, 'Fri'), spare(room, 'Sat'));
    expect(best).toBeGreaterThan(0);
    expect(lab.expectedUnits).toBe(best);
    expect(spare(room, 'Sat')).toBeGreaterThan(spare(room, 'Fri'));
    expect(lab.scope).toBe('Sat dinner');
    expect(lab.weekly).toBeCloseTo(best * 18, 6);
    expect(lab.rate).toBe(servicePlan(room, 'Fri', null, 'dinner').rate);
  });
  it('with no server pay on record the lever is not sized at all, never priced from nothing', () => {
    expect(leverReport(typedRoom(null)).find((l) => l.key === 'labour')).toBeUndefined();
  });
});
