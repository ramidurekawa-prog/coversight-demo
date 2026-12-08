// The sales channels consultant (lib/ai/consult/channels.js): dine-in, takeout
// and the delivery apps, read from the room's own channel week first (one
// source: channelStats, channelsView, the packaging model and the plan's
// delivery candidate), questions only the person can answer, honest choices
// ending in a draft or a screen, a different pick for different answers, and a
// follow-up that reads the next week's sales by channel. Runs with no AI.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { CLAIMS, EFFORT, figuresIn, turnCorpus, validateConsultant, validateTurn } from '../lib/ai/consult/contract.js';
import { bagCardDraft, channels, directDraft, linkDraft, packingDraft, planDraft, readSlots } from '../lib/ai/consult/channels.js';
import { purchasing } from '../lib/ai/consult/purchasing.js';
import { converse, threadFacts } from '../lib/ai/converse.js';
import { sousFacts, sousNoticed } from '../lib/ai/sous.js';
import { applyInputs } from '../lib/data/apply.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveRoom } from '../lib/data/model.js';
import { channelsView, keptOf } from '../lib/data/page/channels.js';
import { SEED, buildSeed } from '../lib/data/seed.js';

const rooms = Object.keys(SEED.rooms);
const room = (id) => deriveRoom(SEED, id);
const factsOf = (d) => sousFacts(d, { noticed: sousNoticed(d) });
const oak = room('oakland');
const CONSULTANTS = [purchasing, channels];
const NOW = Date.parse('2026-12-03T06:00:00Z');

/** Oakland with this week's channel rows changed (the Data inputs way). */
const oakWith = (change) => {
  const rows = oak.room.channels.map((c) => ({ channel: c.name, sales: c.sales, orders: Math.round(c.sales / c.avg), refunds: c.refunds, fee_pct: c.fee * 100, ...(change[c.name] || {}) }));
  return deriveRoom(applyInputs(SEED, { oakland: { channels: { rows } } }), 'oakland');
};
/** A room on its own data (the empty-room test's way), with the given inputs. */
const own = (kinds = {}) => {
  const ds = buildSeed();
  ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  ds.proof = ds.proof.filter((p) => p.loc !== 'oakland');
  return deriveRoom(applyInputs(ds, { oakland: Object.fromEntries(Object.entries(kinds).map(([k, rows]) => [k, { rows, n: rows.length, date: '2026-11-30', label: 'test' }])) }), 'oakland');
};
/* Sales by channel typed in, with no app commission and no recipe costs: what each app leaves cannot be known. */
const partial = () => own({ channels: [{ channel: 'Dine-in', sales: 20000, orders: 400, refunds: 0 }, { channel: 'DoorDash', sales: 3000, orders: 75, refunds: 120 }] });

/** Talk a script through converse(); each turn is checked the way the engine checks it before the person sees it. */
function talk(d, script, ctx = {}) {
  let thread = ctx.thread || null;
  const turns = [];
  for (const input of script) {
    const r = converse(d, thread, input, { consultants: CONSULTANTS, now: NOW, ...ctx });
    const facts = [...factsOf(d), ...channels.facts(d), ...purchasing.facts(d, {}), ...threadFacts(r.thread), ...threadFacts(thread)];
    turns.push({ input, turn: r.turn, corpus: turnCorpus(facts, r.turn) });
    thread = r.thread;
  }
  return { thread, turns };
}
const spoken = (turn) => [turn.say, turn.detail, turn.ask?.text, turn.recommend?.why, ...(turn.options || []).flatMap((o) => [o.title, o.say, o.tradeoff, o.proves])].filter(Boolean);
const strayFigures = ({ turn, corpus }) => spoken(turn).flatMap(figuresIn).filter((n) => !figuresIn(corpus).includes(n));

