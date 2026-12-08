import { describe, expect, it } from 'vitest';

import { CLAIMS, EFFORT, validateConsultant } from '../lib/ai/consult/contract.js';
import { CONSULTANTS, consultantFor } from '../lib/ai/consult/index.js';
import { contractDraft, holdDraft, matchDraft, nameFrom, purchasing, recordFacts, riseTotal } from '../lib/ai/consult/purchasing.js';
import { converse, readThread, talkFollowUp } from '../lib/ai/converse.js';
import { vendorDraft } from '../lib/ai/moves.js';
import { sousFacts, sousNoticed } from '../lib/ai/sous.js';
import { applyInputs } from '../lib/data/apply.js';
import { deriveRoom } from '../lib/data/model.js';
import { compareQuote } from '../lib/data/purchasing-scan.js';
import { SEED } from '../lib/data/seed.js';

const rooms = Object.keys(SEED.rooms);
const room = (id) => deriveRoom(SEED, id);
const factsOf = (d) => sousFacts(d, { noticed: sousNoticed(d) });
const oak = room('oakland');
const QUOTE = [{ vendor: 'Pacific Seafood', rows: [{ item: 'Salmon fillet', unit: 'lb', price: 12.2 }, { item: 'Cod fillet', unit: 'lb', price: 9.9 }] }];

describe('the purchasing consultant keeps the contract', () => {
  it('is registered and found by area or page', () => {
    expect(CONSULTANTS).toContain(purchasing);
    expect(consultantFor('purchasing')).toBe(purchasing);
    expect(consultantFor('nope')).toBeNull();
  });
  it('passes the validator on every room, with and without a quote', () => {
    for (const id of rooms) {
      const d = room(id);
      expect(validateConsultant(purchasing, d, { facts: factsOf(d) }), id).toEqual([]);
      expect(validateConsultant(purchasing, d, { facts: factsOf(d), quotes: QUOTE }), `${id} quote`).toEqual([]);
    }
  });
  it('the validator catches a consultant that breaks it', () => {
    const bad = { ...purchasing, diagnose: () => ({ findings: [{ id: 'x', title: 'Made up', say: 'You lose $5,044 a week.', cites: [] }], lead: null, clear: false, needs: [] }) };
    expect(validateConsultant(bad, oak, { facts: factsOf(oak) }).join(' ')).toMatch(/figure not in the facts/);
    expect(validateConsultant({ area: 'x' })).toContain('diagnose() missing');
  });
  it('knows its own messages', () => {
    expect(purchasing.matches('How can I save money on purchasing?')).toBeGreaterThanOrEqual(0.5);
    expect(purchasing.matches('Can you scan for better supplier options?')).toBeGreaterThanOrEqual(0.5);
    expect(purchasing.matches('Who is heading into overtime?')).toBe(0);
  });
});

