import { describe, expect, it } from 'vitest';

import { CLAIMS, EFFORT, turnCorpus, validateConsultant, validateTurn } from '../lib/ai/consult/contract.js';
import { labor } from '../lib/ai/consult/labor.js';
import { purchasing } from '../lib/ai/consult/purchasing.js';
import { THREAD_MAX, converse, promoteNote, threadFacts } from '../lib/ai/converse.js';
import { addNote } from '../lib/ai/learn.js';
import { lineCheck } from '../lib/ai/playbook.js';
import { numbersOk, sousFacts, sousNoticed } from '../lib/ai/sous.js';
import { applyInputs } from '../lib/data/apply.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveRoom } from '../lib/data/model.js';
import { buildSeed, SEED } from '../lib/data/seed.js';

const NOW = Date.parse('2026-12-03T06:00:00Z');
const CONSULTANTS = [purchasing, labor];
const rooms = Object.keys(SEED.rooms);
const room = (id) => deriveRoom(SEED, id);
const factsOf = (d) => sousFacts(d, { noticed: sousNoticed(d) });
const oak = room('oakland');
const bk = room('berkeley');
const check = (d, id) => lineCheck('labour', d).checks.find((c) => c.id === `labour:${id}`);
const dollars = (v) => Number(String(v).replace(/[^0-9.]/g, ''));
const texts = (o) => [o.title, o.say, o.tradeoff, o.proves, o.risk?.why];

/** Oakland on its own data with only some inputs (the way tests/partial-room.test.js builds one). */
function ownRoom(kinds = {}) {
  const ds = buildSeed();
  ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  ds.proof = ds.proof.filter((p) => p.loc !== 'oakland');
  const entry = (rows) => ({ rows, n: rows.length, date: '2026-11-30', label: 'test' });
  return deriveRoom(applyInputs(ds, { oakland: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, entry(v)])) }), 'oakland');
}
const TEAM = [
  { employee: 'Ana', role: 'Server', sales: 6000, post_send_voids: 30, comps: 60, discounts: 40, hours: 30, rate: 18 },
  { employee: 'Ben', role: 'Server', sales: 4000, post_send_voids: 20, comps: 20, discounts: 20, hours: 20, rate: 18 },
];

/** A conversation driven like the Pass drives it: each reply checked as it comes. */
function talk(d = oak, ctx = {}) {
  let thread = null;
  const log = [];
  const say = (input) => {
    const f = sousFacts(d, { noticed: sousNoticed(d), notes: ctx.notes });
    const r = converse(d, thread, input, { page: 'labour', now: NOW, facts: f, consultants: CONSULTANTS, ...ctx });
    thread = r.thread;
    const all = [...f, ...labor.facts(d, ctx), ...threadFacts(thread)];
    expect(validateTurn(r.turn, turnCorpus(all, r.turn)), JSON.stringify(input)).toEqual([]);
    expect(r.turn.dropped, JSON.stringify(input)).toBeUndefined();
    for (const t of [r.turn.say, r.turn.detail, r.turn.ask?.text, r.turn.recommend?.why, ...(r.turn.options || []).flatMap(texts)]) {
      if (t) {
        expect(numbersOk(t, turnCorpus(all, r.turn)), t).toBe(true);
        expect(t, t).not.toMatch(/—/);
      }
    }
    if (thread) expect(JSON.stringify(thread).length).toBeLessThanOrEqual(THREAD_MAX);
    log.push(r.turn);
    return r.turn;
  };
  return { say, get thread() { return thread; }, set thread(t) { thread = t; }, log };
}

