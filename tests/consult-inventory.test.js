import { describe, expect, it } from 'vitest';

import { CLAIMS, EFFORT, turnCorpus, validateConsultant, validateTurn } from '../lib/ai/consult/contract.js';
import { inventory } from '../lib/ai/consult/inventory.js';
import { purchasing } from '../lib/ai/consult/purchasing.js';
import { THREAD_MAX, converse, threadFacts } from '../lib/ai/converse.js';
import { addNote } from '../lib/ai/learn.js';
import { numbersOk, sousFacts, sousNoticed } from '../lib/ai/sous.js';
import { applyInputs } from '../lib/data/apply.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveRoom } from '../lib/data/model.js';
import { scanFacts } from '../lib/data/purchasing-scan.js';
import { SEED, buildSeed } from '../lib/data/seed.js';

const NOW = Date.parse('2026-12-03T06:00:00Z');
const CONSULTANTS = [purchasing, inventory];
const rooms = Object.keys(SEED.rooms);
const room = (id) => deriveRoom(SEED, id);
const factsOf = (d, notes) => sousFacts(d, { noticed: sousNoticed(d), notes });
const oak = room('oakland');
const entry = (rows) => ({ rows, n: rows.length, date: '2026-11-30', label: 'test' });
/** Oakland after a new count of one item (open 40 + received 388 − close = used). */
const recount = (item, close) => deriveRoom(applyInputs(SEED, { oakland: { counts: entry([{ item, close }]) } }), 'oakland');
/** Oakland with waste written down. */
const withWaste = (rows) => deriveRoom(applyInputs(SEED, { oakland: { waste: entry(rows) } }), 'oakland');
/** The sample's Oakland with its count taken away: no input, nothing to set against sales. */
const noCount = () => { const ds = buildSeed(); ds.rooms.oakland.counts = []; return deriveRoom(ds, 'oakland'); };
/** Oakland with a fresh count (the count feed is healthy again). `withTest: false` takes the running prep-par test away. */
const fresh = ({ withTest = true } = {}) => {
  const ds = buildSeed();
  if (!withTest) ds.proof = ds.proof.filter((p) => !(p.loc === 'oakland' && p.lever === 'Inventory'));
  return deriveRoom(applyInputs(ds, { oakland: { counts: entry([{ item: 'Salmon fillet', close: 115 }]) } }), 'oakland');
};
/** Walnut Creek with its pour test taken away. */
const walnutNoTest = () => { const ds = buildSeed(); ds.proof = ds.proof.filter((p) => !(p.loc === 'walnut' && p.lever === 'Inventory')); return deriveRoom(ds, 'walnut'); };
/** A room on its own data with nothing entered. */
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
    const f = factsOf(d, ctx.notes);
    const r = converse(d, thread, input, { page: 'inventory', now: NOW, facts: f, consultants: CONSULTANTS, ...ctx });
    thread = r.thread;
    const all = [...f, ...inventory.facts(d), ...scanFacts(d), ...threadFacts(thread)];
    expect(validateTurn(r.turn, turnCorpus(all, r.turn)), JSON.stringify(input)).toEqual([]);
    expect(r.turn.dropped, JSON.stringify(input)).toBeUndefined();
    for (const text of [r.turn.say, r.turn.detail, r.turn.ask?.text, ...(r.turn.options || []).flatMap((o) => [o.title, o.say, o.tradeoff, o.proves])]) {
      if (text) expect(numbersOk(text, turnCorpus(all, r.turn)), text).toBe(true);
    }
    if (thread) expect(JSON.stringify(thread).length).toBeLessThanOrEqual(THREAD_MAX);
    log.push(r.turn);
    return r.turn;
  };
  return { say, get thread() { return thread; }, set thread(t) { thread = t; }, log };
}

