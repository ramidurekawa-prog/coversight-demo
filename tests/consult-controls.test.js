// The giveaways consultant (lib/ai/consult/controls.js): comps, discounts and
// cancelled cooked orders, read from the register first, people handled as
// patterns (never named outside a private draft for a role that may see
// names), a different pick for different answers, and a follow-up that reads
// the register again. Runs with no AI.
import { describe, expect, it } from 'vitest';

import { can } from '../lib/auth/roles.js';
import { CLAIMS, EFFORT, figuresIn, turnCorpus, validateConsultant, validateTurn } from '../lib/ai/consult/contract.js';
import { controls, policyDraft, reasonShare, talkDraft } from '../lib/ai/consult/controls.js';
import { purchasing } from '../lib/ai/consult/purchasing.js';
import { answerHit, converse, threadFacts } from '../lib/ai/converse.js';
import { sousFacts, sousNoticed } from '../lib/ai/sous.js';
import { applyInputs } from '../lib/data/apply.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveRoom, money, staffStats } from '../lib/data/model.js';
import { SEED, buildSeed } from '../lib/data/seed.js';

const rooms = Object.keys(SEED.rooms);
const room = (id) => deriveRoom(SEED, id);
const factsOf = (d) => sousFacts(d, { noticed: sousNoticed(d) });
const oak = room('oakland');
const bk = room('berkeley');
const wc = room('walnut');
const CONSULTANTS = [purchasing, controls];
const NOW = Date.parse('2026-12-03T06:00:00Z');
/** Every person's name in a room's register (none may show outside a private draft). */
const names = (d) => d.staff.people.map((p) => p.name);
/** A room with no data of its own (the empty-room test's way). */
const blank = () => {
  const ds = buildSeed();
  ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  ds.proof = ds.proof.filter((p) => p.loc !== 'oakland');
  return deriveRoom(ds, 'oakland');
};

/** Talk a script through converse(); each step is checked like the engine would before the person sees it. */
function talk(d, script, ctx = {}) {
  let thread = null;
  const turns = [];
  for (const input of script) {
    const r = converse(d, thread, input, { consultants: CONSULTANTS, now: NOW, ...ctx });
    const facts = [...(ctx.facts || factsOf(d)), ...controls.facts(d), ...threadFacts(r.thread)];
    turns.push({ input, turn: r.turn, corpus: turnCorpus(facts, r.turn) });
    thread = r.thread;
  }
  return { thread, turns };
}
const spokenFigures = ({ turn, corpus }) => [turn.say, turn.detail, turn.ask?.text, turn.recommend?.why, ...(turn.options || []).flatMap((o) => [o.title, o.say, o.tradeoff, o.proves])].filter(Boolean).flatMap(figuresIn).filter((n) => !figuresIn(corpus).includes(n));

describe('the giveaways consultant keeps the contract', () => {
  it('passes the validator on every room, for a manager and for a role that may not see names', () => {
    for (const id of rooms) {
      const d = room(id);
      expect(validateConsultant(controls, d, { facts: factsOf(d), role: 'gm' }), id).toEqual([]);
      expect(validateConsultant(controls, d, { facts: factsOf(d), role: 'accountant' }), `${id} accountant`).toEqual([]);
    }
    expect(validateConsultant(controls, blank(), { facts: factsOf(blank()) })).toEqual([]);
  });
  it('knows its own messages and leaves others alone', () => {
    expect(controls.matches('How can I save money on comps and voids?')).toBeGreaterThanOrEqual(0.5);
    expect(controls.matches('Is someone giving away free drinks?')).toBeGreaterThanOrEqual(0.5);
    expect(controls.matches('Should we need a manager code for discounts?')).toBeGreaterThanOrEqual(0.5);
    expect(controls.matches('How can I save money on giveaways?')).toBeGreaterThanOrEqual(0.5);
    expect(controls.matches('Can you scan for better supplier options?')).toBe(0);
    expect(controls.matches('Who is heading into overtime?')).toBe(0);
    expect(controls.matches('I want to compare suppliers')).toBe(0);
  });
});

