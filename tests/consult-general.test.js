import { describe, expect, it } from 'vitest';

import { CLAIMS, EFFORT, turnCorpus, validateConsultant, validateTurn } from '../lib/ai/consult/contract.js';
import { LEVERS, general } from '../lib/ai/consult/general.js';
import { purchasing } from '../lib/ai/consult/purchasing.js';
import { THREAD_MAX, converse, matchAnswer, readThread, route, threadFacts } from '../lib/ai/converse.js';
import { addNote } from '../lib/ai/learn.js';
import { sousFacts, sousNoticed } from '../lib/ai/sous.js';
import { understand } from '../lib/ai/understanding.js';
import { applyInputs } from '../lib/data/apply.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveRoom } from '../lib/data/model.js';
import { scanFacts } from '../lib/data/purchasing-scan.js';
import { SEED, buildSeed } from '../lib/data/seed.js';

const NOW = Date.parse('2026-12-03T06:00:00Z');
const rooms = Object.keys(SEED.rooms);
const factsOf = (d, notes) => sousFacts(d, { noticed: sousNoticed(d), notes });
const oak = deriveRoom(SEED, 'oakland');
const oakFacts = factsOf(oak);
const ctxOf = (d = oak) => { const facts = factsOf(d); return { facts: [...facts, ...general.facts(d, { facts })] }; };

/* A room on its own data (tests/partial-room.test.js): nothing entered, or two weeks of daily sales only. */
const entry = (rows) => ({ rows, n: rows.length, date: '2026-11-30', label: 'test' });
const DAYS = ['16', '17', '18', '19', '20', '21', '22', '23', '24', '25', '26', '27', '28', '29'].map((x, i) => ({ date: `2026-11-${x}`, sales: i < 7 ? 1000 : 1200, covers: 50, labor_cost: 300 }));
function ownSeed() {
  const ds = buildSeed();
  ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  ds.proof = ds.proof.filter((p) => p.loc !== 'oakland');
  return ds;
}
const blank = deriveRoom(ownSeed(), 'oakland');
const salesOnly = deriveRoom(applyInputs(ownSeed(), { oakland: { days: entry(DAYS) } }), 'oakland');

/** A conversation driven like the Pass drives it, every reply checked against every record it may use. */
function talk(d = oak, ctx = {}) {
  let thread = null;
  const log = [];
  const say = (input, extra = {}) => {
    const f = factsOf(d, ctx.notes);
    const r = converse(d, thread, input, { page: 'today', now: NOW, facts: f, consultants: [purchasing, general], ...ctx, ...extra });
    thread = r.thread;
    const all = [...f, ...general.facts(d, { facts: f }), ...scanFacts(d), ...threadFacts(thread)];
    expect(validateTurn(r.turn, turnCorpus(all, r.turn)), JSON.stringify(input)).toEqual([]);
    expect(r.turn.dropped, JSON.stringify(input)).toBeUndefined();
    expect(r.turn.say).not.toMatch(/—/);
    if (thread) expect(JSON.stringify(thread).length).toBeLessThanOrEqual(THREAD_MAX);
    log.push(r.turn);
    return r.turn;
  };
  return { say, get thread() { return thread; }, set thread(t) { thread = t; }, log };
}

/** The questions a conversation put to the person, each once, in order (not the plan's own "tell me once it is done"). */
const askedIn = (log) => log.filter((x) => x.ask && !String(x.ask.id).startsWith('_')).map((x) => x.ask.id).filter((id, i, a) => a.indexOf(id) === i);

/** The model's own top move per lever, for checking stakes against one source. */
const cand = (d, id) => d.candidates.find((c) => c.id === id);

