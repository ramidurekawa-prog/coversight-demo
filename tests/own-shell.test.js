// What the shell loads for a room on its own data (lib/data/empty.js). When
// building the figure cards threw on an empty room, the screen kept the
// sample's numbers under the real group's name. These fail if a room on its
// own data can no longer be loaded, or if an empty room is told all is well.
import { afterAll, describe, expect, it } from 'vitest';

import * as C from '../components/screens/core.jsx';
import { seriesFromDays } from '../lib/data/forecast/index.js';
import { briefing } from '../lib/data/page/today-brief.js';
import { SEED } from '../lib/data/seed.js';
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
