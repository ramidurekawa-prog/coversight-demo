/**
 * The menu consultant: what each plate earns, which dishes have room on
 * price, which plates cost too much to make, which dishes deserve a better
 * spot and which ones no longer earn theirs. Written to
 * lib/ai/consult/contract.js, in the shape of the purchasing reference. Pure.
 *
 * It reads the room's own records first: the Menu page's own model
 * (lib/data/page/menu.js menuView: Price Lab's moves inside the room's price
 * fence, the four corners of the plate map, plates over the food-cost bar)
 * and the room's past menu tests. Price Lab is the only thing that prices a
 * dish; every figure here is one it, the menu or the plan already computed.
 * Menu is a price-setting lever, so nothing here reads or mentions what other
 * restaurants charge, and nothing is pooled: advice comes only from this
 * room's own sales, plate costs and past price tests.
 *
 * It asks only what the records cannot say and what changes the advice: the
 * dish the owner will never touch, how regulars take a price rise and when
 * prices last went up (both skipped when the room's own price history
 * already shows how guests react), printed or digital menus, and whether the
 * kitchen can change a plate (or, for a busy plate that already costs little,
 * whether servers can offer an add-on). The printed, plate and add-on
 * questions take only their quick answers; words that answer another
 * question ("they hate it when prices go up") are filed there instead, and a
 * "no price rises" anywhere takes price moves off the table.
 *
 * An experienced operator's order of work, written as options: fix the
 * recipe costs before trusting any margin (and re-cost a costly plate before
 * pricing it), raise one price at a time inside the fence and test it,
 * re-plate a dish that sells a lot but earns well under the average before
 * touching its price, sell an add-on with a busy plate that is already
 * healthy, give the best spot to a dish that earns a lot but sells little,
 * and fix or drop the dish that does neither against its own kind (a dessert
 * against desserts). Every act is the existing price approval sheet or a
 * screen; Sous never changes a price.
 */
import { money } from '../../data/model.js';
import { HIGH_FOOD, menuView } from '../../data/page/menu.js';
import { reactionWord } from '../../data/page/menu-lab.js';
import { CLAIM_SAY } from './contract.js';

const LABEL = 'Menu prices';
const low = (s) => String(s || '').toLowerCase();
const cap = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
const lowerFirst = (s) => String(s || '').charAt(0).toLowerCase() + String(s || '').slice(1);
const norm = (s) => low(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
const list = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const WORD = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const numWord = (n) => WORD[n] ?? String(n);
/** Whole dollars, as the menu and the plan show a weekly figure. */
const $ = (n) => money(Math.round(n));
/** A menu price as the Menu page writes it: cents only when it has them. */
const $p = (n) => money(n, { cents: n % 1 !== 0 });
/** A plate cost or what a plate earns: always with cents. */
const $c = (n) => money(n, { cents: true });
const pct0 = (x) => `${Math.round(x * 100)}%`;
const pct1 = (x) => `${(x * 100).toFixed(1)}%`;
/** Dishes a kitchen can re-plate (a drink is a pour, not a plate). */
const PLATED = new Set(['Food', 'Dessert']);
const isDrink = (m) => m && !PLATED.has(m.cat);
const noun = (m) => (isDrink(m) ? 'drinks' : 'plates');
const each = (m) => (isDrink(m) ? 'a glass' : 'a plate');
/** A dish nobody should be told to drop on margin alone. */
const KEEP_ANYWAY = /\bkids?\b|\bchild/i;
/** The product's price fence defaults (Limits & alerts), used when the room has saved none. */
const FENCE = { maxPrice: 8, priceGap: 6 };
const OUTCOME = {
  verified: 'it held up in a test and counts',
  limited: 'it held up in a test, with limits',
  reversed: 'it was reversed after a test',
  inconclusive: 'the test could not tell',
  directional: 'it moved the right way, but not clearly enough to count',
  testing: 'it is being tested now',
  data: 'its test is on hold until the data is fixed',
};

const WORDS = [/\bmenu\b/, /\bmenus\b/, /\bdish(es)?\b/, /\bplates?\b/, /\bplate cost/, /\brecipe cost/, /\bmargins?\b/, /\bpric(e|es|ed|ing)\b/, /\braise (my |our |the )?prices?\b/, /\bprice (rise|increase|test|move|change)/, /\bportions?\b/, /\bre-?plat/, /\bentrees?\b/, /\bappetizers?\b/, /\bspecials?\b/, /\bstars?\b/, /\bdogs?\b/, /\bplow ?horses?\b/, /\bpuzzles?\b/, /\bmenu engineering\b/, /\bwhat (each|a) (plate|dish) earns\b/, /\bbest ?sellers?\b/, /\bcharge (more|less)\b/, /\bprice lab\b/];

/* ------------------------------------------------------------------ what the records say */

const VIEWS = new WeakMap();
/** The room's price fence: the saved Limits & alerts (`fences`, either the saved value or its `f`), else the defaults. */
function fenceOf(ctx = {}) {
  const f = ctx.fences?.f || ctx.fences || {};
  return { maxPrice: Number.isFinite(f.maxPrice) ? f.maxPrice : FENCE.maxPrice, priceGap: Number.isFinite(f.priceGap) ? f.priceGap : FENCE.priceGap };
}

/** The Menu page's own model for this room at its fence, computed once per room. Null with no menu. */
function view(d, ctx = {}) {
  if (!d?.menu?.menu?.length) return null;
  const fence = fenceOf(ctx).maxPrice;
  let byFence = VIEWS.get(d);
  if (!byFence) { byFence = new Map(); VIEWS.set(d, byFence); }
  if (!byFence.has(fence)) byFence.set(fence, menuView(d, { fence }));
  return byFence.get(fence);
}

const dishOf = (d, key) => (d?.menu?.menu || []).find((m) => m.key === key) || null;
const dishNamed = (d, name) => (d?.menu?.menu || []).find((m) => low(m.name) === low(name)) || null;

/**
 * Every price move for this room, ready ones first: Price Lab's moves from
 * the Menu page, or, for a menu with no price history yet, the plan's own
 * price candidates (the same figures the line check and the plan show).
 */
function priceMoves(d, ctx = {}) {
  const v = view(d, ctx);
  if (!v) return [];
  const lab = v.lab?.dishes || {};
  const shape = (key, x) => {
    const m = dishOf(d, key);
    const L = lab[key] || {};
    return m ? { key, name: m.name, cat: m.cat, title: x.title, from: m.price, to: x.to, value: x.value, lo: x.lo, hi: x.hi, lost: x.lost ?? 0, claim: x.claim || 'mod', blocked: x.blocked || null, approval: `price:${key}:${x.to}`, e: L.e ?? m.e ?? null, changes: L.changes || 0, weeks: L.weeks || 0, units: m.units } : null;
  };
  const fromLab = v.moves.filter((m) => m.kind === 'price' && !m.done).map((m) => shape(m.item, m));
  const moves = fromLab.length ? fromLab : (d.candidates || []).filter((c) => c.kind === 'price' && c.lever === 'Menu' && c.value > 0)
    .map((c) => shape(c.item, { title: c.title, to: c.to, value: c.value, lo: c.lo, hi: c.hi, lost: c.move?.lost, claim: c.claim, blocked: c.blocked }));
  return moves.filter(Boolean).sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked) || b.value - a.value);
}

/** Placement changes the plan already values (a move to the top of the menu), ready ones only. */
const placements = (d, ctx) => (view(d, ctx)?.all || []).filter((m) => m.kind !== 'price' && m.ready && !m.done && m.value > 0);

