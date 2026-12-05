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

/** A measured horizon as issuedRecord gives it. */
const enough = (n, wape, extra = {}) => ({ n, need: 28, enough: true, wape, mape: wape, bias: 0, rangeN: n, coverage: null, ...extra });
const short = (n) => ({ n, need: 28, enough: false });
const record = (status, day, week, say) => ({ status, claim: status === 'ready' ? 'Observed' : null, floor: 28, counts: { issued: 40, scored: day.n, waiting: 1, ahead: 14 }, horizons: { 1: { covers: day, net: day }, 7: { covers: week, net: week } }, say });

describe('the live record, beside the backtest', () => {
  const draw = async (issued, props = {}) => {
    const { loadApp, words } = await import('./helpers/page-render.jsx');
    const app = await loadApp({ role: 'owner', sample: false });
    const { LiveRecord } = await import('../components/screens/issued.jsx');
    const html = app.renderEl(<LiveRecord issued={issued} {...props} />);
    return { html, w: words(html) };
  };

  it('with enough scored days: the figure, marked Observed with its icon, and the days scored so far', async () => {
    const { html, w } = await draw(record('ready', enough(34, 6.24), short(12), 'Forecasts as issued each night, scored against the days as they turned out.'));
    expect(w).toMatch(/Live record Observed A day ahead: missed by 6\.2% on average\. 34 days scored so far\./);
    expect(html).toMatch(/class="cv-claim obs"[^>]*>\s*<svg/);
    // A horizon still below the floor gives its count and no figure.
    expect(w).toMatch(/A week ahead: 12 of 28 days scored so far\. Not enough days yet for a figure\./);
    expect(w.match(/%/g)).toHaveLength(1);
  });

  it('on How We Work it also says what the record is and how often the day landed inside the range', async () => {
    const say = 'Forecasts as issued each night, scored against the days as they turned out.';
    const { w } = await draw(record('ready', enough(34, 6.24, { coverage: 79.41 }), enough(30, 8.04), say), { detail: true });
    expect(w).toMatch(/Live record Observed Forecasts as issued each night/);
    expect(w).toMatch(/A day ahead: missed by 6\.2% on average\. 34 days scored so far\. Inside the likely range on 79\.4% of 34 days\./);
    expect(w).toMatch(/A week ahead: missed by 8\.0% on average\. 30 days scored so far\./);
  });

  it('below the floor: the plain sentence and the count, no figure and no Observed mark', async () => {
    const say = '5 of 28 scored days so far, a day ahead. No accuracy figure until then.';
    const { html, w } = await draw(record('collecting', short(5), short(0), say), { detail: true });
    expect(w).toContain(`Live record. ${say}`);
    expect(w).not.toMatch(/%|missed by|Observed/);
    expect(html).not.toMatch(/cv-claim/);
    expect(html).toMatch(/aria-label="5 of 28 days scored"/);
  });

  it('a record that names no claim draws no figure, whatever numbers it carries', async () => {
    const { w } = await draw({ ...record('ready', enough(34, 6.24), enough(30, 8)), claim: null, say: 'x' });
    expect(w).not.toMatch(/%|missed by|Observed/);
  });

  it('a sample group: the sentence the record gives for it, never an empty record or a figure', async () => {
    const { ISSUED_SAMPLE, ISSUED_SAY } = await import('../lib/data/forecast/issued.js');
    const { w } = await draw(ISSUED_SAMPLE);
    expect(w).toContain(`Live record. ${ISSUED_SAY.sample}`);
    expect(w).not.toMatch(/%|\d|Observed/);
  });

  it('nothing issued yet, and a database with no place to keep issues, each say so', async () => {
    const { ISSUED_SAY } = await import('../lib/data/forecast/issued.js');
    for (const status of ['none', 'off']) {
      const { w } = await draw({ status, claim: null, floor: 28, horizons: null, say: ISSUED_SAY[status] });
      expect(w).toContain(ISSUED_SAY[status]);
      expect(w).not.toMatch(/%|Observed/);
    }
  });
});

describe('where accuracy is drawn, the live record is on the page', () => {
  it('How We Work, signed in: waits for the live record by name; with no server it says the sample’s sentence', async () => {
    const { hang, loadApp, words } = await import('./helpers/page-render.jsx');
    const { ISSUED_SAY } = await import('../lib/data/forecast/issued.js');
    let app = await loadApp({ role: 'owner', sample: false, routes: { '/api/forecast': hang } });
    expect(words(app.render('how'))).toMatch(/Loading Covercast’s live record/);
    app = await loadApp({ role: null });
    const w = words(app.render('how'));
    expect(w).toContain(`Live record. ${ISSUED_SAY.sample}`);
    expect(w).not.toMatch(/Loading Covercast’s live record/);
  });

  it('Labor keeps the route’s live record with the forecast it came with, and How We Work reads the same route', async () => {
    const { readFileSync } = await import('node:fs');
    const labour = readFileSync(new URL('../components/screens/pages/labour.jsx', import.meta.url), 'utf8');
    const how = readFileSync(new URL('../components/screens/pages/how.jsx', import.meta.url), 'utf8');
    // Labor's card is drawn after the first paint (its view is chosen in the browser), so its wiring is read
    // from the file here and looked at in a browser: the backtest line is as it was, the live record is beside it.
    expect(labour).toMatch(/Day-ahead forecasts missed by \$\{miss\.wape\.toFixed\(1\)\}% on average over the last \$\{miss\.n\} days\./);
    expect(labour).toMatch(/<LiveRecord issued=\{castLoad\.issued\}/);
    expect(labour).toMatch(/issued: ISSUED_SAMPLE/);
    for (const src of [labour, how]) {
      expect(src).toMatch(/<LiveRecord /);
      expect(src).toMatch(/\/api\/forecast\?room=/);
      expect(src).toMatch(/\.issued\b/);
    }
  });
});