describe('the whole-restaurant consultant keeps the contract', () => {
  it('passes the validator on every sample room, and on rooms with data missing', () => {
    for (const id of rooms) {
      const d = deriveRoom(SEED, id);
      expect(validateConsultant(general, d, { facts: factsOf(d) }), id).toEqual([]);
    }
    expect(validateConsultant(general, blank, { facts: factsOf(blank) })).toEqual([]);
    expect(validateConsultant(general, salesOnly, { facts: factsOf(salesOnly) })).toEqual([]);
  });
  it('takes the triage questions and leaves an area’s questions to that area', () => {
    for (const m of ['Where do I start?', 'How do I make more money?', 'What should I worry about?', 'How is the restaurant doing?', 'What is my prime cost?']) expect(general.matches(m), m).toBeGreaterThanOrEqual(0.5);
    expect(general.matches('How can I save money?')).toBeGreaterThanOrEqual(0.5);
    expect(general.matches('How can I save money on purchasing?')).toBeLessThan(0.5);
    expect(general.matches('Who is heading into overtime?')).toBe(0);
    expect(route('How can I save money on purchasing?', [purchasing, general]).area).toBe('purchasing');
    expect(route('Where do I start?', [purchasing, general]).area).toBe('restaurant');
  });
  it('knows a lever for every area the model prices, with no figure typed in', () => {
    for (const c of oak.candidates) expect(LEVERS[c.lever], c.lever).toBeTruthy();
    expect(JSON.stringify(LEVERS)).not.toMatch(/\d/);
  });
});

describe('diagnose: the whole room first, where the money is', () => {
  const ctx = ctxOf();
  const dx = general.diagnose(oak, ctx);
  it('opens with the state of the business, then the most money it can win back, with its own figure and claim', () => {
    expect(dx.lead.id).toBe('money');
    expect(dx.lead.say).toBe('Last week you kept $814 less than the week before, mostly because sales fell. The most money I can win back is in supplier prices, about $515 a week, estimated.');
    expect(dx.lead.detail).toMatch(/^Food and labor took 54\.5% of sales last week/);
    expect(dx.lead.detail).toMatch(/Next is menu prices, about \$446 a week, modeled\./);
    // What asking for the old price back wins is a share assumed to come back: Estimated, not from the records (sim-user finding #72).
    expect(dx.lead.stake).toEqual({ value: cand(oak, 'vendor').value, unit: 'a week', claim: 'est' });
    expect(dx.clear).toBe(false);
    // Prime cost comes right after, before any other lever; the week is not said twice.
    expect(dx.findings[1].id).toBe('prime');
    expect(dx.findings.map((f) => f.id)).not.toContain('week');
  });
  it('names both figures when the area’s own check opens with a different one (graded: $172 then $296 with no reason)', () => {
    // The purchasing consultant opens with what supplier prices added (the Supplier prices page's figure, by the week); the triage figure is the part it can win back.
    const own = purchasing.diagnose(oak, { facts: oakFacts }).lead.stake.value;
    expect(own).toBeCloseTo(oak.inv.priceLeg / 4, 6);
    expect(Math.round(own)).not.toBe(Math.round(cand(oak, 'vendor').value));
    expect(dx.lead.detail).toContain(`Altogether, supplier prices added about $${Math.round(own).toLocaleString('en-US')} a week. About $515 of that is what I think you can win back.`);
    const opt = general.options(oak, ctx, {}).find((o) => o.id === 'area:purchasing');
    expect(opt.say).toContain(`about $${Math.round(own).toLocaleString('en-US')} a week. About $515 of that is what I think you can win back.`);
    expect(ctx.facts.find((f) => f.id === 'restaurant:gaps').text).toMatch(/supplier prices: supplier prices added about \$[\d,]+ a week in all \(from your records\), and the move I think you can win back is about \$515 a week/);
  });
  it('says every move in plain words, never a POS term (graded: "post-send voids")', () => {
    const texts = [...dx.findings.flatMap((f) => [f.title, f.say, f.detail]), ...general.options(oak, ctx, {}).flatMap((o) => [o.title, o.say, o.proves, o.risk.why]), ...general.facts(oak, { facts: oakFacts }).flatMap((f) => [f.text, f.say, f.todo])].filter(Boolean).join(' ');
    expect(texts).not.toMatch(/\bvoids?\b|post-send|reason code|\bPIN\b/i);
    // At the sample's volume the register move is sixth by money, so it is read from the whole-room list rather than the top findings.
    expect(ctx.facts.map((f) => f.text).join(' ')).toContain('giveaways: a reason and a manager OK on every cancelled cooked order, about $117 a week (estimated)');
  });
  it('never adds figures from different areas together', () => {
    const stakes = dx.findings.filter((f) => f.stake).map((f) => f.stake.value);
    const sum = oak.candidates.filter((c) => !c.blocked).reduce((s, c) => s + c.value, 0);
    expect(stakes.some((v) => Math.abs(v - sum) < 1)).toBe(false);
    expect(dx.findings.find((f) => f.id === 'lever:menu').stake).toEqual({ value: cand(oak, 'ribeye').value, unit: 'a week', claim: 'mod' });
  });
  it('says what is on hold for stale data, the week, prime cost, today, what is proven and what it cannot see', () => {
    const ids = dx.findings.map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining(['held', 'prime', 'tonight', 'proven', 'data', 'unknown']));
    expect(dx.findings.find((f) => f.id === 'held').say).toMatch(/grilled salmon.*on hold.*recipe costs/);
    expect(dx.findings.find((f) => f.id === 'proven').stake).toEqual({ value: oak.banked.week, unit: 'a week', claim: 'book' });
    expect(dx.findings.find((f) => f.id === 'prime').say).toMatch(/^Food and labor took 54\.5% of sales last week/);
    expect(dx.needs[0]).toBe(understand(oak).smarter[0].need);
  });
  it('with no money found yet, leads with the input that would teach it most', () => {
    const b = general.diagnose(blank, ctxOf(blank));
    expect(b.clear).toBe(true);
    expect(b.lead.id).toBe('unknown');
    expect(b.lead.say).toMatch(/^I can't see where the money is yet\./);
    expect(b.needs.length).toBeGreaterThan(0);
  });
});

