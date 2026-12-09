// The tables consultant (lib/ai/consult/throughput.js): every table figure from
// the Tables page's own model and the kitchen beside it from the Kitchen speed
// page's model, the scale said out loud (a filling problem is not a turning
// problem), questions only the records cannot answer and asked again when a
// reply is not an answer, a count of who leaves before any money, the seating
// rule before the service steps, a different pick for different answers, a
// kitchen hand-off, and a follow-up that reads the tables again. Graded
// conversations that went wrong are scripted here. Runs with no AI.
import { describe, expect, it } from 'vitest';

import { CLAIMS, EFFORT, figuresIn, turnCorpus, validateConsultant, validateTurn } from '../lib/ai/consult/contract.js';
import { kitchen } from '../lib/ai/consult/kitchen.js';
import { purchasing } from '../lib/ai/consult/purchasing.js';
import { countDraft, fewFull, hostDraft, kitchenLate, paceDraft, resetDraft, tablesView, throughput } from '../lib/ai/consult/throughput.js';
import { converse, matchAnswer, threadFacts } from '../lib/ai/converse.js';
import { sousFacts, sousNoticed } from '../lib/ai/sous.js';
import { emptyRoom } from '../lib/data/empty.js';
import { deriveRoom } from '../lib/data/model.js';
import { PLAN_RESET_MIN, tablesModel, tablesMove } from '../lib/data/page/throughput.js';
import { SEED, buildSeed } from '../lib/data/seed.js';

const rooms = Object.keys(SEED.rooms);
const room = (id) => deriveRoom(SEED, id);
const factsOf = (d) => sousFacts(d, { noticed: sousNoticed(d) });
// The three sample rooms, by what their records say:
// Oakland ran full only a few short stretches (a filling problem) and its grill runs late on them.
// Berkeley runs full most Fridays and its expo runs late at the same hours (food first).
// Walnut Creek runs full most Fridays and its kitchen keeps up (a tables question).
const oak = room('oakland');
const berk = room('berkeley');
const wal = room('walnut');
const CONSULTANTS = [purchasing, throughput];
const NOW = Date.parse('2026-12-03T06:00:00Z');

/** A room with no data of its own (the empty-room test's way): no table times at all. */
const blank = () => {
  const ds = buildSeed();
  ds.rooms.oakland = emptyRoom({ id: 'oakland', name: 'Harbor Grill', short: 'Harbor', seats: 90 });
  ds.proof = ds.proof.filter((p) => p.loc !== 'oakland');
  return deriveRoom(ds, 'oakland');
};
/** A room with one lever input changed, derived the normal way. */
const roomWith = (id, levers) => {
  const ds = buildSeed();
  ds.rooms[id].levers = { ...ds.rooms[id].levers, ...levers(ds.rooms[id].levers) };
  return deriveRoom(ds, id);
};
/** No turn log: the room still fills up, but there is no goal to hold. */
const noTurns = () => roomWith('walnut', () => ({ turns: [] }));
/** Quicker tables: the room never runs out of a table. */
const quiet = () => roomWith('oakland', (L) => ({ turns: L.turns.map((t) => ({ ...t, min: t.min * 0.85 })) }));
/** A room on its own Toast checks (as tests/page-throughput.test.js builds one): nobody counted who waited. */
const toastRoom = () => {
  const ds = buildSeed();
  const base = ds.rooms.oakland;
  const rows = [];
  for (let day = 1; day <= 14; day++) {
    const iso = `2026-10-${String(day).padStart(2, '0')}`;
    for (let i = 0; i < 6; i++) rows.push([iso, 18 * 60 + i * 20, 70, 2 + (i % 3), 80, i % 3]);
  }
  ds.rooms.oakland = { ...base, fromToast: { end: '2026-10-14', weeks: 2, files: ['orders'] }, levers: { ...base.levers, seatings: { tables: ['1', '2', '3'], rows } } };
  return deriveRoom(ds, 'oakland');
};