describe('the labor consultant keeps the contract', () => {
  it('passes the validator on every room, with saved fences, with no state on file, and on rooms with data missing', { timeout: 30000 }, () => {
    for (const id of rooms) {
      const d = room(id);
      expect(validateConsultant(labor, d, { facts: factsOf(d) }), id).toEqual([]);
      expect(validateConsultant(labor, d, { facts: factsOf(d), fences: { version: 1, f: { minDinner: 5, minAny: 3, cutBy: '8:30 pm' } } }), `${id} fences`).toEqual([]);
    }
    const tx = { ...oak, profile: { ...oak.profile, state: 'PR', city: 'San Juan' } };
    expect(validateConsultant(labor, tx, { facts: factsOf(tx) })).toEqual([]);
    for (const d of [ownRoom(), ownRoom({ exceptions: TEAM })]) expect(validateConsultant(labor, d, { facts: factsOf(d) })).toEqual([]);
  });
  it('knows its own messages and leaves other areas alone', () => {
    expect(labor.matches('How can I save money on labor?')).toBeGreaterThanOrEqual(0.5);
    expect(labor.matches('Who is heading into overtime?')).toBeGreaterThanOrEqual(0.5);
    expect(labor.matches('Am I short-staffed on Friday?')).toBeGreaterThanOrEqual(0.5);
    expect(labor.matches('How can I save money on purchasing?')).toBe(0);
    expect(labor.matches('Can you scan for better supplier options?')).toBe(0);
    expect(purchasing.matches('How can I save money on labor?')).toBe(0);
  });
});

describe('diagnose: the records first', () => {
  const dx = labor.diagnose(oak, { facts: factsOf(oak) });
  it('leads with the overtime that has not happened yet, observed, at the line check\'s own figure', () => {
    expect(dx.lead.id).toBe('ot');
    // Oakland has three people called Ana: the owner hears which one.
    expect(dx.lead.say).toBe('Ana B. is about to hit overtime. That costs you $40 this week.');
    expect(dx.lead.stake).toEqual({ value: dollars(check(oak, 'ot-coming').value), unit: 'this week', claim: 'obs' });
    expect(dx.lead.detail).toMatch(/never counted as saved/);
    expect(dx.clear).toBe(false);
  });
  it('prices spare hours as estimated and puts no figure on a short hour', () => {
    const spare = dx.findings.find((f) => f.id === 'spare');
    expect(spare.stake).toEqual({ value: dollars(check(oak, 'spare').value), unit: 'a week', claim: 'est' });
    expect(dx.findings.find((f) => f.id === 'short').stake).toBeUndefined();
  });
  it('says what it cannot check: break punches, daily clock-ins, and the stale schedule feed', () => {
    expect(dx.needs).toContain('Break punches from your time clock');
    expect(dx.needs).toContain('Clock-in and clock-out times by day');
    expect(dx.needs).toContain('7shifts brought up to date');
    expect(dx.findings.find((f) => f.id === 'feed').say).toMatch(/^7shifts last updated 18 hours ago/);
  });
  it('a room with no state on file gets no wage rule, only the ask and the payroll note', () => {
    const tx = { ...oak, profile: { ...oak.profile, state: 'PR', city: 'San Juan' } };
    const d = labor.diagnose(tx, { facts: factsOf(tx) });
    expect(d.findings.find((f) => f.id === 'place').needs).toBe('The state and city this room is in');
    for (const o of labor.options(tx, {}, {})) {
      expect(texts(o).join(' '), o.id).not.toMatch(/California|8 in a day|double/);
    }
    expect(labor.options(tx, {}, {}).find((o) => o.id === 'ot').tradeoff).toMatch(/check the change with payroll/);
  });
  it('every rule it states is a summary to confirm with payroll', () => {
    const ot = labor.options(oak, {}, {}).find((o) => o.id === 'ot');
    expect(ot.tradeoff).toMatch(/In California, overtime starts after 40 hours a week or 8 in a day\. That is a summary: confirm with payroll\./);
  });
});

