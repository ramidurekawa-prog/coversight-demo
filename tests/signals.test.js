import { describe, expect, it } from 'vitest';

import { moveKind } from '../lib/ai/record.js';
import { IGNORE_DAYS, LEARN_MIN, SIGNALS_BYTES, SIGNALS_MAX, SIGNALS_VERSION, SIGNAL_ACTS, addSignal, answerToken, callsFrom, rankBySignals, signalFact, signalLessons, signalStats, trustOf } from '../lib/ai/signals.js';

const T0 = Date.parse('2026-11-02T15:00:00Z');
const H = 36e5;
const DAY = 24 * H;
/** Feed [id, act, hoursAfterT0, title?, topic?] rows through addSignal, in order. */
const build = (steps, log = []) => steps.reduce((l, [id, act, h = 0, title = 'Trim one server from Tuesday lunch', topic = 'labor']) => addSignal(l, { id, topic, title, act }, T0 + h * H), log);
/** `n` labor cuts shown then answered `act` two hours later, a day apart. */
const answered = (n, act, prefix = act, title = 'Trim one server from Tuesday lunch', topic = 'labor') => Array.from({ length: n }, (_, i) => [[`${prefix}${i}`, 'shown', i * 24, title, topic], [`${prefix}${i}`, act, i * 24 + 2, title, topic]]).flat();

