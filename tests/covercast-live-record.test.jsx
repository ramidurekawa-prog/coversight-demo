// B8.1 screen part: where Covercast's accuracy is drawn (Labor's next-week card, How We Work), the live record
// (forecasts kept each night and scored, GET /api/forecast `issued`) sits beside the backtest and is never
// mixed into it; and the sample's backtest in the browser is scored only on days no pick was made or confirmed on.
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyInputs } from '../lib/data/apply.js';
import { seriesFromSample } from '../lib/data/forecast/index.js';
import { pickModels } from '../lib/data/forecast/select.js';
import { SEED } from '../lib/data/seed.js';

vi.mock('../lib/client/auth', () => ({ authClient: { signOut: async () => {} } }));
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push() {} }) }));
afterEach(() => vi.unstubAllGlobals());

const ds = applyInputs(SEED, {});

describe('the sample’s backtest in the browser', () => {
  it('is scored on the report period only: no day the server’s pick was made or confirmed on', async () => {
    const { backtestRecord } = await import('../components/screens/covercast.js');
    for (const room of Object.values(ds.rooms)) {
      const p = pickModels(seriesFromSample(room));
      const r = backtestRecord(room);
      expect(p.ready, room.id).toBe(true);
      expect(r, room.id).not.toBeNull();
      expect(r.from >= p.reportFrom, `${room.id}: scored from ${r.from}, report period starts ${p.reportFrom}`).toBe(true);
      expect(r.n).toBeGreaterThan(28);
      expect(r.n).toBeLessThanOrEqual(r.days);
    }
  }, 120_000);
});
