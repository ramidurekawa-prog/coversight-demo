// The plan's odds learn from a real room's own closed tests (lib/data/odds.js).
import { describe, expect, test } from 'vitest';
import { applyOdds, learnedP, oddsKey, oddsTable, ODDS_MIN, ODDS_PRIOR } from '../lib/data/odds.js';
import { buildSeed } from '../lib/data/seed.js';
import { deriveRoom } from '../lib/data/model.js';
import { ownDataset, toastSummary } from './helpers/own-rooms.js';

const w = (status, lever = 'labour', roomId = 'oakland') => ({ roomId, lever, status });

describe('odds that learn from tests', () => {
  test('only closed tests are read, per room and kind', () => {
    const t = oddsTable([w('verified'), w('rejected'), w('reversed'), w('running'), w('waiting'), w('stopped'), w('verified', 'turns'), w('verified', 'labour', 'berkeley')]);
    expect(t).toEqual({ oakland: { labour: { reads: 3, verified: 1 }, turns: { reads: 1, verified: 1 } }, berkeley: { labour: { reads: 1, verified: 1 } } });
  });

  test('a beta-binomial on the detector’s own odds, only from ODDS_MIN tests', () => {
    expect(learnedP(0.6, { reads: ODDS_MIN - 1, verified: 0 })).toBeNull();
    expect(learnedP(0.6, { reads: 3, verified: 0 })).toBeCloseTo((0.6 * ODDS_PRIOR) / (ODDS_PRIOR + 3), 9);
    expect(learnedP(0.6, { reads: 6, verified: 6 })).toBeCloseTo((0.6 * ODDS_PRIOR + 6) / (ODDS_PRIOR + 6), 9);
  });

  test('a real room’s plan reads its tests; the figure moves, the order follows', () => {
    const ds = ownDataset({ toast: [toastSummary()] });
    const before = deriveRoom(ds, 'oakland');
    const trim = before.candidates.find((c) => c.id === 'own-trim');
    const failed = applyOdds(ds, [w('rejected'), w('rejected'), w('reversed')]);
    expect(failed).not.toBe(ds);
    const after = deriveRoom(failed, 'oakland');
    const t2 = after.candidates.find((c) => c.id === 'own-trim');
    expect(t2.p).toBeCloseTo((trim.p * ODDS_PRIOR) / (ODDS_PRIOR + 3), 9);
    expect(t2.odds).toMatchObject({ prior: trim.p, reads: 3, verified: 0, lever: 'labour' });
    expect(t2.edv).toBeLessThan(trim.edv);
    // Its worth if it works is the same number: only the odds moved.
    expect(t2.value).toBe(trim.value);
  });

  test('the sample and its copies never move, whatever tests a visitor ran', () => {
    const ds = buildSeed();
    const wins = Object.keys(ds.rooms).flatMap((id) => [w('rejected', 'labour', id), w('rejected', 'labour', id), w('rejected', 'labour', id)]);
    expect(applyOdds(ds, wins)).toBe(ds);
    expect(applyOdds(ds, [])).toBe(ds);
  });

  test('the browser derives again only when what the odds read changed', () => {
    expect(oddsKey([w('running')])).toBe(oddsKey([]));
    expect(oddsKey([w('verified')])).not.toBe(oddsKey([w('running')]));
  });
});
