// The kitchen speed consultant (lib/ai/consult/kitchen.js) against the
// contract in lib/ai/consult/contract.js: every figure from the Kitchen speed
// page's own model, questions only the data cannot answer, options that end
// in a draft or a screen, and a follow-up read from Line Trials.
import { describe, expect, it } from 'vitest';

import { CLAIMS, EFFORT, turnCorpus, validateConsultant, validateTurn } from '../lib/ai/consult/contract.js';
import { kitchen, markDraft, moveDraft, prepDraft, walkDraft } from '../lib/ai/consult/kitchen.js';
import { purchasing } from '../lib/ai/consult/purchasing.js';
import { THREAD_MAX, converse, threadFacts } from '../lib/ai/converse.js';
import { addNote } from '../lib/ai/learn.js';
import { sousFacts, sousNoticed } from '../lib/ai/sous.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveRoom } from '../lib/data/model.js';
import { kitchenPage } from '../lib/data/page/kitchen.js';
import { scanFacts } from '../lib/data/purchasing-scan.js';
import { SEED, buildSeed } from '../lib/data/seed.js';

const NOW = Date.parse('2026-12-03T06:00:00Z');
const rooms = Object.keys(SEED.rooms);
const room = (id) => deriveRoom(SEED, id);
const factsOf = (d) => sousFacts(d, { noticed: sousNoticed(d) });
const oak = room('oakland');
const pageOf = (d, trials = []) => kitchenPage(d.room, { trials, proofs: d.proofs, roomId: d.id, feed: d.feeds.find((f) => f.name === 'Kitchen display') });
const CONSULTANTS = [purchasing, kitchen];

/** Oakland with its kitchen data changed: `feed` the Kitchen display feed row, `tickets` merged into room.tickets. */
function oakWith({ feed, tickets } = {}) {
  const ds = buildSeed();
  // Copies, never edits: buildSeed() shares room content between calls.
  if (feed) ds.rooms.oakland = { ...ds.rooms.oakland, feeds: { ...ds.rooms.oakland.feeds, 'Kitchen display': feed } };
  if (tickets) ds.rooms.oakland = { ...ds.rooms.oakland, tickets: { ...ds.rooms.oakland.tickets, ...tickets } };
  return deriveRoom(ds, 'oakland');
}
const noScreen = () => oakWith({ feed: ['off', 'Not connected', 0, null] });
const noStations = () => oakWith({ tickets: { stations: [], bottleneck: null } });
const blank = () => {
  const ds = buildSeed();
  ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  ds.proof = ds.proof.filter((p) => p.loc !== 'oakland');
  return deriveRoom(ds, 'oakland');
};

/** A conversation driven like the Pass drives it: each reply checked as it comes. */
function talk(d = oak, ctx = {}) {
  let thread = null;
  const log = [];
  const say = (input) => {
    const f = sousFacts(d, { noticed: sousNoticed(d), notes: ctx.notes });
    const r = converse(d, thread, input, { page: 'kitchen', now: NOW, facts: f, consultants: CONSULTANTS, ...ctx });
    thread = r.thread;
    const all = [...f, ...kitchen.facts(d, ctx), ...scanFacts(d, {}), ...threadFacts(thread)];
    expect(validateTurn(r.turn, turnCorpus(all, r.turn)), JSON.stringify(input)).toEqual([]);
    expect(r.turn.dropped, JSON.stringify(input)).toBeUndefined();
    if (thread) expect(JSON.stringify(thread).length).toBeLessThanOrEqual(THREAD_MAX);
    log.push(r.turn);
    return r.turn;
  };
  return { say, get thread() { return thread; }, log };
}

/** A Line Trial as the Kitchen page saves it under 'kitchen.trials'. */
const trial = (start, extra = {}) => ({ id: `t-${start}`, title: 'Take load off the grill, Friday and Saturday 7 to 9 pm', station: 'Grill', days: ['Fri', 'Sat'], from: 19, to: 20, start, status: 'running', at: `${start}T12:00:00Z`, ...extra });
const CHOSEN = { id: 'move-dish', at: '2026-10-01T09:00:00.000Z', kind: 'trial', station: 'Grill', from: 19, to: 20, days: 'Fri Sat' };