describe('the inventory consultant keeps the contract', () => {
  it('passes the validator on every room, with no count, and on a blank room', () => {
    for (const id of rooms) expect(validateConsultant(inventory, room(id), { facts: factsOf(room(id)) }), id).toEqual([]);
    for (const [name, d] of [['no count', noCount()], ['blank', blank()], ['waste logged', withWaste([{ item: 'Salmon fillet', qty: 6, reason: 'spoiled' }])]]) {
      expect(validateConsultant(inventory, d, { facts: factsOf(d) }), name).toEqual([]);
    }
  }, 60000);
  it('knows its own messages, and leaves supplier prices to purchasing', () => {
    for (const m of ['Where are we losing product?', 'How can I save money on food and drink used?', 'How do we cut waste?', 'Are the bartenders over pouring?', 'Should I change my pars?']) {
      expect(inventory.matches(m), m).toBeGreaterThanOrEqual(0.5);
    }
    expect(inventory.matches('Can you scan for better supplier options?')).toBe(0);
    expect(inventory.matches('Who is heading into overtime?')).toBe(0);
  });
  it('every fact it adds is the usage model’s own figure', () => {
    const f = inventory.facts(oak);
    const salmon = f.find((x) => x.text.startsWith('Salmon fillet:'));
    expect(salmon.text).toContain('8.1% over');
    expect(salmon.text).toContain('$942 since the count');
    expect(f.find((x) => x.id === 'inv:split').text).toContain(`${'$'}500 a week in all`);
    expect(f.find((x) => x.id === 'inv:waste').text).toMatch(/none in the records yet/);
  });
});

describe('diagnose: the count first', () => {
  const dx = inventory.diagnose(oak);
  it('leads with what runs over and what it is worth a week, estimated', () => {
    expect(dx.lead.id).toBe('over');
    // The count is from Oct 1 (the feed's own words), so the lead says so, in the past tense.
    expect(dx.lead.say).toBe('On your Oct 1 count, salmon fillet ran 8.1% over what recipes and sales explain. With house red, romaine hearts and bourbon, that is about $500 a week.');
    expect(dx.lead.detail).toMatch(/That count is from Oct 1, so first we check the gap is still there\./);
    // The running prep test is up front, not four "what else?" taps away.
    expect(dx.lead.detail).toMatch(/A test is already running here: cut Monday prep pars by 15%\. Changing prep or pars now would muddy it\./);
    expect(dx.lead.stake).toEqual({ value: oak.usage.week, unit: 'a week', claim: 'est' });
    expect(dx.clear).toBe(false);
  });
  it('sees the bar apart, the thin count, the missing waste log and the running pars test', () => {
    const ids = dx.findings.map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining(['bar', 'waste', 'count', 'test:oak-pars']));
    expect(dx.findings.find((f) => f.id === 'bar').stake).toEqual({ value: oak.usage.barWeek, unit: 'a week', claim: 'est' });
    expect(dx.needs).toEqual(expect.arrayContaining(['A waste log', 'A spot count on the items running over']));
  });
  it('with no count it says what it needs instead of guessing', () => {
    const n = inventory.diagnose(noCount());
    expect(n.lead.id).toBe('no-count');
    expect(n.clear).toBe(true);
    expect(n.needs).toContain('An inventory count');
    expect(n.findings.some((f) => f.stake)).toBe(false);
  });
  it('logged waste is read from the kitchen’s own log, observed', () => {
    const d = withWaste([{ item: 'Salmon fillet', qty: 6, reason: 'spoiled' }, { item: 'Salmon fillet', qty: 2, reason: 'dropped' }]);
    const w = inventory.diagnose(d).findings.find((f) => f.id === 'waste');
    expect(w.say).toBe('Most logged waste is spoiled. That points at ordering and prep, not portions.');
    expect(w.stake).toEqual({ value: d.usage.wasteWeek, unit: 'a week', claim: 'obs' });
  });
});

