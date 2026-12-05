// The Wire: the brain's new learning, joined into the move order, Mise's briefs, Sous's facts and Covercast.
// Each test here fails without the wiring (the old brainRank had no `outcomes`, roomMoves no `orderMoves`,
// callBrief no learning, covercastRoom no quality or tune, sousFacts no learning or forecast facts).
import { describe, expect, it } from 'vitest';

import { brainRank } from '../lib/ai/brain.js';
import { casebook } from '../lib/ai/casebook.js';
import { addEdit, editStats } from '../lib/ai/edits.js';
import { answeredCalls, briefLearning, designsFor, exploreFor, learningFacts, outcomesFor, proposalOf, realCases, sizesFor } from '../lib/ai/learning.js';
import { rankMoves, respectNotes, sousLearned } from '../lib/ai/learn.js';
import { callBrief, withMise } from '../lib/ai/mise.js';
import { sousMoves, sousRemember } from '../lib/ai/moves.js';
import { orderMoves, roomMoves } from '../lib/ai/room-moves.js';
import { addSignal } from '../lib/ai/signals.js';
import { forecastFacts, numbersOk, sousFacts, sousNoticed, sousToday } from '../lib/ai/sous.js';
import { exploreDay } from '../lib/ai/explore.js';
import { covercastRoom, qualityFeeds, seriesFromSample } from '../lib/data/forecast/index.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';

const NOW = Date.parse('2026-10-27T19:00:00Z');
const ASOF = '2026-12-01';
const ROOMS = Object.keys(SEED.rooms);
const room = (id) => deriveRoom(SEED, id);

/** A real group's closed test window (server/proof.ts shape), months apart so nothing overlaps unless asked. */
const win = (id, { status = 'verified', title = 'Trim one server from Tuesday lunch', lever = 'labor', month = 1, est = 400, point = 400, roomId = 'oakland' } = {}) => ({
  id, roomId, lever, title, status, estCents: est * 100, pointCents: point * 100, lowCents: point * 50,
  startedAt: `2026-0${month}-01T00:00:00Z`, closedAt: `2026-0${month}-28T00:00:00Z`,
});
const held = [win('a', { month: 1 }), win('b', { month: 3 }), win('c', { month: 5 })];

/** The order before this change: the room's record, then the brain with no results, then the notes. */
function legacyOrder(d, saved = {}) {
  const today = sousToday(d, { now: NOW });
  const memory = sousRemember(sousNoticed(d), {}, NOW);
  const learned = sousLearned(d, { mem: {}, acts: [] });
  const day = { tasks: [], assigned: today.view?.assigned || {}, open: today.open, fences: null, credits: null, now: NOW };
  const ranked = rankMoves(sousMoves(d, { noticed: memory.active, card: today.card, role: 'owner', quietIds: memory.quietIds, day }), learned);
  return respectNotes(brainRank(ranked, d, { signals: saved['brain.signals'] || [], calls: [] }), []);
}

describe('the move order learns from results, and only from a real group', () => {
  it('leaves every sample room byte-for-byte the same with no real windows', () => {
    for (const id of ROOMS) {
      const d = room(id);
      const before = legacyOrder(d);
      expect(JSON.stringify(roomMoves(d, {}, { now: NOW }))).toBe(JSON.stringify(before));
      expect(JSON.stringify(roomMoves(d, {}, { now: NOW, windows: [], learn: null }))).toBe(JSON.stringify(before));
    }
  });

  it('learns from windows only when the caller opts in (a sample\'s windows never teach the order)', () => {
    const d = room('oakland');
    // Three menu price tests that did not hold: enough to move Oakland's menu price moves down once learned from.
    const sank = [1, 3, 5].map((m) => win(`p${m}`, { month: m, lever: 'menu', title: 'Raise the price of the burger', status: 'reversed', point: -200 }));
    const learned = roomMoves(d, {}, { now: NOW, windows: sank, learn: sank });
    expect(learned.some((m) => m.learnedResult)).toBe(true);
    // A sample visitor's proof windows handed in as `windows` (for today's card) teach nothing by default.
    const plain = roomMoves(d, {}, { now: NOW, windows: sank });
    expect(plain.some((m) => m.learnedResult)).toBe(false);
    expect(JSON.stringify(plain)).toBe(JSON.stringify(roomMoves(d, {}, { now: NOW, windows: sank, learn: null })));
  });

  it('reads no outcomes for a sample and outcome stats for a real group', () => {
    const d = room('oakland');
    expect(outcomesFor(d, [], { asOf: ASOF })).toBeNull();
    expect(outcomesFor(d, null, { asOf: ASOF })).toBeNull();
    expect(realCases(d, undefined)).toEqual([]);
    const s = outcomesFor(d, held, { asOf: ASOF });
    expect(s['labor:cut']).toMatchObject({ reads: 3, held: 3 });
  });

  it('brainRank puts a kind that held up first, never moves anything urgent, and is unchanged without outcomes', () => {
    const d = room('oakland');
    const moves = [
      { id: 'urgent', topic: 'labor', title: 'Add a server tonight', source: 'today' },
      { id: 'other', topic: 'purchasing', title: 'Ask for the old produce price' },
      { id: 'cut', topic: 'labor', title: 'Trim one server from Tuesday lunch' },
    ];
    expect(brainRank(moves, d, {}).map((m) => m.id)).toEqual(['urgent', 'other', 'cut']);
    const outcomes = outcomesFor(d, held, { asOf: ASOF });
    const out = brainRank(moves, d, { outcomes });
    expect(out.map((m) => m.id)).toEqual(['urgent', 'cut', 'other']);
    expect(out[1].learnedResult).toMatchObject({ kind: 'held', reads: 3, held: 3 });
    // orderMoves (the one order the browser and server share) does the same from the windows themselves.
    expect(orderMoves(moves, d, {}, { windows: held, today: ASOF }).map((m) => m.id)).toEqual(['urgent', 'cut', 'other']);
    expect(orderMoves(moves, d, {}, { windows: null, today: ASOF }).map((m) => m.id)).toEqual(['urgent', 'other', 'cut']);
  });
});