describe('the kitchen consultant keeps the contract', () => {
  it('passes the validator on every room, a room with no kitchen screen, one with no stations and a blank room', () => {
    for (const id of rooms) {
      const d = room(id);
      expect(validateConsultant(kitchen, d, { facts: factsOf(d) }), id).toEqual([]);
      expect(validateConsultant(kitchen, d, { facts: factsOf(d), trials: [trial('2026-10-02')] }), `${id} trial`).toEqual([]);
    }
    for (const [name, d] of [['no screen', noScreen()], ['no stations', noStations()], ['blank', blank()]]) {
      expect(validateConsultant(kitchen, d, { facts: factsOf(d) }), name).toEqual([]);
    }
  }, 60000);
  it('knows its own messages and leaves others alone', () => {
    expect(kitchen.matches('What is slowing the kitchen down?')).toBeGreaterThanOrEqual(0.5);
    expect(kitchen.matches('Why are tickets so late on Saturday?')).toBeGreaterThanOrEqual(0.5);
    expect(kitchen.matches('Food is slow, is it the grill?')).toBeGreaterThanOrEqual(0.5);
    expect(kitchen.matches('How can I save money on purchasing?')).toBe(0);
    expect(kitchen.matches('Who is heading into overtime?')).toBe(0);
  });
  it('carries no dollar stake: faster tickets cannot be priced without a waitlist', () => {
    for (const id of rooms) {
      const d = room(id);
      expect(kitchen.diagnose(d, {}).findings.every((f) => !f.stake), id).toBe(true);
      expect(kitchen.options(d, {}, {}).every((o) => !o.stake), id).toBe(true);
    }
  });
});

describe('diagnose: the line first, from the Kitchen page model', () => {
  const P = pageOf(oak);
  const dx = kitchen.diagnose(oak, { facts: factsOf(oak) });
  it('leads with the slowest hour and the station holding late tickets, the page’s own figures', () => {
    expect(dx.lead.id).toBe('bottleneck');
    expect(dx.lead.say).toBe(`${P.peakWords} is your slowest hour, at ${P.peak} minutes against a ${P.target} minute goal. The grill holds ${P.jam.share}% of the late tickets.`);
    expect(dx.lead.detail).toMatch(/sauté holds 21% of late tickets, far fewer than the grill\./);
    expect(dx.lead.detail).not.toMatch(/has room/);
    expect(dx.lead.detail).toMatch(/grilled salmon and ribeye steak land on the grill/);
    expect(dx.lead.detail).toMatch(/cannot put a dollar figure/);
    expect(dx.clear).toBe(false);
  });
  it('says what it cannot see', () => {
    expect(dx.needs).toContain('Each ticket time from your kitchen screen, to measure a change instead of estimating it');
    expect(dx.needs).toContain('A waitlist, to show faster food seats more guests');
    expect(dx.findings.map((f) => f.id)).toEqual(['bottleneck', 'rush', 'dishes', 'feed']);
  });
  it('a pass bottleneck is an expo problem (Berkeley), and a stale screen is said first in its choices', () => {
    const bk = room('berkeley');
    const b = kitchen.diagnose(bk, {});
    expect(b.lead.detail).toMatch(/waiting at the pass/);
    expect(b.needs).toContain('Your kitchen screen export running again');
    expect(kitchen.options(bk, {}, {}).map((o) => o.id)).toEqual(['fix-feed', 'bag-spot', 'expo-only', 'fire-pace', 'walk']);
  });
  it('a kitchen that keeps up is left alone (Walnut Creek)', () => {
    const wc = room('walnut');
    const w = kitchen.diagnose(wc, {});
    expect(w.clear).toBe(true);
    expect(w.lead.say).toMatch(/^Your kitchen is keeping up\./);
    expect(kitchen.questions(wc, {}, {})).toEqual([]);
    expect(kitchen.options(wc, {}, {})).toEqual([]);
  });
  it('with no kitchen screen it asks for one instead of guessing', () => {
    const d = noScreen();
    const x = kitchen.diagnose(d, {});
    expect(x.lead.id).toBe('no-times');
    expect(x.needs).toEqual(['A kitchen screen (KDS) connected, for ticket times by station']);
    expect(kitchen.facts(d, {}).map((f) => f.id)).toEqual(['kitchen:feed']);
  });
});