/** Talk a script through converse(); each step is checked like the engine would before the person sees it. */
function talk(d, script, ctx = {}, consultants = CONSULTANTS) {
  let thread = null;
  const turns = [];
  for (const input of script) {
    const r = converse(d, thread, input, { consultants, now: NOW, ...ctx });
    const heard = typeof input === 'string' ? input : '';
    const facts = [...(ctx.facts || factsOf(d)), ...throughput.facts(d, { ...ctx, heard }), ...(r.thread?.area === 'kitchen' ? kitchen.facts(d, ctx) : []), ...threadFacts(r.thread)];
    turns.push({ input, turn: r.turn, thread: r.thread, corpus: turnCorpus(facts, r.turn) });
    thread = r.thread;
  }
  return { thread, turns };
}
const spokenFigures = ({ turn, corpus }) => [turn.say, turn.detail, turn.ask?.text, turn.recommend?.why, ...(turn.options || []).flatMap((o) => [o.title, o.say, o.tradeoff, o.proves])].filter(Boolean).flatMap(figuresIn).filter((n) => !figuresIn(corpus).includes(n));
const clean = (steps) => steps.forEach((s, i) => {
  expect(spokenFigures(s), `turn ${i}: ${s.turn.say}`).toEqual([]);
  expect(s.turn.dropped, `turn ${i}`).toBeUndefined();
  expect(validateTurn(s.turn, s.corpus), `turn ${i}: ${s.turn.say}`).toEqual([]);
  expect(`${s.turn.say} ${s.turn.detail || ''}`).not.toMatch(/—/);
});
const ids = (xs) => xs.map((x) => x.id);

describe('the tables consultant keeps the contract', () => {
  it('passes the validator on every room, and when guests are said to walk out', () => {
    for (const id of rooms) {
      const d = room(id);
      expect(validateConsultant(throughput, d, { facts: factsOf(d) }), id).toEqual([]);
      expect(validateConsultant(throughput, d, { facts: factsOf(d), heard: 'people walk out on fridays' }), `${id} walk-out`).toEqual([]);
    }
  }, 20000);
  it('passes the validator on rooms with data missing', () => {
    for (const [name, d] of [['blank', blank()], ['no turns', noTurns()], ['quiet', quiet()], ['toast', toastRoom()]]) {
      expect(validateConsultant(throughput, d, { facts: factsOf(d) }), name).toEqual([]);
    }
  }, 20000);
  it('knows its own messages and leaves others alone', () => {
    for (const m of ['How can I turn tables faster?', 'We have a long wait at the door on Fridays', 'Should we take reservations?', 'Are we seating the room well?', 'How do I cut walk-aways?']) expect(throughput.matches(m), m).toBeGreaterThanOrEqual(0.5);
    for (const m of ['Can you scan for better supplier options?', 'Who is heading into overtime?', 'How can I save money on purchasing?']) expect(throughput.matches(m), m).toBe(0);
  });
});