describe('questions only the person can answer', () => {
  it('asks what matters most, promised shifts, the minimum crew and cross-training, each with quick answers and no figures', () => {
    const qs = labor.questions(oak, {}, {});
    expect(qs.map((q) => q.id)).toEqual(['aim', 'promised', 'floor', 'cross']);
    for (const q of qs) {
      expect(q.answers.length).toBeGreaterThanOrEqual(2);
      expect(q.answers.length).toBeLessThanOrEqual(4);
      expect(q.why).toBeTruthy();
      expect(q.ask).not.toMatch(/\d/);
    }
  });
  it('skips what the data already settles: saved fences answer the minimum; no fair-workweek rule, no notice question', () => {
    expect(labor.questions(oak, { fences: { version: 1, f: { minDinner: 4, minAny: 3, cutBy: '8:30 pm' } } }, {}).map((q) => q.id)).not.toContain('floor');
    expect(labor.questions(oak, {}, {}).map((q) => q.id)).not.toContain('notice');
    expect(labor.questions(bk, {}, {}).map((q) => q.id).slice(0, 2)).toEqual(['aim', 'notice']);
    expect(labor.questions(ownRoom(), {}, {})).toEqual([]);
  });
});

describe('options with honest tradeoffs, never under the minimum', () => {
  const opts = labor.options(oak, {}, {});
  it('overtime first, the approval sheet, move before add, shorter shifts, then the plan\'s trim', () => {
    expect(opts.map((o) => o.id)).toEqual(['ot', 'draft', 'move', 'stagger', 'cand:shoulder']);
    for (const o of opts) {
      expect(o.tradeoff, o.id).toBeTruthy();
      expect(EFFORT).toContain(o.effort);
      expect(o.risk.why).toBeTruthy();
      expect(o.proves).toBeTruthy();
      if (o.stake) expect(CLAIMS).toContain(o.stake.claim);
      expect(['email', 'approve', 'go', 'check']).toContain(o.act.kind);
      expect(o.risk.why, o.id).toMatch(/7shifts last updated 18 hours ago/);
    }
  });
  it('the draft is the existing schedule approval sheet, worth the plan\'s own modeled figure', () => {
    const draft = opts.find((o) => o.id === 'draft');
    expect(draft.act).toEqual({ kind: 'approve', id: oak.room.labour.draft.approval });
    const sat = oak.candidates.find((c) => c.id === 'satpeak');
    // The plan puts no dollar on Friday's short hours (no waitlist counts the guests lost), so the draft carries none.
    expect(sat.value).toBe(0);
    expect(draft.stake).toBeUndefined();
    expect(opts.map((o) => o.id)).not.toContain('cand:satpeak');
  });
  it('overtime is prevented cost from the plan, never saved', () => {
    const ot = opts.find((o) => o.id === 'ot');
    expect(ot.stake).toEqual({ value: 40, unit: 'this week', claim: 'obs' });
    expect(ot.tradeoff).toMatch(/never counts as saved/);
    expect(ot.act).toEqual({ kind: 'go', page: 'finding', goId: 'ot' });
  });
  it('a higher minimum takes fewer spare hours out, and the figure shrinks with it', () => {
    const spare = dollars(check(oak, 'spare').value);
    const at = (floor) => labor.options(oak, {}, { floor }).find((o) => o.id === 'stagger');
    // Floor four: 78 of the 126 spare hours come off a shift's start or end on days with no test running
    // (Tuesday's dinner test keeps Tuesday out; worked out from the week's services in the facts).
    expect(at('f4').say).toMatch(/so 78 of the 126 spare server-hours come out/);
    expect(at('f4').stake.value).toBeCloseTo((spare * 78) / 126);
    expect(at('f5').stake.value).toBeLessThanOrEqual(at('f4').stake.value);
    // At the sample's volume dinner runs a dozen servers or more, so the two-to-five minimums never bind; nine does.
    expect(at('f2').stake.value).toBeGreaterThanOrEqual(at('f4').stake.value);
    expect(labor.options(oak, {}, { floor: '9' }).find((o) => o.id === 'stagger').stake.value).toBeLessThan(at('f2').stake.value);
    // The same figures are in the records the guard reads.
    expect(labor.facts(oak, {}).find((f) => f.id === 'labor:floor:4').text).toMatch(/78 of the 126 spare server-hours/);
  });
  it('promised shifts take the trim off the table and make shorter shifts high risk', () => {
    const p = labor.options(oak, {}, { promised: 'yes' });
    expect(p.map((o) => o.id)).not.toContain('cand:shoulder');
    expect(p.find((o) => o.id === 'stagger').risk.level).toBe('high');
  });
});