describe('diagnose: the register first, one source for every figure', () => {
  it('Oakland leads with the cancelled-orders pattern at the model’s own weekly figure, observed', () => {
    const dx = controls.diagnose(oak, { facts: factsOf(oak) });
    expect(dx.lead.id).toBe('pattern:postVoid');
    expect(dx.lead.say).toMatch(/^One server cancels cooked orders about 4 times as often as the rest of the room\./);
    expect(dx.lead.stake.claim).toBe('obs');
    // The same figure as the plan's candidate and the Giveaways page (excess over 28 days, a quarter a week).
    expect(dx.lead.stake.value).toBeCloseTo(oak.candidates.find((c) => c.id === 'voids').value);
    expect(dx.lead.stake.value).toBeCloseTo(oak.staff.types.postVoid.excess / 4);
    expect(dx.clear).toBe(false);
    expect(dx.needs.join(' ')).toMatch(/who approved each/i);
  });
  it('Walnut Creek leads with the comps pattern; Berkeley has nothing out of range', () => {
    const w = controls.diagnose(wc, {});
    expect(w.lead.id).toBe('pattern:comps');
    expect(w.lead.stake.value).toBeCloseTo(wc.candidates.find((c) => c.lever === 'Controls').value);
    const b = controls.diagnose(bk, {});
    expect(b.clear).toBe(true);
    expect(b.lead.id).toBe('total');
    expect(b.lead.stake).toBeUndefined();
    expect(b.lead.say).toMatch(/Nobody is outside their normal range/);
  });
  it('the reason gap comes from the Staff page’s own figures and agrees with the register totals', () => {
    const r = reasonShare(oak);
    expect(r.give).toBeCloseTo(oak.staff.types.comps.total + oak.staff.types.disc.total);
    expect(r.share).toBeGreaterThan(0);
    expect(controls.facts(oak).find((f) => f.id === 'controls:reasons').text).toContain(`${Math.round(r.share * 100)}%`);
  });
  it('never names a person in a fact, a finding, a question or an option’s words', () => {
    for (const d of [oak, bk, wc]) {
      const texts = [
        ...controls.facts(d).map((f) => `${f.text} ${f.say || ''}`),
        ...controls.diagnose(d, {}).findings.map((f) => `${f.title} ${f.say} ${f.detail || ''}`),
        ...controls.questions(d, {}, {}).map((q) => `${q.ask} ${q.why}`),
        ...controls.options(d, { role: 'gm' }, {}).map((o) => `${o.title} ${o.say} ${o.tradeoff} ${o.proves}`),
      ].join('\n');
      for (const n of names(d)) expect(texts, `${d.id}: ${n}`).not.toContain(n);
      expect(texts).not.toMatch(/\b(steal|stealing|theft|thief)\b/i);
    }
  });
  it('a room with no register data says what it needs instead of guessing', () => {
    const d = blank();
    const dx = controls.diagnose(d, {});
    expect(dx.lead.id).toBe('no-data');
    expect(dx.clear).toBe(true);
    expect(dx.needs[0]).toMatch(/Register exceptions by person/);
    expect(controls.facts(d).filter((f) => f.id !== 'controls:proof')).toEqual([]);
    expect(controls.options(d, {}, {}).map((o) => o.id)).toEqual(['add-data', 'policy']);
  });
});

describe('questions only the person can answer', () => {
  it('each has 2 to 4 quick answers, a reason, and no figures', () => {
    for (const d of [oak, bk, wc, blank()]) {
      for (const q of controls.questions(d, {}, {})) {
        expect(q.answers.length).toBeGreaterThanOrEqual(2);
        expect(q.answers.length).toBeLessThanOrEqual(4);
        expect(q.why).toBeTruthy();
        expect(q.ask).not.toMatch(/\d/);
      }
    }
  });
  it('skips what the register already answers', () => {
    // Oakland's register carries a reason column, so "do staff pick a reason?" is never asked;
    // its pattern is cancelled orders, so staff meals and promos do not change the advice.
    // For cancelled orders the second question is whether a manager looks at them at close, not a comp policy.
    expect(controls.questions(oak, {}, {}).map((q) => q.id)).toEqual(['approve', 'close']);
    // With no register at all, the reason question comes back.
    expect(controls.questions(blank(), {}, {}).map((q) => q.id)).toContain('reasons');
    // A comps pattern makes staff meals worth asking about.
    expect(controls.questions(wc, {}, {}).map((q) => q.id)).toEqual(['approve', 'policy', 'meals']);
  });
  it('asks about the kind that is out of range', () => {
    expect(controls.questions(oak, {}, {})[0].ask).toMatch(/cancel a cooked order/);
    expect(controls.questions(wc, {}, {})[0].ask).toMatch(/comp or discount/);
  });
});

