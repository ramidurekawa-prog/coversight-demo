// Getting started (lib/data/page/start.js): every step read from what happened, the same answer on Today's checklist
// and the Getting started page; a read still loading or failed is never "not done".
import { describe, expect, it } from 'vitest';

import { firstHour, firstWeeks, ownRoom as hasOwn } from '../lib/data/page/start.js';
import { DAYS, MENU, ownRoom } from './helpers/own-rooms.js';

const blank = () => ownRoom({}).room;
const withDays = (kinds = {}) => ownRoom({ days: DAYS, ...kinds }).room;
const by = (fh) => Object.fromEntries(fh.steps.map((x) => [x.id, x.s]));

describe('the first hour', () => {
  it('a blank room starts at bringing data in; everything after it waits', () => {
    const fh = firstHour({ room: blank() });
    expect(hasOwn(blank())).toBe(false);
    expect(by(fh)).toMatchObject({ data: 'now', check: 'next', costs: 'next', sous: 'next', fix: 'next', team: 'now' });
    expect(fh.current).toBe('data');
    expect(fh.done).toBe(0);
    expect(fh.minutesLeft).toBeLessThanOrEqual(30);
  });

  it('once days are in, the number check is next, on the room’s own week', () => {
    const fh = firstHour({ room: withDays() });
    expect(by(fh)).toMatchObject({ data: 'done', check: 'now' });
    expect(fh.current).toBe('check');
    expect(fh.week?.start).toBe('2026-11-23');
  });

  it('a matching check is done; a figure off by a lot is "off", never done', () => {
    const room = withDays();
    const at = '2026-12-01T10:00:00Z';
    const ok = firstHour({ room, check: { week: '2026-11-23', entered: { net: 8400 }, state: 'match', at } });
    expect(by(ok).check).toBe('done');
    const off = firstHour({ room, check: { week: '2026-11-23', entered: { net: 4000 }, state: 'off', at } });
    expect(by(off).check).toBe('off');
    expect(off.current).toBe('check');
  });

  it('plate costs are done only when every dish has a real cost', () => {
    expect(by(firstHour({ room: withDays({ recipes: MENU }) })).costs).toBe('done');
    expect(by(firstHour({ room: withDays() })).costs).toBe('now');
  });

  it('a read that is loading or failed says so instead of "not done"', () => {
    const fh = firstHour({ room: withDays(), taskRead: { loading: true }, teamRead: { failed: true } });
    expect(by(fh)).toMatchObject({ fix: 'checking', team: 'unknown' });
    expect(firstHour({ room: withDays(), tasks: [{ id: 't1' }], team: { people: [{}, {}] } }).steps.filter((x) => ['fix', 'team'].includes(x.id)).every((x) => x.s === 'done')).toBe(true);
  });

  it('finished only when all six are done, and then nothing is left to time', () => {
    const fh = firstHour({ room: withDays({ recipes: MENU }), check: { week: '2026-11-23', entered: { net: 8400 }, state: 'match', at: 'x' }, asked: true, tasks: [{}], team: { people: [{}, {}] } });
    expect(fh.finished).toBe(true);
    expect(fh.minutesLeft).toBe(0);
    expect(fh.current).toBeNull();
  });
});

describe('the first six weeks', () => {
  it('reads every step from the group’s own record', () => {
    const six = firstWeeks({ rooms: [withDays(), blank()], actions: { oakland: { fences: { f: {} } } }, windows: [{ status: 'verified' }], mail: { provider: 'resend' } });
    const s = Object.fromEntries(six.steps.map((x) => [x.id, x.s]));
    expect(s).toMatchObject({ sales: 'now', fences: 'done', test: 'done', verified: 'done', month: 'next', email: 'done' });
    expect(six.own).toBe(1);
  });

  it('tests still loading are "checking", not "not started"', () => {
    const six = firstWeeks({ rooms: [withDays()], testRead: { loading: true }, mailRead: { failed: true } });
    const s = Object.fromEntries(six.steps.map((x) => [x.id, x.s]));
    expect(s).toMatchObject({ sales: 'done', test: 'checking', verified: 'checking', email: 'unknown' });
  });
});