describe('a second choice, offered and never reordering', () => {
  it('offers nothing without answered calls, and on an exploration day marks only the lead and its alternative', () => {
    const d = { ...room('oakland'), id: 'r-explore' };
    const moves = [
      { id: 'lead', topic: 'labor', title: 'Trim one server from Tuesday lunch', act: { kind: 'check' } },
      { id: 'alt', topic: 'labor', title: 'Trim one server from Wednesday lunch', act: { kind: 'check' } },
      { id: 'third', topic: 'purchasing', title: 'Ask for the old produce price', act: { kind: 'check' } },
    ];
    let day = '2026-12-01';
    for (let k = 0; k < 400 && !exploreDay(d.id, day); k++) day = new Date(Date.parse(`${day}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
    expect(exploreDay(d.id, day)).toBe(true);
    expect(exploreFor(moves, d, {}, { today: day })).toBe(moves);
    let signals = [];
    for (let i = 0; i < 15; i++) signals = addSignal(signals, { id: `c${i}`, topic: 'labor', title: 'Trim one server', act: 'approved' }, Date.parse('2026-11-01T12:00:00Z') + i * 36e5);
    expect(answeredCalls(signals, NOW)).toBe(15);
    const out = exploreFor(moves, d, { 'brain.signals': signals }, { today: day });
    expect(out.map((m) => m.id)).toEqual(['lead', 'alt', 'third']);
    expect(out[0].explore).toMatchObject({ alt: 'alt', rate: 0.1, day });
    expect(out[1].exploreOf).toBe('lead');
    // Mise names the second choice in one plain line.
    const b = withMise(d, out, casebook(d, {}));
    expect(b[0].mise.also.text).toBe('You could also try: Trim one server from Wednesday lunch.');
  });
});

describe("Mise's brief carries what the brain learned", () => {
  it('adds the person’s usual edit and where it would start, never for a price', () => {
    let log = [];
    for (let i = 0; i < 3; i++) log = addEdit(log, { id: `call${i}`, topic: 'labor', kind: 'cut', field: 'servers', from: 6, to: 5, reason: 'slower', day: `2026-11-0${i + 1}` }, Date.parse('2026-11-05T12:00:00Z'));
    const move = { id: 'm', topic: 'labor', title: 'Trim one server from Tuesday lunch', act: { kind: 'check', servers: 6 } };
    expect(proposalOf(move)).toEqual({ field: 'servers', value: 6 });
    const d = room('oakland');
    expect(callBrief(move, d, undefined, { edits: editStats(log.slice(0, 2)) }).edits).toBeUndefined();
    expect(briefLearning(move, d, {})).toEqual({});
    const withEdits = callBrief(move, d, undefined, { edits: editStats(log) });
    expect(withEdits.edits).toMatchObject({ start: 5, field: 'servers', proposed: 6 });
    expect(withEdits.edits.text).toBe('You usually change this from 6 to 5');
    const price = { id: 'p', topic: 'menu', title: 'Raise the burger price', act: { kind: 'check', price: 14 } };
    expect(proposalOf(price)).toBeNull();
    expect(log).toHaveLength(3);
  });

  it('shows how big this kind of change has been on the brief, from a real group\'s verified windows (as the Pass builds it)', () => {
    const d = room('oakland');
    const move = { id: 'cut', topic: 'labor', title: 'Trim one server from Tuesday lunch' };
    // The Pass (components/sous.jsx useLocalSous) passes sizesFor(...) to withMise; a sample passes no windows and gets none.
    expect(sizesFor(d, null, { asOf: ASOF })).toBeNull();
    expect(withMise(d, [move], casebook(d, {}), { sizes: sizesFor(d, null, { asOf: ASOF }), today: ASOF })[0].mise.effect).toBeUndefined();
    const sizes = sizesFor(d, held, { asOf: ASOF });
    const b = withMise(d, [move], casebook(d, { windows: held, today: ASOF }), { sizes, today: ASOF })[0].mise;
    expect(b.effect).toMatchObject({ n: 3, claim: 'mod' });
    expect(b.effect.share).toBeGreaterThan(0);
  });

  it('proposes the alternating-day test for a labor move, and the brief says a person starts it', () => {
    const d = room('berkeley');
    const move = { id: 'do:plan:bk-lunch', topic: 'labor', title: 'Trim one server from weekday lunch' };
    const k = casebook(d, {}).consultants.find((c) => c.topic === 'labor');
    const b = callBrief(move, d, k, { today: SEED.now.iso, seedNow: SEED.now.iso });
    expect(b.test).toMatchObject({ design: 'switchback', claim: 'Causal', books: false, starts: 'person' });
    expect(b.measure).toMatch(/alternating days/);
    expect(b.measure).toMatch(/Nothing counts as saved until a test verifies it/);
    // With no learning passed the brief is exactly as before.
    expect(callBrief(move, d, k)).toEqual(callBrief(move, d, k, {}));
    expect(callBrief(move, d, k).test).toBeUndefined();
    expect(designsFor([move], d, { today: SEED.now.iso, seedNow: SEED.now.iso })[0].design).toBe('switchback');
  });
});

describe('Sous facts from the learning', () => {
  it('adds nothing but the tests that could teach on a sample room, each with say and todo that pass the figure check', () => {
    for (const id of ROOMS) {
      const d = room(id);
      const moves = roomMoves(d, {}, { now: NOW });
      const facts = learningFacts(d, {}, { windows: null, asOf: SEED.now.iso, moves, seedNow: SEED.now.iso });
      expect(facts.map((f) => f.id).every((x) => x === 'test:alternating')).toBe(true);
      for (const f of facts) { expect(f.say && f.todo).toBeTruthy(); expect(numbersOk(f.say, f.text)).toBe(true); }
      // Without moves, the sample learns nothing at all.
      expect(learningFacts(d, {}, { windows: [], asOf: ASOF })).toEqual([]);
    }
  });

  it('says what made money here once a real group has three clear reads, and sousFacts carries it', () => {
    const d = room('oakland');
    const facts = learningFacts(d, {}, { windows: held, asOf: ASOF });
    const f = facts.find((x) => x.id === 'learn:outcomes');
    expect(f).toBeTruthy();
    expect(numbersOk(f.say, f.text)).toBe(true);
    const all = sousFacts(d, { learning: facts });
    expect(all.some((x) => x.id === 'learn:outcomes')).toBe(true);
    expect(sousFacts(d, {}).some((x) => x.id === 'learn:outcomes')).toBe(false);
  });
});

describe('Covercast leaves bad days out before it learns, and checks itself', () => {
  const r = SEED.rooms.oakland;
  it('is the same forecast on a sample room, with nothing left out and an identity tune', () => {
    const f = covercastRoom(r, { accuracy: false });
    expect(f.ready).toBe(true);
    expect(f.quality.blocked).toEqual([]);
    expect(f.tune.drift).toEqual({});
    expect(f.tune.widen).toBe(1);
    expect(f.covers.tuned).toBeUndefined();
    expect(forecastFacts(f, 'Oakland').filter((x) => x.id === 'data:blocked')).toEqual([]);
  });

  it('leaves a typo-looking day of a room’s own data out, and Sous says so', () => {
    const s = seriesFromSample(r);
    const days = s.days.map((d) => ({ ...d, source: 'pos' }));
    const at = days.length - 20;
    days[at] = { ...days[at], net: days[at].net * 10 };
    const f = covercastRoom(r, { series: { ...s, days }, accuracy: false });
    expect(f.quality.blocked).toContain(days[at].iso);
    expect(f.quality.counts.typo).toBeGreaterThanOrEqual(1);
    const q = forecastFacts(f, 'Oakland').find((x) => x.id === 'data:blocked');
    expect(q).toBeTruthy();
    expect(numbersOk(q.say, q.text)).toBe(true);
    // The same forecast again (it reads only the room and the series): browser and server agree.
    expect(covercastRoom(r, { series: { ...s, days }, accuracy: false }).quality).toEqual(f.quality);
  });

  it('reads a room’s feeds for the quality check from the room itself', () => {
    expect(qualityFeeds({ feeds: { Toast: ['stale', 'Tue'], '7shifts': ['healthy', 'now'] } })).toEqual([{ name: 'Toast', state: 'stale' }, { name: '7shifts', state: 'healthy' }]);
    expect(qualityFeeds({ fromToast: { end: '2026-11-30' } })).toEqual([{ name: 'Toast', state: 'healthy', dataEnd: '2026-11-30' }]);
  });
});
