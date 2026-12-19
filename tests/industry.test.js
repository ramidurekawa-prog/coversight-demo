// Industry data: registry, manual entry, readers, facts and feeds
// (docs/NETWORK_LAYER.md section 5). No value is ever typed into the code:
// every value in these tests is a made-up fixture, used only to check shapes.
import { readFileSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FOOD_CATEGORIES, INDUSTRY_VERSION, PPI_REF, PPI_TITLE, SERIES, eventSeriesFor, seriesById, wageSeriesFor,
} from '../lib/data/industry/series.js';
import { MANUAL_KEY, MANUAL_MAX, MANUAL_PATH, VALUE_RANGE, addEntry, entriesToPoints, validateEntry } from '../lib/data/industry/manual.js';
import {
  changeOver, industryNeeds, industryNeedsFact, keepLastFeed, latest, mergePoints, periodDay, staleness, supplierRiseFact, wageFact, wageFloor,
} from '../lib/data/industry/index.js';
import { numbersOk } from '../lib/ai/sous.js';
import { INDUSTRY_HOSTS, clearIndustryCache, industryFeed, industryFeeds } from '../server/industry-feeds.ts';

const NOW = '2026-12-03T18:00:00.000Z';
const entry = (over = {}) => ({ id: 'e1', series: 'food.index.beef', period: '2026-10', value: 100, asOf: '2026-11-20', at: NOW, ...over });
const pt = (series, period, value, from = 'manual', asOf = '2026-11-20') => ({ series, period, value, asOf, from });
const numbersIn = (s) => (String(s).match(/\d[\d,]*(?:\.\d+)?/g) || []).map((x) => x.replace(/,/g, '').replace(/\.0+$/, ''));
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

describe('registry', () => {
  it('has the contract constants', () => {
    expect(INDUSTRY_VERSION).toBe('industry-1');
    expect(FOOD_CATEGORIES).toEqual(['beef', 'pork', 'poultry', 'seafood', 'dairy', 'eggs', 'produce', 'grains_bakery', 'fats_oils', 'beverages']);
    expect(MANUAL_KEY).toBe('industry.entries');
    expect(MANUAL_MAX).toBe(200);
    expect(VALUE_RANGE).toEqual({ index: [0, 10000], usd_per_hour: [0, 200], dates: null });
  });

  it('every series has source, unit, region, cadence and a staleness window; ids unique', () => {
    const ids = SERIES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of FOOD_CATEGORIES) expect(ids).toContain(`food.index.${c}`);
    expect(ids).toContain('calendar.holidays.US');
    for (const s of SERIES) {
      expect(s.source, s.id).toBeTruthy();
      expect(typeof s.source.name).toBe('string');
      expect(['index', 'usd_per_hour', 'dates']).toContain(s.unit);
      expect(s.region).toMatch(/^(US|[A-Z]{2}|[A-Z]{2}:[a-z0-9-]+)$/);
      expect(['monthly', 'yearly', 'event']).toContain(s.cadence);
      expect(s.staleAfterDays).toBe({ monthly: 45, yearly: 400, event: 30 }[s.cadence]);
      expect(s.label).not.toMatch(/—/);
    }
  });

  it('no entry holds a value, and no series code is guessed', () => {
    const allowed = new Set(['id', 'kind', 'label', 'unit', 'region', 'cadence', 'category', 'source', 'staleAfterDays']);
    for (const s of SERIES) {
      for (const k of Object.keys(s)) expect(allowed.has(k), `${s.id}.${k}`).toBe(true);
      // The only number on a def is its staleness window.
      for (const [k, v] of Object.entries(s)) if (typeof v === 'number') expect(k).toBe('staleAfterDays');
      // ref is null until copied from a catalog page.
      if (s.source.ref !== null) expect(s.source.page).toMatch(/^https:\/\//);
      if (s.source.host !== null) expect(INDUSTRY_HOSTS).toContain(s.source.host);
    }
  });

  it('no value typed into the industry modules', () => {
    for (const f of ['lib/data/industry/series.js', 'lib/data/industry/index.js']) {
      const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(src, f).not.toMatch(/\b\d+\.\d+\b/);     // no decimal literal: no rate, no index value
      expect(src, f).not.toMatch(/\$\s?\d/);          // no dollar amount
    }
  });

  it('wage and event series are made on demand, manual only', () => {
    const w = wageSeriesFor('CA');
    expect(w).toMatchObject({ id: 'wage.floor.CA', kind: 'wage_floor', unit: 'usd_per_hour', region: 'CA', cadence: 'yearly' });
    expect(w.source.host).toBeNull();
    const c = wageSeriesFor('ca', 'Walnut Creek');
    expect(c).toMatchObject({ id: 'wage.floor.CA.walnut-creek', region: 'CA:walnut-creek' });
    expect(eventSeriesFor('CA')).toMatchObject({ id: 'calendar.events.CA', unit: 'dates' });
    expect(seriesById('wage.floor.CA.walnut-creek').id).toBe('wage.floor.CA.walnut-creek');
    expect(seriesById('calendar.events.NY').id).toBe('calendar.events.NY');
    expect(seriesById('food.index.beef').category).toBe('beef');
    for (const bad of ['wage.floor.California', 'wage.floor.CA.Oak Land', 'food.index.caviar', 'wage.floor.CA.-x', '', null, 'x'.repeat(200)]) {
      expect(seriesById(bad), String(bad)).toBeNull();
    }
    expect(wageSeriesFor('California')).toBeNull();
    expect(wageSeriesFor(undefined)).toBeNull();
  });
});

