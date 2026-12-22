/**
 * The demand layer: marketing that runs the operation. Pure; the browser,
 * the server and Sous all read it.
 *
 * Coversight's marketing does one thing: shape demand to fit the operation.
 * It reads the room's own seatings (when guests came, how full the room got,
 * who waited), its menu and its supplier prices, and makes two kinds of move:
 *
 *   shift  A rush turns guests away or makes them wait while an hour next to
 *          it, in the same service, has seats free. Move some guests from the
 *          rush into that hour (take bookings there first, a small perk for
 *          tables seated early). The line runs steadier and fewer guests wait.
 *   fill   An hour runs well below the room's own usual for that hour. Bring
 *          some guests back with one offer aimed at that stretch only, never
 *          past the room's usual for those hours, so the staff it already
 *          schedules for a normal night can serve them.
 *
 * Guardrails, always: an offer never lands in a rush hour; a dish whose
 * supplier price is rising is never the offer (dealPicks leaves those out);
 * a fill never aims past the room's usual covers for those hours; and nothing
 * is ever sent. A person approves and sends the draft from their own tools.
 *
 * Every figure comes from the derived room. A guest count is Modeled from
 * the room's seatings; money is Estimated and is "potential" until a test on
 * the room's own data shows it (docs/BRAIN.md: a change the data does not
 * show is never a held result).
 */
import { money } from './model.js';
import { dealPicks } from './page/menu-deals.js';
import { learn } from './page/menu-lab.js';
import { DAY_NAME, DOWS, hourLabel, hourRange } from './page/throughput.js';

export const DEMAND_VERSION = 'demand-1';
/** An hour is a rush when at least this share of its 15-minute stretches had every table taken... */
export const RUSH_FULL = 0.25;
/** ...or when this many parties were waiting on average. */
export const RUSH_WAIT = 0.5;
/** An hour is a lull when its guests are below this share of the room's usual for that hour. */
export const LULL_SHARE = 0.8;
/** A fill aims this far back toward the usual, never past it. */
export const FILL_SHARE = 0.5;
/** The usual for an hour must be at least this many guests for a lull there to mean anything. */
export const MIN_USUAL = 3;
/**
 * A lull must show on every week of the window, not just on average. On real
 * sales (24 stores, 2003-13, 2026-12-10) an average-only lull from 28 days was
 * still a lull the next 4 weeks 55% of the time; one low every week, 81%.
 */
export const LULL_EVERY_WEEK = true;
/** Fewer weeks than this seen for an hour and no lull is called there. */
export const LULL_MIN_WEEKS = 3;
/** The smallest move worth a manager's time, in guests a week. */
export const MIN_GUESTS = 4;
/** Services the layer reads: [from, to) in hours, as the Service page splits the day. */
export const MEAL_HOURS = { lunch: [11, 15], dinner: [17, 22] };

const sum = (xs) => xs.reduce((s, x) => s + x, 0);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return 0;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mealOf = (h) => Object.entries(MEAL_HOURS).find(([, [a, b]]) => h >= a && h < b)?.[0] || null;
const $ = (n) => money(Math.round(n));

/**
 * Every open service hour of the room's usual week, marked rush, steady or lull.
 * @param {any} d a derived room (deriveRoom)
 */
