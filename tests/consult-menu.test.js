// The menu consultant (lib/ai/consult/menu.js) against the contract: it reads
// the Menu page's own model first (Price Lab's moves, the plate map, past
// menu tests), asks only what the records cannot say, lays out honest choices
// that each end in the price approval sheet or a screen, and follows up from
// the menu and the tests. Every figure it says is in the facts or a stake.
import { describe, expect, it } from 'vitest';

import { CLAIMS, EFFORT, turnCorpus, validateConsultant, validateTurn } from '../lib/ai/consult/contract.js';
import { menu, menuFacts } from '../lib/ai/consult/menu.js';
import { purchasing } from '../lib/ai/consult/purchasing.js';
import { THREAD_MAX, converse, route, threadFacts } from '../lib/ai/converse.js';
import { addNote } from '../lib/ai/learn.js';
import { sousMoves } from '../lib/ai/moves.js';
import { numbersOk, sousFacts, sousNoticed } from '../lib/ai/sous.js';
import { applyInputs } from '../lib/data/apply.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveRoom } from '../lib/data/model.js';
import { menuView } from '../lib/data/page/menu.js';
import { SEED, buildSeed } from '../lib/data/seed.js';

const NOW = Date.parse('2026-12-03T06:00:00Z');
const rooms = Object.keys(SEED.rooms);
const room = (id) => deriveRoom(SEED, id);
const factsOf = (d, notes) => sousFacts(d, { noticed: sousNoticed(d), notes });
const oak = room('oakland');
const CONSULTANTS = [purchasing, menu];
const entry = (rows) => ({ rows, n: rows.length, date: '2026-11-30', label: 'test' });

/** The sample group with Oakland swapped for a room on its own data, plus the given inputs (as tests/partial-room.test.js builds it). */
function own(kinds = {}) {
  const ds = buildSeed();
  ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  ds.proof = ds.proof.filter((p) => p.loc !== 'oakland');
  return deriveRoom(applyInputs(ds, { oakland: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, entry(v)])) }), 'oakland');
}
/** A menu typed in by hand: no price history at all. */
const MENU = [
  { dish: 'Burger', category: 'Food', price: 20, cost: 6, units: 100 },
  { dish: 'Salad', category: 'Food', price: 12, cost: 3, units: 50 },
  { dish: 'Steak', category: 'Food', price: 34, cost: 15, units: 20 },
  { dish: 'Soup', category: 'Food', price: 8, cost: 2, units: 10 },
];
const blank = own();
const typed = own({ recipes: MENU });
/** Oakland after the person changed something on its menu. */
const oakAfter = (rows) => deriveRoom(applyInputs(SEED, { oakland: { recipes: entry(rows) } }), 'oakland');

/** A conversation driven like the Pass drives it: each reply checked as it comes. */
function talk(d = oak, ctx = {}) {
  let thread = null;
  const log = [];
  const say = (input) => {
    const f = factsOf(d, ctx.notes);
    const r = converse(d, thread, input, { page: 'menu', now: NOW, facts: f, consultants: CONSULTANTS, ...ctx });
    thread = r.thread;
    const all = [...f, ...menuFacts(d, ctx), ...threadFacts(thread)];
    expect(validateTurn(r.turn, turnCorpus(all, r.turn)), JSON.stringify(input)).toEqual([]);
    expect(r.turn.dropped, JSON.stringify(input)).toBeUndefined();
    if (thread) expect(JSON.stringify(thread).length).toBeLessThanOrEqual(THREAD_MAX);
    log.push({ turn: r.turn, corpus: () => turnCorpus([...all, ...threadFacts(thread)], r.turn) });
    return r.turn;
  };
  return { say, get thread() { return thread; }, set thread(t) { thread = t; }, log };
}