describe('diagnose: the scale first, then the kitchen, then the tables', () => {
  it('Oakland ran full only a few short stretches: a filling problem, not a turning problem, and no money claimed', () => {
    expect(fewFull(oak.tables)).toBe(true);
    const dx = throughput.diagnose(oak, { facts: factsOf(oak) });
    expect(dx.lead.id).toBe('filling');
    expect(dx.lead.say).toBe(`You ran full only ${oak.tables.full.window} short stretches in 4 weeks, ${oak.tables.full.lastWeek} of them last week. Tables are not what holds you back: filling the quiet hours is.`);
    expect(dx.lead.stake).toBeUndefined();
    expect(dx.lead.detail).toMatch(/grill runs late, so food comes first/);
    expect(dx.clear).toBe(true);
    // Never framed against an unreachable "own best", and never a slow-reset claim.
    expect(dx.findings.map((f) => f.say).join(' ')).not.toMatch(/your own best|slow resets?\b(?! or)/);
    expect(ids(dx.findings)).not.toContain('slow');
  });
  it('Berkeley runs full most Fridays and its expo runs late then: food first, read from the kitchen’s own records', () => {
    const late = kitchenLate(berk, berk.tables);
    expect(late.station).toBe('expo');
    expect(late.hours.every((c) => c.dow === berk.tables.full.stretch.dow)).toBe(true);
    const dx = throughput.diagnose(berk, {});
    expect(dx.lead.id).toBe('kitchen-first');
    expect(dx.lead.say).toBe('Tables stay longer on busy Fridays, and the expo runs late at the same hours. Food first, then tables.');
    expect(dx.lead.cites).toContain('kitchen');
  });
  it('Walnut Creek’s kitchen keeps up: busy tables are compared with its own usual stay, like with like, worth the page’s own ceiling', () => {
    expect(kitchenLate(wal, wal.tables)).toBeNull();
    const v = wal.tables;
    const dx = throughput.diagnose(wal, {});
    expect(dx.lead.id).toBe('slow');
    expect(dx.lead.say).toBe(`Your room fills up mostly on ${tablesMove(v).when}. Then tables stay ${v.kpis.turnAtBusy} minutes, ${v.kpis.turnAtBusy - v.kpis.turn} longer than your usual ${v.kpis.turn}.`);
    expect(dx.lead.stake).toEqual({ value: v.ceilingWeek, unit: 'a week', claim: 'est' });
    expect(dx.clear).toBe(false);
  });
  it('empty minutes between guests are never called a slow reset', () => {
    const dx = throughput.diagnose(wal, {});
    expect(dx.findings.find((f) => f.id === 'empty').say).toBe(`Tables sat empty about ${wal.tables.kpis.reset} minutes between guests at busy times. I can not tell if that is a slow reset or nobody waiting.`);
    const f = Object.fromEntries(throughput.facts(wal).map((x) => [x.id, x.text]));
    expect(f['tables:reset']).toMatch(/includes time nobody was waiting/);
  });
  it('says what it cannot see: who waited, the real floor, its own table times, bookings', () => {
    const dx = throughput.diagnose(wal, {});
    expect(dx.needs.join(' | ')).toMatch(/who waited and who left/);
    expect(dx.needs.join(' | ')).toMatch(/floor plan/);
    expect(dx.needs.join(' | ')).toMatch(/bookings/);
    expect(dx.findings.find((f) => f.id === 'waits').say).toMatch(/modeled from your table times, not counted/);
  });
  it('remembers the room’s own tables test', () => {
    expect(throughput.diagnose(oak, {}).findings.find((f) => f.id === 'test').say).toMatch(/too small to tell/);
  });
  it('every fact figure is the page’s own figure', () => {
    const v = oak.tables;
    const f = Object.fromEntries(throughput.facts(oak).map((x) => [x.id, x.text]));
    expect(f['tables:turn']).toContain(`${v.kpis.turnAtBusy} minutes, ${v.kpis.turnAtBusy - v.kpis.turn} minutes longer than your usual ${v.kpis.turn}`);
    expect(f['tables:reset']).toContain(`${v.kpis.reset} minutes`);
    expect(f['tables:use']).toContain(`${v.kpis.seatUse}%`);
    expect(f['tables:worth']).toContain(`$${v.ceilingWeek} a week`);
    expect(f['tables:floor']).toContain(`${v.nTables} tables and ${v.seats} seats`);
    expect(f['tables:floor']).toContain('sample layout');
    const late = kitchenLate(oak, v);
    expect(f['tables:kitchen']).toContain(`${late.late} of ${late.of} busy dinner hours went over the ${late.target} minute ticket goal, and the grill holds the most late tickets`);
  });
  it('a room with no table times says what it needs instead of guessing', () => {
    const b = throughput.diagnose(blank(), {});
    expect(b.lead.id).toBe('no-data');
    expect(b.clear).toBe(true);
    expect(b.needs[0]).toMatch(/table number/);
    expect(throughput.facts(blank())).toEqual([]);
  });
  it('a room with no turn log asks for more table times and claims nothing', () => {
    const d = noTurns();
    const n = throughput.diagnose(d, {});
    expect(n.lead.id).toBe('no-goal');
    expect(n.clear).toBe(true);
    expect(n.findings.some((f) => f.stake)).toBe(false);
    expect(ids(throughput.options(d, {}, {}))).not.toContain('hold-turn');
  });
  it('a room that never filled up is told to keep guests unhurried', () => {
    const q = throughput.diagnose(quiet(), {});
    expect(q.lead.id).toBe('quiet');
    expect(ids(throughput.options(quiet(), {}, {}))).toEqual(['keep', 'count']);
  });
  it('on its own Toast checks it never models a wait: it asks for a count', () => {
    const t = throughput.diagnose(toastRoom(), {});
    expect(t.findings.find((f) => f.id === 'waits').needs).toMatch(/who waited/);
    expect(throughput.facts(toastRoom()).find((f) => f.id === 'tables:waits').text).toMatch(/Nobody has counted/);
  });
  it('a hand-entered floor and wait count are read the way the page reads them', () => {
    const floor = oak.tables.tables.map((t) => ({ id: t.id, name: t.name, seats: t.seats }));
    const waits = [{ date: oak.tables.last, hour: 19, waiting: 4, left: 2, at: 'x' }];
    const ctx = { floor, waits };
    const v2 = tablesView(oak, ctx);
    expect(v2).toEqual(tablesModel(oak.room, { floor, waits }));
    expect(throughput.facts(oak, ctx).find((f) => f.id === 'tables:count').text).toBe('Your hand count: 4 parties waited and 2 left without sitting, over 1 night.');
    // On the sample the page still models waits; the count sits beside them, labelled as the manager's.
    expect(throughput.facts(oak, ctx).find((f) => f.id === 'tables:waits').text).toMatch(/modeled/);
    expect(throughput.diagnose(oak, ctx).needs.join(' ')).not.toMatch(/who waited/);
    expect(throughput.diagnose(oak, ctx).needs.join(' ')).not.toMatch(/floor plan/);
    // Guests who left without sitting: no longer "a filling problem".
    expect(fewFull(v2)).toBe(false);
  });
});