describe('questions only the person can answer', () => {
  it('asks the cause first, then what that answer needs; how often they count is in the data', () => {
    const qs = inventory.questions(oak, {}, {});
    expect(qs.map((q) => q.id)).toEqual(['cause', 'receive', 'waste', 'pour', 'prep']);
    // Each cause brings its own next questions; prep is not asked when it cannot change the advice.
    const after = (cause) => inventory.questions(oak, {}, { cause }).map((q) => q.id).filter((id) => id !== 'cause');
    expect(after('portion')).toEqual(['cut', 'pour', 'receive', 'waste']);
    expect(after('spoil')).toEqual(['prep', 'waste', 'receive', 'pour']);
    expect(after('walk')).toEqual(['unrung', 'receive', 'waste', 'pour']);
    for (const q of qs) {
      expect(q.answers.length).toBeGreaterThanOrEqual(2);
      expect(q.answers.length).toBeLessThanOrEqual(4);
      expect(q.why).toBeTruthy();
      expect(q.ask).not.toMatch(/\d/);
    }
  });
  it('asks how often they count when the data cannot say', () => {
    expect(inventory.questions(blank(), {}, {}).map((q) => q.id)).toContain('cadence');
  });
  it('a waste log answers the cause and the waste question', () => {
    const ids = inventory.questions(withWaste([{ item: 'Salmon fillet', qty: 6, reason: 'spoiled' }]), {}, {}).map((q) => q.id);
    expect(ids).not.toContain('cause');
    expect(ids).not.toContain('waste');
  });
  it('asks how they pour whenever the bar is in the stake, unless a pour test is already measuring it', () => {
    expect(inventory.questions(oak, {}, {}).map((q) => q.id)).toContain('pour');
    expect(inventory.questions(walnutNoTest(), {}, {}).map((q) => q.id)).toContain('pour');
    expect(inventory.questions(room('walnut'), {}, {}).map((q) => q.id)).not.toContain('pour');
  });
});