describe('the signal log', () => {
  it('has the agreed constants', () => {
    expect(SIGNALS_VERSION).toBe('signals-1');
    expect(SIGNALS_MAX).toBe(400);
    expect(SIGNAL_ACTS).toEqual(['shown', 'opened', 'approved', 'edited', 'aside']);
    expect(IGNORE_DAYS).toBe(3);
    expect(LEARN_MIN).toBe(3);
  });

  it('keeps a row per signal, newest first, with the kind read from the title', () => {
    const log = build([['a', 'shown', 0], ['a', 'approved', 2]]);
    expect(log).toEqual([
      { id: 'a', topic: 'labor', kind: 'cut', act: 'approved', at: new Date(T0 + 2 * H).toISOString() },
      { id: 'a', topic: 'labor', kind: 'cut', act: 'shown', at: new Date(T0).toISOString() },
    ]);
    expect(log[0].kind).toBe(moveKind('Trim one server from Tuesday lunch'));
    expect(addSignal([], { id: 'b', topic: 'menu', title: 'Trim x', kind: 'price', act: 'shown' }, T0)[0].kind).toBe('price');
  });

  it('counts shown and opened once per call per calendar day', () => {
    const one = build([['a', 'shown', 0], ['a', 'opened', 1]]);
    const again = build([['a', 'shown', 3], ['a', 'opened', 4]], one);
    expect(again).toBe(one);
    const other = build([['b', 'shown', 3]], one);
    expect(other).toHaveLength(3);
    const nextDay = build([['a', 'shown', 24], ['a', 'opened', 25]], one);
    expect(nextDay).toHaveLength(4);
  });

  it('returns the same array for anything that is not a signal, and for a double tap', () => {
    const log = build([['a', 'shown', 0], ['a', 'approved', 1]]);
    expect(addSignal(log, { id: 'a', topic: 'labor', act: 'liked' }, T0)).toBe(log);
    expect(addSignal(log, { topic: 'labor', act: 'shown' }, T0)).toBe(log);
    expect(addSignal(log, { id: 'a', act: 'shown' }, T0)).toBe(log);
    expect(addSignal(log, { id: 'a', topic: 'labor', act: 'approved' }, T0 + 2 * H)).toBe(log);
    // A change of mind is a new answer.
    expect(addSignal(log, { id: 'a', topic: 'labor', act: 'aside' }, T0 + 2 * H)).toHaveLength(3);
    expect(addSignal(undefined, { id: 'a', topic: 'labor', act: 'shown' }, T0)).toHaveLength(1);
  });

  it('is capped by count and by size, dropping the oldest', () => {
    let log = [];
    for (let i = 0; i < SIGNALS_MAX + 25; i++) log = addSignal(log, { id: `c${i}`, topic: 'labor', title: 'Trim', act: 'shown' }, T0 + i * 1000);
    expect(log.length).toBeLessThanOrEqual(SIGNALS_MAX);
    // Small enough for the usual limit on a saved decision (20,000 bytes in server/actions.ts).
    expect(JSON.stringify(log).length).toBeLessThanOrEqual(SIGNALS_BYTES);
    expect(SIGNALS_BYTES).toBeLessThan(20_000);
    expect(log.length).toBeGreaterThan(150);
    expect(log[0].id).toBe(`c${SIGNALS_MAX + 24}`);
    // Whatever is kept is the newest run, in order.
    expect(log.map((s) => s.id)).toEqual(Array.from({ length: log.length }, (_, i) => `c${SIGNALS_MAX + 24 - i}`));
  });

  it('when full, lets go of an answered call’s "shown" before it lets go of any answer', () => {
    let log = [];
    for (let i = 0; i < 300; i++) {
      log = addSignal(log, { id: `c${i}`, topic: 'labor', title: 'Trim', act: 'shown' }, T0 + i * DAY);
      log = addSignal(log, { id: `c${i}`, topic: 'labor', title: 'Trim', act: i % 2 ? 'approved' : 'aside' }, T0 + i * DAY + H);
    }
    expect(JSON.stringify(log).length).toBeLessThanOrEqual(SIGNALS_BYTES);
    const answers = log.filter((s) => s.act !== 'shown');
    // More answers are kept than a plain "drop the oldest" would leave room for.
    expect(answers.length).toBeGreaterThan(log.length * 0.9);
    expect(callsFrom(log).filter((c) => c.state !== 'open').length).toBe(answers.length);
  });

  it('counts a day as the restaurant’s own day when it is given, not the UTC date', () => {
    // Tuesday 3:30 pm and 6 pm Pacific fall on two UTC dates and are one day at the restaurant.
    const tue = (h, m = 0) => Date.parse(`2026-11-03T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00-08:00`);
    const sig = { id: 'a', topic: 'labor', title: 'Trim', act: 'shown' };
    const one = addSignal([], { ...sig, day: '2026-11-03' }, tue(15, 30));
    expect(one[0]).toMatchObject({ day: '2026-11-03' });
    expect(addSignal(one, { ...sig, day: '2026-11-03' }, tue(18))).toBe(one);
    const two = addSignal(one, { ...sig, day: '2026-11-04' }, tue(17) + DAY);
    expect(callsFrom(two)[0]).toMatchObject({ shownDays: 2, state: 'open' });
    // The same taps with no day given read as three UTC dates: the mistake the day is there to prevent.
    let utc = addSignal([], sig, tue(15, 30));
    utc = addSignal(utc, sig, tue(18));
    utc = addSignal(utc, sig, tue(17) + DAY);
    expect(callsFrom(utc)[0].shownDays).toBe(3);
    // A day that is not a date is not kept.
    expect(addSignal([], { ...sig, day: 'Tuesday' }, T0)[0].day).toBeUndefined();
  });

  it('marks a call that came from something urgent, and nothing else', () => {
    const base = { id: 'n', topic: 'comps', title: 'Trim voids', act: 'shown' };
    expect(addSignal([], { ...base, src: 'noticed' }, T0)[0].src).toBe('noticed');
    expect(addSignal([], { ...base, src: 'plan' }, T0)[0].src).toBeUndefined();
    expect(callsFrom(addSignal([], { ...base, src: 'today' }, T0))[0].urgent).toBe(true);
    expect(callsFrom(addSignal([], base, T0))[0].urgent).toBe(false);
  });

  it('gives a token that changes with every answer, even when the log is full, and never for a look', () => {
    let log = build([['a', 'shown', 0]]);
    expect(answerToken(log)).toBe('');
    log = build([['a', 'approved', 1]], log);
    const first = answerToken(log);
    expect(answerToken(build([['b', 'shown', 2], ['b', 'opened', 3]], log))).toBe(first);
    // A full log whose oldest entry is an answer: a new answer pushes it off, the count stays, the token moves.
    let full = [];
    for (let i = 0; i < 400; i++) full = addSignal(full, { id: `c${i}`, topic: 'labor', title: 'Trim', act: 'approved' }, T0 + i * H);
    const count = full.filter((s) => s.act === 'approved' || s.act === 'aside').length;
    const next = addSignal(full, { id: 'new', topic: 'labor', title: 'Trim', act: 'aside' }, T0 + 500 * H);
    expect(next.filter((s) => s.act === 'approved' || s.act === 'aside').length).toBe(count);
    expect(answerToken(next)).not.toBe(answerToken(full));
  });
});

