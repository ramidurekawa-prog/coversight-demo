// Conversations the reviewers and veteran-consultant graders ran that went
// wrong, each kept here as a script so it stays right (lib/ai/converse.js).
// Every turn is also checked like the Pass checks it: no figure dropped, short
// spoken sentences, no em-dash.
import { describe, expect, it } from 'vitest';

import { turnCorpus, validateTurn } from '../lib/ai/consult/contract.js';
import { CONSULTANTS, consultantFor } from '../lib/ai/consult/index.js';
import { THREAD_MAX, aiBrief, aiReword, answerHit, converse, matchAnswer, matchOption, openQuestion, readThread, route, talkLog, threadFacts } from '../lib/ai/converse.js';
import { sousFacts, sousNoticed } from '../lib/ai/sous.js';
import { deriveRoom } from '../lib/data/model.js';
import { compareQuote, quoteRequest, sameItemAcrossVendors, packSizes, scanFacts, unitsOf } from '../lib/data/purchasing-scan.js';
import { SEED } from '../lib/data/seed.js';

const NOW = Date.parse('2026-12-03T06:00:00Z');
const oak = deriveRoom(SEED, 'oakland');
const base = sousFacts(oak, { noticed: sousNoticed(oak) });

/** A conversation as the Pass drives it, with every consultant registered. */
function talk(ctx = {}) {
  let thread = null;
  const log = [];
  const say = (input, extra = {}) => {
    const before = thread;
    const all = { page: 'today', now: NOW, facts: base, consultants: CONSULTANTS, ...ctx, ...extra };
    const r = converse(oak, thread, input, all);
    thread = r.thread;
    const c = consultantFor(r.turn.area);
    const facts = [...base, ...(c?.facts ? c.facts(oak, all) : []), ...scanFacts(oak, { quotes: all.quotes || [] }), ...threadFacts(thread)];
    expect(r.turn.dropped, JSON.stringify(input)).toBeUndefined();
    expect(validateTurn(r.turn, turnCorpus(facts, r.turn)).filter((p) => p.problem !== 'figure'), `${JSON.stringify(input)}: ${r.turn.say}`).toEqual([]);
    expect(r.turn.say, JSON.stringify(input)).not.toMatch(/—/);
    if (thread) expect(JSON.stringify(thread).length).toBeLessThanOrEqual(THREAD_MAX);
    log.push({ input, turn: r.turn, before, after: thread });
    return r.turn;
  };
  return { say, get thread() { return thread; }, set thread(t) { thread = t; }, log };
}
const run = (script, ctx) => { const c = talk(ctx); script.forEach((m) => c.say(m)); return c; };

describe('typed answers mean what the person said', () => {
  const contract = consultantFor('purchasing').questions(oak, {}, {})[0];
  it('a "no" with the word contract or until in it is "no contract", never "locked in"', () => {
    expect(matchAnswer("We don't have a contract", contract)).toBe('free');
    expect(matchAnswer('We dont have a contract', contract)).toBe('free');
    expect(matchAnswer("no, we're free until June", contract)).toBe('free');
    expect(matchAnswer('yes, until June', contract)).toBe('locked');
    expect(matchAnswer('we signed until March', contract)).toBe('locked');
    expect(matchAnswer('no idea', contract)).toBe('unsure');
  });
  it('so no false "price deal" note reaches the notebook', () => {
    const c = run(['How can I save money on purchasing?']);
    const t = c.say("no, we're free until June");
    expect(c.thread.slots.contract).toBe('free');
    expect(t.remember || '').not.toMatch(/price deal/);
  });
  it('a pick by position answers a question too ("the second one"), and is not kept as a name', () => {
    const c = run(['How do I make more on takeout and delivery?']);
    c.say('the second one');
    expect(c.thread.slots.markup).toBe('higher');
    expect(c.thread.slots['markup:text']).toBeUndefined();
  });
  it('a shrug is read as not sure, and said so', () => {
    const c = run(['How can I save money on purchasing?']);
    const t = c.say('kinda');
    expect(c.thread.slots.contract).toBe('unsure');
    expect(t.say).toBe('OK, I will take that as not sure.');
    expect(t.remember).toBeUndefined();
  });
  it('a refusal with "what else" skips the question and writes no note', () => {
    const c = run(['How do I make more on takeout and delivery?', 'no, the same']);
    expect(c.thread.open).toBe('direct');
    const t = c.say("no I don't want to do that, what else");
    expect(c.thread.slots.direct).toBeUndefined();
    expect(t.remember).toBeUndefined();
    expect(t.say).toBe('OK, we can skip that one.');
  });
  it('each answer is heard back, never a bare "Got it."', () => {
    const c = run(['How can I save on labor?', 'both']);
    const t = c.say({ answer: 'no' });
    expect(t.say).toBe('Got it: no shifts here are promised or guaranteed.');
  });
  it('"what do you mean" gives the answers to pick from, not the reason again', () => {
    const c = run(['How can I save money on purchasing?']);
    const t = c.say('what do you mean');
    expect(t.say).toBe('Just tell me the closest one, like "Yes, locked in" or "No contract".');
    expect(t.say).not.toBe(t.detail);
    expect(t.ask.id).toBe('contract');
  });
});

