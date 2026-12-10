// Check the numbers (lib/data/tieout.js): the week offered, and each verdict.
import { describe, expect, test } from 'vitest';
import { buildSeed } from '../lib/data/seed.js';
import { deriveRoom } from '../lib/data/model.js';
import { compareFigure, tieoutCurrent, tieoutReasons, tieoutResult, tieoutWeek } from '../lib/data/tieout.js';
import { DAYS, ownRoom, toastSummary } from './helpers/own-rooms.js';

describe('the week to check', () => {
  test('the newest week of days typed in, with its own figures', () => {
    const w = tieoutWeek(ownRoom({ days: DAYS }).room);
    expect(w).toMatchObject({ start: '2026-11-23', end: '2026-11-29', days: 7, fromToast: false, ours: { net: 8400, covers: 350, labour: 2100 } });
  });
  test('a Toast export room offers its latest week, said as Toast', () => {
    const w = tieoutWeek(ownRoom({ toast: [toastSummary()] }).room);
    expect(w.fromToast).toBe(true);
    expect(w.ours.net).toBeGreaterThan(0);
    expect(w.end).toBe('2026-10-24');
  });
  test('never the sample, never a room with no data', () => {
    expect(tieoutWeek(deriveRoom(buildSeed(), 'oakland').room)).toBeNull();
    expect(tieoutWeek(ownRoom({}).room)).toBeNull();
  });
});

describe('each figure', () => {
  test('to the dollar is a match; within 1% is close; past 1% is off', () => {
    expect(compareFigure(8400, '8400.40').state).toBe('match');
    expect(compareFigure(8400, 8450).state).toBe('close');
    expect(compareFigure(8400, 9000).state).toBe('off');
  });
  test('guests must be the same count', () => {
    expect(compareFigure(350, 350, { money: false }).state).toBe('match');
    expect(compareFigure(350, 351, { money: false }).state).toBe('close');
  });
  test('nothing typed, or nothing of ours, is never a match', () => {
    expect(compareFigure(8400, '').state).toBe('blank');
    expect(compareFigure(null, 100).state).toBe('ours');
  });
});

describe('the week’s verdict', () => {
  const w = tieoutWeek(ownRoom({ days: DAYS }).room);
  test('all typed figures to the dollar', () => {
    expect(tieoutResult(w, { net: 8400, covers: 350, labour: 2100 }).state).toBe('match');
  });
  test('one figure past 1% makes the week off, with reasons for it only', () => {
    const r = tieoutResult(w, { net: 9000, covers: 350 });
    expect(r.state).toBe('off');
    expect(r.rows.find((x) => x.k === 'net').reasons.length).toBeGreaterThan(1);
    expect(r.rows.find((x) => x.k === 'covers').reasons).toEqual([]);
  });
  test('nothing typed is not a pass', () => {
    expect(tieoutResult(w, {}).state).toBe('incomplete');
    expect(tieoutResult(null, { net: 1 }).state).toBe('incomplete');
  });
  test('a missing day is the first reason', () => {
    expect(tieoutReasons('net', { over: false, days: 6 })[0]).toMatch(/6 of the 7 days/);
  });
  test('a check made on an older week asks again', () => {
    expect(tieoutCurrent({ week: '2026-11-23' }, w)).toBe(true);
    expect(tieoutCurrent({ week: '2026-11-16' }, w)).toBe(false);
  });
});