describe('options with honest tradeoffs', () => {
  it('three to five, each with a downside, an effort, a risk with a reason, a proof and a real act', () => {
    for (const slots of [{}, { cause: 'walk' }, { cause: 'spoil', prep: 'eye' }]) {
      const opts = inventory.options(oak, {}, slots);
      expect(opts.length).toBeGreaterThanOrEqual(3);
      expect(opts.length).toBeLessThanOrEqual(5);
      for (const o of opts) {
        expect(o.tradeoff, o.id).toBeTruthy();
        expect(EFFORT).toContain(o.effort);
        expect(o.risk.why).toBeTruthy();
        expect(o.proves).toBeTruthy();
        if (o.stake) expect(CLAIMS).toContain(o.stake.claim);
        expect(['email', 'go']).toContain(o.act.kind);
      }
    }
  });
  it('a count and a waste sheet are never a saving on their own', () => {
    const opts = inventory.options(oak, {}, {});
    expect(opts.find((o) => o.id === 'count').stake).toBeUndefined();
    expect(opts.find((o) => o.id === 'waste-log').stake).toBeUndefined();
    expect(opts.find((o) => o.id === 'waste-log').testable).toBe(false);
  });
  it('a fix is worth the item’s own unexplained use a week, estimated', () => {
    const salmon = oak.usage.flagged.find((r) => r.item === 'Salmon fillet');
    expect(inventory.options(oak, {}, { cause: 'portion' }).find((o) => o.id === 'portion').stake).toEqual({ value: salmon.dollars / 4, unit: 'a week', claim: 'est' });
  });
  const pick = (slots, d = oak) => inventory.recommend(inventory.options(d, {}, slots), slots);
  it('with an old count, it finds out before anyone changes how they work, and the answer still shapes the advice', () => {
    for (const slots of [{}, { cause: 'unsure' }, { cause: 'portion' }, { cause: 'spoil', prep: 'eye' }]) expect(pick(slots).id, JSON.stringify(slots)).toBe('count');
    expect(pick({}).why).toBe('Your last count is from Oct 1. A fresh count on these few items tells us if the gap is still there.');
    expect(pick({ cause: 'portion' }).why).toMatch(/If it is, the scale is next\.$/);
    expect(pick({ cause: 'spoil' }).why).toMatch(/A prep test is running, so prep changes wait until it closes anyway\.$/);
    // The draft changes with the answer too.
    const body = (slots) => inventory.options(oak, {}, slots).find((o) => o.id === 'count').act.body;
    expect(body({ cause: 'portion' })).toContain('weigh a few salmon fillet portions against the recipe card');
    expect(body({ cause: 'spoil' })).toContain('Write down anything thrown out, and why.');
    // Checks that find out without changing the kitchen come first.
    expect(pick({ cause: 'walk' }).id).toBe('secure');
    expect(pick({ cause: 'walk', unrung: 'no' }).id).toBe('ring');
    expect(pick({ receive: 'no' }).id).toBe('receive');
    expect(pick({ cause: 'portion', cut: 'yes' }).id).toBe('yield');
    expect(pick({ waste: 'paper' }).id).toBe('waste-in');
    expect(pick({}, noCount()).id).toBe('first-count');
  });
  it('with a fresh count, different answers lead to a different pick', () => {
    const f = fresh();
    const free = fresh({ withTest: false });
    expect(pick({}, f).id).toBe('count');
    expect(pick({ cause: 'portion' }, f).id).toBe('portion');
    expect(pick({ pour: 'free' }, f).id).toBe('pour');
    expect(pick({ cadence: 'week' }, f).id).toBe('portion');
    expect(pick({ cause: 'spoil', prep: 'eye' }, free).id).toBe('prep');
    expect(pick({ cause: 'spoil', prep: 'sheet' }, free).id).toBe('pars');
    expect(pick({ prep: 'eye' }, free).id).toBe('prep');
    // "Deliveries twice a week" (typed) is the spoilage lever: a smaller order each time.
    expect(pick({ cause: 'spoil', 'cause:text': 'it goes bad, we only get deliveries twice a week' }, free)).toEqual({ id: 'pars', why: 'Deliveries come twice a week, so food waits longer. A smaller order each time means less goes bad.' });
  });
  it('a running prep test holds prep and pars: they say so, and are never the pick', () => {
    const f = fresh();
    for (const slots of [{ cause: 'spoil', prep: 'eye' }, { cause: 'spoil', prep: 'sheet' }, { prep: 'eye' }]) {
      const opts = inventory.options(f, {}, slots);
      for (const id of ['prep', 'pars']) {
        const o = opts.find((x) => x.id === id);
        if (o) expect(o.risk.why, id).toBe('A prep test is already running here; changing prep now would muddy it.');
      }
      expect(['prep', 'pars']).not.toContain(inventory.recommend(opts, slots).id);
    }
    expect(pick({ cause: 'spoil', prep: 'sheet' }, f)).toEqual({ id: 'waste-log', why: 'A prep test is running, so we count and log waste until it closes, then change prep.' });
  });
  it('a running pour test holds pours', () => {
    const wc = room('walnut');
    const p = inventory.options(wc, {}, { pour: 'free' }).find((o) => o.id === 'pour');
    expect(p.risk.why).toBe('A pour test is already running here; changing pours now would muddy it.');
    expect(pick({ pour: 'free' }, wc).id).toBe('count');
    expect(inventory.diagnose(wc).findings.find((x) => x.id === 'test:wc-pours').say).toMatch(/Changing pours now would muddy it\.$/);
  });
  it('a walk-out never names a person and the drafts are signed by the room', () => {
    const sec = inventory.options(oak, {}, { cause: 'walk' }).find((o) => o.id === 'secure');
    expect(sec.tradeoff).toMatch(/never about one person/);
    expect(sec.act.body).toContain(oak.profile.gm);
    for (const s of oak.room.staff.filter((p) => p.role !== 'Chef de cuisine')) expect(sec.act.body).not.toContain(s.name);
  });
});

