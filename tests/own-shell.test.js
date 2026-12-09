// What the shell loads for a room on its own data (lib/data/empty.js). When
// building the figure cards threw on an empty room, the screen kept the
// sample's numbers under the real group's name. These fail if a room on its
// own data can no longer be loaded, or if an empty room is told all is well.
import { afterAll, describe, expect, it } from 'vitest';

import * as C from '../components/screens/core.jsx';
import { seriesFromDays } from '../lib/data/forecast/index.js';
import { tileData } from '../components/screens/pages/today.parts.jsx';
import { briefing } from '../lib/data/page/today-brief.js';
import { preview } from '../lib/data/ingest.js';
import { deriveRoom } from '../lib/data/model.js';
import { buildSeed, SEED } from '../lib/data/seed.js';
import { readFileSync } from 'node:fs';
import { brokenText, DAYS, OWN_SETS, ownDataset, ownRoom } from './helpers/own-rooms.js';

afterAll(() => C.cvLoad(SEED, 'oakland'));

describe('the shell on a room on its own data', () => {
  for (const [name, kinds] of Object.entries({ empty: {}, ...OWN_SETS })) {
    it(`loads (${name}): every figure card is built or says it needs data, with no broken text`, () => {
      expect(() => C.cvLoad(ownDataset(kinds), 'oakland')).not.toThrow();
      expect(C.CV_D.room.ownBase).toBe(true);
      expect(Object.keys(C.CV_DERIV).length).toBeGreaterThanOrEqual(8);
      expect(brokenText(C.CV_DERIV)).toEqual([]);
      // The sample's written approvals (its people and shifts) never show on a room on its own data.
      expect(C.CV_APPROVALS).toEqual({});
    });
  }

  it('an empty room has no sample name in any figure card', () => {
    C.cvLoad(ownDataset({}), 'oakland');
    expect(JSON.stringify(C.CV_DERIV)).not.toMatch(/Rosewood|salmon|ribeye|Bay Fish/i);
  });

  it('the sample still builds every card: a card that cannot be built there is a bug', () => {
    C.cvLoad(SEED, 'oakland');
    expect(JSON.stringify(C.CV_DERIV)).not.toMatch(/Not enough data yet/);
  });
});

describe('Today on an empty room', () => {
  const opts = { cards: [], view: {}, now: new Date('2026-11-30T19:15:00-08:00') };

  it('says there is no data yet, never that everything is on track', () => {
    const b = briefing(ownRoom({}), opts);
    expect(b.headline).toBe('No data yet.');
    expect(b.nodata).toBe(true);
    expect(`${b.headline} ${b.line}`).not.toMatch(/on track|Nothing urgent/);
  });

  it('once days are entered, the usual headline is back', () => {
    expect(briefing(ownRoom({ days: DAYS }), opts).headline).not.toBe('No data yet.');
    expect(briefing(ownRoom({ days: DAYS }), opts).nodata).toBeFalsy();
  });

  it('a first day or two is "so far", never "on track": no week is complete yet', () => {
    const one = briefing(ownRoom({ days: DAYS.slice(0, 1) }), opts);
    expect(one).toMatchObject({ starting: true, nodata: true, headline: '1 day is in so far.' });
    expect(briefing(ownRoom({ days: DAYS.slice(0, 3) }), opts).headline).toBe('3 days are in so far.');
    expect(`${one.headline} ${one.line}`).not.toMatch(/on track|Nothing urgent/);
    /* A full week in, and the sample, are not "starting". */
    /* A full week of sales with no recipe costs: nothing waits, but food was never checked, so not "everything". */
    const noFood = briefing(ownRoom({ days: DAYS }), opts);
    expect(noFood).toMatchObject({ starting: true, headline: 'Nothing needs you yet.', line: 'Coversight can’t check food cost until you add recipe costs on the Data page.' });
    expect(briefing(deriveRoom(buildSeed(), 'oakland'), opts).starting).toBeFalsy();
  });
});

describe('Today\'s tiles on days typed by hand', () => {
  const tiles = (kinds) => tileData({ d: ownRoom(kinds), dense: null, sv: null, flags: {}, now: new Date('2026-11-30T19:15:00-08:00') });
  const text = (t) => Object.values(t).filter(Boolean).map((x) => `${x.fig ?? '-'} ${x.cmp} ${JSON.stringify(x.facts)}`).join(' | ');

  it('a cost the data does not hold is a dash with what it needs, never $0 or 0.0%', () => {
    /* Two weeks of sales, guests and labor, no recipe costs: food cost and what is left are unknown. */
    const t = tiles({ days: DAYS });
    expect(t.sales.fig).toBe('$8,400');
    expect(t.labor.fig).toBe('25.0%');
    expect(t.food).toMatchObject({ fig: null, cmp: 'Needs recipe costs' });
    expect(t.margin).toMatchObject({ fig: null, cmp: 'Needs food cost: add recipe costs' });
    expect(text(t)).not.toMatch(/\$0\b|\b0\.0%|null|NaN|undefined/);
  });

  it('missing guests or labor are dashes too', () => {
    const t = tiles({ days: DAYS.map(({ covers, labor_cost, ...r }) => r) });
    expect(t.covers).toMatchObject({ fig: null, cmp: 'Needs guest counts' });
    expect(t.labor).toMatchObject({ fig: null, cmp: 'Needs labor cost' });
    expect(text(t)).not.toMatch(/null|NaN|undefined/);
  });

  it('typed data is never sourced as the sample', () => {
    expect(text(tiles({ days: DAYS }))).toMatch(/Your data, as entered/);
    expect(text(tiles({ days: DAYS }))).not.toMatch(/Sample/);
    const sample = tileData({ d: deriveRoom(buildSeed(), 'oakland'), dense: null, sv: null, flags: {}, now: new Date() });
    expect(text(sample)).toMatch(/Sample restaurant data/);
    expect(sample.food.fig).toMatch(/^\d+\.\d%$/);
  });
});