describe('what the person says in their own words counts', () => {
  const heard = 'our wait on fridays is brutal, people walk out';
  it('guests walking out leads: acknowledged, the modeled waits called what they are, and how many asked first', () => {
    const dx = throughput.diagnose(oak, { heard });
    expect(dx.lead.id).toBe('walkout');
    expect(dx.lead.say).toBe('You see guests walking out on Fridays. My records only show a few waits, so let us count them.');
    expect(dx.lead.detail).toMatch(/may be undercounting/);
    expect(throughput.questions(oak, { heard }, {})[0].id).toBe('left');
    expect(throughput.diagnose(wal, { heard }).lead.say).toBe('You see guests walking out on Fridays. My records can not see who left, so let us count them.');
  });
  it('the count is the pick whenever guests are said to walk out', () => {
    const pick = (d, ctx, slots) => throughput.recommend(throughput.options(d, ctx, slots), slots, d, ctx).id;
    expect(pick(oak, { heard }, {})).toBe('count');
    expect(pick(oak, {}, { left: 'few' })).toBe('count');
    expect(pick(wal, {}, { left: 'many' })).toBe('count');
    expect(pick(berk, {}, { left: 'many' })).toBe('count');
    // A room on walk-ins only: the honest quote carries the count.
    expect(pick(wal, { heard }, { book: 'no' })).toBe('quote');
  });
  it('"we can’t rush people" takes the service steps off the table, said now, in the notebook or in an answer', () => {
    expect(ids(throughput.options(wal, {}, {}))).toContain('hold-turn');
    expect(ids(throughput.options(wal, { heard: 'no, we cant rush people, this is fine dining' }, {}))).not.toContain('hold-turn');
    expect(ids(throughput.options(wal, { notes: [{ id: 'n', text: 'We never rush guests', at: '2026-11-01' }] }, {}))).not.toContain('hold-turn');
    expect(ids(throughput.options(wal, {}, { 'book:text': 'but we do not rush anyone' }))).not.toContain('hold-turn');
  });
});

