/**
 * Misses in dollars. A call that ran low leaves the floor short (guests wait,
 * tables slow down: what a short server-hour costs, as the room says); a call
 * that ran high leaves servers idle (their pay). The two are priced apart, so
 * a room where running short hurts more can see it.
 *
 * Nothing is assumed: with no rate (covers a server handles in an hour, as
 * measured) or no costs for both sides, there is no figure. Misses on the
 * backtest's re-run calls are Simulated; logged nights are Observed. A miss
 * cost is never called savings.
 *
 * Pure: no clock, nothing random.
 */
import { serviceOfHour } from './shift-pulse.js';
import { DAY_TYPE_WORDS, SCORE_MIN } from './scorecard.js';
import { daysBetween } from './calendar.js';

const sum = (a) => a.reduce((s, x) => s + x, 0);
const r1 = (x) => Math.round(x * 10) / 10;
const okCosts = (costs) => costs?.shortHour > 0 && costs?.idleHour > 0;
const CLAIMS = new Set(['Simulated', 'Observed']);

/**
 * One night's miss in server-hours and dollars.
 * @param {{ call: number, actual: number, rate: number, costs: { shortHour: number, idleHour: number } }} a
 */
export function nightMissCost({ call, actual, rate, costs }) {
  if (!(rate > 0) || !okCosts(costs) || !Number.isFinite(call) || !Number.isFinite(actual)) return null;
  const shortHours = Math.max(0, actual - call) / rate;
  const idleHours = Math.max(0, call - actual) / rate;
  const shortCost = Math.round(shortHours * costs.shortHour);
  const idleCost = Math.round(idleHours * costs.idleHour);
  return { shortHours: r1(shortHours), idleHours: r1(idleHours), shortCost, idleCost, cost: shortCost + idleCost };
}

/**
 * Scored nights (nightlyCalls) priced. Where a night has lunch and dinner
 * on file they are priced apart (a short lunch and an idle dinner do not
 * cancel); otherwise the whole day. `claim` is the caller's: 'Simulated' for
 * the backtest's nights, 'Observed' for logged ones.
 * @param {{ iso: string, dayType: string, service: string, call: number, actual: number }[]} nights
 * @param {{ rate: number|null, costs: any, claim: 'Simulated'|'Observed' }} opt
 */
export function missCostCard(nights, { rate, costs, claim }) {
  if (!(rate > 0) || !okCosts(costs) || !CLAIMS.has(claim)) return null;
  const byIso = new Map();
  for (const x of nights || []) {
    if (!byIso.has(x.iso)) byIso.set(x.iso, []);
    byIso.get(x.iso).push(x);
  }
  if (!byIso.size) return null;
  let cost = 0, short = 0, idle = 0, shortHours = 0, idleHours = 0, split = 0;
  const bySegment = {};
  for (const [, ns] of byIso) {
    const svc = ns.filter((x) => x.service !== 'day');
    const use = svc.length ? svc : ns.filter((x) => x.service === 'day');
    if (svc.length) split++;
    for (const x of use) {
      const m = nightMissCost({ call: x.call, actual: x.actual, rate, costs });
      if (!m) continue;
      cost += m.cost; short += m.shortCost; idle += m.idleCost; shortHours += m.shortHours; idleHours += m.idleHours;
      const seg = (bySegment[x.dayType] ??= { nights: new Set(), cost: 0, short: 0, idle: 0 });
      seg.nights.add(x.iso); seg.cost += m.cost; seg.short += m.shortCost; seg.idle += m.idleCost;
    }
  }
  const isos = [...byIso.keys()].sort();
  return {
    claim, n: byIso.size, from: isos[0], through: isos.at(-1), days: daysBetween(isos[0], isos.at(-1)) + 1,
    cost, short, idle, shortHours: r1(shortHours), idleHours: r1(idleHours), rate, costs: { shortHour: costs.shortHour, idleHour: costs.idleHour },
    byService: split > 0,
    bySegment: Object.fromEntries(Object.entries(bySegment).map(([k, s]) => [k, { n: s.nights.size, cost: s.cost, short: s.short, idle: s.idle }])),
  };
}

/**
 * Staffing misses on logged services, Observed. Two sources, the finer one
 * first:
 *  - hours (detail.hours: covers and worked server-hours by hour): each hour
 *    short (covers ÷ rate above the hours worked) or idle (hours worked above
 *    what the covers needed), so a slow start and a slammed rush both count;
 *  - forecast.decisions entries (kind 'staff', `did` = server-hours worked on
 *    that service, `outcome.covers` = covers served) for services with no hours.
 * Null with no costs, no rate, or nothing to price.
 * @param {any[]} entries
 * @param {{ costs: any, hours?: any[] | null, rate?: number | null }} opt
 */
