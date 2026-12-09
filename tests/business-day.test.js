import { describe, expect, test } from 'vitest';

import { businessDate, businessNow, zoneOf } from '../lib/data/business-day.js';
import { realNow } from '../lib/data/real-now.js';
import { localNow } from '../lib/data/page/service.js';
import { localDay } from '../lib/data/page/today.js';
import { businessDateOf } from '../lib/data/pos/generic.js';

const LA = 'America/Los_Angeles';
const NY = 'America/New_York';

describe('one business day, read the same everywhere', () => {
  test('1:30 am belongs to the night before, minutes run past midnight', () => {
    // Wed Dec 9 2026, 1:30 am in Los Angeles (09:30 UTC).
    const at = new Date('2026-12-09T09:30:00Z');
    expect(businessNow(at, LA)).toEqual({ date: '2026-12-08', day: 'Tue', calendarDate: '2026-12-09', minutes: 25 * 60 + 30, clock: 90 });
    expect(localNow(at, LA)).toEqual({ date: '2026-12-08', day: 'Tue', minutes: 25 * 60 + 30 });
    expect(localDay(at, LA)).toBe('2026-12-08');
    expect(realNow(at, LA).iso).toBe('2026-12-08');
    expect(businessDateOf('2026-12-09T09:30:00.000+0000', LA)).toBe('2026-12-08');
  });

  test('4 am starts the new day', () => {
    const at = new Date('2026-12-09T12:00:00Z'); // 4:00 am LA
    expect(businessNow(at, LA)).toMatchObject({ date: '2026-12-09', day: 'Wed', minutes: 240 });
  });

  test('each location reads its own zone', () => {
    const at = new Date('2026-12-09T07:30:00Z'); // 2:30 am New York, 11:30 pm Los Angeles
    expect(businessDate(at, NY)).toBe('2026-12-08');
    expect(businessDate(at, LA)).toBe('2026-12-08');
    const later = new Date('2026-12-09T09:30:00Z'); // 4:30 am New York, 1:30 am Los Angeles
    expect(businessDate(later, NY)).toBe('2026-12-09');
    expect(businessDate(later, LA)).toBe('2026-12-08');
  });

  test('spring forward: 1:30 am on Mar 8 2026 is still Mar 7, 3:30 am too, 4 am is Mar 8', () => {
    expect(businessNow(new Date('2026-03-08T09:30:00Z'), LA)).toMatchObject({ date: '2026-03-07', clock: 90 }); // 1:30 PST
    expect(businessNow(new Date('2026-03-08T10:30:00Z'), LA)).toMatchObject({ date: '2026-03-07', clock: 210 }); // 3:30 PDT (2 am skipped)
    expect(businessNow(new Date('2026-03-08T11:00:00Z'), LA)).toMatchObject({ date: '2026-03-08', clock: 240 }); // 4:00 PDT
  });

  test('fall back: both 1:30 ams on Nov 1 2026 belong to Oct 31', () => {
    expect(businessDate(new Date('2026-11-01T08:30:00Z'), LA)).toBe('2026-10-31'); // first 1:30 (PDT)
    expect(businessDate(new Date('2026-11-01T09:30:00Z'), LA)).toBe('2026-10-31'); // second 1:30 (PST)
    expect(businessNow(new Date('2026-11-01T12:00:00Z'), LA)).toMatchObject({ date: '2026-11-01', clock: 240 }); // 4:00 PST
  });

  test('a mistyped zone falls back to the default instead of failing a page', () => {
    expect(zoneOf('Not/AZone')).toBe(LA);
    expect(businessDate(new Date('2026-12-09T20:00:00Z'), 'Not/AZone')).toBe('2026-12-09');
  });

  test("Toast's closeout hour moves the cutoff; an hour Toast never sends falls back to 4 am", async () => {
    const { cutoffOf } = await import('../lib/data/business-day.js');
    const at = new Date('2026-12-09T10:30:00Z'); // 2:30 am Los Angeles
    expect(businessDate(at, LA, 2)).toBe('2026-12-09');
    expect(businessDate(at, LA, 4)).toBe('2026-12-08');
    expect(localNow(at, LA, 2)).toEqual({ date: '2026-12-09', day: 'Wed', minutes: 150 });
    expect(realNow(at, LA, 2).iso).toBe('2026-12-09');
    expect(cutoffOf(13)).toBe(4);
    expect(cutoffOf(undefined)).toBe(4);
    expect(cutoffOf(0)).toBe(0);
  });
});