describe('diagnose: the records first', () => {
  const dx = purchasing.diagnose(oak, { facts: factsOf(oak) });
  it('leads with the price rises and what they cost a week, observed', () => {
    expect(dx.lead.id).toBe('creep');
    expect(dx.lead.say).toMatch(/^Salmon fillet from Bay Fish Co\. went up 20%/);
    expect(dx.lead.stake.claim).toBe('obs');
    // One figure for what supplier prices cost: the page's own (the invoices' price change over 28 days), by the week.
    expect(dx.lead.stake.value).toBeCloseTo(oak.inv.priceLeg / 4);
    expect(riseTotal(oak)).toEqual({ period: oak.inv.priceLeg, weekly: oak.inv.priceLeg / 4, claim: 'obs' });
    expect(dx.lead.say).toContain(`Altogether, supplier prices added about $${Math.round(oak.inv.priceLeg / 4).toLocaleString('en-US')} a week.`);
    expect(dx.lead.detail).toMatch(/^The weekly figure counts every price change on your invoices, the same as Supplier prices shows for 28 days\./);
    expect(dx.clear).toBe(false);
  });
  it('when prices that came down leave the whole below the rise it names, it says so', () => {
    // Salmon is still up 20% (about $655 a week); chicken and chuck come down hard, so the net is smaller than salmon alone.
    const d = deriveRoom(applyInputs(SEED, { oakland: { invoices: { rows: [
      { item: 'Chicken, whole', vendor: 'Golden Gate Poultry', unit: 'lb', unit_price: 2, qty: 1980 },
      { item: 'Ground chuck', vendor: 'Golden Gate Poultry', unit: 'lb', unit_price: 3.6, qty: 1002 },
    ] } } }), 'oakland');
    const lead = purchasing.diagnose(d, { facts: factsOf(d) }).lead;
    const top = d.inv.invoices.find((r) => r.item === 'Salmon fillet');
    expect(riseTotal(d).weekly).toBeLessThan(top.priceLeg / 4);
    expect(lead.say).toContain(`Other prices came down, so altogether supplier prices added about $${Math.round(d.inv.priceLeg / 4).toLocaleString('en-US')} a week.`);
    expect(lead.say).not.toMatch(/Altogether, supplier/);
    expect(lead.stake.value).toBeCloseTo(d.inv.priceLeg / 4);
  });
  it('the whole-prices fact has its one thing to do', () => {
    const f = purchasing.facts(oak, { facts: factsOf(oak) }).find((x) => x.id === 'purchasing:total');
    expect(f.say).toBe(`Altogether, supplier prices added about $${Math.round(oak.inv.priceLeg / 4).toLocaleString('en-US')} a week.`);
    expect(f.todo).toBe('Start with salmon fillet from Bay Fish Co., the biggest rise.');
  });
  it('says what it cannot see instead of guessing a second price', () => {
    expect(dx.needs).toContain('A price list or quote from a second supplier');
    expect(dx.findings.find((f) => f.id === 'second').needs).toBeTruthy();
  });
  it('a quote the person added becomes an estimated finding', () => {
    const q = purchasing.diagnose(oak, { facts: factsOf(oak), quotes: QUOTE }).findings.find((f) => f.id === 'quote:0');
    expect(q.stake.claim).toBe('est');
    expect(q.stake.value).toBeCloseTo(compareQuote(oak, QUOTE[0].rows).weekly);
  });
});

describe('questions only the person can answer', () => {
  it('counts the questions another consultant asked before the handoff, three in all', () => {
    const told = (ids) => ids.map((id) => ({ id: `told:${id}`, topic: 'notes', text: 'Asked. You said: yes.' }));
    const ask = (ids) => purchasing.questions(oak, { facts: [...factsOf(oak), ...told(ids)] }, {}).map((q) => q.id);
    expect(ask([])).toEqual(['contract', 'keep', 'second', 'pack']);
    expect(ask(['goal'])).toEqual(['contract', 'keep']);
    expect(ask(['goal', 'worry'])).toEqual(['contract']);
    expect(ask(['goal', 'worry', 'hours'])).toEqual([]);
    // Its own answers, a choice set aside, the plan chosen and a notebook answer are not someone else's question.
    expect(ask(['contract', 'aside:hold', 'chosen', '_tried'])).toEqual(['contract', 'keep', 'second', 'pack']);
    const fromNotebook = [{ id: 'told:goal', topic: 'notes', text: 'What matters most? You said: More cash in the bank (from your notebook).' }];
    expect(purchasing.questions(oak, { facts: fromNotebook }, {}).length).toBe(4);
  });

  it('asks about the contract, the relationship and a second supplier, each with quick answers', () => {
    const qs = purchasing.questions(oak, { facts: factsOf(oak) }, {});
    expect(qs.map((q) => q.id)).toEqual(['contract', 'keep', 'second', 'pack']);
    for (const q of qs) {
      expect(q.answers.length).toBeGreaterThanOrEqual(2);
      expect(q.answers.length).toBeLessThanOrEqual(4);
      expect(q.why).toBeTruthy();
      expect(q.ask).not.toMatch(/\d/);
    }
  });
  it('skips what the data or an earlier answer already settles', () => {
    expect(purchasing.questions(oak, {}, { contract: 'locked' }).map((q) => q.id)).not.toContain('keep');
    expect(purchasing.questions(oak, { quotes: QUOTE }, {}).map((q) => q.id)).not.toContain('second');
  });
});