export function demandMap(d) {
  const t = d?.tables;
  if (!t?.ready) return { ready: false, version: DEMAND_VERSION, why: t?.why || 'The demand map needs dine-in checks with a time and a table.' };
  const usualOf = {};
  for (const dow of DOWS) for (const h of t.usual[dow] || []) (usualOf[h.hour] ??= []).push(h.covers);
  const cells = [];
  for (const dow of DOWS) {
    for (const h of t.usual[dow] || []) {
      const meal = mealOf(h.hour);
      if (!meal) continue;
      const usual = median(usualOf[h.hour] || []);
      const rush = h.fullShare >= RUSH_FULL || h.waiting >= RUSH_WAIT;
      const weeks = Array.isArray(h.weekly) ? h.weekly : null;
      const steadyLow = !LULL_EVERY_WEEK || !weeks || (weeks.length >= LULL_MIN_WEEKS && weeks.every((x) => x < LULL_SHARE * usual));
      const lull = !rush && usual >= MIN_USUAL && h.covers < LULL_SHARE * usual && steadyLow;
      cells.push({
        dow, hour: h.hour, meal, label: hourLabel(h.hour),
        state: rush ? 'rush' : lull ? 'lull' : 'steady',
        covers: h.covers, usual, seatUse: h.seatUse, fullShare: h.fullShare, waiting: h.waiting,
      });
    }
  }
  const count = (s) => cells.filter((c) => c.state === s).length;
  return {
    ready: true, version: DEMAND_VERSION,
    source: t.source, days: t.days, from: t.from, last: t.last,
    seats: t.seats, turn: t.kpis.turn, flow: t.bestFlow, checkGuest: t.kpis.checkGuest, party: t.kpis.party, cmRate: t.cmRate,
    hours: [...new Set(cells.map((c) => c.hour))].sort((a, b) => a - b),
    cells, rush: count('rush'), lull: count('lull'), steady: count('steady'),
  };
}

/** Runs of neighbouring hours in one day and service that share a state. */
function stretches(map, state) {
  const out = [];
  for (const dow of DOWS) {
    for (const meal of Object.keys(MEAL_HOURS)) {
      const hs = map.cells.filter((c) => c.dow === dow && c.meal === meal).sort((a, b) => a.hour - b.hour);
      let run = [];
      const close = () => { if (run.length) out.push({ dow, meal, from: run[0].hour, to: run[run.length - 1].hour, cells: run }); run = []; };
      for (const c of hs) {
        if (c.state === state && (!run.length || c.hour === run[run.length - 1].hour + 1)) run.push(c);
        else { close(); if (c.state === state) run.push(c); }
      }
      close();
    }
  }
  return out;
}

/** What the menu offers for a perk or a fill: dealPicks, so a dish whose cost is rising is never one. */
function offersOf(d) {
  try {
    const { picks } = dealPicks(d, learn(d));
    return {
      bundle: picks.find((p) => p.kind === 'bundle') || null,
      perk: picks.find((p) => p.kind === 'threshold')?.dish || picks.find((p) => p.kind === 'comeback')?.dish || null,
    };
  } catch {
    return { bundle: null, perk: null };
  }
}

/**
 * The move out of a rush: the rush stretch whose guests have the most room to
 * go to in an hour next to it, same day and service.
 * @param {ReturnType<typeof demandMap>} map @param {any} d
 */