describe('the menu consultant keeps the contract', () => {
  it('passes the validator on every sample room, at the default and a tighter price fence', () => {
    for (const id of rooms) {
      const d = room(id);
      expect(validateConsultant(menu, d, { facts: factsOf(d) }), id).toEqual([]);
      expect(validateConsultant(menu, d, { facts: factsOf(d), fences: { f: { maxPrice: 5, priceGap: 8 } } }), `${id} fence`).toEqual([]);
    }
  });
  it('passes on a room with no menu, a menu typed in by hand, and a dish with no plate cost', () => {
    expect(validateConsultant(menu, blank, { facts: factsOf(blank) })).toEqual([]);
    expect(validateConsultant(menu, typed, { facts: factsOf(typed) })).toEqual([]);
    const uncosted = own({ recipes: [...MENU, { dish: 'Pie', category: 'Dessert', price: 9, units: 30 }] });
    expect(validateConsultant(menu, uncosted, { facts: factsOf(uncosted) })).toEqual([]);
  });
  it('knows its own messages, and leaves supplier prices to purchasing', () => {
    expect(menu.matches('How can I make more money on my menu?')).toBeGreaterThanOrEqual(0.5);
    expect(menu.matches('Should I raise prices on the ribeye?')).toBeGreaterThanOrEqual(0.5);
    expect(menu.matches('How can I save money on menu prices?')).toBeGreaterThanOrEqual(0.5);
    expect(menu.matches('Which dishes are my dogs?')).toBeGreaterThanOrEqual(0.5);
    expect(menu.matches('Who is heading into overtime?')).toBe(0);
    expect(menu.matches('My supplier raised prices again')).toBe(0);
    expect(route('How can I save money on purchasing?', CONSULTANTS).area).toBe('purchasing');
    expect(route('What does each plate earn on my menu?', CONSULTANTS).area).toBe('menu');
  });
  it('never reads, says or pools what other restaurants charge: advice comes from this room only', () => {
    const texts = [
      ...menuFacts(oak).map((f) => f.text),
      ...menu.diagnose(oak, { facts: factsOf(oak) }).findings.flatMap((f) => [f.say, f.detail]),
      ...menu.options(oak, {}, {}).flatMap((o) => [o.title, o.say, o.tradeoff, o.proves]),
    ].join(' ');
    expect(texts).not.toMatch(/other restaurants|competitor|down the street|nearby|restaurants like/i);
  });
});