describe('options with honest tradeoffs, ending in a draft, an approval sheet or a screen', () => {
  it('each has a downside, an effort, a risk with a reason, a proof and a real act', () => {
    for (const d of [oak, bk, wc]) {
      const opts = controls.options(d, { role: 'gm' }, { meals: 'comps' });
      expect(opts.length).toBeGreaterThanOrEqual(3);
      expect(opts.length).toBeLessThanOrEqual(5);
      for (const o of opts) {
        expect(o.tradeoff, o.id).toBeTruthy();
        expect(EFFORT).toContain(o.effort);
        expect(o.risk.why).toBeTruthy();
        expect(o.proves).toBeTruthy();
        expect(o.title).toMatch(/^[A-Z][a-z]+ /);
        if (o.stake) expect(CLAIMS).toContain(o.stake.claim);
        expect(['email', 'approve', 'go', 'check']).toContain(o.act.kind);
      }
    }
  });
  it('the manager code on cancelled orders is the existing approval sheet, worth the model’s own figure', () => {
    const a = controls.options(oak, {}, {}).find((o) => o.id === 'approval');
    expect(a.act).toEqual({ kind: 'approve', id: 'void-reason' });
    expect(a.stake).toEqual({ value: oak.staff.types.postVoid.excess / 4, unit: 'a week', claim: 'obs' });
    expect(a.testable).toBe(true);
  });
  it('different answers lead to a different pick', () => {
    const o = (d, slots) => controls.recommend(controls.options(d, { role: 'gm' }, slots), slots).id;
    expect(o(oak, {})).toBe('approval');
    expect(o(oak, { approve: 'anyone' })).toBe('approval');
    expect(o(oak, { approve: 'manager' })).toBe('talk');
    expect(o(bk, {})).toBe('reasons');
    expect(o(bk, { policy: 'no' })).toBe('policy');
    expect(o(bk, { meals: 'comps' })).toBe('meals');
    expect(o(wc, {})).toBe('approval');
    expect(o(wc, { approve: 'manager' })).toBe('talk');
    expect(o(blank(), {})).toBe('add-data');
  });
  it('a written policy already in place takes the policy choice away', () => {
    expect(controls.options(bk, {}, { policy: 'yes' }).map((x) => x.id)).not.toContain('policy');
  });
  it('the talking points name the person only for a role that may see names', () => {
    const pat = { k: 'postVoid', p: oak.staff.types.postVoid.signals[0], role: 'server', base: oak.staff.types.postVoid.base };
    expect(can('gm', 'staff.names')).toBe(true);
    const gm = talkDraft(oak, pat, 'gm');
    expect(gm.body).toContain(pat.p.name);
    expect(gm.body).toMatch(/not an accusation/);
    expect(gm.body).toContain('2.9%');
    for (const role of ['accountant', 'floor', undefined]) {
      const d = talkDraft(oak, pat, role);
      expect(`${d.to} ${d.subject} ${d.body}`).not.toContain(pat.p.name);
    }
    const opt = controls.options(oak, { role: 'accountant' }, {}).find((x) => x.id === 'talk');
    expect(opt.title).toMatch(/^Ask your GM/);
  });
  it('the policy draft carries no invented figures', () => {
    const p = policyDraft(oak, { meals: 'comps', promo: 'yes' });
    expect(p.body).not.toMatch(/\d/);
    expect(p.body).toMatch(/own button/);
  });
});