describe('an inventory conversation on Oakland, start to finish, with no AI', () => {
  it('diagnoses, asks, lays out choices, drafts the note and follows up from the next count', () => {
    const c = talk();

    const t1 = c.say('Where are we losing product?');
    expect(t1.area).toBe('inventory');
    expect(t1.say).toMatch(/^On your Oct 1 count, salmon fillet ran 8\.1% over/);
    expect(t1.stake.claim).toBe('est');
    expect(t1.ask.id).toBe('cause');

    expect(c.say('why?').say).toMatch(/Each cause has its own fix/);

    const t2 = c.say({ answer: 'portion' });
    expect(t2.say).toBe('Big portions, then a scale will tell us fast.');
    expect(t2.ask.id).toBe('cut');

    const t3 = c.say('no, it comes portioned');
    expect(c.thread.slots.cut).toBe('no');
    expect(t3.say).toBe('Then trim is not it.');
    expect(t3.ask.id).toBe('pour');

    const t4 = c.say('free pour');
    expect(c.thread.slots.pour).toBe('free');
    expect(t4.stage).toBe('options');
    expect(c.thread.asked).toEqual(['cause', 'cut', 'pour']);
    expect(c.thread.asked.length).toBe(3);
    expect(t4.options.map((o) => o.id)).toEqual(['count', 'portion', 'pour', 'prep', 'waste-log']);
    expect(t4.recommend.id).toBe('count');
    expect(t4.recommend.why).toMatch(/^Your last count is from Oct 1\..*If it is, the scale is next\.$/);

    const t5 = c.say({ pick: 'portion' });
    expect(t5.stage).toBe('plan');
    expect(t5.act.kind).toBe('email');
    expect(t5.act.to).toBe('The kitchen team');
    expect(t5.act.body).toContain('salmon fillet running 8.1% over');
    expect(c.thread.chosen).toMatchObject({ id: 'portion', kind: 'portion', item: 'Salmon fillet' });

    expect(c.say('I sent it').stage).toBe('follow');
    const wait = c.say('did it work?');
    expect(wait.check.status).toBe('waiting');
    expect(wait.say).toBe('No new count yet. Salmon fillet still shows 8.1% over on the last one.');

    // The next count: about 870 lb used against 852 explained, inside the allowance.
    const after = recount('Salmon fillet', 414);
    const later = talk(after);
    later.thread = c.thread;
    const done = later.say('any news on the salmon?');
    expect(done.check.status).toBe('worked');
    expect(done.say).toBe('It worked. Salmon fillet is back inside its allowance on the new count.');
    const now = after.usage.rows.find((r) => r.item === 'Salmon fillet');
    expect(done.stake).toEqual({ value: (c.thread.chosen.dollars - now.dollars) / 4, unit: 'a week', claim: 'est' });
    expect(later.thread.stage).toBe('done');
  });

  it('a count that goes the wrong way says so', () => {
    const chosen = { kind: 'portion', item: 'Salmon fillet', pct: 0.081, used: 307, dollars: 313.95 };
    expect(inventory.followUp(recount('Salmon fillet', 110), {}, {}, chosen).check.status).toBe('worse');
  });

  it('a spot count that confirms the gap goes back to the choices', () => {
    const c = talk();
    ['Where are we losing product?', 'not sure', 'yes every time', 'no', 'the first one'].forEach((m) => c.say(m));
    expect(c.thread.chosen.kind).toBe('count');
    c.say('done');
    const later = talk(recount('Salmon fillet', 115));
    later.thread = c.thread;
    const t = later.say('did it work?');
    expect(t.stage).toBe('options');
    expect(t.check.status).toBe('worked');
    expect(t.say).toMatch(/^The new count is in\./);
  });

  it('the notebook answers what it already knows', () => {
    const notes = addNote([], 'Prep here is done by eye, without a prep sheet', { now: NOW });
    const c = talk(oak, { notes });
    c.say('Where are we losing product?');
    const t1 = c.say('It goes bad before we use it');
    expect(c.thread.slots.cause).toBe('spoil');
    expect(c.thread.slots.prep).toBe('eye');
    expect(t1.ask.id).toBe('waste');
    c.say('no');
    const t = c.say('yes, every time');
    expect(t.stage).toBe('options');
    // Prep by eye, but a prep test is running and the count is old: count first, prep after the test.
    expect(t.recommend.id).toBe('count');
    expect(t.options.find((o) => o.id === 'prep').title).toBe('Prep salmon fillet to the forecast, not by eye');
  });

  it('a waste log already in the data skips straight past what it answers', () => {
    const d = withWaste([{ item: 'Salmon fillet', qty: 6, reason: 'spoiled' }]);
    const c = talk(d);
    const t = c.say('How do we cut waste?');
    expect(t.ask.id).toBe('prep');
    const t2 = c.say('a written prep sheet');
    expect(t2.ask.id).toBe('receive');
    expect(c.say('yes every time').ask.id).toBe('pour');
    const o = c.say('not sure');
    expect(o.stage).toBe('options');
    expect(o.recommend.id).toBe('count');
    expect(o.options.map((x) => x.id)).not.toContain('waste-log');
    expect(o.options.find((x) => x.id === 'prep').title).toBe('Tie the salmon fillet prep sheet to the night’s forecast');
  });

  it('moves from supplier prices to food used when the subject changes', () => {
    const c = talk();
    c.say('How can I save money on purchasing?');
    expect(c.thread.area).toBe('purchasing');
    const t = c.say('Where are we losing product?');
    expect(t.area).toBe('inventory');
    expect(c.thread.area).toBe('inventory');
  });
});