export function shiftMove(map, d) {
  if (!map?.ready || !map.turn || map.flow == null) return null;
  // The most guests an hour takes at the room's own best flowing pace (fullest it ran with nobody waiting).
  const cap = (map.flow / 100) * map.seats * (60 / map.turn);
  const perHour = (c) => Math.max(0, cap - c.covers);
  // Guests who arrived while every table was taken: the ones a rush makes wait.
  const crowdOf = (c) => c.covers * c.fullShare;
  let best = null;
  for (const st of stretches(map, 'rush')) {
    const crowd = sum(st.cells.map(crowdOf));
    const near = map.cells.filter((c) => c.dow === st.dow && c.meal === st.meal && c.state !== 'rush' && (c.hour === st.from - 1 || c.hour === st.from - 2 || c.hour === st.to + 1))
      .map((c) => ({ c, room: perHour(c) })).sort((a, b) => b.room - a.room)[0];
    if (!near) continue;
    const guests = Math.floor(Math.min(crowd, near.room));
    if (guests < MIN_GUESTS) continue;
    if (!best || guests > best.guests) best = { st, into: near.c, guests };
  }
  if (!best) return null;
  const { st, into, guests } = best;
  const crowd = sum(st.cells.map(crowdOf)) || 1;
  const inRush = new Set(st.cells.map((c) => c.hour));
  // Target: in the rush, only the guests who came while a table was free (nobody waits); elsewhere, the room's best flowing pace.
  const rows = map.cells.filter((c) => c.dow === st.dow && c.meal === st.meal).sort((a, b) => a.hour - b.hour).map((c) => ({
    hour: c.hour, now: c.covers, target: inRush.has(c.hour) ? c.covers - crowdOf(c) : cap,
    call: inRush.has(c.hour) ? c.covers - guests * (crowdOf(c) / crowd) : c.hour === into.hour ? c.covers + guests : null,
  }));
  const perk = offersOf(d).perk;
  const tables = Math.max(1, Math.round(guests / (map.party || 2)));
  const perkCost = perk ? tables * perk.cost : null;
  const when = `${DAY_NAME[st.dow]} ${hourRange(st.from, st.to)}`;
  const early = into.hour < st.from;
  const intoWhen = `${hourRange(into.hour, into.hour)}`;
  return {
    kind: 'shift', id: `shift:${st.dow}:${st.from}-${st.to}`, dow: st.dow, meal: st.meal, from: st.from, to: st.to, into: into.hour,
    when, intoWhen, guests, tables, rows, perk: perk ? { key: perk.key, name: perk.name, cost: perk.cost } : null, perkCost,
    claim: 'mod',
    title: `Move about ${guests} guests from ${when} to ${intoWhen}`,
    why: `${when} fills up and guests wait, while ${intoWhen} has seats free on a usual ${DAY_NAME[st.dow]}.`,
    how: `Offer ${early ? 'early' : 'late'} tables first when people book, and quote the real wait at the door.${perk ? ` Free ${perk.name.toLowerCase()} for tables seated ${early ? `by ${hourLabel(into.hour + 1)}` : `from ${hourLabel(into.hour)}`} costs about ${money(perkCost, { cents: perkCost % 1 !== 0 })} a week in food.` : ''}`,
  };
}

/**
 * The fill: the lull stretch furthest below the room's usual, aimed halfway
 * back to the usual, with one offer from the menu.
 * @param {ReturnType<typeof demandMap>} map @param {any} d
 */
export function fillMove(map, d) {
  if (!map?.ready) return null;
  let best = null;
  for (const st of stretches(map, 'lull')) {
    const gap = sum(st.cells.map((c) => c.usual - c.covers));
    if (!best || gap > best.gap) best = { st, gap };
  }
  if (!best) return null;
  const guests = Math.floor(best.gap * FILL_SHARE);
  if (guests < MIN_GUESTS) return null;
  const { st } = best;
  const inLull = new Set(st.cells.map((c) => c.hour));
  const rows = map.cells.filter((c) => c.dow === st.dow && c.meal === st.meal).sort((a, b) => a.hour - b.hour).map((c) => ({
    hour: c.hour, now: c.covers, target: c.usual, call: inLull.has(c.hour) ? c.covers + (c.usual - c.covers) * FILL_SHARE : null,
  }));
  const offer = offersOf(d).bundle;
  /* One model with Deals (teardown P2-14): the offer's free plates are a cost. Every guest in the stretch who takes it
     (the deal's own take-up, of the new guests and the ones who came anyway) gets one plate at its food cost. */
  const takeUp = offer?.econ?.takeUp ?? 0.3;
  const freeCost = offer?.econ?.freeCost ?? 0;
  const gross = guests * (map.checkGuest || 0) * (map.cmRate || 0);
  const cost = offer ? (guests + sum(st.cells.map((c) => c.covers))) * takeUp * freeCost : 0;
  const worth = gross - cost;
  const when = `${DAY_NAME[st.dow]} ${hourRange(st.from, st.to)}`;
  const usual = Math.round(sum(st.cells.map((c) => c.usual)));
  const now = Math.round(sum(st.cells.map((c) => c.covers)));
  return {
    kind: 'fill', id: `fill:${st.dow}:${st.from}-${st.to}`, dow: st.dow, meal: st.meal, from: st.from, to: st.to,
    when, guests, usual, now, worth, rows, value: worth > 0 ? $(worth) : null, unit: offer ? 'potential a week, after the offer’s cost' : 'potential a week, before any offer’s cost', claim: 'est', gross, cost,
    offer: offer ? { id: offer.id, title: offer.econ?.title || offer.dish.name, dish: offer.dish.key, kept: offer.econ?.kept ?? null } : null,
    title: `Fill ${when} with about ${guests} more guests`,
    why: `${when} usually gets about ${now} guests. The same hours on a usual day of your week get about ${usual}.`,
    how: `${offer ? `Run “${offer.econ?.title || offer.dish.name}” for ${when} only` : `Run one offer for ${when} only`}, with its own discount button in the POS so every use is counted. Never on a busy night.`,
  };
}

