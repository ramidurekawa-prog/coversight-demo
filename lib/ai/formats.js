/**
 * What kind of place are you: which levers, pages and calls apply to a
 * full-service restaurant, a bar, a counter, a pizza shop and a coffee shop.
 *
 * A coffee shop has no tables to turn, a bar's money is in the pour and the
 * comps, and a slice shop staffs by the hour, not by the service. Each format
 * here says which of the consultants' levers apply (the others are hidden
 * from that format's sidebar by the screen, never deleted), which come first,
 * the time grain its staffing call uses and the calls a consultant for that
 * kind of place makes.
 *
 * A call is only ever `ready` or `needs`: ready when the room really has the
 * data it reads, needs (with a plain sentence of what is missing) otherwise.
 * No figure is produced here: the consultants and the line check
 * (lib/ai/playbook.js) do the measuring once the data is in.
 *
 * A room with no `format` in its profile is full service, where every lever
 * applies and nothing is reordered, so today's rooms are unchanged.
 *
 * Pure. Format ids come from lib/ai/record.js (FORMATS), levers and their
 * pages from lib/ai/casebook.js (CONSULTANTS), input kinds from
 * lib/data/ingest.js (SCHEMAS).
 */
import { CONSULTANTS, leverOf } from './casebook.js';
import { FORMATS, formatOf } from './record.js';

const ALL_LEVERS = CONSULTANTS.map((c) => c.lever);
const PAGE_OF = Object.fromEntries(CONSULTANTS.map((c) => [c.lever, c.page]));
const LEVER_OF_TOPIC = Object.fromEntries(CONSULTANTS.map((c) => [c.topic, c.lever]));
/** The lever as an owner says it (the consultant's area), e.g. Inventory is "food and drink used". */
const AREA_OF = Object.fromEntries(CONSULTANTS.map((c) => [c.lever, c.area]));

/** The staffing grains, in words. */
export const GRAINS = { service: 'by service', hour: 'by the hour', '15min': 'by 15 minutes' };

/**
 * Each format. `needs` are real input kinds (lib/data/ingest.js SCHEMAS);
 * `missing` names data no input kind carries yet, in words. A call with
 * `missing` stays `needs` unless the derived room can be seen to hold it.
 */
export const FORMAT_PROFILES = {
  full_service: {
    label: FORMATS.full_service,
    blurb: 'Guests sit down, order from a server and pay at the table.',
    levers: ALL_LEVERS,
    lead: [],
    grain: 'service',
    calls: [
      { id: 'servers-by-service', lever: 'Labour', title: 'Servers by service', needs: ['days', 'services'] },
      { id: 'table-turns', lever: 'Throughput', title: 'Table turns on full nights', needs: ['services'] },
      { id: 'ticket-times', lever: 'Kitchen', title: 'Ticket times by station', needs: [], missing: 'ticket times from your kitchen display' },
      { id: 'plate-cost', lever: 'Menu', title: 'Plate cost by dish', needs: ['recipes'] },
      { id: 'comps-by-person', lever: 'Controls', title: 'Comps and voids by person', needs: ['exceptions'] },
    ],
  },
  bar: {
    label: FORMATS.bar,
    blurb: 'Most of what you sell is drinks, poured and rung in at the bar.',
    levers: ['Inventory', 'Controls', 'Labour', 'Menu', 'Purchasing', 'Throughput', 'Kitchen'],
    lead: ['Inventory', 'Controls'],
    grain: 'service',
    calls: [
      { id: 'pour-cost', lever: 'Inventory', title: 'Pour cost by spirit', needs: ['recipes', 'counts', 'invoices'] },
      { id: 'comps-by-bartender', lever: 'Controls', title: 'Comps and voids by bartender', needs: ['exceptions'] },
      { id: 'bartenders-by-service', lever: 'Labour', title: 'Bartenders by service', needs: ['days', 'services'] },
      { id: 'drink-prices', lever: 'Menu', title: 'Drink cost by pour', needs: ['recipes'] },
    ],
  },
  quick_service: {
    label: FORMATS.quick_service,
    blurb: 'Guests order and pay at the counter, and speed is the whole game.',
    levers: ['Kitchen', 'Labour', 'Channels', 'Menu', 'Purchasing', 'Inventory', 'Controls'],
    lead: ['Kitchen', 'Labour'],
    grain: 'hour',
    calls: [
      { id: 'line-speed', lever: 'Kitchen', title: 'Line speed at the rush', needs: [], missing: 'ticket times from your kitchen display' },
      { id: 'crew-by-hour', lever: 'Labour', title: 'Crew by hour', needs: ['services', 'shifts'] },
      { id: 'prep-pars', lever: 'Inventory', title: 'Prep waste against what sold', needs: ['recipes', 'waste'] },
      { id: 'delivery-vs-counter', lever: 'Channels', title: 'Delivery against the counter', needs: ['channels', 'recipes'] },
    ],
  },
  pizza: {
    label: FORMATS.pizza,
    blurb: 'Pies and slices, with the oven setting the pace.',
    levers: ['Kitchen', 'Labour', 'Channels', 'Inventory', 'Menu', 'Purchasing', 'Controls'],
    lead: ['Kitchen', 'Labour'],
    grain: 'hour',
    calls: [
      { id: 'bake-plan', lever: 'Kitchen', title: 'Bake plan by hour', needs: ['services'], missing: 'pies and slices sold by hour from your POS' },
      { id: 'crew-by-hour', lever: 'Labour', title: 'Crew by hour', needs: ['services', 'shifts'] },
      { id: 'slice-waste', lever: 'Inventory', title: 'Slice waste at close', needs: ['waste'] },
      { id: 'delivery-vs-counter', lever: 'Channels', title: 'Delivery against the counter', needs: ['channels', 'recipes'] },
    ],
  },
  cafe: {
    label: FORMATS.cafe,
    blurb: 'Coffee and pastries, with a morning rush that comes in minutes.',
    levers: ['Labour', 'Inventory', 'Menu', 'Purchasing', 'Kitchen', 'Controls', 'Channels'],
    lead: ['Labour', 'Inventory'],
    grain: '15min',
    calls: [
      { id: 'peak-coverage', lever: 'Labour', title: 'Peak coverage by 15 minutes', needs: ['shifts'], missing: 'orders by 15 minutes from your POS' },
      { id: 'pastry-waste', lever: 'Inventory', title: 'Pastry waste at close', needs: ['waste'] },
      { id: 'drink-cost', lever: 'Menu', title: 'Drink cost by cup', needs: ['recipes'] },
    ],
  },
};

