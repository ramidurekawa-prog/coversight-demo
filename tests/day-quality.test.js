import { describe, expect, it } from 'vitest';

import { LOOP } from '../lib/ai/loop.js';
import { numbersOk } from '../lib/ai/sous.js';
import { BLOCK_REASONS, cleanSeries, dayQuality, isBlocked, QUALITY, QUALITY_VERSION, qualityFact } from '../lib/data/day-quality.js';
import { seriesFromSample } from '../lib/data/forecast/series.js';
import { holidayOn } from '../lib/data/forecast/calendar.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';
import { REVISIONS } from './helpers/standard-rows.js';
import { realisticNetwork } from './helpers/realistic-network.js';

const DAY_MS = 864e5;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const BY_DOW = [120, 60, 70, 80, 100, 160, 180]; // Sun..Sat, made up for the test

/** Eight weeks of a room's own days, Sep 1 to Oct 26 2026, with an hour row per day. */
function own({ source = 'pos', edit = {} } = {}) {
  const days = [], hours = [], quarters = [];
  for (let iso = '2026-09-01'; iso <= '2026-10-26'; iso = addDays(iso, 1)) {
    const dow = new Date(`${iso}T12:00:00Z`).getUTCDay();
    const wiggle = 1 + ((+iso.slice(8, 10) % 5) - 2) * 0.03;
    const covers = Math.round(BY_DOW[dow] * wiggle);
    days.push({ iso, covers, net: covers * 40, source, ...(edit[iso] || {}) });
    hours.push({ iso, hour: 19, covers: Math.round(covers / 3), sales: covers * 13 });
    quarters.push({ iso, min: 1140, covers: Math.round(covers / 12), sales: covers * 3 });
  }
  return { days, hours, quarters, items: [], itemWeeks: [], source };
}
const tenTimes = (s, iso) => ({ net: s.days.find((d) => d.iso === iso).net * 10 });