export function staffingMissCost(entries, { costs, hours = null, rate = null }) {
  if (!okCosts(costs) || !(rate > 0)) return null;
  const svc = new Map(); // `${iso}:${service}` → { shortHours, idleHours, from }
  for (const h of Array.isArray(hours) ? hours : []) {
    if (!h?.iso || !Number.isFinite(h.hour) || !Number.isFinite(h.covers) || h.workedHours == null || !Number.isFinite(h.workedHours)) continue;
    const k = `${h.iso}:${serviceOfHour(h.hour)}`;
    const need = h.covers / rate;
    const s = svc.get(k) ?? { shortHours: 0, idleHours: 0, from: 'hours' };
    s.shortHours += Math.max(0, need - h.workedHours);
    s.idleHours += Math.max(0, h.workedHours - need);
    svc.set(k, s);
  }
  for (const e of Array.isArray(entries) ? entries : []) {
    if (e?.kind !== 'staff' || !e.date || !Number.isFinite(e.did) || !Number.isFinite(e.outcome?.covers)) continue;
    const k = `${e.date}:${e.service === 'lunch' ? 'lunch' : 'dinner'}`;
    if (svc.has(k)) continue; // the hours already priced this service, finer
    const need = e.outcome.covers / rate;
    svc.set(k, { shortHours: Math.max(0, need - e.did), idleHours: Math.max(0, e.did - need), from: 'entries' });
  }
  if (!svc.size) return null;
  const byService = { lunch: { n: 0, shortHours: 0, idleHours: 0, short: 0, idle: 0, cost: 0 }, dinner: { n: 0, shortHours: 0, idleHours: 0, short: 0, idle: 0, cost: 0 } };
  for (const [k, s] of svc) {
    const b = byService[k.endsWith('lunch') ? 'lunch' : 'dinner'];
    b.n++; b.shortHours += s.shortHours; b.idleHours += s.idleHours;
  }
  for (const b of Object.values(byService)) {
    b.short = Math.round(b.shortHours * costs.shortHour); b.idle = Math.round(b.idleHours * costs.idleHour);
    b.cost = b.short + b.idle; b.shortHours = r1(b.shortHours); b.idleHours = r1(b.idleHours);
  }
  const froms = new Set([...svc.values()].map((s) => s.from));
  return {
    claim: 'Observed', n: svc.size, from: froms.size > 1 ? 'both' : [...froms][0],
    shortHours: r1(byService.lunch.shortHours + byService.dinner.shortHours), idleHours: r1(byService.lunch.idleHours + byService.dinner.idleHours),
    short: byService.lunch.short + byService.dinner.short, idle: byService.lunch.idle + byService.dinner.idle,
    cost: byService.lunch.cost + byService.dinner.cost, byService,
  };
}

const usd = (n) => `$${Math.round(n).toLocaleString('en-US')}`;

/**
 * A miss-cost card as a Sous fact; null with no card or below SCORE_MIN nights.
 * Never says savings: it is what misses cost, with its claim word.
 * @param {ReturnType<typeof missCostCard>} card
 */
export function missCostFact(card) {
  if (!card || card.n < SCORE_MIN || !Number.isFinite(card.cost)) return null;
  const weeks = Math.max(1, Math.round(card.days / 7));
  const span = weeks === 1 ? 'Last week' : `Last ${weeks} weeks`;
  const say = `${span}, forecast misses cost about ${usd(card.cost)}: ${usd(card.short)} short, ${usd(card.idle)} idle (${card.claim}).`;
  const todo = card.short > card.idle
    ? 'Staff a little above my call on nights I tend to run low.'
    : card.idle > card.short ? 'Staff closer to my call; idle hours cost you more than short ones here.' : 'Nothing to do. Short and idle hours cost about the same here.';
  const segs = Object.entries(card.bySegment).map(([k, s]) => `${DAY_TYPE_WORDS[k] ?? k} ${usd(s.cost)} over ${s.n} nights`);
  const text = `${say} Priced at ${usd(card.costs.shortHour)} for an hour short and ${usd(card.costs.idleHour)} for an idle hour, at ${card.rate} covers a server-hour, on ${card.n} nights${card.byService ? ', lunch and dinner apart' : ''}. ${segs.length ? `By kind of night: ${segs.join('; ')}.` : ''} ${card.claim === 'Simulated' ? 'Simulated: these are my calls re-run on past nights, not what was staffed.' : 'Observed on logged nights.'}`.replace(/\s+/g, ' ').trim();
  return { id: 'forecast:miss-cost', topic: 'forecast', label: 'What forecast misses cost', go: 'service', text, say, todo, claim: card.claim };
}