describe('diagnose: the room’s own menu first', () => {
  const dx = menu.diagnose(oak, { facts: factsOf(oak) });
  const v = menuView(oak);
  it('re-costs a costly plate before pricing it: the ribeye is 42% food cost and the recipe costs are stale', () => {
    expect(dx.lead.id).toBe('costfirst');
    expect(dx.lead.say).toBe('Check the ribeye steak\'s plate cost first. It is 42% of the price, and your recipe costs were last updated 18 days ago.');
    expect(dx.lead.stake).toBeUndefined();
    expect(dx.clear).toBe(false);
  });
  it('says the price move and what it brings in, from the price and Price Lab, modeled', () => {
    const price = dx.findings.find((f) => f.id === 'price');
    expect(price.say).toBe('Raising the ribeye steak from $42 to $45 should bring in about $150 more a week after food cost. Guests here barely changed orders after past rises.');
    expect(price.stake).toEqual({ value: v.ready[0].value, unit: 'a week', claim: 'mod' });
    expect(price.stake.value).toBeCloseTo(oak.candidates.find((c) => c.id === 'ribeye').value);
  });
  it('with fresh recipe costs, it leads with the price move, and a guest-sensitive dish is not called calm', () => {
    const bk = menu.diagnose(room('berkeley'), { facts: factsOf(room('berkeley')) });
    expect(bk.lead.id).toBe('price');
    expect(bk.lead.say).toMatch(/^Raising the grilled salmon from \$27 to \$29 should bring in about \$\d+ more a week after food cost\. Guests here notice its price a little, so a test reads it\.$/);
  });
  it('says the bigger salmon move is on hold, and why, instead of suggesting it', () => {
    const held = dx.findings.find((f) => f.id === 'held');
    expect(held.stake.value).toBeCloseTo(oak.candidates.find((c) => c.id === 'salmon').value);
    expect(held.detail).toMatch(/recipe costs \(last 18 days ago\)/);
    expect(dx.needs).toContain('Current recipe costs for every dish');
  });
  it('reads the plate map, the costly plates and what was tried before, with dish names in lower case', () => {
    const ids = dx.findings.map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining(['addon', 'high', 'gem', 'rethink', 'test:salmon-plate']));
    for (const f of dx.findings) expect(f.title, f.id).not.toMatch(/\b(Caesar|Braised|Turkey|Affogato|Ribeye|Grilled)\b/);
    expect(dx.findings.find((f) => f.id === 'gem').title).toBe('The braised short rib earns a lot and sells a little');
  });
  it('a healthy busy plate is not "thin": the caesar (26% food cost, just under the average) gets an add-on, not a trim', () => {
    expect(ids(dx)).not.toContain('thin');
    expect(dx.findings.find((f) => f.id === 'addon').say).toBe('The caesar salad sells 120 a week and costs little to make. A paid add-on could earn more from it.');
    expect(menu.options(oak, {}, {}).map((o) => o.id)).not.toContain('plate');
  });
  it('judges a dish against its own kind: a main to drop, never a dessert because steaks set the average', () => {
    expect(dx.findings.find((f) => f.id === 'rethink').say).toBe('The turkey club sold 12 last week and earns $11.80 a plate, less than most of your dishes.');
    expect(menu.options(oak, {}, {}).find((o) => o.id === 'drop').title).toBe('Fix or drop the turkey club');
  });
  it('with no menu, it says what it needs and how to add it', () => {
    const b = menu.diagnose(blank, {});
    expect(b.lead.id).toBe('nomenu');
    expect(b.clear).toBe(true);
    expect(b.needs[0]).toMatch(/^Your menu/);
  });
  it('with a menu but no price history, it says the range is wide and asks for weekly sales by dish', () => {
    const t = menu.diagnose(typed, { facts: factsOf(typed) });
    expect(t.lead.id).toBe('price');
    expect(t.lead.say).toMatch(/There is no price history for it yet, so the range is wide/);
    expect(t.needs.join(' ')).toMatch(/Weekly sales by dish/);
  });
});
const ids = (dx) => dx.findings.map((f) => f.id);