describe('a question mid-question is answered and the question waits', () => {
  it('"how many covers did we do last night?" is not the answer "slow nights"', () => {
    const c = run(['Where should I start?', 'growth']);
    expect(c.thread.open).toBe('worry');
    const t = c.say('how many covers did we do last night?');
    expect(c.thread.slots.worry).toBeUndefined();
    expect(c.thread.open).toBe('worry');
    expect(t.ask.id).toBe('worry');
  });
  it('a shrug that names a supplier stays in the triage', () => {
    const c = run(['Where should I start?']);
    c.say("idk, we've used sysco forever");
    expect(c.thread.area).toBe('restaurant');
  });
  it('a records question mid-question gets the answer with the open question still on screen', () => {
    const c = run(['How do we stop losing product?', 'Not sure']);
    const t = c.say('how much did we spend on labor last week?');
    expect(c.thread.area).toBe('inventory');
    expect(t.ask?.id).toBe(c.thread.open);
  });
});

describe('changing the subject and coming back', () => {
  it('"ok back to suppliers" goes back, with what was said, at the open question', () => {
    const c = run(['How can I save money on purchasing?', 'no contract', 'wait, who is heading into overtime this week?']);
    expect(c.thread.area).toBe('labor');
    expect(Object.keys(c.thread.parked)).toEqual(['purchasing']);
    const t = c.say('ok back to suppliers');
    expect(t.area).toBe('purchasing');
    expect(t.say).toBe('Back to supplier prices. You told me: we have no price contract with Bay Fish Co.');
    expect(t.ask.id).toBe('keep');
    expect(c.thread.slots).toEqual({ contract: 'free' });
    // The labor thread is the one paused now; nothing typed was filed as a labor answer.
    expect(c.thread.parked.labor.slots).toEqual({});
  });
  it('labor answers survive a detour to purchasing, and coming back does not ask them again', () => {
    const c = run(['How can I save on labor?', 'both', { answer: 'no' }, 'what about my food costs from sysco?']);
    const t = c.say('back to labor');
    expect(t.say).toMatch(/^Back to labor\. You told me: both; no shifts here are promised/);
    expect(t.ask.id).toBe('floor');
  });
  it('"ok back to delivery" is never an answer to the other area’s question', () => {
    const c = run(['How do I make more on takeout and delivery?', 'no, the same', 'wait, who is heading into overtime this week?']);
    c.say('ok back to delivery');
    expect(c.thread.area).toBe('channels');
    expect(c.thread.slots.markup).toBe('same');
    expect(c.thread.parked.labor.slots.aim).toBeUndefined();
  });
  it('"where were we?" picks up the area paused last', () => {
    const c = run(['Should I raise any menu prices?', 'how are we doing on labor this week?']);
    c.say('where were we?');
    expect(c.thread.area).toBe('menu');
  });
  it('the paused areas read back cleanly and stay inside the size limit', () => {
    const c = run(['How can I save money on purchasing?', 'no contract', 'who is heading into overtime?', 'how do I turn tables faster', 'should I raise prices', 'the apps are killing me']);
    const back = readThread(JSON.parse(JSON.stringify(c.thread)));
    expect(back).toEqual(c.thread);
    expect(Object.keys(back.parked).length).toBeLessThanOrEqual(3);
  });
  it('a leading "ok" does not pin a clear change of subject', () => {
    const purchasing = consultantFor('purchasing');
    const c = run(['How can I save money on purchasing?']);
    expect(route('ok, who is heading into overtime this week?', CONSULTANTS, c.thread, purchasing.questions(oak, {}, {})[0])).toMatchObject({ area: 'labor', switched: true });
    expect(route('yes', CONSULTANTS, c.thread, purchasing.questions(oak, {}, {})[0])).toMatchObject({ area: 'purchasing', switched: false });
  });
});