describe('questions only the person can answer', () => {
  it('skips "where do plates wait" when station times answer it, and asks it when they do not', () => {
    expect(kitchen.questions(oak, {}, {}).map((q) => q.id)).toEqual(['cooks', 'prep', 'equip', 'take']);
    expect(kitchen.questions(noStations(), {}, {}).map((q) => q.id)).toEqual(['where', 'cooks', 'prep', 'equip']);
    expect(kitchen.questions(noScreen(), {}, {}).map((q) => q.id)).toEqual(['where', 'cooks', 'prep']);
  });
  it('asks expo questions when food waits at the pass, and skips the bag one with no delivery', () => {
    const bk = room('berkeley');
    expect(kitchen.questions(bk, {}, {}).map((q) => q.id)).toEqual(['expo', 'bags']);
    expect(kitchen.questions({ ...bk, chan: { ...bk.chan, deliveryShare: 0 } }, {}, {}).map((q) => q.id)).toEqual(['expo']);
    expect(kitchen.questions(noStations(), {}, { where: 'pass' }).map((q) => q.id)).toEqual(['where', 'expo', 'bags']);
  });
  it('each has 2 to 4 quick answers, a reason, and no figure', () => {
    for (const d of [oak, room('berkeley'), noScreen(), noStations()]) {
      for (const q of kitchen.questions(d, {}, {})) {
        expect(q.answers.length).toBeGreaterThanOrEqual(2);
        expect(q.answers.length).toBeLessThanOrEqual(4);
        expect(q.why).toBeTruthy();
        expect(q.ask).not.toMatch(/\d/);
      }
    }
  });
});