describe('a full conversation on Oakland, with no AI', () => {
  const script = ['How can I save money on comps and voids?', { answer: 'anyone' }, 'why?', 'never', 'the first one', { answer: 'sent' }, 'did it work?'];
  const { thread, turns } = talk(oak, script, { role: 'gm' });

  it('every turn is fit to show and every figure is in the facts or a stake', () => {
    for (const t of turns) {
      expect(t.turn.dropped, JSON.stringify(t.input)).toBeUndefined();
      expect(validateTurn(t.turn, t.corpus), JSON.stringify(t.input)).toEqual([]);
      expect(spokenFigures(t), JSON.stringify(t.input)).toEqual([]);
      for (const n of names(oak)) expect(`${t.turn.say} ${t.turn.detail || ''}`).not.toContain(n);
    }
  });
  it('diagnoses, asks two questions, offers choices, hands over the approval sheet and follows up', () => {
    const [open, a1, why, a2, pick, sent, check] = turns.map((t) => t.turn);
    expect(open.area).toBe('controls');
    expect(open.stake.claim).toBe('obs');
    expect(open.ask.id).toBe('approve');
    expect(a1.remember).toBe('Staff can cancel cooked orders without a manager here');
    expect(a1.ask.id).toBe('close');
    expect(why.ask.id).toBe('close');
    expect(a2.stage).toBe('options');
    expect(a2.recommend.id).toBe('approval');
    expect(a2.recommend.why).toMatch(/^Anyone can cancel a cooked order now/);
    expect(a2.options.map((o) => o.id)).toEqual(['approval', 'talk', 'nightly', 'reasons', 'policy']);
    expect(pick.stage).toBe('plan');
    expect(pick.act).toEqual({ kind: 'approve', id: 'void-reason' });
    expect(sent.stage).toBe('follow');
    // Seconds after "I did it", the register cannot have moved: too soon, never "no change".
    expect(check.check.status).toBe('waiting');
    expect(check.say).toMatch(/^Too soon to tell\./);
    expect(thread.slots).toMatchObject({ approve: 'anyone', close: 'never' });
    expect(thread.chosen).toMatchObject({ id: 'approval', kind: 'postVoid' });
    expect(thread.chosen.was).toBeCloseTo(oak.staff.types.postVoid.week);
    expect(thread.chosen.wasShare).toBeCloseTo(oak.staff.types.postVoid.total / oak.staff.sales);
  });
  it('a different answer, a different plan: a manager already OKs them, so a private word', () => {
    const { turns: t2 } = talk(oak, ['Are my servers giving away too much?', 'no, a manager has to approve it', { answer: 'nightly' }, 'your pick'], { role: 'gm' });
    const last = t2[t2.length - 1].turn;
    expect(t2[2].turn.recommend.id).toBe('talk');
    // A control the room already has is never offered again: the approvals are what to look at.
    expect(t2[2].turn.options.map((o) => o.id)).not.toContain('approval');
    expect(t2[2].turn.options.map((o) => o.id)).toContain('approver');
    expect(last.stage).toBe('plan');
    expect(last.act.kind).toBe('email');
    expect(last.act.body).toContain(oak.staff.types.postVoid.signals[0].name);
  });
  it('the notebook answers a question so it is not asked again', () => {
    const notes = [{ id: 'n1', text: 'A manager OKs every cancelled cooked order here' }];
    const { turns: t3 } = talk(oak, ['How can I cut comps and voids?'], { notes, facts: factsOf(oak) });
    expect(t3[0].turn.ask.id).toBe('close');
  });
  it('a clear change of subject moves to that area', () => {
    const { turns: t4 } = talk(oak, ['How can I save money on comps?', 'What about my supplier prices?']);
    expect(t4[1].turn.area).toBe('purchasing');
  });
});

describe('a conversation on a room with no register data', () => {
  const d = blank();
  const { turns } = talk(d, ['How do I keep comps and voids under control?', { answer: 'unsure' }, { answer: 'no' }, { answer: 'no' }, 'your pick'], { facts: factsOf(d) });
  it('says what it needs, still asks what matters, and ends on the screen to add the data', () => {
    for (const t of turns) {
      expect(t.turn.dropped).toBeUndefined();
      expect(spokenFigures(t)).toEqual([]);
    }
    const [open] = turns.map((t) => t.turn);
    expect(open.say).toMatch(/can’t see comps/);
    expect(open.needs[0]).toMatch(/Register exceptions by person/);
    const offer = turns.find((t) => t.turn.stage === 'options').turn;
    expect(offer.recommend.id).toBe('add-data');
    const last = turns[turns.length - 1].turn;
    expect(last.stage).toBe('plan');
    expect(last.act).toEqual({ kind: 'go', page: 'inputs' });
  });
});