describe('graded conversations that went wrong, now scripted', () => {
  it('spoilage while a prep test runs: never a second prep change, and the reason is the true one', () => {
    const c = talk();
    c.say('How do we stop losing product?');
    c.say({ answer: 'spoil' });
    c.say({ answer: 'sheet' });
    c.say({ answer: 'no' });
    const o = c.say({ answer: 'yes' });
    expect(o.stage).toBe('options');
    expect(['prep', 'pars']).not.toContain(o.recommend.id);
    expect(o.recommend.why).toMatch(/A prep test is running, so prep changes wait until it closes/);
    const prep = o.options.find((x) => x.id === 'prep');
    expect(prep.title).not.toMatch(/by eye/);
    expect(prep.tradeoff).toMatch(/^A prep test is already running here; changing prep now would muddy it\./);
    expect(prep.risk.why).toMatch(/prep test is already running/);
  });

  it('the waste answer changes the choices: a paper sheet is brought in, not started again', () => {
    const c = talk();
    c.say('How do we stop losing product?');
    c.say({ answer: 'unsure' });
    c.say({ answer: 'yes' });
    const paper = c.say('yes');
    expect(c.thread.slots.waste).toBe('paper');
    expect(paper.options.map((o) => o.id)).toContain('waste-in');
    expect(paper.options.map((o) => o.id)).not.toContain('waste-log');
    expect(paper.recommend.id).toBe('waste-in');
    expect(paper.options.find((o) => o.id === 'waste-in').say).toBe('Type in last week’s waste sheet and I can tell spoilage from mistakes.');
    for (const turn of c.log) expect(`${turn.say} ${turn.detail || ''}`).not.toMatch(/Nothing is written down/);
    // "No" keeps the start-a-sheet choice; "kinda" makes it an every-shift habit.
    const no = inventory.options(oak, {}, { cause: 'unsure', waste: 'no' }).map((o) => o.title);
    expect(no).toContain('Start a waste sheet on the line');
    const some = talk();
    ['How do we stop losing product?', 'idk', 'yes every time'].forEach((m) => some.say(m));
    some.say('kinda');
    expect(some.thread.slots.waste).toBe('sometimes');
    expect(inventory.options(oak, {}, some.thread.slots).map((o) => o.title)).toContain('Make the waste sheet an every-shift habit');
    expect(inventory.diagnose(oak).findings.find((f) => f.id === 'waste').say).toBe('I don’t have a waste log in your records yet, so I can’t tell spoilage from big portions.');
  });

  it('receiving: nobody checks the fish at the door, so the check at the door is the pick', () => {
    const c = talk();
    c.say('How do we stop losing product?');
    const t = c.say({ answer: 'unsure' });
    expect(t.ask.id).toBe('receive');
    expect(t.ask.text).toBe('When salmon fillet comes in, does someone weigh it against the invoice?');
    expect(c.say('no, we just sign').say).toBe('Then a short delivery looks just like product used.');
    const o = c.say('no');
    expect(o.recommend.id).toBe('receive');
    const r = o.options.find((x) => x.id === 'receive');
    expect(r.title).toBe('Weigh salmon fillet and count cases at the door for two weeks');
    expect(r.tradeoff).toMatch(/drivers may wait/);
    const plan = c.say({ pick: 'receive' });
    expect(plan.act.to).toBe('Whoever takes deliveries');
    expect(plan.act.body).toContain('weigh every salmon fillet delivery');
  });

  it('trim and staff meals are heard when typed, and each leads to its own check', () => {
    const t = talk();
    t.say('How do we stop losing product?');
    const heard = t.say('we cut sides ourselves');
    expect(t.thread.slots.cause).toBe('portion');
    expect(heard.say).toBe('You cut it yourselves, so trim is the first place to look.');
    expect(heard.ask.id).not.toBe('cut');
    t.say('free pour');
    const o = t.say('yes every time');
    expect(o.recommend.id).toBe('yield');
    expect(o.options.find((x) => x.id === 'yield').title).toBe('Run a yield test on salmon fillet');

    const s = talk();
    s.say('How do we stop losing product?');
    const staff = s.say('prob staff eating it');
    expect(s.thread.slots.cause).toBe('walk');
    expect(staff.say).toBe('Staff meals and freebies count too, so we make sure they get rung.');
    expect(staff.ask.id).toBe('receive');
    s.say('yes every time');
    const so = s.say('no');
    expect(so.recommend.id).toBe('ring');
    expect(so.recommend.why).toMatch(/comes before any lock/);

    // Tapped "Some may walk out": the kinder answer is asked first.
    const w = talk();
    w.say('How do we stop losing product?');
    expect(w.say({ answer: 'walk' }).ask.id).toBe('unrung');
  });

  it('wine is poured to a line, never jiggered; spirits keep the jigger', () => {
    const o = inventory.options(oak, {}, {}).find((x) => x.id === 'pour');
    expect(o.title).toBe('Measure pours of house red and bourbon');
    expect(o.say).toBe('A jigger for bourbon, a pour line on the glass or a measured carafe for house red, and a count of open bottles at close.');
    expect(o.tradeoff).toMatch(/Pour-line glasses cost a little/);
    expect(o.act.body).toContain('use a jigger on every pour of bourbon');
    expect(o.act.body).toContain('pour house red to the line on the glass, or from a measured carafe');
    expect(o.act.body).not.toMatch(/jigger on every pour of (house red|these)/);
    // Already measured: check the sizes instead.
    expect(inventory.options(oak, {}, { pour: 'jigger' }).find((x) => x.id === 'pour').title).toBe('Check pours of house red and bourbon against the recipe');
    expect(inventory.diagnose(oak).findings.find((f) => f.id === 'bar').detail).toMatch(/pour line for wine/);
  });

  it('pushback is heard: weighed portions drop the scale, twice-a-week deliveries and Sunday counts change the pick', () => {
    const c = talk();
    c.say('How do we stop losing product?');
    const t1 = c.say('it goes bad, we only get deliveries twice a week');
    expect(c.thread.slots.cause).toBe('spoil');
    expect(t1.say).toBe('Deliveries twice a week, noted. Less should sit between deliveries.');
    const t2 = c.say('that won’t work here because our chef weighs everything already');
    expect(t2.say).toBe('Good, so portions are not it. I will leave the scale out.');
    const t3 = c.say('we count every sunday');
    expect(t3.stage).toBe('options');
    expect(t3.say).toBe('You count every Sunday. I would add your Sunday counts.');
    expect(t3.options.map((o) => o.id)).not.toContain('portion');
    expect(t3.recommend.id).toBe('add-counts');
    expect(t3.recommend.why).toBe('You count every week, but the last count I have is from Oct 1. Add those counts and I will use them.');
    expect(t3.options.find((o) => o.id === 'prep').title).not.toMatch(/by eye/);
  });

  it('a messy owner: shrugs are not sure, and a reply it cannot place is said back, never "Got it"', () => {
    const c = talk();
    c.say('How do we stop losing product?');
    const t1 = c.say('idk');
    expect(c.thread.slots.cause).toBe('unsure');
    expect(t1.say).toBe('Not sure is fine. A few checks will tell us.');
    const t2 = c.say('the guys just make it');
    expect(t2.say).toBe('I didn’t catch which one that is, so I will take it as not sure.');
    for (const turn of c.log) expect(turn.say).not.toMatch(/^Got it/);
    // Widened words for the prep question.
    const prep = inventory.questions(fresh({ withTest: false }), {}, { cause: 'spoil' }).find((q) => q.id === 'prep');
    for (const m of ['the guys just make it', 'chef does it', 'we wing it']) expect(prep.answers.find((a) => a.id === 'eye').words.some((w) => w.test(m)), m).toBe(true);
    const cause = inventory.questions(oak, {}, {}).find((q) => q.id === 'cause');
    for (const m of ['idk', 'no clue', 'beats me']) expect(cause.answers.find((a) => a.id === 'unsure').words.some((w) => w.test(m)), m).toBe(true);
    const r = talk();
    r.say('How do we stop losing product?');
    r.say("idk, we've used sysco forever");
    expect(r.thread.area).toBe('inventory');
    expect(r.thread.slots.cause).toBe('unsure');
  });

  it('the spot count goes to the kitchen and the bar, each counted their own way', () => {
    const o = inventory.options(oak, {}, {}).find((x) => x.id === 'count');
    expect(o.act.to).toBe('The kitchen and bar leads');
    expect(o.act.body).toContain('please count salmon fillet and romaine hearts on hand at open and at close for one week, and write the numbers on the sheet by the walk-in');
    expect(o.act.body).toContain('At the bar, please count open and full bottles of house red at close each night for one week, to the tenth of a bottle.');
  });

  it('prep is not asked when the cause already fixes the advice, and each answer is heard back in its own words', () => {
    const c = talk();
    c.say('How do we stop losing product?');
    const t = c.say({ answer: 'walk' });
    expect(t.say).toBe('If it might walk out, we check it at the door and count it at close.');
    c.say({ answer: 'yes' });
    c.say({ answer: 'yes' });
    expect(c.thread.asked).toEqual(['cause', 'unrung', 'receive']);
    expect(c.thread.asked).not.toContain('prep');
    const says = c.log.map((x) => x.say);
    expect(new Set(says).size).toBe(says.length);
  });
});