describe('manual entries', () => {
  it('accepts a well-shaped entry', () => {
    expect(validateEntry(entry())).toEqual({ ok: true, errors: [] });
    expect(validateEntry(entry({ series: 'wage.floor.CA', period: '2026', value: 20 })).ok).toBe(true);
    expect(validateEntry(entry({ series: 'wage.floor.CA.oakland', period: '2026-01-01', value: 20 })).ok).toBe(true);
    expect(validateEntry(entry({ series: 'calendar.events.CA', period: '2026-12-31', value: null, label: 'Street fair' })).ok).toBe(true);
  });

  it('holds the value bounds (shape only)', () => {
    expect(validateEntry(entry({ value: 10000 })).ok).toBe(true);
    expect(validateEntry(entry({ value: 10000.01 })).ok).toBe(false);
    expect(validateEntry(entry({ value: -1 })).ok).toBe(false);
    expect(validateEntry(entry({ series: 'wage.floor.CA', period: '2026', value: 200 })).ok).toBe(true);
    expect(validateEntry(entry({ series: 'wage.floor.CA', period: '2026', value: 201 })).ok).toBe(false);
    expect(validateEntry(entry({ series: 'calendar.events.CA', period: '2026-12-31', value: 5 })).ok).toBe(false);
  });

  it('refuses wrong units and malformed values', () => {
    for (const value of ['16.50', '$16.50', NaN, Infinity, null, undefined, {}, [1]]) {
      expect(validateEntry(entry({ value })).ok, String(value)).toBe(false);
    }
    // An hourly rate typed in cents is out of the range for an hourly rate.
    expect(validateEntry(entry({ series: 'wage.floor.CA', period: '2026', value: 1650 })).ok).toBe(false);
  });

  it('refuses bad periods for the cadence', () => {
    expect(validateEntry(entry({ period: '2026' })).ok).toBe(false);           // monthly needs a month
    expect(validateEntry(entry({ period: '2026-13' })).ok).toBe(false);
    expect(validateEntry(entry({ period: '2026-10-01' })).ok).toBe(false);
    expect(validateEntry(entry({ series: 'wage.floor.CA', period: '2026-02-30', value: 20 })).ok).toBe(false);
    expect(validateEntry(entry({ series: 'calendar.events.CA', period: '2026-12', value: null })).ok).toBe(false);
    expect(validateEntry(entry({ asOf: '2026-11-31' })).ok).toBe(false);
    expect(validateEntry(entry({ at: 'yesterday' })).ok).toBe(false);
  });

  it('refuses smuggled names, free text and unknown fields', () => {
    expect(validateEntry(entry({ label: 'Golden Gate Meats' })).ok).toBe(false);                 // label on an index
    expect(validateEntry(entry({ series: 'wage.floor.CA', period: '2026', value: 20, label: 'Maria' })).ok).toBe(false);
    expect(validateEntry(entry({ supplier: 'Golden Gate Meats' })).ok).toBe(false);              // extra field
    expect(validateEntry(entry({ note: 'paid $4.10/lb' })).ok).toBe(false);
    expect(validateEntry(entry({ series: 'calendar.events.CA', period: '2026-12-31', value: null, label: 'x'.repeat(61) })).ok).toBe(false);
    expect(validateEntry(entry({ series: 'calendar.events.CA', period: '2026-12-31', value: null, label: 'a\nb' })).ok).toBe(false);
    expect(validateEntry(entry({ id: 'has space' })).ok).toBe(false);
    expect(validateEntry(entry({ id: '<script>' })).ok).toBe(false);
    expect(validateEntry(entry({ series: 'food.index.caviar' })).ok).toBe(false);
    expect(validateEntry(entry({ series: 'calendar.holidays.US', period: '2026-12-25', value: null })).ok).toBe(false);
    expect(validateEntry(null).ok).toBe(false);
    expect(validateEntry([]).ok).toBe(false);
  });

  it('replaces the same series and period, sets at from now', () => {
    let list = addEntry([], entry({ id: 'a', value: 100 }), new Date('2026-11-01T00:00:00Z'));
    list = addEntry(list, entry({ id: 'b', value: 101 }), new Date('2026-11-02T00:00:00Z'));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'b', value: 101, at: '2026-11-02T00:00:00.000Z' });
    list = addEntry(list, entry({ id: 'c', period: '2026-09', value: 99 }), new Date('2026-11-03T00:00:00Z'));
    expect(list.map((x) => x.id)).toEqual(['b', 'c']);
  });

  it('throws on an invalid entry and drops invalid ones already in the list', () => {
    expect(() => addEntry([], entry({ value: 'lots' }), new Date(NOW))).toThrow();
    const list = addEntry([{ junk: true }, entry({ id: 'x', label: 'smuggled' })], entry({ id: 'ok' }), new Date(NOW));
    expect(list.map((x) => x.id)).toEqual(['ok']);
  });

  it('keeps the newest MANUAL_MAX', () => {
    let list = [];
    for (let i = 0; i < MANUAL_MAX + 15; i++) {
      const y = 2000 + Math.floor(i / 12);
      const m = String((i % 12) + 1).padStart(2, '0');
      list = addEntry(list, entry({ id: `e${i}`, period: `${y}-${m}` }), new Date(Date.parse('2026-01-01T00:00:00Z') + i * 60000));
    }
    expect(list).toHaveLength(MANUAL_MAX);
    expect(list.some((x) => x.id === 'e0')).toBe(false);
    expect(list.some((x) => x.id === `e${MANUAL_MAX + 14}`)).toBe(true);
  });

  it('turns entries into manual points', () => {
    const pts = entriesToPoints([entry(), entry({ id: 'ev', series: 'calendar.events.CA', period: '2026-12-31', value: null, label: ' Street fair ' }), { bad: 1 }]);
    expect(pts).toEqual([
      { series: 'food.index.beef', period: '2026-10', value: 100, asOf: '2026-11-20', from: 'manual' },
      { series: 'calendar.events.CA', period: '2026-12-31', value: null, label: 'Street fair', asOf: '2026-11-20', from: 'manual' },
    ]);
  });
});

