/**
 * Pooled patterns (docs/NETWORK_LAYER.md section 3.1). Every series and room
 * here is made up for the test; nothing is a real restaurant.
 */
import { describe, expect, it } from 'vitest';

import {
  COHORT_LADDER, INDEX_MAX, K_ANON, PATTERN_GAPS, PATTERN_KEYS, PATTERN_MIN_WEEKS, PATTERN_VERSION, REGIONS, STATE_REGION,
  buildPattern, cellOf, cohortOf, kAnonymous, notDominated, patternFacts, regionOf, shareablePattern,
} from '../lib/ai/patterns.js';
import { numbersOk } from '../lib/ai/sous.js';
import { addDays, wdOf } from '../lib/data/forecast/calendar.js';
import { seriesFromOrders, seriesFromSample } from '../lib/data/forecast/series.js';
import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';

/** Sun..Sat covers on a made-up week. Monday is closed. */
const WEEK = [100, 0, 50, 50, 50, 150, 300];
const HOUR = { 11: 0.1, 12: 0.2, 13: 0.1, 17: 0.1, 18: 0.2, 19: 0.2, 23: 0.05, 1: 0.05 };

/** A hand-made series: `weeks` weeks ending on `end`, covers per WEEK, net = covers x 40 (+ a marker cent). */
function handSeries({ end = '2026-11-28', weeks = 10, hours = true, net = (c) => c * 40 } = {}) {
  const days = [], hrs = [];
  for (let i = weeks * 7 - 1; i >= 0; i--) {
    const iso = addDays(end, -i);
    const c = WEEK[wdOf(iso)];
    if (!c) continue; // closed: no row at all
    days.push({ iso, covers: c, net: net(c), source: 'pos' });
    if (hours) for (const [h, s] of Object.entries(HOUR)) hrs.push({ iso, hour: +h, covers: c * s, sales: net(c) * s });
  }
  return { days, hours: hrs, quarters: [], items: [], itemWeeks: [], source: 'pos' };
}
/** A made-up derived room with only the fields patterns read, plus canaries everywhere else. */
function fakeRoom({ labourRate = 0.31, net = 12345.67, comps = 123.45, voids = 98.76, state = 'CA', format, menu } = {}) {
  return {
    id: 'canary-room',
    profile: { name: 'Canary Bistro', short: 'Canary', addr: '1 Canary Way', city: 'Canaryville', state, gm: 'Zed Canaryman', email: 'zed@canary.test', ...(format ? { format } : {}) },
    week: { net, labourRate, netKnown: true },
    staff: { types: { comps: { week: comps }, postVoid: { week: voids } }, people: [{ name: 'Zed Canaryman', sales: 1234.57 }] },
    menu: { menu: menu ?? [
      { key: 'burger', name: 'Canary Burger', cat: 'Food', price: 1234.57, units: 3 },
      { key: 'ale', name: 'Canary Ale', cat: 'Beer', price: 1234.57, units: 1 },
      { key: 'misc', name: 'Canary Mystery', cat: '', price: 1234.57, units: 1 },
    ] },
    inv: { rows: [{ vendor: 'Canary Foods' }] },
  };
}
const TODAY = '2026-11-30';

describe('regions and cohorts', () => {
  it('maps states to the four Census regions, anything else to unknown', () => {
    expect(regionOf('CA')).toBe('west');
    expect(regionOf(' ny ')).toBe('northeast');
    expect(regionOf('DC')).toBe('south');
    expect(regionOf('IL')).toBe('midwest');
    for (const x of ['PR', 'GU', '', null, undefined, 'Oakland', 42]) expect(regionOf(x)).toBe('unknown');
    expect(Object.keys(STATE_REGION)).toHaveLength(51);
    expect(new Set(Object.values(STATE_REGION))).toEqual(new Set(REGIONS.filter((r) => r !== 'unknown')));
  });

  it('builds the cohort key from format, region and size only', () => {
    const c = cohortOf(fakeRoom());
    expect(c).toEqual({ format: 'full_service', region: 'west', size: 's1', key: 'full_service|west|s1' });
    expect(cohortOf(fakeRoom({ net: 0, state: 'ZZ', format: 'bar' }))).toEqual({ format: 'bar', region: 'unknown', size: null, key: 'bar|unknown|na' });
  });
});