describe('questions only the person can answer', () => {
  it('on Oakland, the price history already shows how guests react, so it does not ask', () => {
    const qs = menu.questions(oak, { facts: factsOf(oak) }, {});
    expect(qs.map((q) => q.id)).toEqual(['untouchable', 'printed', 'addon']);
    for (const q of qs) {
      expect(q.answers.length).toBeGreaterThanOrEqual(2);
      expect(q.answers.length).toBeLessThanOrEqual(4);
      expect(q.why).toBeTruthy();
      expect(q.ask).not.toMatch(/\d/);
    }
  });
  it('asks about a dish whose price is never touched without naming the one it just pitched, and saves a price-only note', () => {
    const q = menu.questions(oak, {}, {})[0];
    expect(q.ask).toBe('Is there a dish whose price you never touch, like the one regulars come for?');
    expect(q.answers.map((a) => a.label)).toEqual(['No, any price can move', 'Yes, the ribeye steak', 'Yes, another dish', 'Not sure']);
    expect(q.note('that', 'leave it alone')).toBe('Never raise the price of the ribeye steak');
    expect(q.note('other', 'the burger')).toBe('Never raise the price of the rosewood burger');
    // The kitchen side stays open: with fresh plate costs, a price-only note still lets the ribeye be featured.
    const fresh = oakAfter([{ dish: 'Grilled Salmon', cost: 11.9 }]);
    const notes = addNote([], 'Never raise the price of the ribeye steak', { now: NOW });
    const opts = menu.options(fresh, { notes }, {});
    expect(opts.filter((o) => o.id === 'price').map((o) => o.title).join()).not.toMatch(/ribeye/);
    expect(opts.find((o) => o.id === 'place').title).toBe('Put the ribeye steak where guests look first');
    const never = addNote([], 'Never change the ribeye steak', { now: NOW });
    expect(menu.options(fresh, { notes: never }, {}).find((o) => o.id === 'place').title).not.toMatch(/ribeye/);
    // While the costs are stale, a 42% plate is not featured at all.
    expect(menu.options(oak, { notes }, {}).find((o) => o.id === 'place').title).toBe('Put the braised short rib where guests look first');
  });
  it('on a menu with no history, it asks about regulars and the last price rise', () => {
    expect(menu.questions(typed, {}, {}).map((q) => q.id)).toEqual(['untouchable', 'regulars', 'lastchange', 'printed', 'plate']);
    expect(menu.questions(blank, {}, {})).toEqual([]);
  });
  it('an untouchable dish moves the advice to the next one, from an answer or the notebook', () => {
    expect(menu.options(oak, {}, {})[0].title).toBe('Raise the ribeye steak from $42 to $45');
    expect(menu.options(oak, {}, { untouchable: 'that' })[0].title).toBe('Raise the house red (glass) from $14 to $15');
    expect(menu.options(oak, {}, { untouchable: 'other', 'untouchable:text': 'the ribeye and the house red' })[0].title).toBe('Raise the roast half chicken from $24 to $25.50');
    const notes = addNote([], 'Never change the ribeye steak', { now: NOW });
    expect(menu.options(oak, { notes }, {})[0].title).not.toMatch(/ribeye/);
  });
  it('printed, plate and add-on are closed: other words count only when they answer another question', () => {
    const closed = (heard) => menu.questions(oak, { heard }, {}).find((q) => q.id === 'printed');
    expect(closed('kinda').free).toBe(false);
    expect(closed('kinda').reask).toBe('Paper menus, or a QR code?');
    expect(closed('no they hate it when prices go up, we got yelled at on yelp last time').free).toBe(true);
  });
});