describe('readers', () => {
  it('manual wins over feed for the same series and period; sorted; malformed dropped', () => {
    const feed = [pt('food.index.pork', '2026-09', 50, 'feed'), pt('food.index.beef', '2026-10', 100, 'feed'), pt('food.index.beef', '2026-09', 98, 'feed'), { series: 'food.index.beef', period: 'soon', value: 1, asOf: '2026-11-01', from: 'feed' }, pt('food.index.beef', '2026-08', 'NaN', 'feed')];
    const manual = [pt('food.index.beef', '2026-10', 102)];
    const m = mergePoints(feed, manual);
    expect(m.map((p) => `${p.series}|${p.period}|${p.value}|${p.from}`)).toEqual([
      'food.index.beef|2026-09|98|feed', 'food.index.beef|2026-10|102|manual', 'food.index.pork|2026-09|50|feed',
    ]);
    // A feed row claiming to be manual cannot jump the queue.
    expect(mergePoints([pt('food.index.beef', '2026-10', 1, 'manual')], [])).toEqual([]);
  });

  it('latest picks the most recent period', () => {
    const pts = [pt('food.index.beef', '2026-08', 1), pt('food.index.beef', '2026-10', 3), pt('food.index.beef', '2026-09', 2), pt('food.index.pork', '2026-11', 9)];
    expect(latest(pts, 'food.index.beef').value).toBe(3);
    expect(latest(pts, 'food.index.dairy')).toBeNull();
  });

  it('latest with today skips a period that has not started (review: future rate read as current)', () => {
    const pts = [pt('wage.floor.CA', '2026', 16.5), pt('wage.floor.CA', '2027-01-01', 16.9)];
    expect(latest(pts, 'wage.floor.CA', '2026-12-03').value).toBe(16.5);
    expect(latest(pts, 'wage.floor.CA', '2027-01-01').value).toBe(16.9);
    expect(latest(pts, 'wage.floor.CA').value).toBe(16.9);   // no today: every period
    // A month in progress is in effect; next month is not.
    const idx = [pt('food.index.beef', '2026-12', 5), pt('food.index.beef', '2027-01', 6)];
    expect(latest(idx, 'food.index.beef', '2026-12-03').value).toBe(5);
    expect(wageFloor(pts, 'CA', undefined, '2026-12-03').value).toBe(16.5);
    const f = wageFact(pts, { state: 'CA', today: '2026-12-03' });
    expect(f.say).toContain('$16.50 an hour');
    expect(f.say).not.toContain('16.90');
    // Only a future rate on file: none in effect, so it says what is missing.
    expect(wageFact([pts[1]], { state: 'CA', today: '2026-12-03' }).claim).toBeUndefined();
    expect(industryNeeds([pts[1]], { state: 'CA', today: '2026-12-03' }).map((x) => x.series)).toEqual(['wage.floor.CA']);
  });

  it('keepLastFeed keeps stored feed points for a series that did not answer (review: one failed fetch wiped data)', () => {
    const night1 = [pt('food.index.beef', '2026-09', 98, 'feed', '2026-11-01'), pt('food.index.beef', '2026-10', 100, 'feed', '2026-11-01'), pt('food.index.pork', '2026-10', 50, 'feed', '2026-11-01'), pt('wage.floor.CA', '2026', 20)];
    const statuses = [{ series: 'food.index.beef', state: 'down', note: 'x' }, { series: 'food.index.pork', state: 'ok', note: 'y' }];
    const fresh = [pt('food.index.pork', '2026-11', 51, 'feed', '2026-12-03')];
    const kept = keepLastFeed(night1, statuses, fresh);
    expect(kept.map((p) => `${p.series}|${p.period}|${p.value}|${p.from}`)).toEqual([
      'food.index.beef|2026-09|98|feed', 'food.index.beef|2026-10|100|feed', 'food.index.pork|2026-11|51|feed',
    ]);
    // The kept beef ages into stale, never into missing.
    expect(staleness(latest(kept, 'food.index.beef', '2026-12-20'), seriesById('food.index.beef'), '2026-12-20').state).toBe('stale');
    // 'ok' with nothing new (holidays rolled to a new year) replaces the old points.
    expect(keepLastFeed([pt('calendar.holidays.US', '2025-12-25', null, 'feed')], [{ series: 'calendar.holidays.US', state: 'ok', note: '' }], [])).toEqual([]);
    expect(keepLastFeed(null, null, null)).toEqual([]);
  });

  it('periodDay reads each period form', () => {
    expect(periodDay('2026-10')).toBe('2026-10-31');
    expect(periodDay('2024-02')).toBe('2024-02-29');
    expect(periodDay('2026')).toBe('2026-01-01');
    expect(periodDay('2026-07-04')).toBe('2026-07-04');
    expect(periodDay('2026-13')).toBeNull();
    expect(periodDay('2026-02-30')).toBeNull();
  });

  it('staleness: monthly fresh at 44 days, stale at 46', () => {
    const def = seriesById('food.index.beef');
    const p = pt('food.index.beef', '2026-10', 100);  // stands for 2026-10-31
    expect(staleness(p, def, addDays('2026-10-31', 44))).toEqual({ state: 'fresh', ageDays: 44 });
    expect(staleness(p, def, addDays('2026-10-31', 45)).state).toBe('fresh');
    expect(staleness(p, def, addDays('2026-10-31', 46))).toEqual({ state: 'stale', ageDays: 46 });
    expect(staleness(null, def, '2026-12-03')).toEqual({ state: 'missing', ageDays: null });
    // An old month fetched today is still old.
    expect(staleness({ ...p, period: '2025-10', asOf: '2026-12-03' }, def, '2026-12-03').state).toBe('stale');
    // A calendar is measured from when it was entered.
    const ev = eventSeriesFor('CA');
    expect(staleness({ series: ev.id, period: '2027-06-01', value: null, asOf: '2026-11-01', from: 'manual' }, ev, '2026-12-03').state).toBe('stale');
  });

  it('changeOver: rounded to one place, null on a gap or a zero start', () => {
    const pts = [pt('food.index.beef', '2026-03', 200), pt('food.index.beef', '2026-09', 206.2)];
    expect(changeOver(pts, 'food.index.beef', { from: '2026-03', to: '2026-09' })).toEqual({ pct: 3.1, from: '2026-03', to: '2026-09', asOf: '2026-11-20' });
    expect(changeOver(pts, 'food.index.beef', { from: '2026-03', to: '2026-08' })).toBeNull();
    expect(changeOver(pts, 'food.index.beef', { from: '2026-02', to: '2026-09' })).toBeNull();
    expect(changeOver([pt('food.index.beef', '2026-03', 0), pt('food.index.beef', '2026-09', 5)], 'food.index.beef', { from: '2026-03', to: '2026-09' })).toBeNull();
  });

  it('wageFloor says what it needs with no entry, and never borrows the state figure for a city', () => {
    expect(wageFloor([], 'CA')).toEqual({ value: null, needs: 'The current minimum wage for CA, from the state or city labor office.' });
    const pts = [pt('wage.floor.CA', '2026', 20)];
    expect(wageFloor(pts, 'CA')).toEqual({ value: 20, period: '2026', asOf: '2026-11-20', from: 'manual' });
    expect(wageFloor(pts, 'CA', 'Oakland')).toEqual({ value: null, needs: 'The current minimum wage for Oakland, CA, from the state or city labor office.' });
    expect(wageFloor([...pts, pt('wage.floor.CA.oakland', '2026-01-01', 21)], 'CA', 'Oakland').value).toBe(21);
    expect(wageFloor(pts, null).value).toBeNull();
  });

  it('industryNeeds lists missing and stale series, and the state when there is none', () => {
    const pts = [pt('food.index.beef', '2026-10', 100), pt('food.index.pork', '2026-06', 100), pt('wage.floor.CA', '2026', 20)];
    const n = industryNeeds(pts, { state: 'CA', categories: ['beef', 'pork', 'dairy', 'caviar'], today: '2026-12-03' });
    expect(n.map((x) => x.series)).toEqual(['food.index.pork', 'food.index.dairy']);
    for (const x of n) { expect(x.label).toBeTruthy(); expect(x.needs).toMatch(/\.$/); }
    const n2 = industryNeeds([], { state: 'CA', city: 'Berkeley', categories: [], today: '2026-12-03' });
    expect(n2).toEqual([{ series: 'wage.floor.CA.berkeley', label: 'Minimum wage, Berkeley CA', needs: 'The current minimum wage for Berkeley, CA, from the state or city labor office.' }]);
    expect(industryNeeds([], { today: '2026-12-03' })[0].series).toBe('profile.state');
  });
});

