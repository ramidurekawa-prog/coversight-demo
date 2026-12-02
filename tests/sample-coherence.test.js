// The sample is one restaurant group, so every page that reads the same thing
// must read the same numbers: a drafted schedule starts from the schedule the
// Labor page shows, tonight's cut leaves the floor at or above its minimum, a
// trim never names hours Labor shows as short, and the written notes say where
// the short and idle hours really are.
import { describe, expect, it } from 'vitest';
import { SEED } from '../lib/data/seed.js';
import { deriveRoom, draftPlan, serviceCut, tmpl } from '../lib/data/model.js';
import { FENCE_DEFAULTS, mealOf, servicePlan } from '../lib/data/page/service.js';
import { leverReport } from '../lib/data/levers.js';
import { serverRate } from '../lib/data/forecast/index.js';

const ROOMS = Object.keys(SEED.rooms);
const D = Object.fromEntries(ROOMS.map((id) => [id, deriveRoom(SEED, id)]));
const hourOf = (label) => { const m = /^(\d{1,2})\s*(am|pm)$/i.exec(label); return (+m[1] % 12) + (m[2].toLowerCase() === 'pm' ? 12 : 0); };
const at = (svc, h) => svc.hours.map(hourOf).indexOf(h);

describe('the sample reads one schedule', () => {
  it('every drafted change starts from the schedule Labor shows, and stays at or above the minimum', () => {
    for (const id of ROOMS) {
      const dr = draftPlan(SEED.rooms[id]);
      for (const c of dr?.changes || []) {
        if (!c.day) continue; // a start-time change before the schedule's first hour
        const svc = SEED.rooms[id].labour[c.day];
        for (let h = c.at[0]; h < c.at[1]; h++) {
          const i = at(svc, h);
          expect(i, `${id} ${c.when} ${h}:00 is in the schedule`).toBeGreaterThanOrEqual(0);
          expect(svc.sched[i], `${id} ${c.when} at ${h}:00`).toBe(c.from);
          const floor = h >= 16 ? FENCE_DEFAULTS.minDinner : 2;
          expect(c.to, `${id} ${c.when} keeps the floor`).toBeGreaterThanOrEqual(Math.min(floor, c.from));
        }
        expect(c.hours, `${id} ${c.when} hours`).toBe(c.at[1] - c.at[0]);
        /* an added server goes only where the schedule is short, a cut only where it has a spare */
        for (let h = c.at[0]; h < c.at[1]; h++) {
          const i = at(svc, h);
          if (c.to > c.from) expect(svc.need[i], `${id} ${c.when} at ${h}:00 is short`).toBeGreaterThan(svc.sched[i]);
          else expect(svc.need[i], `${id} ${c.when} at ${h}:00 has a spare`).toBeLessThan(svc.sched[i]);
        }
      }
    }
  });
  it('tonight’s cut leaves at least the dinner minimum on for every hour to close', () => {
    for (const id of ROOMS) {
      const cut = serviceCut(SEED.rooms[id]);
      if (!cut) continue;
      const svc = SEED.rooms[id].labour.tue;
      const on = +SEED.rooms[id].service.tiles.find((t) => t[0] === 'Servers on')[1];
      for (let m = cut.at; m < cut.end; m += 60) {
        const i = at(svc, Math.floor(m / 60));
        expect(svc.sched[i], `${id} schedule at ${Math.floor(m / 60)}:00 holds the servers on now`).toBe(on);
        expect(svc.sched[i] - 1).toBeGreaterThanOrEqual(FENCE_DEFAULTS.minDinner);
      }
    }
  });
  it('a trim never names an hour the schedule shows as short', () => {
    for (const id of ROOMS) for (const c of D[id].candidates.filter((x) => x.trim)) {
      for (const day of c.days) {
        const svc = SEED.rooms[id].labour[day.toLowerCase()];
        if (!svc) continue;
        for (let h = c.from; h < c.to; h++) {
          const i = at(svc, h);
          if (i >= 0) expect(svc.need[i], `${id} ${c.title} at ${h}:00`).toBeLessThanOrEqual(svc.sched[i]);
        }
      }
    }
  });
  it('the week’s short and idle hours are the sum of its services, and the notes name where they are', () => {
    for (const id of ROOMS) {
      const L = SEED.rooms[id].labour;
      const svcs = Object.values(L).filter((v) => v && Array.isArray(v.sched));
      const short = svcs.reduce((t, v) => t + v.need.reduce((s, n, i) => s + Math.max(0, n - v.sched[i]), 0), 0);
      const idle = svcs.reduce((t, v) => t + v.sched.reduce((s, n, i) => s + Math.max(0, n - v.need[i]), 0), 0);
      expect(L.kpis.short, `${id} short`).toBe(short);
      expect(L.kpis.idle, `${id} idle`).toBe(idle);
      const worst = svcs.map((v) => [v.label, v.need.reduce((s, n, i) => s + Math.max(0, n - v.sched[i]), 0)]).sort((a, b) => b[1] - a[1])[0][0];
      expect(tmpl(L.note, D[id].tokens), id).toContain(worst);
    }
  });

  it('Labor’s servers needed are Service’s, hour by hour, at one pace the levers and Covercast share', () => {
    for (const id of ROOMS) {
      const room = SEED.rooms[id];
      for (const [key, svc] of Object.entries(room.labour).filter(([, v]) => v && Array.isArray(v.sched))) {
        const day = key[0].toUpperCase() + key.slice(1);
        svc.hours.forEach((label, i) => {
          const plan = servicePlan(room, day, null, mealOf(hourOf(label)));
          expect(plan.hours.find((h) => h.hour === hourOf(label)).need, `${id} ${day} ${label}`).toBe(svc.need[i]);
          expect(Math.round(plan.hours.find((h) => h.hour === hourOf(label)).servers), `${id} ${day} ${label} usually on`).toBe(svc.sched[i]);
        });
      }
      expect(serverRate(room), id).toBe(room.labour.kpis.rate);
    }
  });
  it('the Lever math overstaff names the dinner Labor shows with the most spare hours, and the same hours', () => {
    for (const id of ROOMS) {
      const room = SEED.rooms[id];
      const lever = leverReport(room).find((l) => l.key === 'labour');
      const dinnerSpare = (key) => { const v = room.labour[key]; return v.hours.reduce((t, label, i) => t + (hourOf(label) >= 16 ? Math.max(0, v.sched[i] - v.need[i]) : 0), 0); };
      const best = Math.max(...Object.keys(room.labour).filter((k) => Array.isArray(room.labour[k]?.sched)).map(dinnerSpare));
      const day = lever.scope.split(' ')[0].toLowerCase();
      expect(lever.expectedUnits, `${id} ${lever.scope}`).toBe(dinnerSpare(day));
      expect(lever.expectedUnits, id).toBe(best);
      expect(lever.weekly).toBeCloseTo(best * room.levers.serverWage, 6);
    }
  });
});
