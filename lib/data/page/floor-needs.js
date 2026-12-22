/**
 * What a weekday's services need on the floor, from the room's own hours. Pure: the Labor page draws it and Sous
 * answers from it ("How many people do I need Friday night?"), so both give one answer.
 */
import { measuredServiceRate } from '../levers.js';
import { dayName as fullDay, DAYS, hour24, hourLabel, sampleServices } from './labour.js';
import { isServer, mealOf, servicePlan } from './service.js';

/**
 * Tonight's staffing plan from the room's own Toast data: for today's weekday,
 * the typical covers and servers on the floor each hour over the recent same
 * weekdays. Servers needed are Service's (sized for the busiest of those weeks).
 */
export function tonightPlan(room, dayName) {
  const L = room.levers || {};
  /* Guests by hour typed on Data are the room's own history: read before Toast's, as Service does (allServiceHours). */
  const hand = room.serviceOwn?.hours?.length ? room.serviceOwn.hours : null;
  const src = hand || L.serviceHours || [];
  const rate = measuredServiceRate(src)?.coversPerServerHour;
  const rows = src.filter((h) => h.day === dayName && h.servers != null);
  if (!rate || !rows.length) return null;
  /* Servers needed come from Service's own plan for that hour's lunch or dinner (servicePlan without
     Covercast: the busiest recent week, at that service's pace), so Labor and Service never give two
     answers for one hour (release record F60). */
  const svc = { lunch: servicePlan(room, dayName, null, 'lunch'), dinner: servicePlan(room, dayName, null, 'dinner') };
  const hours = [...new Set(rows.map((h) => h.hour))].sort((a, b) => a - b).map((hour) => {
    const hs = rows.filter((h) => h.hour === hour);
    const covers = hs.reduce((t, h) => t + h.covers, 0) / hs.length;
    const servers = hs.reduce((t, h) => t + h.servers, 0) / hs.length;
    const planned = svc[mealOf(hour)]?.hours.find((x) => x.hour === hour) ?? null;
    const need = planned?.need ?? Math.max(1, Math.ceil(Math.max(...hs.map((h) => h.covers)) / rate));
    return { hour, covers: Math.round(covers), servers: Math.round(servers * 10) / 10, need, idle: Math.max(0, Math.round(servers) - need), weeks: hs.length };
  });
  // The first hour from which every later hour has a spare server: cut one from there to close.
  let cutFrom = null;
  for (let i = hours.length - 1; i >= 0 && hours[i].idle >= 1; i--) cutFrom = hours[i].hour;
  const idleHours = cutFrom == null ? 0 : hours.filter((h) => h.hour >= cutFrom).length;
  /* A typed room's wage is the average of the server rates on its own schedule; a POS room's is its
     servers' average pay. Unknown stays unknown: never a default rate. */
  const rates = hand ? (room.shifts || []).filter((r) => isServer(r.role) && Number.isFinite(r.rate) && r.rate > 0).map((r) => r.rate) : [];
  const wage = hand ? (rates.length ? Math.round((rates.reduce((a, b) => a + b, 0) / rates.length) * 100) / 100 : null) : L.serverWage ?? null;
  return { rate, hours, cutFrom, idleHours, wage };
}

/**
 * Each weekday's lunch and dinner at its busiest: the servers it needs, at what hour, and how many are usually on.
 * @param {any} room an applied room
 * @returns {{ day: string, name: string, meals: { meal: 'lunch' | 'dinner', need: number, at: string, on: number, weeks: number | null }[] }[]}
 */
export function floorNeeds(room) {
  // The sample writes its hours on a 12-hour clock (4 is 4 PM); an own room's are on the 24-hour one.
  const own = !!(room?.fromToast || room?.ownBase);
  const sample = own ? [] : sampleServices(room?.labour);
  return DAYS.map((day) => {
    const L = own ? null : room?.labour?.[sample.find((x) => x.day === day)?.key];
    const hours = own ? tonightPlan(room, day)?.hours ?? [] : (L?.hours ?? []).map((h, i) => ({ hour: hour24(hourLabel(h)) ?? h, need: L.need[i], servers: L.sched[i], weeks: null }));
    const meals = /** @type {const} */ (['lunch', 'dinner']).map((meal) => {
      const top = hours.filter((h) => mealOf(h.hour) === meal).reduce((a, h) => (!a || h.need > a.need ? h : a), null);
      return top && { meal, need: top.need, at: hourLabel(top.hour), on: Math.round(top.servers), weeks: top.weeks };
    }).filter(Boolean);
    return { day, name: fullDay(day), meals };
  }).filter((x) => x.meals.length);
}