describe('one row per call', () => {
  it('reads how each call ended and how long the answer took', () => {
    const log = build([
      ['a', 'shown', 0], ['a', 'opened', 1], ['a', 'edited', 2], ['a', 'approved', 5],
      ['b', 'shown', 0], ['b', 'aside', 30],
      ['c', 'shown', 0],
    ]);
    const by = Object.fromEntries(callsFrom(log, T0 + 40 * H).map((c) => [c.id, c]));
    expect(by.a).toMatchObject({ id: 'a', topic: 'labor', kind: 'cut', first: new Date(T0).toISOString(), shownDays: 1, opened: true, edited: true, state: 'approved', hours: 5 });
    expect(by.b).toMatchObject({ opened: false, edited: false, state: 'aside', hours: 30 });
    expect(by.c).toMatchObject({ state: 'open', hours: null, shownDays: 1, ignoredAt: null });
  });

  it('is ignored once shown on three different days with no answer, not before', () => {
    const two = build([['a', 'shown', 0], ['a', 'shown', 24]]);
    expect(callsFrom(two)[0]).toMatchObject({ shownDays: 2, state: 'open' });
    const three = build([['a', 'shown', 48]], two);
    expect(callsFrom(three)[0]).toMatchObject({ shownDays: IGNORE_DAYS, state: 'ignored', hours: null, ignoredAt: new Date(T0 + 48 * H).toISOString() });
    // Opening it is not an answer; an answer on day four is.
    expect(callsFrom(build([['a', 'opened', 49]], three))[0].state).toBe('ignored');
    expect(callsFrom(build([['a', 'approved', 72]], three))[0]).toMatchObject({ state: 'approved', hours: 72 });
  });

  it('lets the latest answer win', () => {
    const log = build([['a', 'shown', 0], ['a', 'aside', 1], ['a', 'approved', 3]]);
    expect(callsFrom(log)[0]).toMatchObject({ state: 'approved', hours: 3 });
  });

  it('survives a log that is missing or has junk in it', () => {
    expect(callsFrom(undefined)).toEqual([]);
    expect(callsFrom([null, { id: 'x' }, { id: 'y', topic: 'labor', act: 'shown', at: 'never' }])).toEqual([]);
    expect(signalStats(null)).toEqual({});
  });
});

describe('what the answers add up to', () => {
  const log = build([
    ...answered(7, 'approved'),
    ...answered(1, 'aside'),
    ['open0', 'shown', 300],
    ['ign0', 'shown', 0], ['ign0', 'shown', 24], ['ign0', 'shown', 48],
    ...answered(1, 'approved', 'menu', 'Raise the burger to $18', 'menu'),
  ]);
  const stats = signalStats(log, T0 + 20 * DAY);

  it('keys by area and kind, with trust = (approved + 1) / (answered + 2)', () => {
    expect(Object.keys(stats).sort()).toEqual(['labor:cut', 'menu:price']);
    expect(stats['labor:cut']).toEqual({ topic: 'labor', kind: 'cut', calls: 10, approved: 7, aside: 1, ignored: 1, open: 1, edited: 0, opened: 0, answered: 8, doubted: 0, trust: 8 / 10, decideHours: 2 });
    expect(stats['menu:price'].trust).toBeCloseTo(2 / 3);
    expect(trustOf(stats, 'labor', 'cut')).toBe(0.8);
    expect(trustOf(stats, 'kitchen', 'par')).toBe(0.5);
    expect(trustOf(undefined, 'labor', 'cut')).toBe(0.5);
  });

  it('takes the median hours of approved calls only', () => {
    const s = signalStats(build([
      ['a', 'shown', 0], ['a', 'approved', 1],
      ['b', 'shown', 0], ['b', 'approved', 4],
      ['c', 'shown', 0], ['c', 'approved', 40],
      ['d', 'shown', 0], ['d', 'aside', 500],
    ]));
    expect(s['labor:cut'].decideHours).toBe(4);
    expect(signalStats(build([['d', 'shown', 0], ['d', 'aside', 5]]))['labor:cut'].decideHours).toBeNull();
  });

  it('fabricates nothing: every count is a count of the log', () => {
    const ids = new Set(log.map((s) => s.id));
    const total = Object.values(stats).reduce((n, r) => n + r.calls, 0);
    expect(total).toBe(ids.size);
    for (const r of Object.values(stats)) {
      expect(r.approved + r.aside + r.ignored + r.open).toBe(r.calls);
      const mine = log.filter((s) => s.topic === r.topic && s.kind === r.kind);
      expect(r.calls).toBe(new Set(mine.map((s) => s.id)).size);
      // No call changed its answer here, so answers in the log are the answers counted.
      expect(r.approved).toBe(mine.filter((s) => s.act === 'approved').length);
      expect(r.aside).toBe(mine.filter((s) => s.act === 'aside').length);
      expect(r.opened).toBe(new Set(mine.filter((s) => s.act === 'opened').map((s) => s.id)).size);
    }
    expect(signalStats([])).toEqual({});
    expect(signalLessons({})).toEqual([]);
    expect(signalFact({})).toBeNull();
  });
});