describe('follow-up reads the register again', () => {
  const kayla = oak.room.staff.find((s) => s.name === oak.staff.types.postVoid.signals[0].name);
  const after = (voids) => deriveRoom(applyInputs(SEED, { oakland: { exceptions: { rows: [{ employee: kayla.name, role: kayla.role, sales: kayla.sales, post_send_voids: voids, comps: kayla.comps, discounts: kayla.disc }] } } }), 'oakland');
  const chosen = { id: 'approval', kind: 'postVoid', was: oak.staff.types.postVoid.week };
  it('waits while nothing has moved', () => {
    const fu = controls.followUp(oak, {}, {}, chosen);
    expect(fu.check.status).toBe('waiting');
    expect(fu.act).toEqual({ kind: 'go', page: 'inputs' });
  });
  it('says it is working, with the drop as an observed stake, never as saved yet', () => {
    const d = after(0); // in the room at the sample's volume, one server's cut must be a clean stop to clear the room's swing
    const fu = controls.followUp(d, {}, {}, chosen);
    expect(fu.check.status).toBe('worked');
    expect(fu.stake.claim).toBe('obs');
    expect(fu.stake.value).toBeCloseTo(chosen.was - d.staff.types.postVoid.week);
    expect(fu.detail).toMatch(/only once it holds/);
    expect(figuresIn(fu.say).every((n) => figuresIn(turnCorpus(controls.facts(d), { stake: fu.stake })).includes(n))).toBe(true);
  });
  it('says so when it went the wrong way', () => {
    expect(controls.followUp(after(kayla.postVoid * 2), {}, {}, chosen).check.status).toBe('worse');
  });
  it('a room that added its data reads as worked for the data choice', () => {
    expect(controls.followUp(oak, {}, {}, { kind: 'data' }).check.status).toBe('worked');
    expect(controls.followUp(blank(), {}, {}, { kind: 'data' }).check.status).toBe('waiting');
  });
});