describe('options with honest tradeoffs, and a pick that follows the answers', () => {
  it('each has a downside, an effort, a risk with a reason, a proof and a real act', () => {
    for (const d of [oak, room('berkeley'), noScreen()]) {
      const opts = kitchen.options(d, {}, {});
      expect(opts.length).toBeGreaterThanOrEqual(3);
      expect(opts.length).toBeLessThanOrEqual(5);
      for (const o of opts) {
        expect(o.tradeoff, o.id).toBeTruthy();
        expect(EFFORT).toContain(o.effort);
        expect(o.risk.why).toBeTruthy();
        expect(o.proves).toBeTruthy();
        expect(['email', 'go']).toContain(o.act.kind);
        if (o.stake) expect(CLAIMS).toContain(o.stake.claim);
      }
    }
  });
  it('says plainly that a partial screen only estimates, and a missing one cannot measure', () => {
    expect(kitchen.options(oak, {}, { take: 'yes' }).find((o) => o.id === 'move-dish').proves).toMatch(/estimated, not measured/);
    const p = kitchen.options(noScreen(), {}, {}).find((o) => o.id === 'prep-ahead');
    expect(p.testable).toBe(false);
    expect(p.proves).toMatch(/only your cooks can tell/);
  });
  it('different answers lead to a different recommendation', () => {
    const pick = (slots) => kitchen.recommend(kitchen.options(oak, {}, slots), slots).id;
    expect(pick({})).toBe('prep-ahead');
    expect(pick({ prep: 'yes' })).toBe('prep-ahead');
    expect(pick({ cooks: 'one', prep: 'no', equip: 'room' })).toBe('add-cook');
    expect(pick({ cooks: 'two', prep: 'no', equip: 'full', take: 'yes' })).toBe('move-dish');
    expect(pick({ cooks: 'two', prep: 'no', take: 'no' })).toBe('mark-finish');
    expect(pick({ cooks: 'one', prep: 'no', equip: 'full' })).toBe('mark-finish');
    expect(kitchen.options(oak, {}, { equip: 'full' }).map((o) => o.id)).not.toContain('add-cook');
    const bk = room('berkeley');
    expect(kitchen.recommend(kitchen.options(bk, {}, {}), {}).id).toBe('fix-feed');
    const fresh = { ...bk, feeds: bk.feeds.map((f) => (f.name === 'Kitchen display' ? { ...f, state: 'healthy', note: null } : f)) };
    expect(kitchen.recommend(kitchen.options(fresh, {}, {}), {}).id).toBe('bag-spot');
    expect(kitchen.recommend(kitchen.options(fresh, {}, { expo: 'chef', bags: 'no' }), { expo: 'chef', bags: 'no' }).id).toBe('expo-only');
    const none = noScreen();
    expect(kitchen.recommend(kitchen.options(none, {}, {}), {}).id).toBe('connect');
    expect(kitchen.recommend(kitchen.options(none, {}, { where: 'unsure' }), { where: 'unsure' }).id).toBe('walk');
  });
  it('a busy next station makes moving a dish high risk, and the pick moves to the recipe', () => {
    const tight = oakWith({ tickets: { stations: [['Grill', 40], ['Sauté', 35], ['Fry', 15], ['Pizza', 10]] } });
    const opts = kitchen.options(tight, {}, { equip: 'full', take: 'yes' });
    expect(opts.find((o) => o.id === 'move-dish').risk.level).toBe('high');
    expect(kitchen.recommend(opts, { equip: 'full', take: 'yes' }).id).toBe('mark-finish');
  });
  it('drafts go to the chef from the roster, with hours from the page, and never a figure of their own', () => {
    const opts = kitchen.options(oak, {}, {});
    const prep = opts.find((o) => o.id === 'prep-ahead').act;
    expect(prep.to).toBe(oak.room.staff.find((s) => s.role === 'Chef de cuisine').name);
    expect(prep.body).toMatch(/before 7 pm on Friday and Saturday/);
    expect(walkDraft(noScreen(), { chef: 'the chef', when: 'at the dinner rush', mv: null, jam: null, stationsKnown: false, st: 'the busiest station' }).body).toMatch(/^Hi Chef,/);
    expect(prepDraft(oak, { chef: 'June K.', st: 'the grill', dishes: [], before: '7 pm', mv: null, when: 'at the dinner rush' }).subject).toBe('Prep before the rush, at the dinner rush');
  });
});

describe('follow-up reads the kitchen test', () => {
  it('waits until the change is logged as a kitchen test', () => {
    const fu = kitchen.followUp(oak, {}, {}, CHOSEN);
    expect(fu.check.status).toBe('waiting');
    expect(fu.act).toEqual({ kind: 'go', page: 'kitchen' });
  });
  it('waits while the trial has too few nights', () => {
    const fu = kitchen.followUp(oak, { trials: [trial('2026-12-01')] }, {}, CHOSEN);
    expect(fu.check.status).toBe('waiting');
    expect(fu.say).toMatch(/I need 2\./);
  });
  it('reports the trial the page measured, in its own figures, estimated on a partial screen', () => {
    const trials = [trial('2026-10-02')];
    const r = pageOf(oak, trials).trials[0].result;
    expect(r.nightsIn).toBeGreaterThanOrEqual(2);
    const fu = kitchen.followUp(oak, { trials }, {}, CHOSEN);
    const want = { better: 'worked', worse: 'worse', same: 'unknown' }[r.state];
    expect(fu.check.status).toBe(want);
    expect(fu.check.before).toBe(r.before);
    expect(fu.check.after).toBe(r.after);
    expect(fu.say).toContain(`${r.before} to ${r.after} minutes`);
    const fact = kitchen.facts(oak, { trials }).find((f) => f.id === 'kitchen:trial:0');
    expect(fact.claim).toBe('est');
    expect(fact.text).toContain(`${r.before} minutes before`);
  });
  it('cannot measure on a stale screen, and says so', () => {
    const fu = kitchen.followUp(room('berkeley'), {}, {}, { ...CHOSEN, station: 'Expo' });
    expect(fu.check.status).toBe('unknown');
    expect(fu.act.page).toBe('sources');
  });
  it('a connected screen closes the connect choice', () => {
    expect(kitchen.followUp(noScreen(), {}, {}, { kind: 'connect' }).check.status).toBe('waiting');
    expect(kitchen.followUp(oak, {}, {}, { kind: 'connect' }).check.status).toBe('worked');
  });
});