/** The profile for a room's profile (or a format id). Anything unknown is full service. */
export function formatProfile(profile) {
  const id = typeof profile === 'string' ? (FORMATS[profile] ? profile : 'full_service') : formatOf(profile);
  return { id, ...(FORMAT_PROFILES[id] || FORMAT_PROFILES.full_service) };
}

/** The levers that apply to this kind of place, the ones it leads with first. */
export function leversFor(profile) {
  const f = formatProfile(profile);
  const lead = f.lead.filter((l) => f.levers.includes(l));
  return [...lead, ...f.levers.filter((l) => !lead.includes(l))];
}

/** The lever pages that apply, in the same order. */
export const pagesFor = (profile) => leversFor(profile).map((l) => PAGE_OF[l]);

/** The lever pages this kind of place has no use for. The screen hides them from the sidebar; their URLs still work. */
export function hiddenPagesFor(profile) {
  const on = new Set(pagesFor(profile));
  return CONSULTANTS.map((c) => c.page).filter((p) => !on.has(p));
}

/* ------------------------------------------------------------------ does the room really have the data */

const some = (x) => Array.isArray(x) && x.length > 0;
/**
 * A sample room that someone has started making their own (a profile or their
 * own register rows) still carries the sample's stock counts and invoices.
 * Those are not theirs until they enter their own (the model draws the same
 * line for its findings).
 */
const borrowed = (d, kind) => !!d?.ownData && !d?.room?.ownBase && !d?.inputs?.[kind];

/** Each input kind: what to call it when it is missing, and whether the derived room holds it. */
const KIND = {
  days: { words: 'daily sales and labor', has: (d) => some(d?.hist?.rows) },
  recipes: { words: 'recipe costs', has: (d) => (d?.menu?.menu || []).some((m) => Number.isFinite(m?.cost) && m.cost > 0) },
  invoices: { words: 'invoice lines', has: (d) => some(d?.room?.invoices) && !borrowed(d, 'invoices') },
  counts: { words: 'an inventory count', has: (d) => some(d?.room?.counts) && !borrowed(d, 'counts') },
  waste: { words: 'a waste log', has: (d) => some(d?.room?.waste) },
  channels: { words: 'delivery sales by channel', has: (d) => some(d?.chan?.delivery) },
  // A room given without its people (lib/data/people.js) holds no rows by shift; it says whether the stored room has them.
  shifts: { words: 'the staff schedule', has: (d) => !!d?.inputs?.shifts || some(d?.room?.staffShifts?.rows) || d?.room?.staffShiftsOn === true },
  services: { words: 'guests by hour', has: (d) => !!d?.inputs?.services || some(d?.room?.levers?.serviceHours) },
  exceptions: { words: 'comps, voids and discounts by person', has: (d) => some(d?.staff?.people) },
};
export const CALL_KINDS = Object.keys(KIND);

/**
 * Data with no input kind of its own that the derived room can still be seen
 * to hold, by call id. Ticket times come from the kitchen display (or Toast's
 * kitchen export); on a room's own data they count only when they are its own.
 */
const SEEN = {
  'ticket-times': (d) => (d?.room?.ownBase ? !!d.room.tickets?.own : some(d?.room?.tickets?.fri) || some(d?.room?.tickets?.sat)),
  'line-speed': (d) => (d?.room?.ownBase ? !!d.room.tickets?.own : some(d?.room?.tickets?.fri) || some(d?.room?.tickets?.sat)),
};