describe('facts', () => {
  const pts = [pt('food.index.beef', '2026-03', 200), pt('food.index.beef', '2026-09', 206.2), pt('food.index.beef', '2026-10', 207)];
  const input = { category: 'beef', supplierPct: 9, from: '2026-03', to: '2026-09', points: pts, today: '2026-12-03' };

  it('supplierRiseFact compares the supplier with the index', () => {
    const f = supplierRiseFact(input);
    expect(f).toMatchObject({ id: 'industry:beef', topic: 'purchasing', go: 'purchasing', claim: 'Observed' });
    expect(f.say).toBe('Your beef prices went up 9.0%. The beef price index rose 3.1% over the same months.');
    expect(f.todo).toMatch(/supplier/);
    expect(f.text).not.toMatch(/\$|—/);
  });

  it('every figure it says comes from its inputs', () => {
    for (const supplierPct of [9, -2.35, 0, 3.1, 0.04]) {
      const f = supplierRiseFact({ ...input, supplierPct });
      const ch = changeOver(pts, 'food.index.beef', { from: input.from, to: input.to });
      const shown = (Math.round(Math.abs(supplierPct) * 10) / 10).toFixed(1);
      const allowed = new Set([...numbersIn(shown), ...numbersIn(Math.abs(ch.pct).toFixed(1))]);
      for (const n of numbersIn(f.say)) expect(allowed.has(n), `${n} in "${f.say}"`).toBe(true);
      expect(numbersOk(f.say, f.text)).toBe(true);
      const corpus = JSON.stringify({ ...input, supplierPct: shown, indexPct: ch.pct, asOf: ch.asOf, source: seriesById('food.index.beef').source.name });
      expect(numbersOk(f.text, corpus), f.text).toBe(true);
    }
  });

  it('is null when the index is missing, stale, or the input is not a number', () => {
    expect(supplierRiseFact({ ...input, points: [] })).toBeNull();
    expect(supplierRiseFact({ ...input, today: '2027-03-01' })).toBeNull();
    expect(supplierRiseFact({ ...input, supplierPct: '9%' })).toBeNull();
    expect(supplierRiseFact({ ...input, supplierPct: NaN })).toBeNull();
    expect(supplierRiseFact({ ...input, category: 'caviar' })).toBeNull();
    expect(supplierRiseFact({ ...input, from: '2026-02' })).toBeNull();
  });

  it('wageFact states only an entered value, always to confirm with payroll', () => {
    const none = wageFact([], { state: 'CA', city: 'Oakland', today: '2026-12-03' });
    expect(none).toMatchObject({ id: 'industry:wage', topic: 'labor', go: 'labour' });
    expect(numbersIn(none.text + none.say)).toEqual([]);
    expect(none.todo).toMatch(/labor office/);
    expect(none.text).toContain(MANUAL_PATH);
    expect(none.text).toMatch(/confirm with payroll/);
    const has = wageFact([pt('wage.floor.CA.oakland', '2026-01-01', 21.5)], { state: 'CA', city: 'Oakland', today: '2026-12-03' });
    expect(has.say).toContain('$21.50 an hour');
    expect(has.say).toMatch(/confirm with payroll/);
    expect(has.claim).toBe('Observed');
    expect(numbersOk(has.say, has.text)).toBe(true);
    const stale = wageFact([pt('wage.floor.CA', '2024', 21.5)], { state: 'CA', today: '2026-12-03' });
    expect(stale.todo).toMatch(/Check the current rate/);
  });

  it('industryNeedsFact names what is missing, or is null', () => {
    expect(industryNeedsFact([])).toBeNull();
    const f = industryNeedsFact(industryNeeds([], { state: 'CA', categories: ['beef'], today: '2026-12-03' }));
    expect(f).toMatchObject({ id: 'industry:needs', topic: 'data', go: 'inputs' });
    expect(f.say).toBe("I'm missing 2 things from outside data. Start with beef prices, producer index.");
    expect(numbersOk(f.say, f.text)).toBe(true);
    for (const s of [f.text, f.say, f.todo]) expect(s).not.toMatch(/—/);
  });
});