describe('a kitchen conversation on Oakland, start to finish, with no AI', () => {
  it('diagnoses, asks, lays out choices, hands over the screen and follows up', () => {
    const c = talk();
    const t1 = c.say('What is slowing the kitchen down?');
    expect(t1.area).toBe('kitchen');
    expect(t1.say).toMatch(/^Saturday 8 pm is your slowest hour, at 19\.6 minutes/);
    expect(t1.ask.id).toBe('cooks');
    expect(t1.needs.length).toBeGreaterThan(0);

    const why = c.say('why?');
    expect(why.say).toMatch(/One cook on a busy station is a people limit/);
    expect(why.ask.id).toBe('cooks');

    const more = c.say('what else?');
    expect(more.say).toMatch(/up to about 24 orders an hour/);

    const t2 = c.say('Just one, Hana usually');
    expect(t2.ask.id).toBe('prep');
    expect(t2.remember).toBe('We run one cook on the grill on busy nights');
    expect(c.thread.slots.cooks).toBe('one');

    const t3 = c.say({ answer: 'no' });
    expect(t3.ask.id).toBe('equip');

    const t4 = c.say('no, there is room');
    expect(t4.stage).toBe('options');
    expect(t4.recommend.id).toBe('add-cook');
    expect(t4.say).toBe('Here are your choices. I would put a second cook on the grill, Friday and Saturday 7 to 9 pm.');
    expect(t4.options.map((o) => o.id)).toEqual(['prep-ahead', 'add-cook', 'mark-finish', 'walk']);

    const t5 = c.say('the second one');
    expect(t5.stage).toBe('plan');
    expect(t5.chosen).toBe('add-cook');
    expect(t5.act).toEqual({ kind: 'go', page: 'kitchen' });
    expect(t5.detail).toMatch(/estimated, not measured/);
    expect(c.thread.chosen).toMatchObject({ station: 'Grill', from: 19, to: 20, kind: 'trial' });

    c.say('I did it');
    expect(c.thread.stage).toBe('follow');
    const t7 = c.say('did it work?');
    expect(t7.check.status).toBe('waiting');
    expect(t7.say).toMatch(/Log it there as a kitchen test/);
  });

  it('the notebook answers a question it already knows, and a measured trial closes the loop', () => {
    const notes = addNote([], 'We run one cook on the grill on busy nights', { now: NOW });
    const trials = [trial('2026-10-02')];
    const c = talk(oak, { notes, trials });
    const t1 = c.say('Why is food so slow on Saturday?');
    expect(t1.ask.id).toBe('prep');
    expect(c.thread.slots.cooks).toBe('one');
    c.say('yes, the sides');
    const t3 = c.say('not sure');
    expect(t3.stage).toBe('options');
    expect(t3.recommend.id).toBe('prep-ahead');
    const plan = c.say('your pick');
    expect(plan.act.kind).toBe('email');
    expect(plan.act.subject).toMatch(/^Prep before the rush/);
    c.say('done');
    const fu = c.say('did it work?');
    // The only trial on those hours started in October, before this choice: it is another change, never this one's result.
    expect(fu.check.status).toBe('waiting');
    expect(fu.say).toMatch(/Log it there as a kitchen test/);
  });

  it('a clear change of subject moves to that area’s consultant', () => {
    const c = talk();
    c.say('What is slowing the kitchen down?');
    const t = c.say('How can I save money on supplier prices?');
    expect(t.area).toBe('purchasing');
  });
});