describe('questions only the person can answer', () => {
  it('asks the goal, the worry and, when it changes the pick, the time, each with quick answers and no figures', () => {
    const qs = general.questions(oak, ctxOf(), {});
    expect(qs.map((q) => q.id)).toEqual(['goal', 'worry', 'hours']);
    for (const q of qs) {
      expect(q.answers.length).toBeGreaterThanOrEqual(2);
      expect(q.answers.length).toBeLessThanOrEqual(4);
      expect(q.why).toBeTruthy();
      expect(q.ask).not.toMatch(/\d/);
      expect(q.lasting).toBe(true);
    }
  });
  it('skips what an earlier answer or the data already settles', () => {
    expect(general.questions(oak, {}, { goal: 'time' }).map((q) => q.id)).toEqual(['goal', 'worry']);
    // Only one area has money in it: time cannot change the pick, so it is not asked (graded: a pointless question).
    // Sales fell last week, so the worry is still asked, with slow nights first.
    const oneKind = { ...oak, candidates: oak.candidates.filter((c) => c.lever === 'Purchasing') };
    expect(general.questions(oneKind, {}, {}).map((q) => q.id)).toEqual(['goal', 'worry']);
    expect(general.questions(oak, {}, {}).find((q) => q.id === 'worry').answers[0].id).toBe('sales');
    // At the sample's volume Walnut Creek's quickest move is no longer its biggest, so time can change its pick and is asked.
    const wc = deriveRoom(SEED, 'walnut');
    expect(general.questions(wc, ctxOf(wc), {}).map((q) => q.id)).toEqual(['goal', 'worry', 'hours']);
    // Nothing priced yet: no question at all, straight to what to add.
    expect(general.questions(blank, {}, {})).toEqual([]);
    expect(general.questions(salesOnly, {}, {})).toEqual([]);
  });
  it('reads typed answers in the person’s own words', () => {
    const [goal, worry, hours] = general.questions(oak, {}, {});
    expect(matchAnswer('honestly we need cash', goal)).toBe('cash');
    expect(matchAnswer('I am burned out', goal)).toBe('time');
    expect(matchAnswer('more guests', goal)).toBe('growth');
    expect(matchAnswer('no idea really', worry)).toBe('unsure');
    expect(matchAnswer('maybe an hour', hours)).toBe('one');
    expect(matchAnswer('a couple of hours', hours)).toBe('more');
    expect(hours.answers.map((a) => a.id)).toEqual(['one', 'more']);
  });
});

