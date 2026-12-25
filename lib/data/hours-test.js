/**
 * Proving a change made for a stretch of hours, an offer that fills a quiet one
 * or tables turned faster in a rush: what those hours leave the room in a week
 * after food, read from the room's own seatings (when each
 * party sat, how many, and what they paid after any discount, so an offer's
 * price is already in the figure). Minutes saved are never the proof: a faster
 * table is worth only the guests it seats.
 *
 * Rules, each one erring against the claim:
 *  - Guests who only moved from the rest of that day are no gain: whatever the
 *    rest of the day falls short of its usual is taken off.
 *  - The comparison is the same clock hours on the room's other days. A rise
 *    there is taken out of the result; a fall is never credited to the change.
 *  - Food is a plate cost per guest, frozen with the usual figures when the
 *    test starts, so a deep discount still carries its whole plate.
 *  - A week the room did not open that day is no reading.
 *
 * Pure. lib/data/readers.js reads the series; server/proof.ts freezes the basket.
 */
const DAY = 864e5;
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const sum = (a) => a.reduce((t, x) => t + x, 0);
const mean = (a) => (a.length ? sum(a) / a.length : null);
const r2 = (x) => Math.round(x * 100) / 100;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const at = (d) => Date.parse(`${d}T00:00:00Z`);

/** The stretch a test is on, as the test keeps it ("Tue 15-17": 3 pm through the 5 pm hour). */
export const stretchKey = (s) => `${s.dow} ${s.from}-${s.to}`;
export function stretchOf(key) {
  const m = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (\d{1,2})-(\d{1,2})$/.exec(String(key ?? ''));
  return m && +m[2] <= +m[3] && +m[3] <= 23 ? { dow: m[1], from: +m[2], to: +m[3] } : null;
}
const clock = (h) => `${h % 12 || 12} ${h % 24 < 12 ? 'am' : 'pm'}`;
export const stretchSay = (key) => { const s = stretchOf(key); return s ? `${s.dow} ${clock(s.from)} to ${clock((s.to + 1) % 24)}` : String(key ?? ''); };

/** Seatings by business day: a party sat before 4 am belongs to the night before. */
function partiesOf(room, own) {
  if (own && !(room?.leversOwn || []).includes('seatings')) return [];
  return (room?.levers?.seatings?.rows || []).map(([date, minute, , guests, amount]) => {
    const day = minute < 240 ? iso(at(date) - DAY) : date;
    return { day, dow: DOW[new Date(at(day)).getUTCDay()], hour: Math.floor(minute / 60), guests, amount };
  });
}
/** What a guest's food costs: the menu's food cost share of sales, from costed dishes only. Null below 90% of sales costed. */
function foodShare(room) {
  const items = (room?.menu || []).filter((m) => !m.balancing && m.units > 0 && m.price > 0);
  const known = items.filter((m) => Number.isFinite(m.cost) && !m.costEstimated);
  const all = sum(items.map((m) => m.price * m.units)), priced = sum(known.map((m) => m.price * m.units));
  return all > 0 && priced / all >= 0.9 ? sum(known.map((m) => m.cost * m.units)) / priced : null;
}

/** What a test freezes: the stretch, the rest of that day's usual takings, and a guest's plate cost. Null when the room can't be read. */
export function hoursBasket(room, key, start, { own = false } = {}) {
  const s = stretchOf(key), share = foodShare(room);
  if (!s || !start || share == null) return null;
  const parties = partiesOf(room, own).filter((p) => p.day <= start && p.day > iso(at(start) - 28 * DAY));
  const guests = sum(parties.map((p) => p.guests));
  if (!guests) return null;
  const rest = new Map();
  for (const p of parties.filter((x) => x.dow === s.dow)) rest.set(p.day, (rest.get(p.day) || 0) + (p.hour >= s.from && p.hour <= s.to ? 0 : p.amount));
  if (rest.size < 2) return null;
  const others = mean(othersIn(room, s, own, weeksBack(start)).map((w) => w.per));
  return { start, ...s, others: others == null ? null : r2(others), plate: r2((share * sum(parties.map((p) => p.amount))) / guests), share: Math.round(share * 1e4) / 1e4, rest: r2(mean([...rest.values()])) };
}

const weeksBack = (end) => [3, 2, 1, 0].map((k) => iso(at(end) - k * 7 * DAY));
const inWeek = (p, weekEnd) => p.day <= weekEnd && p.day > iso(at(weekEnd) - 7 * DAY);

/** What the stretch left after food each week, less what the rest of that day lost. @returns {{ weekEnd: string, value: number }[]} oldest first */
export function hoursSeries(room, basket, end, { own = false } = {}) {
  if (!basket || !end) return [];
  const parties = partiesOf(room, own).filter((p) => p.dow === basket.dow);
  return weeksBack(end).flatMap((weekEnd) => {
    const day = parties.filter((p) => inWeek(p, weekEnd));
    if (!day.length) return [];
    const here = day.filter((p) => p.hour >= basket.from && p.hour <= basket.to);
    const kept = sum(here.map((p) => p.amount)) - sum(here.map((p) => p.guests)) * basket.plate;
    const lost = weekEnd <= basket.start ? 0 : Math.max(0, basket.rest - sum(day.filter((p) => !here.includes(p)).map((p) => p.amount))) * (1 - basket.share);
    return [{ weekEnd, value: r2(kept - lost) }];
  });
}

/** Guests a day in the stretch's clock hours on the room's other days, for the weeks given. */
function othersIn(room, s, own, weekEnds) {
  const others = partiesOf(room, own).filter((p) => p.dow !== s.dow);
  return weekEnds.flatMap((weekEnd) => {
    const wk = others.filter((p) => inWeek(p, weekEnd)), days = new Set(wk.map((p) => p.day)).size;
    const guests = sum(wk.filter((p) => p.hour >= s.from && p.hour <= s.to).map((p) => p.guests));
    return days && guests ? [{ weekEnd, per: guests / days }] : [];
  });
}

/** The same hours on the other days against their frozen usual (100). After the start a fall reads as 100: it is never credited to the change. */
export function hoursControl(room, basket, end, { own = false } = {}) {
  if (!basket?.others || !end) return [];
  return othersIn(room, basket, own, weeksBack(end)).map((w) => ({ weekEnd: w.weekEnd, value: r2((w.weekEnd > basket.start ? Math.max(1, w.per / basket.others) : w.per / basket.others) * 100) }));
}