describe('what a brand-new restaurant is told while entering data', () => {
  it('the save review does not speak of verified savings when there are none', () => {
    const own = preview(ownDataset({}), {}, 'oakland', 'days', DAYS.slice(0, 1));
    expect(own.frozen.every((f) => f.zero)).toBe(true);
    /* The sample has verified savings, so its pill stays. */
    expect(preview(SEED, {}, 'oakland', 'recipes', [{ dish: 'Grilled Salmon', price: 28, cost: 13.2 }]).frozen.some((f) => !f.zero)).toBe(true);
    const src = readFileSync(new URL('../components/screens/pages/inputs-editor.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/a\.frozen\.some\(\(m\) => !m\.zero\)/);
    expect(src).not.toMatch(/plural\(a\.frozen\.length, 'verified saving'\)/);
  });

  it('the entries of a room with none are one stable object, so the Data page does not redraw forever', () => {
    /* `eng.inputs?.[room] || {}` made a new object every render; an effect that depended on it and set state looped ("Maximum update depth exceeded"). */
    const src = readFileSync(new URL('../components/screens/staffing.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/const entries = eng\.inputs\?\.\[CV_D\.id\] \|\| NO_ENTRIES;/);
    expect(src).not.toMatch(/eng\.inputs\?\.\[CV_D\.id\] \|\| \{\}/);
  });

  it('the top bar does not say "Data up to date" before a first week is in', () => {
    const src = readFileSync(new URL('../components/shell.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/stale === 0 && !CV_D\.room\?\.blank && !\(CV_D\.room\?\.ownBase && !CV_D\.week\?\.netKnown\) && \(/);
    expect(ownRoom({ days: DAYS.slice(0, 1) }).week.netKnown).toBe(false);
    expect(ownRoom({ days: DAYS }).week.netKnown).toBe(true);
  });

  it('Service never calls a restaurant\'s own room the sample', () => {
    const src = readFileSync(new URL('../components/screens/pages/service.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/const mine = own \|\| !!CV_D\.room\.ownBase;/);
    /* Nor runs it on the sample's fixed 7:15 pm: its clock is the real one. */
    expect(src).toMatch(/: mine \? localNow\(new Date\(\), CV_D\.room\.tz, CV_D\.room\.dayStartsAt\) : \{ date: CV_NOW\.iso,/);
    /* Every sentence that says "sample" is chosen by `mine` (or by the reading's own source), never by "no Toast". */
    const lines = src.split('\n').filter((l) => /['`( ]Sample[: ]|\(sample\)|sample group only|the sample has it/.test(l) && !/^\s*(\/\/|\*|\/\*)/.test(l) && !/source === 'sample'/.test(l)
      /* The sample's fixed scene (fromSample) is only built from the seed's own `room.service`, which a restaurant's room never has. */
      && !/note: 'Sample: check the floor plan\.'/.test(l));
    expect(lines.length).toBeGreaterThan(3);
    for (const l of lines) expect(l, l.trim().slice(0, 80)).toMatch(/\bmine\b/);
  });
});

describe('Covercast from days typed in by hand', () => {
  it('reads only days with sales and a guest count, in date order, marked as entered by hand', () => {
    const s = seriesFromDays({ days: [{ date: '2026-11-18', sales: 900, covers: 40 }, { date: '2026-11-17', sales: 1000, covers: 50 }, { date: '2026-11-19', sales: 800 }, { date: 'x', sales: 1, covers: 1 }] });
    expect(s.source).toBe('manual');
    expect(s.days).toEqual([{ iso: '2026-11-17', covers: 50, net: 1000, source: 'manual' }, { iso: '2026-11-18', covers: 40, net: 900, source: 'manual' }]);
    expect(s.hours).toEqual([]);
  });

  it('is nothing at all with no usable day: no forecast from no data', () => {
    expect(seriesFromDays({ days: [] })).toBeNull();
    expect(seriesFromDays({})).toBeNull();
    expect(seriesFromDays({ days: [{ date: '2026-11-19', sales: 800 }] })).toBeNull();
  });
});
