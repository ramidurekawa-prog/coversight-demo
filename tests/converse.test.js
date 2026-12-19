import { describe, expect, it } from 'vitest';

import { turnCorpus, validateTurn } from '../lib/ai/consult/contract.js';
import { purchasing } from '../lib/ai/consult/purchasing.js';
import { THREAD_MAX, aiBrief, aiReword, converse, matchAnswer, newThread, promoteNote, readThread, route, threadFacts } from '../lib/ai/converse.js';
import { addNote } from '../lib/ai/learn.js';
import { vendorDraft } from '../lib/ai/moves.js';
import { numbersOk, roomNames, sousFacts, sousNoticed } from '../lib/ai/sous.js';
import { applyInputs } from '../lib/data/apply.js';
import { deriveRoom } from '../lib/data/model.js';
import { scanFacts } from '../lib/data/purchasing-scan.js';
import { SEED } from '../lib/data/seed.js';

const NOW = Date.parse('2026-12-03T06:00:00Z');
const oak = deriveRoom(SEED, 'oakland');
const facts = sousFacts(oak, { noticed: sousNoticed(oak) });

/** A conversation driven like the Pass drives it: each reply checked as it comes. */
function talk(d = oak, ctx = {}) {
  let thread = null;
  const log = [];
  const say = (input, extra = {}) => {
    const f = ctx.facts || sousFacts(d, { noticed: sousNoticed(d), notes: ctx.notes });
    const r = converse(d, thread, input, { page: 'purchasing', now: NOW, facts: f, ...ctx, ...extra });
    thread = r.thread;
    const all = [...f, ...scanFacts(d, { quotes: extra.quotes || ctx.quotes || [] }), ...threadFacts(thread)];
    // Every turn is fit to show: figures in the facts or a stake, short spoken sentences, no em-dashes.
    expect(validateTurn(r.turn, turnCorpus(all, r.turn)), JSON.stringify(input)).toEqual([]);
    expect(r.turn.dropped, JSON.stringify(input)).toBeUndefined();
    if (thread) expect(JSON.stringify(thread).length).toBeLessThanOrEqual(THREAD_MAX);
    log.push(r.turn);
    return r.turn;
  };
  return { say, get thread() { return thread; }, set thread(t) { thread = t; }, log };
}