describe('buildPattern', () => {
  it('makes weekday indexes with mean 1 and hour rows that sum to 1', () => {
    const { pattern } = buildPattern({ d: fakeRoom(), series: handSeries(), today: TODAY });
    expect(pattern).not.toBeNull();
    expect(pattern.v).toBe(PATTERN_VERSION);
    expect(pattern.dow).toEqual([1, 0, 0.5, 0.5, 0.5, 1.5, 3]);
    expect(pattern.dow.reduce((s, x) => s + x, 0) / 7).toBeCloseTo(1, 3);
    expect(pattern.dowSales).toEqual(pattern.dow);
    for (const [i, row] of pattern.hours.entries()) {
      const sum = row.reduce((s, x) => s + x, 0);
      if (i === 1) expect(row.every((x) => x === 0)).toBe(true); // closed Monday
      else expect(sum).toBeCloseTo(1, 9);
    }
    expect(pattern.hours[0][12]).toBe(0.2);
    expect(pattern.daypart).toEqual({ morning: 0, lunch: 0.4, dinner: 0.5, late: 0.1 });
    expect(pattern.mix).toEqual({ food: 0.6, drink: 0.2, other: 0.2 });
    expect(pattern.labor).toBe(0.31);
    expect(pattern.compsVoids).toBe(Math.round(((123.45 + 98.76) / 12345.67) * 1000) / 1000);
    expect(pattern.weeks).toBe('8-12');
    expect(pattern.covers).toBe('500-999'); // 700 a week
    expect(pattern.month).toBe('2026-11');
    expect(pattern.gaps).toEqual(['season']);
  });

  it('names gaps instead of writing zeros', () => {
    const d = fakeRoom({ labourRate: null, net: 0, menu: [] });
    const { pattern } = buildPattern({ d, series: handSeries({ hours: false }), today: TODAY });
    for (const k of ['hours', 'daypart', 'daypartSales', 'season', 'mix', 'labor', 'compsVoids']) expect(pattern[k]).toBeNull();
    expect(pattern.gaps).toEqual(['hours', 'season', 'mix', 'labor', 'compsVoids']);
    expect(pattern.gaps.every((g) => PATTERN_GAPS.includes(g))).toBe(true);
    // Days with no guest count: covers parts are a gap, sales by weekday still read.
    const s = handSeries();
    s.days = s.days.map((x) => ({ ...x, covers: null }));
    s.hours = [];
    const p2 = buildPattern({ d: fakeRoom(), series: s, today: TODAY }).pattern;
    expect(p2.dow).toBeNull();
    expect(p2.covers).toBeNull();
    expect(p2.dowSales).not.toBeNull();
    expect(p2.gaps).toContain('covers');
  });

  it('never pools guests that were estimated from the mains: covers are a gap', () => {
    const d = fakeRoom();
    const p = buildPattern({ d: { ...d, room: { ...(d.room || {}), fromToast: { guestsEstimated: { checks: 9, of: 9 } } } }, series: handSeries(), today: TODAY }).pattern;
    expect(p.covers).toBeNull();
    expect(p.gaps).toContain('covers');
  });

  it('reads the season only with 52 weeks', () => {
    const { pattern } = buildPattern({ d: fakeRoom(), series: handSeries({ weeks: 60 }), today: TODAY });
    expect(pattern.season).toHaveLength(12);
    expect(pattern.season.reduce((t, x) => t + x, 0) / 12).toBeCloseTo(1, 2);
    expect(pattern.season.every((x) => Math.abs(x - 1) < 0.1)).toBe(true); // a flat year: each month near its mean
    expect(pattern.weeks).toBe('27-52'); // at most 52 weeks are used
    expect(pattern.gaps).not.toContain('season');
  });

  it('needs 8 weeks of open days, and never reads a day after today', () => {
    const short = buildPattern({ d: fakeRoom(), series: handSeries({ weeks: PATTERN_MIN_WEEKS - 1 }), today: TODAY });
    expect(short.pattern).toBeNull();
    expect(short.why).toMatch(/8 weeks/);
    // The same 10 weeks, read as of a date 3 weeks before the end, has only 7.
    const early = buildPattern({ d: fakeRoom(), series: handSeries(), today: addDays('2026-11-28', -21) });
    expect(early.pattern).toBeNull();
    expect(buildPattern({ d: fakeRoom(), series: handSeries(), today: 'yesterday' }).pattern).toBeNull();
    expect(buildPattern({ d: fakeRoom(), series: null, today: TODAY }).pattern).toBeNull();
    // Closed days (zero everything) are skipped, never counted.
    const s = handSeries();
    s.days.push(...Array.from({ length: 30 }, (_, i) => ({ iso: addDays('2026-01-01', i), covers: 0, net: 0 })));
    expect(buildPattern({ d: fakeRoom(), series: s, today: TODAY }).pattern.weeks).toBe('8-12');
  });

  it('is deterministic', () => {
    const a = buildPattern({ d: fakeRoom(), series: handSeries({ weeks: 30 }), today: TODAY });
    const b = buildPattern({ d: fakeRoom(), series: handSeries({ weeks: 30 }), today: TODAY });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('reads POS order rows through the one series reader', () => {
    const posDays = [];
    for (let i = 0; i < 9 * 7; i++) {
      const day = addDays('2026-09-01', i);
      posDays.push({ day, orders: [
        { '# of Guests': '2', Amount: '$40.00', Opened: `${day} 12:10:00`, Voided: 'false' },
        { '# of Guests': '4', Amount: '$90.00', Opened: `${day} 19:05:00`, Voided: 'false' },
        { '# of Guests': '9', Amount: '$999.99', Opened: `${day} 20:00:00`, Voided: 'true' },
      ] });
    }
    const { pattern } = buildPattern({ d: fakeRoom(), series: seriesFromOrders(posDays), today: TODAY });
    expect(pattern.daypart).toEqual({ morning: 0, lunch: 0.333, dinner: 0.667, late: 0 });
    expect(pattern.dow.every((x) => x === 1)).toBe(true);
  });

  it('works on the sample room (a test of the code; the sample is never pooled)', () => {
    const d = deriveRoom(SEED, 'oakland');
    const series = seriesFromSample(SEED.rooms.oakland);
    const today = series.days[series.days.length - 1].iso;
    const r = buildPattern({ d, series, today });
    expect(r.pattern).not.toBeNull();
    expect(shareablePattern(r.pattern).ok).toBe(true);
    expect(r.pattern.cohort.key).toMatch(/^full_service\|west\|s\d$/);
    const text = JSON.stringify(r.pattern);
    for (const w of ['Oakland', 'Rosewood', 'Telegraph', 'Salmon', 'Marcus', '$']) expect(text).not.toContain(w);
  });
});

describe('shareablePattern (the allow-list)', () => {
  const good = () => buildPattern({ d: fakeRoom(), series: handSeries({ weeks: 60 }), today: TODAY }).pattern;
  const rejects = (mut) => { const p = good(); mut(p); return shareablePattern(p).ok === false; };

  it('passes a built pattern and returns a fresh copy', () => {
    const p = good();
    const r = shareablePattern(p);
    expect(r.ok).toBe(true);
    expect(r.pattern).toEqual(p);
    expect(r.pattern).not.toBe(p);
    expect(Object.keys(p).sort()).toEqual([...PATTERN_KEYS].sort());
  });

  it('rejects an extra key at every depth', () => {
    expect(rejects((p) => { p.name = 'Canary Bistro'; })).toBe(true);
    expect(rejects((p) => { p.cohort.city = 'Oakland'; })).toBe(true);
    expect(rejects((p) => { p.daypart.brunch = 0; })).toBe(true);
    expect(rejects((p) => { p.daypartSales.note = 'x'; })).toBe(true);
    expect(rejects((p) => { p.mix.dish = 0; })).toBe(true);
    expect(rejects((p) => { p.dow.name = 'Canary'; })).toBe(true); // a named property riding on an array
    expect(rejects((p) => { p.hours[0].extra = 1; })).toBe(true);
    expect(rejects((p) => { delete p.labor; })).toBe(true);
    expect(shareablePattern(JSON.parse(JSON.stringify(good()).replace('{', '{"__proto__":{"name":"Canary"},'))).ok).toBe(false);
  });

  it('rejects a name, free text or a bad vocabulary value', () => {
    expect(rejects((p) => { p.cohort.format = 'Canary Bistro'; })).toBe(true);
    expect(rejects((p) => { p.cohort.region = 'Oakland'; })).toBe(true);
    expect(rejects((p) => { p.cohort.size = 'big'; })).toBe(true);
    expect(rejects((p) => { p.cohort.key = 'full_service|west|s1|Canary'; })).toBe(true);
    expect(rejects((p) => { p.weeks = 'twelve'; })).toBe(true);
    expect(rejects((p) => { p.covers = '712'; })).toBe(true);
    expect(rejects((p) => { p.gaps = ['Ask Zed Canaryman']; })).toBe(true);
    expect(rejects((p) => { p.gaps = ['hours', 'hours']; })).toBe(true);
    expect(rejects((p) => { p.labor = '0.31'; })).toBe(true);
    expect(rejects((p) => { p.v = 'pattern-0'; })).toBe(true);
    expect(rejects((p) => { p.cohort.format = 'toString'; })).toBe(true);
  });

  it('rejects a dollar-sized number, a long decimal or a non-number', () => {
    expect(rejects((p) => { p.labor = 1234.57; })).toBe(true);
    expect(rejects((p) => { p.dow[0] = 1234.57; })).toBe(true);
    expect(rejects((p) => { p.season[3] = INDEX_MAX + 0.001; })).toBe(true);
    expect(rejects((p) => { p.labor = 0.31234; })).toBe(true);
    expect(rejects((p) => { p.dow[2] = 0.5001; })).toBe(true);
    expect(rejects((p) => { p.dow[2] = -0.5; })).toBe(true);
    expect(rejects((p) => { p.dow[2] = NaN; })).toBe(true);
    expect(rejects((p) => { p.dow[2] = Infinity; })).toBe(true);
    expect(rejects((p) => { p.dow.push(1); })).toBe(true);
    expect(rejects((p) => { p.hours[2][5] = 0.5; })).toBe(true); // row no longer sums to 1
    expect(rejects((p) => { p.mix = { food: 0.5, drink: 0.2, other: 0.2 }; })).toBe(true);
    expect(rejects((p) => { p.compsVoids = new Number(0.01); })).toBe(true);
  });

  it('rejects a date finer than a month, and non-plain objects', () => {
    expect(rejects((p) => { p.month = '2026-11-28'; })).toBe(true);
    expect(rejects((p) => { p.month = '2026-13'; })).toBe(true);
    expect(rejects((p) => { p.month = new Date('2026-11-28'); })).toBe(true);
    expect(shareablePattern(null).ok).toBe(false);
    expect(shareablePattern('pattern-1').ok).toBe(false);
    expect(shareablePattern([]).ok).toBe(false);
  });

  it('breach test: canaries in every free field never reach the pooled form', () => {
    const marker = (c) => c * 40 + 0.57; // net with a marker cent
    const s = handSeries({ weeks: 60, net: marker });
    const { pattern } = buildPattern({ d: fakeRoom({ net: 1234.57, comps: 12.57, voids: 3.57 }), series: s, today: TODAY });
    expect(pattern).not.toBeNull();
    const text = JSON.stringify(pattern);
    for (const w of ['Canary', 'canary', 'Zed', '1 Canary Way', 'Canaryville', 'Canary Foods', 'Canary Burger', 'Canary Bistro']) expect(text).not.toContain(w);
    expect(text).not.toContain('@');
    expect(text).not.toContain('$');
    const money = [1234.57, 12.57, 3.57, ...s.days.map((x) => x.net), ...s.hours.map((h) => h.sales)];
    const nums = new Set((text.match(/-?\d+(?:\.\d+)?/g) || []).map(Number));
    for (const m of money) {
      expect(nums.has(m)).toBe(false);
      expect(text).not.toContain(m.toFixed(2));
    }
    // One forbidden key at each depth: the whole record is refused.
    for (const at of [[], ['cohort'], ['daypart'], ['daypartSales'], ['mix']]) {
      const p = JSON.parse(text);
      const o = at.reduce((x, k) => x[k], p);
      o.supplier = 'Canary Foods';
      expect(shareablePattern(p)).toMatchObject({ ok: false });
    }
  });
});

/** A valid pattern for a cohort, with a made-up weekly rhythm. */
function poolPattern(format = 'full_service', size = 's2', region = 'west') {
  const p = buildPattern({ d: fakeRoom({ format, state: region === 'west' ? 'CA' : 'NY' }), series: handSeries(), today: TODAY }).pattern;
  return { ...p, cohort: { format, region, size, key: `${format}|${region}|${size ?? 'na'}` } };
}
const rowsOf = (n, groups, cohort, prefix = 'org') => Array.from({ length: n }, (_, i) => ({ group: `${prefix}${i % groups}`, location: `${prefix}${i % groups}:room${i}`, pattern: poolPattern(...cohort) }));

describe('cells and k-anonymity', () => {
  it('kAnonymous at 4 or 5 restaurants and 2 or 3 groups', () => {
    expect(kAnonymous(rowsOf(4, 3, []))).toBe(false);
    expect(kAnonymous(rowsOf(5, 3, []))).toBe(true);
    expect(kAnonymous(rowsOf(5, 2, []))).toBe(false);
    expect(kAnonymous(rowsOf(6, 3, []), { restaurants: 1, groups: 1 })).toBe(true);
    expect(kAnonymous(rowsOf(2, 2, []), { restaurants: 1, groups: 1 })).toBe(false); // never below 3
    expect(K_ANON).toEqual({ restaurants: 5, groups: 3 });
  });

  it('climbs the ladder: cell, then format and size, then format, never another format', () => {
    const me = { format: 'full_service', region: 'west', size: 's2', key: 'full_service|west|s2' };
    const cell = rowsOf(5, 3, ['full_service', 's2', 'west'], 'a');
    const sameSize = rowsOf(5, 3, ['full_service', 's2', 'northeast'], 'b');
    const otherSize = rowsOf(5, 3, ['full_service', 's4', 'northeast'], 'c');
    const bars = rowsOf(30, 6, ['bar', 's2', 'west'], 'd');
    expect(COHORT_LADDER.map((l) => l.id)).toEqual(['cell', 'format_size', 'format']);
    expect(cellOf([...cell, ...sameSize, ...otherSize, ...bars], me)).toMatchObject({ level: 'cell', restaurants: 5, groups: 3 });
    expect(cellOf([...cell.slice(0, 4), ...sameSize, ...bars], me)).toMatchObject({ level: 'format_size', restaurants: 9 });
    expect(cellOf([...cell.slice(0, 2), ...sameSize.slice(0, 2), ...otherSize, ...bars], me)).toMatchObject({ level: 'format', restaurants: 9 });
    const none = cellOf([...cell.slice(0, 2), ...bars], me);
    expect(none.level).toBeNull();
    expect(none.rows).toEqual([]);
  });

  it('notDominated: no one group carries a cell (review: fake-group fill)', () => {
    const at = (prefix, n, cohort = ['full_service', 's2', 'west']) => Array.from({ length: n }, (_, i) => ({ group: prefix, location: `${prefix}:room${i}`, pattern: poolPattern(...cohort) }));
    // Two groups fill 9 of 10 slots around one other restaurant: never enough.
    const filled = [...at('b', 5), ...at('c', 4), ...at('v', 1)];
    expect(kAnonymous(filled, { restaurants: 10, groups: 3 })).toBe(true);
    expect(notDominated(filled, { restaurants: 10, groups: 3 })).toBe(false);
    // Spread across groups, the same 10 is fine.
    expect(notDominated(rowsOf(10, 5, ['full_service', 's2', 'west']), { restaurants: 10, groups: 3 })).toBe(true);
    // 3 groups of 2, 2 and 1: without the largest, 3 restaurants from 2 groups is under K_ANON.
    expect(notDominated([...at('x', 2), ...at('y', 2), ...at('z', 1)])).toBe(false);
    expect(notDominated([])).toBe(false);
    const me = { format: 'full_service', region: 'west', size: 's2', key: 'full_service|west|s2' };
    expect(cellOf(filled, me, { min: { restaurants: 10, groups: 3 } }).level).toBe('cell');
    expect(cellOf(filled, me, { min: { restaurants: 10, groups: 3 }, robust: true }).level).toBeNull();
  });

  it('leaves the viewer’s own group out and returns no real ids', () => {
    const me = { format: 'full_service', region: 'west', size: 's2', key: 'full_service|west|s2' };
    const others = rowsOf(4, 2, ['full_service', 's2', 'west'], 'other');
    const mine = rowsOf(3, 1, ['full_service', 's2', 'west'], 'mine');
    expect(cellOf([...others, ...mine], me).level).toBe('cell');
    expect(cellOf([...others, ...mine], me, { group: 'mine0' }).level).toBeNull();
    const r = cellOf([...others, ...rowsOf(3, 1, ['full_service', 's2', 'west'], 'third')], me, { group: 'mine0' });
    expect(r.level).toBe('cell');
    const text = JSON.stringify(r);
    expect(text).not.toMatch(/other\d|third\d|room\d/);
  });

  it('drops rows whose pattern would smuggle anything, and rows with no group', () => {
    const me = { format: 'full_service', region: 'west', size: 's2', key: 'full_service|west|s2' };
    const rows = rowsOf(5, 3, ['full_service', 's2', 'west']);
    rows[0].pattern = { ...rows[0].pattern, name: 'Canary Bistro' };
    expect(cellOf(rows, me).level).toBeNull();
    const rows2 = rowsOf(5, 3, ['full_service', 's2', 'west']);
    rows2[1].group = '';
    expect(cellOf(rows2, me).level).toBeNull();
  });

  it('carries simulated on rows built from simulated input', () => {
    const me = { format: 'full_service', region: 'west', size: 's2', key: 'full_service|west|s2' };
    const rows = rowsOf(5, 3, ['full_service', 's2', 'west']).map((r) => ({ ...r, simulated: true }));
    expect(cellOf(rows, me).rows.every((r) => r.simulated === true)).toBe(true);
  });
});

describe('patternFacts', () => {
  const ok = buildPattern({ d: fakeRoom(), series: handSeries(), today: TODAY });
  it('says whether the pattern is shared and what it holds, in plain words', () => {
    const [shared] = patternFacts({ ...ok, sharing: true });
    expect(shared).toMatchObject({ id: 'network:pattern', topic: 'track', go: 'how', todo: '' });
    expect(shared.text).toMatch(/busy days/);
    expect(shared.text).not.toMatch(/busy months/); // no season under 52 weeks
    const [off] = patternFacts({ ...ok, sharing: false });
    expect(off.todo).toMatch(/sharing/);
    const [none] = patternFacts(buildPattern({ d: fakeRoom(), series: handSeries({ weeks: 3 }), today: TODAY }));
    expect(none.text).toMatch(/not ready/);
    for (const f of [shared, off, none]) {
      expect(numbersOk(f.say, f.text)).toBe(true);
      expect(`${f.text} ${f.say} ${f.todo}`).not.toMatch(/—|\$/);
    }
  });
});
