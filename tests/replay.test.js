// A locked result replays from its own inputs (lib/data/replay.js, release record B5.1).
import { describe, expect, it } from 'vitest';
import { replayResult } from '../lib/data/replay.js';
import { measureEffect } from '../lib/data/pilot.js';

const cps = [7, 14, 21, 28].map((day, i) => ({ day, observed: 200 - 10 * (i + 1) - (i % 2), controlDelta: 1 }));
const evidence = { baseline: 240, direction: 'down', centsPerUnitWeek: 50, checkpoints: cps, guard: { controlBase: 10 } };
const eff = measureEffect({ baselineValue: 240, targetDirection: 'down', centsPerUnitWeek: 50, checkpoints: cps.map((c) => ({ observedValue: c.observed, controlDelta: c.controlDelta })), comparison: 'matched' });
const version = (o = {}) => ({ status: 'verified', method: 'diff_in_diff', bookedCents: eff.bookableWeeklyCents, lowCents: eff.lowCents, pointCents: eff.pointCents, evidence, ...o });

describe('replaying a locked result', () => {
  it('a verified version lands on its stored figures', () => {
    expect(eff.bookableWeeklyCents).toBeGreaterThan(0);
    expect(replayResult(version()).state).toBe('matches');
  });
  it('a version whose stored figure is not what its inputs give is caught', () => {
    const r = replayResult(version({ bookedCents: eff.bookableWeeklyCents + 1 }));
    expect(r.state).toBe('differs');
    expect(r.replayed.bookedCents).toBe(eff.bookableWeeklyCents);
    expect(replayResult(version({ evidence: { ...evidence, checkpoints: cps.map((c) => ({ ...c, observed: c.observed + 5 })) } })).state).toBe('differs');
  });
  it('a reversed version books nothing; a counted-once one books only what is above the earlier test', () => {
    expect(replayResult(version({ status: 'reversed', bookedCents: 0 })).state).toBe('matches');
    const held = { ...evidence, guard: { ...evidence.guard, countedOnce: { heldCents: 100, measuredCents: eff.bookableWeeklyCents } } };
    expect(replayResult(version({ evidence: held, bookedCents: eff.bookableWeeklyCents - 100 })).state).toBe('matches');
  });
  it('an alternating-day test, or a version with no weekly checks, says it cannot be replayed here', () => {
    expect(replayResult(version({ method: 'switchback' })).state).toBe('not_replayable');
    expect(replayResult(version({ evidence: { ...evidence, checkpoints: [] } })).state).toBe('not_replayable');
    expect(replayResult({ status: 'verified', bookedCents: 0 }).state).toBe('not_replayable');
  });
});