describe('questions only the person can answer', () => {
  it('each has 2 to 4 quick answers, a reason, and no figures', () => {
    for (const d of [oak, berk, wal, blank(), noTurns(), quiet(), toastRoom()]) {
      for (const q of throughput.questions(d, {}, { book: 'some' })) {
        expect(q.answers.length).toBeGreaterThanOrEqual(2);
        expect(q.answers.length).toBeLessThanOrEqual(4);
        expect(q.why).toBeTruthy();
        expect(q.ask).not.toMatch(/\d/);
      }
    }
  });
  it('the yes-or-no questions take only an answer: anything else is asked again', () => {
    for (const q of throughput.questions(wal, {}, { book: 'some' })) if (['book', 'pace', 'combine', 'bar', 'left'].includes(q.id)) expect(q.free, q.id).toBe(false);
  });
  it('asks only what the records cannot say', () => {
    // Walnut: the kitchen keeps up, so where guests wait is the first question.
    expect(ids(throughput.questions(wal, {}, {}))).toEqual(['door', 'book', 'combine', 'bar', 'left']);
    // Berkeley: the expo's ticket times answer where guests wait.
    expect(ids(throughput.questions(berk, {}, {}))).not.toContain('door');
    // Oakland: a filling problem. Bookings, pacing and the bar change nothing, so they are not asked.
    expect(ids(throughput.questions(oak, {}, {}))).toEqual(['combine', 'left']);
    // Unless many guests walk out: then it is a tables question again.
    expect(ids(throughput.questions(oak, {}, { left: 'many' }))).toEqual(['book', 'combine', 'bar', 'left']);
  });
  it('skips what the data or an earlier answer settles', () => {
    expect(throughput.questions(quiet(), {}, {})).toEqual([]);
    expect(ids(throughput.questions(wal, {}, { book: 'yes' }))).toEqual(['door', 'book', 'pace', 'combine', 'left']);
    expect(ids(throughput.questions(wal, {}, { book: 'no' }))).not.toContain('pace');
    const k = ids(throughput.questions(wal, {}, { door: 'kitchen' }));
    expect(k).not.toContain('combine');
    expect(k).not.toContain('bar');
  });
  it('the door question says tables stay longer when busy', () => {
    expect(throughput.questions(wal, {}, {})[0].why).toMatch(/^Tables stay longer when you are busy\./);
  });

  const q = Object.fromEntries(throughput.questions(wal, {}, { book: 'some' }).map((x) => [x.id, x]));
  const match = (id, text) => matchAnswer(text, q[id]);
  it('reads typed answers the way a person says them', () => {
    expect(match('book', 'no reservations')).toBe('no');
    expect(match('book', 'yes, and walk-ins too')).toBe('some');
    expect(match('book', 'mostly reservations')).toBe('yes');
    expect(match('book', 'yes')).toBe('yes');
    expect(match('door', 'they wait for their food')).toBe('kitchen');
    expect(match('door', 'at the host stand')).toBe('door');
    expect(match('pace', 'no cap')).toBe('open');
    expect(match('pace', 'we don\'t cap it')).toBe('open');
    expect(match('left', 'a few')).toBe('few');
    expect(match('left', 'like 10 a night')).toBe('many');
    expect(match('left', 'not many')).toBe('few');
  });
  it('graded: a walk-in room is never read as "mostly bookings"', () => {
    // An app name says they take some bookings, not most; "mostly walk-ins" is some at most.
    for (const t of ['idk, we use opentable but mostly walk ins honestly', 'yes but mostly walk-ins', 'mostly walk-ins', 'we use resy for maybe a third', 'we use Resy', 'sometimes, on weekends']) expect(match('book', t), t).toBe('some');
  });
  it('graded: pushback and a change of subject are not answers', () => {
    for (const t of ['no, we cant rush people, this is fine dining', 'ok back to tables', 'anyway', 'yes but we can\'t rush anyone']) expect(match('book', t), t).toBeNull();
    expect(match('pace', 'no, because the kitchen cannot keep up')).toBeNull();
  });
  it('graded: the commonest ways to say "not sure"', () => {
    for (const t of ['idk', 'dunno', 'no clue', 'not really sure', 'hard to say']) {
      expect(match('door', t), t).toBe('unsure');
      expect(match('pace', t), t).toBe('unsure');
    }
    expect(match('pace', 'not really')).toBe('open');
  });
  it('a lasting note only from a tap or a plain answer, never a hedge or pushback', () => {
    expect(q.book.note('yes', '')).toBe('We mostly take reservations');
    expect(q.book.note('no', 'walk-ins only')).toBe('We take walk-ins only');
    expect(q.book.note('some', 'idk, we use opentable but mostly walk ins honestly')).toBeNull();
    expect(q.book.note('some', 'we use resy for maybe a third')).toBeNull();
    expect(q.book.note('no', 'no, we can\'t rush people')).toBeNull();
    expect(q.combine.note('no', 'no, we can\'t, they are bolted')).toBe('Our tables are fixed');
  });
});