describe('graded conversations that went wrong, now scripted', () => {
  const opts = (d, slots, role = 'gm') => controls.options(d, { role }, slots);
  const rec = (d, slots) => controls.recommend(opts(d, slots), slots);

  it('pushback is never read as "a manager OKs it", never kept in the notebook, and is answered in place', () => {
    const { thread, turns } = talk(oak, ['Are comps and discounts costing me too much?', "that won't work here, my managers are slammed on fridays", { answer: 'never' }], { role: 'gm' });
    const [, push, offer] = turns.map((t) => t.turn);
    expect(thread.slots.approve).not.toBe('manager');
    expect(push.remember).toBeUndefined();
    expect(push.say).toMatch(/^Fair, a manager OK is a hard sell on busy nights\./);
    expect(push.ask.id).toBe('close');
    expect(offer.recommend.id).toBe('reasons');
    expect(offer.recommend.why).not.toMatch(/already OKs/);
    for (const t of turns) expect(validateTurn(t.turn, t.corpus)).toEqual([]);
    // And the words alone: only a plain "a manager has to" is that answer.
    const q = controls.questions(oak, {}, {})[0];
    expect(answerHit('my managers are slammed on fridays', q)).toBeNull();
    expect(answerHit('no, a manager has to approve it', q).id).toBe('manager');
    expect(answerHit('only managers can', q).id).toBe('manager');
    expect(q.note('manager', 'well our managers pin is shared')).toBeNull();
    expect(q.note('manager', '')).toBe('A manager OKs every cancelled cooked order here');
  });

  it('"not sure" never becomes "anyone can": check the setting first, with a cheap way to check', () => {
    for (const slots of [{ approve: 'unsure' }, {}, { approve: 'idk we have used toast forever' }]) {
      const r = rec(oak, slots);
      expect(r.why, JSON.stringify(slots)).not.toMatch(/^Anyone can/);
    }
    expect(rec(oak, { approve: 'unsure' }).why).toMatch(/^First check who can cancel a sent order/);
    const check = opts(oak, { approve: 'unsure' }).find((o) => o.id === 'check-setting');
    expect(check.act.kind).toBe('email');
    expect(check.act.body).toMatch(/who can cancel/);
    expect(opts(oak, { approve: 'anyone' }).map((o) => o.id)).not.toContain('check-setting');
    const q = controls.questions(oak, {}, {})[0];
    for (const t of ['idk', 'dunno', 'no clue', 'kinda', 'sorta']) expect(answerHit(t, q)?.id, t).toBe('unsure');
  });

  it('with a manager already OKing every cancel, no approval sheet: check who approved them', () => {
    const o = opts(oak, { approve: 'manager' });
    expect(o.map((x) => x.id)).not.toContain('approval');
    const a = o.find((x) => x.id === 'approver');
    expect(a.title).toBe('Check which manager approved each one');
    expect(a.act.body).toMatch(/approved each one and the time/);
    expect(controls.diagnose(oak, {}).needs.join(' ')).toMatch(/Who approved each/);
  });

  it('the manager code says honestly that it holds a cancel until a manager comes', () => {
    const a = opts(oak, {}).find((x) => x.id === 'approval');
    expect(a.risk.level).toBe('medium');
    expect(a.risk.why).toMatch(/waits for a manager/);
    expect(a.risk.why).not.toMatch(/never blocks/);
  });

  it('asked about comps or a happy hour, it answers that first, then the one thing it would look at', () => {
    const st = oak.staff;
    const a = controls.diagnose(oak, { heard: 'Are comps and discounts costing me too much?' });
    expect(a.lead.say).toBe(`Comps and discounts run ${money(Math.round(st.compsDiscWeek))} a week, and everyone is inside their normal range. One thing I would look at is one server's cancelled orders.`);
    expect(a.lead.stake.claim).toBe('obs');
    const h = controls.diagnose(oak, { heard: 'we run a happy hour, is that why discounts look high?' });
    expect(h.lead.say).toMatch(new RegExp(`^Discounts run \\${money(Math.round(st.types.disc.week))} a week, .*happy hour included\\.`));
    // Asked about voids, the voids lead as before.
    expect(controls.diagnose(oak, { heard: 'How can I cut comps and voids?' }).lead.id).toBe('pattern:postVoid');
    const { turns } = talk(oak, ['we run a happy hour, is that why discounts look high?']);
    expect(validateTurn(turns[0].turn, turns[0].corpus)).toEqual([]);
    expect(spokenFigures(turns[0])).toEqual([]);
  });

  it('asked about the bar, it says what the register cannot see and what catches it', () => {
    const o = controls.diagnose(oak, { heard: 'my bartender keeps comping drinks to his friends' });
    expect(o.lead.id).toBe('bar');
    expect(o.lead.say).toMatch(/^Your bartenders’ rung-up comps are inside their normal range\. Free drinks never rung up don’t show here/);
    expect(o.needs[0]).toMatch(/liquor count against bar sales/);
    expect(o.lead.cites).toContain('inventory');
    // Walnut Creek's bartender is out of range on rung comps: said as a pattern, with the model's own figure.
    const w = controls.diagnose(wc, { heard: 'is my bartender comping drinks to friends?' });
    expect(w.lead.say).toMatch(/^One bartender comps more than normal for their sales\./);
    expect(w.lead.stake.value).toBeCloseTo(wc.staff.types.comps.excess / 4);
    for (const n of names(wc)) expect(`${w.lead.say} ${w.lead.detail}`).not.toContain(n);
    const { turns } = talk(oak, ['my bartender keeps comping drinks to his friends']);
    expect(validateTurn(turns[0].turn, turns[0].corpus)).toEqual([]);
  });

  it('the group proof that faded is said as it is, and the policy is paired with the weekly look', () => {
    const p = opts(oak, {}).find((x) => x.id === 'policy');
    expect(p.say).toMatch(/It worked at first, then comps crept back\./);
    expect(p.say).not.toMatch(/held up/);
    expect(p.tradeoff).toMatch(/fades unless someone checks it every week/);
    expect(controls.facts(oak).find((f) => f.id === 'controls:proof').label).toBe('What was tried in your group');
  });

  it('"we do, but nobody reads it" is a policy nobody follows, not a written one', () => {
    const q = controls.questions(wc, {}, {}).find((x) => x.id === 'policy');
    for (const t of ['we do, but nobody reads it', 'yes but it is old', 'kinda', 'sorta', 'not really followed']) expect(answerHit(t, q)?.id, t).toBe('loose');
    expect(answerHit('yes, it is in the handbook', q).id).toBe('yes');
    expect(answerHit('none of these', q)?.id).not.toBe('no');
    const o = opts(wc, { policy: 'loose' });
    expect(o.find((x) => x.id === 'policy').title).toBe('Re-send the policy and go over it at pre-shift');
    expect(controls.recommend(o, { approve: 'manager', policy: 'loose' }).id).not.toBe('policy');
    expect(controls.recommend(opts(bk, { policy: 'loose' }), { policy: 'loose' })).toMatchObject({ id: 'policy', why: expect.stringMatching(/weekly look/) });
  });

  it('a private word never shows a double period after a name that ends in an initial', () => {
    const pat = { k: 'postVoid', p: oak.staff.types.postVoid.signals[0], role: 'server', base: oak.staff.types.postVoid.base };
    expect(pat.p.name).toMatch(/\.$/);
    expect(talkDraft(oak, pat, 'gm').body).not.toMatch(/\.\./);
  });

  it('a nightly look at close is asked about for cancelled orders, and picked when nobody does it', () => {
    const q = controls.questions(oak, {}, {}).find((x) => x.id === 'close');
    expect(q.answers.map((a) => a.label)).toEqual(['Every night', 'Sometimes', 'Never']);
    expect(rec(oak, { approve: 'manager', close: 'never' }).id).toBe('nightly');
    expect(controls.questions(wc, {}, {}).map((x) => x.id)).not.toContain('close');
  });

  it('owners’ words for giving things away reach this consultant, and care about staff keeps the thread', () => {
    expect(controls.matches('are my servers giving away too much free stuff')).toBeGreaterThanOrEqual(0.75);
    expect(controls.matches('my bartender is hooking up his friends')).toBeGreaterThanOrEqual(0.5);
    expect(controls.matches('do you trust the forecast?')).toBe(0);
    const open = converse(oak, null, 'are my servers giving away too much free stuff', { now: NOW, role: 'gm' });
    expect(open.turn.area).toBe('controls');
    const next = converse(oak, open.thread, "I don't want to make my servers feel watched", { now: NOW, role: 'gm' });
    expect(next.turn.area).toBe('controls');
    expect(next.turn.say).toMatch(/^Fair, then nobody gets singled out\./);
    expect(next.turn.remember).toBeUndefined();
    // Said that, the private talk is never the pick.
    expect(controls.recommend(opts(oak, { approve: 'manager', close: "I don't want them to feel watched" }), { approve: 'manager', close: "I don't want them to feel watched" }).id).not.toBe('talk');
  });
});