describe('day quality: fix inputs first', () => {
  it('mirrors the day loop’s odd-day numbers', () => {
    expect(QUALITY_VERSION).toBe('quality-1');
    expect(BLOCK_REASONS).toEqual(['typo', 'partial', 'stale', 'corrected', 'closed_marked']);
    expect(QUALITY.oddFactor).toBe(LOOP.oddFactor);
    expect(QUALITY.usualDays).toBe(LOOP.usualDays);
  });

  it('a clean own series blocks nothing and cleanSeries keeps the same object', () => {
    const s = own();
    const q = dayQuality(s, { asOf: '2026-10-27' });
    expect(q.blocked.size).toBe(0);
    expect(q.days.every((d) => d.ok)).toBe(true);
    expect(cleanSeries(s, q)).toBe(s);
    expect(qualityFact(q, 'Room')).toBeNull();
  });

  it('an extra-zero day on an own series is blocked and named', () => {
    const base = own();
    const s = own({ edit: { '2026-10-03': tenTimes(base, '2026-10-03'), '2026-10-09': tenTimes(base, '2026-10-09') } });
    const q = dayQuality(s, { asOf: '2026-10-27' });
    expect([...q.blocked].sort()).toEqual(['2026-10-03', '2026-10-09']);
    expect(q.counts.typo).toBe(2);
    expect(isBlocked(q, '2026-10-09')).toBe(true);
    expect(isBlocked(q, '2026-10-10')).toBe(false);
    expect(q.days.find((d) => d.iso === '2026-10-03')).toMatchObject({ ok: false, reasons: ['typo'] });
    const f = qualityFact(q, 'Room');
    expect(f).toMatchObject({ id: 'data:blocked', topic: 'data', label: 'Days left out', go: 'inputs' });
    expect(f.say).toBe('I left out 2 days that look wrong before learning from them: Oct 3 and Oct 9.');
    expect(f.todo).toBe('Check those days on Add & Manage Data. Fix the figures, or mark a day as an event if it was one, and I will use them again.');
    expect(numbersOk(f.say, f.text)).toBe(true);
    expect(`${f.say} ${f.todo} ${f.text}`).not.toMatch(/—/);
    // A person's note on the day (they checked it) puts it back.
    expect(dayQuality(s, { asOf: '2026-10-27', notes: { '2026-10-03': 'Private party, real' } }).blocked.has('2026-10-03')).toBe(false);
  });

  it('a holiday or a day marked as an event is never called a typo', () => {
    const base = own();
    const busy = { net: base.days.find((d) => d.iso === '2026-10-03').net * 2.6 };
    const s = own({ edit: { '2026-10-03': busy } });
    expect(dayQuality(s, { asOf: '2026-10-27' }).blocked.has('2026-10-03')).toBe(true);
    // Marked as an event in the forecast signals: kept.
    expect(dayQuality(s, { asOf: '2026-10-27', special: ['2026-10-03'] }).blocked.has('2026-10-03')).toBe(false);
    expect(dayQuality(s, { asOf: '2026-10-27', special: new Set(['2026-10-03']) }).blocked.has('2026-10-03')).toBe(false);
    // A calendar holiday (Halloween, a Saturday in 2026) at 2.6x its usual Saturday: kept.
    const days = [];
    for (let iso = '2026-09-01'; iso <= '2026-10-31'; iso = addDays(iso, 1)) {
      const dow = new Date(`${iso}T12:00:00Z`).getUTCDay();
      const covers = iso === '2026-10-31' ? Math.round(BY_DOW[dow] * 2.6) : BY_DOW[dow];
      days.push({ iso, covers, net: covers * 40, source: 'pos' });
    }
    const q = dayQuality({ days }, { asOf: '2026-11-01' });
    expect(q.blocked.has('2026-10-31')).toBe(false);
    // An extra zero on a marked day is still a typo.
    expect(dayQuality(own({ edit: { '2026-10-03': tenTimes(base, '2026-10-03') } }), { asOf: '2026-10-27', special: ['2026-10-03'] }).blocked.has('2026-10-03')).toBe(true);
    // The same jump on a plain Saturday is still left out.
    const plain = days.map((d) => (d.iso === '2026-10-24' ? { ...d, net: d.net * 2.6 } : d));
    expect(dayQuality({ days: plain }, { asOf: '2026-11-01' }).blocked.has('2026-10-24')).toBe(true);
  });

  it('covercastRoom keeps a day marked as an event in the forecast signals', async () => {
    const { covercastRoom } = await import('../lib/data/forecast/index.js');
    const base = own();
    const s = own({ edit: { '2026-10-03': { net: base.days.find((d) => d.iso === '2026-10-03').net * 2.6 } } });
    expect(covercastRoom({}, { series: s, accuracy: false }).quality.blocked).toContain('2026-10-03');
    const marked = covercastRoom({}, { series: s, accuracy: false, signals: { events: [{ date: '2026-10-03', name: 'Private party' }] } });
    expect(marked.quality.blocked).not.toContain('2026-10-03');
  });

  it('the same series from the sample is never judged', () => {
    const base = own();
    const s = own({ source: 'sample', edit: { '2026-10-03': tenTimes(base, '2026-10-03') } });
    const q = dayQuality(s, { asOf: '2026-10-27', feeds: [{ name: 'Toast', state: 'stale', lastDay: '2026-10-01' }], closed: ['2026-10-12'] });
    expect(q.blocked.size).toBe(0);
    expect(cleanSeries(s, q)).toBe(s);
  });

  it('a stale sales feed blocks the days after its last good day; a stale schedule feed does not', () => {
    const s = own();
    const q = dayQuality(s, { asOf: '2026-10-27', feeds: [{ name: 'Toast', state: 'stale', lastDay: '2026-10-23' }, { name: '7shifts', state: 'stale', lastDay: '2026-10-01' }] });
    expect([...q.blocked].sort()).toEqual(['2026-10-24', '2026-10-25', '2026-10-26']);
    expect(q.counts.stale).toBe(3);
    // A feed's dataEnd (own Toast exports) works the same.
    expect(dayQuality(s, { feeds: [{ name: 'Toast', state: 'stale', dataEnd: '2026-10-25' }] }).blocked).toEqual(new Set(['2026-10-26']));
    // Healthy: nothing.
    expect(dayQuality(s, { feeds: [{ name: 'Toast', state: 'healthy', lastDay: '2026-10-01' }] }).blocked.size).toBe(0);
  });

  it('the latest day under a stale POS feed that came in at under half its usual covers is partial', () => {
    const s = own({ edit: { '2026-10-26': { covers: 20, net: 3000 } } });
    const q = dayQuality(s, { asOf: '2026-10-27', feeds: [{ name: 'Toast', state: 'stale' }] });
    expect(q.days.at(-1)).toMatchObject({ iso: '2026-10-26', ok: false, reasons: ['partial'] });
    // The same short day with the feed healthy is not called partial (it may be a slow Monday; typo has its own rule).
    expect(dayQuality(s, { asOf: '2026-10-27' }).days.at(-1).reasons).not.toContain('partial');
  });

  it('a corrected std revision blocks the day, then frees it once the latest revision is 2 days old', () => {
    const s = own();
    const fresh = dayQuality(s, { asOf: '2026-10-24', std: REVISIONS });
    expect(fresh.days.find((d) => d.iso === '2026-10-20').reasons).toEqual(['corrected']);
    // A 1% correction is not one.
    expect(fresh.blocked.has('2026-10-21')).toBe(false);
    // A std day with no covers is partial.
    expect(fresh.days.find((d) => d.iso === '2026-10-22').reasons).toEqual(['partial']);
    const settled = dayQuality(s, { asOf: '2026-10-26', std: REVISIONS });
    expect(settled.blocked.has('2026-10-20')).toBe(false);
    expect(settled.blocked.has('2026-10-22')).toBe(true);
  });

  it('a day marked closed that still has sales is blocked; a marked-closed gap is not missing', () => {
    const s = own();
    const q = dayQuality(s, { asOf: '2026-10-27', closed: new Set(['2026-10-12']) });
    expect(q.days.find((d) => d.iso === '2026-10-12').reasons).toEqual(['closed_marked']);
    const gap = { ...s, days: s.days.filter((d) => d.iso !== '2026-10-13' && d.iso !== '2026-10-14') };
    expect(dayQuality(gap, {}).counts.missing).toBe(2);
    expect(dayQuality(gap, { closed: ['2026-10-14'] }).counts.missing).toBe(1);
    // Missing days are never in the blocked set.
    expect(dayQuality(gap, {}).blocked.size).toBe(0);
  });

  it('cleanSeries removes blocked days from days, hours and quarters, so they read as missing', () => {
    const base = own();
    const s = own({ edit: { '2026-10-09': tenTimes(base, '2026-10-09') } });
    const q = dayQuality(s, {});
    const c = cleanSeries(s, q);
    expect(c).not.toBe(s);
    expect(c.days.some((d) => d.iso === '2026-10-09')).toBe(false);
    expect(c.hours.some((d) => d.iso === '2026-10-09')).toBe(false);
    expect(c.quarters.some((d) => d.iso === '2026-10-09')).toBe(false);
    expect(c.days).toHaveLength(s.days.length - 1);
    expect(s.days.some((d) => d.iso === '2026-10-09')).toBe(true); // the input is untouched
  });

  it('no-op on all three sample rooms: nothing blocked, the same series back', () => {
    for (const id of Object.keys(SEED.rooms)) {
      const s = seriesFromSample(deriveRoom(SEED, id).room);
      const d = deriveRoom(SEED, id);
      const q = dayQuality(s, { asOf: '2026-10-27', feeds: d.feeds });
      expect(q.blocked.size, id).toBe(0);
      expect(cleanSeries(s, q), id).toBe(s);
      expect(qualityFact(q, id)).toBeNull();
    }
  });

  it('empty input reads empty', () => {
    expect(dayQuality(null, {}).blocked.size).toBe(0);
    expect(cleanSeries(null, dayQuality(null))).toBeNull();
  });
});