describe('options with honest tradeoffs', () => {
  const all = throughput.options(wal, {}, { book: 'some', bar: 'yes' });
  it('each has a downside, an effort, a risk with a reason, a proof and a real act', () => {
    expect(ids(all)).toEqual(['hold-turn', 'reset', 'fit', 'pace', 'count', 'quote']);
    for (const d of [oak, berk, wal]) {
      for (const o of [...all, ...throughput.options(d, {}, { door: 'both' })]) {
        expect(o.tradeoff, o.id).toBeTruthy();
        expect(EFFORT).toContain(o.effort);
        expect(o.risk.why).toBeTruthy();
        expect(o.proves).toBeTruthy();
        if (o.stake) expect(CLAIMS).toContain(o.stake.claim);
        expect(['email', 'approve', 'go', 'check']).toContain(o.act.kind);
      }
    }
  });
  it('only the service steps carry the money, the page’s own figure, and the reset never adds to it', () => {
    const staked = all.filter((o) => o.stake);
    expect(ids(staked)).toEqual(['hold-turn']);
    expect(staked[0].stake).toEqual({ value: wal.tables.ceilingWeek, unit: 'a week', claim: 'est' });
    expect(all.find((o) => o.id === 'hold-turn').act).toEqual({ kind: 'go', page: 'throughput', goId: tablesMove(wal.tables).id });
    expect(all.find((o) => o.id === 'reset').tradeoff).toMatch(/not on top of it/);
    expect(all.find((o) => o.id === 'reset').tradeoff).toMatch(/some of that was nobody waiting/);
  });
  it('graded: the service steps never rush the guest, and never repeat the reset', () => {
    const hold = all.find((o) => o.id === 'hold-turn');
    expect(hold.say).toMatch(/quiet hours stay unhurried/);
    expect(hold.say).toMatch(/check ready the moment they ask/);
    expect(hold.say).not.toMatch(/when plates clear|reset/);
    expect(hold.title).not.toMatch(/\d+ minutes/);
    expect(hold.risk.level).toBe('medium');
    expect(hold.tradeoff).toMatch(/rushed/);
  });
  it('graded: a filling problem gets the count, the free seating rule and keep; nothing that hurries anyone', () => {
    expect(ids(throughput.options(oak, {}, {}))).toEqual(['kitchen', 'count', 'fit', 'keep']);
    expect(ids(throughput.options(oak, {}, { left: 'many' }))).toEqual(['kitchen', 'reset', 'fit', 'count', 'quote']);
  });
  it('graded: "both" and "not sure" still put the kitchen on the table', () => {
    expect(ids(throughput.options(wal, {}, { door: 'both' }))[0]).toBe('kitchen');
    expect(ids(throughput.options(wal, {}, { door: 'unsure' }))[0]).toBe('kitchen');
    expect(ids(throughput.options(wal, {}, { door: 'door' }))).not.toContain('kitchen');
    for (const door of ['kitchen', 'both', 'unsure']) expect(throughput.options(wal, {}, { door })[0].handoff).toEqual({ area: 'kitchen' });
  });
  it('different answers lead to a different pick', () => {
    const pick = (d, slots) => throughput.recommend(throughput.options(d, {}, slots), slots, d, {}).id;
    expect(pick(wal, {})).toBe('count');
    expect(pick(wal, { door: 'kitchen' })).toBe('kitchen');
    expect(pick(wal, { door: 'both' })).toBe('kitchen');
    expect(pick(wal, { door: 'unsure' })).toBe('count');
    expect(pick(wal, { book: 'yes' })).toBe('pace');
    expect(pick(wal, { book: 'no' })).toBe('quote');
    expect(pick(wal, { book: 'no', door: 'door' })).toBe('quote');
    expect(pick(oak, {})).toBe('kitchen');
    expect(pick(oak, { left: 'none' })).toBe('kitchen');
    expect(pick(oak, { left: 'unsure' })).toBe('kitchen');
    expect(pick(quiet(), {})).toBe('keep');
    expect(pick(berk, {})).toBe('kitchen');
    expect(pick(berk, { door: 'door' })).toBe('count');
    expect(throughput.recommend(throughput.options(blank(), {}, {}), {}).id).toBe('connect');
    expect(throughput.recommend(throughput.options(berk, {}, {}), {}, berk, {}).why).toBe('Let us see if it is the food first: the expo runs late on Fridays.');
  });
  it('the drafts carry no figure the records cannot back, and never a booking cap nobody gave', () => {
    const v = wal.tables;
    const reset = resetDraft(wal, v).body;
    expect(reset).toContain(`within ${PLAN_RESET_MIN} minutes`);
    expect(reset).not.toContain(`${v.kpis.reset} minutes`);
    expect(reset).not.toMatch(/run out of tables/);
    expect(paceDraft(wal, v, {}).body).not.toMatch(/\d+ (tables|covers|parties)/);
    expect(hostDraft(wal, v, { combine: 'yes' }).body).toMatch(/push two two-tops together/);
    expect(hostDraft(wal, v, { combine: 'no' }).body).not.toMatch(/push two/);
    expect(countDraft(wal).to).toBe('the host team');
    for (const x of [resetDraft(wal, v), paceDraft(wal, v), hostDraft(wal, v), countDraft(wal)]) expect(x.body).toContain(wal.profile.gm);
  });
});