describe('options with honest tradeoffs', () => {
  const opts = menu.options(oak, {}, {});
  it('gives three to five real choices, each with a downside, effort, risk, proof and a real act', () => {
    expect(opts.map((o) => o.id)).toEqual(['price', 'recost', 'addon', 'place', 'drop']);
    for (const o of opts) {
      expect(o.tradeoff, o.id).toBeTruthy();
      expect(EFFORT).toContain(o.effort);
      expect(o.risk.why).toBeTruthy();
      expect(o.proves).toBeTruthy();
      expect(o.title).toMatch(/^[A-Z][a-z-]+ /);
      if (o.stake) expect(CLAIMS).toContain(o.stake.claim);
      expect(['approve', 'go']).toContain(o.act.kind);
    }
  });
  it('the price move ends in the same approval sheet the plan move opens', () => {
    const price = opts.find((o) => o.id === 'price');
    expect(price.act).toEqual({ kind: 'approve', id: 'price:ribeye:45' });
    const plan = sousMoves(oak).find((m) => m.id === 'do:plan:ribeye');
    expect(plan.act).toEqual(price.act);
    expect(price.testable).toBe(true);
  });
  it('a plate, an add-on, a spot on the menu, a dropped dish or a re-cost never carries a dollar figure it cannot back', () => {
    for (const id of ['addon', 'place', 'drop', 'recost']) expect(opts.find((o) => o.id === id).stake, id).toBeUndefined();
    const recost = opts.find((o) => o.id === 'recost');
    expect(recost.testable).toBe(false);
    expect(recost.tradeoff).toBe('It earns nothing by itself, but it frees the grilled salmon move, worth about $168 a week, modeled, once tested.');
  });
  it('featuring a dish says how to list it and warns about running out', () => {
    const place = opts.find((o) => o.id === 'place');
    expect(place.say).toBe('List it first in its section with a photo and one tempting line, and have servers mention it.');
    expect(place.say).not.toMatch(/top right|box/);
    expect(place.tradeoff).toMatch(/Make sure the kitchen makes enough\. Running out of a dish you feature costs more than not featuring it\./);
  });
  it('a printed menu makes a change a this-week job; the kitchen saying no takes the plate off', () => {
    expect(menu.options(oak, {}, { printed: 'printed' }).find((o) => o.id === 'price').effort).toBe('this week');
    expect(menu.options(oak, {}, { printed: 'digital' }).find((o) => o.id === 'price').effort).toBe('today');
    expect(menu.options(typed, {}, { plate: 'no' }).map((o) => o.id)).not.toContain('plate');
    expect(menu.options(typed, {}, {}).map((o) => o.id)).toContain('plate');
    expect(menu.options(oak, {}, { addon: 'have' }).map((o) => o.id)).not.toContain('addon');
  });
  it('different answers lead to a different pick', () => {
    const pick = (slots) => menu.recommend(menu.options(oak, {}, slots), slots).id;
    // The ribeye's plate cost comes first while the recipe costs are stale.
    expect(pick({})).toBe('recost');
    expect(pick({ regulars: 'yes' })).toBe('recost');
    // With the ribeye's price off limits, the house red is next and not a costly plate.
    expect(pick({ untouchable: 'that' })).toBe('price');
    expect(pick({ untouchable: 'that', regulars: 'yes' })).toBe('place');
    expect(pick({ untouchable: 'that', lastchange: 'recent' })).toBe('place');
    expect(pick({ untouchable: 'that', noprice: true })).toBe('place');
    expect(menu.recommend(menu.options(blank, {}, {}), {}).id).toBe('add-menu');
    const noPrice = menu.options(oak, {}, { untouchable: 'that' }).filter((o) => o.id !== 'price');
    expect(menu.recommend(noPrice, {}).id).toBe('recost');
    const t = (slots) => menu.recommend(menu.options(typed, {}, slots), slots).id;
    expect(t({ regulars: 'yes' })).toBe('plate');
    expect(t({ lastchange: 'recent', plate: 'no' })).toBe('place');
  });
  it('"guests here take it well" only when the room’s own weeks show it', () => {
    const red = menu.options(oak, {}, { untouchable: 'that' });
    const price = red.find((o) => o.id === 'price');
    expect(price.risk).toEqual({ level: 'medium', why: 'Guests notice its price a little, so we watch how many drinks sell.' });
    const why = menu.recommend(red, { untouchable: 'that' }).why;
    expect(why).not.toMatch(/take it well/);
    expect(why).toMatch(/Guests notice this one a little, so we watch how many drinks sell\./);
    expect(why).not.toMatch(/plate count/);
    const rib = menu.options(oak, {}, {}).find((o) => o.id === 'price');
    expect(rib.risk.level).toBe('low');
    expect(menu.recommend([rib], {}).why).toMatch(/guests here take it well/);
  });
  it('Berkeley’s placement change keeps the plan’s own figure and opens its finding', () => {
    const bk = room('berkeley');
    const place = menu.options(bk, {}, {}).find((o) => o.id === 'place');
    const c = bk.candidates.find((x) => x.id === 'bk-mix');
    expect(place.title).toBe(c.title);
    expect(place.stake.value).toBeCloseTo(c.value);
    expect(place.act).toEqual({ kind: 'go', page: 'finding', goId: 'bk-mix' });
  });
  it('a dessert is judged against desserts, and its downside is a smaller check, not shelf space', () => {
    const d = own({ recipes: [
      { dish: 'Burger', category: 'Food', price: 20, cost: 6, units: 100 },
      { dish: 'Pasta', category: 'Food', price: 18, cost: 5, units: 90 },
      { dish: 'Steak', category: 'Food', price: 30, cost: 10, units: 80 },
      { dish: 'Torte', category: 'Dessert', price: 10, cost: 3, units: 40 },
      { dish: 'Cake', category: 'Dessert', price: 10, cost: 3, units: 40 },
      { dish: 'Affogato', category: 'Dessert', price: 8, cost: 2, units: 10 },
    ] });
    const drop = menu.options(d, {}, {}).find((o) => o.id === 'drop');
    expect(drop.title).toBe('Fix or drop the affogato');
    expect(drop.say).toMatch(/less than most of your desserts/);
    expect(drop.tradeoff).toMatch(/skip dessert, which lowers the check/);
    expect(drop.tradeoff).not.toMatch(/shelf space/);
    expect(validateConsultant(menu, d, { facts: factsOf(d) })).toEqual([]);
  });
});

