// A new day model runs in shadow on a real room's own nights before it is used (lib/data/forecast/index.js `trial`,
// kept by Mise in mise.state.covercast.trial, server/ai/mise.ts trialState). The sample and the browser are unchanged.
import { describe, expect, it } from 'vitest';

import { trialState } from '../server/ai/mise';
import { SHADOW_NIGHTS } from '../lib/ai/train/shadow.js';
import { addDays } from '../lib/data/forecast/calendar.js';
import { covercastRoom } from '../lib/data/forecast/index.js';
import { applyInputs } from '../lib/data/apply.js';
import { SEED } from '../lib/data/seed.js';

const ds = applyInputs(SEED as never, {} as never) as any;
// A room whose own history a challenger (gradient-boosted trees) wins on: a slow swell on top of the week.
const series = { days: Array.from({ length: 420 }, (_, i) => { const c = Math.round(100 + 40 * Math.sin(i / 9) + [0, 5, 8, 15, 50, 70, 20][i % 7]); return { iso: addDays('2025-06-01', i), covers: c, net: c * 40 }; }), hours: [] };
const today = addDays('2025-06-01', 420);
const run = (trial: any) => covercastRoom(ds.rooms.oakland, { series, today, days: 3, models: true, accuracy: false, scope: `trial-test:${JSON.stringify(trial)}`, trial }) as any;

describe('a new day model on trial', () => {
  it('with no trial (the sample, the browser) the pick runs at once, as before', () => {
    const f = run(null);
    expect(f.models.uses.day).toBe('gbm');
    expect(f.trial).toBeNull();
  }, 60_000);

  it('on a real room V1 runs until the pick has done better on enough real nights; last night’s two calls are kept', () => {
    const f = run({ model: null, ready: false, nights: 0 });
    expect(f.models.uses.day).toBe('v1');
    expect(f.models.waiting).toBe('gbm');
    expect(f.trial).toMatchObject({ model: 'gbm', waiting: true });
    expect(f.trial.night).toMatchObject({ iso: addDays(today, -1), model: 'gbm' });
    expect(f.trial.night.live).toBeGreaterThan(0);
    expect(f.trial.night.candidate).toBeGreaterThan(0);
    // The plain forecast is V1's: the same figures as a room whose pick is V1.
    expect(f.covers.days.map((d: any) => d.value)).not.toEqual(run(null).covers.days.map((d: any) => d.value));
    // A verdict for another model does not let this one run.
    expect(run({ model: 'v2', ready: true, nights: 40 }).models.uses.day).toBe('v1');
    // Once its own verdict is ready, it runs.
    const on = run({ model: 'gbm', ready: true, nights: SHADOW_NIGHTS });
    expect(on.models.uses.day).toBe('gbm');
    expect(on.trial).toMatchObject({ model: 'gbm', waiting: false });
  }, 60_000);

  it('Mise keeps one ledger per model on trial, starts again when the pick changes, and is ready only past the shadow floor', () => {
    let t = null as ReturnType<typeof trialState>;
    for (let i = 0; i < SHADOW_NIGHTS; i++) t = trialState({ model: 'gbm', night: { iso: addDays('2026-01-01', i), live: 100, candidate: 101, actual: 101, model: 'gbm' } }, t);
    expect(t!.verdict).toMatchObject({ nights: SHADOW_NIGHTS, ready: true });
    // A second pass on the same night adds nothing.
    expect(trialState({ model: 'gbm', night: { iso: addDays('2026-01-01', SHADOW_NIGHTS - 1), live: 100, candidate: 101, actual: 101, model: 'gbm' } }, t)!.ledger).toHaveLength(SHADOW_NIGHTS);
    const fresh = trialState({ model: 'v2', night: { iso: '2026-03-01', live: 100, candidate: 101, actual: 101, model: 'v2' } }, t);
    expect(fresh).toMatchObject({ model: 'v2', verdict: { nights: 1, ready: false } });
    expect(trialState({ model: 'gbm', night: null }, null)).toMatchObject({ model: 'gbm', ledger: [], verdict: { ready: false } });
    expect(trialState(undefined, t)).toBeNull();
  });
});