/** A demand move as a task: the Tables page shows it and the server writes the task from it (server/tasks.ts), so the two agree. */
export const demandTask = (move) => ({
  id: `demand:${move.id}`, title: move.title, system: 'Guests',
  diff: move.kind === 'fill'
    ? [[`Guests, ${move.when}`, `about ${move.now}`, `about ${move.now + move.guests}`]]
    : [[`Guests, ${move.when}`, 'too many, some wait', `about ${move.guests} fewer`], [`Guests, ${move.intoWhen}`, 'seats free', `about ${move.guests} more`]],
});

/** The layer's checks for the Tables specialist (lib/ai/playbook.js): each found, clear or needs, like every line check. */
const CHECKS_OF = new WeakMap();
export function demandChecks(d) {
  if (d && typeof d === 'object' && CHECKS_OF.has(d)) return CHECKS_OF.get(d);
  const out = demandChecksOf(d);
  if (d && typeof d === 'object') CHECKS_OF.set(d, out);
  return out;
}
function demandChecksOf(d) {
  const map = demandMap(d);
  if (!map.ready) return [{ id: 'demand', name: 'When guests come against the room you have', status: 'needs', text: 'The demand map reads when guests came and how full the room got.', needs: 'Dine-in checks with a time and a table number (Toast’s sync or order export)', needsGo: 'sources' }];
  const shift = shiftMove(map, d);
  const fill = fillMove(map, d);
  const sample = map.source === 'sample' ? ' (modeled from the sample floor)' : '';
  return [
    {
      id: 'demand:shift', name: 'Guests moved out of the rush', tags: 'marketing demand', do: shift?.title, status: shift ? 'found' : 'clear', claim: 'mod', weight: shift ? shift.guests * 10 : 0,
      text: shift ? `${shift.why} That is about ${shift.guests} guests to move${sample}.` : `No rush on a usual week is turning guests away while the hour next to it has seats${sample}.`,
      how: shift?.how || '',
      say: shift ? `${shift.when} gets too full. Move about ${shift.guests} guests to ${shift.intoWhen}.` : undefined,
      todo: shift ? 'Offer the earlier tables first when people book.' : undefined,
      demand: shift,
    },
    {
      id: 'demand:fill', name: 'Quiet hours filled with one aimed offer', tags: 'marketing demand', do: fill?.title, status: fill ? 'found' : 'clear', claim: 'est', weight: fill ? fill.worth : 0,
      value: fill?.value ?? null, unit: fill ? fill.unit : '',
      text: fill ? `${fill.why} Bringing about ${fill.guests} guests back is worth about ${fill.value} a week before the offer’s cost, estimated${sample}.` : `No service runs far below the room’s own usual${sample}.`,
      how: fill?.how || '',
      say: fill ? `${fill.when} runs quiet. One offer there could bring about ${fill.guests} guests back.` : undefined,
      todo: fill ? 'Approve the offer for those hours only.' : undefined,
      demand: fill,
    },
  ];
}
