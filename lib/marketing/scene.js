// What the website shows of the product: the sample restaurant group, read by the app's own model and Service plan.
// Nothing here is typed: change the seed or the model and the website moves with it (tests/website.test.js).
// Pages read this on the server, so the sample's data never travels to a visitor.
import { deriveRoom } from '../data/model.js';
import { servicePlan } from '../data/page/service.js';
import { LOCS, SEED } from '../data/seed.js';

const ROOM = 'berkeley';
const DAYS = [['Thu', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday']];
export const hourLabel = (h) => `${h % 12 || 12} ${h < 12 || h === 24 ? 'am' : 'pm'}`;

/** One night's servers in words, from its hours: where it is short, and from when one is spare to close. */
export function nightCall(hours, cutFrom) {
  const short = hours.filter((h) => h.short > 0);
  const most = Math.max(0, ...short.map((h) => h.short));
  const shortText = !short.length ? null
    : short.length === 1 ? `${most} server${most === 1 ? '' : 's'} short at ${hourLabel(short[0].hour)}`
      : `Up to ${most} servers short, ${hourLabel(short[0].hour)} to ${hourLabel(short.at(-1).hour + 1)}`;
  const spareText = cutFrom == null ? null
    : cutFrom === hours[0].hour ? 'More servers than you need all night'
      : short.length ? `extra from ${hourLabel(cutFrom)}` : `More than you need from ${hourLabel(cutFrom)}`;
  return [shortText, spareText].filter(Boolean).join(', ') || 'The floor fits the night';
}

/** Three dinners at the sample's Berkeley room: guests, servers on and servers needed, hour by hour. */
export function nights() {
  const { room } = deriveRoom(SEED, ROOM);
  return DAYS.map(([day, name]) => {
    const p = servicePlan(room, day, null, 'dinner');
    if (!p) return null;
    const hours = p.hours.map((h) => {
      const on = Math.round(h.servers);
      return { hour: h.hour, label: hourLabel(h.hour), guests: h.covers, on, need: h.need, spare: Math.max(0, on - h.need), short: Math.max(0, h.need - on) };
    });
    return {
      day, name, hours, headline: nightCall(hours, p.cutFrom),
      move: p.cutFrom == null ? null : p.cutFrom === hours[0].hour ? 'Run the night with 1 fewer server' : `Send 1 server home at ${hourLabel(p.cutFrom)}`,
      worth: p.cutFrom == null ? null : p.value,
    };
  }).filter(Boolean);
}

/** @returns {{ id: string, title: string, lever: string, weekly: number, claim: string }[]} the biggest ready fixes in the same room that aren't about servers, largest first, each with its own claim. */
export function leaks(count = 4) {
  const d = deriveRoom(SEED, ROOM);
  return d.candidates.filter((c) => c.value > 0 && !c.blocked && c.lo > 0).sort((a, b) => b.value - a.value).slice(0, count)
    .map((c) => ({ id: c.id, title: c.title, lever: c.lever, weekly: Math.round(c.value), claim: c.claim }));
}

/** A result that held up and one that was taken back, from the sample's own proof list. */
export function results() {
  const held = deriveRoom(SEED, 'oakland').proofs.find((p) => p.outcome === 'verified');
  const back = deriveRoom(SEED, ROOM).proofs.find((p) => p.outcome === 'reversed');
  return {
    held: { title: held.title, estimate: held.est, low: held.lo, high: held.hi, counted: held.bookable, held: held.held, method: held.method },
    back: { title: back.title, estimate: back.est, removed: back.removed, limit: back.guardMin, seen: back.observedMin },
  };
}

export const SAMPLE_NAME = LOCS.find((l) => l.id === ROOM)?.name ?? 'Sample restaurant';
