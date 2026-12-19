import { describe, expect, it } from 'vitest';

import { citesOk, claimWords, claimsOk, numbersOk, sourcedOk, sousAnswer, sousBrief, sousFacts, sousHash, sousNoticed, sousRelevant, sousSheet, sousSuggest, sousToday, ownMoneyOk, pairsOk, roomNames } from '../lib/ai/sous.js';
import { CLAIM_SAY } from '../lib/ai/consult/contract.js';
import { applyInputs } from '../lib/data/apply.js';
import { deriveRoom, money } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';

const rooms = Object.keys(SEED.rooms);
const room = (id) => deriveRoom(SEED, id);

describe('Sous reads a room into facts', () => {
  it('every room gets facts with no unfilled token, each tied to a screen', () => {
    for (const id of rooms) {
      const facts = sousFacts(room(id));
      expect(facts.length, id).toBeGreaterThan(10);
      for (const f of facts) {
        expect(f.text, f.id).not.toMatch(/\{[a-zA-Z]+\}|undefined|NaN/);
        expect(f.go, f.id).toBeTruthy();
      }
      expect(new Set(facts.map((f) => f.id)).size).toBe(facts.length);
    }
  });

  it('the figures are the model’s own, not typed', () => {
    const d = room('oakland');
    const by = Object.fromEntries(sousFacts(d).map((f) => [f.id, f.text]));
    expect(by.week).toContain(money(Math.round(d.week.net)));
    expect(by.week).toContain(money(Math.round(d.hist.rows.at(-1).earned)));
    expect(by.saved).toContain(money(Math.round(d.banked.week)));
    expect(by.delivery).toContain(`${(d.chan.deliveryShare * 100).toFixed(1)}%`);
    // Change the data and the facts follow.
    const moved = deriveRoom(applyInputs(SEED, { oakland: { channels: { rows: [{ channel: 'DoorDash', sales: 9000, fee_pct: 25, refunds: 96 }], date: 'Oct 27' } } }), 'oakland');
    expect(sousFacts(moved).find((f) => f.id === 'delivery').text).not.toBe(by.delivery);
  });

  it('an estimate never reads as money saved', () => {
    for (const id of rooms) {
      const facts = sousFacts(room(id));
      expect(facts.find((f) => f.id === 'plan')?.text ?? 'potential, not saved').toMatch(/potential, not saved/);
      const top = facts.find((f) => f.id === 'top');
      if (top) expect(top.text).toMatch(/modeled|estimated|observed/);
    }
  });

  it('a floor manager’s Sous has no P&L', () => {
    const facts = sousFacts(room('oakland'), { role: 'floor' });
    expect(facts.map((f) => f.topic)).not.toContain('week');
    expect(facts.map((f) => f.topic)).not.toContain('saved');
    expect(sousSheet(facts)).not.toMatch(/net sales|kept \$/);
    expect(sousBrief(room('oakland'), { role: 'floor' }).noticed.every((n) => ['stock', 'data'].includes(n.topic))).toBe(true);
  });
});

describe('Sous noticed', () => {
  it('flags only what the data shows, with the range it is judged against', () => {
    const n = sousNoticed(room('oakland'));
    expect(n.map((x) => x.id)).toEqual(expect.arrayContaining(['vendor:price', 'stock:usage', 'data:stale']));
    const reg = n.find((x) => x.topic === 'comps');
    expect(reg.text).toMatch(/2\.9% of their sales.*2\.0% is normal/);
    // A pattern, not a person: nobody is named.
    for (const p of room('oakland').staff.people) expect(reg.text).not.toContain(p.name);
  });

  it('a week outside the room’s own range is noticed; a normal week is not', () => {
    const d = room('oakland');
    expect(sousNoticed(d).some((x) => x.id.startsWith('week:'))).toBe(false);
    const rows = d.hist.rows.map((r, i, all) => (i === all.length - 1 ? { ...r, foodRate: r.foodRate + 0.08 } : r));
    const spiked = sousNoticed({ ...d, hist: { ...d.hist, rows } });
    const food = spiked.find((x) => x.id === 'week:foodRate');
    expect(food).toMatchObject({ tone: 'warn', go: 'purchasing' });
    expect(food.text).toMatch(/usually sat between/);
  });

  it('says so when nothing stands out', () => {
    const d = room('oakland');
    const calm = { ...d, feeds: d.feeds.map((f) => ({ ...f, state: 'healthy' })), usage: { ...d.usage, flagged: [] }, inv: { ...d.inv, invoices: [] }, staff: { ...d.staff, types: {} } };
    expect(sousNoticed(calm)).toEqual([]);
    expect(sousFacts(calm).find((f) => f.id === 'noticed:none').text).toMatch(/Nothing unusual/);
  });
});

describe('the brief', () => {
  it('one headline, at most three lines and one action, ordered for the reader', () => {
    const d = room('oakland');
    const owner = sousBrief(d, { role: 'owner' });
    expect(owner.headline).toMatch(/^Oakland kept \$56,820/);
    expect(owner.lines.map((l) => l.label)).toEqual(['What changed', 'Sous noticed', 'Biggest opportunity']);
    expect(owner.action).toMatchObject({ go: 'today' });
    expect(sousBrief(d, { role: 'gm' }).lines[0].label).toBe('On Today');
    expect(sousBrief(d, { role: 'accountant' }).action.go).toBe('proof');
    expect(sousBrief(d, { role: 'admin' }).lines).toEqual(owner.lines);
  });

  it('holds back advice that rests on a feed that is behind, like Today does', () => {
    const b = sousBrief(room('oakland'), { role: 'gm' });
    expect(b.action.title).toMatch(/^Check first: cut one server/);
    expect(b.action.why).toMatch(/7shifts was last updated/);
  });

  it('leads with the first card still open on Today, never one already decided', () => {
    const d = room('oakland');
    const t0 = sousToday(d, {});
    expect(t0.card.id).toBe('cut');
    const now = Date.now();
    const t1 = sousToday(d, { stored: { done: { cut: new Date(now).toISOString() }, refused: {} }, now });
    expect(t1.card.id).not.toBe('cut');
    expect(sousBrief(d, { card: t1.card, open: t1.open }).action.title).not.toMatch(/cut one server/);
    expect(sousFacts(d, { card: null, open: [] }).find((f) => f.id === 'today').text).toMatch(/Nothing is waiting/);
  });
});

describe('answers', () => {
  const facts = sousFacts(room('oakland'));
  it('answers from the facts and shows which screens they come from', () => {
    const a = sousAnswer('What should we do first?', facts, { room: 'Oakland' });
    // The best move comes with the full weekly total it is part of (Ramidu, 2026-12-18).
    expect(a).toMatchObject({ grounded: true, used: ['top', 'potential'], claim: 'mod', cites: [{ go: 'plan' }, { go: 'week' }] });
    expect(sousAnswer('Is delivery worth it?', facts).used.slice(0, 1)).toEqual(['delivery']);
    expect(sousAnswer('How did last week go?', facts).used).toEqual(['week', 'week-change']);
    expect(sousRelevant('anything unusual I should worry about?', facts).every((f) => f.id.startsWith('noticed:'))).toBe(true);
  });

  it('says it doesn’t know instead of guessing', () => {
    const a = sousAnswer('What will the weather be on Saturday?', facts, { room: 'Oakland' });
    expect(a.grounded).toBe(false);
    expect(a.text).toMatch(/don't have that in Oakland's records/);
    expect(a.text).not.toMatch(/\d/);
    expect(a.suggest.length).toBeGreaterThan(0);
  });

  it('every suggested question has an answer', () => {
    for (const role of ['owner', 'gm', 'floor', 'accountant']) {
      const f = sousFacts(room('oakland'), { role });
      const qs = sousSuggest(f, role);
      expect(qs.length).toBeGreaterThan(1);
      for (const q of qs) expect(sousAnswer(q, f).grounded, `${role}: ${q}`).toBe(true);
    }
  });
});