/** "No menu price rises": a whole-menu refusal, in a reply or the notebook. */
const NO_PRICE = /\b(don'?t|do not|no|won'?t|never) (want to )?rais|\bno (menu )?(price )?(rises?|increases?|hikes?)\b|\bnot raising\b|\bno more price/;
const NO_PRICE_NOTE = /\bno (menu )?price (rises?|increases?)\b|\bnever raise (menu )?prices\b|\bnot raising (menu )?prices\b/i;
/** Notes that put a dish off limits for everything, not only its price. */
const ALL_OFF = /\b(never (change|touch)|untouchable|off limits|don'?t touch)\b/i;
const PRICE_OFF = /\bnever raise\b|\bprice\b/i;

/**
 * What a reply that answered a different question says, so it is filed
 * where it belongs: "they hate it when prices go up, we got yelled at on
 * yelp" is about regulars even when it came in as the answer to "printed or
 * QR?". Only plain, specific words count; a bare yes or no never does.
 */
const CROSS = {
  regulars: [['no', /\b(don'?t|never|rarely) (notice|mind|care)\b/], ['yes', /\b(hate[sd]?|yelp|reviews?|angry|yelled|complain\w*|push(ed|es)? back|upset|furious)\b/]],
  printed: [['printed', /\b(printed|paper|reprint\w*|laminated)\b/], ['digital', /\b(qr|screens?|digital|tablets?)\b/]],
};
/** Each question's quick answers: anything else in its slot is the person's own words. */
const ANSWERS = { untouchable: ['fine', 'that', 'other', 'unsure'], regulars: ['yes', 'some', 'no', 'unsure'], lastchange: ['recent', 'year', 'long'], printed: ['printed', 'digital', 'both'], plate: ['yes', 'quality', 'no'], addon: ['yes', 'have', 'no'] };
/** Questions that take only their quick answers (a reply that answers another question is filed there instead). */
const CLOSED = ['printed', 'plate', 'addon'];

/** What a piece of the person's own words answers: { regulars?, printed?, noprice? }. */
function crossRead(text) {
  const t = norm(text);
  const out = {};
  if (!t) return out;
  for (const [k, pairs] of Object.entries(CROSS)) {
    const hits = pairs.filter(([, re]) => re.test(t)).map(([id]) => id);
    if (k === 'printed' && hits.length === 2) out[k] = 'both';
    else if (hits.length) out[k] = hits[0];
  }
  if (NO_PRICE.test(t)) out.noprice = true;
  return out;
}

/**
 * The answers as the consultant reads them: a reply typed to one question
 * that answers another fills that one, and a closed question's slot holding
 * other words counts as not answered.
 */
function readSlots(slots = {}) {
  const s = { ...slots };
  const texts = [];
  for (const [k, ids] of Object.entries(ANSWERS)) {
    const v = slots[k];
    if (typeof v === 'string' && v && !ids.includes(v)) { texts.push(v); if (CLOSED.includes(k)) delete s[k]; }
    if (typeof slots[`${k}:text`] === 'string') texts.push(slots[`${k}:text`]);
  }
  for (const t of texts) {
    const r = crossRead(t);
    for (const k of ['regulars', 'printed']) if (r[k] && !ANSWERS[k].includes(s[k])) s[k] = r[k];
    if (r.noprice) s.noprice = true;
  }
  if (s.untouchable === 'unsure') delete s.untouchable;
  if (s.regulars === 'unsure') delete s.regulars;
  return s;
}

/** True when the person said no menu price rises: in this conversation or in the room's notebook. */
const noPrice = (ctx = {}, slots = {}) => !!readSlots(slots).noprice || (ctx.notes || []).some((n) => NO_PRICE_NOTE.test(n?.text || ''));

/** Dishes named in a piece of text: the full name, the name without its note, or a word only that dish has ("ribeye"; never "salad"). */
function dishesIn(d, texts) {
  const menu = (d?.menu?.menu || []).filter((m) => !m.balancing);
  const ts = texts.filter(Boolean).map(norm);
  if (!ts.length) return [];
  const count = {};
  menu.forEach((m) => new Set(norm(m.name).split(' ')).forEach((w) => { count[w] = (count[w] || 0) + 1; }));
  return menu.filter((m) => {
    const n = norm(m.name);
    const bare = norm(String(m.name).replace(/\([^)]*\)/g, ''));
    const own = n.split(' ').filter((w) => w.length >= 4 && count[w] === 1);
    return ts.some((t) => ` ${t} `.includes(` ${n} `) || (bare && ` ${t} `.includes(` ${bare} `)) || own.some((w) => ` ${t} `.includes(` ${w} `)));
  });
}

/**
 * The dishes the person put off limits: `price` (never raise its price:
 * every answer in this conversation, and notes about price) and `all`
 * (never change it at all: older notes like "Never change the ribeye").
 * Kitchen-side fixes stay open on a dish whose price only is off limits.
 */
function offLimits(d, ctx = {}, slots = {}, top = null) {
  const price = new Set();
  const all = new Set();
  const s = readSlots(slots);
  if (s.untouchable === 'that' && top) price.add(top.key);
  const said = [slots['untouchable:text'], !ANSWERS.untouchable.includes(slots.untouchable) ? slots.untouchable : ''];
  dishesIn(d, said).forEach((m) => price.add(m.key));
  const notes = (ctx.notes || []).map((n) => n?.text || '').filter((t) => /\b(never (change|touch|raise)|untouchable|off limits|don'?t touch)\b/i.test(t));
  notes.forEach((t) => dishesIn(d, [t]).forEach((m) => (ALL_OFF.test(t) && !PRICE_OFF.test(t) ? all : price).add(m.key)));
  all.forEach((k) => price.add(k));
  return { price, all, has: (k) => price.has(k) };
}

/** Words only this dish has on the menu ("ribeye"), as quick-answer words. */
function dishWords(d, dish) {
  const menu = (d?.menu?.menu || []).filter((m) => !m.balancing);
  const count = {};
  menu.forEach((m) => new Set(norm(m.name).split(' ')).forEach((w) => { count[w] = (count[w] || 0) + 1; }));
  return norm(dish.name).split(' ').filter((w) => w.length >= 4 && count[w] === 1 && /^[a-z0-9]+$/.test(w)).map((w) => new RegExp(`\\b${w}\\b`));
}

/** How a reply in the person's own words was heard, said back in a sentence or two; null when it says nothing Sous can use. */
function heardBack(d, text, top) {
  const r = crossRead(text);
  if (r.noprice) return 'OK, no price rises. I will look for money that does not touch a price.';
  if (r.regulars === 'yes') return 'I hear you: your guests push back when prices go up. Any price step stays small, and we watch reviews.';
  if (r.regulars === 'no') return 'OK, your regulars rarely notice price rises.';
  if (r.printed === 'printed') return 'OK, printed menus, so a change goes out with your next reprint.';
  if (r.printed === 'digital') return 'OK, a screen or QR code, so a change can go out today.';
  if (r.printed === 'both') return 'OK, both, so a change waits for your next reprint.';
  return null;
}

/** A dish's food cost as a share of its price, or null. */
const foodShare = (m) => (m?.cost != null && m.price > 0 ? m.cost / m.price : null);
/** Within this much of the food-cost bar, a plate counts as costly. */
const NEAR_HIGH = 0.9;
/** A plate that sells a lot counts as thin only this far under the average. */
const THIN_UNDER = 0.9;

/**
 * The dishes the consultant talks about besides price moves:
 * - thin: sells a lot but is really under the average (or near the
 *   food-cost bar), ranked by what it falls short by across its sales;
 * - addon: when no plate is thin, the busiest low-cost plate in that corner,
 *   whose move is a paid add-on, never a trim;
 * - gem: earns a lot and sells a little (never a costly plate while the
 *   recipe costs are stale);
 * - rethink: sells little and earns little against its own kind (a dessert
 *   against desserts, a main against mains), mains before desserts.
 */
function picks(d, ctx = {}, slots = {}) {
  const v = view(d, ctx);
  if (!v) return { thin: null, gem: null, rethink: null, addon: null };
  const moves = priceMoves(d, ctx);
  const off = offLimits(d, ctx, slots, moves.find((m) => !m.blocked));
  const price = noPrice(ctx, slots) ? null : moves.filter((m) => !m.blocked && !off.has(m.key))[0];
  const rows = v.list.filter((m) => !m.balancing && m.cm != null && !off.all.has(m.key));
  const avg = v.cmWeighted ?? 0;
  const thin = rows.filter((m) => m.corner === 'thin' && PLATED.has(m.cat) && (m.cm < THIN_UNDER * avg || (foodShare(m) ?? 0) >= NEAR_HIGH * HIGH_FOOD))
    .sort((a, b) => (avg - b.cm) * b.units - (avg - a.cm) * a.units)[0] || null;
  const addon = thin ? null : rows.filter((m) => m.corner === 'thin' && m.cat === 'Food' && (foodShare(m) ?? 1) < NEAR_HIGH * HIGH_FOOD && !KEEP_ANYWAY.test(m.name)).sort((a, b) => b.units - a.units)[0] || null;
  // A plate over the food-cost bar is not featured while the recipe costs are stale: its margin may not be real.
  const shaky = costGap(d)?.stale ? new Set(v.high.map((m) => m.key)) : new Set();
  const gem = rows.filter((m) => m.corner === 'gem' && PLATED.has(m.cat) && m.key !== price?.key && !shaky.has(m.key)).sort((a, b) => b.cm - a.cm)[0] || null;
  const rethink = rethinkOf(rows.filter((m) => m.key !== price?.key));
  return { thin, gem, rethink, addon };
}

/** The weakest plate against its own kind: under its category's average on both what it earns and how often it sells. */
function rethinkOf(rows) {
  const byCat = {};
  rows.filter((m) => PLATED.has(m.cat)).forEach((m) => { (byCat[m.cat] ||= []).push(m); });
  const out = [];
  for (const [cat, ms] of Object.entries(byCat)) {
    if (ms.length < 3) continue;
    const units = ms.reduce((s, m) => s + m.units, 0);
    if (!units) continue;
    const cm = ms.reduce((s, m) => s + m.cm * m.units, 0) / units;
    const popular = 0.7 * (units / ms.length);
    ms.filter((m) => m.cm < cm && m.units < popular && !KEEP_ANYWAY.test(m.name)).forEach((m) => out.push({ m, cat }));
  }
  out.sort((a, b) => Number(a.cat === 'Dessert') - Number(b.cat === 'Dessert') || a.m.cm * a.m.units - b.m.cm * b.m.units);
  return out[0]?.m || null;
}

/** Plain words for a dish's kind, to compare it with its own: "desserts", "dishes". */
const kindOf = (m) => (m?.cat === 'Dessert' ? 'desserts' : 'dishes');

const recipeFeed = (d) => (d?.feeds || []).find((f) => f.name === 'Recipe costs') || null;
/** Plate costs that can't be trusted yet: a stale recipe feed, a guessed cost, or a dish with none. */
function costGap(d) {
  const menu = (d?.menu?.menu || []).filter((m) => !m.balancing);
  const guessed = menu.filter((m) => m.costEstimated || m.cost == null);
  const stale = recipeFeed(d)?.state === 'stale';
  return stale || guessed.length ? { stale, guessed } : null;
}

const menuProofs = (d) => (d?.proofs || []).filter((p) => p.lever === 'Menu');

/**
 * The price move that waits on its own plate cost: the recipe costs are out
 * of date and the dish it prices already costs more than the food-cost bar
 * to make, so the margin behind its figure may be wrong. Re-cost it first.
 */
function costFirst(d, ctx, top) {
  const v = view(d, ctx);
  if (!top || !v || !costGap(d)?.stale) return null;
  const m = v.high.find((x) => x.key === top.key);
  return m ? { name: m.name, share: pct0(m.cost / m.price), last: recipeFeed(d)?.last || 'a while ago' } : null;
}

/** Guests here barely changed orders after past rises: the room's own weeks say so. */
const calmOf = (m) => m.changes >= 2 && m.e != null && Math.abs(m.e) < 0.5;

/** The move's reaction line: what the room's own weeks show, or that there is no history yet. */
const reaction = (m) => (m.changes >= 2 && m.e != null ? `Guests here ${reactionWord(m.e)}` : 'There is no price history for it yet, so the range is wide');
/** The same, as the second spoken sentence of the opening line. */
const reactionSay = (m) => (calmOf(m) ? 'Guests here barely changed orders after past rises.'
  : m.changes >= 2 && m.e != null ? `Guests here ${reactionWord(m.e)}, so a test reads it.`
    : 'There is no price history for it yet, so the range is wide.');
/** How many of it sell, in words: plates or drinks. */
const howMany = (m) => `how many ${noun(m)} sell`;

/* ------------------------------------------------------------------ the records, as facts */

/** One price move as the record every figure about it comes from. */
function moveFact(m) {
  const lost = Math.round(m.lost);
  return {
    id: `menu:move:${m.key}`, topic: 'menu', label: LABEL, go: 'menu', claim: m.claim,
    text: `${m.title}: about ${$(m.value)} a week kept (${CLAIM_SAY[m.claim] || 'modeled'}). Bad case ${$(m.lo)}, good case ${$(m.hi)} a week. About ${lost} fewer ${noun(m)} a week. ${reaction(m)}${m.changes >= 2 ? `, from ${m.changes} price changes in its last ${m.weeks} weeks` : ''}.${m.blocked ? ` On hold: ${m.blocked}` : ''}`,
    say: `${m.title} keeps about ${$(m.value)} a week.`, todo: m.blocked ? 'Bring the recipe costs up to date first.' : 'Approve it, then change it in Toast.',
  };
}

const dishLine = (m) => `${m.name} ${$p(m.price)}, ${m.cost == null ? 'no plate cost yet' : `costs ${$c(m.cost)} to make`}, ${m.units} sold last week${m.cm == null ? '' : `, ${$c(m.cm)} after food`}`;

export function menuFacts(d, ctx = {}) {
  const v = view(d, ctx);
  if (!v) return [];
  const fence = fenceOf(ctx);
  const out = [];
  const moves = priceMoves(d, ctx);
  const ready = moves.filter((m) => !m.blocked);
  const rows = v.list.filter((m) => !m.balancing);
  out.push({ id: 'menu:fence', topic: 'menu', label: LABEL, go: 'fences', text: `Your limit on one price move is ${fence.maxPrice}%, and one move per dish every ${fence.priceGap} weeks.`, say: `Your price limit is ${fence.maxPrice}% a move.`, todo: 'Change it on Limits & alerts.' });
  if (ready.length) {
    const sum = ready.reduce((s, m) => s + m.value, 0);
    out.push({ id: 'menu:moves', topic: 'menu', label: LABEL, go: 'menu', claim: 'mod', text: `${cap(numWord(ready.length))} price ${ready.length === 1 ? 'change is' : 'changes are'} ready inside your limit, worth about ${$(sum)} a week together, modeled.`, say: `${cap(numWord(ready.length))} price ${ready.length === 1 ? 'change is' : 'changes are'} ready.`, todo: 'Start with the first one.' });
  }
  moves.slice(0, 6).forEach((m) => out.push(moveFact(m)));
  placements(d, ctx).forEach((p) => out.push({ id: `menu:place:${p.id}`, topic: 'menu', label: LABEL, go: 'menu', claim: p.claim || 'mod', text: `${p.title}: about ${$(p.value)} a week, ${CLAIM_SAY[p.claim] || 'modeled'}.${p.why ? ` ${p.why}` : ''}`, say: `${p.title}.`, todo: 'Open it on Menu.' }));
  const c = v.corners;
  if (v.cmWeighted != null) out.push({ id: 'menu:map', topic: 'menu', label: LABEL, go: 'menu', claim: 'obs', text: `The average dish earns ${$c(v.cmWeighted)} after food cost. Of your ${rows.length} dishes, ${c.star} sell a lot and earn a lot, ${c.thin} sell a lot and earn a little, ${c.gem} sell a little and earn a lot, and ${c.rethink} sell a little and earn a little.`, say: `The average dish earns ${$c(v.cmWeighted)} after food cost.`, todo: 'Look at the dishes that sell a lot and earn a little first.' });
  out.push({ id: 'menu:dishes', topic: 'menu', label: LABEL, go: 'menu', claim: 'obs', text: `Every dish: ${rows.map(dishLine).join('; ')}.`, say: 'Every dish with its price, plate cost and sales.', todo: '' });
  if (v.high.length) out.push({ id: 'menu:high', topic: 'menu', label: LABEL, go: 'menu', claim: 'obs', text: `${list(v.high.map((m) => `${m.name} (${pct0(m.cost / m.price)} of its price)`))} ${v.high.length === 1 ? 'costs' : 'cost'} more than ${pct0(HIGH_FOOD)} of the price to make.`, say: `${cap(numWord(v.high.length))} ${v.high.length === 1 ? 'dish costs' : 'dishes cost'} more than ${pct0(HIGH_FOOD)} of the price to make.`, todo: 'Weigh the portion and re-cost the plate.' });
  if (v.food) out.push({ id: 'menu:food', topic: 'menu', label: LABEL, go: 'menu', claim: 'obs', text: `Food cost was ${pct1(v.food.now)} of sales ${low(v.period)}, against ${pct1(v.food.then)} ${low(v.food.vs)}.`, say: `Food cost was ${pct1(v.food.now)} of sales.`, todo: '' });
  const gap = costGap(d);
  if (gap) out.push({ id: 'menu:costs', topic: 'menu', label: LABEL, go: 'inputs', claim: 'obs', text: `${gap.stale ? `Your recipe costs are out of date (${recipeFeed(d).last}).` : ''}${gap.guessed.length ? ` ${cap(numWord(gap.guessed.length))} ${gap.guessed.length === 1 ? 'dish has' : 'dishes have'} no real plate cost yet.` : ''}`.trim(), say: 'Some plate costs are out of date.', todo: 'Bring recipe costs up to date on Data inputs.' });
  const lab = v.lab;
  const changes = Object.values(lab?.dishes || {}).reduce((s, x) => s + (x.changes || 0), 0);
  out.push({ id: 'menu:history', topic: 'menu', label: LABEL, go: 'menu', claim: changes ? 'obs' : null, text: changes ? `Price Lab learned how your guests react from ${changes} price changes across ${lab.weeks} weeks of your own sales.` : 'There is no price history here yet, so Price Lab uses a wide range until a test narrows it.', say: changes ? 'Price Lab learned from your own price changes.' : 'There is no price history here yet.', todo: '' });
  menuProofs(d).forEach((p) => out.push({ id: `menu:test:${p.id}`, topic: 'menu', label: LABEL, go: 'proof', claim: p.outcome === 'verified' ? 'book' : 'obs', text: `${p.title}: ${OUTCOME[p.outcome] || p.outcome}.${p.reason ? ` ${p.reason}` : ''}`, say: `${p.title}: ${OUTCOME[p.outcome] || p.outcome}.`, todo: '' }));
  return out.map((f) => (f.claim ? f : (({ claim, ...rest }) => rest)(f)));
}

/* ------------------------------------------------------------------ the consultant */

export const menu = {
  area: 'menu',
  page: 'menu',
  topics: ['menu'],
  name: 'menu prices',

  matches(message) {
    const q = low(message);
    const hits = WORDS.filter((w) => w.test(q)).length;
    // "price" alone is shared with supplier prices: a supplier word means it is not about the menu.
    if (/\b(supplier|vendor|invoice|distributor|delivery app|doordash|uber)/.test(q) && !/\b(menu|dish|plate)/.test(q)) return 0;
    return Math.min(1, hits * 0.5 + (/\b(sav(e|ing)|earn|margin|profit)\b/.test(q) && hits ? 0.25 : 0));
  },

  facts(d, ctx = {}) {
    return menuFacts(d, ctx);
  },

  diagnose(d, ctx = {}) {
    const v = view(d, ctx);
    if (!v) {
      const need = 'Your menu: each dish with its price, what it costs to make and how many sold a week';
      const f = { id: 'nomenu', title: 'No menu yet', say: 'I cannot see your menu yet. Add each dish with its price and plate cost, and I will find where the money is.', cites: ['inputs'], needs: need };
      return { findings: [f], lead: f, clear: true, needs: [need] };
    }
    const quiet = noPrice(ctx, {});
    const off = offLimits(d, ctx, {}, null);
    const moves = quiet ? [] : priceMoves(d, ctx).filter((m) => !off.has(m.key));
    const ready = moves.filter((m) => !m.blocked);
    const held = moves.filter((m) => m.blocked);
    const { thin, gem, rethink, addon } = picks(d, ctx, {});
    const findings = [];
    const top = ready[0];
    const first = costFirst(d, ctx, top);
    if (first) findings.push({
      id: 'costfirst', title: `Check the ${low(first.name)}'s plate cost first`,
      say: `Check the ${low(first.name)}'s plate cost first. It is ${first.share} of the price, and your recipe costs were last updated ${first.last}.`,
      detail: 'A plate over that bar is usually a portion that grew, or one ingredient that went up. Once its cost is confirmed, the price move is next.',
      cites: ['menu', 'inputs'], needs: 'Current recipe costs',
    });
    if (top) findings.push({
      id: 'price', title: `Room on price for the ${low(top.name)}`,
      say: `Raising the ${low(top.name)} from ${$p(top.from)} to ${$p(top.to)} should bring in about ${$(top.value)} more a week after food cost. ${reactionSay(top)}`,
      detail: `${ready.length > 1 ? `${cap(numWord(ready.length))} price changes are ready inside your limit; this is the one worth the most. ` : ''}The bad case still keeps ${$(top.lo)} a week, with about ${Math.round(top.lost)} fewer ${noun(top)} a week.`,
      stake: { value: top.value, unit: 'a week', claim: top.claim }, cites: ['menu'],
    });
    held.slice(0, 1).forEach((h) => findings.push({
      id: 'held', title: `The ${low(h.name)} move is on hold`,
      say: `The ${low(h.name)} could keep about ${$(h.value)} a week, but it is on hold. It needs current recipe costs first.`,
      detail: `On hold: ${h.blocked}`,
      stake: { value: h.value, unit: 'a week', claim: h.claim }, cites: ['menu', 'inputs'], needs: 'Current recipe costs',
    }));
    if (thin) findings.push({ id: 'thin', title: `The ${low(thin.name)} sells a lot and earns a little`, say: `The ${low(thin.name)} sells ${thin.units} a week but earns ${$c(thin.cm)} ${each(thin)}, under your ${$c(v.cmWeighted)} average.`, detail: 'Before touching its price, look at the plate: the portion, the costliest ingredient and the side.', cites: ['menu'] });
    if (addon) findings.push({ id: 'addon', title: `The ${low(addon.name)} could earn more with an add-on`, say: `The ${low(addon.name)} sells ${addon.units} a week and costs little to make. A paid add-on could earn more from it.`, detail: 'Its plate is healthy, so trimming it would save little. An add-on, like a protein, raises the check instead.', cites: ['menu'] });
    if (v.high.length) findings.push({ id: 'high', title: 'Plates that cost a lot to make', say: `${cap(numWord(v.high.length))} ${v.high.length === 1 ? 'dish costs' : 'dishes cost'} more than ${pct0(HIGH_FOOD)} of the price to make: ${list(v.high.slice(0, 3).map((m) => `the ${low(m.name)}`))}.`, detail: 'A plate over that bar is usually a portion that grew, or one ingredient that went up.', cites: ['menu', 'purchasing'] });
    if (gem) findings.push({ id: 'gem', title: `The ${low(gem.name)} earns a lot and sells a little`, say: `The ${low(gem.name)} earns ${$c(gem.cm)} ${each(gem)} but sold only ${gem.units} last week. A better spot on the menu could sell more.`, cites: ['menu'] });
    if (rethink) findings.push({ id: 'rethink', title: `The ${low(rethink.name)} may not earn its spot`, say: `The ${low(rethink.name)} sold ${rethink.units} last week and earns ${$c(rethink.cm)} ${each(rethink)}, less than most of your ${kindOf(rethink)}.`, cites: ['menu'] });
    if (v.food?.status === 'bad' || v.food?.status === 'watch') findings.push({ id: 'food', title: 'Food cost is up', say: `Food cost was ${pct1(v.food.now)} of sales, against ${pct1(v.food.then)} ${low(v.food.vs)}.`, detail: 'Check supplier prices and portions before touching menu prices.', cites: ['menu', 'purchasing'] });
    menuProofs(d).filter((p) => p.outcome !== 'testing').slice(0, 1).forEach((p) => findings.push({ id: `test:${p.id}`, title: 'What we tried before', say: `You tried this before: ${lowerFirst(p.title)}. ${cap(OUTCOME[p.outcome] || p.outcome)}.`, detail: p.reason || '', cites: ['proof'] }));
    const needs = [];
    const gap = costGap(d);
    if (gap) needs.push('Current recipe costs for every dish');
    if (!(v.lab?.weeks > 0)) needs.push('Weekly sales by dish from your POS, so I can see how your guests react to price');
    if (gem || placements(d, ctx).length) needs.push('Where each dish sits on your menu');
    const lead = findings.find((f) => f.id === 'costfirst') || findings.find((f) => f.id === 'price') || findings.find((f) => f.id === 'held') || findings[0] || null;
    return { findings: lead ? [lead, ...findings.filter((f) => f !== lead)] : [], lead, clear: !findings.some((f) => f.stake) && !thin && !gem && !rethink && !addon && !first, needs };
  },

  questions(d, ctx = {}, slots = {}) {
    const v = view(d, ctx);
    if (!v) return [];
    const s = readSlots(slots);
    const moves = noPrice(ctx, slots) ? [] : priceMoves(d, ctx);
    const top = moves.find((m) => !m.blocked) || null;
    const { thin, addon } = picks(d, ctx, slots);
    const labWeeks = v.lab?.weeks || 0;
    const seen = Object.values(v.lab?.dishes || {}).some((x) => x.changes > 0);
    // A closed question takes other words only when they answer another question here ("they hate price rises"), so they are filed there.
    const heard = crossRead(ctx.heard || '');
    const crossFree = !!(heard.regulars || heard.noprice || heard.printed);
    const echo = (text) => heardBack(d, text, top);
    const topWords = top ? dishWords(d, top) : [];
    const all = [
      {
        id: 'untouchable', ask: 'Is there a dish whose price you never touch, like the one regulars come for?',
        why: 'Every menu has a dish regulars come for. I leave its price alone and look elsewhere.',
        answers: [
          { id: 'fine', label: 'No, any price can move', words: [/^(no|nope|nah|not really|go ahead|fine|ok(ay)?)\b/, /\b(it )?can (change|move)\b/, /\bnothing is\b/, /\bany (price|dish)\b/] },
          { id: 'that', label: top ? `Yes, the ${low(top.name)}` : 'Yes, the top one', words: [/\b(leave it( alone)?|that one|don'?t touch|off limits|untouchable|signature|no way)\b/, ...topWords] },
          { id: 'other', label: 'Yes, another dish', words: [/^(yes|yeah|yep|yup)\b/, /\b(another|other|different) (one|dish)\b/, /\bbut (the|our)\b/, /\bonly the\b/] },
          { id: 'unsure', label: 'Not sure', words: [/\b(idk|not sure|unsure|dunno|don'?t know|no idea|maybe)\b/] },
        ],
        free: true, skipIf: !top, lasting: true,
        note: (a, text) => {
          if (a === 'that' && top) return `Never raise the price of the ${low(top.name)}`;
          if (a === 'fine' || a === 'unsure' || !text) return null;
          const named = dishesIn(d, [text]);
          if (named.length) return `Never raise the price of ${list(named.map((m) => `the ${low(m.name)}`))}`;
          return a === 'other' && !/^(another|other|yes)\W*$/i.test(text) ? `Never raise the menu price of: ${text}` : null;
        },
        ack: (a, text = '') => {
          if (a === 'fine') return 'OK, every price can move.';
          if (a === 'unsure') return 'OK, no dish is off limits for now.';
          if (a === 'that' && top) return `OK, I will leave the ${low(top.name)} price alone.`;
          const named = dishesIn(d, [text]);
          if (named.length) return `OK, I will leave the price of ${list(named.slice(0, 2).map((m) => `the ${low(m.name)}`))} alone.`;
          if (a === 'other') return 'OK. Name the dish any time, and I will leave its price alone.';
          return echo(text);
        },
      },
      {
        id: 'regulars', ask: 'Do your regulars push back when prices go up?',
        why: 'If they do, I start with the plate and the menu layout, and make any price step small.',
        answers: [
          { id: 'yes', label: 'Yes, they notice', words: [/^(yes|yeah|yep)\b/, /\b(notice|complain\w*|push(ed)? back|very|sensitive|they do|hate[sd]?|yelp|reviews?|angry|yelled|upset)\b/] },
          { id: 'some', label: 'A few grumble', words: [/\b(a few|some|a little|grumble|depends)\b/] },
          { id: 'no', label: 'Not really', words: [/^(no|nope|nah|not really)\b/, /\b(don'?t notice|never notice|they don'?t)\b/] },
          { id: 'unsure', label: 'Not sure', words: [/\b(idk|not sure|unsure|dunno|don'?t know|no idea|maybe)\b/] },
        ],
        free: true, lasting: true,
        // The room's own weeks already show how guests react to this dish's price, or another reply already said.
        skipIf: (!!top && top.changes >= 2) || (ANSWERS.regulars.includes(s.regulars) && !('regulars' in slots)),
        note: (a) => (a === 'yes' ? 'Our regulars push back on price rises' : a === 'no' ? 'Our regulars rarely notice price rises' : null),
        ack: (a, text = '') => (a === 'yes' ? 'OK, your regulars push back, so any price step stays small.'
          : a === 'some' ? 'OK, a few grumble, so I will keep any step small.'
            : a === 'no' ? 'OK, your regulars rarely notice.'
              : a === 'unsure' ? 'OK, not sure. I will keep any step small to be safe.' : echo(text)),
      },
      {
        id: 'lastchange', ask: 'When did you last raise menu prices?',
        why: 'Guests forgive one rise a year far more easily than two in a season.',
        answers: [
          { id: 'recent', label: 'In the last few months', words: [/\b(recent(ly)?|last (month|few months)|this (year|summer|fall|spring)|just did|weeks? ago|months? ago)\b/] },
          { id: 'year', label: 'About a year ago', words: [/\b(a year|last year|year ago)\b/] },
          { id: 'long', label: 'Longer than that', words: [/\b(longer|years|never|long time|ages|can'?t remember)\b/] },
        ],
        free: true,
        // Price history shows when prices moved here.
        skipIf: labWeeks > 0 && seen,
        ack: (a, text = '') => (a === 'recent' ? 'OK, a recent rise, so I will go easy on price.' : a === 'year' ? 'OK, about a year ago.' : a === 'long' ? 'OK, it has been a while.' : echo(text)),
      },
      {
        id: 'printed', ask: 'Are your menus printed, or on a screen or QR code?',
        reask: 'Paper menus, or a QR code?',
        why: 'A printed menu means one reprint, so changes go out together. A screen can change today.',
        answers: [
          { id: 'printed', label: 'Printed', words: [/\b(print(ed)?|paper|card|laminated|reprint\w*)\b/] },
          { id: 'digital', label: 'Screen or QR code', words: [/\b(screens?|qr|digital|online|tablets?|app)\b/] },
          { id: 'both', label: 'Both', words: [/\bboth\b/, /\b(and|plus) (a )?(qr|screen)\b/] },
        ],
        free: crossFree, lasting: true,
        skipIf: ANSWERS.printed.includes(s.printed) && !('printed' in slots),
        note: (a) => (a === 'printed' ? 'Our menus are printed' : a === 'digital' ? 'Our menus are on a screen or QR code' : a === 'both' ? 'Our menus are printed and on QR code' : null),
        ack: (a, text = '') => (a === 'printed' ? 'OK, printed menus, so a change goes out with your next reprint.'
          : a === 'digital' ? 'OK, a screen or QR code, so a change can go out today.'
            : a === 'both' ? 'OK, both, so a change waits for your next reprint.' : echo(text)),
      },
      {
        id: 'plate', ask: thin ? `Could the kitchen change the ${low(thin.name)}, like a smaller side or a cheaper garnish?` : 'Could the kitchen change a plate?',
        reask: 'Could the kitchen change that plate: yes or no?',
        why: 'A plate guests love that earns little is often fixed in the kitchen, not on the price.',
        answers: [
          { id: 'yes', label: 'Yes', words: [/^(yes|yeah|yep|sure|ok)\b/, /\b(could|can do|happy to)\b/] },
          { id: 'quality', label: 'If it tastes the same', words: [/\b(quality|taste|same|depends|maybe)\b/] },
          { id: 'no', label: 'No', words: [/^(no|nope|nah)\b/, /\b(can'?t|won'?t|not touching)\b/] },
        ],
        free: crossFree, skipIf: !thin,
        ack: (a, text = '') => (a === 'yes' && thin ? `OK, the kitchen can change the ${low(thin.name)}.` : a === 'quality' ? 'OK, only if it tastes the same.' : a === 'no' ? 'OK, the plate stays as it is.' : echo(text)),
      },
      {
        id: 'addon', ask: addon ? `Could servers offer a paid add-on with the ${low(addon.name)}, like a protein?` : 'Could servers offer a paid add-on?',
        reask: 'Could servers offer a paid add-on: yes or no?',
        why: 'A busy plate that already costs little earns more from an add-on than from a trim.',
        answers: [
          { id: 'yes', label: 'Yes, we could', words: [/^(yes|yeah|yep|sure|ok)\b/, /\b(could|can do|happy to|why not)\b/] },
          { id: 'have', label: 'We already do', words: [/\balready\b/, /\bwe (do|have)( that| one)?\b/] },
          { id: 'no', label: 'No', words: [/^(no|nope|nah)\b/, /\b(can'?t|won'?t)\b/] },
        ],
        free: crossFree, skipIf: !addon,
        ack: (a, text = '') => (a === 'yes' ? 'OK, servers can offer one.' : a === 'have' ? 'OK, you already offer one, so I will leave that.' : a === 'no' ? 'OK, no add-on.' : echo(text)),
      },
    ];
    return all.filter((q) => !q.skipIf);
  },

  /** "I don't want to raise anything": price rises are off the table for this conversation. The engine keeps the slots and offers the note. */
  refusal(text) {
    return NO_PRICE.test(norm(text)) ? { slots: { noprice: true }, say: "Then let's earn more without touching a price.", note: 'No menu price rises for now.' } : null;
  },

  options(d, ctx = {}, slots0 = {}) {
    const v = view(d, ctx);
    if (!v) {
      return [{
        id: 'add-menu', title: 'Add your menu',
        say: 'Add each dish with its price, what it costs to make and how many sold last week. A spreadsheet or a paste works.',
        tradeoff: 'It takes some time with your recipe book. Until then I would only be guessing, and I will not.',
        effort: 'today', risk: { level: 'low', why: 'Nothing changes for guests.' },
        act: { kind: 'go', page: 'inputs' }, proves: 'Your menu shows on the Menu page with what each plate earns.', testable: false,
        chosen: { kind: 'add' },
      }];
    }
    const slots = readSlots(slots0);
    const printed = slots.printed === 'printed' || slots.printed === 'both';
    const careful = slots.regulars === 'yes';
    const quiet = noPrice(ctx, slots0);
    const moves = priceMoves(d, ctx);
    const off = offLimits(d, ctx, slots0, moves.find((m) => !m.blocked));
    const ready = quiet ? [] : moves.filter((m) => !m.blocked && !off.has(m.key));
    const held = moves.filter((m) => m.blocked && !off.has(m.key));
    const { thin, gem, rethink, addon } = picks(d, ctx, slots0);
    const out = [];
    const p = ready[0];
    const first = costFirst(d, ctx, p);
    if (p) {
      const lost = Math.round(p.lost);
      const calm = calmOf(p);
      out.push({
        id: 'price', title: p.title,
        say: `Approve it, change it in Toast${printed ? ' with your next reprint' : ''}, and a test reads the result.${slots.lastchange === 'recent' ? ' You raised prices recently, so this one waits for your price gap.' : ''}`,
        tradeoff: `${lost >= 1 ? `About ${lost} fewer ${noun(p)} a week.` : 'Almost nobody should skip it.'} ${p.lo >= 0 ? `The bad case still keeps ${$(p.lo)} a week.` : 'The bad case loses money, so test it first.'}${first ? ' Its plate cost is out of date, so confirm it first.' : ''}`,
        stake: { value: p.value, unit: 'a week', claim: p.claim },
        effort: printed ? 'this week' : 'today',
        risk: careful && calm ? { level: 'medium', why: `Your sales show ${low(p.name)} orders held after past rises, but you know your reviews. If we try it: one dish, a small step, and we watch reviews.` }
          : careful ? { level: 'medium', why: `Your regulars notice price rises, so keep the step small and watch ${howMany(p)}.` }
            : calm ? { level: 'low', why: 'Guests here barely react to its price, and the bad case still keeps money.' }
              : p.changes >= 2 && p.e != null ? { level: 'medium', why: `Guests ${reactionWord(p.e)}, so we watch ${howMany(p)}.` }
                : { level: 'medium', why: 'There is no price history for it yet, so the range is wide.' },
        act: { kind: 'approve', id: p.approval },
        proves: `Toast shows the new price on the first receipt. A test then reads ${noun(p)} sold and money kept against matched weeks.`, testable: true,
        chosen: { item: p.name, to: p.to, units: p.units, kind: 'price', calm, drink: isDrink(p), history: p.changes >= 2 && p.e != null },
      });
    }
    const gap = costGap(d);
    if (gap) {
      const h = held[0];
      out.push({
        id: 'recost', title: first ? `Check the ${low(first.name)}'s plate cost, then update your recipe costs` : 'Update your recipe costs',
        say: first ? `Weigh the ${low(first.name)} portion and price what goes in it, then enter what each dish costs now.` : h ? `Enter what each dish costs to make now. That frees the ${low(h.name)} move.` : 'Enter what each dish costs to make now, so every margin here is real.',
        tradeoff: h ? `It earns nothing by itself, but it frees the ${low(h.name)} move, worth about ${$(h.value)} a week, ${CLAIM_SAY[h.claim] || 'modeled'}, once tested.` : 'It earns nothing by itself, and it takes time with the kitchen. Every other menu figure leans on it.',
        effort: 'today', risk: { level: 'low', why: 'Nothing changes for guests.' },
        act: { kind: 'go', page: 'inputs' }, proves: first ? `The recipe costs show as up to date, and the ${low(first.name)} margin is real before its price moves.` : 'The recipe costs show as up to date, and the held move is free to test.', testable: false,
        chosen: { kind: 'recost', ...(h ? { item: h.name } : {}), ...(first ? { first: first.name, share: first.share } : {}) },
      });
    }
    if (thin && slots.plate !== 'no') {
      out.push({
        id: 'plate', title: `Re-cost the ${low(thin.name)} and trim what guests will not miss`,
        say: `Weigh the portion and price its costliest part. A smaller side or a cheaper garnish often fixes the margin.${slots.plate === 'quality' ? ' Taste it side by side first.' : ''}`,
        tradeoff: 'Guests notice a smaller-looking plate faster than a price. I cannot put a figure on it until the new plate cost is in.',
        effort: 'this week',
        risk: { level: 'medium', why: slots.plate === 'quality' ? 'Only worth it if it tastes the same, so taste it before it goes out.' : 'If the plate looks smaller, regulars notice.' },
        act: { kind: 'go', page: 'menu' },
        proves: 'The new plate cost, once you enter it, shows what each plate earns. A test then checks guests still order it as often.', testable: true,
        chosen: { item: thin.name, cost: thin.cost, kind: 'plate' },
      });
    }
    if (addon && slots.addon !== 'no' && slots.addon !== 'have') {
      out.push({
        id: 'addon', title: `Offer a paid add-on with the ${low(addon.name)}`,
        say: 'Offer a protein or an extra for a little more, and have servers ask every time.',
        tradeoff: 'It adds a step for servers, and the add-on needs its own plate cost. I cannot put a figure on it until a few weeks of add-on sales are in.',
        effort: 'this week', risk: { level: 'low', why: 'Guests can say no, and the dish stays the same.' },
        act: { kind: 'go', page: 'menu' },
        proves: 'Your sales show how many add-ons sold and what the average check did, against matched weeks.', testable: true,
        chosen: { item: addon.name, units: addon.units, kind: 'addon' },
      });
    }
    const ENOUGH = 'Make sure the kitchen makes enough. Running out of a dish you feature costs more than not featuring it.';
    const placed = placements(d, ctx)[0];
    if (placed) {
      out.push({
        id: 'place', title: placed.title,
        say: `List them first in their section with one tempting line${printed ? ' on the next printed menu' : ''}, and have servers mention them.`,
        tradeoff: `Other dishes lose those spots. It mostly moves orders around, so it pays only because these earn more. ${ENOUGH}`,
        stake: { value: placed.value, unit: 'a week', claim: placed.claim || 'mod' },
        effort: printed ? 'this week' : 'today', risk: { level: 'low', why: 'Easy to undo on the next menu.' },
        act: { kind: 'go', page: 'finding', goId: placed.id },
        proves: 'A test reads whether the average plate earns more against matched weeks.', testable: true,
        chosen: { kind: 'place', item: placed.title },
      });
    } else if (gem) {
      out.push({
        id: 'place', title: `Put the ${low(gem.name)} where guests look first`,
        say: printed ? 'List it first in its section with one tempting line, and have servers mention it.' : 'List it first in its section with a photo and one tempting line, and have servers mention it.',
        tradeoff: `Another dish loses that spot. It mostly moves orders around, so it only pays if this dish earns more than what it replaces. ${ENOUGH}`,
        effort: printed ? 'this week' : 'today', risk: { level: 'low', why: 'Easy to undo on the next menu.' },
        act: { kind: 'go', page: 'menu' },
        proves: 'A test reads whether the average plate earns more against matched weeks. One dish selling more is not proof on its own.', testable: true,
        chosen: { item: gem.name, units: gem.units, kind: 'place' },
      });
    }
    if (rethink) {
      const sweet = rethink.cat === 'Dessert';
      out.push({
        id: 'drop', title: `Fix or drop the ${low(rethink.name)}`,
        say: `It sells less and earns less than most of your ${kindOf(rethink)}. Fix the recipe, or give its spot to one that earns more.`,
        tradeoff: sweet ? 'Fewer dessert choices can mean more guests skip dessert, which lowers the check. Swap it for a better one rather than just cutting it.' : 'A few regulars may miss it. Dropping it also frees prep time and shelf space.',
        effort: 'this week', risk: { level: 'low', why: 'Few guests order it.' },
        act: { kind: 'go', page: 'menu' },
        proves: 'Your sales show where its guests go next. If they pick dishes that earn more, the menu earns more.', testable: true,
        chosen: { item: rethink.name, units: rethink.units, kind: 'drop' },
      });
    }
    return out;
  },

  recommend(options, slots0 = {}, d = null, ctx = {}) {
    const slots = readSlots(slots0);
    const has = (id) => options.some((o) => o.id === id);
    const get = (id) => options.find((o) => o.id === id);
    if (has('add-menu')) return { id: 'add-menu', why: 'Without your menu I would only be guessing. Everything else starts here.' };
    const first = get('recost')?.chosen?.first;
    if (first && has('recost')) return { id: 'recost', why: `The ${low(first)} costs ${get('recost').chosen.share} of its price to make, and your recipe costs are out of date. Confirm that cost first, then the price move is next.` };
    if (!has('price') && has('recost') && !slots.noprice && !noPrice(ctx, slots0)) return { id: 'recost', why: 'The best price move is waiting on recipe costs. Fix those first and it is free to test.' };
    const noRise = (why) => {
      if (has('plate') && slots.plate !== 'no') return { id: 'plate', why: `${why} Fixing the plate earns more without a new price.` };
      if (has('place')) return { id: 'place', why: `${why} Moving a good earner up the menu does not touch a price.` };
      if (has('addon')) return { id: 'addon', why: `${why} An add-on earns more without touching a price.` };
      return null;
    };
    if (slots.noprice || noPrice(ctx, slots0)) {
      const r = noRise('No price rises, so let us earn more another way.');
      if (r) return r;
      if (has('recost')) return { id: 'recost', why: 'No price rises, so start with real plate costs. They show where the kitchen can earn more.' };
    }
    if (slots.lastchange === 'recent') {
      const r = noRise('You raised prices recently, so give guests a rest.');
      if (r) return r;
    }
    if (slots.regulars === 'yes') {
      const r = noRise('Your regulars notice price rises.');
      if (r) return r;
    }
    if (has('price')) {
      const c = get('price').chosen || {};
      // "Guests here take it well" only when the room's own weeks show it; otherwise say what we watch.
      const how = c.calm ? '' : c.history ? ` Guests notice this one a little, so we watch how many ${c.drink ? 'drinks' : 'plates'} sell.` : ' There is no price history for it yet, so a test reads it before it counts.';
      const careful = slots.regulars === 'yes' ? ' Keep the step small, and watch your reviews.' : '';
      const reprint = slots.printed === 'printed' || slots.printed === 'both' ? ' Time it with your next reprint.' : '';
      return { id: 'price', why: `${c.calm ? 'It is ready to approve inside your limit, guests here take it well, and a test can read it.' : 'It is ready to approve inside your limit, and a test can read it.'}${how}${reprint}${careful}` };
    }
    if (has('plate') && slots.plate !== 'no') return { id: 'plate', why: 'The kitchen can change it, and it sells a lot. A small fix on a busy plate adds up.' };
    if (has('addon')) return { id: 'addon', why: 'It sells a lot and costs little to make. An add-on earns more from every one of those plates.' };
    if (has('place')) return { id: 'place', why: 'It earns a lot when it sells. A better spot is the cheapest way to sell more of it.' };
    return options[0] ? { id: options[0].id, why: 'It is the quickest of these to do.' } : null;
  },

  followUp(d, ctx = {}, slots = {}, chosen = null) {
    if (!chosen?.kind) return { say: 'Nothing to check yet. Pick a choice and I will watch your sales for it.', check: { status: 'unknown', proves: 'sales' } };
    if (chosen.kind === 'add') {
      return d?.menu?.menu?.length
        ? { say: 'Your menu is in. Let me look at what each plate earns.', check: { status: 'worked', proves: 'menu' }, reopen: true }
        : { say: 'No menu yet. Add it on Data inputs and I will read it right away.', act: { kind: 'go', page: 'inputs' }, check: { status: 'waiting', proves: 'menu' } };
    }
    if (chosen.kind === 'recost') {
      const gap = costGap(d);
      return gap
        ? { say: 'The recipe costs are still out of date. Add the new ones on Data inputs and I will check again.', act: { kind: 'go', page: 'inputs' }, check: { status: 'waiting', proves: 'recipes' } }
        : { say: 'Your recipe costs are up to date now. Let me show you what that frees up.', check: { status: 'worked', proves: 'recipes' }, reopen: true };
    }
    if (chosen.kind === 'place' && !dishNamed(d, chosen.item)) {
      return { say: 'Tell me once the new menu is out. Only a test can show the menu earns more.', act: { kind: 'go', page: 'menu' }, check: { status: 'waiting', proves: 'test' } };
    }
    const row = dishNamed(d, chosen.item);
    if (!row) {
      return chosen.kind === 'drop'
        ? { say: `The ${low(chosen.item)} is off the menu now. I will watch whether its guests pick dishes that earn more.`, check: { status: 'worked', proves: 'sales', item: chosen.item } }
        : { say: `I cannot see the ${low(chosen.item)} on your menu any more. Add your latest menu and I will check.`, act: { kind: 'go', page: 'inputs' }, check: { status: 'unknown', proves: 'sales', item: chosen.item } };
    }
    if (chosen.kind === 'price') {
      const to = Number(chosen.to);
      const proof = menuProofs(d).find((p) => low(p.title).includes(low(row.name)));
      if (proof?.outcome === 'verified' && proof.bookable > 0) return { say: `It worked. The test on the ${low(row.name)} held up and counts.`, stake: { value: proof.bookable, unit: 'a week', claim: 'book' }, check: { status: 'worked', proves: 'test', item: row.name } };
      if (proof?.outcome === 'reversed') return { say: `The test on the ${low(row.name)} was reversed. The old price is the safer one.`, act: { kind: 'go', page: 'menu' }, check: { status: 'worse', proves: 'test', item: row.name } };
      if (!(Math.abs(row.price - to) < 0.005)) {
        return { say: `Not live yet. The ${low(row.name)} is still ${$p(row.price)} on your menu.`, detail: 'Once Toast has the new price, a test starts reading it.', act: { kind: 'approve', id: `price:${row.key}:${to}` }, check: { status: 'waiting', proves: 'price', item: row.name, now: row.price } };
      }
      const before = Number(chosen.units);
      if (Number.isFinite(before) && row.units < before * (view(d, ctx)?.keepOrders ?? 0.9)) {
        return { say: `The new price is live, but the ${low(row.name)} sold ${row.units} last week. That is fewer than Price Lab expected.`, detail: 'Give it one more week. If it stays low, going back is the honest call.', act: { kind: 'go', page: 'menu' }, check: { status: 'worse', proves: 'sales', item: row.name, now: row.units } };
      }
      return { say: `The new price is live and the ${low(row.name)} is still selling. The test reads the result over the next few weeks.`, detail: 'Sales holding is a good sign, not proof. The test against matched weeks is the proof.', check: { status: 'waiting', proves: 'test', item: row.name } };
    }
    if (chosen.kind === 'plate') {
      const was = Number(chosen.cost);
      if (row.cost == null || !Number.isFinite(was)) return { say: `I need the ${low(row.name)}'s plate cost to check. Enter it on Menu.`, act: { kind: 'go', page: 'menu' }, check: { status: 'unknown', proves: 'recipe', item: row.name } };
      if (row.cost < was - 0.004) {
        return { say: `It worked on paper. The ${low(row.name)} now costs ${$c(row.cost)} to make, less than when we chose this.`, detail: 'That is your recipe cost, entered by hand. A test checks guests still order it as often.', stake: { value: ((was - row.cost) * row.units), unit: 'a week', claim: 'est' }, check: { status: 'worked', proves: 'recipe', item: row.name, before: was, now: row.cost } };
      }
      if (row.cost > was + 0.004) return { say: `It went the wrong way. The ${low(row.name)} now costs ${$c(row.cost)} to make.`, detail: 'Check the supplier prices on what goes into it.', act: { kind: 'go', page: 'purchasing' }, check: { status: 'worse', proves: 'recipe', item: row.name, before: was, now: row.cost } };
      return { say: `No change yet. The ${low(row.name)} still costs ${$c(row.cost)} to make.`, detail: 'Once the kitchen settles the new plate, enter its cost on Menu.', act: { kind: 'go', page: 'menu' }, check: { status: 'waiting', proves: 'recipe', item: row.name, now: row.cost } };
    }
    // place, add-on or drop: the dish's own sales are a sign; only a test proves the menu earns more.
    const before = Number(chosen.units);
    if (chosen.kind === 'addon') return { say: `Tell me once servers are offering the add-on with the ${low(row.name)}. Your add-on sales show whether it works.`, detail: 'Ring the add-on up as its own item, so the sales show it.', act: { kind: 'go', page: 'menu' }, check: { status: 'waiting', proves: 'sales', item: row.name, now: row.units } };
    if (chosen.kind === 'place' && Number.isFinite(before) && row.units > before) return { say: `The ${low(row.name)} sold ${row.units} last week, more than before. A test is what proves the menu earns more.`, act: { kind: 'go', page: 'menu' }, check: { status: 'waiting', proves: 'test', item: row.name, now: row.units } };
    return { say: `No change in your sales yet. The ${low(row.name)} sold ${row.units} last week.`, detail: chosen.kind === 'drop' ? 'Tell me once it is off the menu or the recipe changed.' : 'Tell me once the new menu is out.', act: { kind: 'go', page: 'menu' }, check: { status: 'waiting', proves: 'sales', item: row.name, now: row.units } };
  },
};

export default menu;
