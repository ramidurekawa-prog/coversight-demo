import { describe, expect, it } from 'vitest';

import { EDITS_MAX, EDITS_VERSION, EDIT_FIELDS, EDIT_MIN, EDIT_REASONS, EDIT_REASON_LABEL, ONE_OFF, addEdit, editFact, editLesson, editOk, editStats, editedStart, startOption } from '../lib/ai/edits.js';
import { numbersOk } from '../lib/ai/sous.js';

const T0 = Date.parse('2026-11-02T15:00:00Z');
const DAY = 864e5;
const e = (id, over = {}) => ({ id, topic: 'labor', kind: 'cut', field: 'servers', from: 6, to: 5, reason: 'busier', ...over });
/** Add edits one a day, in order. */
const build = (list, log = []) => list.reduce((l, x, i) => addEdit(l, x, T0 + i * DAY), log);

describe('the edit log', () => {
  it('has the agreed constants', () => {
    expect(EDITS_VERSION).toBe('edits-1');
    expect(EDITS_MAX).toBe(200);
    expect(EDIT_MIN).toBe(3);
    expect(EDIT_FIELDS).toEqual(['servers', 'hours', 'price', 'prep', 'par', 'other']);
    expect(EDIT_REASONS).toEqual(['busier', 'slower', 'short_staffed', 'cost', 'quality', 'one_off', 'other']);
    expect(ONE_OFF).toEqual(['one_off']);
    for (const r of EDIT_REASONS) {
      expect(EDIT_REASON_LABEL[r]).toBeTruthy();
      expect(EDIT_REASON_LABEL[r]).not.toMatch(/—/);
    }
  });

  it('keeps edits newest first with their time', () => {
    const log = build([e('a'), e('b')]);
    expect(log.map((x) => x.id)).toEqual(['b', 'a']);
    expect(log[1]).toEqual({ ...e('a'), at: new Date(T0).toISOString() });
  });

  it('rejects an edit that changed nothing or is not well formed', () => {
    const log = build([e('a')]);
    expect(addEdit(log, e('b', { to: 6 }), T0 + DAY)).toBe(log);
    expect(addEdit(log, e('b', { field: 'tables' }), T0 + DAY)).toBe(log);
    expect(addEdit(log, e('b', { reason: 'mood' }), T0 + DAY)).toBe(log);
    expect(addEdit(log, e('b', { kind: 'nope' }), T0 + DAY)).toBe(log);
    expect(addEdit(log, e('b', { topic: 'has space' }), T0 + DAY)).toBe(log);
    expect(addEdit(log, e('b', { from: -1 }), T0 + DAY)).toBe(log);
    expect(addEdit(log, e('b', { note: 'x'.repeat(81) }), T0 + DAY)).toBe(log);
    expect(addEdit(log, e('x'.repeat(121)), T0 + DAY)).toBe(log);
    expect(addEdit(log, e('b'), NaN)).toBe(log);
    expect(editOk(e('b', { note: 'Big party', day: '2026-11-03' }))).toBe(true);
  });

  it('keeps one edit per call and field per day, the later one', () => {
    const one = addEdit([], e('a'), T0);
    const two = addEdit(one, e('a', { to: 4 }), T0 + 3600e3);
    expect(two).toHaveLength(1);
    expect(two[0].to).toBe(4);
    expect(addEdit(two, e('a', { field: 'hours', from: 30, to: 26 }), T0 + 7200e3)).toHaveLength(2);
    expect(addEdit(two, e('a', { to: 3 }), T0 + DAY)).toHaveLength(2);
  });

  it(`caps the log at ${EDITS_MAX}`, () => {
    const log = build(Array.from({ length: EDITS_MAX + 15 }, (_, i) => e(`c${i}`)));
    expect(log).toHaveLength(EDITS_MAX);
    expect(log[0].id).toBe(`c${EDITS_MAX + 14}`);
  });
});