describe('options with honest tradeoffs', () => {
  it('each has a downside, an effort, a risk with a reason, a proof and a real act', () => {
    for (const o of purchasing.options(oak, { quotes: QUOTE }, {})) {
      expect(o.tradeoff, o.id).toBeTruthy();
      expect(EFFORT).toContain(o.effort);
      expect(o.risk.why).toBeTruthy();
      expect(o.proves).toBeTruthy();
      if (o.stake) expect(CLAIMS).toContain(o.stake.claim);
      if (o.act) expect(['email', 'approve', 'go', 'check']).toContain(o.act.kind);
    }
  });
  it('asking about the rise is the same draft the vendor move already sends, and claims no saving of its own', () => {
    const ask = purchasing.options(oak, {}, {}).find((o) => o.id === 'ask-back');
    expect(ask.act).toEqual({ kind: 'email', ...vendorDraft(oak.inv.invoices[0], oak) });
    expect(ask.testable).toBe(true);
    // The rise is observed; getting it back is not. The cost stays on the finding, and in words.
    expect(ask.stake).toBeUndefined();
    expect(ask.title).toBe('Ask Bay Fish Co. why salmon fillet went up 20%');
    expect(ask.say).toMatch(/^The rise costs about \$655 a week\./);
    expect(ask.tradeoff).toMatch(/follow the market/);
  });
  it('a quote is never a saving until an invoice shows it', () => {
    const quotes = purchasing.options(oak, {}, {}).find((o) => o.id === 'quotes');
    expect(quotes.stake).toBeUndefined();
    expect(quotes.testable).toBe(false);
    const sw = purchasing.options(oak, { quotes: QUOTE }, {}).find((o) => o.id === 'switch');
    expect(sw.stake.claim).toBe('est');
  });
  it('a locked contract takes switching off the table and changes the pick', () => {
    const opts = purchasing.options(oak, { quotes: QUOTE }, { contract: 'locked' });
    expect(opts.map((o) => o.id)).not.toContain('switch');
    // Locked and still up 20%: the first check is the bill against the deal.
    expect(purchasing.recommend(opts, { contract: 'locked' }).id).toBe('contract-check');
    expect(purchasing.recommend(purchasing.options(oak, { quotes: QUOTE }, {}), {}).id).toBe('match');
    expect(purchasing.recommend(purchasing.options(oak, { quotes: QUOTE }, {}), { keep: 'move' }).id).toBe('switch');
  });
  it('drafts carry figures from the invoices and the quote only', () => {
    const rises = oak.inv.invoices.filter((r) => r.vendor === 'Bay Fish Co.' && r.p1 > r.p0).map((r) => ({ item: r.item, vendor: r.vendor, unit: r.unit, from: r.p0, to: r.p1, pct: r.pct }));
    const hold = holdDraft(oak, 'Bay Fish Co.', rises);
    expect(hold.body).toContain('Salmon fillet: $11.40 to $13.65 per lb');
    const line = compareQuote(oak, QUOTE[0].rows, { vendor: 'Pacific Seafood' }).cheaper[0];
    expect(matchDraft(oak, line, 'Pacific Seafood').body).toContain('$12.20 per lb from Pacific Seafood');
  });
});