describe('feeds', () => {
  const KEYS = ['BLS_API_KEY', 'FRED_API_KEY'];
  const saved = {};
  const SECRET = 'sk-test-SECRET-123456';
  const beefWithRef = (host, ref = 'TESTREF01') => ({ ...seriesById('food.index.beef'), source: { name: 'Test', host, ref, page: 'https://example.test' } });
  const calls = [];
  const okJson = (body) => async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => body }; };

  beforeEach(() => {
    for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    calls.length = 0;
    clearIndustryCache();
  });
  afterEach(() => {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  const noKey = (r) => {
    const s = JSON.stringify(r);
    expect(s).not.toContain(SECRET);
    expect(s).not.toMatch(/api_key=|registrationkey/);
  };

  it('is off with no key and names the manual path', async () => {
    let called = false;
    const r = await industryFeed(seriesById('food.index.beef'), { fetchImpl: async () => { called = true; throw new Error('no'); } });
    expect(r.status.state).toBe('off');
    expect(r.status.note).toContain(MANUAL_PATH);
    expect(r.points).toEqual([]);
    expect(called).toBe(false);
  });

  it('wage and event series are manual only', async () => {
    process.env.BLS_API_KEY = SECRET;
    for (const def of [wageSeriesFor('CA'), eventSeriesFor('CA')]) {
      const r = await industryFeed(def, { fetchImpl: async () => { throw new Error('must not call'); } });
      expect(r.status.state).toBe('off');
      expect(r.status.note).toContain(MANUAL_PATH);
    }
  });

  it('refuses a host that is not on the allow list, without a request', async () => {
    process.env.BLS_API_KEY = SECRET;
    process.env.FRED_API_KEY = SECRET;
    let called = false;
    const fetchImpl = async () => { called = true; return { ok: true, json: async () => ({}) }; };
    for (const host of ['evil.example.com', 'api.bls.gov.evil.com', 'API.BLS.GOV', 'bls.gov', '']) {
      const r = await industryFeed(beefWithRef(host), { fetchImpl });
      expect(r.status.state, host).toBe('not-allowed');
      expect(r.points).toEqual([]);
    }
    expect(called).toBe(false);
  });

  it('needs-ref when the series code is not set or looks wrong', async () => {
    process.env.BLS_API_KEY = SECRET;
    let called = false;
    const fetchImpl = async () => { called = true; return { ok: true, json: async () => ({}) }; };
    for (const def of [beefWithRef('api.bls.gov', null), beefWithRef('api.bls.gov', '../../x?y=1')]) {
      const r = await industryFeed(def, { fetchImpl });
      expect(r.status.state).toBe('needs-ref');
      expect(r.status.note).toContain(MANUAL_PATH);
    }
    expect(called).toBe(false);
  });

  it('every food index in the registry carries a checked BLS code and its own series page', () => {
    const food = SERIES.filter((s) => s.kind === 'food_index');
    expect(food.map((s) => s.category).sort()).toEqual([...FOOD_CATEGORIES].sort());
    const refs = new Set();
    for (const def of food) {
      expect(def.source.host).toBe('api.bls.gov');
      expect(def.source.ref).toMatch(/^WPU[0-9]{2,8}$/);
      expect(def.source.page).toBe(`https://data.bls.gov/timeseries/${def.source.ref}`);
      expect(PPI_TITLE[def.category]).toBeTruthy();
      refs.add(def.source.ref);
    }
    expect(refs.size).toBe(food.length);   // no two categories share a code
  });

  it('every food index reads its own series from one BLS answer each, and asks for nothing else', async () => {
    process.env.BLS_API_KEY = SECRET;
    const asked = [];
    const fetchImpl = async (url, init) => {
      expect(url).toBe('https://api.bls.gov/publicAPI/v2/timeseries/data/');
      const body = JSON.parse(init.body);
      asked.push(...body.seriesid);
      return { ok: true, json: async () => ({ status: 'REQUEST_SUCCEEDED', Results: { series: body.seriesid.map((id) => ({ seriesID: id, data: [{ year: '2026', period: 'M10', value: '250.1' }, { year: '2026', period: 'M11', value: '251.4' }] })) } }) };
    };
    const food = SERIES.filter((s) => s.kind === 'food_index');
    const r = await industryFeeds(food, { fetchImpl, now: new Date('2026-12-19T12:00:00Z') });
    expect(r.statuses.every((s) => s.state === 'ok')).toBe(true);
    expect(asked.sort()).toEqual(Object.values(PPI_REF).sort());
    expect(r.points).toHaveLength(food.length * 2);
    expect(new Set(r.points.map((p) => p.series)).size).toBe(food.length);
  });

  it('with only the FRED key, each food index reads the same BLS series on FRED, and FRED never stands in when BLS is on', async () => {
    process.env.FRED_API_KEY = SECRET;
    const asked = [];
    const fetchImpl = async (url) => {
      const u = new URL(url);
      expect(u.host).toBe('api.stlouisfed.org');
      asked.push(u.searchParams.get('series_id'));
      return { ok: true, json: async () => ({ observations: [{ date: '2026-10-01', value: '250.1' }, { date: '2026-11-01', value: '.' }] }) };
    };
    const food = SERIES.filter((s) => s.kind === 'food_index');
    for (const def of food) {
      expect(def.source.mirror.host).toBe('api.stlouisfed.org');
      expect(def.source.mirror.ref).toBe(def.source.ref);
      expect(def.source.mirror.page).toBe(`https://fred.stlouisfed.org/series/${def.source.ref}`);
    }
    const r = await industryFeeds(food, { fetchImpl, now: new Date('2026-12-19T12:00:00Z') });
    expect(r.statuses.every((s) => s.state === 'ok' && s.note.includes('FRED'))).toBe(true);
    expect(asked.sort()).toEqual(Object.values(PPI_REF).sort());
    expect(r.points).toHaveLength(food.length);   // FRED's '.' is no value, never zero
    for (const st of r.statuses) noKey({ status: st, points: [] });
    // With the BLS key too, BLS is read and FRED is not asked.
    clearIndustryCache();
    process.env.BLS_API_KEY = SECRET;
    const hosts = new Set();
    await industryFeeds(food, { fetchImpl: async (url, init) => { hosts.add(new URL(url).host); const body = JSON.parse(init.body); return { ok: true, json: async () => ({ status: 'REQUEST_SUCCEEDED', Results: { series: body.seriesid.map((id) => ({ seriesID: id, data: [{ year: '2026', period: 'M10', value: '250.1' }] })) } }) }; }, now: new Date('2026-12-19T12:00:00Z') });
    expect([...hosts]).toEqual(['api.bls.gov']);
  });

  it('is down on a throwing fetch, never throws, and never returns the key', async () => {
    process.env.BLS_API_KEY = SECRET;
    process.env.FRED_API_KEY = SECRET;
    const boom = async (url) => { throw new Error(`failed to fetch ${url} with ${SECRET}`); };
    for (const host of INDUSTRY_HOSTS) {
      const r = await industryFeed(beefWithRef(host), { fetchImpl: boom });
      expect(r.status.state).toBe('down');
      expect(r.points).toEqual([]);
      noKey(r);
    }
    // Bad answers: non-ok status, bad JSON, wrong shape.
    const bad = [
      async () => ({ ok: false, status: 500, json: async () => ({}) }),
      async () => ({ ok: true, status: 200, json: async () => { throw new Error(SECRET); } }),
      async () => ({ ok: true, status: 200, json: async () => null }),
      async () => null,
    ];
    for (const fetchImpl of bad) for (const host of INDUSTRY_HOSTS) {
      const r = await industryFeed(beefWithRef(host), { fetchImpl });
      expect(r.status.state).toBe('down');
      noKey(r);
    }
    // A broken def never throws.
    await expect(industryFeed(null)).resolves.toMatchObject({ status: { state: 'off' } });
    await expect(industryFeeds(null)).resolves.toEqual({ statuses: [], points: [] });
  });

  it('reads BLS rows: months only, non-numbers and out-of-range dropped, key in the body only', async () => {
    process.env.BLS_API_KEY = SECRET;
    const body = { status: 'REQUEST_SUCCEEDED', Results: { series: [{ seriesID: 'TESTREF01', data: [
      { year: '2026', period: 'M10', value: '250.5' },
      { year: '2026', period: 'M09', value: '-' },
      { year: '2026', period: 'M13', value: '240.0' },
      { year: '2026', period: 'M08', value: 'abc' },
      { year: '2026', period: 'M07', value: '99999' },
      { year: '2026', period: 'M06', value: '-5' },
      { year: '2026', period: 'M05', value: 248 },
      { year: 'x', period: 'M04', value: '1' },
      { period: 'M03', value: '1' },
      { year: '2026', period: 'Q01', value: '1' },
    ] }] } };
    const r = await industryFeed(beefWithRef('api.bls.gov'), { fetchImpl: okJson(body), now: new Date(NOW) });
    expect(r.status.state).toBe('ok');
    expect(r.points).toEqual([
      { series: 'food.index.beef', period: '2026-10', value: 250.5, asOf: '2026-12-03', from: 'feed' },
      { series: 'food.index.beef', period: '2026-05', value: 248, asOf: '2026-12-03', from: 'feed' },
    ]);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).host).toBe('api.bls.gov');
    expect(calls[0].url).not.toContain(SECRET);
    expect(JSON.parse(calls[0].init.body)).toMatchObject({ seriesid: ['TESTREF01'], registrationkey: SECRET });
    noKey(r);
    // Cached for six hours: a second read makes no request.
    await industryFeed(beefWithRef('api.bls.gov'), { fetchImpl: okJson(body), now: new Date(Date.parse(NOW) + 36e5) });
    expect(calls).toHaveLength(1);
    await industryFeed(beefWithRef('api.bls.gov'), { fetchImpl: okJson(body), now: new Date(Date.parse(NOW) + 7 * 36e5) });
    expect(calls).toHaveLength(2);
  });

  it('BLS not succeeded, or nothing usable, is down', async () => {
    process.env.BLS_API_KEY = SECRET;
    let r = await industryFeed(beefWithRef('api.bls.gov'), { fetchImpl: okJson({ status: 'REQUEST_NOT_PROCESSED', message: [SECRET] }) });
    expect(r.status.state).toBe('down');
    noKey(r);
    clearIndustryCache();
    r = await industryFeed(beefWithRef('api.bls.gov'), { fetchImpl: okJson({ status: 'REQUEST_SUCCEEDED', Results: { series: [{ seriesID: 'TESTREF01', data: [{ year: '2026', period: 'M01', value: 'n/a' }] }] } }) });
    expect(r.status.state).toBe('down');
  });

  it('reads FRED observations: "." dropped, months from dates, key never returned', async () => {
    process.env.FRED_API_KEY = SECRET;
    const body = { observations: [
      { date: '2026-09-01', value: '210.25' }, { date: '2026-10-01', value: '.' }, { date: 'Oct 2026', value: '1' },
      { date: '2026-08-01', value: '' }, { date: '2026-07-01', value: null }, { date: '2026-06-01', value: '12000' },
    ] };
    const r = await industryFeed(beefWithRef('api.stlouisfed.org'), { fetchImpl: okJson(body), now: new Date(NOW) });
    expect(r.status.state).toBe('ok');
    expect(r.points).toEqual([{ series: 'food.index.beef', period: '2026-09', value: 210.25, asOf: '2026-12-03', from: 'feed' }]);
    expect(new URL(calls[0].url).host).toBe('api.stlouisfed.org');
    noKey(r);
  });

  it('gives up after 8 seconds on a feed that never answers', async () => {
    process.env.BLS_API_KEY = SECRET;
    const t0 = Date.now();
    const r = await industryFeed(beefWithRef('api.bls.gov'), { fetchImpl: () => new Promise(() => {}) });
    expect(r.status.state).toBe('down');
    expect(Date.now() - t0).toBeLessThan(12000);
    noKey(r);
  }, 20000);

  it('gives up on a body that never finishes after the headers (review: timeout stopped at headers)', async () => {
    process.env.FRED_API_KEY = SECRET;
    process.env.BLS_API_KEY = SECRET;
    for (const host of INDUSTRY_HOSTS) {
      const t0 = Date.now();
      const r = await industryFeed(beefWithRef(host), { fetchImpl: async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }) });
      expect(r.status.state).toBe('down');
      expect(Date.now() - t0).toBeLessThan(12000);
      noKey(r);
    }
  }, 30000);

  it('owner copy names no env variable and sends no one to a form that does not exist', async () => {
    process.env.BLS_API_KEY = '';
    const notes = [];
    for (const def of [seriesById('food.index.beef'), wageSeriesFor('CA'), beefWithRef('evil.example.com')]) notes.push((await industryFeed(def)).status.note);
    process.env.BLS_API_KEY = SECRET;
    notes.push((await industryFeed(seriesById('food.index.beef'))).status.note);
    notes.push((await industryFeed(beefWithRef('api.bls.gov'), { fetchImpl: async () => { throw new Error('x'); } })).status.note);
    const facts = [wageFact([], { state: 'CA', today: '2026-12-03' }), wageFact([pt('wage.floor.CA', '2024', 20)], { state: 'CA', today: '2026-12-03' }), industryNeedsFact(industryNeeds([], { state: 'CA', categories: ['beef'], today: '2026-12-03' }))];
    for (const s of [...notes, ...facts.flatMap((f) => [f.text, f.say, f.todo])]) {
      expect(s).not.toMatch(/_API_KEY|Data inputs/);
      expect(s).not.toMatch(/—/);
    }
  });

  it('holidays come from the calendar rules, dates only', async () => {
    const r = await industryFeed(seriesById('calendar.holidays.US'), { fetchImpl: async () => { throw new Error('must not call'); }, now: new Date(NOW) });
    expect(r.status.state).toBe('ok');
    expect(r.points.length).toBeGreaterThan(0);
    for (const p of r.points) { expect(p.value).toBeNull(); expect(p.period).toMatch(/^\d{4}-\d{2}-\d{2}$/); }
    expect(r.points.some((p) => p.period === '2026-12-25')).toBe(true);
  });

  it('feed points merge under manual entries', async () => {
    process.env.BLS_API_KEY = SECRET;
    const body = { status: 'REQUEST_SUCCEEDED', Results: { series: [{ seriesID: 'TESTREF01', data: [{ year: '2026', period: 'M10', value: '250' }] }] } };
    const { points } = await industryFeeds([beefWithRef('api.bls.gov')], { fetchImpl: okJson(body), now: new Date(NOW) });
    const manual = entriesToPoints([entry({ value: 251 })]);
    expect(mergePoints(points, manual)).toEqual([{ series: 'food.index.beef', period: '2026-10', value: 251, asOf: '2026-11-20', from: 'manual' }]);
  });
});
