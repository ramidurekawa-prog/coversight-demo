import { describe, expect, it } from 'vitest';

import { MIN_RATE_N } from '../lib/ai/casebook.js';
import { CHECKABLE, EVIDENCE, EVIDENCE_STATES, EVIDENCE_VERSION, countable, evidenceFact, evidenceFor, evidenceOf, execOf, kindOf } from '../lib/ai/evidence.js';
import { expectFor } from '../lib/data/writebacks.js';
import { TASK_MOVES } from '../lib/data/task-state.js';

let n = 0;
/** A task row as listTasks() returns it: `expect` is what the server parsed from the approval id. */
const task = (approvalId, status, over = {}) => ({
  id: `t${++n}`, roomId: 'oakland', approvalId, title: `Change ${approvalId}`, system: 'Toast menu', status,
  expect: expectFor(approvalId), createdAt: '2026-11-01T10:00:00.000Z',
  doneAt: status === 'open' ? null : '2026-11-02T10:00:00.000Z', checkedAt: status === 'verified' || status === 'mismatch' ? '2026-11-09T10:00:00.000Z' : null, ...over,
});
const PRICE = 'price:burger:18.5', SHIFT = 'shift:2026-11-06:dinner:start:sam:1700', COACH = 'staff:sam:talk', CUT = 'cut:2026-11-06:20:30';