describe('a purchasing conversation, start to finish, with no AI', () => {
  it('diagnoses, asks, lays out choices, drafts the email and follows up', () => {
    const c = talk();

    // 1. Diagnose from the room's own invoices, then the first question.
    const t1 = c.say('How can I save money on purchasing?');
    expect(t1.area).toBe('purchasing');
    expect(t1.say).toMatch(/^Salmon fillet from Bay Fish Co\. went up 20%\./);
    expect(t1.stake.claim).toBe('obs');
    expect(t1.ask.id).toBe('contract');
    expect(t1.ask.answers.map((a) => a.label)).toEqual(['Yes, locked in', 'No contract', 'Their cost plus a markup', 'Not sure']);
    expect(c.thread.stage).toBe('ask');

    // "Why?" explains the question without losing it.
    const why = c.say('why?');
    expect(why.say).toMatch(/contract decides what we can ask for/);
    expect(why.ask.id).toBe('contract');

    // 2. Tap an answer; the next question comes.
    const t2 = c.say({ answer: 'free' });
    expect(t2.ask.id).toBe('keep');
    expect(t2.remember).toBe('We have no price contract with Bay Fish Co.');

    // Typing instead of tapping works.
    const t3 = c.say('they are good, I want to keep them');
    expect(c.thread.slots.keep).toBe('keep');
    expect(t3.ask.id).toBe('second');

    // 3. The last question; a name typed with the answer is kept. Then the choices.
    const t4 = c.say('yes, Pacific Seafood');
    expect(c.thread.slots.second).toBe('yes');
    expect(c.thread.slots['second:text']).toBe('Pacific Seafood');
    expect(c.thread.asked).toHaveLength(3);
    expect(t4.stage).toBe('options');
    expect(t4.options.map((o) => o.id)).toEqual(['ask-back', 'hold', 'ask-other', 'quotes']);
    expect(t4.recommend.id).toBe('ask-back');
    expect(t4.say).toBe('Here are your choices. I would ask Bay Fish Co. why salmon fillet went up 20%.');
    for (const o of t4.options) expect(o.tradeoff).toBeTruthy();

    // 4. Pick one by typing; the plan is the draft, ready to send, never sent.
    const t5 = c.say('yes, do that');
    expect(t5.stage).toBe('plan');
    expect(t5.act).toEqual({ kind: 'email', ...vendorDraft(oak.inv.invoices[0], oak) });
    expect(t5.say).toMatch(/ready for you to send/);
    expect(t5.detail).toMatch(/How we will know: The next Bay Fish Co\. invoice shows the salmon fillet price\./);
    expect(c.thread.chosen).toMatchObject({ id: 'ask-back', item: 'Salmon fillet', price: 13.65 });

    // 5. Sent. Later, nothing has moved yet.
    expect(c.say('I sent it').stage).toBe('follow');
    const wait = c.say('did it work?');
    expect(wait.check.status).toBe('waiting');
    expect(wait.say).toMatch(/still \$13\.65 a lb/);
    expect(wait.act.kind).toBe('email');

    // 6. The next invoice comes in lower: it worked, said from the invoice.
    const after = deriveRoom(applyInputs(SEED, { oakland: { invoices: { rows: [{ item: 'Salmon fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 12.1, qty: 388 }] } } }), 'oakland');
    const later = talk(after);
    later.thread = c.thread;
    const done = later.say('any news on the salmon?');
    expect(done.check.status).toBe('worked');
    expect(done.say).toBe('It worked. Salmon fillet is $12.10 a lb on the new invoice, down from $13.65.');
    expect(done.stake).toEqual({ value: ((13.65 - 12.1) * 388) / 4, unit: 'a week', claim: 'obs' });
    expect(later.thread.stage).toBe('done');
  });

  it('every figure said in the whole conversation is in the facts or a stake', () => {
    const c = talk();
    ['How can I save money on purchasing?', 'not sure', 'only if the price is right', 'no', 'the first one'].forEach((m) => c.say(m));
    const all = [...facts, ...scanFacts(oak), ...threadFacts(c.thread)];
    for (const t of c.log) {
      const corpus = turnCorpus(all, t);
      for (const text of [t.say, t.detail, t.ask?.text, ...(t.options || []).flatMap((o) => [o.title, o.say, o.tradeoff])]) {
        if (text) expect(numbersOk(text, corpus), text).toBe(true);
      }
    }
  });
});

describe('the conversation keeps up with the person', () => {
  it('a locked contract is remembered as a note and changes the advice', () => {
    const c = talk();
    c.say('Can you scan for better supplier options?');
    const t = c.say('yes, until June');
    expect(c.thread.slots.contract).toBe('locked');
    expect(t.remember).toBe('We have a price deal with Bay Fish Co.: until June');
    expect(promoteNote(c.thread, 'contract')).toBe('We have a price deal with Bay Fish Co.: until June');
    // Locked in: the relationship question is skipped.
    expect(t.ask.id).toBe('second');
    expect(threadFacts(c.thread)[0]).toMatchObject({ id: 'told:contract', label: 'You told me' });
  });

  it('what the notebook already says is not asked again', () => {
    const notes = addNote([], 'We have a price deal with Bay Fish Co.: until June', { now: NOW });
    const c = talk(oak, { notes });
    const t = c.say('How can I save money on purchasing?');
    expect(c.thread.slots.contract).toBe('locked');
    expect(t.ask.id).toBe('second');
  });

  it('"what else?" gives the next finding and keeps the question open', () => {
    const c = talk();
    c.say('How can I save money on purchasing?');
    const t = c.say('what else?');
    expect(t.say).toMatch(/gets \d+% of your spend/);
    expect(t.ask.id).toBe('contract');
  });

  it('a question mid-thread is answered and the open question waits', () => {
    const c = talk();
    c.say('How can I save money on purchasing?');
    const t = c.say('How did last week go?');
    expect(t.area).toBe('general');
    expect(t.say).toMatch(/^You kept \$/);
    expect(c.thread.area).toBe('purchasing');
    expect(c.thread.open).toBe('contract');
  });

  it('a clear change of subject moves to that area’s consultant', () => {
    const labor = { ...purchasing, area: 'labor', page: 'labour', name: 'labor', topics: ['labor'], matches: (m) => (/overtime|schedul/i.test(m) ? 1 : 0) };
    const c = talk(oak, { consultants: [purchasing, labor] });
    c.say('How can I save money on purchasing?');
    const first = c.thread.id;
    expect(route('Who is heading into overtime?', [purchasing, labor], c.thread)).toMatchObject({ area: 'labor', switched: true });
    expect(route('yes', [purchasing, labor], c.thread)).toMatchObject({ area: 'purchasing', switched: false });
    c.thread = { ...c.thread, id: first };
    const t = c.say('Who is heading into overtime?');
    expect(t.area).toBe('labor');
    expect(c.thread.area).toBe('labor');
  });

  it('"remember that ..." still goes to the notebook, and "start over" resets', () => {
    const c = talk();
    c.say('How can I save money on purchasing?');
    const n = c.say('remember that our fish rep is Lena');
    expect(n.note).toBe('Our fish rep is Lena');
    expect(c.thread.open).toBe('contract');
    const r = c.say('start over');
    expect(c.thread).toBeNull();
    expect(r.suggest).toContain('How can I save money on supplier prices?');
  });

  it('anything else falls back to the single answer, so nothing regresses', () => {
    const c = talk();
    const t = c.say('Will it rain on Saturday?');
    expect(t.area).toBe('general');
    expect(t.answer.grounded).toBe(false);
    expect(t.say).toMatch(/I don't have that in Oakland's records yet/);
    expect(c.thread).toBeNull();
  });

  it('a quote the person added changes the choices and the pick', () => {
    const quotes = [{ vendor: 'Pacific Seafood', rows: [{ item: 'Salmon fillet', unit: 'lb', price: 12.2 }] }];
    const c = talk(oak, { quotes });
    const t1 = c.say('How can I save money on purchasing?');
    // The rises still lead (bigger, and observed); the quote is the next finding, as an estimate.
    expect(t1.stake.claim).toBe('obs');
    expect(t1.detail).toMatch(/Pacific Seafood's quote is cheaper on salmon fillet/);
    expect(t1.ask.id).toBe('contract');
    c.say('no contract');
    // A second supplier is already in the data, so that question is skipped.
    expect(c.say({ answer: 'keep' }).ask.id).toBe('pack');
    const t3 = c.say('no');
    expect(c.thread.asked).toEqual(['contract', 'keep', 'pack']);
    expect(t3.stage).toBe('options');
    expect(t3.recommend.id).toBe('match');
    expect(t3.options.find((o) => o.id === 'match').stake.claim).toBe('est');
  });
});

describe('the thread', () => {
  it('stays under THREAD_MAX however long the conversation runs', () => {
    const c = talk();
    c.say('How can I save money on purchasing?');
    for (let i = 0; i < 40; i++) c.say(i % 2 ? 'what else?' : 'why?');
    expect(JSON.stringify(c.thread).length).toBeLessThanOrEqual(THREAD_MAX);
    expect(c.thread.turns.length).toBeLessThanOrEqual(12);
  });
  it('reads back cleanly from storage and refuses junk', () => {
    const c = talk();
    c.say('How can I save money on purchasing?');
    expect(readThread(JSON.parse(JSON.stringify(c.thread)))).toEqual(c.thread);
    expect(readThread({ v: 99 })).toBeNull();
    expect(readThread(null)).toBeNull();
    expect(newThread('purchasing', NOW).stage).toBe('diagnose');
  });
  it('typed answers match the quick answers, longest meaning first', () => {
    const q = purchasing.questions(oak, {}, {})[0];
    expect(matchAnswer('no idea', q)).toBe('unsure');
    expect(matchAnswer('nope', q)).toBe('free');
    expect(matchAnswer('Yes, locked in', q)).toBe('locked');
    expect(matchAnswer('we signed until March', q)).toBe('locked');
    expect(matchAnswer('purple', q)).toBeNull();
  });
});

describe('the AI may only re-word a turn', () => {
  const c = talk();
  const turn = c.say('How can I save money on purchasing?');
  const brief = aiBrief(c.thread, turn, [...facts, ...scanFacts(oak)]);
  it('hands over records and structure, with no figure typed into the rules', () => {
    expect(brief.records).toContain('[scan:creep]');
    expect(brief.turn.ask.answers).toEqual(['Yes, locked in', 'No contract', 'Their cost plus a markup', 'Not sure']);
    expect(brief.rules.join(' ')).not.toMatch(/\d/);
  });
  it('keeps a re-wording only when its figures are in the records', () => {
    const ok = aiReword(turn, { say: 'Bay Fish Co. put salmon up 20%. All told that is about $1,279 a week.', detail: '' }, brief);
    expect(ok.say).toMatch(/^Bay Fish Co\. put salmon up/);
    expect(ok.engine).toBe('ai');
    const bad = aiReword(turn, { say: 'You are losing $5,044 a week on salmon.', detail: 'Trust me, 37% of it.' }, brief);
    expect(bad.say).toBe(turn.say);
    expect(bad.detail).toBe(turn.detail);
    expect(bad.engine).toBeUndefined();
  });
  it('throws away a figure said of the wrong dish, item, supplier or person, even when its record was cited (pairsOk)', () => {
    const names = roomNames(oak);
    const named = { ...brief, names };
    const has = (t, n) => t.toLowerCase().includes(n.toLowerCase());
    // A record about one name only, with a dollar figure, and another name no record with that figure mentions.
    const pick = brief.sources.map((f) => ({ f, own: names.filter((n) => has(f.text, n)), fig: (f.text.match(/\$[\d,]+(?:\.\d+)?/) || [])[0] }))
      .find((x) => x.own.length === 1 && x.fig);
    expect(pick).toBeTruthy();
    const other = names.find((n) => !brief.sources.some((f) => has(f.text, n) && f.text.includes(pick.fig)) && !has(brief.built, n) && /^[A-Z]/.test(n));
    expect(other).toBeTruthy();
    const wrong = `${other} costs ${pick.fig}.`;
    // Without names the figure passes (it is in the cited record); with them it is said of the wrong one and the built-in words stand.
    expect(aiReword(turn, { say: wrong, detail: '', ask: '', used: [pick.f.id] }, brief).engine).toBe('ai');
    expect(aiReword(turn, { say: wrong, detail: '', ask: '', used: [pick.f.id] }, named).say).toBe(turn.say);
    // Said of the name its record is about, it is kept.
    const right = `${pick.own[0]} costs ${pick.fig}.`;
    expect(aiReword(turn, { say: right, detail: '', ask: '', used: [pick.f.id] }, named)).toMatchObject({ say: right, engine: 'ai' });
    // The built-in turn's own words still pass with names on.
    expect(aiReword(turn, { say: 'Bay Fish Co. put salmon up 20%. All told that is about $1,279 a week.', detail: '', ask: '' }, named).engine).toBe('ai');
  });
  it('keeps a figure from a record only when the re-wording cited that record (B8.2)', () => {
    // $28,524 is what Hollis Meats got (record scan:share); $21,454 is what Bay Fish Co. got (the same record). Neither is in the turn's own words.
    for (const n of ['28,524', '21,454']) expect(`${turn.say} ${turn.detail} ${turn.ask?.text}`).not.toContain(n);
    const wrong = 'Bay Fish Co. got $28,524 of what you spent.';
    for (const used of [undefined, [], ['scan:creep'], ['nope'], 'scan:share']) expect(aiReword(turn, { say: wrong, detail: '', ask: '', used }, brief).say, JSON.stringify(used)).toBe(turn.say);
    const right = 'Salmon from Bay Fish Co. went up 20%. They got $21,454 of what you spent in the last 28 days.';
    expect(aiReword(turn, { say: right, detail: '', ask: '' }, brief).say).toBe(turn.say);
    expect(aiReword(turn, { say: right, detail: '', ask: '', used: ['scan:share'] }, brief)).toMatchObject({ say: right, engine: 'ai' });
    // The same kind of figure: the record's $21,454 is not a percentage.
    expect(aiReword(turn, { say: 'Salmon went up 20%. That is 21,454% of it.', detail: '', ask: '', used: ['scan:share'] }, brief).say).toBe(turn.say);
    // The turn's own figures and its stake need no citation: they are the built-in words being re-worded.
    expect(aiReword(turn, { say: 'Bay Fish Co. put salmon up 20%. All told that is about $1,279 a week.', detail: '', ask: '' }, brief).engine).toBe('ai');
    // What the person typed or pasted is never a source, cited or not.
    const told = aiBrief({ ...c.thread, slots: { ...(c.thread.slots || {}) } }, turn, [...facts, ...scanFacts(oak), { id: 'told:x', topic: 'notes', label: 'You told me', text: 'Pacific Seafood quoted $9.99 a lb.' }]);
    expect(aiReword(turn, { say: 'Salmon went up 20%. A quote came in at $9.99 a lb.', detail: '', ask: '', used: ['told:x'] }, told).say).toBe(turn.say);
    // The reply's shape carries the ids, and the rules ask for them without a digit.
    expect(brief.schema.required).toContain('used');
    expect(brief.rules.join(' ')).toMatch(/id of the record/);
    expect(brief.rules.join(' ')).not.toMatch(/\d/);
  });
});

describe('handoff: a triage option hands the person to an area’s consultant', () => {
  const triage = {
    ...purchasing, area: 'triage', page: 'today', name: 'everything', topics: ['plan'],
    matches: (m) => (/where do i start/i.test(m) ? 1 : 0), facts: () => [],
    diagnose: () => ({ findings: [{ id: 'x', title: 'Supplier prices', say: 'Start with your suppliers.', cites: ['purchasing'] }], lead: null, clear: false, needs: [] }),
    questions: () => [],
    options: () => [{ id: 'go-buy', title: 'Start with supplier prices', say: 'Your suppliers first.', tradeoff: 'It takes an email.', effort: 'a few minutes', risk: { level: 'low', why: 'Asking costs nothing.' }, act: { kind: 'go', page: 'purchasing' }, handoff: { area: 'purchasing' }, proves: 'The next invoices.', testable: true }],
    recommend: (o) => ({ id: o[0].id, why: 'It is the place to start.' }),
  };
  it('picking it starts that consultant in the same thread, keeping the log and where it came from', () => {
    const c = talk(oak, { consultants: [purchasing, triage] });
    expect(c.say('Where do I start?').stage).toBe('options');
    const t = c.say('your pick');
    expect(t.handoff).toEqual({ from: 'triage', area: 'purchasing', name: 'supplier prices', option: 'go-buy' });
    expect(t.area).toBe('purchasing');
    expect(t.ask.id).toBe('contract');
    expect(c.thread).toMatchObject({ area: 'purchasing', from: 'triage', stage: 'ask', open: 'contract' });
    expect(c.thread.turns.filter((x) => x.by === 'you').map((x) => x.text)).toEqual(['Where do I start?', 'your pick']);
    expect(readThread(JSON.parse(JSON.stringify(c.thread)))).toEqual(c.thread);
  });
  it('with no consultant for that area, it is planned like any option: the screen', () => {
    const c = talk(oak, { consultants: [triage] });
    c.say('Where do I start?');
    const t = c.say('your pick');
    expect(t.handoff).toBeUndefined();
    expect(t.stage).toBe('plan');
    expect(t.act).toEqual({ kind: 'go', page: 'purchasing' });
  });
  it('the questions asked before a handoff count toward the cap in any area, not just supplier prices', () => {
    const q = (id) => ({ id, ask: `Question ${id}?`, why: 'It changes the pick.', answers: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] });
    const asker = { ...triage, questions: (_d, _f, slots) => ['goal', 'worry'].filter((id) => !(id in slots)).map(q), options: () => [{ ...triage.options()[0], handoff: { area: 'menuish' } }] };
    // A consultant that does not count earlier questions itself, with three of its own (one shares an id with the triage).
    const target = { ...purchasing, area: 'menuish', page: 'menu', name: 'the menu', questions: (_d, _f, slots) => ['goal', 'price', 'portion'].filter((id) => !(id in slots)).map(q) };
    const c = talk(oak, { consultants: [target, asker] });
    expect(c.say('Where do I start?').ask.id).toBe('goal');
    expect(c.say({ answer: 'yes' }).ask.id).toBe('worry');
    expect(c.say({ answer: 'no' }).stage).toBe('options');
    const t = c.say('your pick');
    expect(t.handoff).toMatchObject({ from: 'triage', area: 'menuish' });
    // Two asked already: one more, then the choices.
    expect(t.ask.id).toBe('goal');
    expect(c.thread.asked).toEqual(['triage:goal', 'triage:worry', 'goal']);
    expect(c.say({ answer: 'yes' }).ask).toBeUndefined();
    expect(c.thread.stage).toBe('options');
    expect(readThread(JSON.parse(JSON.stringify(c.thread)))).toEqual(c.thread);
  });
  it('the validator refuses a handoff with no area', () => {
    expect(validateTurn({ say: 'Hi.', stage: 'ask', handoff: {} }, '')).toContainEqual({ field: 'handoff', problem: 'no-area' });
    expect(validateTurn({ say: 'Hi.', stage: 'ask', handoff: { area: 'purchasing' } }, '')).toEqual([]);
  });
});

describe('the engine, wired into the rest of Sous', () => {
  it('reads "the second one" as the second choice, and "the one you said" as the pick', async () => {
    const { matchOption } = await import('../lib/ai/converse.js');
    const opts = [{ id: 'a', title: 'Ask for the old price' }, { id: 'b', title: 'Ask for a price hold' }, { id: 'c', title: 'Get a second price' }];
    expect(matchOption('the second one', opts, 'a')).toBe('b');
    expect(matchOption('the first one', opts, 'c')).toBe('a');
    expect(matchOption('one', opts, 'c')).toBe('a');
    expect(matchOption('the one you said', opts, 'c')).toBe('c');
  });

  it('"Did it work?" at the plan reads the data and does not count as sent', () => {
    const c = talk();
    ['How can I save money on purchasing?', 'not sure', 'keep them', 'no', 'the first one'].forEach((m) => c.say(m));
    expect(c.thread.stage).toBe('plan');
    const t = c.say('Did it work?');
    expect(t.check.status).toBe('waiting');
    expect(c.thread.chosen.doneAt).toBeUndefined();
  });

  it('never leads a role that cannot approve to an approval sheet', async () => {
    const { actForRole } = await import('../lib/ai/converse.js');
    const act = { kind: 'approve', id: 'price:ribeye:45' };
    expect(actForRole(act, 'owner', 'menu')).toBe(act);
    expect(actForRole(act, 'gm', 'menu')).toBe(act);
    expect(actForRole(act, 'floor', 'menu')).toEqual({ kind: 'go', page: 'menu', forManager: true });
    expect(actForRole(act, 'accountant', 'menu')).toEqual({ kind: 'go', page: 'menu', forManager: true });
    expect(actForRole({ kind: 'email', to: 'x', subject: 's', body: 'b' }, 'floor', 'menu').kind).toBe('email');
  });

  it('logs a choice like an acted move, and says what is open', async () => {
    const { talkFact, talkLog, talkMove } = await import('../lib/ai/converse.js');
    const { tapFor } = await import('../lib/ai/signals.js');
    const c = talk();
    ['How can I save money on purchasing?', 'not sure', 'keep them', 'no'].forEach((m) => c.say(m));
    const before = c.thread;
    expect(talkFact(before)).toMatchObject({ id: 'talk:purchasing', topic: 'purchasing', go: 'purchasing', todo: 'Pick one of the choices.' });
    const plan = c.say('the first one');
    const log = talkLog(before, c.thread, plan);
    expect(log).toMatchObject({ learn: { topic: 'purchasing', id: 'talk:purchasing:ask-back' }, tap: 'opened' });
    expect(log.move).toMatchObject({ source: 'talk', claim: plan.stake?.claim ?? null, act: plan.act });
    expect(talkFact(c.thread).text).toMatch(/^You and I are working on supplier prices\. We chose: .+ Next step: send the email, then tell me\.$/);
    const mid = c.thread;
    const sent = c.say('I sent it');
    expect(talkLog(mid, c.thread, sent).tap).toBe('approved');
    expect(talkLog(c.thread, c.thread, sent).tap).toBe(null);
    expect(tapFor(talkMove(c.thread), 'approved', '2026-12-02')).toMatchObject({ id: 'talk:purchasing:ask-back', topic: 'purchasing', act: 'approved', day: '2026-12-02', src: 'talk' });
    expect(tapFor({ id: 'x' }, 'approved')).toBeNull();
  });

  it('follows up for the nightly job only when there is news, in the consultant’s own words', async () => {
    const { talkFollowUp } = await import('../lib/ai/converse.js');
    const c = talk();
    ['How can I save money on purchasing?', 'not sure', 'keep them', 'no', 'the first one', 'I sent it'].forEach((m) => c.say(m));
    expect(talkFollowUp(oak, c.thread, { facts })).toBeNull();
    const after = deriveRoom(applyInputs(SEED, { oakland: { invoices: { rows: [{ item: 'Salmon fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 12.1, qty: 388 }] } } }), 'oakland');
    expect(talkFollowUp(after, c.thread)).toMatchObject({ area: 'purchasing', status: 'worked', say: 'It worked. Salmon fillet is $12.10 a lb on the new invoice, down from $13.65.' });
  });

  it('lets the model read a reply only as one of the answers offered, and refuses names the records do not hold', async () => {
    const { needsReading, validClass, openQuestion, namesOk } = await import('../lib/ai/converse.js');
    const c = talk();
    c.say('How can I save money on purchasing?');
    const q = openQuestion(oak, c.thread, { facts });
    expect(q.id).toBe('contract');
    expect(needsReading('we order week to week', q)).toBe(true);
    expect(needsReading('not sure', q)).toBe(false);
    expect(needsReading('what is a contract?', q)).toBe(false);
    expect(validClass({ answer: 'free' }, q)).toBe('free');
    expect(validClass({ answer: 'other' }, q)).toBeNull();
    expect(validClass({ answer: 'approve' }, q)).toBeNull();
    expect(namesOk('Ask Bay Fish Co. for the old price.', 'Bay Fish Co. raised salmon')).toBe(true);
    expect(namesOk('Switch to Ocean Prime today.', 'Bay Fish Co. raised salmon')).toBe(false);
    const brief = aiBrief(c.thread, c.log[0], [...facts, ...scanFacts(oak)]);
    expect(aiReword(c.log[0], { say: 'I promise this will save you money.', detail: '', ask: '' }, brief).say).toBe(c.log[0].say);
    expect(aiReword(c.log[0], { say: '', detail: '', ask: 'Do you have a price deal with them?' }, brief).ask).toMatchObject({ id: 'contract', text: 'Do you have a price deal with them?' });
  });

  it('reads a pasted quote into quote rows, and nothing without an item and a price column', async () => {
    const { quoteRowsFrom } = await import('../lib/data/purchasing-scan.js');
    const r = quoteRowsFrom({ text: 'Pacific Seafood price list\nProduct\tPack\tPrice\nSalmon fillet\tlb\t$11.90\nRomaine hearts\tcase\t40' });
    expect(r.problem).toBeNull();
    expect(r.rows).toEqual([{ item: 'Salmon fillet', unit: 'lb', price: 11.9, vendor: '' }, { item: 'Romaine hearts', unit: 'case', price: 40, vendor: '' }]);
    expect(quoteRowsFrom({ text: 'just some words' }).rows).toEqual([]);
    expect(quoteRowsFrom({ text: 'just some words' }).problem).toBeTruthy();
  });

  it('a quote added mid-conversation goes back to the choices with it', () => {
    const c = talk();
    ['How can I save money on purchasing?', 'not sure', 'keep them', 'no', 'the first one'].forEach((m) => c.say(m));
    const quotes = [{ vendor: 'Pacific Seafood', rows: [{ item: 'Salmon fillet', unit: 'lb', price: 11.9 }] }];
    const t = c.say({ quote: true }, { quotes });
    expect(t.stage).toBe('options');
    expect(t.say).toMatch(/^Your quote is in\./);
    expect(t.options.map((o) => o.id)).toContain('match');
  });
});