describe('what the edits teach', () => {
  it('three cuts from 6 to 5 because it is busier give a lesson, and Sous starts from 5', () => {
    const stats = editStats(build([e('a'), e('b'), e('c')]));
    expect(stats['labor:cut:servers']).toMatchObject({ n: 3, down: 3, up: 0, medianFrom: 6, medianTo: 5, medianDelta: -1, reasons: { busier: 3 } });
    expect(stats['labor:cut:servers'].medianRatio).toBe(0.83);
    const lesson = editLesson(stats, { topic: 'labor', kind: 'cut', field: 'servers' });
    expect(lesson).toMatchObject({ direction: 'down', medianDelta: -1, n: 3, reason: 'busier', text: 'You usually change this from 6 to 5', then: 'I keep it in mind.' });
    expect(editedStart(6, lesson)).toBe(5);
    expect(editedStart(1, { ...lesson, medianDelta: -3 })).toBe(0);
  });

  it('rounds an hours start to a quarter hour, never the wrong way', () => {
    const h = (id) => e(id, { field: 'hours', from: 0.75, to: 0.5, reason: 'slower' });
    const lesson = editLesson(editStats(build([h('a'), h('b'), h('c')])), { topic: 'labor', kind: 'cut', field: 'hours' });
    expect(lesson.medianDelta).toBe(-0.25);
    expect(editedStart(0.75, lesson)).toBe(0.5);
    expect(editedStart(1, lesson)).toBe(0.75);
    // Labor hours is where a start is shown (the staffing call's time choice), so it says so.
    expect(lesson.then).toBe('On the next call like this I show where you would start.');
  });

  it('three edits of a staffing call\'s time show a start on the next call like it', () => {
    const h = (id) => e(id, { field: 'hours', from: 1, to: 0.5, reason: 'slower' });
    const stats = editStats(build([h('a'), h('b'), h('c')]));
    const options = [60, 45, 30, 15].map((m) => ({ approvalId: `staff:x:${m}`, minutes: m, label: `${m} min`, recommended: m === 60 }));
    const got = startOption(stats, { kind: 'cut', options });
    expect(got.start).toBe(0.5);
    expect(got.option).toMatchObject({ approvalId: 'staff:x:30', minutes: 30 });
    // Two edits are not enough; and a lesson that lands on the suggestion shows nothing.
    expect(startOption(editStats(build([h('a'), h('b')])), { kind: 'cut', options })).toBeNull();
    const two = [60, 45].map((m) => ({ approvalId: `staff:y:${m}`, minutes: m, label: `${m} min`, recommended: m === 45 }));
    expect(startOption(stats, { kind: 'cut', options: two })).toBeNull();
    expect(startOption(stats, { kind: 'add', options })).toBeNull();
  });

  it('learns nothing below the floor or without a clear direction', () => {
    expect(editLesson(editStats(build([e('a'), e('b')])), { topic: 'labor', kind: 'cut', field: 'servers' })).toBeNull();
    const mixed = editStats(build([e('a'), e('b', { to: 7 }), e('c'), e('d', { to: 8 })]));
    expect(editLesson(mixed, { topic: 'labor', kind: 'cut', field: 'servers' })).toBeNull();
    expect(editedStart(6, null)).toBeNull();
  });

  it('ignores just-this-once edits', () => {
    const stats = editStats(build([e('a', { reason: 'one_off' }), e('b', { reason: 'one_off' }), e('c', { reason: 'one_off' }), e('d')]));
    expect(stats['labor:cut:servers'].n).toBe(1);
    expect(editLesson(stats, { topic: 'labor', kind: 'cut', field: 'servers' })).toBeNull();
    expect(editFact(stats)).toBeNull();
  });

  it('never starts from a learned price', () => {
    const p = (id) => e(id, { topic: 'menu', kind: 'price', field: 'price', from: 18, to: 17, reason: 'quality' });
    const lesson = editLesson(editStats(build([p('a'), p('b'), p('c')])), { topic: 'menu', kind: 'price', field: 'price' });
    expect(lesson.direction).toBe('down');
    expect(lesson.then).toBe('The price is always yours to set.');
    expect(editedStart(18, lesson)).toBeNull();
  });
});

describe('what Sous says', () => {
  it('says nothing with no lesson', () => {
    expect(editFact({})).toBeNull();
    expect(editFact(editStats([]))).toBeNull();
  });

  it('has say and todo, and every figure in say is in its own text', () => {
    const f = editFact(editStats(build([e('a'), e('b'), e('c')])));
    expect(f).toMatchObject({ id: 'learn:edits', topic: 'track', label: 'What you change', go: 'consultants', todo: 'When you change a call, tap why. It takes one tap.' });
    // No call carries a server count yet, so it never claims to start from one.
    expect(f.say).toBe('Labor cuts, servers: you usually change this from 6 to 5. Your reason most often: Expect it busier. I keep it in mind.');
    expect(numbersOk(f.say, f.text)).toBe(true);
    expect(f.text + f.say).not.toMatch(/—/);
  });
});