describe('conversations with the data missing', () => {
  it('no kitchen screen: still a complete conversation that ends in a screen or a draft', () => {
    const d = noScreen();
    const c = talk(d);
    const t1 = c.say('Food is slow on weekends. What is slowing the kitchen down?');
    expect(t1.say).toMatch(/^I cannot see your ticket times yet\./);
    expect(t1.ask.id).toBe('where');
    const t2 = c.say('not sure');
    expect(t2.ask.id).toBe('cooks');
    const t3 = c.say('two cooks');
    expect(t3.ask.id).toBe('prep');
    const t4 = c.say('no');
    expect(t4.stage).toBe('options');
    expect(t4.options.map((o) => o.id)).toEqual(['connect', 'prep-ahead', 'walk']);
    expect(t4.recommend.id).toBe('walk');
    const plan = c.say({ pick: 'walk' });
    expect(plan.act.kind).toBe('email');
    expect(plan.act.body).toMatch(/note where plates wait/);
    c.say('sent');
    const fu = c.say('did it work?');
    expect(fu.stage).toBe('options');
  });

  it('no station times: asks where plates wait first, and the pass answer turns to expo', () => {
    const c = talk(noStations());
    const t1 = c.say('What is slowing the kitchen down?');
    expect(t1.say).toMatch(/I cannot see which station holds them up yet\./);
    expect(t1.needs).toContain('Ticket times by station, to see where late tickets wait');
    expect(t1.ask.id).toBe('where');
    const t2 = c.say('at the pass, the runners are slow');
    expect(t2.ask.id).toBe('expo');
  });

  it('a blank room with nothing of its own derives a safe answer', () => {
    const d = blank();
    const x = kitchen.diagnose(d, {});
    expect(x.lead.id).toBe('no-times');
    expect(JSON.stringify(kitchen.facts(d, {}))).not.toMatch(/NaN|undefined/);
  });
});

/** Oakland with its staff list changed by `fn`. */
function oakStaff(fn) {
  const ds = buildSeed();
  ds.rooms.oakland = { ...ds.rooms.oakland, staff: fn(ds.rooms.oakland.staff.map((s) => ({ ...s }))) };
  return deriveRoom(ds, 'oakland');
}