describe('the choices: pushback, questions and picks', () => {
  const KITCHEN = ['How do I speed up the kitchen?', 'one', 'no', 'full'];
  it('"yeah but ... that won’t work here" is pushback, not a yes: the choice is set aside and the next one offered', () => {
    const c = run(KITCHEN);
    const rec = c.log.at(-1).turn.recommend.id;
    const t = c.say('yeah but the saute guy is already buried, that wont work here');
    expect(c.thread.stage).toBe('options');
    expect(c.thread.chosen).toBeNull();
    expect(t.options.map((o) => o.id)).not.toContain(rec);
    expect(t.say).toMatch(/^Fair, I set that one aside\. Then I would /);
    expect(t.suggestNote).toMatch(/^Not for us: /);
    expect(c.thread.told.some((x) => x.id === `aside:${rec}`)).toBe(true);
    expect(talkLog(c.log.at(-1).before, c.thread, t).tap).toBeNull();
  });
  it('"a second cook" is never "the second option"; a question about it is answered, not planned', () => {
    expect(matchOption('sure but how much will a second cook cost me', [{ id: 'a', title: 'Move it' }, { id: 'b', title: 'Prep ahead' }], 'a')).toBeNull();
    const c = run(KITCHEN);
    const t = c.say('sure but how much will a second cook cost me');
    expect(c.thread.stage).toBe('options');
    expect(c.thread.area).toBe('kitchen');
    expect(t.act).toBeUndefined();
  });
  it('a bare number picks by position', () => {
    const c = run(KITCHEN);
    const shown = c.log.at(-1).turn.options;
    c.say('3');
    expect(c.thread.chosen.id).toBe(shown[2].id);
  });
  it('"none of those, we tried that" asks which, then sets it aside', () => {
    const c = run(KITCHEN);
    const t = c.say('none of those, we tried that');
    expect(t.ask.id).toBe('_tried');
    const tried = t.ask.answers[0].id;
    const t2 = c.say({ answer: tried });
    expect(t2.options.map((o) => o.id)).not.toContain(tried);
    expect(c.thread.aside).toContain(tried);
  });
  it('"which one makes me the most money?" is answered from the choices’ own figures, and "yes" takes that one', () => {
    const c = run(['Should I raise any menu prices?', 'fine', 'printed', 'yes']);
    const opts = c.log.at(-1).turn.options;
    const top = [...opts].filter((o) => o.stake).sort((a, b) => b.stake.value - a.stake.value)[0];
    const t = c.say('which one makes me the most money?');
    expect(t.say).toMatch(/is worth the most, about \$[\d,]+ a week, (modeled|estimated|from your records)\./);
    expect(t.recommend.id).toBe(top.id);
    c.say('yes');
    expect(c.thread.chosen.id).toBe(top.id);
  });
  it('vague replies never get the same sentence twice in a row', () => {
    const c = run(KITCHEN);
    const a = c.say('maybe');
    const b = c.say('eh');
    expect(a.say).not.toBe(b.say);
  });
  it('"pause uber eats" does not pick the email about Uber Eats’s plan', () => {
    const c = run(['How do I make more on takeout and delivery?', 'no, the same', 'yes', 'whoever is free']);
    c.say('pause uber eats');
    expect(c.thread.stage).toBe('options');
  });
  it('"what should I do?" mid-questions goes straight to the pick, in the same area', () => {
    const c = run(['I think my bartender is stealing', { answer: 'anyone' }]);
    const t = c.say('what should I do?');
    expect(c.thread.area).toBe('controls');
    expect(t.stage).toBe('options');
    expect(t.recommend).toBeTruthy();
  });
  it('another restaurant’s prices are never guessed, and the choices stay', () => {
    const c = run(['Should I raise any menu prices?', 'fine', 'printed', 'yes']);
    const t = c.say('what do other restaurants charge for a ribeye?');
    expect(t.say).toBe('I only read your own records, so I will not guess what other places charge.');
    expect(t.options.length).toBeGreaterThan(0);
    expect(c.thread.area).toBe('menu');
  });
});

