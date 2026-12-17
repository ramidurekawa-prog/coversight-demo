/**
 * The kitchen speed consultant: ticket times, the rush point, the station
 * holding food up, prep timing and line setup. Written to the contract in
 * ./contract.js, in the shape of ./purchasing.js. Pure.
 *
 * It reads the kitchen as a production line, the way an operations
 * consultant would: find the one constraint first (the station where late
 * tickets wait), never speed up a station that is not the bottleneck, and
 * try fixes in the cheap order: move work before service (prep), spread the
 * load to a station whose cook says they can take it, change how a dish is
 * cooked (mark it on the grill, finish it in the oven), and only then add a
 * person. A full station is a space limit: a second cook will not help.
 * When food waits at the pass, the fix is at expo, not on the line. It never
 * moves load onto a station without asking that station first, never tells
 * a kitchen to part-cook fish ahead, and hears the dish the person says is
 * slow ("it's the steaks") and the cooks they name ("just Marco").
 *
 * One source for every figure: lib/data/page/kitchen.js kitchenPage(), the
 * same model the Kitchen speed page shows, plus the room's own staff records
 * for what a second cook costs and whether the prep cook is near overtime
 * (pay rules only from lib/ai/playbook.js rulesFor(), as a summary to confirm
 * with payroll). Faster tickets carry no dollar stake: they are worth money
 * only when the room is full and guests wait, and nothing here can show that
 * without a waitlist, so Sous says so. A change is measured as a Line Trial
 * (saved under 'kitchen.trials', passed in as ctx.trials) on matched nights;
 * with a kitchen screen that sends hourly averages only, the result is
 * estimated.
 */
import { money } from '../../data/model.js';
import { DAY_NAME, TRIAL_NIGHTS, hourLabel, hourRange, kitchenPage } from '../../data/page/kitchen.js';
import { rulesFor } from '../playbook.js';