describe('options with honest tradeoffs, and a pick that follows the answers', () => {
  it('each has a downside, an effort, a risk with a reason, a proof and a real act; areas hand off', () => {
    const opts = general.options(oak, ctxOf(), { goal: 'time' });
    expect(opts.length).toBeGreaterThanOrEqual(3);
    expect(opts.length).toBeLessThanOrEqual(5);
    for (const o of opts) {
      expect(o.tradeoff, o.id).toBeTruthy();
      expect(EFFORT).toContain(o.effort);
      expect(o.risk.why).toBeTruthy();
      expect(o.proves).toBeTruthy();
      expect(typeof o.testable).toBe('boolean');
      if (o.stake) expect(CLAIMS).toContain(o.stake.claim);
      expect(['go', 'approve', 'email', 'check']).toContain(o.act.kind);
      if (o.id.startsWith('area:')) expect(o.handoff.area).toBe(o.id.slice(5));
    }
    expect(opts.find((o) => o.id === 'area:purchasing').stake).toEqual({ value: cand(oak, 'vendor').value, unit: 'a week', claim: 'est' });
    // A guest-facing price change is never approved from the triage: the menu consultant asks about the dish first.
    expect(opts.some((o) => o.act.kind === 'approve')).toBe(false);
    // The held salmon move is offered only as "bring the data up to date", never as a move.
    const unblock = opts.find((o) => o.id === 'unblock');
    expect(unblock.act).toEqual({ kind: 'go', page: 'inputs' });
    expect(unblock.stake.claim).toBe('mod');
    expect(opts.some((o) => o.chosen?.cand === 'salmon' && o.id !== 'unblock')).toBe(false);
  });
  it('a different goal, worry or time gives a different first move', () => {
    const pick = (slots) => general.recommend(general.options(oak, {}, slots), slots).id;
    expect(pick({})).toBe('area:purchasing');
    // Cash starts with the firmest number: the supplier win-back is an estimate, so the modeled menu move comes first.
    expect(pick({ goal: 'cash' })).toBe('area:menu');
    expect(pick({ goal: 'growth' })).toBe('area:menu');
    expect(general.recommend(general.options(oak, {}, { goal: 'growth' }), { goal: 'growth' }).why).toMatch(/more from each guest.*does not bring new guests in/);
    // Short of time: the quickest, safest change, never a menu price.
    expect(pick({ goal: 'time' })).toBe('area:inventory');
    expect(pick({ goal: 'cash', hours: 'one' })).toBe('area:inventory');
    // Staffing is not in the top three by money, but the worry brings it in and leads with it.
    expect(general.options(oak, {}, { worry: 'staff' }).map((o) => o.id)).toContain('area:labor');
    expect(pick({ goal: 'cash', worry: 'staff' })).toBe('area:labor');
  });
  it('the worry comes before the time rule (graded F: staffing ignored for a menu price)', () => {
    const pick = (slots) => general.recommend(general.options(oak, {}, slots), slots);
    expect(pick({ goal: 'time', worry: 'staff' })).toMatchObject({ id: 'area:labor', why: expect.stringMatching(/keeps you up at night/) });
    expect(general.options(oak, {}, { goal: 'time', worry: 'staff' }).map((o) => o.id)).toContain('area:labor');
    // No approval sheet on any path, whatever was answered (graded J).
    for (const goal of ['cash', 'time', 'growth', undefined]) for (const worry of ['costs', 'staff', 'sales', 'unsure', undefined]) for (const hours of ['one', 'more', undefined]) {
      for (const id of rooms) {
        const opts = general.options(deriveRoom(SEED, id), {}, { goal, worry, hours });
        expect(opts.filter((o) => o.act.kind === 'approve'), `${id} ${goal} ${worry} ${hours}`).toEqual([]);
        expect(new Set(opts.map((o) => o.say)).size, `${id}: the same move twice`).toBe(opts.length);
      }
    }
  });
  it('never puts a price rise against slow nights (graded E)', () => {
    for (const id of rooms) {
      const d = deriveRoom(SEED, id);
      for (const goal of ['growth', 'cash', undefined]) {
        const slots = { goal, worry: 'sales' };
        const opts = general.options(d, ctxOf(d), slots);
        const rec = general.recommend(opts, slots);
        expect(opts.map((o) => o.id), id).not.toContain('area:menu');
        expect(opts.map((o) => o.id), id).not.toContain('area:channels');
        expect(rec.why).toMatch(/^Slow nights need more guests, and I can't put a price on that yet\./);
        expect(opts.find((o) => o.id === 'traffic').act).toEqual({ kind: 'go', page: 'trends' });
      }
    }
    expect(LEVERS.Menu.kind).toBe('price');
    expect(LEVERS.Channels.kind).toBe('price');
    expect(LEVERS.Throughput.kind).toBe('traffic');
  });
  it('on a room with data missing, the choices are the inputs that would teach it most', () => {
    const opts = general.options(salesOnly, {}, {});
    expect(opts.map((o) => o.id)).toEqual(['data:0', 'data:1', 'data:2']);
    expect(opts.every((o) => o.act.kind === 'go' && !o.stake)).toBe(true);
    expect(general.recommend(opts, {}).id).toBe('data:0');
  });
});

describe('a conversation about the whole restaurant, start to finish, with no AI', () => {
  it('triages, asks, recommends from the answers, then hands off to supplier prices in the same thread', () => {
    const c = talk();
    const t1 = c.say('Where do I start?');
    expect(t1.area).toBe('restaurant');
    expect(t1.stage).toBe('ask');
    expect(t1.stake.claim).toBe('est');
    expect(t1.ask.id).toBe('goal');
    expect(t1.say).toMatch(/^Last week you kept \$814 less than the week before, mostly because sales fell\./);
    // What else: the scorecard before any other lever (graded G).
    expect(c.say('What else?').say).toMatch(/^Food and labor took 54\.5% of sales last week/);
    const t2 = c.say({ answer: 'cash' });
    expect(t2.remember).toBe('Our goal this quarter is more cash');
    expect(t2.ask.id).toBe('worry');
    expect(c.say('Why?').say).toMatch(/^Sales fell last week, so slow nights may be part of it./);
    expect(c.thread.open).toBe('worry');
    // A question mid-thread is answered the old way while the open question waits.
    const side = c.say('Can I trust these numbers?');
    expect(side.area).toBe('general');
    expect(c.thread.open).toBe('worry');
    // Cash: the firmest number among the biggest moves. At the sample's volume giveaways are not among them, and the
    // supplier win-back is Estimated, so the modeled menu move is firmest; how much time there is is asked next.
    expect(c.say('nothing in particular').ask.id).toBe('hours');
    const t4 = c.say('a few hours');
    expect(t4.stage).toBe('options');
    expect(t4.recommend.id).toBe('area:menu');
    expect(c.thread.asked).toEqual(['goal', 'worry', 'hours']);
    // Before the handoff, both figures are named for what they measure (graded A).
    const own = Math.round(purchasing.diagnose(oak, { facts: oakFacts }).lead.stake.value);
    const ownSaid = own.toLocaleString('en-US');
    // The whole is the Supplier prices page's own figure, by the week; the part is the model's move.
    expect(own).toBe(Math.round(oak.inv.priceLeg / 4));
    expect(t4.options.find((o) => o.id === 'area:purchasing').say).toContain(`Altogether, supplier prices added about $${ownSaid} a week. About $515 of that is what I think you can win back.`);
    // Picking supplier prices instead hands over to the purchasing consultant, keeping what was said.
    const t5 = c.say({ pick: 'area:purchasing' });
    expect(t5.handoff).toEqual({ from: 'restaurant', area: 'purchasing', name: 'supplier prices', option: 'area:purchasing' });
    expect(t5.area).toBe('purchasing');
    // The figure the purchasing consultant opens with is the one the triage already named, and it is from the records.
    expect(Math.round(t5.stake.value)).toBe(own);
    expect(t5.stake.claim).toBe('obs');
    expect(c.thread.area).toBe('purchasing');
    expect(c.thread.from).toBe('restaurant');
    expect(c.thread.told.map((x) => x.id)).toEqual(['goal', 'worry', 'hours']);
    // Three questions were already asked, so it asks none: straight to the choices.
    expect(t5.ask).toBeUndefined();
    expect(t5.stage).toBe('options');
    expect(readThread(JSON.parse(JSON.stringify(c.thread)))).toEqual(c.thread);
    expect(askedIn(c.log).length).toBeLessThanOrEqual(3);
    // And that consultant carries on to the email the person sends.
    const t9 = c.say('your pick');
    expect(t9.stage).toBe('plan');
    expect(t9.act.kind).toBe('email');
  });

  it('short on time: the quickest, safest change, never a price approval, then reads the records for the result', () => {
    const c = talk(oak, { consultants: [general] });
    c.say('How do I make more money?');
    const t = c.say({ answer: 'time' });
    // "Getting my time back" settles how much time there is, so that question is never asked.
    expect(t.ask.id).toBe('worry');
    const opts = c.say({ answer: 'costs' });
    expect(c.thread.asked).toEqual(['goal', 'worry']);
    expect(opts.recommend.id).toBe('area:inventory');
    expect(opts.options.some((o) => o.act?.kind === 'approve')).toBe(false);
    const p = c.say('your pick');
    expect(p.stage).toBe('plan');
    expect(p.act).toEqual({ kind: 'go', page: 'finding', goId: 'spotcount' });
    expect(c.say('I did it').stage).toBe('follow');
    const waiting = c.say('Did it work?');
    expect(waiting.check.status).toBe('waiting');
    expect(waiting.stake).toEqual({ value: cand(oak, 'spotcount').value, unit: 'a week', claim: 'est' });
  });

  it('short on time and worried about staffing: the staffing move, not a menu price (graded F)', () => {
    const c = talk(oak, { consultants: [general] });
    c.say('Where should I start?');
    c.say({ answer: 'time' });
    const o = c.say({ answer: 'staff' });
    expect(o.recommend.id).toBe('area:labor');
    expect(o.say).toMatch(/I would start with labor\.$/);
    expect(o.options.some((x) => x.act?.kind === 'approve')).toBe(false);
  });

  it('growth and slow nights: says it cannot price guests yet, and starts with firm money, not a price rise (graded E)', () => {
    const c = talk(oak, { consultants: [general] });
    c.say('Where should I start?');
    c.say({ answer: 'growth' });
    const w = c.say({ answer: 'sales' });
    const o = w.stage === 'ask' ? c.say({ answer: 'more' }) : w;
    expect([w.say, o.say].join(' ')).toMatch(/Slow nights need more guests, and I can't put a price on that yet\./);
    expect(o.recommend.id).toBe('area:purchasing');
    expect(o.options.map((x) => x.id)).not.toContain('area:menu');
    expect(o.options.map((x) => x.id)).toContain('traffic');
    const p = c.say({ pick: 'traffic' });
    expect(p.act).toEqual({ kind: 'go', page: 'trends' });
    c.say('I did it');
    expect(c.say('Did it work?').check.status).toBe('waiting');
  });

  it('with no consultant for the area yet, the pick is a screen and the follow-up reads the records', () => {
    const c = talk(oak, { consultants: [general] });
    c.say('Where do I start?');
    c.say({ answer: 'growth' });
    c.say({ answer: 'unsure' });
    const o = c.say({ answer: 'more' });
    expect(o.recommend.id).toBe('area:menu');
    const p = c.say({ pick: 'area:purchasing' });
    expect(p.handoff).toBeUndefined();
    expect(p.stage).toBe('plan');
    expect(p.act).toEqual({ kind: 'go', page: 'finding', goId: 'vendor' });
    c.say('I did it');
    const chosen = c.thread.chosen;
    expect(general.followUp(oak, {}, {}, chosen).check.status).toBe('waiting');
    const fixed = { ...oak, candidates: oak.candidates.filter((x) => x.id !== 'vendor') };
    expect(general.followUp(fixed, {}, {}, chosen).check.status).toBe('worked');
    const worse = { ...oak, candidates: oak.candidates.map((x) => (x.id === 'vendor' ? { ...x, value: x.value * 2 } : x)) };
    expect(general.followUp(worse, {}, {}, chosen).check.status).toBe('worse');
  });

  it('never more than three questions in all: the consultant it hands to asks only what is left', () => {
    // Short on time: the triage asks two (goal, worry), so supplier prices may ask one more.
    const c = talk();
    c.say('Where should I start?');
    c.say({ answer: 'time' });
    const o = c.say({ answer: 'costs' });
    expect(o.stage).toBe('options');
    expect(c.thread.asked).toEqual(['goal', 'worry']);
    const h = c.say({ pick: 'area:purchasing' });
    expect(h.handoff?.area).toBe('purchasing');
    expect(h.ask.id).toBe('contract');
    const after = c.say({ answer: 'free' });
    expect(after.ask).toBeUndefined();
    expect(after.stage).toBe('options');
    expect(askedIn(c.log)).toEqual(['goal', 'worry', 'contract']);
  });

  it('the notebook answers a question it already knows', () => {
    const notes = addNote([], 'Our goal this quarter is more cash', { now: NOW });
    const c = talk(oak, { notes });
    const t = c.say('Where do I start?');
    expect(t.ask.id).toBe('worry');
    expect(c.thread.told[0]).toMatchObject({ id: 'goal', answer: 'More cash in the bank (from your notebook)' });
  });

  it('on a room with data missing: no questions, the input to add, and a follow-up from the data', () => {
    const ds = ownSeed();
    const d = deriveRoom(ds, 'oakland');
    const c = talk(d, { consultants: [general] });
    const t1 = c.say('Where do I start?');
    expect(t1.stage).toBe('options');
    expect(t1.ask).toBeUndefined();
    expect(t1.say).toMatch(/^I can't see where the money is yet\. I would add /);
    expect(t1.options.every((o) => !o.stake)).toBe(true);
    const p = c.say('your pick');
    expect(p.act).toEqual({ kind: 'go', page: 'inputs' });
    c.say('I did it');
    expect(c.say('Did it work?').check.status).toBe('waiting');
    // Once the days are in, that need is gone from the list: it worked.
    const after = deriveRoom(applyInputs(ds, { oakland: { days: entry(DAYS) } }), 'oakland');
    expect(general.followUp(after, {}, {}, c.thread.chosen).check.status).toBe('worked');
  });
});

describe('a stale feed holding a move back', () => {
  it('follow-up says when the feed is fresh and the move is free', () => {
    const chosen = general.options(oak, {}, {}).find((o) => o.id === 'unblock').chosen;
    expect(general.followUp(oak, {}, {}, chosen).check.status).toBe('waiting');
    const fresh = { ...oak, feeds: oak.feeds.map((f) => (f.name === chosen.feed ? { ...f, state: 'healthy' } : f)), candidates: oak.candidates.map((x) => (x.id === chosen.cand ? { ...x, blocked: null } : x)) };
    const fu = general.followUp(fresh, {}, {}, chosen);
    expect(fu.check.status).toBe('worked');
    expect(fu.stake).toEqual({ value: cand(oak, 'salmon').value, unit: 'a week', claim: 'mod' });
  });
});

it('every figure in its records comes from the model (one source)', () => {
  const lv = general.facts(oak, { facts: oakFacts }).find((f) => f.id === 'restaurant:levers');
  expect(lv.text).toContain('about $515 a week (estimated)');
  expect(lv.text).toContain('about $446 a week (modeled)');
  expect(lv.text).toMatch(/never added up/);
});