const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** Input kinds that are rows about one person each. */
const PEOPLE_NEEDS = ['exceptions'];

/**
 * The calls for the room's kind of place, each `ready` or `needs`.
 * @param {any} d a derived room
 * @returns {{ id: string, lever: string, page: string, title: string, status: 'ready' | 'needs', needs?: string, add?: string }[]}
 */
export function formatCalls(d) {
  const f = formatProfile(d?.profile);
  // A room given to a role without its people (lib/data/people.js): a call made from each person's comps and voids
  // is not theirs to be offered, and "I need comps by person" would ask them to add what the room already has.
  const calls = d?.room?.peopleHidden ? f.calls.filter((c) => !(c.needs || []).some((k) => PEOPLE_NEEDS.includes(k))) : f.calls;
  return calls.map((c) => {
    const lackKinds = (c.needs || []).filter((k) => !KIND[k]?.has(d));
    const lacking = lackKinds.map((k) => KIND[k]?.words || k);
    if (c.missing && !SEEN[c.id]?.(d)) lacking.push(c.missing);
    const base = { id: `${f.id}:${c.id}`, lever: c.lever, page: PAGE_OF[c.lever], title: c.title };
    // `add` is the first input kind still missing, so a screen can open that editor on Data; absent when no input kind carries what is missing.
    return lacking.length ? { ...base, status: 'needs', needs: `To make this call I need ${list(lacking)}.`, ...(lackKinds.length ? { add: lackKinds[0] } : {}) } : { ...base, status: 'ready' };
  });
}

/** Each kind of place as it reads in a sentence ("I treat Oakland as a pizza shop"): the label is a heading, not a noun. */
export const FORMAT_NOUN = {
  full_service: 'a full-service restaurant',
  bar: 'a bar',
  quick_service: 'a counter-service place',
  pizza: 'a pizza shop',
  cafe: 'a coffee shop',
};

/**
 * What kind of place the room is treated as and what that changes, as a
 * record Sous answers from.
 * @param {any} d a derived room
 */
export function formatFact(d) {
  const f = formatProfile(d?.profile);
  const name = d?.profile?.short || d?.profile?.name || 'This room';
  const place = FORMAT_NOUN[f.id] || FORMAT_NOUN.full_service;
  const hidden = ALL_LEVERS.filter((l) => !f.levers.includes(l)).map((l) => AREA_OF[l]);
  const lead = f.lead.map((l) => AREA_OF[l]);
  const calls = formatCalls(d);
  const ready = calls.filter((c) => c.status === 'ready');
  const waiting = calls.filter((c) => c.status === 'needs');
  const changes = [
    lead.length ? `I look at ${list(lead)} first.` : 'Every area applies, in the usual order.',
    `Staffing calls are made ${GRAINS[f.grain]}.`,
    hidden.length ? `I leave out ${list(hidden)}, which a place like this has little use for.` : '',
  ].filter(Boolean).join(' ');
  const titles = (xs) => list(xs.map((c) => c.title.charAt(0).toLowerCase() + c.title.slice(1)));
  return {
    id: 'know:format', topic: 'know', label: 'Kind of place', go: 'consultants',
    text: [
      `${name} is treated as ${place}${d?.profile?.format && FORMATS[d.profile.format] ? '' : ', because no other kind of place has been chosen'}.`,
      changes,
      ready.length ? `Calls I can make with the data on file: ${titles(ready)}.` : '',
      waiting.length ? `Calls waiting on data: ${titles(waiting)}.` : '',
    ].filter(Boolean).join(' '),
    say: `I treat ${name} as ${place}. ${lead.length ? `That puts ${list(lead)} first.` : 'Every area applies.'}`,
    todo: waiting.length ? waiting[0].needs : 'If that is the wrong kind of place, tell me and I will change what I look at.',
  };
}

/**
 * Put the format's lead levers first among suggestions. Nothing urgent moves:
 * an open loop, something noticed or today's own call keeps its place, and so
 * does anything the room's own record already ranked (proven here, or set
 * aside more than once, from rankMoves in lib/ai/learn.js). Stable: moves on
 * the same footing keep their order.
 * @param {any[]} moves
 * @param {any} profile the room's profile (or a format id)
 */
export function rankByFormat(moves, profile) {
  const all = Array.isArray(moves) ? moves : [];
  const lead = formatProfile(profile).lead;
  if (!lead.length) return all.slice();
  const fixed = (m) => !m || m.loop || m.source === 'noticed' || m.source === 'today' || m.learned?.kind === 'worked' || m.learned?.kind === 'skipped';
  const rank = (m) => { const i = lead.indexOf(LEVER_OF_TOPIC[m.topic] || leverOf(m.lever)); return i < 0 ? lead.length : i; };
  const free = all.map((m, i) => ({ m, i })).filter((x) => !fixed(x.m)).sort((a, b) => rank(a.m) - rank(b.m) || a.i - b.i);
  let n = 0;
  return all.map((m) => (fixed(m) ? m : free[n++].m));
}