describe('the figure check on AI-written text', () => {
  const sheet = sousSheet(sousFacts(room('oakland')));
  it('passes text that only repeats the records’ figures', () => {
    expect(numbersOk('Oakland kept $56,820 after food and labor, from 4,236 covers.', sheet)).toBe(true);
    expect(numbersOk('Food cost was 29.1% of sales.', sheet)).toBe(true);
    expect(numbersOk('Your 3 rooms? I only have Oakland.', sheet, 'How are my 3 rooms doing?')).toBe(true);
  });
  it('rejects a figure the records don’t contain: invented, computed or annualized', () => {
    expect(numbersOk('Raise the salmon and make $9,999 a week.', sheet)).toBe(false);
    expect(numbersOk('That is about $7,592 a year.', sheet)).toBe(false);
    expect(numbersOk('Food cost was 29.2% of sales.', sheet)).toBe(false);
  });
  it('the fingerprint changes when a fact does', () => {
    const facts = sousFacts(room('oakland'));
    expect(sousHash(facts)).toBe(sousHash(sousFacts(room('oakland'))));
    expect(sousHash(facts)).not.toBe(sousHash(sousFacts(room('berkeley'))));
  });
});

// ---- page agents -----------------------------------------------------------
import { AGENT_PAGES, agentAnswer, agentBrief, agentFor, agentRead, agentTeam } from '../lib/ai/agents.js';
import { deriveGroup } from '../lib/data/model.js';
import { CV_PAGES } from '../lib/pages.js';


// B8.2 (F18): matching numbers against the whole sheet lets a true figure be attached to the wrong
// record. The source-linked check ties each figure to a record the reply cited.
// B8.2 (from the review): a re-wording may keep the built-in line's figure and change what it claims
// ("kept $56,820" into "$56,820 a week in verified savings"). The figure checks cannot see that; the claim words can.
describe('a re-wording keeps what the built-in line claims', () => {
  const facts = sousFacts(room('oakland'));
  const saved = facts.find((f) => f.id === 'saved');
  const kept = facts.find((f) => f.text.includes('$56,820'));
  const builtIn = firstLine(kept.text);
  function firstLine(t) { return t.split(/(?<=\.)\s/)[0]; }
  it('the claim words are the claim strengths’ own words, not a new vocabulary', () => {
    const words = claimWords();
    // What the record sheet writes beside each strength, and what a stake says (lib/ai/consult/contract.js CLAIM_SAY).
    for (const k of ['est', 'mod', 'cau', 'book', 'sim']) expect(words[k], k).toContain(CLAIM_SAY[k].split(' ')[0]);
    for (const f of facts.filter((x) => x.claim)) expect(Object.keys(words), f.id).toContain(f.claim);
    expect(sousSheet([saved])).toMatch(new RegExp(`; (${words.book.join('|')})\\)`));
    expect(words.book).toEqual(expect.arrayContaining(['verified', 'bookable', 'booked', 'saved', 'savings', 'proven']));
  });
  it('rejects a re-wording that adds a claim word the built-in line does not have', () => {
    expect(builtIn).toMatch(/^Oakland kept \$56,820 after food and labor/);
    // Every figure check passes: the figure is the built-in line's own.
    const text = 'Oakland has $56,820 a week in verified savings.';
    expect(numbersOk(text, sousSheet(facts))).toBe(true);
    expect(sourcedOk(text, [], facts, { also: builtIn }).ok).toBe(true);
    expect(claimsOk(text, builtIn)).toMatchObject({ ok: false, added: ['verified', 'savings'] });
    for (const w of ['verified', 'Verified', 'saved', 'in savings', 'proven', 'proved', 'booked', 'bookable', 'guaranteed', 'causal', 'measured', 'estimated', 'modeled', 'modelled', 'simulated']) {
      expect(claimsOk(`Oakland’s $56,820 is ${w}.`, builtIn).ok, w).toBe(false);
    }
    // Citing a verified record does not lend its word to the built-in line's figure.
    expect(claimsOk(text, builtIn, { cited: [saved] }).ok).toBe(false);
    expect(claimsOk('Oakland kept $56,820, and $312 a week is verified.', builtIn, { cited: [saved] }).ok).toBe(false);
    // A claim word with no figure of its own hangs on whatever came before it.
    expect(claimsOk('Oakland kept $56,820. All of it is verified.', builtIn, { cited: [saved] }).ok).toBe(false);
    // A record of another strength does not lend the word either.
    expect(claimsOk('That sits beside the $312 a week already verified.', builtIn, { cited: [kept] }).ok).toBe(false);
  });
  it('keeps a re-wording that claims what the built-in line claims', () => {
    expect(claimsOk('Oakland kept $56,820 last week, a little under the week before.', builtIn)).toEqual({ ok: true, added: [] });
    // The built-in line's own claim words may be said again, in any order.
    const plan = 'Cut one server on Tuesday dinner. It is worth about $300 a week (estimated; likely between $180 and $420).';
    expect(claimsOk('About $300 a week, estimated, from one fewer server on Tuesday dinner.', plan).ok).toBe(true);
    expect(claimsOk('About $300 a week in verified savings from one fewer server.', plan).ok).toBe(false);
    // From the review: the same claim in other words, and a claim leaning on the figure in the sentence before.
    for (const t of ['Oakland saves $56,820 after food and labor.', 'Oakland banked $56,820 after food and labor, confirmed.', 'Oakland locked in $56,820 after food and labor, and that is certain.', 'Oakland kept a verifiable $56,820 after food and labor.', 'Oakland kept $56,820 after food and labor. Verification is done.', 'That $56,820 is money in the bank.']) expect(claimsOk(t, builtIn).ok, t).toBe(false);
    expect(claimsOk('Oakland kept $56,820 after food and labor. All of it is verified, like the $312 a week.', builtIn, { cited: [saved] }).ok).toBe(false);
    expect(claimsOk('Oakland kept $56,820 after food and labor. It is as verified as the $312 a week.', builtIn, { cited: [saved] }).ok).toBe(false);
    expect(claimsOk('You save $42 a week here.', 'The ribeye goes from $42 to $45, about $150 a week.').ok).toBe(false);
    expect(claimsOk(saved.text.replace('has', 'now has'), saved.text).ok).toBe(true);
    // The line's own claim strength (its chip) allows that strength's words.
    expect(claimsOk('You have $312 a week verified.', 'Oakland has $312 a week.', { claim: 'book' }).ok).toBe(true);
    expect(claimsOk('You have $312 a week verified.', 'Oakland has $312 a week.', { claim: 'est' }).ok).toBe(false);
    // Another record's claim word comes only with that record's figure, in its own sentence.
    expect(claimsOk('That sits beside the $312 a week already verified.', builtIn, { cited: [saved] }).ok).toBe(true);
    expect(claimsOk('Oakland kept $56,820. Another $312 a week is verified.', builtIn, { cited: [kept, saved] }).ok).toBe(true);
    // Words that only look like one are left alone.
    expect(claimsOk('Oakland kept $56,820, so save the date and book the team dinner.', builtIn).ok).toBe(true);
  });
});

