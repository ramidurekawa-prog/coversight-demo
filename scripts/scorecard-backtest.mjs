// Builds lib/data/scorecard/backtest.json, the backtest half of the public scorecard (/scorecard), from the
// result files the real-data test run wrote (2026-12-10; see the project's datasets/coversight-tests folder):
//
//   node scripts/scorecard-backtest.mjs --covercast covercast-2yr-by-store.json --pricelab pricelab-by-store.json
//
// It copies per-store figures only, unchanged and unrounded beyond what the run wrote: no figure here is typed,
// and every summary the page shows (medians, stores beaten) is worked out from these rows by lib/data/scorecard.js.
// The source data is Cazier, Spaulding, Hassler, "Sandwich Analytics" (Mendeley Data, doi:10.17632/9hntk3wbwc.1,
// CC BY 4.0): 25 real US quick-serve stores' receipts, 2003 to 2013. Store names are not kept.
import { readFileSync, writeFileSync } from 'node:fs';

const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : null; };
const cc = JSON.parse(readFileSync(arg('covercast'), 'utf8'));
const pl = JSON.parse(readFileSync(arg('pricelab'), 'utf8'));
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

const covercast = cc.filter((s) => s?.metrics?.covers?.day).map((s, i) => {
  const d = s.metrics.covers.day;
  return {
    store: i + 1, scored: s.metrics.covers.scored, days: num(d.n),
    wape: num(d.wape), usualWape: num(d.usualWape), within10: num(d.w10), within20: num(d.w20), usualWithin10: num(d.u10), range: num(d.range),
    weekWape: num(s.metrics.covers.week?.wape), weekUsualWape: num(s.metrics.covers.week?.usualWape),
  };
});
const pricelab = pl.filter((s) => num(s?.n)).map((s, i) => ({ store: i + 1, changes: s.n, err: num(s.err), naiveErr: num(s.naiveErr), inside: num(s.inside), beatNaive: num(s.beatNaive) }));

const out = {
  source: {
    name: 'Sandwich Analytics: 25 US quick-serve sandwich stores',
    cite: 'Cazier, Spaulding, Hassler, Mendeley Data, doi:10.17632/9hntk3wbwc.1',
    license: 'CC BY 4.0',
    kind: 'quick-serve',
    years: '2003 to 2013',
    covers: 'checks (one check, one party)',
  },
  run: '2026-12-10',
  method: {
    covercast: 'Each store keeps its last two years. Covercast picks its model on the first part and is scored only on days it never saw, a day ahead, against the usual-night guess (the average of recent same weekdays) on the same days.',
    pricelab: 'Every past price change is predicted without its own weeks, then compared with what actually sold, against "same as last week".',
  },
  covercast,
  pricelab,
};
writeFileSync(new URL('../lib/data/scorecard/backtest.json', import.meta.url), `${JSON.stringify(out, null, 1)}\n`);
console.log(`covercast ${covercast.length} stores, pricelab ${pricelab.length} stores`);