describe('the channels consultant keeps the contract', () => {
  it('passes the validator on every room, on a room with missing data and on a room with no channels', () => {
    for (const id of rooms) {
      const d = room(id);
      expect(validateConsultant(channels, d, { facts: factsOf(d) }), id).toEqual([]);
    }
    expect(validateConsultant(channels, partial(), { facts: factsOf(partial()) })).toEqual([]);
    expect(validateConsultant(channels, own(), { facts: factsOf(own()) })).toEqual([]);
  });
  it('the validator catches a made-up figure', () => {
    const bad = { ...channels, options: (d, c, s) => channels.options(d, c, s).map((o, i) => (i ? o : { ...o, say: 'Guests pay $4,321 more on the apps elsewhere.' })) };
    expect(validateConsultant(bad, oak, { facts: factsOf(oak) }).join(' ')).toMatch(/figure not in the facts/);
  });
  it('knows its own messages and leaves others alone', () => {
    for (const m of ['How can I save money on delivery and takeout?', 'Is DoorDash worth it?', 'What does packaging cost us per order?', 'Should I raise prices on Uber Eats?', 'The app commission is killing us']) expect(channels.matches(m), m).toBeGreaterThanOrEqual(0.5);
    for (const m of ['Can you scan for better supplier options?', 'Who is heading into overtime?', 'Why is the grill slow?']) expect(channels.matches(m), m).toBe(0);
  });
  it('never reads what other restaurants charge: channels is a price-setting lever', () => {
    const src = readFileSync(new URL('../lib/ai/consult/channels.js', import.meta.url), 'utf8');
    expect(src).not.toMatch(/from '\.\.\/network\.js'|playbook\(|shareable\(/);
  });
});

describe('diagnose: the channel week first, one source for every figure', () => {
  const dx = channels.diagnose(oak, { facts: factsOf(oak) });
  const v = channelsView(oak);
  it('leads with what delivery keeps against dine-in and what the apps took, from the model', () => {
    expect(dx.lead.id).toBe('gap');
    expect(dx.lead.say).toBe(`Delivery keeps ${keptOf(v.del)} of every $1, and dine-in keeps ${keptOf(v.dine)}. The apps took about $2,759 in fees last week.`);
    // App fees are the price of those orders, not a saving: the stake is the largest thing the room can act on (refunds, from its records).
    expect(dx.lead.stake).toEqual({ value: oak.chan.deliveryRefunds, unit: 'a week', claim: 'obs' });
    expect(dx.lead.stake.value).not.toBe(oak.chan.delivery.reduce((s, c) => s + c.fees, 0));
    expect(dx.clear).toBe(false);
  });
  it('the delivery menu is the plan’s own candidate, estimated', () => {
    const m = dx.findings.find((f) => f.id === 'markup');
    expect(m.stake).toEqual({ value: oak.candidates.find((c) => c.id === 'delivery').value, unit: 'a week', claim: 'est' });
    expect(dx.findings.find((f) => f.id === 'pack-use').stake.value).toBeCloseTo(oak.pack.use.week);
    expect(dx.findings.find((f) => f.id === 'refunds').stake.value).toBe(oak.chan.deliveryRefunds);
  });
  it('says what it cannot see: packaging priced from typical prices, and app orders by hour', () => {
    expect(dx.needs.join(' ')).toMatch(/packaging invoice lines/);
    expect(dx.needs.join(' ')).toMatch(/Orders by hour for each app/);
  });
  it('a room with app sales but no commission leads with what it needs, never a guess', () => {
    const p = channels.diagnose(partial(), { facts: factsOf(partial()) });
    expect(p.lead.id).toBe('costs');
    expect(p.lead.stake).toBeUndefined();
    expect(p.needs[0]).toMatch(/commission.*recipe costs/);
    expect(p.findings.find((f) => f.id === 'gap')).toBeUndefined();
    expect(channels.facts(partial()).map((f) => f.text).join(' ')).toMatch(/What it takes and what it leaves you are not known yet/);
  });
  it('a room with no channel week asks for one and stays quiet', () => {
    const e = channels.diagnose(own(), {});
    expect(e).toMatchObject({ findings: [], lead: null, clear: true });
    expect(e.needs[0]).toMatch(/Sales by channel/);
    expect(channels.options(own(), {}, {})).toEqual([]);
  });
});

describe('questions only the person can answer', () => {
  it('asks about app prices, a direct link, who packs and the app plan, each with quick answers and no figures', () => {
    const qs = channels.questions(oak, { facts: factsOf(oak) }, {});
    expect(qs.map((q) => q.id)).toEqual(['markup', 'direct', 'packer', 'plan']);
    for (const q of qs) {
      expect(q.answers.length).toBeGreaterThanOrEqual(2);
      expect(q.answers.length).toBeLessThanOrEqual(4);
      expect(q.why).toBeTruthy();
      expect(q.ask).not.toMatch(/\d/);
    }
  });
  it('skips what the data settles: no refunds, no packer question; no known costs, no price or plan question', () => {
    const noRefunds = oakWith({ DoorDash: { refunds: 0 }, 'Uber Eats': { refunds: 0 }, Takeout: { refunds: 0 } });
    expect(channels.questions(noRefunds, {}, {}).map((q) => q.id)).not.toContain('packer');
    expect(channels.questions(partial(), {}, {}).map((q) => q.id)).toEqual(['direct', 'packer']);
  });
  it('typed answers find the right quick answer', () => {
    const [markup] = channels.questions(oak, {}, {});
    const pick = (t) => converse(oak, talk(oak, ['How can I save money on delivery?']).thread, t, { consultants: CONSULTANTS, now: NOW }).thread.slots.markup;
    expect(pick('no, the same')).toBe('same');
    expect(pick('yes they are higher')).toBe('higher');
    expect(pick('they are the same and I would rather keep it the same')).toBe('keep');
    expect(markup.note('keep')).toBe('We want app prices to stay the same as the dining room');
  });
});

describe('options with honest tradeoffs', () => {
  const opts = channels.options(oak, {}, {});
  it('3 to 5 choices, each with a downside, an effort, a risk with a reason, a proof and a real act', () => {
    expect(opts.length).toBeGreaterThanOrEqual(3);
    expect(opts.length).toBeLessThanOrEqual(5);
    for (const o of opts) {
      expect(o.tradeoff, o.id).toBeTruthy();
      expect(EFFORT).toContain(o.effort);
      expect(o.risk.why).toBeTruthy();
      expect(o.proves).toBeTruthy();
      if (o.stake) expect(CLAIMS).toContain(o.stake.claim);
      expect(['email', 'approve', 'go', 'check']).toContain(o.act.kind);
    }
  });
  it('the delivery menu goes to the plan’s own approval screen; pausing says plainly it cannot be measured', () => {
    expect(opts.find((o) => o.id === 'markup').act).toEqual({ kind: 'go', page: 'finding', goId: 'delivery' });
    const pause = channels.options(oak, {}, { markup: 'same', plan: 'lower' }).find((o) => o.id === 'pause');
    expect(pause.testable).toBe(false);
    expect(pause.proves).toMatch(/cannot measure/);
    expect(pause.stake).toBeUndefined();
  });
  it('what an order moved to pickup keeps is the model’s per-order figures, modeled', () => {
    const v = channelsView(oak);
    const take = v.groups.find((g) => g.k === 'take');
    expect(opts.find((o) => o.id === 'direct-setup').stake).toEqual({ value: take.left - v.del.left, unit: 'for every order that moves', claim: 'mod' });
  });
  it('drafts carry the room’s own figures only, and no app rate is ever typed in', () => {
    const ue = oak.chan.delivery.find((c) => c.k === 'ue');
    expect(planDraft(oak, ue).body).toContain('show 30% of each sale going to Uber Eats');
    for (const dr of [bagCardDraft(oak), linkDraft(oak), directDraft(oak), directDraft(oak, true), packingDraft(oak)]) expect(dr.body, dr.subject).not.toMatch(/\d/);
  });
  it('different answers lead to a different pick', () => {
    const rec = (slots) => channels.recommend(channels.options(oak, {}, slots), slots).id;
    expect(rec({ markup: 'same' })).toBe('markup');
    expect(rec({ markup: 'keep', direct: 'yes' })).toBe('direct');
    expect(rec({ markup: 'higher', direct: 'no', packer: 'anyone' })).toBe('refunds');
    expect(rec({ markup: 'higher', direct: 'no', packer: 'one', plan: 'top' })).toBe('plan');
    expect(rec({ markup: 'keep', direct: 'no', packer: 'one' })).toBe('packaging');
    expect(channels.options(oak, {}, { markup: 'higher' }).map((o) => o.id)).not.toContain('markup');
  });
  it('a room with missing data is told to add each app’s cut first', () => {
    const p = channels.options(partial(), {}, {});
    expect(p.map((o) => o.id)).toEqual(['fees', 'direct-setup', 'refunds']);
    expect(channels.recommend(p, {}).id).toBe('fees');
    expect(p.find((o) => o.id === 'fees').act).toEqual({ kind: 'go', page: 'inputs' });
  });
});

describe('a whole conversation on the Oakland sample', () => {
  const script = ['How can I save money on delivery?', 'Why?', 'no, the same', 'yes, on our own website', 'whoever is free', 'your pick', 'I did it', 'Did it work?'];
  const { thread, turns } = talk(oak, script);
  it('every turn is fit to show: no stray figure, short spoken sentences, nothing dropped', () => {
    for (const t of turns) {
      expect(strayFigures(t), t.input).toEqual([]);
      expect(validateTurn(t.turn, t.corpus), t.input).toEqual([]);
      expect(t.turn.dropped, t.input).toBeUndefined();
      expect(t.turn.area).toBe('channels');
    }
  });
  it('walks diagnose, ask, options, plan and follow, and picks the delivery menu for same prices', () => {
    expect(turns.map((t) => t.turn.stage)).toEqual(['ask', 'ask', 'ask', 'ask', 'options', 'plan', 'follow', 'follow']);
    expect(turns[1].turn.say).toMatch(/guest who picks delivery is not paying for it/);
    expect(turns[4].turn.recommend.id).toBe('markup');
    expect(turns[5].turn.act).toEqual({ kind: 'go', page: 'finding', goId: 'delivery' });
    expect(turns[7].turn.check.status).toBe('waiting');
    expect(thread.told.map((x) => x.id)).toEqual(['markup', 'direct', 'packer']);
    expect(turns[3].turn.remember).toMatch(/^Guests can order pickup from us directly/);
  });
  it('the notebook answers a question it already knows', () => {
    const notes = [{ id: 'n1', text: 'We want app prices to stay the same as the dining room' }];
    const first = converse(oak, null, 'How can I save money on delivery?', { consultants: CONSULTANTS, now: NOW, notes });
    expect(first.turn.ask.id).toBe('direct');
    expect(first.thread.slots.markup).toBe('keep');
  });
  it('a supplier question mid-thread moves to purchasing', () => {
    const r = converse(oak, talk(oak, script.slice(0, 3)).thread, 'Can you scan for better supplier options?', { consultants: CONSULTANTS, now: NOW });
    expect(r.turn.area).toBe('purchasing');
  });
});

describe('a conversation on a room with missing data', () => {
  const d = partial();
  const { turns } = talk(d, ['Is DoorDash worth it?', 'not sure', 'the cooks', 'ok', 'I did it', 'Did it work?']);
  it('asks for what it needs, offers the data step first, and never shows a figure it does not have', () => {
    for (const t of turns) {
      expect(strayFigures(t), t.input).toEqual([]);
      expect(validateTurn(t.turn, t.corpus), t.input).toEqual([]);
    }
    expect(turns[0].turn.say).toMatch(/not what each app charges you/);
    expect(turns[0].turn.needs.join(' ')).toMatch(/commission/);
    expect(turns[2].turn.recommend.id).toBe('fees');
    expect(turns[3].turn.act).toEqual({ kind: 'go', page: 'inputs' });
    expect(turns[5].turn.check.status).toBe('waiting');
    expect(turns[5].turn.act).toEqual({ kind: 'go', page: 'inputs' });
  });
});

describe('follow-up reads the next week’s sales by channel', () => {
  const v = channelsView(oak);
  it('a delivery menu shows in what a delivery order leaves', () => {
    const chosen = { kind: 'markup', item: 'What it left', price: Math.round(v.del.left * 100) / 100, unit: 'delivery order' };
    expect(channels.followUp(oak, {}, {}, chosen).check.status).toBe('waiting');
    const after = oakWith({ DoorDash: { sales: 8613 }, 'Uber Eats': { sales: 2937 } });
    const fu = channels.followUp(after, {}, {}, chosen);
    expect(fu.check.status).toBe('worked');
    expect(fu.stake.claim).toBe('mod');
    expect(fu.say).toMatch(/up from \$16\.05/);
  });
  it('a smaller plan shows as the new rate on the statement, with what it saves', () => {
    const ue = oak.chan.delivery.find((c) => c.k === 'ue');
    const chosen = { kind: 'plan', item: "Uber Eats's cut", vendor: 'Uber Eats', price: Math.round(ue.fees), unit: 'week', rate: ue.fee };
    expect(channels.followUp(oak, {}, {}, chosen).check.status).toBe('waiting');
    const fu = channels.followUp(oakWith({ 'Uber Eats': { fee_pct: 25 } }), {}, {}, chosen);
    expect(fu.check.status).toBe('worked');
    expect(fu.stake).toEqual({ value: expect.closeTo(0.05 * 2670, 6), unit: 'a week', claim: 'obs' });
  });
  it('refunds that went down worked; ones that went up are worse', () => {
    const chosen = { kind: 'refunds', item: 'App refunds', price: Math.round(oak.chan.deliveryRefunds), unit: 'week' };
    expect(channels.followUp(oakWith({ DoorDash: { refunds: 120 } }), {}, {}, chosen).check.status).toBe('worked');
    expect(channels.followUp(oakWith({ DoorDash: { refunds: 600 } }), {}, {}, chosen).check.status).toBe('worse');
  });
  it('once the app costs are in, it goes back to the choices', () => {
    const fu = channels.followUp(oak, {}, {}, { kind: 'fees', item: 'What each app charges' });
    expect(fu).toMatchObject({ check: { status: 'worked' }, reopen: true });
    expect(channels.followUp(partial(), {}, {}, { kind: 'fees' }).check.status).toBe('waiting');
  });
});

/* ------------------------------------------------------------------ graded conversations that went wrong, now scripted */

describe('graded: a channels consultant’s answers, turn by turn', () => {
  const v = channelsView(oak);
  const moreDirect = v.groups.find((g) => g.k === 'take').left - v.del.left;
  const ok = (turns) => turns.forEach((t) => {
    expect(strayFigures(t), JSON.stringify(t.input)).toEqual([]);
    expect(validateTurn(t.turn, t.corpus), JSON.stringify(t.input)).toEqual([]);
  });

  it('pushback on app prices is answered once: the dining room stays the same, and the thread stays on delivery', () => {
    const { thread, turns } = talk(oak, ['Is DoorDash worth it?', 'that won\'t work here because our regulars will just go to the place down the street if we charge more', 'no we only do the apps', 'we have a packer at expo']);
    ok(turns);
    expect(turns.map((t) => t.turn.area)).toEqual(['channels', 'channels', 'channels', 'channels']);
    expect(turns[1].turn.say).toBe(`Your dining room prices stay the same. Only app guests see the change, and some of them switch to pickup, which leaves you $${moreDirect.toFixed(2)} more an order.`);
    // A worry is not a wish: nothing about keeping prices goes to the notebook.
    expect(turns[1].turn.remember).toBeUndefined();
    expect(thread.slots).toMatchObject({ markup: 'keep', direct: 'no', packer: 'one' });
    // The delivery menu stays on the table, but it is not pushed on an owner who worried about it.
    expect(turns[3].turn.options.map((o) => o.id)).toContain('markup');
    expect(turns[3].turn.recommend.id).not.toBe('markup');
    expect(channels.questions(oak, {}, {})[0].answers.find((a) => a.id === 'keep').words.some((w) => w.test('our regulars will go elsewhere'))).toBe(true);
  });

  it('not knowing app prices means look first: check three dishes before any delivery menu test', () => {
    const { thread, turns } = talk(oak, ['Is DoorDash worth it?', 'idk, we\'ve used doordash forever, never looked', 'no', 'whoever']);
    ok(turns);
    expect(thread.slots.markup).toBe('unsure');
    const last = turns.at(-1).turn;
    expect(last.options.map((o) => o.id).slice(0, 2)).toEqual(['check-prices', 'markup']);
    expect(last.recommend.id).toBe('check-prices');
    expect(last.recommend.why).toMatch(/If they match, a delivery menu could be worth about \$371 a week/);
    const check = last.options[0];
    expect(check).toMatchObject({ effort: 'a few minutes', act: { kind: 'go', page: 'channels' } });
    // A reply that answers nothing is read as not knowing, and gets the same first step.
    for (const slots of [{ markup: 'unsure' }, { markup: 'we just signed up with whatever they gave us' }, {}]) expect(channels.recommend(channels.options(oak, {}, slots), slots, oak, {}).id).toBe('check-prices');
    expect(channels.followUp(oak, {}, {}, { kind: 'check-prices' }).check.status).toBe('unknown');
  });

  it('a late answer to an earlier question fills that question, and the options follow it', () => {
    const { thread, turns } = talk(oak, ['How can I make delivery pay better?', 'no the same', 'kinda', 'what do you mean', 'yeah we have toast online ordering i think']);
    ok(turns);
    expect(thread.slots.direct).toBe('unsure');
    expect(readSlots(thread.slots)).toMatchObject({ direct: 'yes' });
    expect(readSlots(thread.slots).packer).toBeUndefined();
    const last = turns.at(-1).turn;
    expect(last.say).toMatch(/^Good to know: guests can order pickup from us directly\./);
    expect(last.remember).toMatch(/^Guests can order pickup from us directly/);
    expect(last.options.map((o) => o.id)).toContain('direct');
    expect(last.options.map((o) => o.id)).not.toContain('direct-setup');
    // "Kinda", "not really" or "they call in" on direct ordering is not knowing.
    const direct = channels.questions(oak, {}, {}).find((q) => q.id === 'direct');
    for (const t of ['kinda', 'not really', 'they can call in']) expect(direct.answers.find((a) => a.id === 'unsure').words.some((w) => w.test(t)), t).toBe(true);
  });

  it('the people who really pack bags are heard: servers, the host, the bartender, no one, the guys on the line', () => {
    const packer = channels.questions(oak, {}, {}).find((q) => q.id === 'packer');
    const heard = (t) => readSlots({ packer: t }).packer;
    for (const t of ['servers', 'the host', 'bartender', 'no one really', 'nobody', 'depends who is on']) expect(heard(t), t).toBe('anyone');
    for (const t of ['the guys on the line usually, or whoever', 'line cooks']) expect(heard(t), t).toBe('cooks');
    expect(packer.answers.length).toBe(3);
    const { turns } = talk(oak, ['How can I make delivery pay better?', 'the same', 'no', 'the guys on the line usually, or whoever']);
    ok(turns);
    expect(turns.at(-1).turn.area).toBe('channels');
    expect(turns.at(-1).turn.recommend.id).toBe('markup');
  });

  it('"should I drop Uber Eats?" is answered from that app’s own record, never the general answer', () => {
    const ue = oak.chan.delivery.find((c) => c.k === 'ue');
    const dd = oak.chan.delivery.find((c) => c.k !== 'ue' && c.per100 != null);
    const { turns } = talk(oak, ['Should I drop Uber Eats?']);
    ok(turns);
    expect(turns[0].turn.area).toBe('channels');
    expect(turns[0].turn.say).toBe(`Uber Eats keeps you ${keptOf(ue)} of every $1, before staff pay. Dropping it gives up those orders unless guests switch to pickup.`);
    expect(turns[0].turn.detail).toContain(`about $${Math.round((ue.sales * ue.per100) / 100).toLocaleString('en-US')} a week before staff pay`);
    // Asked again with the choices up: that app's record, and pausing at the rush over dropping it.
    const mid = talk(oak, ['How can I make delivery pay better?', 'the same', 'no', 'whoever', 'should I just get rid of doordash entirely?']);
    ok(mid.turns);
    const last = mid.turns.at(-1).turn;
    expect(last.area).toBe('channels');
    expect(last.say).toMatch(new RegExp(`^${dd.name} keeps you ${keptOf(dd)} of every \\$1`));
    expect(`${last.say} ${last.detail}`).not.toMatch(/ribeye|elasticity|old engine/i);
    expect(last.recommend.id).toBe('pause');
    expect(last.options.map((o) => o.id)).toEqual(expect.arrayContaining(['plan', 'pause']));
    expect(channels.matches('should I just get rid of doordash entirely?')).toBeGreaterThanOrEqual(0.5);
  });

  it('the bag card is never the default: the link goes where your own guests look, and a warning from an app takes the card away', () => {
    const own = channels.options(oak, {}, { markup: 'same', direct: 'yes' });
    expect(own.map((o) => o.id)).toContain('direct');
    expect(own.map((o) => o.id)).not.toContain('bag-card');
    const link = own.find((o) => o.id === 'direct');
    expect(link.risk.level).toBe('low');
    expect(link.act.body).toMatch(/receipt/);
    expect(link.act.body).not.toMatch(/card in every/);
    // Only once the room says its terms allow it, and then at medium risk.
    const allowed = channels.options(oak, { notes: [{ text: 'DoorDash says bag cards are fine for us' }] }, { markup: 'higher', direct: 'yes' });
    const card = allowed.find((o) => o.id === 'bag-card');
    expect(card.risk).toEqual({ level: 'medium', why: 'Each app has rules about cards that send guests elsewhere. Check your merchant terms first.' });
    // "We tried a bag card and DoorDash flagged us": heard, noted for good, and the card is gone even if a note once allowed it.
    const { turns } = talk(oak, ['How can I make delivery pay better?', 'we tried a bag card and doordash flagged us']);
    ok(turns);
    expect(turns[1].turn.say).toBe('Got it. Then I will not suggest cards in the app bags.');
    expect(turns[1].turn.remember).toBe('A delivery app warned us about cards in its bags');
    const notes = [{ text: 'DoorDash says bag cards are fine for us' }, { text: 'A delivery app warned us about cards in its bags' }];
    expect(channels.options(oak, { notes }, { markup: 'higher', direct: 'yes' }).map((o) => o.id)).not.toContain('bag-card');
  });

  it('a smaller plan is worth so much a point: computed, so modeled, never "from your records"', () => {
    const plan = channels.options(oak, {}, { markup: 'same' }).find((o) => o.id === 'plan');
    expect(plan.stake.claim).toBe('mod');
  });

  it('different prices on each app keep a delivery menu for the app still priced like the dining room', () => {
    const { turns } = talk(oak, ['How can I make delivery pay better?', 'a bit higher on doordash, same on uber', 'yes', 'servers']);
    ok(turns);
    expect(turns[1].turn.say).toBe('Got it: higher on DoorDash, the same on Uber Eats.');
    expect(turns[1].turn.remember).toBeUndefined();
    const last = turns.at(-1).turn;
    expect(last.options.map((o) => o.id)).toContain('markup-app');
    expect(last.options.map((o) => o.id)).not.toContain('markup');
    expect(last.options.find((o) => o.id === 'markup-app').title).toBe('Price the Uber Eats menu like your DoorDash one');
    expect(last.recommend.id).toBe('markup-app');
  });

  it('a range that can lose money says so in words, with no minus sign', () => {
    const cand = oak.candidates.find((c) => c.id === 'delivery');
    const m = channels.diagnose(oak, { facts: factsOf(oak) }).findings.find((f) => f.id === 'markup');
    expect(cand.lo).toBeLessThan(0);
    expect(m.detail).toMatch(new RegExp(`^If many guests stop ordering it could lose about \\$${Math.round(Math.abs(cand.lo))} a week\\. If they keep ordering it could be worth up to \\$${Math.round(cand.hi)}\\.`));
    expect(m.detail).not.toMatch(/−|-\$/);
    const fact = channels.facts(oak).find((f) => f.id === 'chan:markup');
    expect(fact.text).toContain(`about $${Math.round(Math.abs(cand.lo))} a week`);
    expect(fact.text).not.toMatch(/−/);
  });
});