describe('the source-linked check on AI-written text', () => {
  const facts = sousFacts(room('oakland'));
  const sheet = sousSheet(facts);
  const saved = facts.find((f) => f.id === 'saved');
  const kept = facts.find((f) => f.text.includes('$56,820'));
  it('passes figures that are in the records the reply cited, and says which records those are', () => {
    const r = sourcedOk('You have 1 verified change saving $312 a week.', ['saved', 'nope'], facts);
    expect(r.ok).toBe(true);
    expect(r.used.map((f) => f.id)).toEqual(['saved']);
    expect(sourcedOk(`Oakland kept $56,820, and $312 a week is verified.`, [kept.id, 'saved'], facts).ok).toBe(true);
  });
  it('rejects a figure that is in the room’s records but not in a record the reply cited', () => {
    const text = 'You have saved $56,820 so far.';
    expect(saved.text).not.toContain('56,820');
    // The floor alone lets it through: the number is somewhere on the sheet.
    expect(numbersOk(text, sheet)).toBe(true);
    expect(sourcedOk(text, ['saved'], facts)).toMatchObject({ ok: false, missing: ['56820'] });
    expect(sourcedOk(text, [kept.id], facts).ok).toBe(true);
  });
  it('a figure needs a source: no ids, ids that are not records, or something that is not a list', () => {
    const text = 'Oakland kept $56,820.';
    for (const cited of [[], ['nope'], undefined, 'saved', [7, null]]) expect(sourcedOk(text, cited, facts).ok, JSON.stringify(cited)).toBe(false);
    // An id is not a source of figures: a record's id may hold digits its text does not.
    const odd = [{ id: 'trial:9999', label: 'Line Trial', text: 'The trial is still running.' }];
    expect(numbersOk('It ran 9999 nights.', sousSheet(odd))).toBe(true);
    expect(sourcedOk('It ran 9999 nights.', ['trial:9999'], odd).ok).toBe(false);
  });
  it('an answer may cite at most one record per sentence, so a short one cannot stand on every record (B8.2e)', () => {
    const text = 'Delivery saved you $312 a week.';
    // The source check alone lets it through when every record is cited: the $312 is in one of them.
    expect(sourcedOk(text, facts.map((f) => f.id), facts).ok).toBe(true);
    expect(citesOk(text, facts)).toMatchObject({ ok: false, sentences: 1, max: 1 });
    expect(citesOk(text, [saved]).ok).toBe(true);
    // Sentences are counted, not full stops: a decimal, an amount and "Co." do not end one.
    // Changed on purpose (review of B8.2e): this line pinned ok: true for two records. "Call them first." holds no
    // figure, so it no longer earns a record: the same two sentences stand on one. The sentence count is as it was.
    expect(citesOk('Bay Fish Co. raised salmon fillet from $11.40 to $13.65 a lb. Call them first.', [saved, kept])).toMatchObject({ ok: false, sentences: 2, max: 1 });
    expect(citesOk('Bay Fish Co. raised salmon fillet from $11.40 to $13.65 a lb. Call them first.', [saved])).toMatchObject({ ok: true, sentences: 2 });
    expect(citesOk('Delivery is 8.4% of sales.', [saved, kept]).ok).toBe(false);
    expect(citesOk('You have 1 verified change saving $312 a week (verified). Next, finish the two tests that are running.', [saved, kept]).ok).toBe(true);
    // Nothing cited is always within the bound.
    expect(citesOk('I don’t have that yet.', []).ok).toBe(true);
    expect(citesOk('', [saved]).ok).toBe(false);
  });
  it('only a sentence that holds a figure earns a record: filler and abbreviations do not raise the bound (review of B8.2e)', () => {
    // Three sentences, one figure: the two in front say nothing a record could back.
    const padded = 'Good question. Here it is. Delivery saved you $312 a week.';
    expect(sourcedOk(padded, facts.slice(0, 3).map((f) => f.id).concat('saved'), facts).ok).toBe(true);
    expect(citesOk(padded, [saved, kept, facts[0]])).toMatchObject({ ok: false, sentences: 3, max: 1 });
    expect(citesOk(padded, [saved, kept]).ok).toBe(false);
    expect(citesOk(padded, [saved]).ok).toBe(true);
    expect(citesOk('Delivery saved you $312 a week. Thanks for asking. Hope that helps!', [saved, kept]).ok).toBe(false);
    // An abbreviation's full stop does not end a sentence, whatever follows it.
    for (const one of [
      'Delivery saved you $312 a week vs. Tuesday’s plan.',
      'Delivery saved you approx. $312 a week.',
      'Some changes held up, e.g. Delivery at $312 a week.',
      'One change held up, i.e. Delivery at $312 a week.',
      'Delivery starts at 11 a.m. Tuesday to Friday.',
      'The 5 p.m. Friday rush is the busiest.',
    ]) {
      expect(citesOk(one, [saved, kept]), one).toMatchObject({ ok: false, sentences: 1, max: 1 });
      expect(citesOk(one, [saved]).ok, one).toBe(true);
    }
    // Two sentences that each hold a figure still stand on two records; a count said in words is a figure.
    expect(citesOk('You saved $312 a week. Oakland kept $56,820.', [saved, kept])).toMatchObject({ ok: true, sentences: 2, max: 2 });
    expect(citesOk('You saved $312 a week. Two tests are still running.', [saved, kept]).ok).toBe(true);
    // An answer with no figure may still stand on one record, not on several.
    expect(citesOk('Bay Fish Co. is your biggest supplier. Call them first.', [saved]).ok).toBe(true);
    expect(citesOk('Bay Fish Co. is your biggest supplier. Call them first.', [saved, kept]).ok).toBe(false);
  });
  it('a record is earned by a new figure, not by a digit: a figure said again or a digit in a name earns none (review of B9.3c)', () => {
    // One figure said three times is one figure: three sentences with a digit bought three records.
    const again = 'Delivery saved you $312. That is $312 a week. Yes, $312.';
    expect(sourcedOk(again, [saved.id, kept.id, facts[0].id], facts).ok).toBe(true);
    expect(citesOk(again, [saved, kept, facts[0]])).toMatchObject({ ok: false, sentences: 3, max: 1 });
    expect(citesOk(again, [saved, kept]).ok).toBe(false);
    expect(citesOk(again, [saved]).ok).toBe(true);
    // Said again another way is still said again: in words, as dollars, with a comma.
    expect(citesOk('You have 2 tests running. Two tests, yes.', [saved, kept]).ok).toBe(false);
    expect(citesOk('Oakland kept $56,820. That is 56820 dollars.', [saved, kept]).ok).toBe(false);
    // A digit inside a name is no figure: a product's name, a numbered step.
    for (const name of ['7shifts is connected.', 'Step 1 is done.', 'Ask 7shifts for the roster.', 'Then do step 2.', 'It is in the Q3 report.']) {
      expect(citesOk(name, [saved, kept]), name).toMatchObject({ ok: false, max: 1 });
      expect(citesOk(`Delivery saved you $312 a week. ${name}`, [saved, kept]), name).toMatchObject({ ok: false, sentences: 2, max: 1 });
      expect(citesOk(`Delivery saved you $312 a week. ${name}`, [saved]).ok, name).toBe(true);
    }
    // A sentence that brings a new figure beside an old one, or beside a name, still earns its record.
    expect(citesOk('You saved $312 a week. Oakland kept $56,820, on top of the $312.', [saved, kept])).toMatchObject({ ok: true, max: 2 });
    expect(citesOk('You saved $312 a week. 7shifts shows 12 open shifts.', [saved, kept])).toMatchObject({ ok: true, max: 2 });
    expect(citesOk('You saved $312 a week. Step 1 took 3 days.', [saved, kept])).toMatchObject({ ok: true, max: 2 });
    // A size is part of the figure: $312K is not $312 said again.
    expect(citesOk('You saved $312 a week. The year comes to $312K.', [saved, kept])).toMatchObject({ ok: true, max: 2 });
  });
  it('a number word earns a record only when it counts something: a spelled step label and a bare number word earn none (review of B9.3d)', () => {
    // A step numbered in words is the same name as one numbered in digits ("Step 1" already earned nothing).
    expect(citesOk('Step one. Step two.', [saved, kept])).toMatchObject({ ok: false, sentences: 2, max: 1 });
    expect(citesOk('Step two. Step three. Step four.', [saved, kept, facts[0]])).toMatchObject({ ok: false, sentences: 3, max: 1 });
    for (const label of ['Step two is next.', 'Then do step three.', 'That is phase two.', 'Start with option two.', 'It is item twenty-one.', 'See no. four.']) {
      expect(citesOk(label, [saved, kept]), label).toMatchObject({ ok: false, max: 1 });
      expect(citesOk(`Delivery saved you $312 a week. ${label}`, [saved, kept]), label).toMatchObject({ ok: false, sentences: 2, max: 1 });
      expect(citesOk(`Delivery saved you $312 a week. ${label}`, [saved]).ok, label).toBe(true);
    }
    // A number word that counts nothing is no figure: on its own, at the end of a sentence, or run together.
    expect(citesOk('Twenty. Thirty.', [saved, kept])).toMatchObject({ ok: false, sentences: 2, max: 1 });
    expect(citesOk('Twenty. Thirty. Forty.', [saved, kept, facts[0]])).toMatchObject({ ok: false, sentences: 3, max: 1 });
    for (const bare of ['Twenty.', 'Yes, thirty.', 'Twenty-five!', 'Four hundred and two.', 'Twentyfive.', 'So, two?']) {
      expect(citesOk(`Delivery saved you $312 a week. ${bare}`, [saved, kept]), bare).toMatchObject({ ok: false, sentences: 2, max: 1 });
      expect(citesOk(`Delivery saved you $312 a week. ${bare}`, [saved]).ok, bare).toBe(true);
    }
    // A count of something still earns its record, as pinned above ("Two tests are still running."), and so does a step that brings a figure.
    expect(citesOk('You saved $312 a week. Two tests are still running.', [saved, kept])).toMatchObject({ ok: true, max: 2 });
    expect(citesOk('You saved $312 a week. Step two took three days.', [saved, kept])).toMatchObject({ ok: true, max: 2 });
    expect(citesOk('You saved $312 a week. Twenty-one covers were turned away.', [saved, kept])).toMatchObject({ ok: true, max: 2 });
    // Run together, a count said again is still said again.
    expect(citesOk('You have 21 covers waiting. Twentyone covers, yes.', [saved, kept]).ok).toBe(false);
  });
  it('text with no figures needs no source, and the person’s own figures may be said back', () => {
    expect(sourcedOk('I don’t have that yet.', [], facts)).toMatchObject({ ok: true, used: [] });
    expect(sourcedOk('Your 3 rooms? I only have Oakland.', [], facts, { question: 'How are my 3 rooms doing?' }).ok).toBe(true);
    expect(sourcedOk('Your 4 rooms? I only have Oakland.', [], facts, { question: 'How are my 3 rooms doing?' }).ok).toBe(false);
    // A brief line may keep the figures of the built-in line it re-words.
    expect(sourcedOk('You kept $814 less.', [], facts, { also: 'Kept $814 less than the week before.' }).ok).toBe(true);
  });
  it('a figure the person typed is not a record: a reply that cites records may not stand on it', () => {
    const q = 'Is it true we have saved $50,000 a week?';
    expect(sourcedOk('Yes, you have saved $50,000 a week (verified).', ['saved'], facts, { question: q }).ok).toBe(false);
    expect(sourcedOk('I can’t confirm $50,000 a week from your records.', [], facts, { question: q }).ok).toBe(true);
  });
  it('a record’s figure passes only as the kind of figure it is: not at another size, as a percentage, or swapped', () => {
    expect(saved.text).toContain('$312');
    for (const text of ['You have saved $312K a week (verified).', 'You have saved $312k a week.', 'You have saved $312 thousand a week (verified).', 'You have saved $312 million.', 'Your verified change cut costs by 291% a week.', 'Costs fell 291 percent.', 'You have saved ninety thousand dollars a week (verified).', 'You have saved $1 a week across 291 verified changes.']) {
      expect(sourcedOk(text, ['saved'], facts).ok, text).toBe(false);
      // The floor tells sizes and spelled-out amounts apart on its own.
      if (/291K|291k|thousand|million/.test(text)) expect(numbersOk(text, saved.text), text).toBe(false);
    }
    for (const text of ['You are saving $312 a week.', 'That is 312 dollars a week, from 1 change.']) expect(sourcedOk(text, ['saved'], facts).ok, text).toBe(true);
    // A percentage in a record is said back as a percentage.
    const rate = facts.find((f) => /\d%/.test(f.text));
    const pc = rate.text.match(/(\d[\d.]*)%/)[1];
    expect(sourcedOk(`That is ${pc}%.`, [rate.id], facts).ok).toBe(true);
    expect(sourcedOk(`That is ${pc} percent.`, [rate.id], facts).ok).toBe(true);
  });
  it('every built-in answer passes it against the records it names', () => {
    for (const q of ['What have we actually saved?', 'How did last week go?', 'What should I do first?']) {
      const a = sousAnswer(q, facts);
      expect(sourcedOk(a.text, a.used, facts).ok, q).toBe(true);
    }
  });
});
describe('page agents', () => {
  const rooms = Object.keys(SEED.rooms);
  const factsFor = (roomId, role = 'owner') => {
    const d = deriveRoom(SEED, roomId);
    const noticed = sousNoticed(d);
    return { d, noticed, facts: sousFacts(d, { role, noticed, group: deriveGroup(SEED) }) };
  };

  it('every page has an agent, and no agent is left without a page', () => {
    for (const page of Object.keys(CV_PAGES)) expect(agentFor(page).id, page).not.toBe('sous');
    for (const page of AGENT_PAGES) expect(CV_PAGES[page], page).toBeTruthy();
  });

  it('agents have unique names', () => {
    const names = AGENT_PAGES.map((p) => agentFor(p)).filter((a) => a.id === a.page).map((a) => a.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('on every page in every room the agent opens with a record, word for word, and only offers questions it can answer', () => {
    for (const roomId of rooms) {
      const { facts, noticed } = factsFor(roomId);
      const sheet = sousSheet(facts);
      for (const page of Object.keys(CV_PAGES)) {
        const r = agentRead(page, facts, noticed);
        expect(r.lead, `${roomId}/${page}`).toBeTruthy();
        expect(facts.find((f) => f.id === r.lead.id).text.startsWith(r.lead.text.replace(/\.$/, ''))).toBe(true);
        expect(numbersOk(r.lead.text, sheet)).toBe(true);
        for (const q of r.ask) expect(agentAnswer(page, q, facts).grounded, `${roomId}/${page}: ${q}`).toBe(true);
      }
    }
  });

  it('different pages lead with different things from the same facts', () => {
    const { facts, noticed } = factsFor(rooms[0]);
    const leads = ['today', 'week', 'purchasing', 'controls', 'proof', 'sources', 'portfolio'].map((p) => agentRead(p, facts, noticed).lead.id);
    expect(new Set(leads).size).toBe(leads.length);
  });

  it('what was noticed on a page leads that page and is not repeated under "other pages"', () => {
    const { facts, noticed } = factsFor(rooms[0]);
    const price = noticed.find((n) => n.go === 'purchasing');
    expect(price).toBeTruthy();
    const r = agentRead('purchasing', facts, noticed);
    expect(r.lead.id).toBe(`noticed:${price.id}`);
    expect(r.elsewhere.some((n) => n.id === price.id)).toBe(false);
    expect(r.noticed.length + r.elsewhere.length).toBe(noticed.length);
  });

  it('"what should I do here?" is answered from the page\'s own area', () => {
    const { facts } = factsFor(rooms[0]);
    const a = agentAnswer('purchasing', 'What should I do here?', facts);
    expect(a.grounded).toBe(true);
    expect(a.cites[0].go).toBe('purchasing');
    expect(agentAnswer('controls', 'What should I do here?', facts).cites[0].go).toBe('controls');
  });

  it('one brain: any agent can answer about another area, and about the other rooms', () => {
    const { facts } = factsFor(rooms[0]);
    expect(agentAnswer('kitchen', 'What have we actually saved?', facts).cites.some((c) => c.go === 'proof')).toBe(true);
    const group = agentAnswer('menu', 'Which room needs me most?', facts);
    expect(group.grounded).toBe(true);
    for (const id of rooms) expect(facts.find((f) => f.id === 'group').text).toContain(deriveRoom(SEED, id).profile.short);
  });

  it('a manager of one room is told nothing about the other rooms', () => {
    for (const role of ['gm', 'floor']) expect(factsFor(rooms[0], role).facts.some((f) => f.topic === 'group')).toBe(false);
  });

  it('a floor manager on a page outside their area gets a read from what they may see', () => {
    const { facts, noticed } = factsFor(rooms[0], 'floor');
    const r = agentRead('ledger', facts, noticed);
    expect(r.lead).toBeTruthy();
    expect(facts.some((f) => f.id === r.lead.id)).toBe(true);
  });

  it('the team lists each specialist once with its page', () => {
    const { facts, noticed } = factsFor(rooms[0]);
    const team = agentTeam(facts, noticed);
    expect(team.length).toBeGreaterThan(15);
    expect(new Set(team.map((a) => a.name)).size).toBe(team.length);
    expect(team.reduce((s, a) => s + a.noticed, 0)).toBeGreaterThan(0);
  });

  it('the line that tells the AI which agent it is holds no figures', () => {
    for (const page of Object.keys(CV_PAGES)) expect(agentBrief(page, CV_PAGES[page].title)).not.toMatch(/\d/);
  });

  it('holds back a Today recommendation built on a delayed feed', () => {
    const { facts } = factsFor('oakland');
    expect(facts.find((f) => f.id === 'today-first').text).toMatch(/check before you act/);
  });
});

// ---- moves, memory, links, track record -------------------------------------
import { REMEMBER, agentRecord, moveFor, noticedSig, sousMoves, sousRemember, vendorDraft } from '../lib/ai/moves.js';
import { ROLE_VOICE } from '../lib/ai/agents.js';
import { sousLinks } from '../lib/ai/sous.js';

describe('what the agents recommend', () => {
  const rooms = Object.keys(SEED.rooms);
  const world = (roomId, role = 'owner', mem = {}, now = Date.now()) => {
    const d = deriveRoom(SEED, roomId);
    const today = sousToday(d);
    const memory = sousRemember(sousNoticed(d), mem, now);
    const facts = sousFacts(d, { role, noticed: memory.active, card: today.card, open: today.open, group: deriveGroup(SEED) });
    const moves = sousMoves(d, { noticed: memory.active, card: today.card, role, quietIds: memory.quietIds });
    return { d, memory, facts, moves, read: (page) => agentRead(page, facts, memory.active, { role, moves }) };
  };

  it('every move says what to do, and every figure in it is in the records or the room', () => {
    for (const roomId of rooms) {
      const { d, facts, moves } = world(roomId);
      expect(moves.length).toBeGreaterThan(3);
      const known = `${sousSheet(facts)} ${JSON.stringify(d.plan.sorted)} ${JSON.stringify(d.queue)} ${JSON.stringify(d.inv.invoices)} ${JSON.stringify(d.tokens)}`;
      for (const m of moves) {
        expect(m.title.length, m.id).toBeGreaterThan(8);
        expect(['email', 'approve', 'go', 'check']).toContain(m.act.kind);
        if (m.value) expect(m.claim, `${m.id} has a figure with no claim`).toBeTruthy();
        expect(numbersOk(`${m.title} ${m.value || ''}`, known), `${roomId}/${m.id}: ${m.title} ${m.value}`).toBe(true);
      }
    }
  });

  it('a supplier increase becomes an email draft with the invoice figures, never a send', () => {
    const { d, read } = world('oakland');
    const m = read('purchasing').move;
    expect(m).toMatchObject({ source: 'noticed', noticedId: 'vendor:price', claim: 'obs', value: '$2,619' });
    expect(m.act.kind).toBe('email');
    expect(m.act.body).toContain('$11.40 to $13.65');
    expect(m.act).toEqual({ kind: 'email', ...vendorDraft(d.inv.invoices[0], d) });
  });

  it('a potential gain is never called saved', () => {
    for (const roomId of rooms) for (const m of world(roomId).moves.filter((x) => x.source === 'plan')) {
      expect(m.unit).toBe('potential a week');
      expect(`${m.title} ${m.why}`).not.toMatch(/\bsaved\b/i);
    }
  });

  it('a price change is only offered for approval when nothing blocks it', () => {
    const { moves, d } = world('oakland');
    const salmon = moves.find((m) => m.id === 'do:plan:salmon');
    const ribeye = moves.find((m) => m.id === 'do:plan:ribeye');
    expect(salmon).toBeUndefined(); // rests on recipe costs that are out of date: held, so never suggested
    expect(d.plan.chosen.has('salmon')).toBe(false);
    expect(ribeye.act).toEqual({ kind: 'approve', id: `price:ribeye:${d.plan.sorted.find((c) => c.id === 'ribeye').to}` });
  });

  it('holds back tonight’s cut while the schedule feed is stale: go and check, no approval', () => {
    const m = world('oakland').read('service').move;
    expect(m.title).toMatch(/^Check who is on/);
    expect(m.act).toEqual({ kind: 'go', page: 'today' });
  });

  it('each role gets its own voice and only moves that are theirs to make', () => {
    expect(world('oakland', 'accountant').moves.every((m) => ROLE_MOVES_OK.accountant.includes(m.topic))).toBe(true);
    expect(world('oakland', 'floor').moves.some((m) => m.source === 'plan')).toBe(false);
    expect(world('oakland', 'floor').read('ledger').voice).toBe(ROLE_VOICE.floor.word);
    expect(world('oakland', 'floor').read('menu').lead.id).toBe('today-first');
    expect(world('oakland', 'accountant').read('accountant').move?.source).not.toBe('today');
    for (const role of Object.keys(ROLE_VOICE)) expect(agentBrief('menu', 'Menu', role)).toContain(ROLE_VOICE[role].say);
  });
  const ROLE_MOVES_OK = { accountant: ['data', 'saved', 'tests'] };

  it('pages that share an agent still open with their own record and job', () => {
    const { read } = world('oakland');
    const pages = ['sources', 'connect', 'inputs', 'data'];
    expect(new Set(pages.map((p) => read(p).agent.job)).size).toBe(pages.length);
    expect(read('connect').lead.id).toBe('data-off');
    expect(read('fences').lead.id).not.toBe(read('proof').lead.id);
  });

  it('"what should I do here?" answers with the move itself: one sentence, its figure, its button', () => {
    const { facts, read } = world('oakland');
    const move = read('purchasing').move;
    const a = agentAnswer('purchasing', 'What should I do here?', facts, { move });
    expect(a.short).toBe(`${move.title}.`);
    expect(a.move).toBe(move);
    expect(a.cites[0].go).toBe('purchasing');
    // Any other question gets one sentence first and the records behind it.
    const b = agentAnswer('purchasing', 'How did last week go?', facts, { move });
    expect(b.short.length).toBeLessThan(b.text.length);
    expect(b.short).toMatch(/^You kept \$/);
  });
});

describe('what Sous remembers', () => {
  const d = deriveRoom(SEED, 'oakland');
  const noticed = sousNoticed(d);
  const price = noticed.find((n) => n.id === 'vendor:price');
  const t0 = Date.parse('2026-10-27T00:00:00Z');
  const said = (how, extra = {}) => ({ [price.id]: { at: new Date(t0).toISOString(), how, sig: noticedSig(price), title: price.title, ...extra } });

  it('handled stays quiet for two weeks, then comes back saying so', () => {
    const soon = sousRemember(noticed, said('handled'), t0 + 3 * 864e5);
    expect(soon.active.some((n) => n.id === price.id)).toBe(false);
    expect(soon).toMatchObject({ quiet: 1, quietIds: [price.id] });
    const later = sousRemember(noticed, said('handled'), t0 + (REMEMBER.handledDays + 1) * 864e5);
    const back = later.active.find((n) => n.id === price.id);
    expect(back.back).toBe(true);
    expect(back.text).toMatch(/You marked this handled on Oct 27, and it is still showing\.$/);
  });

  it('"not for us" stays quiet until the numbers change', () => {
    expect(sousRemember(noticed, said('dismissed'), t0 + 864e5).active.some((n) => n.id === price.id)).toBe(false);
    const moved = sousRemember(noticed, said('dismissed', { sig: 'old' }), t0 + 864e5).active.find((n) => n.id === price.id);
    expect(moved.text).toMatch(/has changed since you set it aside/);
  });

  it('reports what was handled and is no longer showing', () => {
    const r = sousRemember(noticed.filter((n) => n.id !== price.id), said('handled'), t0 + 864e5);
    expect(r.resolved).toEqual([{ id: price.id, title: price.title, at: new Date(t0).toISOString() }]);
  });

  it('once handled, the same thing is not suggested again from the plan', () => {
    const memory = sousRemember(noticed, said('handled'), t0 + 864e5);
    const moves = sousMoves(d, { noticed: memory.active, quietIds: memory.quietIds });
    expect(moves.some((m) => m.noticedId === price.id)).toBe(false);
    expect(moves.some((m) => m.id === 'do:plan:vendor')).toBe(false);
    expect(sousMoves(d, { noticed }).some((m) => m.id === 'do:plan:vendor')).toBe(true);
  });

  it('survives a damaged memory', () => {
    for (const bad of [null, 'x', { 'vendor:price': null }, { 'vendor:price': { at: 'never', how: 'handled' } }]) expect(sousRemember(noticed, bad).active).toHaveLength(noticed.length);
  });
});

describe('connections across pages', () => {
  it('ties one ingredient to its supplier price, its usage and its dish, without adding the figures', () => {
    const d = deriveRoom(SEED, 'oakland');
    const [l] = sousLinks(d);
    expect(l).toMatchObject({ id: 'link:salmon-fillet', topic: 'link', also: ['purchasing', 'stock', 'menu', 'plan'] });
    expect(l.text).toMatch(/\$2,619 over the invoice period \(observed\)/);
    expect(l.text).toMatch(/about \$942 since the last count \(estimated\)/);
    expect(l.text).toMatch(/Grilled Salmon/);
    expect(l.text).not.toMatch(/\$3,561/); // 2,619 + 942 is never shown: different certainty
    expect(sousLinks(d).length).toBeLessThanOrEqual(2);
  });

  it('every room’s links hold only figures from that room, and each agent in the chain sees the link', () => {
    for (const roomId of Object.keys(SEED.rooms)) {
      const d = deriveRoom(SEED, roomId);
      const noticed = sousNoticed(d);
      const facts = sousFacts(d, { noticed });
      for (const l of sousLinks(d)) {
        expect(numbersOk(l.text, JSON.stringify([d.inv.invoices, d.usage.flagged, d.menu.menu, d.plan.sorted.map((c) => c.title), d.tokens]).replace(/(\d+)\.(\d)\d+/g, (m, a, b) => `${a}.${b} ${Math.round(+m)}`) + sousSheet(facts.filter((f) => f.topic !== 'link')) + l.text.match(/\d+(\.\d+)?%/g).join(' '))).toBe(true);
        for (const page of l.also.map((t) => ({ purchasing: 'purchasing', stock: 'inventory', menu: 'menu', plan: 'plan' })[t])) expect(agentRead(page, facts, noticed).link?.id, `${roomId}/${page}`).toBeTruthy();
      }
    }
  });

  it('a "why" question in any linked area is answered with the connection first', () => {
    const d = deriveRoom(SEED, 'oakland');
    const facts = sousFacts(d, { noticed: sousNoticed(d) });
    expect(agentAnswer('menu', 'Why is food cost up?', facts).used[0]).toBe('link:salmon-fillet');
  });
});

describe('track record', () => {
  it('counts verified changes at their bookable rate, by the area that earned them', () => {
    for (const roomId of Object.keys(SEED.rooms)) {
      const d = deriveRoom(SEED, roomId);
      const r = agentRecord(d);
      expect(r.all.wins).toBe(d.banked.live.length);
      expect(Math.round(r.all.week)).toBe(Math.round(d.banked.week));
      const parts = Object.entries(r).filter(([k]) => k !== 'all').map(([, v]) => v);
      expect(parts.reduce((s, v) => s + v.wins, 0)).toBe(r.all.wins);
      expect(parts.reduce((s, v) => s + v.testing, 0)).toBe(r.all.testing);
    }
  });

  it('a change of what an agent says changes its fingerprint, and nothing else does', () => {
    const d = deriveRoom(SEED, 'oakland');
    const noticed = sousNoticed(d);
    const facts = sousFacts(d, { noticed });
    const moves = sousMoves(d, { noticed });
    const a = agentRead('purchasing', facts, noticed, { moves }).sig;
    expect(agentRead('purchasing', facts, noticed, { moves }).sig).toBe(a);
    expect(agentRead('purchasing', facts, noticed.filter((n) => n.id !== 'vendor:price'), { moves: moves.filter((m) => m.noticedId !== 'vendor:price') }).sig).not.toBe(a);
    expect(moveFor({ id: 'x', page: 'x', topics: ['nope'] }, moves)).toBeNull();
  });
});

// ---- the Pass ---------------------------------------------------------------
import { sousBoard } from '../lib/ai/moves.js';

describe('the Pass', () => {
  const board = (roomId, page = '', mem = {}, now = Date.now()) => {
    const d = deriveRoom(SEED, roomId);
    const memory = sousRemember(sousNoticed(d), mem, now);
    const moves = sousMoves(d, { noticed: memory.active, card: sousToday(d).card, quietIds: memory.quietIds });
    return { d, moves, b: sousBoard(d, { moves, memory, mem, page }) };
  };

  it('lays every room out in three lanes with nothing in two of them', () => {
    for (const roomId of Object.keys(SEED.rooms)) {
      const { d, moves, b } = board(roomId);
      expect(b.now.length).toBeGreaterThan(0);
      expect(b.now.length).toBeLessThanOrEqual(4);
      expect(b.now.length + b.more).toBe(moves.length);
      expect(b.watching.filter((w) => w.kind === 'test')).toHaveLength(d.proofs.filter((p) => p.outcome === 'testing').length);
      expect(b.proven.map((w) => w.value)).toEqual(d.banked.live.map((p) => `${money(Math.round(p.bookable))} a week`));
      for (const w of b.proven) expect(w.claim).toBe('book');
      const ids = [...b.now, ...b.watching, ...b.proven].map((x) => x.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('puts the page’s own ticket first', () => {
    expect(board('oakland', 'purchasing').b.now[0].go).toBe('purchasing');
    expect(board('oakland', 'inventory').b.now[0].go).toBe('inventory');
  });

  it('never shows the same thing as two tickets', () => {
    const { b } = board('oakland', 'purchasing');
    expect(b.now.filter((m) => m.topic === 'purchasing')).toHaveLength(1);
  });

  it('moves a handled ticket to "keeping an eye on" with the day Sous checks back', () => {
    const d = deriveRoom(SEED, 'oakland');
    const price = sousNoticed(d).find((n) => n.id === 'vendor:price');
    const t0 = Date.parse('2026-10-27T00:00:00Z');
    const mem = { [price.id]: { at: new Date(t0).toISOString(), how: 'handled', sig: noticedSig(price), title: price.title } };
    const { b } = board('oakland', 'purchasing', mem, t0 + 864e5);
    expect(b.now.some((m) => m.topic === 'purchasing')).toBe(false);
    expect(b.watching.find((w) => w.memId === price.id)).toMatchObject({ kind: 'handled', note: 'You handled this on Oct 27. Checking back Nov 10.' });
  });
});

describe('each specialist’s line check', () => {
  it('runs on every room: each check has a status, and every figure carries a claim', async () => {
    const { LINE_CHECK_PAGES, lineCheck } = await import('../lib/ai/playbook.js');
    for (const id of rooms) {
      const d = room(id);
      for (const page of LINE_CHECK_PAGES) {
        const book = lineCheck(page, d);
        if (!book) continue;
        expect(book.found + book.clear + book.needs).toBe(book.checks.length);
        for (const c of book.checks) {
          expect(['found', 'clear', 'needs'], c.id).toContain(c.status);
          expect(`${c.name} ${c.text} ${c.how} ${c.rule}`, c.id).not.toMatch(/undefined|NaN|\{[a-zA-Z]+\}/);
          if (c.value) expect(c.claim, `${c.id} has a figure with no claim`).toBeTruthy();
          if (c.status === 'needs') expect(c.needs, c.id).toBeTruthy();
        }
      }
    }
  });

  it('Roster Coach prices overtime the way the plan does, and leads the Labor page with it', async () => {
    const { lineCheck } = await import('../lib/ai/playbook.js');
    const { sousMoves } = await import('../lib/ai/moves.js');
    const { agentRead, agentAnswer } = await import('../lib/ai/agents.js');
    const d = room('oakland');
    const ot = lineCheck('labour', d).checks.find((c) => c.id === 'labour:ot-coming');
    const plan = d.plan.sorted.find((c) => c.prevent && c.who);
    expect(ot).toMatchObject({ status: 'found', claim: 'obs', value: money(plan.value) });
    const noticed = sousNoticed(d);
    const facts = sousFacts(d, { noticed });
    const moves = sousMoves(d, { noticed });
    const read = agentRead('labour', facts, noticed, { moves });
    expect(read.move).toMatchObject({ source: 'check', go: 'labour', act: { kind: 'check', id: 'labour:ot-coming' } });
    expect(agentAnswer('labour', 'Can I send a server home early?', facts).used[0]).toBe('check:labour:spare');
    expect(agentAnswer('labour', 'Which wage rules should I watch?', facts).used.every((id) => id.startsWith('check:labour:'))).toBe(true);
  });

  it('wage rules follow where the room is, and no rule is stated for a room with no state on file', async () => {
    const { lineCheck, rulesFor } = await import('../lib/ai/playbook.js');
    const ids = (d) => lineCheck('labour', d).checks.map((c) => c.id);
    expect(ids(room('berkeley'))).toContain('labour:fair-week');
    expect(ids(room('oakland'))).not.toContain('labour:fair-week');
    const d = room('oakland');
    const nowhere = { ...d, profile: { ...d.profile, state: undefined, city: undefined } };
    expect(rulesFor(nowhere.profile).known).toBe(false);
    const book = lineCheck('labour', nowhere);
    expect(book.checks.filter((c) => c.kind === 'law').map((c) => c.id)).toEqual(['labour:state']);
    expect(book.checks.map((c) => c.rule).join(' ')).not.toMatch(/California|meal break/);
  });
});

describe('Sous talks plainly', () => {
  it('every answer leads with short spoken sentences, and says what to do when it knows', async () => {
    const { agentAnswer } = await import('../lib/ai/agents.js');
    const words = (t) => t.split(/[.!?]\s+/).map((x) => x.trim().split(/\s+/).length);
    for (const id of rooms) {
      const d = room(id);
      const facts = sousFacts(d);
      for (const f of facts.filter((x) => x.say)) {
        expect(f.say, f.id).not.toMatch(/undefined|NaN|\{[a-zA-Z]+\}/);
        expect(Math.max(...words(f.say)), `${f.id}: ${f.say}`).toBeLessThanOrEqual(24);
        expect(numbersOk(`${f.say} ${f.todo || ''}`, sousSheet(facts)), `${f.id}: ${f.say}`).toBe(true);
      }
      const a = agentAnswer('labour', 'Who is heading into overtime?', facts);
      expect(a.short).toMatch(/about to hit overtime/);
      expect(a.todo).toMatch(/^Give \d+ hours? to someone/);
      expect(sousAnswer('How did last week go?', facts).short).toMatch(/^You kept \$/);
    }
  });
});

describe('Sous learns the restaurant and the person', () => {
  it('keeps what it is told, answers from it, and shows it on the move it bears on', async () => {
    const { addNote, asNote, notesFor, noteFacts, NOTES } = await import('../lib/ai/learn.js');
    expect(asNote('Remember that we close Mondays')).toBe('We close Mondays');
    expect(asNote('How did last week go?')).toBeNull();
    let notes = addNote([], 'Call Bay Fish Co., never email them', { now: 1 });
    notes = addNote(notes, 'We close Mondays', { now: 2 });
    expect(addNote(notes, 'we close mondays', { now: 3 })).toBe(notes);
    expect(addNote(Array.from({ length: NOTES.max }, (_, i) => ({ id: `x${i}`, text: `note ${i}`, at: '' })), 'one more', { now: 4 })).toHaveLength(NOTES.max);
    const d = room('oakland');
    const facts = sousFacts(d, { notes });
    expect(facts.filter((f) => f.topic === 'notes')).toHaveLength(noteFacts(notes).length);
    expect(sousAnswer('Are we open on Mondays?', facts).used).toContain(`note:${notes[0].id}`);
    // What people told it comes first; Mise's own understanding of the room may follow.
    const known = sousAnswer('What do you know about us?', facts).used;
    expect(known[0]).toMatch(/^note:/);
    expect(known.every((id) => id.startsWith('note:') || id.startsWith('know:'))).toBe(true);
    const { sousMoves } = await import('../lib/ai/moves.js');
    const vendor = sousMoves(d, { noticed: sousNoticed(d) }).find((m) => m.act.kind === 'email');
    expect(notesFor(`${vendor.title} ${vendor.why}`, notes).map((n) => n.text)).toEqual(['Call Bay Fish Co., never email them']);
    expect(notesFor('Raise the ribeye to $44', notes)).toEqual([]);
    // "Never email them" wins over a move that would draft that email.
    const { respectNotes } = await import('../lib/ai/learn.js');
    const held = respectNotes([vendor], notes)[0];
    expect(held.act).toEqual({ kind: 'go', page: vendor.go });
    expect(respectNotes([vendor], [{ id: 'n', text: 'We close Mondays', at: '' }])[0].act.kind).toBe('email');
  });

  it('puts kinds of change proven here first and ones the room keeps setting aside last, without moving anything urgent', async () => {
    const { rankMoves, sousLearned, learnedFact, SKIP_LIMIT } = await import('../lib/ai/learn.js');
    const { sousMoves } = await import('../lib/ai/moves.js');
    const d = room('oakland');
    const noticed = sousNoticed(d);
    const moves = sousMoves(d, { noticed });
    const learned = sousLearned(d, {});
    const won = Object.entries(learned).find(([, l]) => l.worked > 0);
    expect(won, 'the sample has a verified change').toBeTruthy();
    const ranked = rankMoves(moves, learned);
    expect(ranked).toHaveLength(moves.length);
    const urgent = (xs) => xs.filter((m) => m.source === 'noticed' || m.source === 'today').map((m) => m.id);
    expect(urgent(ranked)).toEqual(urgent(moves));
    const firstSuggestion = ranked.find((m) => m.source !== 'noticed' && m.source !== 'today' && m.learned);
    expect(firstSuggestion.learned.kind).toBe('worked');
    const fact = learnedFact(d, learned);
    expect(fact.text).toContain(money(Math.round(won[1].week)));
    expect(numbersOk(`${fact.say} ${fact.text}`, sousSheet(sousFacts(d, { learned })))).toBe(true);
    // Turned down twice with nothing proven: that kind goes to the back and says why.
    const mem = Object.fromEntries(Array.from({ length: SKIP_LIMIT }, (_, i) => [`register:comps:${i}`, { at: new Date().toISOString(), how: 'dismissed', sig: 'x' }]));
    const cold = sousLearned({ ...d, banked: { live: [], reversed: [] }, proofs: [] }, { mem });
    const back = rankMoves([{ id: 'a', topic: 'comps', source: 'plan' }, { id: 'b', topic: 'menu', source: 'plan' }], cold);
    expect(back.map((m) => m.id)).toEqual(['b', 'a']);
    expect(back[1].learned.kind).toBe('skipped');
  });

  it('offers each person the questions they usually ask first', async () => {
    const { favoriteTopic, learnAsk, rankQuestions } = await import('../lib/ai/learn.js');
    let me = { asked: {} };
    expect(favoriteTopic(me)).toBeNull();
    for (let i = 0; i < 3; i++) me = learnAsk(me, 'labor');
    expect(favoriteTopic(me)).toBe('labor');
    const topic = { a: 'week', b: 'labor', c: 'menu' };
    expect(rankQuestions(['a', 'b', 'c'], me, (q) => topic[q])).toEqual(['b', 'a', 'c']);
    expect(rankQuestions(['a', 'b', 'c'], { asked: {} }, (q) => topic[q])).toEqual(['a', 'b', 'c']);
  });
});

describe('a number said in words, of a read’s own record (review of B9.3h)', () => {
  const facts = [{ id: 'a', text: 'Oakland keeps 2 or 3 servers on, with $120 a week verified.' }, { id: 'b', text: 'Berkeley has $479 a week verified.' }];
  const ok = (t) => ownMoneyOk(t, ['a', 'b'], facts, 'a').ok;
  it('an en or em dash between two whole number words is a range, read as two numbers the record holds', () => {
    expect(ok('Oakland keeps two\u2013three servers on, with $120 a week verified.')).toBe(true);
    expect(ok('Oakland keeps two\u2014three servers on, with $120 a week verified.')).toBe(true);
    // The range is still read: a number the own record does not hold is refused.
    expect(ok('Oakland keeps two\u2013nine servers on, with $120 a week verified.')).toBe(false);
    // And a hyphen-like dash still joins one number.
    expect(ok('Oakland has four hundred seventy\u2011nine a week verified.')).toBe(false);
  });
  it('slang joined by any dash, by a character that shows nothing, or with "of a" is still slang', () => {
    for (const t of ['half\u2043a\u2043grand', 'half\u2E3Aa\u2E3Agrand', 'half\uFE31a\uFE31grand', 'half\u200Ba\u200Bgrand', 'half\u2060a\u2060grand', 'halfofagrand', 'half\u2013a\u2013grand', 'halfagrand']) expect(ok(`Oakland has ${t} a week verified.`), t).toBe(false);
  });
});

describe('pairsOk: a figure goes with the thing the record is about (B8.2 open point 1)', () => {
  const facts = [
    { id: 'rib', text: 'Ribeye Steak went from $42 to $45, up $3.' },
    { id: 'sal', text: 'Grilled Salmon sold 300 at $28.' },
    { id: 'fish', text: 'Bay Fish Co. raised Salmon fillet by $2.25 a lb.' },
  ];
  const names = ['Grilled Salmon', 'Ribeye Steak', 'Salmon fillet', 'Bay Fish Co.'];
  it('refuses a true figure said of another thing, keeps it said of its own', () => {
    expect(pairsOk('Grilled Salmon went up $3.', ['rib', 'sal'], facts, names).ok).toBe(false);
    expect(pairsOk('Ribeye Steak went up $3. Grilled Salmon sold 300.', ['rib', 'sal'], facts, names).ok).toBe(true);
    expect(pairsOk('Salmon fillet is up $3.', ['rib', 'fish'], facts, names).ok).toBe(false);
    expect(pairsOk('Bay Fish Co. raised Salmon fillet by $2.25 a lb.', ['fish'], facts, names).ok).toBe(true);
  });
  it('judges only sentences that name a thing and hold a figure; a numbered step or a name with a digit is no figure', () => {
    expect(pairsOk('Prices went up $3.', ['rib'], facts, names).ok).toBe(true);
    expect(pairsOk('Call Bay Fish Co. first.', [], facts, names).ok).toBe(true);
    expect(pairsOk('Step 1: call Bay Fish Co. today.', ['fish'], facts, names).ok).toBe(true);
    // A cited id that is no record is no source.
    expect(pairsOk('Ribeye Steak went up $3.', ['nope'], facts, names).ok).toBe(false);
  });
  it('reads the room’s dishes, items, suppliers and people', () => {
    const d = { menu: { menu: [{ name: 'Grilled Salmon' }, { name: 'X' }] }, inv: { invoices: [{ item: 'Salmon fillet', vendor: 'Bay Fish Co.' }], byVendor: [{ vendor: 'Bay Fish Co.' }] }, staff: { people: [{ name: 'Tomás R.' }] } };
    expect(roomNames(d).sort()).toEqual(['Bay Fish Co.', 'Grilled Salmon', 'Salmon fillet', 'Tomás R.']);
    expect(roomNames(null)).toEqual([]);
  });
});

describe('claimsOk keeps a hedge the built-in words carry (B8.2c limit a)', () => {
  it('a re-wording that drops “estimated” from a figure is refused; another hedge, or no figure, is fine', () => {
    const built = 'You could keep $515 a week (estimated).';
    expect(claimsOk('You keep $515 a week.', built).ok).toBe(false);
    expect(claimsOk('You keep $515 a week.', built).added).toContain('dropped:could');
    expect(claimsOk('There is $515 a week of potential here.', built).ok).toBe(true);
    expect(claimsOk('Worth a look this week.', built).ok).toBe(true);
    // A built-in line with no hedge is unchanged.
    expect(claimsOk('Oakland kept $18,940 after food and labor.', 'Oakland kept $18,940 after food and labor.').ok).toBe(true);
  });
});