const low = (s) => String(s || '').toLowerCase();
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const cap = (s) => `${String(s || '').charAt(0).toUpperCase()}${String(s || '').slice(1)}`;
/** Lower case, accents off, punctuation to spaces: how typed words are read. */
const plain = (s) => low(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();

const WORDS = [/\bkitchen\b/, /\btickets?\b/, /\bbottleneck/, /\bstations?\b/, /\bgrill\b/, /\bexpo\b/, /\bthe pass\b/, /\bthe line\b/, /\bline trials?\b/, /\b(slow|late|cold) (food|plates|tickets|kitchen|entrees|mains)\b/, /\bfood (is|was|comes?|came|takes?|took) (so )?(slow|late|out|long|forever)\b/, /\bwait(ing|s)? (for|on) (food|plates|the kitchen)\b/, /\bfood (so |too |really )?(slow|late)\b/, /\bkds\b/, /\bkitchen (screen|display)\b/, /\bprep (ahead|earlier|list)\b/, /\bcooks? on the\b/, /\b(speed|faster) (up )?(the )?(kitchen|line|food|tickets)\b/];

/** Words in dish names too general to say which dish the kitchen's notes mean. */
const GENERIC = new Set(['grilled', 'house', 'roast', 'roasted', 'fried', 'crispy', 'smoked', 'draft', 'glass', 'sides', 'add-ons', 'with', 'and', 'kids', 'spicy', 'fresh', 'garlic', 'zero-proof', 'bowl', 'salad', 'plate', 'steak', 'fries', 'soup']);
/** The same, for what a person types: "the steaks take forever" does name a dish. */
const SAID_GENERIC = new Set([...GENERIC].filter((w) => w !== 'steak'));
/** Dishes that have to cook on the grill: they cannot be moved to another station, only marked and finished. */
const GRILL_BOUND = /\b(steak|ribeye|rib eye|strip|sirloin|filet|chop|burger|tomahawk)s?\b/;
const bound = (m) => !!m && GRILL_BOUND.test(plain(m.name));
/** A dish sold as grilled: moving it off the grill changes what the guest ordered. */
const soldGrilled = (m) => !!m && /\bgrill(ed)?\b/.test(plain(m.name));

/* ------------------------------------------------------------------ answers */

const UNSURE = [/\b(not sure|don'?t know|no idea|unsure|depends|it changes|varies)\b/];
/** Not a number: "just two" is two cooks, never a cook's name. */
const NOT_NUM = "(?!(?:2|3|two|three|both|a couple|couple|nobody|no one|everyone|everybody|anyone|anybody)\\b)";
const COOKS = [
  { id: 'one', label: 'One cook', words: [/^(one|1|just one|only one|a single|one cook)\b/, /\b(alone|solo|by (him|her|them)self)\b/, new RegExp(`^just ${NOT_NUM}[a-z]+\\b`), /\bjust (him|her|one guy|one person|one cook)\b/, new RegExp(`^${NOT_NUM}[a-z]+ (is )?on (the )?(grill|saute|line|fryer?|station)\\b`)] },
  { id: 'two', label: 'Two or more', words: [/^(two|2|three|3|a couple|couple)\b/, /\b(two|2|three|3) (cooks|people|guys|of us|of them)\b/, /\bmore than one\b/] },
  { id: 'varies', label: 'It changes', words: UNSURE },
];
const PREP = [
  { id: 'yes', label: 'Yes, some of it', words: [/^(yes|yeah|yep|sure|some|probably)\b/, /\b(some of it|could be|to order)\b/, /\b(kinda|kind of|sort of|a bit|a little|some stuff)\b/] },
  { id: 'no', label: 'No, it is all prepped', words: [/^(no|nope|nah)\b/, /\b(all prepped|already|everything is)\b/] },
  { id: 'unsure', label: 'Not sure', words: UNSURE },
];
const EQUIP = [
  { id: 'full', label: 'Yes, it is full', words: [/^(yes|yeah|yep|full|packed|maxed)\b/, /\b(full|no room|maxed|packed|jammed|no space)\b/] },
  { id: 'room', label: 'There is room', words: [/^(no|nope|nah)\b/, /\b(room|space|not full)\b/] },
  { id: 'unsure', label: 'Not sure', words: UNSURE },
];
const TAKE = [
  { id: 'yes', label: 'Yes, they could', words: [/^(yes|yeah|yep|sure|probably|they could|he could|she could)\b/, /\b(has room|have room|could take|can take|not busy|not slammed|is slow|easy)\b/] },
  { id: 'no', label: 'No, they are slammed', words: [/^(no|nope|nah)\b/, /\b(slammed|buried|swamped|busy|drowning|no room|maxed|full|in the weeds|weeded|already)\b/] },
  { id: 'unsure', label: 'Not sure', words: UNSURE },
];
const ANSWERS = { cooks: COOKS, prep: PREP, equip: EQUIP, take: TAKE };

/** The answer a piece of typed text means, by the most words it covers, or null. */
function hit(text, answers) {
  const t = plain(text);
  let best = null;
  for (const a of answers) {
    let len = 0;
    for (const w of a.words) { const m = t.match(w); if (m && m[0]) len += m[0].length; }
    if (len && (!best || len > best.len)) best = { id: a.id, len };
  }
  return best?.id || null;
}

const TWO_HEARD = /\b(2|two|3|three) (cooks|people|guys|of us|of them)\b|\bwe have (2|two|3|three)\b|\bmore than one (cook|guy|person)\b/;
const ONE_HEARD = /\bjust (him|her|one guy|one person|one cook)\b|\b(only|just) one (cook|guy|person)\b|\b(alone|solo|by (him|her|them)self)\b/;
const NEW_HEARD = /\b(one|1|the other|other one|one of them|he|she)( is|'s| s)? (new|green|in training|training|still learning)\b|\bnew (guy|cook|kid|hire)\b/;

/** What a person said about their cooks, wherever they said it: "2 guys on grill but one is new". */
function heardCooks(text) {
  const t = plain(text);
  return { cooks: TWO_HEARD.test(t) ? 'two' : ONE_HEARD.test(t) ? 'one' : null, newCook: NEW_HEARD.test(t) };
}

/**
 * The answers as the person meant them. A reply typed in their own words is
 * read again against its question's answers, and what one reply says about
 * another question counts there too: "we have 2 guys on grill but one is new",
 * typed at the station question, makes it two cooks with one new.
 * Returns the slots as read, every free-typed word (`said`), and `newCook`.
 */
function readSlots(slots = {}) {
  const s = { ...slots };
  const free = [];
  for (const [key, v] of Object.entries(slots || {})) {
    if (typeof v !== 'string' || !v) continue;
    const ans = ANSWERS[key];
    if (key.includes(':')) { free.push(v); continue; }
    if (ans && !ans.some((a) => a.id === v)) {
      free.push(v);
      const h = hit(v, ans);
      if (h) s[key] = h;
    } else if (/\s/.test(v)) free.push(v);
  }
  const said = free.join('. ');
  const h = heardCooks(said);
  if (h.cooks && s.cooks !== 'one' && s.cooks !== 'two') s.cooks = h.cooks;
  if (h.newCook && s.cooks !== 'one' && s.cooks !== 'two') s.cooks = 'two';
  return { s, said, newCook: h.newCook && s.cooks === 'two' };
}

/* ------------------------------------------------------------------ the room */

/** The Kitchen speed page's own model for this room, once per room and saved trials. */
const memo = new WeakMap();
function pageOf(d, ctx = {}) {
  const trials = Array.isArray(ctx.trials) ? ctx.trials : [];
  let byRoom = memo.get(d);
  if (!byRoom) { byRoom = new Map(); memo.set(d, byRoom); }
  const key = JSON.stringify(trials);
  if (!byRoom.has(key)) {
    const feed = (d?.feeds || []).find((f) => f.name === 'Kitchen display') || null;
    byRoom.set(key, { ...kitchenPage(d?.room, { trials, proofs: d?.proofs || [], feed, roomId: d?.id || 'room' }), feedInfo: feed });
  }
  return byRoom.get(key);
}

const food = (d) => (d?.menu?.menu || []).filter((m) => (!m.cat || m.cat === 'Food') && !/\bsides\b/i.test(m.name));

/** Menu dishes the kitchen's own notes say land on a station ("the salmon and the ribeye both land on one station"). */
function dishesNamed(d) {
  const t = d?.room?.tickets || {};
  const text = low(`${t.manager || ''} ${t.fix || ''}`);
  if (!text.trim()) return [];
  return (d?.menu?.menu || []).filter((m) => low(m.name).split(/[^a-z-]+/).some((w) => w.length >= 5 && !GENERIC.has(w) && new RegExp(`\\b${w}\\b`).test(text)))
    .sort((a, b) => b.units - a.units).slice(0, 3);
}

/** The menu dish the person named ("it's the steaks that take forever"), the kitchen's own dishes first, or null. */
function dishSaid(d, text, dishes = []) {
  const t = plain(text);
  if (!t) return null;
  const said = (m) => plain(m.name).split(' ').some((w) => w.length >= 4 && !SAID_GENERIC.has(w) && new RegExp(`\\b${w}s?\\b`).test(t));
  return dishes.find(said) || food(d).filter(said).sort((a, b) => b.units - a.units)[0] || null;
}

/** The middle of a list of numbers. */
const middle = (xs) => { const v = [...xs].sort((a, b) => a - b); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };

/** What a second line cook at the peak costs, from the room's own pay records, or null when it cannot be priced. */
function cookCost(d, mv) {
  const rate = middle((d?.room?.staff || []).filter((s) => /line cook/i.test(s.role || '') && Number.isFinite(s.rate) && s.rate > 0).map((s) => s.rate));
  if (!mv || rate == null) return { rate, value: null };
  const hours = Number(mv.to) - Number(mv.from) + 1;
  const nights = (mv.days || []).length;
  if (!(hours > 0) || !nights) return { rate, value: null };
  return { rate, hours, nights, value: rate * hours * nights };
}

/** A prep cook whose own records project a long week, with the overtime rule where this room has a table. */
function prepLong(d) {
  const law = rulesFor(d?.profile || {});
  const line = law.known ? law.weekly : 40;
  const p = (d?.room?.staff || []).filter((s) => /prep cook/i.test(s.role || '') && Number(s.projected) > line).sort((a, b) => b.projected - a.projected)[0];
  return p ? { name: p.name, projected: p.projected, law } : null;
}

/** The kitchen's shape for this conversation: the station, the hours, the dishes, what the screen can prove. */
function shape(d, ctx = {}, slots = {}) {
  const P = pageOf(d, ctx);
  const read = readSlots(slots);
  const feed = P.feedInfo || P.feed || null;
  const stale = feed?.state === 'stale';
  const partial = feed?.state === 'partial';
  const jam = P.locked ? null : P.jam || (P.broken ? P.stations?.[0] || null : null);
  const stationsKnown = !P.locked && (P.stations || []).length > 0 && P.stationMeaning === 'late';
  const pass = (!!jam && /expo|pass/i.test(jam.name)) || slots.where === 'pass';
  const next = jam ? (P.stations || []).find((s) => s.name !== jam.name && !/expo|pass/i.test(s.name)) || null : null;
  const room = !!next && !!jam && next.share * 2 < jam.share;
  const st = jam && !pass ? `the ${low(jam.name)}` : 'the busiest station';
  const mv = P.move || null;
  const when = mv ? `${list(mv.days.map((x) => DAY_NAME[x]))} ${hourRange(mv.from, mv.to)}` : 'at the dinner rush';
  const before = mv ? hourLabel(mv.from) : 'the dinner rush';
  const chef = (d?.room?.staff || []).find((s) => s.role === 'Chef de cuisine')?.name || 'the chef';
  const delivery = (d?.chan?.deliveryShare || 0) > 0;
  const waitlistOff = (d?.feeds || []).find((f) => f.name === 'Waitlist')?.state === 'off';
  const worth = (d?.candidates || []).find((c) => c.lever === 'Kitchen')?.why || null;
  const dishes = pass ? [] : dishesNamed(d);
  // The dish the person named, from what they typed in this conversation, then the message in hand.
  const named = pass ? null : dishSaid(d, read.said, dishes) || dishSaid(d, ctx.heard || '', dishes);
  // The dish to move: one that can leave the grill. The dish to mark and finish: one that cannot.
  const moveDish = named && !bound(named) ? named : dishes.find((m) => !bound(m) && m !== named) || null;
  const markDish = named && bound(named) ? named : dishes.find(bound) || named || dishes[0] || null;
  const take = next ? `the ${low(next.name)} cook` : 'the next station';
  return { P, feed, stale, partial, locked: !!P.locked, broken: !!P.broken, jam, stationsKnown, pass, next, room, st, mv, when, before, chef, delivery, waitlistOff, worth, dishes, named, moveDish, markDish, take, slots: read.s, said: read.said, newCook: read.newCook, cost: cookCost(d, mv), prepLong: prepLong(d) };
}

/** How a change on the line will be read, in plain words, by what the kitchen screen sends. */
function proofWords(k) {
  if (k.locked) return 'Without a kitchen screen, only your cooks can tell. Connect one to measure it.';
  if (k.stale) return 'Your kitchen screen stopped sending times, so nothing can be measured until the export is fixed.';
  const base = `Ticket times ${k.when} against the same hours in the six weeks before.`;
  return k.partial ? `${base} Your screen sends hourly averages, so the change is estimated, not measured.` : base;
}

/** Where the dish is said to land, for the person's ear. */
const dishWords = (k) => (k.dishes.length ? low(list(k.dishes.map((m) => m.name))) : '');
const firstName = (s) => String(s || '').split(/\s+/)[0] || 'Chef';
const gm = (d) => d?.profile?.gm || 'The manager';
const hi = (k) => `Hi ${k.chef === 'the chef' ? 'Chef' : firstName(k.chef)},`;
const signed = (d) => `Thanks,\n${gm(d)}, ${d?.profile?.name || 'the restaurant'}`;
const nights = (k) => (k.mv ? `on ${list(k.mv.days.map((x) => DAY_NAME[x]))}` : 'on our busy nights');
const firstNight = (k) => (k.mv?.days?.length ? DAY_NAME[k.mv.days[0]] : 'the first busy night');

/** A note to the chef asking someone to watch the line for one busy hour. The person sends it. */
export function walkDraft(d, k) {
  const where = k.jam && k.stationsKnown ? `Our kitchen screen says ${k.st} holds most of the late tickets. I'd like to see it with our own eyes before we change anything.` : 'I would like to know where food waits before we change anything.';
  return {
    to: k.chef,
    subject: `Watching the line, ${k.when}`,
    body: `${hi(k)}\n\n${k.mv ? `On ${k.when}` : 'On our next busy night, at the dinner rush'}, could you or the sous chef step back for one hour and note where plates wait: on a station, at the pass, or for a runner? A tally on the back of a ticket is plenty.\n\n${where}\n\n${signed(d)}`,
  };
}

/** A prep note to the chef: the busy station's sides, sauces and garnishes ready before the rush, off a prep cook who is near overtime. */
export function prepDraft(d, k) {
  const dishes = dishWords(k);
  const long = k.prepLong ? `\n\n${k.prepLong.name} is on track for a long week on the prep schedule, so could a line cook do this prep before service instead?` : '';
  return {
    to: k.chef,
    subject: `Prep before the rush, ${k.when}`,
    body: `${hi(k)}\n\nCould we have ${k.st}'s sides, sauces and garnishes${dishes ? ` for ${dishes}` : ''} portioned and ready before ${k.before}${k.mv ? ` ${nights(k)}` : ''}? Then ${k.st} only cooks the main item at the peak, and the sides fire when the ticket prints.${long}\n\nPrep to what we expect to sell, not to a full pan, so nothing goes to waste. I'll log it as a kitchen test on Kitchen speed so we can see if it helps.\n\n${signed(d)}`,
  };
}

/** A note to the chef moving one dish to the station whose cook said they can take it. */
export function moveDraft(d, k) {
  const dish = k.moveDish ? `the ${low(k.moveDish.name)}` : 'one dish';
  const to = k.next ? `the ${low(k.next.name)}` : 'another station';
  const grilled = soldGrilled(k.moveDish) ? `\n\nThe menu calls it grilled, so let's keep the grill marks: mark it on ${k.st} for a minute and finish it on ${to}. If that doesn't work, we change the menu wording.` : '';
  return {
    to: k.chef,
    subject: `Moving ${dish} off ${k.st}, ${k.when}`,
    body: `${hi(k)}\n\nCould we move ${dish} from ${k.st} to ${to} ${k.mv ? `${nights(k)} from ${hourRange(k.mv.from, k.mv.to)}` : 'at the dinner rush'}? ${cap(k.take)} said they can take one more dish, and it frees ${k.st} for what has to cook there.${grilled}\n\nCould ${k.take} make it at lineup so we can taste it before ${firstNight(k)}? I'll log it as a kitchen test on Kitchen speed so we can see if it helps.\n\n${signed(d)}`,
  };
}

/** A note to the chef: mark the slow dish on the grill and finish it in the oven. The chef signs off. */
export function markDraft(d, k) {
  const dish = k.markDish ? `the ${low(k.markDish.name)}` : 'our slowest grill dish';
  return {
    to: k.chef,
    subject: `Mark and finish ${dish}, ${k.when}`,
    body: `${hi(k)}\n\nCould we try marking ${dish} on ${k.st} and finishing it in the oven ${k.mv ? `${nights(k)} from ${hourRange(k.mv.from, k.mv.to)}` : 'at the dinner rush'}? Then it holds a grill spot for a couple of minutes instead of the whole cook.\n\nIt needs oven space at the rush and someone checking temps, so it is your call. Could we try one at lineup before ${firstNight(k)}? I'll log it as a kitchen test on Kitchen speed so we can see if it helps.\n\n${signed(d)}`,
  };
}

/** A note to the chef: the strong cook on the slow dishes, the new cook on sides. */
export function pairDraft(d, k) {
  const main = k.markDish ? `the ${low(k.markDish.name)}` : 'the main items';
  return {
    to: k.chef,
    subject: `Who cooks what on ${k.st}, ${k.when}`,
    body: `${hi(k)}\n\nWe have two on ${k.st} and one is new. ${k.mv ? `On ${k.when}` : 'On busy nights'}, could the stronger cook take ${main} and the new cook take the sides and simpler plates? The new cook can learn ${main} on quieter nights.\n\nI'll log it as a kitchen test on Kitchen speed so we can see if it helps.\n\n${signed(d)}`,
  };
}

/** The trial this conversation chose, as the Kitchen page saves one. */
const trialChosen = (k, extra = {}) => ({ kind: 'trial', station: k.jam?.name || '', from: k.mv?.from ?? null, to: k.mv?.to ?? null, days: (k.mv?.days || []).join(' '), ...extra });

/** How a reply about the cooks was heard, when it said more than the answer. */
function heardBack(k, text) {
  const h = heardCooks(text);
  if (h.newCook && h.cooks !== 'one') return `Two on ${k.st} and one is new, so it is skill, not hands.`;
  return null;
}

/** The order the choices are laid out in: the cheap fixes first, and a slow dish the person named right after the move. */
const ORDER = ['connect', 'fix-feed', 'bag-spot', 'expo-only', 'fire-pace', 'move-dish', 'prep-ahead', 'pair', 'add-cook', 'mark-finish', 'walk'];

export const kitchen = {
  area: 'kitchen',
  page: 'kitchen',
  topics: ['kitchen', 'service', 'seats'],
  name: 'kitchen speed',

  matches(message) {
    const q = low(message);
    const hits = WORDS.filter((w) => w.test(q)).length;
    return Math.min(1, hits * 0.5 + (/\b(slow|faster|speed|late)\b/.test(q) && hits ? 0.25 : 0));
  },

  facts(d, ctx = {}) {
    const k = shape(d, ctx);
    const P = k.P;
    const name = d?.profile?.short || d?.profile?.name || 'this restaurant';
    const f = (id, text, claim) => ({ id: `kitchen:${id}`, topic: 'kitchen', label: 'Kitchen speed', go: 'kitchen', text, ...(claim ? { claim } : {}) });
    if (k.locked) return [f('feed', `No kitchen screen is connected at ${name}, so there are no ticket times yet. ${k.feed?.note || 'Ticket times come from a kitchen display; nobody has to time tickets by hand.'}`)];
    const out = [];
    if (P.peak != null) out.push(f('peak', `${P.headline}. ${P.peakWords} peaks at ${P.peak} minutes for food against a ${P.target} minute goal. ${P.late.length} of ${P.busyHours} busy dinner hours on Friday and Saturday run late.`, 'obs'));
    if (P.stations?.length) out.push(f('line', `${P.stationMeaning === 'late' ? 'Where late tickets wait' : 'Share of all tickets by station'}: ${P.stations.map((s) => `${s.name} ${s.share}%`).join(', ')}.`, 'obs'));
    if (P.rush && !P.rush.held) out.push(f('rush', `The line stays on time up to about ${P.rush.limit} orders an hour. That split fits ${P.rush.right} of ${P.rush.of} hours.`, 'obs'));
    if (P.move) out.push(f('move', `The trial the Kitchen page suggests: ${P.move.title}. ${P.move.how}`));
    if (k.dishes.length && (k.jam || k.broken)) out.push(f('dishes', `By the kitchen's own notes, ${list(k.dishes.map((m) => m.name))} land on ${k.st}. ${k.dishes.map((m) => `${m.name} sells ${m.units} a week`).join('; ')}.`, 'obs'));
    if (k.feed && k.feed.state !== 'healthy') out.push(f('feed', `Kitchen screen: ${k.feed.state}, last sent ${k.feed.last}. ${k.feed.note || ''}`.trim()));
    out.push(f('worth', k.worth || (k.waitlistOff ? 'Faster tickets are worth money only when the room is full and guests wait. Without a waitlist, that cannot be shown.' : 'Faster tickets are worth money only when the room is full and guests wait.')));
    out.push(f('rules', `A kitchen test changes one thing at a time and needs ${TRIAL_NIGHTS} changed nights before it reports a result, against the same hours in the six weeks before.`));
    if (k.broken && !k.pass && k.cost.value != null) {
      const c = k.cost;
      out.push(f('cook-cost', `A second line cook on ${k.st}, ${k.when}, is ${plural(c.hours, 'hour')} a night on ${plural(c.nights, 'night')}: about ${money(Math.round(c.value))} a week at your line cook pay of ${money(c.rate, { cents: c.rate % 1 !== 0 })} an hour. Estimated from your own pay records, before payroll taxes.`, 'est'));
    }
    if (k.broken && !k.pass && k.prepLong) {
      const p = k.prepLong;
      const rule = p.law.known ? ` In ${p.law.where}, overtime starts after ${p.law.weekly} hours in a week. That is a summary; confirm with your payroll provider.` : '';
      out.push(f('prep-long', `${p.name}, a prep cook, is on track for ${p.projected} hours this week by the schedule.${rule}`, 'est'));
    }
    (P.trials || []).forEach((tr, i) => {
      const r = tr.result || {};
      out.push(f(`trial:${i}`, `Kitchen test "${tr.title}" (${tr.status}): ${r.before ?? 'no'} minutes before, ${r.after ?? 'no'} minutes since, over ${plural(r.nightsIn || 0, 'night')}. Reading: ${r.state}.`, k.partial ? 'est' : 'obs'));
    });
    return out;
  },

  diagnose(d, ctx = {}) {
    const k = shape(d, ctx);
    const P = k.P;
    const findings = [];
    const needs = [];
    if (k.locked) {
      needs.push('A kitchen screen (KDS) connected, for ticket times by station');
      const f = { id: 'no-times', title: 'No ticket times yet', say: 'I cannot see your ticket times yet. Connect your kitchen screen and I can find the station holding food up.', detail: 'Ticket times come from a kitchen display. Nobody has to time tickets by hand. Until then, I can still help from what you see on the line.', cites: ['kitchen'], needs: needs[0] };
      return { findings: [f], lead: f, clear: false, needs };
    }
    if (P.peak == null) {
      const f = { id: 'no-busy', title: 'No busy-night times yet', say: 'I have no busy-night ticket times yet. Once Friday and Saturday dinner come in, I can read the line.', cites: ['kitchen'] };
      return { findings: [f], lead: f, clear: true, needs: ['Friday and Saturday dinner ticket times'] };
    }
    if (!k.broken) {
      findings.push({ id: 'on-time', title: 'The kitchen is keeping up', say: `Your kitchen is keeping up. The slowest hour, ${P.peakWords}, runs ${P.peak} minutes against a ${P.target} minute goal.`, detail: `${P.late.length} of ${P.busyHours} busy dinner hours run a little over. That is close enough that changing the line could cost more than it saves.`, cites: ['kitchen'] });
    } else {
      const where = k.jam && k.stationsKnown ? `The ${low(k.jam.name)} holds ${k.jam.share}% of the late tickets.` : 'I cannot see which station holds them up yet.';
      // A smaller share of late tickets is not an idle station: say only the comparison the data backs, and ask its cook.
      const detail = [
        `${P.late.length} of ${P.busyHours} busy dinner hours run late.`,
        k.pass ? 'The food is cooked; it is waiting at the pass. The fix is at expo, not on the line.' : k.room ? `The ${low(k.next.name)} holds ${k.next.share}% of late tickets, far fewer than the ${low(k.jam.name)}.` : '',
        k.dishes.length ? `Your kitchen notes say ${dishWords(k)} land on ${k.st}.` : '',
        k.worth ? `I cannot put a dollar figure on it. ${k.worth}` : '',
      ].filter(Boolean).join(' ');
      findings.push({ id: 'bottleneck', title: k.jam ? `The ${low(k.jam.name)} is holding food up` : 'Food runs late at the rush', say: `${P.peakWords} is your slowest hour, at ${P.peak} minutes against a ${P.target} minute goal. ${where}`, detail, cites: ['kitchen'] });
    }
    if (P.rush && !P.rush.held && k.broken) findings.push({ id: 'rush', title: 'Your rush point', say: `Your line stays on time up to about ${P.rush.limit} orders an hour. Past that, tickets run late.`, detail: 'That is where to aim prep and people: the hours that go over it.', cites: ['kitchen'] });
    if (k.dishes.length && k.broken) findings.push({ id: 'dishes', title: `What lands on ${k.st}`, say: `${((x) => x.charAt(0).toUpperCase() + x.slice(1))(list(k.dishes.map((m) => `${low(m.name)} sells ${m.units} a week`)))}. Your kitchen notes say ${k.dishes.length === 1 ? 'it lands' : 'they land'} on ${k.st}.`, cites: ['kitchen', 'menu'] });
    if (k.stale) findings.push({ id: 'feed', title: 'The kitchen screen stopped sending', say: 'Your kitchen screen stopped sending ticket times. Nothing on the line can be measured until it is fixed.', detail: k.feed.note || '', cites: ['sources'], needs: 'Your kitchen screen export running again' });
    else if (k.partial) findings.push({ id: 'feed', title: 'Hourly averages only', say: 'Your kitchen screen sends hourly averages, not each ticket. So a change can be estimated, not measured.', cites: ['sources'], needs: 'Each ticket time from your kitchen screen' });
    if (k.stale) needs.push('Your kitchen screen export running again');
    if (k.partial) needs.push('Each ticket time from your kitchen screen, to measure a change instead of estimating it');
    if (!k.stationsKnown) needs.push('Ticket times by station, to see where late tickets wait');
    if (k.broken && k.jam && !k.pass && !k.dishes.length) needs.push(`Which dishes land on ${k.st}`);
    if (k.broken && k.waitlistOff) needs.push('A waitlist, to show faster food seats more guests');
    return { findings, lead: findings[0] || null, clear: !k.broken, needs };
  },

  questions(d, ctx = {}, slots = {}) {
    const k = shape(d, ctx, slots);
    const s = k.slots;
    if (!k.locked && !k.broken) return [];
    const ack = (id, text) => heardBack(k, text);
    const where = {
      id: 'where', ask: 'When food runs late, where do plates wait?',
      why: 'Food stuck on a station needs a cooking fix. Food stuck at the pass needs an expo fix. They are different jobs.',
      answers: [{ id: 'station', label: 'On a cooking station', words: [/\b(grill|saute|fry|fryer|station|stations|line|cooking|oven|flat ?top)\b/] }, { id: 'pass', label: 'At the pass', words: [/\b(pass|expo|window|lamp|runners?|bags?|plating)\b/] }, { id: 'unsure', label: 'Not sure', words: UNSURE }],
      free: true, skipIf: k.stationsKnown,
    };
    if (k.pass) {
      return [where, {
        id: 'expo', ask: 'On a busy Saturday night, who runs the pass?',
        why: 'Expo is a full job at the rush. A chef who also cooks, or whoever is free, lets plates sit.',
        answers: [{ id: 'chef', label: 'The chef, while cooking', words: [/\b(chef|cook|cooks|sous|kitchen manager)\b/] }, { id: 'own', label: 'Someone only on expo', words: [/\b(only|dedicated|own|expeditor|just expo)\b/] }, { id: 'anyone', label: 'Whoever is free', words: [/\b(whoever|anyone|anybody|nobody|no one|free|servers?|depends)\b/] }],
        free: true, lasting: true,
        note: (a) => (a === 'chef' ? 'Our chef runs the pass while cooking on busy nights' : a === 'own' ? 'We have someone only on expo on busy nights' : a === 'anyone' ? 'Whoever is free runs our pass on busy nights' : null),
      }, {
        id: 'bags', ask: 'Do delivery and takeout bags go through the same pass as dine-in plates?',
        why: 'Bags waiting to be checked are the most common thing holding plates under the lamp.',
        answers: [{ id: 'yes', label: 'Yes, same pass', words: [/^(yes|yeah|yep|same|they do)\b/, /\bsame (pass|window|spot)\b/] }, { id: 'no', label: 'No, they have a spot', words: [/^(no|nope|nah)\b/, /\b(separate|own spot|own station|different)\b/] }],
        free: true, skipIf: !k.delivery, lasting: true,
        note: (a) => (a === 'no' ? 'Delivery bags have their own spot, apart from the pass' : null),
      }].filter((q) => !q.skipIf);
    }
    // Moving a dish is only a choice when there is a station to move it to; and it is weighed only once its cook is asked.
    const movable = !k.locked && !!k.jam && !!k.next;
    return [where, {
      id: 'cooks', ask: `On a busy Saturday night, how many cooks work ${k.st}?`,
      why: 'One cook on a busy station is a people limit. Two cooks and still slow is a space or menu limit, and the fix is different.',
      answers: COOKS, ack,
      // Already said in another answer ("2 guys on grill"): not asked again.
      free: true, lasting: true, skipIf: !('cooks' in slots) && (s.cooks === 'one' || s.cooks === 'two'),
      note: (a) => (a === 'one' ? `We run one cook on ${k.st} on busy nights` : a === 'two' ? `We run two or more cooks on ${k.st} on busy nights` : null),
    }, {
      id: 'prep', ask: `Is anything for ${k.dishes.length ? dishWords(k) : k.st} cut, sauced or cooked to order that could be done before service?`,
      why: 'Work moved before service is the cheapest fix. It frees the busy station without a new cook or a menu change.',
      answers: PREP, ack,
      free: true,
    }, {
      id: 'equip', ask: `At the peak, is ${k.st} full, with no room for one more order?`,
      why: 'If the station itself is full, a second cook will not help. The load has to move.',
      answers: EQUIP, ack,
      // With two cooks a second one is off the table, so whether the station is full no longer changes the advice.
      free: true, skipIf: k.locked || (!('equip' in slots) && s.cooks === 'two'), lasting: true,
      note: (a) => (a === 'full' ? `${cap(k.st)} is full at the peak` : null),
    }, {
      id: 'take', ask: `At the busiest hour, could ${k.take} take one more dish?`,
      why: `A station with fewer late tickets is not an idle one. If ${k.take} is slammed too, moving a dish just moves the jam.`,
      answers: TAKE, ack,
      // Not asked when the answers already pick another fix: prep that can move before service, or one cook with room beside him.
      free: true, skipIf: !movable || (!('take' in slots) && (s.prep === 'yes' || (s.cooks === 'one' && s.equip === 'room'))),
    }].filter((q) => !q.skipIf);
  },

  options(d, ctx = {}, slots = {}) {
    const k = shape(d, ctx, slots);
    const s = k.slots;
    if (!k.locked && !k.broken) return [];
    const proves = proofWords(k);
    const testable = !k.locked && !k.stale;
    const go = { kind: 'go', page: 'kitchen' };
    const out = [];
    if (k.locked) out.push({
      id: 'connect', title: 'Connect your kitchen screen',
      say: 'Ticket times come from it. Then I can show which station holds food up, by hour.',
      tradeoff: 'It fixes no ticket by itself, and it needs someone with access to your kitchen screen settings.',
      effort: 'a few minutes', risk: { level: 'low', why: 'It only reads times; it changes nothing in the kitchen.' },
      act: { kind: 'go', page: 'connect' }, proves: 'Ticket times by station show up on Kitchen speed.', testable: true,
      chosen: { kind: 'connect' },
    });
    if (k.stale) out.push({
      id: 'fix-feed', title: 'Fix the kitchen screen export',
      say: 'Ticket times stopped coming in. Every change after this can be measured.',
      tradeoff: 'It fixes no ticket by itself. But a change you cannot measure is a guess.',
      effort: 'a few minutes', risk: { level: 'low', why: 'It only reads times; it changes nothing in the kitchen.' },
      act: { kind: 'go', page: 'sources' }, proves: 'New ticket times show up on Kitchen speed.', testable: true,
      chosen: { kind: 'feed' },
    });
    if (k.pass && !k.locked) {
      if (k.delivery && slots.bags !== 'no') out.push({
        id: 'bag-spot', title: `Give delivery bags their own check spot, ${k.when}`,
        say: 'Someone else checks the bags, so expo only runs the dining room.',
        tradeoff: 'It takes a person or a corner of counter at the busiest time, and the bags need their own ticket printer or screen.',
        effort: 'this week', risk: { level: 'low', why: 'You can put it back after one night if it gets in the way.' },
        act: go, proves, testable, chosen: trialChosen(k, { id: 'bag-spot' }),
      });
      out.push({
        id: 'expo-only', title: `Put one person on expo only, ${k.when}`,
        say: 'One person reads tickets, calls fires and checks plates, and cooks nothing.',
        tradeoff: 'It takes a cook or a manager off something else at the peak.',
        effort: 'this week', risk: { level: 'low', why: 'It is a role for two hours, not a new hire.' },
        act: go, proves, testable, chosen: trialChosen(k, { id: 'expo-only' }),
      });
      out.push({
        id: 'fire-pace', title: 'Fire mains when the first course clears, not when the order prints',
        say: 'Plates come up when the table is ready, so fewer sit under the lamp.',
        tradeoff: 'Servers have to fire each course, and a missed fire makes a table wait longer.',
        effort: 'today', risk: { level: 'medium', why: 'It depends on every server firing on time.' },
        act: go, proves, testable, chosen: trialChosen(k, { id: 'fire-pace' }),
      });
    }
    if (!k.pass) {
      // Only when the receiving station's cook can take it: a smaller share of late tickets is not room.
      if (!k.locked && k.next && k.jam && s.take === 'yes') {
        const dish = k.moveDish ? `the ${low(k.moveDish.name)}` : 'one dish';
        out.push({
          id: 'move-dish', title: `Move ${dish} from ${k.st} to the ${low(k.next.name)}, ${k.when}`,
          say: `Spread the load: ${k.st} hands one dish to ${k.take}, who can take it.`,
          tradeoff: [
            `${cap(k.take)} needs to learn it. Taste it at lineup before the first night.`,
            soldGrilled(k.moveDish) ? `The menu says grilled. Mark it on ${k.st} for a minute and finish it on the ${low(k.next.name)}, or change the menu wording.` : 'It can come out a little different.',
          ].join(' '),
          effort: 'this week', risk: { level: k.room ? 'medium' : 'high', why: k.room ? 'The new station can be slow on the dish for the first night or two.' : 'By your records that station is busy too, so the jam can just move there.' },
          act: { kind: 'email', ...moveDraft(d, k) }, proves, testable, chosen: trialChosen(k, { id: 'move-dish', dish: k.moveDish?.name || '' }),
          objects: [low(k.next.name)],
        });
      }
      const long = k.prepLong;
      out.push({
        id: 'prep-ahead', title: `Prep the sides and sauces for ${k.st} before ${k.before}`,
        say: 'Cut, sauce and portion before service, then fire the sides when the ticket prints.',
        tradeoff: long
          ? `It adds afternoon prep, and your prep cook ${long.name} is on track for a long week${long.law.known ? ', past overtime' : ''}. Give this prep to a line cook before service. Prep too far ahead goes to waste.`
          : 'It adds prep time in the afternoon, and anything prepped too far ahead can go to waste.',
        effort: 'today', risk: { level: 'low', why: 'It changes no recipe and no station.' },
        act: { kind: 'email', ...prepDraft(d, k) }, proves, testable, chosen: trialChosen(k, { id: 'prep-ahead' }),
      });
      if (!k.locked && k.newCook && s.cooks === 'two') {
        const main = k.markDish ? `the ${low(k.markDish.name)}` : 'the main items';
        out.push({
          id: 'pair', title: `Put the stronger cook on ${main} and the new cook on sides, ${k.when}`,
          say: 'Same two people, each on what they do best at the peak. It is skill, not hands.',
          tradeoff: `The new cook learns ${main} more slowly, on quieter nights instead.`,
          effort: 'today', risk: { level: 'low', why: 'It changes who does what, not the menu or the schedule.' },
          act: { kind: 'email', ...pairDraft(d, k) }, proves, testable, chosen: trialChosen(k, { id: 'pair' }),
        });
      }
      if (s.equip !== 'full' && s.cooks !== 'two' && !k.locked) {
        const c = k.cost;
        const priced = c.value != null
          ? `It costs about ${money(Math.round(c.value))} a week in cook hours, estimated from your own pay records.`
          : c.rate == null ? 'It costs extra cook hours every busy night. Add your line cook pay to the staff list and I can price it.' : 'It costs extra cook hours every busy night.';
        out.push({
          id: 'add-cook', title: `Put a second cook on ${k.st}, ${k.when}`,
          say: 'A second pair of hands on the busy station, at the peak only.',
          tradeoff: `${priced} It does nothing if the station itself is full.`,
          effort: 'this week', risk: { level: 'low', why: 'It is a schedule change you can undo next week.' },
          act: go, proves, testable, chosen: trialChosen(k, { id: 'add-cook' }),
        });
      }
      if (!k.locked) {
        const dish = k.markDish ? `the ${low(k.markDish.name)}` : 'the slowest grill dish';
        out.push({
          id: 'mark-finish', title: `Mark ${dish} on ${k.st} and finish it in the oven, ${k.when}`,
          say: `Mark it on ${k.st}, then finish it in the oven, so it holds a spot for a couple of minutes instead of the whole cook.`,
          tradeoff: 'It needs oven space at the rush and someone checking temps. The chef signs off first.',
          effort: 'this week', risk: { level: 'medium', why: 'A cooking change can cost quality if it is rushed. Try it at lineup first.' },
          act: { kind: 'email', ...markDraft(d, k) }, proves, testable, chosen: trialChosen(k, { id: 'mark-finish', dish: k.markDish?.name || '' }),
          objects: ['oven', 'mark', 'finish'],
        });
      }
    }
    if (k.locked || k.partial || k.stale || slots.where === 'unsure' || s.cooks === 'varies') out.push({
      id: 'walk', title: `Watch the line for one busy hour first`,
      say: 'Before changing anything, have someone stand back and note where plates wait.',
      tradeoff: 'It takes a manager or the sous chef off the line for an hour, and it fixes nothing by itself.',
      effort: 'this week', risk: { level: 'low', why: 'It changes nothing on the line.' },
      act: { kind: 'email', ...walkDraft(d, k) }, proves: 'What they see either matches the station times or shows a different hold up.', testable: false,
      chosen: { kind: 'walk' },
    });
    // A slow dish the person named that has to stay on the grill: marking and finishing it comes right after the move.
    const rank = (o) => (o.id === 'mark-finish' && bound(k.named) ? ORDER.indexOf('move-dish') + 0.5 : ORDER.indexOf(o.id));
    return out.sort((a, b) => rank(a) - rank(b));
  },

  recommend(options, slots = {}, d = null, ctx = {}) {
    const has = (id) => options.some((o) => o.id === id);
    const k = d ? shape(d, ctx || {}, slots) : null;
    const s = k ? k.slots : readSlots(slots).s;
    const newCook = k ? k.newCook : readSlots(slots).newCook;
    if (has('connect') && slots.where !== 'unsure' && s.prep !== 'yes') return { id: 'connect', why: 'Without ticket times we are guessing. It takes a few minutes and shows where food waits.' };
    if (has('connect') && has('walk') && slots.where === 'unsure') return { id: 'walk', why: 'You are not sure where food waits, and there are no ticket times yet. One hour watching the line beats a guess.' };
    if (has('fix-feed')) return { id: 'fix-feed', why: 'Your kitchen screen stopped sending times. Fix it first, or we cannot tell whether any change worked.' };
    if (has('walk') && slots.where === 'unsure') return { id: 'walk', why: 'You are not sure where food waits. One hour watching the line beats a guess.' };
    if (has('expo-only') && (slots.expo === 'chef' || slots.expo === 'anyone')) return { id: 'expo-only', why: 'Nobody owns the pass at the rush. One person on expo is the simplest fix.' };
    if (has('bag-spot')) return { id: 'bag-spot', why: 'Bags waiting to be checked hold plates under the lamp. Moving them frees expo for the dining room.' };
    if (has('expo-only')) return { id: 'expo-only', why: 'The food is cooked; it waits at the pass. Someone who only runs expo clears it.' };
    if (has('prep-ahead') && s.prep === 'yes') return { id: 'prep-ahead', why: 'Moving work before service is the cheapest fix. It frees the busy station with no new cook and no menu change.' };
    if (has('pair') && newCook) return { id: 'pair', why: 'You have two cooks and one is new, so it is skill, not hands. Put the strong cook where the slow dishes are.' };
    // Moving a dish is offered only once its new cook said yes; and never when the records show that station busy too.
    const move = options.find((o) => o.id === 'move-dish');
    const roomy = !!move && move.risk.level !== 'high';
    // The person said a dish that has to stay on the grill is the slow one: say why moving a different dish helps it.
    const link = k && bound(k.named) && k.moveDish && k.moveDish !== k.named ? `${cap(low(k.named.name))} has to stay on the grill, so move the ${low(k.moveDish.name)} off to give it room.` : '';
    const moveWhy = (head) => (link ? `${link} ${head}` : head);
    if (s.equip === 'full') {
      if (roomy) return { id: 'move-dish', why: moveWhy('The station is full, so a second cook will not help. The load has to move, and that cook said they can take it.') };
      if (has('mark-finish')) return { id: 'mark-finish', why: 'The station is full, so a second cook will not help. Marking the dish and finishing it in the oven frees the grill without moving it.' };
    }
    if (s.cooks === 'one' && s.equip === 'room' && has('add-cook')) return { id: 'add-cook', why: 'There is room on the station but only one pair of hands. A second cook at the peak uses that room.' };
    if (roomy) return { id: 'move-dish', why: moveWhy('The busy station is the one to fix, and the next cook said they can take one more dish. One dish moved is one change you can measure.') };
    if (has('mark-finish') && k && bound(k.named)) return { id: 'mark-finish', why: `You said the ${low(k.named.name)} is the slow one. Marking it and finishing it in the oven frees the grill without moving it.` };
    if (has('mark-finish') && s.take === 'no') return { id: 'mark-finish', why: 'The next station is slammed too, so moving a dish just moves the jam. Marking and finishing in the oven frees the grill instead.' };
    if (has('prep-ahead')) return { id: 'prep-ahead', why: 'It is the cheapest change to try first, and it touches no recipe.' };
    return options[0] ? { id: options[0].id, why: 'It is the quickest of these to do.' } : null;
  },

  followUp(d, ctx = {}, slots = {}, chosen = null) {
    const k = shape(d, ctx, slots);
    if (!chosen) return { say: 'Nothing to check yet. Pick a choice and I will watch the ticket times for it.', check: { status: 'unknown', proves: 'tickets' } };
    if (chosen.kind === 'connect') {
      return k.locked
        ? { say: 'Your kitchen screen is not connected yet. Once it is, I will read the line.', act: { kind: 'go', page: 'connect' }, check: { status: 'waiting', proves: 'feed' } }
        : { say: 'Your kitchen screen is connected. Ask me what is slowing the kitchen down.', check: { status: 'worked', proves: 'feed' } };
    }
    if (chosen.kind === 'feed') {
      return k.stale
        ? { say: 'Ticket times are still not coming in. The export needs fixing on Connections.', act: { kind: 'go', page: 'sources' }, check: { status: 'waiting', proves: 'feed' } }
        : { say: 'Ticket times are coming in again. Now a change on the line can be measured.', check: { status: 'worked', proves: 'feed' }, reopen: true };
    }
    if (chosen.kind === 'walk') {
      return { say: 'Once you know where plates wait, pick the next step. Tell me what they saw.', detail: 'If it was a station, we spread its load. If it was the pass, we fix expo.', check: { status: 'unknown', proves: 'walk' }, reopen: true };
    }
    if (k.locked) return { say: 'There are no ticket times to check it against. Only your cooks can tell until a kitchen screen is connected.', act: { kind: 'go', page: 'connect' }, check: { status: 'unknown', proves: 'tickets' } };
    if (k.stale) return { say: 'Your kitchen screen stopped sending times, so I cannot measure it. Fix the export first.', act: { kind: 'go', page: 'sources' }, check: { status: 'unknown', proves: 'tickets' } };
    // This choice's trial only: the same station and hours, started on or after the day it was chosen, and,
    // when the trial says which change it was, that change. An older trial on the same hours is another change.
    const since = chosen.at ? String(chosen.at).slice(0, 10) : '';
    const change = (tr) => tr.change || tr.option || null;
    const trials = (k.P.trials || []).filter((tr) => (tr.station || '') === (chosen.station || '') && Number(tr.from) === Number(chosen.from) && Number(tr.to) === Number(chosen.to)
      && (!change(tr) || !chosen.id || change(tr) === chosen.id)
      && (!since || String(tr.start || tr.at || '').slice(0, 10) >= since));
    const tr = trials[trials.length - 1];
    if (!tr) return { say: 'I do not see it on Kitchen speed yet. Log it there as a kitchen test so I can measure it.', detail: 'A Kitchen test compares the same hours against the six weeks before. A trial started before this choice is a different change, so I do not count it.', act: { kind: 'go', page: 'kitchen' }, check: { status: 'waiting', proves: 'trial' } };
    const r = tr.result || {};
    const est = k.partial ? ' This is estimated from hourly averages, not each ticket.' : '';
    const nums = { before: r.before ?? null, after: r.after ?? null };
    if (r.state === 'measuring') return { say: `It is running. So far I have ${plural(r.nightsIn || 0, 'changed night')}, and I need ${TRIAL_NIGHTS}.`, detail: 'I will read it again after the next busy night.', check: { status: 'waiting', proves: 'trial', trial: tr.id, ...nums } };
    if (r.state === 'better') return { say: `It worked. Those hours went from ${r.before} to ${r.after} minutes.`, detail: `Keep it, and mark it kept on Kitchen speed.${est}`, act: { kind: 'go', page: 'kitchen' }, check: { status: 'worked', proves: 'trial', trial: tr.id, ...nums } };
    if (r.state === 'worse') return { say: `It went the wrong way: ${r.before} to ${r.after} minutes. Stop the trial and try another choice.`, detail: est.trim(), act: { kind: 'go', page: 'kitchen' }, check: { status: 'worse', proves: 'trial', trial: tr.id, ...nums } };
    if (r.state === 'same') return { say: `No real change: ${r.before} to ${r.after} minutes. Let us try the next choice.`, detail: est.trim(), check: { status: 'unknown', proves: 'trial', trial: tr.id, ...nums }, reopen: true };
    return { say: 'That trial was stopped before it had enough nights to read.', detail: 'Start it again, or pick another choice.', act: { kind: 'go', page: 'kitchen' }, check: { status: 'unknown', proves: 'trial', trial: tr.id, ...nums } };
  },
};

export default kitchen;