describe('whole conversations, graded', () => {
  it('tapper on Oakland: the scale, two questions, the count picked, a draft, and a follow-up', () => {
    const { thread, turns } = talk(oak, [
      'How can I turn tables faster?',
      { answer: 'yes' },
      'What is our labour cost?',
      { answer: 'none' },
      'the second choice',
      'I did it',
      'did it work?',
    ]);
    clean(turns);
    const [open, combine, aside, left, pick, , follow] = turns.map((s) => s.turn);
    expect(open.area).toBe('throughput');
    expect(open.finding).toBe('filling');
    expect(open.stake).toBeFalsy();
    expect(open.ask.id).toBe('combine');
    expect(combine.ask.id).toBe('left');
    expect(combine.remember).toBe('Our tables can be pushed together');
    // A question mid-thread is answered the old way while the open question waits.
    expect(aside.area).toBe('general');
    expect(left.stage).toBe('options');
    expect(ids(left.options)).toEqual(['kitchen', 'count', 'fit', 'keep']);
    expect(left.recommend.id).toBe('kitchen');
    expect(pick.stage).toBe('plan');
    expect(pick.act.kind).toBe('email');
    expect(pick.act.to).toBe('the host team');
    expect(follow.check.status).toBe('waiting');
    expect(thread.chosen.metric).toBe('counted');
    expect(thread.told.map((x) => x.id)).toEqual(['combine', 'left']);
  });
  it('walk-out owner: heard, asked how many, and the count is the pick', () => {
    const { turns } = talk(oak, ['our wait on fridays is brutal, people walk out', 'a few', 'yes easily', 'your pick']);
    clean(turns);
    const [open, few, opts, plan] = turns.map((s) => s.turn);
    expect(open.say).toMatch(/^You see guests walking out on Fridays\./);
    expect(open.ask.id).toBe('left');
    expect(few.ask.id).toBe('combine');
    expect(opts.recommend.id).toBe('count');
    expect(plan.act.subject).toBe('Counting who waits');
  });
  it('messy owner on Berkeley: no wrong note, pushback asked again, a change of subject asked again', () => {
    const { thread, turns } = talk(berk, [
      'tables are slow',
      'idk, we use opentable but mostly walk ins honestly',
      'no, we cant rush people, this is fine dining',
      'idk',
      'ok back to tables',
      { answer: 'no' },
    ]);
    clean(turns);
    const [open, book, push, idk, back] = turns.map((s) => s.turn);
    expect(open.finding).toBe('kitchen-first');
    expect(book.remember).toBeUndefined();
    expect(turns[1].thread.slots.book).toBe('some');
    expect(push.ask.id).toBe('pace');
    expect(push.remember).toBeUndefined();
    expect(turns[2].thread.slots.pace).toBeUndefined();
    expect(idk.say).toMatch(/not sure/);
    expect(turns[3].thread.slots.pace).toBe('unsure');
    expect(back.ask.id).toBe(idk.ask.id);
    expect(Object.values(turns[4].thread.slots)).not.toContain('ok back to tables');
    expect(thread.told.every((x) => !x.note || !/mostly take reservations|walk-ins only/.test(x.note))).toBe(true);
    // The pick never claims "you book most tables".
    const last = turns.at(-1).turn;
    if (last.recommend) expect(last.recommend.why).not.toMatch(/book most tables/);
  });
  it('the kitchen choice opens the kitchen consultant in the same conversation, with what the owner said', () => {
    const { turns, thread } = talk(wal, ['Our tables are slow on Fridays', 'they wait for their food, tickets take 40 minutes', 'Walk-ins only', { answer: 'few' }, 'the kitchen one'], {}, [purchasing, throughput, kitchen]);
    clean(turns);
    const opts = turns[3].turn;
    expect(opts.stage).toBe('options');
    expect(opts.recommend.id).toBe('kitchen');
    const handed = turns[4].turn;
    expect(handed.handoff).toMatchObject({ from: 'throughput', area: 'kitchen', option: 'kitchen' });
    expect(thread.area).toBe('kitchen');
    expect(thread.told.find((x) => x.id === 'door').answer).toMatch(/40 minutes/);
  });
  it('with no kitchen consultant registered, the kitchen choice is still a screen', () => {
    const { turns } = talk(wal, ['Our tables are slow on Fridays', 'they wait for their food', 'Walk-ins only', { answer: 'none' }]);
    clean(turns);
    const last = turns.at(-1).turn;
    expect(last.recommend.id).toBe('kitchen');
    expect(last.options[0].act).toEqual({ kind: 'go', page: 'kitchen' });
  });
  it('the notebook answers a question it already knows', () => {
    const { turns } = talk(wal, ['How do I seat more guests?', { answer: 'door' }], { notes: [{ id: 'n1', text: 'We take walk-ins only', at: '2026-11-01' }] });
    clean(turns);
    const second = turns[1].turn;
    expect(second.ask?.id).not.toBe('book');
    expect(second.ask?.id).not.toBe('pace');
  });
});