describe('a menu conversation on Oakland, start to finish, with no AI', () => {
  it('diagnoses, asks, lays out choices, hands over the approval sheet and follows up', () => {
    const c = talk();
    const t1 = c.say('How can I make more money on my menu?');
    expect(t1.area).toBe('menu');
    expect(t1.say).toMatch(/^Check the ribeye steak's plate cost first\./);
    expect(t1.detail).toMatch(/Raising the ribeye steak from \$42 to \$45 should bring in about \$150 more a week/);
    expect(t1.ask.id).toBe('untouchable');

    const why = c.say('why?');
    expect(why.say).toMatch(/dish regulars come for/);
    expect(why.ask.id).toBe('untouchable');

    const t2 = c.say('no, it can change');
    expect(c.thread.slots.untouchable).toBe('fine');
    expect(t2.say).toBe('OK, every price can move.');
    expect(t2.ask.id).toBe('printed');

    const t3 = c.say({ answer: 'printed' });
    expect(t3.remember).toBe('Our menus are printed');
    expect(t3.say).toBe('OK, printed menus, so a change goes out with your next reprint.');
    expect(t3.ask.id).toBe('addon');

    const t4 = c.say('yes we could');
    expect(c.thread.slots.addon).toBe('yes');
    expect(c.thread.asked).toHaveLength(3);
    expect(t4.stage).toBe('options');
    expect(t4.options.map((o) => o.id)).toEqual(['price', 'recost', 'addon', 'place', 'drop']);
    expect(t4.recommend.id).toBe('recost');
    expect(t4.recommend.why).toMatch(/^The ribeye steak costs 42% of its price to make/);
    expect(t4.say).toBe('OK, servers can offer one. I would check the ribeye steak\'s plate cost, then update your recipe costs.');

    // The owner wants the price move anyway: it is right there.
    const t5 = c.say('the first one');
    expect(t5.stage).toBe('plan');
    expect(t5.act).toEqual({ kind: 'approve', id: 'price:ribeye:45' });
    expect(t5.say).toMatch(/Nothing changes until you approve it/);
    expect(c.thread.chosen).toMatchObject({ id: 'price', item: 'Ribeye Steak', to: 45, units: 64, kind: 'price' });

    expect(c.say('I did it').stage).toBe('follow');
    const wait = c.say('did it work?');
    expect(wait.check.status).toBe('waiting');
    expect(wait.say).toBe('Not live yet. The ribeye steak is still $42 on your menu.');
    expect(wait.act).toEqual({ kind: 'approve', id: 'price:ribeye:45' });

    // The new price is on the menu and plates held: waiting on the test, never a claimed saving.
    const live = talk(oakAfter([{ dish: 'Ribeye Steak', price: 45 }]));
    live.thread = c.thread;
    const held = live.say('any news on the ribeye?');
    expect(held.check).toMatchObject({ status: 'waiting', proves: 'test' });
    expect(held.stake).toBeNull();

    // Plates fell past what the move may lose: it says so, with the figure from the menu.
    const fell = talk(oakAfter([{ dish: 'Ribeye Steak', price: 45, units: 50 }]));
    fell.thread = c.thread;
    const worse = fell.say('did it work?');
    expect(worse.check.status).toBe('worse');
    expect(worse.say).toMatch(/sold 50 last week/);
  });

  it('every figure said in the whole conversation is in the facts or a stake', () => {
    const c = talk();
    ['Should I raise prices on my menu?', 'leave it alone', 'screen', 'no', 'the first one'].forEach((m) => c.say(m));
    expect(c.thread.slots.untouchable).toBe('that');
    for (const { turn: t, corpus } of c.log) {
      for (const text of [t.say, t.detail, t.ask?.text, t.recommend?.why, ...(t.options || []).flatMap((o) => [o.title, o.say, o.tradeoff, o.proves])]) {
        if (text) expect(numbersOk(text, corpus()), text).toBe(true);
      }
    }
    // The ribeye's price was off limits, and no add-on: the pick moved on.
    expect(c.thread.chosen.title).toBe('Raise the house red (glass) from $14 to $15');
  });

  it('what the notebook already says is not asked again', () => {
    const notes = addNote([], 'Our menus are printed', { now: NOW });
    const c = talk(oak, { notes });
    c.say('How can I make more money on my menu?');
    c.say('it can change');
    expect(c.thread.slots.printed).toBe('printed');
    expect(c.thread.open).toBe('addon');
  });

  it('a re-plated dish is checked against its new plate cost', () => {
    const chosen = { id: 'plate', item: 'Caesar Salad', cost: 3.9, kind: 'plate' };
    expect(menu.followUp(oak, {}, {}, chosen).check.status).toBe('waiting');
    const fu = menu.followUp(oakAfter([{ dish: 'Caesar Salad', cost: 3.4 }]), {}, {}, chosen);
    expect(fu.check.status).toBe('worked');
    expect(fu.say).toBe('It worked on paper. The caesar salad now costs $3.40 to make, less than when we chose this.');
    expect(fu.stake.claim).toBe('est');
    expect(fu.stake.value).toBeCloseTo((3.9 - 3.4) * 120);
  });

  it('an add-on waits for its own sales', () => {
    const fu = menu.followUp(oak, {}, {}, { id: 'addon', item: 'Caesar Salad', units: 120, kind: 'addon' });
    expect(fu.check.status).toBe('waiting');
    expect(fu.say).toMatch(/^Tell me once servers are offering the add-on with the caesar salad\./);
  });

  it('fresh recipe costs reopen the choices with the salmon move freed', () => {
    const after = oakAfter([{ dish: 'Grilled Salmon', cost: 11.9 }]);
    const fu = menu.followUp(after, {}, {}, { id: 'recost', kind: 'recost', item: 'Grilled Salmon' });
    expect(fu).toMatchObject({ check: { status: 'worked' }, reopen: true });
    expect(menu.options(after, {}, {}).map((o) => o.id)).not.toContain('recost');
  });
});

describe('graded conversations that went wrong, now scripted', () => {
  it('pushback typed at the printed question is filed under regulars, and the advice says both sides', () => {
    const c = talk();
    c.say('should I raise prices on the menu?');
    const t2 = c.say("that won't work here because the burger is why people come");
    expect(t2.say).toBe('OK, I will leave the price of the rosewood burger alone.');
    expect(t2.ask.id).toBe('printed');
    const t3 = c.say('no they hate it when prices go up, we got yelled at on yelp last time');
    expect(t3.say).toBe('I hear you: your guests push back when prices go up. Any price step stays small, and we watch reviews.');
    expect(t3.say).not.toMatch(/^Got it/);
    expect(t3.ask.id).toBe('addon');
    const t4 = c.say('printed, we reprint twice a year');
    expect(t4.stage).toBe('options');
    const price = t4.options.find((o) => o.id === 'price');
    expect(price.risk).toEqual({ level: 'medium', why: 'Your sales show ribeye steak orders held after past rises, but you know your reviews. If we try it: one dish, a small step, and we watch reviews.' });
    expect(price.effort).toBe('this week');
    expect(t4.recommend.why).not.toMatch(/take it well/);
  });

  it('with the ribeye off limits and careful regulars, the pick does not touch a price', () => {
    const c = talk();
    ['should I raise prices on the menu?', 'yes, the ribeye', 'our regulars hate it when prices go up', 'screen'].forEach((m) => c.say(m));
    const t = c.say('no');
    expect(t.stage).toBe('options');
    expect(t.recommend.id).toBe('place');
    expect(t.recommend.why).toMatch(/^Your regulars notice price rises\./);
  });

  it('"idk" is not sure, with no off-limits dish; "kinda" to a closed question is asked again', () => {
    const c = talk();
    c.say('should I raise prices on the menu?');
    const t2 = c.say('idk');
    expect(c.thread.slots.untouchable).toBe('unsure');
    expect(t2.say).toBe('OK, no dish is off limits for now.');
    const t3 = c.say('kinda');
    expect(c.thread.slots.printed).toBeUndefined();
    expect(t3.ask.id).toBe('printed');
    expect(t3.say).not.toMatch(/^Got it/);
    expect(menu.options(oak, {}, c.thread.slots)[0].title).toBe('Raise the ribeye steak from $42 to $45');
  });

  it('a plain no to price rises takes every price move off the table', () => {
    const r = menu.refusal("I don't want to raise anything, our neighborhood is struggling");
    expect(r).toEqual({ slots: { noprice: true }, say: "Then let's earn more without touching a price.", note: 'No menu price rises for now.' });
    expect(menu.refusal('no price increases this year')).toBeTruthy();
    expect(menu.refusal('which one is worth the most?')).toBeNull();
    const opts = menu.options(oak, {}, r.slots);
    expect(opts.map((o) => o.id)).not.toContain('price');
    const rec = menu.recommend(opts, r.slots);
    expect(rec.id).toBe('place');
    expect(opts.find((o) => o.id === rec.id).title).toBe('Put the braised short rib where guests look first');
    expect(rec.why).toMatch(/^No price rises/);
    // Said in answer to a question, or kept in the notebook, it holds the same way.
    expect(menu.options(oak, {}, { untouchable: "we're not raising prices" }).map((o) => o.id)).not.toContain('price');
    const notes = addNote([], 'No menu price rises for now.', { now: NOW });
    expect(menu.options(oak, { notes }, {}).map((o) => o.id)).not.toContain('price');
    expect(menu.diagnose(oak, { notes, facts: factsOf(oak, notes) }).findings.map((f) => f.id)).not.toContain('price');
  });
});

describe('conversations on rooms with data missing', () => {
  it('no menu: it says what it needs and hands over the screen to add it', () => {
    const c = talk(blank);
    const t1 = c.say('How can I make more money on my menu?');
    expect(t1.say).toMatch(/^I cannot see your menu yet\./);
    expect(t1.stage).toBe('options');
    expect(t1.recommend.id).toBe('add-menu');
    const t2 = c.say('ok');
    expect(t2.act).toEqual({ kind: 'go', page: 'inputs' });
    c.say('done');
    expect(c.say('did it work?').check.status).toBe('waiting');
  });

  it('a menu typed in by hand: it asks what history would have told it, and careful regulars change the pick', () => {
    const c = talk(typed);
    const t1 = c.say('How can I make more money on my menu?');
    expect(t1.stake.claim).toBe('mod');
    expect(t1.ask.id).toBe('untouchable');
    expect(c.say('it can change').ask.id).toBe('regulars');
    const t3 = c.say('yes, they always notice');
    expect(t3.remember).toBe('Our regulars push back on price rises');
    expect(t3.ask.id).toBe('lastchange');
    const t4 = c.say('a year ago');
    expect(t4.stage).toBe('options');
    expect(t4.recommend.id).toBe('plate');
    expect(t4.options.find((o) => o.id === 'price').risk.level).toBe('medium');
  });
});