describe('Simulated: the typo rule on a made-up network (tests/helpers/realistic-network.js)', () => {
  it('catches every extra-zero day and leaves almost every clean day in', () => {
    const net = realisticNetwork({ restaurants: 12, parts: { records: false } });
    let days = 0, flagged = 0, injected = 0, caught = 0;
    for (const r of net.restaurants) {
      const s = { ...r.series, days: r.series.days.filter((d) => d.iso <= r.asOf) };
      const q = dayQuality(s, {});
      days += s.days.length;
      flagged += q.blocked.size;
      // One extra-zero day every 50 days, past the first ten weeks.
      // Holidays are judged on a wider bound (an extra zero on a quiet holiday can land inside it): not picked here.
      const picks = s.days.map((d, i) => i).filter((i) => i >= 70 && i % 50 === 0 && !holidayOn(s.days[i].iso));
      const edited = { ...s, days: s.days.map((d, i) => (picks.includes(i) ? { ...d, net: d.net * 10 } : d)) };
      const qe = dayQuality(edited, {});
      injected += picks.length;
      caught += picks.filter((i) => qe.blocked.has(s.days[i].iso)).length;
    }
    expect(injected).toBeGreaterThan(20);
    expect(caught).toBe(injected);
    // Simulated false-alarm rate on clean days (holidays and one-off events in the simulation can trip it).
    expect(flagged / days).toBeLessThan(0.01);
  }, 120_000);
});