describe('a whole conversation on a room with no table times', () => {
  it('says what it needs, asks only what still matters, and hands over a screen', () => {
    const d = blank();
    const { turns } = talk(d, ['Are we turning tables fast enough?', { answer: 'door' }, { answer: 'no' }, { answer: 'none' }, 'yes', 'I did it', 'did it work?']);
    clean(turns);
    const [open, , , opts, plan, , follow] = turns.map((s) => s.turn);
    expect(open.say).toMatch(/table number from Toast/);
    expect(open.needs[0]).toMatch(/table number/);
    expect(open.stake).toBeFalsy();
    expect(opts.stage).toBe('options');
    expect(ids(opts.options)).toEqual(['connect', 'count']);
    expect(opts.recommend.id).toBe('connect');
    expect(plan.act).toEqual({ kind: 'go', page: 'inputs' });
    expect(follow.check.status).toBe('waiting');
  });
});

describe('follow-up reads the tables again', () => {
  const k = wal.tables.kpis;
  it('waits while nothing moved, and says the sample only moves with real checks', () => {
    const fu = throughput.followUp(wal, {}, {}, { id: 'reset', metric: 'reset', before: k.reset });
    expect(fu.check.status).toBe('waiting');
    expect(fu.detail).toMatch(/sample/);
  });
  it('says it worked, or went the wrong way, against what it was when chosen', () => {
    expect(throughput.followUp(wal, {}, {}, { metric: 'turnAtBusy', before: k.turnAtBusy + 10 }).check.status).toBe('worked');
    expect(throughput.followUp(wal, {}, {}, { metric: 'turnAtBusy', before: k.turnAtBusy - 10 }).check.status).toBe('worse');
  });
  it('keeping tables unhurried is judged against how often the room ran full when chosen', () => {
    expect(throughput.followUp(oak, {}, {}, { metric: 'full', before: oak.tables.full.window }).check.status).toBe('worked');
    expect(throughput.followUp(oak, {}, {}, { metric: 'full', before: 0 }).check.status).toBe('worse');
  });
  it('a count added after the choice is the proof, and reopens the choices', () => {
    const waits = [{ date: oak.tables.last, hour: 19, waiting: 4, left: 2, at: 'x' }];
    const fu = throughput.followUp(oak, { waits }, {}, { metric: 'counted', before: 0 });
    expect(fu.check.status).toBe('worked');
    expect(fu.reopen).toBe(true);
    expect(fu.say).toBe('Your count is in: 4 parties waited and 2 left without sitting.');
    expect(throughput.followUp(oak, {}, {}, { metric: 'counted', before: 0 }).check.status).toBe('waiting');
  });
  it('the kitchen choice is followed by the kitchen', () => {
    expect(throughput.followUp(oak, {}, {}, { metric: 'kitchen' }).act).toEqual({ kind: 'go', page: 'kitchen' });
  });
});