describe('the plan: only a plain "done" is done', () => {
  const PLAN = ['How can I save money on purchasing?', 'not sure', 'keep them', 'no', 'the first one'];
  it('"not done yet", "I haven’t sent it" keep the plan open and log nothing', () => {
    for (const m of ['not done yet, will send tomorrow', "I haven't sent it", "I'm not done yet"]) {
      const c = run(PLAN);
      const before = c.thread;
      const t = c.say(m);
      expect(c.thread.stage, m).toBe('plan');
      expect(c.thread.chosen.doneAt, m).toBeUndefined();
      expect(talkLog(before, c.thread, t).tap, m).toBeNull();
    }
  });
  it('"I sent it" is done, and logs approved for an email', () => {
    const c = run(PLAN);
    const before = c.thread;
    const t = c.say('I sent it');
    expect(c.thread.stage).toBe('follow');
    expect(talkLog(before, c.thread, t).tap).toBe('approved');
  });
  it('an approval sheet is approved from the sheet only, never from words in the conversation', () => {
    const c = run(['How can I save money on comps and voids?', { answer: 'anyone' }, 'no, only word of mouth', 'the first one']);
    expect(c.thread.chosen.actKind).toBe('approve');
    const before = c.thread;
    const t = c.say('I did it');
    expect(c.thread.stage).toBe('follow');
    expect(talkLog(before, c.thread, t).tap).toBeNull();
  });
  it('the model is never offered the plan’s "I did it" to read', () => {
    const c = run(PLAN);
    expect(openQuestion(oak, c.thread, { facts: base })).toBeNull();
  });
  it('pushback at the plan goes back to the choices without it; "the second one" plans that one', () => {
    const c = run(PLAN);
    const first = c.thread.chosen.id;
    const t = c.say("that won't work, they never give credits");
    expect(c.thread.stage).toBe('options');
    expect(t.options.map((o) => o.id)).not.toContain(first);
    const d = run(PLAN);
    d.say('the second one');
    expect(d.thread.stage).toBe('plan');
    expect(d.thread.chosen.id).not.toBe(first);
  });
  it('the same "ready when you are" is never said twice in a row', () => {
    const c = run(PLAN);
    const a = c.say('hmm ok');
    const b = c.say('hmm ok');
    expect(a.say).not.toBe(b.say);
  });
});

describe('the follow-up', () => {
  const DONE = ['How can I save money on purchasing?', 'not sure', 'keep them', 'no', 'the first one', 'I sent it'];
  it('checking twice with nothing new says so, never the same lines and never "check now?" again', () => {
    const c = run(DONE);
    const a = c.say('did it work?');
    const b = c.say('did it work?');
    expect(a.check.status).toBe('waiting');
    expect(b.say).not.toBe(a.say);
    expect(b.say).toMatch(/^Still nothing new since I last looked\./);
    expect(a.ask).toBeUndefined();
    expect(b.ask).toBeUndefined();
  });
  it('"later" is not about a delivery outside purchasing', () => {
    const c = run(['How do I speed up the kitchen?', 'one', 'no', 'full', 'the first one', 'I did it']);
    const t = c.say({ answer: 'later' });
    expect(t.say).not.toMatch(/delivery/);
  });
  it('"why?" after the choice is about the choice', () => {
    const c = run([...DONE, 'did it work?']);
    const t = c.say('why?');
    expect(t.say).toMatch(/^We chose to /);
  });
});