describe('follow-up reads the next invoice', () => {
  const chosen = { id: 'ask-back', item: 'Salmon fillet', vendor: 'Bay Fish Co.', price: 13.65, unit: 'lb' };
  const after = (price) => deriveRoom(applyInputs(SEED, { oakland: { invoices: { rows: [{ item: 'Salmon fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: price, qty: 388 }] } } }), 'oakland');
  it('waits while the price has not moved', () => {
    expect(purchasing.followUp(oak, {}, {}, chosen).check.status).toBe('waiting');
  });
  it('says it worked, with what came back, when the invoice shows it', () => {
    const fu = purchasing.followUp(after(12.1), {}, {}, chosen);
    expect(fu.check.status).toBe('worked');
    expect(fu.say).toMatch(/\$12\.10 a lb on the new invoice, down from \$13\.65/);
    expect(fu.stake).toEqual({ value: ((13.65 - 12.1) * 388) / 4, unit: 'a week', claim: 'obs' });
  });
  it('says so when it went the wrong way', () => {
    expect(purchasing.followUp(after(14.2), {}, {}, chosen).check.status).toBe('worse');
  });
});

/* ------------------------------------------------------------------ graded conversations that went wrong, kept as scripts */

const NOW = Date.parse('2026-12-03T06:00:00Z');
const base = factsOf(oak);
function talk(d = oak, ctx = {}) {
  let thread = null;
  const say = (input) => {
    const r = converse(d, thread, input, { page: 'today', now: NOW, facts: base, ...ctx });
    thread = r.thread;
    // Every turn is fit to show: no figure dropped, no em-dash.
    expect(r.turn.dropped, JSON.stringify(input)).toBeUndefined();
    expect(r.turn.say).not.toMatch(/—/);
    return r.turn;
  };
  return { say, get thread() { return thread; }, set thread(t) { thread = t; } };
}
/** Oakland with its salmon rows replaced: the invoices input merges by item name, so two suppliers' rows for one item are set here directly. */
const withInvoices = (rows) => ({ ...oak, inv: { ...oak.inv, invoices: [...oak.inv.invoices.filter((r) => r.item !== 'Salmon fillet'), ...rows.map((r) => ({ p0: r.unit_price, q0: r.qty, priceLeg: 0, pct: 0, item: r.item, vendor: r.vendor, unit: r.unit, p1: r.unit_price, q1: r.qty }))] } });

describe('the follow-up reads the supplier the plan was about', () => {
  it('moving salmon to the quoted supplier is not "worse" the moment it is picked', () => {
    for (const id of rooms) {
      const d = room(id);
      const sw = purchasing.options(d, { quotes: QUOTE }, {}).find((o) => o.id === 'switch');
      if (!sw) continue;
      expect(sw.chosen).toMatchObject({ vendor: 'Pacific Seafood', price: 12.2, unit: 'lb', aim: 'reach' });
      const fu = purchasing.followUp(d, { quotes: QUOTE }, {}, { id: 'switch', ...sw.chosen });
      expect(fu.check.status, id).toBe('waiting');
      expect(fu.say).toMatch(/^No Pacific Seafood invoice for salmon fillet yet/);
    }
  });
  it('the nightly job sends nothing while the new supplier has not billed yet', () => {
    const c = talk(oak, { quotes: QUOTE });
    ['How can I save money on purchasing?', 'no contract', 'ready to move', 'no'].forEach((m) => c.say(m));
    c.say({ pick: 'switch' });
    c.say('I sent it');
    expect(readThread(c.thread).chosen).toMatchObject({ id: 'switch', vendor: 'Pacific Seafood', aim: 'reach' });
    expect(talkFollowUp(oak, c.thread, { facts: base, quotes: QUOTE })).toBeNull();
  });
  it('it worked when the new supplier bills at the quote, per pound, against what you paid before', () => {
    const sw = purchasing.options(oak, { quotes: QUOTE }, {}).find((o) => o.id === 'switch');
    const after = withInvoices([{ item: 'Salmon fillet', vendor: 'Pacific Seafood', unit: '10 lb case', unit_price: 120, qty: 39 }]);
    const fu = purchasing.followUp(after, {}, {}, { id: 'switch', ...sw.chosen });
    expect(fu.check.status).toBe('worked');
    expect(fu.stake.claim).toBe('obs');
    expect(fu.stake.value).toBeCloseTo(((13.65 - 12) * 390) / 4);
    // Billed above the quote, but below what you paid: not "worse".
    const over = withInvoices([{ item: 'Salmon fillet', vendor: 'Pacific Seafood', unit: 'lb', unit_price: 12.9, qty: 388 }]);
    expect(purchasing.followUp(over, {}, {}, { id: 'switch', ...sw.chosen }).check.status).toBe('short');
    // A different unit base is never compared.
    const odd = withInvoices([{ item: 'Salmon fillet', vendor: 'Pacific Seafood', unit: 'each', unit_price: 3, qty: 388 }]);
    expect(purchasing.followUp(odd, {}, {}, { id: 'switch', ...sw.chosen }).check.status).toBe('unknown');
  });
  it('buying all of an item from the cheaper supplier waits until the dearer one is gone', () => {
    const two = withInvoices([{ item: 'Salmon fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 13.65, qty: 300 }, { item: 'Salmon fillet', vendor: 'Pacific Seafood', unit: 'lb', unit_price: 12.2, qty: 80 }]);
    const mv = purchasing.options(two, {}, {}).find((o) => o.id === 'move-item');
    expect(mv.chosen).toMatchObject({ vendor: 'Pacific Seafood', aim: 'reach' });
    expect(purchasing.followUp(two, {}, {}, { id: 'move-item', ...mv.chosen }).check.status).toBe('waiting');
    const one = withInvoices([{ item: 'Salmon fillet', vendor: 'Pacific Seafood', unit: 'lb', unit_price: 12.2, qty: 380 }]);
    expect(purchasing.followUp(one, {}, {}, { id: 'move-item', ...mv.chosen }).check.status).toBe('worked');
  });
});

describe('a second supplier is a name, never a sentence', () => {
  it('reads names out of what people type, and pushback is never one', () => {
    expect(nameFrom('Pacific Seafood')).toBe('Pacific Seafood');
    expect(nameFrom('we got a guy at restaurant depot sometimes')).toBe('Restaurant Depot');
    expect(nameFrom("that won't work here because our rep is my cousin")).toBe('');
    expect(nameFrom('a guy')).toBe('');
    expect(nameFrom("there's Sysco")).toBe('Sysco');
  });
  it('Owner C: pushback typed at the question leaves the email unaddressed', () => {
    const c = talk();
    ['How can I save money on purchasing?', 'no contract', 'they are good'].forEach((m) => c.say(m));
    const t = c.say("that won't work here because our rep is my cousin");
    expect(t.say).not.toMatch(/cousin/);
    const q = purchasing.options(oak, {}, c.thread.slots).find((o) => o.id === 'quotes');
    expect(q.act.to).toBe('A second supplier');
    expect(q.act.body).not.toMatch(/cousin/);
  });
  it('Owner B: a warehouse store gets a shelf-price check, not a quote email', () => {
    const c = talk();
    ['How can I save money on purchasing?', 'no contract', 'if the price is right'].forEach((m) => c.say(m));
    const t = c.say('we got a guy at restaurant depot sometimes');
    expect(t.say).toMatch(/^Restaurant Depot is a warehouse store, so check the shelf price there/);
    const q = purchasing.options(oak, {}, c.thread.slots).find((o) => o.id === 'quotes');
    expect(q.title).toBe('Check the shelf price at Restaurant Depot');
    expect(q.act).toEqual({ kind: 'go', page: 'inputs' });
    expect(q.say).toMatch(/same spec next time you are there/);
  });
  it('a name typed with yes goes on the email', () => {
    const q = purchasing.options(oak, {}, { second: 'yes', 'second:text': 'Pacific Seafood' }).find((o) => o.id === 'quotes');
    expect(q.act.to).toBe('Pacific Seafood');
    expect(q.act.body).toMatch(/^Hi Pacific Seafood team,/);
  });
});

describe('a contract changes the first step', () => {
  const contract = purchasing.questions(oak, {}, {})[0];
  it('tells a fixed price from cost-plus, and hears idk and no clue as not sure', () => {
    expect(contract.answers.map((a) => a.id)).toEqual(['locked', 'free', 'cost-plus', 'unsure']);
    const c = talk();
    c.say('How can I save money on purchasing?');
    c.say("we're cost plus 8%");
    expect(c.thread.slots.contract).toBe('cost-plus');
    for (const m of ['idk', 'no clue', 'dunno']) {
      const u = talk();
      u.say('How can I save money on purchasing?');
      u.say(m);
      expect(u.thread.slots.contract, m).toBe('unsure');
    }
  });
  it('Owner C: locked until June gets the contract check, naming the deal, and no contradicting quote', () => {
    const c = talk();
    c.say('How can I save money on purchasing?');
    c.say('yes, locked in until june');
    const opts = purchasing.options(oak, {}, c.thread.slots);
    const rec = purchasing.recommend(opts, c.thread.slots);
    expect(rec.id).toBe('contract-check');
    expect(rec.why).toMatch(/billing mistake or a cost-plus deal/);
    const check = opts.find((o) => o.id === 'contract-check');
    expect(check.act.body).toMatch(/Our price agreement with you runs until june\./);
    expect(check.act.body).toMatch(/billed at \$13\.65 per lb, against \$11\.40 before/);
    expect(check.act.body).toMatch(/credit the difference/);
    expect(opts.map((o) => o.id)).not.toContain('ask-back');
    expect(opts.find((o) => o.id === 'quotes').title).toBe('Line up a price for when the deal ends');
    expect(contractDraft(oak, { item: 'Salmon fillet', vendor: 'Bay Fish Co.', unit: 'lb', from: 11.4, to: 13.65 }).body).toMatch(/We have a price agreement with you\./);
  });
  it('cost-plus asks for the cost behind the rise', () => {
    const opts = purchasing.options(oak, {}, { contract: 'cost-plus' });
    expect(purchasing.recommend(opts, { contract: 'cost-plus' }).id).toBe('cost-basis');
    expect(opts.find((o) => o.id === 'cost-basis').act.body).toMatch(/show us the change in your cost/);
  });
  it('not sure says how to find out', () => {
    const c = talk();
    c.say('How can I save money on purchasing?');
    const t = c.say({ answer: 'unsure' });
    expect(t.say).toMatch(/Look for "contract" or "market" next to the price on your last Bay Fish Co\. invoice, or ask your rep\./);
  });
});

describe('holds and asks that fit fresh food, for every supplier with a big rise', () => {
  it('a fresh hold asks for weeks, not months, and says why', () => {
    const opts = purchasing.options(oak, {}, {});
    const hold = opts.find((o) => o.id === 'hold');
    expect(hold.act.body).toMatch(/hold these prices for the next 30 days/);
    expect(hold.act.body).not.toMatch(/90 days/);
    expect(hold.tradeoff).toMatch(/hold a few weeks at most, or give a fixed price on frozen/);
  });
  it('Valley Greens gets its own ask, with the produce caution', () => {
    const other = purchasing.options(oak, {}, {}).find((o) => o.id === 'ask-other');
    expect(other.title).toBe('Ask Valley Greens why romaine hearts went up 30%');
    expect(other.act.to).toBe('Valley Greens');
    expect(other.act.body).toMatch(/Romaine hearts: \$38\.00 to \$49\.29 per case/);
    expect(other.act.body).toMatch(/Avocados/);
    expect(other.tradeoff).toMatch(/growing region changes/);
    expect(other.stake).toBeUndefined();
  });
  it('the fish quote request asks only for fish', () => {
    const q = purchasing.options(oak, {}, {}).find((o) => o.id === 'quotes');
    expect(q.act.body).toMatch(/Salmon fillet/);
    expect(q.act.body).not.toMatch(/Romaine|Avocados/);
  });
});

describe('questions about its own invoices are its to answer', () => {
  it('claims produce spend and its own suppliers and items', () => {
    expect(purchasing.matches('how much do we spend on produce?')).toBeGreaterThanOrEqual(0.5);
    expect(purchasing.matches('what about romaine?', oak)).toBeGreaterThanOrEqual(0.5);
    expect(purchasing.matches('what about hollis?', oak)).toBeGreaterThanOrEqual(0.5);
    expect(purchasing.matches('how do we cook fish faster')).toBe(0);
  });
  it('Owner E: answers from the invoices, and every figure is in a record', () => {
    const facts = [...base, ...purchasing.facts(oak, {})];
    const corpus = facts.map((f) => f.text).join('\n');
    const produce = purchasing.answer(oak, {}, 'how much do we spend on produce?');
    expect(produce.say).toMatch(/^You spent \$[\d,]+ on produce in the last 28 days\./);
    const romaine = purchasing.answer(oak, {}, 'what about romaine?');
    expect(romaine.say).toBe('Romaine hearts from Valley Greens is $49.29 a case, up from $38.00.');
    const greens = purchasing.answer(oak, {}, 'how much do we spend with valley greens?');
    expect(greens.say).toMatch(/with Valley Greens in the last 28 days/);
    for (const a of [produce, romaine, greens]) for (const n of `${a.say} ${a.detail}`.match(/\$[\d,]+(\.\d+)?|\d+%/g)) expect(corpus, n).toContain(n);
    expect(recordFacts(oak).length).toBeGreaterThan(oak.inv.invoices.length);
  });
  it('Owner G: a distributor not on the invoices is said so, never talked about as if it were', () => {
    const a = purchasing.answer(oak, {}, 'our sysco rep raised prices again, can you find something cheaper?');
    expect(a.say).toBe("I don't see Sysco on your invoices yet. Your biggest price rise is salmon fillet from Bay Fish Co.");
    expect(a.act).toEqual({ kind: 'go', page: 'inputs' });
    const dx = purchasing.diagnose(oak, { heard: 'our sysco rep raised prices again, can you find something cheaper?' });
    expect(dx.lead.id).toBe('unseen');
    expect(dx.needs[0]).toBe('A recent Sysco invoice');
    const t = talk().say('our sysco rep raised prices again, can you find something cheaper?');
    expect(t.say).toMatch(/^I don't see Sysco on your invoices yet\./);
  });
  it('Owner E: "not sure what you mean" is a request to explain, not an answer to file', () => {
    const c = talk();
    ['How can I save money on purchasing?', 'no contract'].forEach((m) => c.say(m));
    const t = c.say('not sure what you mean');
    expect(c.thread.slots.keep).toBe('unsure');
    expect(t.say).toMatch(/^I mean: would you stay with Bay Fish Co\. if the price is fair\?/);
  });
});

describe('the kitchen question fits what is bought', () => {
  it('fish by the pound asks about cut, size and frozen, and the quote carries the answer', () => {
    const pack = purchasing.questions(oak, {}, {}).find((q) => q.id === 'pack');
    expect(pack.ask).toBe('Could the kitchen take a different cut or size of salmon fillet, cut it in-house, or use frozen?');
    const c = talk();
    ['How can I save money on purchasing?', 'yes, locked in', 'not yet'].forEach((m) => c.say(m));
    expect(c.thread.open).toBe('pack');
    c.say("no we can't switch brands, chef is picky");
    expect(c.thread.slots.pack).toBe('no');
    const frozen = purchasing.options(oak, {}, { pack: 'frozen' }).find((o) => o.id === 'quotes');
    expect(frozen.act.body).toMatch(/Please also quote frozen\./);
    const cut = purchasing.options(oak, {}, { pack: 'cut' }).find((o) => o.id === 'quotes');
    expect(cut.act.body).toMatch(/also quote whole sides/);
  });
});