describe('graded conversations that went wrong, now scripted', () => {
  it('never calls a station with a fifth of the late tickets idle, and asks its cook before moving a dish there', () => {
    const c = talk();
    c.say('What is slowing the kitchen down?');
    c.say('two cooks');
    const t3 = c.say('no');
    // Two cooks: whether the grill is full no longer changes the advice, so the sauté is asked instead.
    expect(t3.ask.id).toBe('take');
    expect(t3.ask.text).toBe('At the busiest hour, could the sauté cook take one more dish?');
    expect(t3.ask.answers.map((a) => a.id)).toEqual(['yes', 'no', 'unsure']);
    const t4 = c.say('yeah but the saute guy is already buried');
    expect(c.thread.slots.take).toBe('no');
    expect(t4.stage).toBe('options');
    expect(t4.options.map((o) => o.id)).not.toContain('move-dish');
    expect(t4.recommend.id).toBe('mark-finish');
    expect(t4.recommend.why).toMatch(/slammed too, so moving a dish just moves the jam/);
  });

  it('moves a dish only on a yes, and the move ends in a note to the chef that keeps a grilled dish grilled', () => {
    const c = talk();
    c.say('What is slowing the kitchen down?');
    c.say('two cooks');
    c.say('no');
    const t4 = c.say({ answer: 'yes' });
    expect(t4.recommend.id).toBe('move-dish');
    const mv = t4.options.find((o) => o.id === 'move-dish');
    expect(mv.title).toBe('Move the grilled salmon from the grill to the sauté, Friday and Saturday 7 to 9 pm');
    expect(mv.tradeoff).toMatch(/The menu says grilled\. Mark it on the grill for a minute and finish it on the sauté, or change the menu wording\./);
    const plan = c.say({ pick: 'move-dish' });
    expect(plan.act.kind).toBe('email');
    expect(plan.act.to).toBe('June K.');
    expect(plan.act.body).toMatch(/move the grilled salmon from the grill to the sauté on Friday and Saturday from 7 to 9 pm/);
    expect(plan.act.body).toMatch(/taste it before Friday/);
    expect(plan.act.body).toMatch(/keep the grill marks/);
    expect(plan.act.body).toMatch(/kitchen test/i);
  });

  it('never tells a kitchen to part-cook ahead; the cooking change is mark and finish, drafted to the chef, on the dish the owner named', () => {
    for (const d of [oak, room('berkeley'), noStations()]) {
      for (const slots of [{}, { take: 'yes' }, { equip: 'full' }]) {
        expect(JSON.stringify(kitchen.options(d, {}, slots)), d.id).not.toMatch(/par-?cook|part-cook/i);
      }
    }
    const c = talk();
    c.say('What is slowing the kitchen down?');
    c.say('two cooks');
    c.say('nah everything is prepped already, its the steaks that take forever');
    const t4 = c.say('yes');
    const ids = t4.options.map((o) => o.id);
    // The steak cannot leave the grill: the salmon moves to make room, and marking the steak is the next choice.
    expect(ids.slice(0, 2)).toEqual(['move-dish', 'mark-finish']);
    expect(t4.recommend.id).toBe('move-dish');
    expect(t4.recommend.why).toMatch(/^Ribeye steak has to stay on the grill, so move the grilled salmon off to give it room\./);
    const mark = t4.options.find((o) => o.id === 'mark-finish');
    expect(mark.title).toMatch(/^Mark the ribeye steak on the grill and finish it in the oven/);
    expect(mark.tradeoff).toBe('It needs oven space at the rush and someone checking temps. The chef signs off first.');
    const plan = c.say({ pick: 'mark-finish' });
    expect(plan.act.kind).toBe('email');
    expect(plan.act.body).toMatch(/marking the ribeye steak on the grill and finishing it in the oven/);
  });

  it('a named steak with no move on the table leads to mark and finish', () => {
    const c = talk();
    c.say('What is slowing the kitchen down?');
    c.say('one');
    c.say('no, its the ribeye that takes forever');
    const t4 = c.say('full');
    expect(t4.recommend.id).toBe('mark-finish');
  });

  it('does not push prep onto a prep cook the schedule already has past overtime, and says why from the records', () => {
    const fact = kitchen.facts(oak, {}).find((f) => f.id === 'kitchen:prep-long');
    expect(fact.text).toBe('Ana B., a prep cook, is on track for 44 hours this week by the schedule. In California, overtime starts after 40 hours in a week. That is a summary; confirm with your payroll provider.');
    const prep = kitchen.options(oak, {}, { prep: 'yes' }).find((o) => o.id === 'prep-ahead');
    expect(prep.tradeoff).toMatch(/your prep cook Ana B\. is on track for a long week, past overtime\. Give this prep to a line cook before service\./);
    expect(prep.act.body).toMatch(/Ana B\. is on track for a long week on the prep schedule, so could a line cook do this prep/);
    // No prep cook over the line: no warning.
    const easy = oakStaff((st) => st.map((s) => ({ ...s, projected: undefined })));
    expect(kitchen.options(easy, {}, {}).find((o) => o.id === 'prep-ahead').tradeoff).toBe('It adds prep time in the afternoon, and anything prepped too far ahead can go to waste.');
    expect(kitchen.facts(easy, {}).map((f) => f.id)).not.toContain('kitchen:prep-long');
  });

  it('hears normal typed replies: a cook by name, "kinda", and two cooks said at another question', () => {
    const a = talk();
    a.say('What is slowing the kitchen down?');
    a.say('just Marco on grill');
    expect(a.thread.slots.cooks).toBe('one');
    a.say('kinda');
    expect(a.thread.slots.prep).toBe('yes');

    const b = talk();
    b.say('What is slowing the kitchen down?');
    b.say('it changes');
    b.say('no');
    const t = b.say('we have 2 guys on grill on saturdays but one is new');
    expect(t.stage).toBe('options');
    expect(t.say).toMatch(/^Two on the grill and one is new, so it is skill, not hands\./);
    const ids = t.options.map((o) => o.id);
    expect(ids).toContain('pair');
    expect(ids).not.toContain('add-cook');
    expect(t.recommend.id).toBe('pair');
    const plan = b.say('your pick');
    expect(plan.act.kind).toBe('email');
    expect(plan.act.body).toMatch(/stronger cook take the ribeye steak and the new cook take the sides/);
  });

  it('follows up on the trial for this choice only, never an older trial on the same hours', () => {
    const trials = [trial('2026-10-02')];
    const prepNow = { ...CHOSEN, id: 'prep-ahead', at: '2026-12-03T06:00:00.000Z' };
    expect(kitchen.followUp(oak, { trials }, {}, prepNow).check.status).toBe('waiting');
    // A trial that says which change it was counts only for that change.
    const tagged = [trial('2026-10-02', { change: 'move-dish' })];
    expect(kitchen.followUp(oak, { trials: tagged }, {}, { ...CHOSEN, id: 'prep-ahead' }).check.status).toBe('waiting');
    expect(kitchen.followUp(oak, { trials: tagged }, {}, CHOSEN).check.trial).toBe('t-2026-10-02');
  });

  it('prices a second cook from the room’s own pay records, estimated, and says when it cannot', () => {
    const fact = kitchen.facts(oak, {}).find((f) => f.id === 'kitchen:cook-cost');
    expect(fact.claim).toBe('est');
    expect(fact.text).toBe('A second line cook on the grill, Friday and Saturday 7 to 9 pm, is 2 hours a night on 2 nights: about $88 a week at your line cook pay of $22 an hour. Estimated from your own pay records, before payroll taxes.');
    const add = kitchen.options(oak, {}, {}).find((o) => o.id === 'add-cook');
    expect(add.tradeoff).toBe('It costs about $88 a week in cook hours, estimated from your own pay records. It does nothing if the station itself is full.');
    const noRate = oakStaff((st) => st.map((s) => (/line cook/i.test(s.role) ? { ...s, rate: undefined } : s)));
    expect(kitchen.options(noRate, {}, {}).find((o) => o.id === 'add-cook').tradeoff).toMatch(/Add your line cook pay to the staff list and I can price it\./);
    expect(kitchen.facts(noRate, {}).map((f) => f.id)).not.toContain('kitchen:cook-cost');
    expect(validateConsultant(kitchen, noRate, { facts: factsOf(noRate) })).toEqual([]);
  });

  it('the move and mark drafts name the chef and never carry a figure the page does not', () => {
    const k = { chef: 'June K.', st: 'the grill', take: 'the sauté cook', next: { name: 'Sauté' }, moveDish: { name: 'Grilled Salmon' }, markDish: { name: 'Ribeye Steak' }, mv: null, when: 'at the dinner rush' };
    expect(moveDraft(oak, k).body).toMatch(/^Hi June,/);
    expect(moveDraft(oak, k).body).toMatch(/before the first busy night/);
    expect(markDraft(oak, k).subject).toBe('Mark and finish the ribeye steak, at the dinner rush');
  });
});