describe('picking a conversation back up', () => {
  it('re-shows the step it is on with everything saved, quotes included, and moves nothing', () => {
    const quotes = [{ vendor: 'Pacific Seafood', rows: [{ item: 'Salmon fillet', unit: 'lb', price: 12.2 }] }];
    const c = run(['How can I save money on purchasing?', 'no contract', { answer: 'keep' }, 'no'], { quotes });
    const shown = c.log.at(-1).turn;
    expect(shown.recommend.id).toBe('match');
    c.say({ pick: 'match' });
    const saved = JSON.parse(JSON.stringify(c.thread));
    const r = converse(oak, saved, { resume: true }, { page: 'purchasing', now: NOW, facts: base, quotes });
    expect(r.thread).toEqual(readThread(saved));
    expect(r.turn.stage).toBe('plan');
    expect(r.turn.act.kind).toBe('email');
  });
});

describe('the AI re-wording', () => {
  it('may not bring a name from a pasted quote that the turn itself does not say, and must keep the pick', () => {
    const quotes = [{ vendor: 'Pacific Seafood', rows: [{ item: 'Salmon fillet', unit: 'lb', price: 12.2 }] }];
    const c = run(['How can I save money on purchasing?'], { quotes });
    const turn = c.log[0].turn;
    const brief = aiBrief(c.thread, turn, [...base, ...scanFacts(oak, { quotes })]);
    // The quote is in the records the model reads, but not in what it may add: the built-in say does not name it.
    expect(brief.records).toContain('Pacific Seafood');
    if (!`${turn.say} ${turn.detail}`.includes('Pacific Seafood')) expect(aiReword(turn, { say: 'Call Pacific Seafood today.', detail: '', ask: '' }, brief).say).toBe(turn.say);
    const opts = run(['How can I save money on purchasing?', 'not sure', 'keep them', 'no']);
    const ot = opts.log.at(-1).turn;
    const ob = aiBrief(opts.thread, ot, [...base, ...scanFacts(oak)]);
    expect(aiReword(ot, { say: 'Here are your choices. I would wait and see.', detail: '', ask: '' }, ob).say).toBe(ot.say);
  });
});

describe('the scan never guesses', () => {
  it('a quote line with no unit is compared only when its price is close to yours', () => {
    const far = compareQuote(oak, [{ item: 'Salmon fillet', price: 1.5 }]);
    expect(far.lines).toEqual([]);
    expect(far.unmatched).toEqual([{ item: 'Salmon fillet', reason: 'no-unit' }]);
    const near = compareQuote(oak, [{ item: 'Salmon fillet', price: 12.9 }]);
    expect(near.lines[0]).toMatchObject({ unitAssumed: true, claim: 'est' });
  });
  it('a saving worked out from two invoice prices or two pack sizes is estimated, not observed', () => {
    for (const s of sameItemAcrossVendors(oak)) expect(s.claim).toBe('est');
    for (const p of packSizes(oak)) expect(p.claim).toBe('est');
    for (const f of scanFacts(oak).filter((x) => /^scan:(same|pack):/.test(x.id))) expect(f.claim).toBe('est');
  });
  it('the quote request asks for the same spec and counts in words a supplier reads', () => {
    expect(unitsOf(24, 'case')).toBe('24 cases');
    expect(unitsOf(1, 'case')).toBe('1 case');
    expect(unitsOf(388, 'lb')).toBe('388 lb');
    expect(unitsOf(5, 'box')).toBe('5 boxes');
    const q = quoteRequest(oak, ['Romaine hearts'], 'Green Valley');
    expect(q.body).toMatch(/Please quote the same spec we buy now \(size, cut, origin, fresh or frozen\)/);
    expect(q.body).not.toMatch(/\d+ case every/);
  });
  it('answerHit tells how much of a reply the answer covers', () => {
    const q = consultantFor('purchasing').questions(oak, {}, {})[0];
    expect(answerHit('No contract', q)).toEqual({ id: 'free', cover: 1 });
    expect(answerHit('we have no idea what the deal is but it might be fine', q).cover).toBeLessThan(0.5);
  });
});