describe('a room with no count', () => {
  it('says what it needs, asks what it can, and starts with a first count', () => {
    const d = noCount();
    const c = talk(d);
    const t1 = c.say('Where are we losing product?');
    expect(t1.say).toMatch(/^I have no count to set against what you sold\./);
    expect(t1.stake).toBeNull();
    expect(t1.needs).toContain('An inventory count');
    expect(t1.ask.id).toBe('waste');
    c.say({ answer: 'paper' });
    const opts = c.say('a written prep sheet');
    expect(opts.stage).toBe('options');
    expect(opts.recommend.id).toBe('first-count');
    expect(opts.options.map((o) => o.id)).toContain('waste-in');
    const plan = c.say('yes');
    expect(plan.act).toEqual({ kind: 'go', page: 'inputs' });
    c.say('I did it');
    expect(c.say('did it work?').check.status).toBe('waiting');
    // The count comes in: back to the choices, now with something to fix.
    const later = talk(oak);
    later.thread = c.thread;
    const t = later.say('did it work?');
    expect(t.stage).toBe('options');
    expect(t.say).toMatch(/^Your count is in, and 4 items run over/);
  });

  it('a blank room asks how often they count and never says a figure', () => {
    const d = blank();
    const c = talk(d);
    const t = c.say('Where are we losing product?');
    expect(t.ask.id).toBe('cadence');
    expect(c.say('every week').ask.id).toBe('waste');
    expect(c.thread.slots.cadence).toBe('week');
    expect(c.say('no').ask.id).toBe('prep');
    const o = c.say('not sure');
    expect(o.recommend.id).toBe('first-count');
    for (const turn of c.log) expect(`${turn.say} ${turn.detail || ''}`).not.toMatch(/\$\d/);
  });
});