describe('different answers lead to a different pick', () => {
  const opts = (slots, d = oak) => labor.options(d, {}, slots);
  it('picks by what the person told it', () => {
    expect(labor.recommend(opts({}), {}).id).toBe('ot');
    expect(labor.recommend(opts({ aim: 'service' }), { aim: 'service' }).id).toBe('move');
    // Without the week, a smaller bill means the spare hours; Oakland's week has more spare than short, so the spare hours come first there too.
    expect(labor.recommend(opts({ aim: 'cost', promised: 'no' }), { aim: 'cost', promised: 'no' }).id).toBe('stagger');
    expect(labor.recommend(opts({ aim: 'cost', promised: 'no' }), { aim: 'cost', promised: 'no' }, oak).id).toBe('stagger');
    expect(labor.recommend(opts({ aim: 'cost', promised: 'yes' }), { aim: 'cost', promised: 'yes' }).id).toBe('ot');
  });
  it('where schedule notice is a rule and the schedule is posted, the fix goes in the next schedule', () => {
    const posted = opts({ notice: 'two' }, bk);
    expect(posted.find((o) => o.id === 'ot').tradeoff).toMatch(/Berkeley's schedule rules can owe extra pay/);
    expect(labor.recommend(posted, { notice: 'two' }).id).toBe('draft');
    expect(labor.recommend(opts({ notice: 'late' }, bk), { notice: 'late' }).id).toBe('ot');
  });
});

describe('a labor conversation on the Oakland sample, start to finish, with no AI', () => {
  it('diagnoses, asks, lays out choices, hands over the screen and follows up from the clock-ins', () => {
    const c = talk();
    const t1 = c.say('How can I save money on labor?');
    expect(t1.area).toBe('labor');
    expect(t1.say).toBe('Ana B. is about to hit overtime. That costs you $40 this week.');
    expect(t1.stake.claim).toBe('obs');
    expect(t1.ask.id).toBe('aim');

    expect(c.say('why?').say).toMatch(/^It decides which fix comes first/);

    const t2 = c.say('both, honestly');
    expect(c.thread.slots.aim).toBe('both');
    expect(t2.ask.id).toBe('promised');

    const t3 = c.say({ answer: 'no' });
    expect(t3.remember).toBe('No shifts here are promised or guaranteed');
    expect(t3.ask.id).toBe('floor');

    const t4 = c.say('we never go below 4');
    expect(c.thread.slots.floor).toBe('f4');
    expect(t4.remember).toBe('We never run dinner with fewer than four servers');
    expect(promoteNote(c.thread, 'floor')).toBe('We never run dinner with fewer than four servers');
    expect(c.thread.asked).toHaveLength(3);
    expect(t4.stage).toBe('options');
    expect(t4.recommend.id).toBe('ot');
    expect(t4.say).toBe("Here are your choices. I would move 4 hours off Ana’s week before Thursday.");

    const t5 = c.say('the first one');
    expect(t5.stage).toBe('plan');
    expect(t5.act).toEqual({ kind: 'go', page: 'finding', goId: 'ot' });
    expect(t5.detail).toMatch(/How we will know: Ana B\.'s clock-ins finish the week at 40 hours or under\./);
    expect(c.thread.chosen).toMatchObject({ id: 'ot', kind: 'ot', item: 'Ana B.' });

    expect(c.say('done').stage).toBe('follow');
    const wait = c.say('did it work?');
    expect(wait.check.status).toBe('waiting');
    expect(wait.say).toBe('Ana B. is still tracking to 44 hours. Move the hours before the shift is worked.');

    // The next clock-ins: Ana is no longer heading past 40. Said from the staff file, never counted as saved.
    const ds = buildSeed();
    const ana = ds.rooms.oakland.staff.find((s) => s.name === 'Ana B.');
    delete ana.projected;
    const later = talk(deriveRoom(ds, 'oakland'));
    later.thread = c.thread;
    const done = later.say('any news?');
    expect(done.check.status).toBe('worked');
    expect(done.say).toBe('Ana B. is no longer heading past 40 hours. No overtime this week.');
    expect(done.stake).toBeNull();
    expect(later.thread.stage).toBe('done');
  });

  it('a person who wants better service gets a different pick, and the move is followed up from the week', () => {
    const c = talk();
    c.say('Am I overstaffed or short?');
    c.say('better service');
    c.say('not sure');
    const t = c.say('Three');
    expect(t.recommend.id).toBe('move');
    expect(t.say).toBe('Here are your choices. I would move spare hours to Friday dinner.');
    const plan = c.say('yes, do that');
    expect(plan.act).toEqual({ kind: 'go', page: 'labour' });
    c.say('I did it');
    const f = c.say('did it work?');
    expect(f.check).toMatchObject({ status: 'waiting', before: 7, now: 7 });
    expect(f.say).toBe('No change yet. Your schedule still has 7 server-hours short at the rush.');
  });

  it('the approval sheet waits on the approval, then on the clock-ins', () => {
    const c = talk();
    c.say('How can I save money on labor?');
    c.say('both'); c.say('no'); c.say('four');
    const plan = c.say({ pick: 'draft' });
    expect(plan.say).toBe('Here is the approval sheet. Nothing changes until you approve it.');
    expect(plan.act).toEqual({ kind: 'approve', id: 'draft-schedule' });
    c.say('I did it');
    expect(c.say('did it work?').act).toEqual({ kind: 'approve', id: 'draft-schedule' });
    const approved = talk(oak, { approvals: { 'draft-schedule': { at: '2026-12-03T06:00:00Z' } } });
    approved.thread = c.thread;
    expect(approved.say('did it work?').check.status).toBe('waiting');
  });

  it('what the notebook already says is not asked again', () => {
    const notes = addNote(addNote([], 'No shifts here are promised or guaranteed', { now: NOW }), 'We never run dinner with fewer than five servers', { now: NOW });
    const c = talk(oak, { notes });
    c.say('How can I save money on labor?');
    const t = c.say('a smaller labor bill');
    expect(c.thread.slots).toMatchObject({ aim: 'cost', promised: 'no', floor: 'f5' });
    expect(t.ask.id).toBe('cross');
  });

  it('a purchasing question mid-thread moves to that consultant; "what else?" gives the next finding', () => {
    const c = talk();
    c.say('How can I save money on labor?');
    const more = c.say('what else?');
    expect(more.say).toMatch(/^You are paying for 126 server-hours a week with nobody to serve/);
    expect(more.ask.id).toBe('aim');
    const moved = c.say('Can you scan for better supplier options?');
    expect(moved.area).toBe('purchasing');
  });
});

describe('a room with the labor data missing', () => {
  it('with no hours on file it says so and hands over the Data page, with no figure', () => {
    const d = ownRoom();
    const c = talk(d);
    const t = c.say('How can I save money on labor?');
    expect(t.say).toMatch(/^I can't see any hours or wages yet/);
    expect(t.options.map((o) => o.id)).toEqual(['data']);
    expect(t.stake).toBeFalsy();
    const plan = c.say('yes');
    expect(plan.act).toEqual({ kind: 'go', page: 'inputs' });
  });
  it('with a team but no hours by hour it asks for guests and servers by hour and invents no schedule advice', () => {
    const d = ownRoom({ exceptions: TEAM });
    const dx = labor.diagnose(d, { facts: factsOf(d) });
    expect(dx.needs).toContain('Guests and servers by hour, to check the schedule against the covers');
    const opts = labor.options(d, {}, {});
    expect(opts.map((o) => o.id)).toEqual(['data']);
    expect(opts[0].title).toBe('Add guests and servers by hour');
    const c = talk(d);
    expect(c.say('How can I save money on labor?').options.map((o) => o.id)).toEqual(['data']);
  });
});

describe('graded conversations that went wrong, now scripted', () => {
  const tx = { ...oak, profile: { ...oak.profile, state: 'PR', city: 'San Juan' } };
  const asked = (c, id) => c.log.some((t) => t.ask?.id === id);

  it('no pay-rule table: no hour count or premium is stated anywhere, only "check overtime with payroll"', () => {
    const fact = labor.facts(tx, {}).find((f) => f.id === 'labor:ot:Ana');
    expect(fact.text).toMatch(/check overtime with payroll/);
    expect(fact.text).not.toMatch(/Overtime starts after/);
    const ot = labor.options(tx, {}, {}).find((o) => o.id === 'ot');
    expect(`${ot.say} ${ot.proves}`).not.toMatch(/\b40\b|time and a half/);
    const lead = labor.diagnose(tx, { facts: factsOf(tx) }).findings.find((f) => f.id === 'ot');
    expect(lead.detail).not.toMatch(/time and a half|past 40/);
    // Already past the line: said with no hour line and no premium.
    const ds = buildSeed();
    ds.rooms.oakland.staff.find((s) => s.name === 'Ana B.').hours = 41;
    const past = deriveRoom(ds, 'oakland');
    const fuTx = labor.followUp({ ...past, profile: { ...past.profile, state: 'PR', city: 'San Juan' } }, {}, {}, { kind: 'ot', item: 'Ana B.' });
    expect(`${fuTx.say} ${fuTx.detail}`).not.toMatch(/time and a half|past 40/);
    expect(fuTx.detail).toMatch(/check overtime with payroll/);
    // Where there is a table, every overtime line says it is a summary.
    expect(labor.facts(oak, {}).find((f) => f.id === 'labor:ot:Ana').text).toMatch(/Overtime starts after 40 hours a week here\. That is a summary: confirm with payroll\./);
    const fuCa = labor.followUp(past, {}, {}, { kind: 'ot', item: 'Ana B.' });
    expect(fuCa.say).not.toMatch(/time and a half/);
    expect(fuCa.detail).toMatch(/That is a summary: confirm with payroll\./);
  });

  it('owner C: typed replies to "fewest servers" are read, never the same "tap one" line', () => {
    for (const reply of ['yeah some can', "we can't move hours, people have other jobs on those nights", 'not really sure what you mean', 'I said no cuts']) {
      const c = talk();
      c.say('How can I save money on labor?'); c.say('both'); c.say({ answer: 'no' });
      expect(c.thread.open).toBe('floor');
      const t = c.say(reply);
      expect(t.say, reply).not.toMatch(/Tap one of the answers/);
      expect(t.stage, reply).toBe('options');
    }
    const c = talk();
    c.say('How can I save money on labor?'); c.say('both'); c.say({ answer: 'no' });
    const t = c.say('yeah some can');
    // Nothing usable: the usual minimum stays, and it is said.
    expect(t.say).toMatch(/^OK, I will keep at least four servers at dinner for now\./);
  });

  it('owner E: "no, I can\'t cut hours" drops every cut and leads with a move', () => {
    const c = talk();
    c.say('How can I save money on labor?'); c.say('cost'); c.say({ answer: 'no' });
    const t = c.say("no, I can't cut hours, I'll lose my best people");
    expect(t.say).toBe('No cutting hours, then. I would move 4 hours off Ana’s week before Thursday.');
    const ids = t.options.map((o) => o.id);
    expect(ids).not.toContain('stagger');
    expect(ids).not.toContain('cand:shoulder');
    expect(t.recommend.id).toBe('ot');
  });

  it('owner B and E: a hedge or a refusal to "are any shifts promised?" is never read as "no"', () => {
    const hedge = labor.options(oak, {}, { promised: 'well a couple people kind of' });
    expect(hedge.map((o) => o.id)).not.toContain('cand:shoulder');
    expect(hedge.find((o) => o.id === 'stagger').risk.level).toBe('high');
    expect(hedge.find((o) => o.id === 'stagger').tradeoff).toMatch(/Some shifts are promised, so talk to those people first/);
    expect(labor.questions(oak, {}, {}).find((q) => q.id === 'promised').answers.find((a) => a.id === 'unsure').words.some((w) => w.test('kinda'))).toBe(true);

    const c = talk();
    c.say('How can I save money on labor?'); c.say('cost');
    const t = c.say("we don't cut hours here, I'd lose people");
    expect(t.say).toMatch(/^No cutting hours, then\. We move them instead\./);
    // The minimum only sizes a cut, so it is not asked.
    expect(asked(c, 'floor')).toBe(false);
    const end = t.options ? t : c.say('not yet');
    expect(end.options.map((o) => o.id)).not.toContain('stagger');
    expect(end.options.map((o) => o.id)).not.toContain('cand:shoulder');
    expect(end.recommend.id).toBe('ot');
  });

  it('shorter shifts come only off a shift\'s start or end; a spare hour mid-shift is never counted', () => {
    // Wednesday with one spare server at 7 PM only, between two hours that need everyone.
    const wed = { ...oak.room.labour.wed, sched: [12, 15, 18, 18, 18, 12], need: [12, 15, 18, 17, 18, 12] };
    const mid = { ...oak, room: { ...oak.room, labour: { ...oak.room.labour, wed } } };
    const base = labor.options(oak, {}, { floor: 'f4' }).find((o) => o.id === 'stagger');
    const st = labor.options(mid, {}, { floor: 'f4' }).find((o) => o.id === 'stagger');
    // Wednesday's 4 PM start-later hour is gone and the 7 PM hour is not added: one fewer.
    expect(st.stake.value).toBeLessThan(base.stake.value);
    expect(st.tradeoff).toMatch(/Spare hours in the middle of a shift stay in: taking them out would split the shift\./);
    // At the sample's volume other days already hold spare hours mid-shift: Wednesday's 7 PM adds one more.
    const midCount = (d) => +(/(\d+) more sits? in the middle of a shift/.exec(labor.facts(d, {}).find((f) => f.id === 'labor:floor:4').text)?.[1] ?? 0);
    expect(midCount(mid)).toBe(midCount(oak) + 1);
    // The option names what it does: later starts and earlier ends, by day.
    expect(base.say).toBe('Start a server later on Monday, Wednesday, Thursday, Saturday and Sunday and send one home earlier on Monday, Wednesday, Thursday, Friday, Saturday and Sunday, so 78 of the 126 spare server-hours come out. Never under your minimum.');
  });

  it('owner A: a day with a labor test running is left alone, by every option', () => {
    const opts = labor.options(oak, {}, { aim: 'cost', promised: 'no', floor: 'f3' });
    expect(opts.find((o) => o.id === 'stagger').say).not.toMatch(/Tuesday/);
    expect(opts.find((o) => o.id === 'stagger').tradeoff).toMatch(/Tuesday is in a test until it closes, so I left it alone\./);
    expect(opts.find((o) => o.id === 'move').tradeoff).toMatch(/Tuesday is in a test until it closes/);
    // Once the test closes, Tuesday's start and end hours count again.
    const closed = { ...oak, proofs: oak.proofs.map((p) => (p.id === 'tue-dinner' ? { ...p, outcome: 'verified' } : p)) };
    const after = labor.options(closed, {}, { aim: 'cost', promised: 'no', floor: 'f3' }).find((o) => o.id === 'stagger');
    expect(after.say).toMatch(/Tuesday/);
    expect(after.stake.value).toBeGreaterThan(opts.find((o) => o.id === 'stagger').stake.value);
    // Berkeley's Monday lunch test: the test itself is named, no other change lands on Monday.
    const bo = labor.options(bk, {}, { promised: 'no' });
    expect(bo.find((o) => o.id === 'cand:bk-lunch').tradeoff).toMatch(/A test of this is already running/);
    expect(bo.find((o) => o.id === 'stagger')?.say || '').not.toMatch(/Monday/);
  });

  it('owner D: "are we overstaffed?" is answered first, from the week', () => {
    const c = talk();
    const t = c.say('are we overstaffed?');
    expect(t.say).toBe('Yes, on quiet nights: you are 7 server-hours short at the rush and 126 over on quiet nights. Take out the quiet hours first.');
    const u = talk().say('am I understaffed?');
    expect(u.say).toMatch(/^Not overall: you are 7 server-hours short/);
    // Wanting a smaller bill while short at the rush: move first, never the cut.
    // A week that is shorter at the rush than it is over on quiet nights (Friday needs twenty-four more every hour).
    const fri = oak.room.labour.fri;
    const s = talk({ ...oak, room: { ...oak.room, labour: { ...oak.room.labour, fri: { ...fri, need: fri.need.map((n) => n + 24) } } } });
    expect(s.say('are we overstaffed?').say).toMatch(/^Not overall: you are \d+ server-hours short at the rush/);
    s.say('a smaller labor bill'); s.say({ answer: 'no' });
    const o = s.say('three');
    expect(o.recommend.id).toBe('move');
    expect(o.recommend.why).toMatch(/cutting now loses guests/);
  });

  it('owner F: "3 weeknights, 5 on fri and sat" keeps five on Friday and Saturday dinner', () => {
    const c = talk();
    c.say('How can I save money on labor?'); c.say('both'); c.say({ answer: 'no' });
    const t = c.say('3 weeknights, 5 on fri and sat');
    expect(t.say).toMatch(/^So three on weeknights and five on Friday and Saturday\./);
    expect(t.remember).toBe('On weeknights we run dinner with at least three servers, and five on Friday and Saturday');
    // A higher weekend minimum takes out no more than the weeknight one on every night, and says no count the records lack.
    const split = labor.options(oak, {}, { floor: '2 on weeknights, 7 on fri and sat' }).find((o) => o.id === 'stagger');
    const two = labor.options(oak, {}, { floor: 'f2' }).find((o) => o.id === 'stagger');
    // At the sample's volume a weekend minimum of seven never binds, so it takes out no more, and never less.
    expect(split.stake.value).toBeLessThanOrEqual(two.stake.value);
    expect(split.say).not.toMatch(/\d/);
    // Two numbers with no weekend word: the higher one, to be safe.
    expect(labor.options(oak, {}, { floor: '4 or 5' }).find((o) => o.id === 'stagger').stake.value).toBe(labor.options(oak, {}, { floor: 'f5' }).find((o) => o.id === 'stagger').stake.value);
  });

  it('owner E and F: "idk" to what matters is both, and "what do you mean" is the question reworded', () => {
    const c = talk();
    c.say('How can I save money on labor?');
    const plain = c.say('what do you mean');
    expect(plain.say).toBe('Do you want to spend less on pay, or have more hands when it gets busy?');
    expect(plain.say).not.toBe(plain.detail);
    const t = c.say('idk');
    expect(c.thread.slots.aim).toBe('both');
    expect(t.say).toBe('OK, I will weigh both.');
    const f = talk();
    f.say('How can I save money on labor?');
    expect(f.say('idk, we have used 7shifts forever').say).toBe('OK, I will weigh both.');
    expect(f.thread.slots.aim).toBe('both');
  });

  it('the overtime move names which Ana, her role and who takes the hours', () => {
    const ot = labor.options(oak, {}, {}).find((o) => o.id === 'ot');
    expect(ot.say).toBe("Give Ana B.'s extra prep cook hours to Luis F., who is under 40, before the shift is worked.");
  });

  it('a draft that adds pay says so, and is not low risk for someone who wants a smaller bill', () => {
    // Oakland's draft moves hours and adds none, so it never says it adds pay.
    expect(labor.options(oak, {}, { aim: 'cost' }).find((o) => o.id === 'draft').tradeoff).not.toMatch(/adds pay/);
    const wc = room('walnut');
    const draft = labor.options(wc, {}, { aim: 'cost' }).find((o) => o.id === 'draft');
    expect(wc.draft.net).toBeGreaterThan(0);
    expect(draft.tradeoff).toMatch(/^It adds pay now, and the covers it wins back are modeled\./);
    expect(draft.risk.level).toBe('medium');
    expect(labor.options(wc, {}, { aim: 'service' }).find((o) => o.id === 'draft').risk.level).toBe('low');
  });
});