describe('what Sous says it learned', () => {
  it('says nothing until a kind has LEARN_MIN answers', () => {
    const few = signalStats(build(answered(LEARN_MIN - 1, 'approved')));
    expect(signalLessons(few)).toEqual([]);
    expect(signalFact(few)).toBeNull();
    const enough = signalStats(build(answered(LEARN_MIN, 'approved')));
    expect(signalLessons(enough)).toEqual([{ key: 'labor:cut', tone: 'good', text: 'You approve labor cuts (3 of 3).', then: 'They come earlier now.' }]);
  });

  it('names what is approved, passed on and changed first, with counts from the log', () => {
    const stats = signalStats(build([
      ...answered(7, 'approved'), ...answered(1, 'aside'),
      ...answered(4, 'aside', 'par', 'Raise the par on fries', 'kitchen'),
      ...[0, 1, 2, 3].flatMap((i) => [[`e${i}`, 'shown', i, 'Move the opener to 10:30', 'labor'], ...(i < 3 ? [[`e${i}`, 'edited', i + 1, 'Move the opener to 10:30', 'labor']] : []), [`e${i}`, 'approved', i + 2, 'Move the opener to 10:30', 'labor']]),
    ]));
    const lessons = signalLessons(stats);
    expect(lessons).toContainEqual({ key: 'labor:cut', tone: 'good', text: 'You approve labor cuts (7 of 8).', then: 'They come earlier now.' });
    expect(lessons).toContainEqual({ key: 'kitchen:par', tone: 'quiet', text: 'You pass on kitchen par and order changes (4 of 4).', then: 'I offer them less.' });
    expect(lessons).toContainEqual({ key: 'labor:move:edited', tone: 'info', text: 'Labor timing changes usually get changed before you approve (3 of 4).', then: 'I start from what you changed.' });
    for (const l of lessons) expect(`${l.text} ${l.then}`).not.toMatch(/[—–]|undefined|NaN|\$/);
  });

  it('becomes one Sous fact with a spoken line and a to-do', () => {
    const fact = signalFact(signalStats(build([...answered(7, 'approved'), ...answered(1, 'aside')])));
    expect(fact).toMatchObject({ id: 'learn:signals', topic: 'track', label: 'Learning from you', go: 'consultants' });
    expect(fact.text).toContain('You approve labor cuts (7 of 8).');
    expect(fact.say).toBe('You approve labor cuts (7 of 8). They come earlier now.');
    expect(fact.todo).toBeTruthy();
    expect(`${fact.text} ${fact.say} ${fact.todo}`).not.toMatch(/[—–]|undefined|NaN|\$/);
  });
});