describe('follow-up compares like with like, and waits until it can tell', () => {
  const day = 86400000;
  const before = { id: 'approval', kind: 'postVoid', was: oak.staff.types.postVoid.week, wasShare: oak.staff.types.postVoid.total / oak.staff.sales };
  /** The room with its sales and its cancels scaled, as a busy month would look. */
  const scaled = (salesBy, voidsTo) => {
    const k = (voidsTo * 4) / oak.staff.types.postVoid.total;
    return { ...oak, staff: staffStats(oak.room.staff.map((p) => ({ ...p, sales: p.sales * salesBy, postVoid: p.postVoid * k }))) };
  };
  it('a busy month with a lower rate is not called a failure', () => {
    const d = scaled(1.15, Math.round(before.was) + 11);
    expect(d.staff.types.postVoid.week).toBeGreaterThan(before.was);
    expect(controls.followUp(d, {}, {}, before).check.status).not.toBe('worse');
  });
  it('a dollar’s dip is not called working', () => {
    const fu = controls.followUp(scaled(1, before.was - 1), {}, {}, before);
    expect(fu.check.status).toBe('waiting');
    expect(fu.say).toMatch(/^No clear change yet/);
  });
  it('too soon right after the change, with no verdict', () => {
    const fu = controls.followUp(oak, {}, {}, { ...before, doneAt: new Date(NOW).toISOString() });
    expect(fu.check.status).toBe('waiting');
    expect(fu.say).toMatch(/^Too soon to tell\. The register needs about two weeks of cancelled orders after the change/);
    expect(fu.say).not.toMatch(/\d/);
  });
  it('a change made long before the register’s last day is read', () => {
    const fu = controls.followUp(scaled(1, before.was / 3), {}, {}, { ...before, doneAt: new Date(Date.parse(oak.hist.rows.at(-1).iso) - 30 * day).toISOString() });
    expect(fu.check.status).toBe('worked');
    expect(fu.stake.claim).toBe('obs');
  });
});