describe('done or not', () => {
  it('has a plain label for each of the five states', () => {
    expect(EVIDENCE_VERSION).toBe('evidence-1');
    expect(EVIDENCE_STATES).toEqual(['confirmed', 'not_seen', 'contradicted', 'waiting', 'unknown']);
    for (const label of Object.values(EVIDENCE)) expect(label).not.toMatch(/—|[A-Z]{3,}/);
  });

  it('knows which changes the data can show: the two kinds the verifier checks', () => {
    expect(Object.keys(CHECKABLE).sort()).toEqual(['made', 'price', 'shift']);
    expect(kindOf(task(PRICE, 'done'))).toBe('price');
    expect(kindOf(task(SHIFT, 'done'))).toBe('shift');
    expect(kindOf(task(COACH, 'done'))).toBe('manual');
    // A row with no `expect` (the browser-only demo) is read from its approval id the same way.
    expect(kindOf({ approvalId: PRICE, status: 'done' })).toBe('price');
  });

  it('maps every task status', () => {
    expect(evidenceOf(task(PRICE, 'verified'))).toEqual({ state: 'confirmed', label: EVIDENCE.confirmed, source: 'Toast sales' });
    expect(evidenceOf(task(SHIFT, 'verified'))).toMatchObject({ state: 'confirmed', source: 'Clock-ins' });
    expect(evidenceOf(task(PRICE, 'mismatch'))).toMatchObject({ state: 'contradicted', label: EVIDENCE.contradicted });
    expect(evidenceOf(task(PRICE, 'done'))).toMatchObject({ state: 'not_seen', source: 'Toast sales' });
    expect(evidenceOf(task(SHIFT, 'done'))).toMatchObject({ state: 'not_seen' });
    expect(evidenceOf(task(COACH, 'done'))).toEqual({ state: 'unknown', label: EVIDENCE.unknown, source: null });
    expect(evidenceOf(task(CUT, 'done'))).toMatchObject({ state: 'unknown' });
    expect(evidenceOf(task(PRICE, 'open'))).toMatchObject({ state: 'waiting' });
    expect(evidenceOf(task(COACH, 'open'))).toMatchObject({ state: 'waiting' });
    expect(evidenceOf(task(PRICE, 'cancelled'))).toBeNull();
    expect(evidenceOf(null)).toBeNull();
    // Every status a task can hold is handled.
    for (const s of Object.keys(TASK_MOVES)) expect(EVIDENCE_STATES.includes(evidenceOf(task(PRICE, s))?.state)).toBe(s !== 'cancelled');
  });

  it('reads a price change in a room with no Toast feed as unknown, not as "not yet"', () => {
    expect(evidenceOf(task(PRICE, 'done'), { room: { menu: [] } }).state).toBe('unknown');
    expect(evidenceOf(task(PRICE, 'done'), { room: { fromToast: { end: '2026-11-08' } } }).state).toBe('not_seen');
    expect(evidenceOf(task(SHIFT, 'done'), { room: { menu: [] } }).state).toBe('not_seen');
  });

  it('counts a room’s approved changes and ignores cancelled ones and other rooms', () => {
    const tasks = [
      task(PRICE, 'verified'), task(SHIFT, 'mismatch'), task('price:fries:7', 'done'), task(COACH, 'done'), task(CUT, 'open'),
      task('price:soup:9', 'cancelled'), task('price:salad:12', 'verified', { roomId: 'berkeley' }),
    ];
    const ev = evidenceFor(tasks, 'oakland');
    expect(ev.counts).toEqual({ confirmed: 1, not_seen: 1, contradicted: 1, waiting: 1, unknown: 1 });
    expect(ev.rows).toHaveLength(5);
    expect(ev.rows.every((r) => !/soup|salad/.test(r.title))).toBe(true);
    expect(ev.rows.find((r) => r.state === 'confirmed')).toMatchObject({ lever: 'Menu', label: EVIDENCE.confirmed, at: '2026-11-09T10:00:00.000Z' });
    expect(ev.rows.find((r) => r.state === 'contradicted').lever).toBe('Labour');
    expect(ev.rows.find((r) => r.state === 'unknown')).not.toHaveProperty('lever');
    expect(evidenceFor(tasks).counts.confirmed).toBe(2);
    expect(evidenceFor(null, 'oakland')).toMatchObject({ rows: [], checked: 0, rate: null });
  });

  it('shows counts before rates: no rate below five checked changes', () => {
    const some = [task(PRICE, 'verified'), task('price:a:1', 'verified'), task('price:b:2', 'done'), task('price:c:3', 'mismatch')];
    // Waiting and unknown changes are not "checked", however many there are.
    const padded = [...some, ...Array.from({ length: 6 }, (_, i) => task(`staff:p${i}:talk`, 'done')), task('price:d:4', 'open')];
    expect(evidenceFor(padded, 'oakland')).toMatchObject({ checked: 4, rate: null });
    const five = evidenceFor([...some, task('price:e:5', 'verified')], 'oakland');
    expect(five.checked).toBe(MIN_RATE_N);
    expect(five.rate).toBeCloseTo(3 / 5);
  });

  it('lets only a confirmed change count', () => {
    for (const s of EVIDENCE_STATES) expect(countable(s)).toBe(s === 'confirmed');
    expect(countable(evidenceOf(task(PRICE, 'verified')))).toBe(true);
    expect(countable(evidenceOf(task(PRICE, 'done')))).toBe(false);
    expect(countable(evidenceOf(task(COACH, 'done')))).toBe(false);
    expect(countable(null)).toBe(false);
  });

  it('becomes one Sous fact with a say and a todo, or nothing when nothing was approved', () => {
    expect(evidenceFact(evidenceFor([], 'oakland'), 'Oakland')).toBeNull();
    expect(evidenceFact(evidenceFor([task(PRICE, 'cancelled')], 'oakland'), 'Oakland')).toBeNull();
    const ev = evidenceFor([task(PRICE, 'verified'), task(SHIFT, 'mismatch', { title: 'Start Sam at 5' }), task(COACH, 'open')], 'oakland');
    const f = evidenceFact(ev, 'Oakland');
    expect(f).toMatchObject({ id: 'done', topic: 'today', label: 'Done or not', go: 'today' });
    expect(f.text).toMatch(/^At Oakland, of the 3 changes you approved, 1 is confirmed by the data/);
    expect(f.say).toContain('Start Sam at 5');
    expect(f.todo).toMatch(/saved and published/);
    // No dollars, no rate below five, no em-dash.
    expect(`${f.text} ${f.say} ${f.todo}`).not.toMatch(/\$|%|—/);
    const calm = evidenceFact(evidenceFor([task(PRICE, 'verified')], 'oakland'));
    expect(calm.text).toMatch(/^The one change you approved is confirmed by the data\./);
    expect(calm.say).toBe('Every change you approved shows up in the data.');
    expect(calm.todo).toBe('Nothing to do.');
    const enough = evidenceFact(evidenceFor(['a', 'b', 'c', 'd'].map((k) => task(`price:${k}:5`, 'verified')).concat(task('price:z:5', 'done')), 'oakland'), 'Oakland');
    expect(enough.text).toContain('Of the 5 the data can check, 4 showed up.');
  });

  it('ties a call to its task by approval id, and says unknown when nothing does', () => {
    const tasks = [task(PRICE, 'verified'), task('agent:f-12', 'done'), task('lever:f-13', 'open'), task(SHIFT, 'mismatch'), task('price:fries:7', 'cancelled')];
    expect(execOf({ approvalId: PRICE }, tasks)).toBe('confirmed');
    expect(execOf({ id: 'do:plan:x', act: { kind: 'approve', id: PRICE } }, tasks)).toBe('confirmed');
    expect(execOf({ id: 'do:plan:f-12', topic: 'kitchen' }, tasks)).toBe('unknown'); // marked done, no data can show it
    expect(execOf({ id: 'do:plan:f-13', topic: 'kitchen' }, tasks)).toBe('waiting');
    expect(execOf({ approval: SHIFT }, tasks)).toBe('contradicted');
    // A dish test started by the verified price change on that dish.
    expect(execOf({ id: 'w1', roomId: 'oakland', lever: 'menu_margin', dish: 'burger' }, tasks)).toBe('confirmed');
    expect(execOf({ id: 'w1', roomId: 'berkeley', lever: 'menu_margin', dish: 'burger' }, tasks)).toBe('unknown');
    // A cancelled task is no evidence; a casebook case with no key is never matched by its title.
    expect(execOf({ approvalId: 'price:fries:7' }, tasks)).toBe('unknown');
    expect(execOf({ id: 'p-3', room: 'oakland', lever: 'Menu', title: `Change ${PRICE}` }, tasks)).toBe('unknown');
    expect(execOf({ id: 'do:check:stuck:1' }, tasks)).toBe('unknown');
    // Re-approved after it was confirmed: the confirmed change still stands.
    expect(execOf({ approvalId: PRICE }, [...tasks, task(PRICE, 'open')])).toBe('confirmed');
  });
});