describe('ranking by what the person approves', () => {
  const stats = signalStats(build([
    ...answered(4, 'approved'),
    ...answered(4, 'aside', 'par', 'Raise the par on fries', 'kitchen'),
    ...answered(2, 'approved', 'few', 'Add a rule for voids', 'comps'),
  ]));
  const moves = [
    { id: 'n1', topic: 'comps', source: 'noticed', title: 'Trim voids at the bar' },
    { id: 'k1', topic: 'kitchen', source: 'check', title: 'Lower the par on soup' },
    { id: 'p1', topic: 'purchasing', source: 'check', title: 'Ask the vendor about butter' },
    { id: 't1', topic: 'today', source: 'today', title: 'Cut one server tonight' },
    { id: 'c1', topic: 'comps', source: 'check', title: 'Add a rule for voids' },
    { id: 'l1', topic: 'labor', source: 'check', title: 'Cut the closing busser on Monday' },
    { id: 'loop', topic: 'kitchen', source: 'check', loop: true, title: 'Reorder the prep list' },
  ];
  const ranked = rankBySignals(moves, stats);

  it('sorts only the suggestions: a trusted kind earlier, a passed kind later, every urgent move in its exact place', () => {
    // n1 (noticed), t1 (today) and the loop stay at 0, 3 and 6; the four suggestions are sorted into 1, 2, 4 and 5.
    expect(ranked.map((m) => m.id)).toEqual(['n1', 'l1', 'p1', 't1', 'c1', 'k1', 'loop']);
    for (const id of ['n1', 't1', 'loop']) expect(ranked.indexOf(ranked.find((m) => m.id === id))).toBe(moves.findIndex((m) => m.id === id));
    expect(ranked.find((m) => m.id === 'l1').learnedTap).toEqual({ kind: 'trusted', text: 'You approved 4 of 4 labor cuts, so I put this earlier.' });
    expect(ranked.find((m) => m.id === 'k1').learnedTap).toEqual({ kind: 'passed', text: 'You set aside 4 of 4 kitchen par and order changes, so I moved this down.' });
  });

  it('never tags or demotes anything urgent, whatever the person has passed on', () => {
    const passed = signalStats(build([...answered(5, 'aside', 'x', 'Trim voids at the bar', 'comps'), ...answered(5, 'aside', 'y', 'Cut one server tonight', 'today'), ...answered(5, 'aside', 'z', 'Reorder the prep list', 'kitchen')]));
    const out = rankBySignals(moves, passed);
    for (const id of ['n1', 't1', 'loop']) expect(out.find((m) => m.id === id).learnedTap).toBeUndefined();
    for (const id of ['n1', 't1', 'loop']) expect(out.findIndex((m) => m.id === id)).toBe(moves.findIndex((m) => m.id === id));
    expect(out.map((m) => m.id)).toEqual(['n1', 'p1', 'c1', 't1', 'l1', 'k1', 'loop']);
  });

  it('a trusted suggestion never goes ahead of today’s decision or something noticed', () => {
    const three = signalStats(build(answered(3, 'approved')));
    const list = [
      { id: 't', topic: 'today', source: 'today', title: 'Tonight’s decision' },
      { id: 'n', topic: 'comps', source: 'noticed', title: 'Voids spiked at the bar' },
      { id: 's', topic: 'labor', source: 'check', title: 'Cut one server Tuesday' },
    ];
    const out = rankBySignals(list, three);
    expect(out.map((m) => m.id)).toEqual(['t', 'n', 's']);
    expect(out[2].learnedTap.kind).toBe('trusted');
  });

  it('leaves what the room’s own record already ranked where rankMoves put it', () => {
    const list = [
      { id: 'w', topic: 'stock', source: 'check', title: 'Raise the par on salmon', learned: { kind: 'worked', text: 'proven' } },
      { id: 'l', topic: 'labor', source: 'check', title: 'Cut the closing busser on Monday' },
      { id: 'p', topic: 'purchasing', source: 'check', title: 'Ask the vendor about butter' },
      { id: 's', topic: 'labor', source: 'check', title: 'Cut one server Tuesday', learned: { kind: 'skipped', text: 'set aside before' } },
    ];
    const out = rankBySignals([list[0], list[2], list[1], list[3]], stats);
    // Proven here stays first and the kind set aside stays last; the trusted kind moves up only among the rest.
    expect(out.map((m) => m.id)).toEqual(['w', 'l', 'p', 's']);
    expect(out[0].learnedTap).toBeUndefined();
    expect(out[3].learnedTap).toBeUndefined();
  });

  it('leaves the order alone below LEARN_MIN and with nothing learned', () => {
    expect(ranked.find((m) => m.id === 'c1').learnedTap).toBeUndefined();
    expect(rankBySignals(moves, {}).map((m) => m.id)).toEqual(moves.map((m) => m.id));
    expect(rankBySignals(moves)).toHaveLength(moves.length);
    expect(rankBySignals(undefined, stats)).toEqual([]);
    expect(moves[5].learnedTap).toBeUndefined();
  });
});
