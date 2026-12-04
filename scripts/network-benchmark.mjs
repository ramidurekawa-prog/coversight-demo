// Network model benchmark (docs/MODEL_BENCHMARK.md). SIMULATED: every figure
// here is measured on made-up restaurants (tests/helpers/realistic-network.js)
// and says nothing about any real restaurant. It is never shown to an owner.
//
// Runs every network model through the real trainers and training loop
// (the TRAINERS of server/network-layer.ts, rebuilt here from the same lib
// modules because plain node cannot load that server file; lib/ai/train for
// the split, the fit, the score and the promotion decision), over several
// seeds, on the realistic network and on its pure-noise control.
//
// Evaluation is always on whole groups the model never saw: the training
// loop's own group split (lib/ai/train/dataset.js heldOutGroup). Forecasts are
// made as of the network's `end` date from days on or before it, and scored on
// the days after it.
//
// The young-room gate is also run without lookahead: a prior is known at a
// day only when every pattern behind it ended in an earlier month
// (network-prior.js knownAt), so a prior fitted on patterns as of `end` is
// never known on a young room's history and its gate cannot pick it. The
// second prior table fits the prior on patterns built as of EARLY (before any
// young room opened, from each restaurant's days up to then) and runs the gate
// and the forecasts with that prior.
//
// Run from the repo root:  node scripts/network-benchmark.mjs [--seeds 20] [--noise-seeds 20] [--difficulty 1] [--write]
// --write puts the table in docs/MODEL_BENCHMARK.md between the benchmark markers.
import { readFileSync, writeFileSync } from 'node:fs';
import { realisticNetwork } from '../tests/helpers/realistic-network.js';
import { K_ANON, STATE_REGION, buildPattern, regionOf, shareablePattern } from '../lib/ai/patterns.js';
import { PRIOR_TRAINER, pickPrior, priorDay } from '../lib/data/forecast/network-prior.js';
import { leverRateScore, rankerTrainer, recordExample, scoreNetwork } from '../lib/ai/network-ranker.js';
import { auc } from '../lib/ai/ranker.js';
import { trainStep } from '../lib/ai/train/promote.js';
import { buildDataset, heldOutGroup } from '../lib/ai/train/dataset.js';
import { evaluateCandidate } from '../lib/ai/train/evaluate.js';
import { buildDays, dayContext, normalizeSignals, walk } from '../lib/data/forecast/engine.js';
import { V1_KEYS } from '../lib/data/forecast/methods.js';
import { daysBetween } from '../lib/data/forecast/calendar.js';
import { FORMAT_PROFILES } from '../lib/ai/formats.js';
import { CONSULTANTS } from '../lib/ai/casebook.js';

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? Number(process.argv[i + 1]) : dflt;
};
const SEEDS = arg('seeds', 20);
const NOISE_SEEDS = Math.max(20, arg('noise-seeds', 20));
const DIFFICULTY = arg('difficulty', 1);
const WRITE = process.argv.includes('--write');
const NOW = new Date('2026-12-01T12:00:00Z'); // a fixed stamp for the registry record; nothing reads the clock
const NET = { restaurants: 80, groups: 24 };
/** The as-of date of the lookahead-free pool: before the earliest young room opens (12 weeks before `end`, 2026-09-30). */
const EARLY = '2026-06-30';

/** The production trainers (server/network-layer.ts TRAINERS), from the same lib modules. */
const TRAINERS = { prior: PRIOR_TRAINER, ranker: rankerTrainer({ kAnon: K_ANON, regionOf }) };
const validate = shareablePattern;

const sum = (a) => a.reduce((s, x) => s + x, 0);
const mean = (a) => (a.length ? sum(a) / a.length : null);
const f3 = (x) => (x == null || !Number.isFinite(x) ? 'n/a' : x.toFixed(3));
const pc = (x) => (x == null || !Number.isFinite(x) ? 'n/a' : `${(x * 100).toFixed(1)}%`);
const rate = (k, n) => `${k} of ${n} (${n ? Math.round((k / n) * 100) : 0}%)`;

/* ------------------------------------------------------------------ forecast prior */

/** Same weekday last week, else the latest same weekday in the last four weeks, from days before t only. */
function naiveDay(D, t) {
  for (let w = 1; w <= 4; w++) {
    const x = D[t - 7 * w];
    if (x && x.v != null && !x.skip) return x.v;
  }
  return null;
}

/** One young held-out room: forecasts a day ahead over the days after `asOf`, with the prior fitted as of `end` and the one fitted as of EARLY. */
function scoreYoung(room, prior, promoted, early, earlyPromoted) {
  const ctx = dayContext(normalizeSignals({}));
  const { D, last } = buildDays(room.series.days, 'covers', ctx);
  const endIdx = daysBetween(D[0].iso, room.asOf);
  const hist = { days: room.series.days.filter((x) => x.iso <= room.asOf) };
  const gateOf = (p) => (p ? pickPrior(hist, { prior: p }) : { ready: false });
  const gate = gateOf(prior), egate = gateOf(early);
  const gated = !!(gate.ready && gate.uses?.day === 'prior');
  const egated = !!(egate.ready && egate.uses?.day === 'prior');
  const served = gated && promoted, eserved = egated && earlyPromoted;
  const rows = [];
  for (const r of walk(D, 1, 0, last, V1_KEYS)) {
    if (r.t <= endIdx || r.special || r.actual == null) continue;
    const naive = naiveDay(D, r.t);
    if (naive == null || r.final == null) continue;
    const pr = prior ? priorDay(D, r.t - 1, r.t, prior) : null;
    const ep = early ? priorDay(D, r.t - 1, r.t, early) : null;
    rows.push({
      actual: r.actual, naive, v1: r.final, forced: pr ?? r.final, gated: gated && pr != null ? pr : r.final, served: served && pr != null ? pr : r.final,
      eforced: ep ?? r.final, egated: egated && ep != null ? ep : r.final, eserved: eserved && ep != null ? ep : r.final,
    });
  }
  return { rows, gated, served, hasPrior: !!prior, ready: !!gate.ready, egated, hasEarly: !!early, eready: !!egate.ready };
}

/** A state in each region (the first listed), so a restaurant's cohort region is the same as the network's. */
const REGION_STATE = {};
for (const [st, rg] of Object.entries(STATE_REGION)) if (!(rg in REGION_STATE)) REGION_STATE[rg] = st;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * The pattern pool as it stood on `asOf`: each restaurant's pattern built by
 * the app's own buildPattern() from its days and hours up to then, its size
 * band from the four weeks before it. Restaurants with no days yet have none.
 */
function poolAsOf(net, asOf) {
  const patterns = [];
  for (const r of net.restaurants) {
    const days = r.series.days.filter((x) => x.iso <= asOf);
    if (!days.length) continue;
    const recent = days.filter((x) => x.iso > addDays(asOf, -28));
    const weekNet = recent.reduce((t, x) => t + x.net, 0) / 4;
    const d = { profile: { format: r.format, state: REGION_STATE[r.cohort.region] ?? null }, week: { net: weekNet > 0 ? weekNet : null, netKnown: weekNet > 0 }, staff: { types: {} }, menu: { menu: [] } };
    const series = { ...r.series, days, hours: (r.series.hours || []).filter((h) => h.iso <= asOf) };
    const built = buildPattern({ d, series, today: asOf });
    if (built.pattern) patterns.push({ group: r.group, location: r.location, pattern: built.pattern, simulated: true });
  }
  return { patterns, records: [] };
}
const wape = (rows, k) => {
  const a = sum(rows.map((r) => r.actual));
  return a > 0 ? sum(rows.map((r) => Math.abs(r[k] - r.actual))) / a : null;
};

function priorRun(signal, seed) {
  const net = realisticNetwork({ seed, signal, difficulty: DIFFICULTY, ...NET });
  const pool = { patterns: net.patterns, records: net.records };
  const trainer = TRAINERS.prior;
  const { record } = trainStep(trainer, pool, null, { now: NOW, validate });
  const ds = buildDataset(pool, trainer, { validate });
  const ev = evaluateCandidate(trainer, ds.units);
  const promoted = record.decision === 'promote';
  // The lookahead-free pool: patterns as of EARLY, through the same training loop.
  const epool = poolAsOf(net, EARLY);
  const erecord = trainStep(trainer, epool, null, { now: NOW, validate }).record;
  const eev = evaluateCandidate(trainer, buildDataset(epool, trainer, { validate }).units);
  const epromoted = erecord.decision === 'promote';
  const young = net.restaurants.filter((r) => r.young && heldOutGroup(r.group));
  const rooms = young.map((r) => scoreYoung(r, ev.model?.priors?.[r.cohort.key] ?? null, promoted, eev.model?.priors?.[r.cohort.key] ?? null, epromoted));
  return { seed, record, ev, erecord, rooms, youngAll: net.restaurants.filter((r) => r.young).length };
}

/* ------------------------------------------------------------------ ranker */

const LEVER_OF_TOPIC = Object.fromEntries(CONSULTANTS.map((c) => [c.topic, c.lever]));
/** The rules order on pooled rows: the format's lead levers first (lib/ai/formats.js rankByFormat). */
const rulesScore = (ex) => {
  const lead = FORMAT_PROFILES[ex.format]?.lead ?? [];
  const i = lead.indexOf(LEVER_OF_TOPIC[ex.topic]);
  return -(i < 0 ? lead.length : i);
};

/** Top-1 hit rate over slates (one restaurant, one month, both answers present): is the top call one that was tested? Ties share the credit. */
function top1(slates, score) {
  const hits = slates.map((s) => {
    const sc = s.map(score);
    const best = Math.max(...sc);
    const top = s.filter((_, i) => sc[i] === best);
    return top.filter((e) => e.label === 1).length / top.length;
  });
  return mean(hits);
}

function rankerRun(signal, seed) {
  const net = realisticNetwork({ seed, signal, difficulty: DIFFICULTY, ...NET, parts: { series: false } });
  const pool = { patterns: [], records: net.records };
  const trainer = TRAINERS.ranker;
  const { record } = trainStep(trainer, pool, null, { now: NOW, validate });
  const ds = buildDataset(pool, trainer, { validate });
  const ev = evaluateCandidate(trainer, ds.units);
  const trainRows = ds.units.filter((u) => !heldOutGroup(u.group)).flatMap((u) => u.rows);
  const lever = leverRateScore(trainRows);
  const held = [];
  const slates = new Map();
  for (const p of net.records) {
    if (!heldOutGroup(p.group)) continue;
    for (const r of p.records) {
      const ex = recordExample(r);
      if (!ex) continue;
      held.push(ex);
      const key = `${p.location}|${r.month}`;
      slates.set(key, [...(slates.get(key) || []), ex]);
    }
  }
  const mixed = [...slates.values()].filter((s) => s.length >= 2 && s.some((e) => e.label === 1) && s.some((e) => e.label === 0));
  const labels = held.map((e) => e.label);
  const model = ev.model;
  const by = (fn) => ({ auc: auc(held.map(fn), labels), top1: top1(mixed, fn) });
  return {
    seed, record, ev, n: held.length, slates: mixed.length,
    model: model ? by((e) => scoreNetwork(model, e)) : { auc: null, top1: null },
    lever: by(lever), rules: by(rulesScore),
    random: mean(mixed.map((s) => s.filter((e) => e.label === 1).length / s.length)),
  };
}

/* ------------------------------------------------------------------ run */

const t0 = Date.now();
const lines = [];
const say = (s = '') => lines.push(s);
const seeds = (n) => Array.from({ length: n }, (_, i) => i + 1);

say(`Simulated. Made-up restaurants only (tests/helpers/realistic-network.js): not a real result, never shown as one.`);
say();
say(`Network: ${NET.restaurants} restaurants in ${NET.groups} groups, difficulty ${DIFFICULTY}. Realistic seeds 1 to ${SEEDS}; noise-control seeds 1 to ${NOISE_SEEDS}. Held out: whole groups, by the training loop's own split.`);
say();

// Forecast prior.
const priorSets = [['Realistic', 'realistic', seeds(SEEDS)], ['Noise control', 'none', seeds(NOISE_SEEDS)]].map(([label, signal, list]) => ({ label, runs: list.map((s) => priorRun(signal, s)) }));
say('### Forecast prior (restaurants like yours), young held-out restaurants');
say();
say('Day-ahead covers, normal days, the 28 days after the as-of date. WAPE = total miss / total actual, lower is better. All columns are on the same days.');
say();
say('| Network | Young rooms (held out) | With a prior cell | Days | Same weekday last week | V1 | Prior always | Prior when its gate picks it | As served (promoted and gated) | Gate picked the prior | Prior beat V1 (rooms) | Prior promoted |');
say('|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const { label, runs } of priorSets) {
  const rooms = runs.flatMap((r) => r.rooms);
  const rows = rooms.flatMap((r) => r.rows);
  const withPrior = rooms.filter((r) => r.hasPrior);
  const ready = withPrior.filter((r) => r.ready);
  const beat = withPrior.filter((r) => r.rows.length && wape(r.rows, 'forced') < wape(r.rows, 'v1')).length;
  const promos = runs.filter((r) => r.record.decision === 'promote').length;
  say(`| ${label} | ${rooms.length} | ${withPrior.length} | ${rows.length} | ${pc(wape(rows, 'naive'))} | ${pc(wape(rows, 'v1'))} | ${pc(wape(rows, 'forced'))} | ${pc(wape(rows, 'gated'))} | ${pc(wape(rows, 'served'))} | ${rate(ready.filter((r) => r.gated).length, ready.length)} of rooms the gate could check | ${rate(beat, withPrior.length)} | ${rate(promos, runs.length)} |`);
}
say();
say(`Without lookahead: the prior fitted on patterns as of ${EARLY}, before any young room opened (so it is known on every day the gate checks), through the same training loop. Same rooms and days as above.`);
say();
say('| Network | With a prior cell | Days | V1 | Prior always | Prior when its gate picks it | As served (promoted and gated) | Gate picked the prior | Prior beat V1 (rooms) | Prior promoted (pool as of then) |');
say('|---|---|---|---|---|---|---|---|---|---|');
for (const { label, runs } of priorSets) {
  const rooms = runs.flatMap((r) => r.rooms);
  const rows = rooms.flatMap((r) => r.rows);
  const withPrior = rooms.filter((r) => r.hasEarly);
  const ready = withPrior.filter((r) => r.eready);
  const beat = withPrior.filter((r) => r.rows.length && wape(r.rows, 'eforced') < wape(r.rows, 'v1')).length;
  const promos = runs.filter((r) => r.erecord.decision === 'promote').length;
  say(`| ${label} | ${withPrior.length} | ${rows.length} | ${pc(wape(rows, 'v1'))} | ${pc(wape(rows, 'eforced'))} | ${pc(wape(rows, 'egated'))} | ${pc(wape(rows, 'eserved'))} | ${rate(ready.filter((r) => r.egated).length, ready.length)} of rooms the gate could check | ${rate(beat, withPrior.length)} | ${rate(promos, runs.length)} |`);
}
say();
say('Training loop on the patterns (shape_mae, lower is better; candidate fitted on the training groups, scored on held-out groups):');
say();
say('| Network | Mean candidate shape_mae | Mean baseline ("all") | Held out restaurants (mean) | Decisions |');
say('|---|---|---|---|---|');
for (const { label, runs } of priorSets) {
  const dec = {};
  for (const r of runs) dec[r.record.decision] = (dec[r.record.decision] || 0) + 1;
  say(`| ${label} | ${f3(mean(runs.map((r) => r.record.value).filter(Number.isFinite)))} | ${f3(mean(runs.map((r) => r.record.baseline.value).filter(Number.isFinite)))} | ${f3(mean(runs.map((r) => r.record.heldOut.restaurants)))} | ${Object.entries(dec).map(([k, v]) => `${k} ${v}`).join(', ')} |`);
}
say();

// Ranker.
const rankSets = [['Realistic', 'realistic', seeds(SEEDS)], ['Noise control', 'none', seeds(NOISE_SEEDS)]].map(([label, signal, list]) => ({ label, runs: list.map((s) => rankerRun(signal, s)) }));
say('### Network ranking, held-out groups');
say();
say('AUC: how well each order separates calls that went to a test from calls set aside (0.5 is a coin). Top-1: share of slates (one restaurant, one month, both answers present) whose top call was tested. Means over seeds.');
say();
say('| Network | Held-out calls (mean) | AUC model | AUC lever rates | AUC rules order | Top-1 model | Top-1 lever rates | Top-1 rules order | Top-1 random | Promoted |');
say('|---|---|---|---|---|---|---|---|---|---|');
for (const { label, runs } of rankSets) {
  const m = (fn) => mean(runs.map(fn).filter((x) => x != null && Number.isFinite(x)));
  const promos = runs.filter((r) => r.record.decision === 'promote').length;
  say(`| ${label} | ${f3(m((r) => r.n))} | ${f3(m((r) => r.model.auc))} | ${f3(m((r) => r.lever.auc))} | ${f3(m((r) => r.rules.auc))} | ${pc(m((r) => r.model.top1))} | ${pc(m((r) => r.lever.top1))} | ${pc(m((r) => r.rules.top1))} | ${pc(m((r) => r.random))} | ${rate(promos, runs.length)}${label === 'Noise control' ? ' (false promotions)' : ''} |`);
}
say();
say('Per seed (ranker: model AUC / lever-rate AUC as the training loop scored them, and its decision; prior: its decision):');
say();
say('| Seed | Ranker realistic | Ranker noise | Prior realistic | Prior noise |');
say('|---|---|---|---|---|');
const n = Math.max(SEEDS, NOISE_SEEDS);
const cell = (r, kind) => {
  if (!r) return '';
  return kind === 'ranker' ? `${f3(r.record.value)} / ${f3(r.record.baseline.value)} ${r.record.decision}` : `${f3(r.record.value)} / ${f3(r.record.baseline.value)} ${r.record.decision}`;
};
for (let i = 0; i < n; i++) {
  say(`| ${i + 1} | ${cell(rankSets[0].runs[i], 'ranker')} | ${cell(rankSets[1].runs[i], 'ranker')} | ${cell(priorSets[0].runs[i], 'prior')} | ${cell(priorSets[1].runs[i], 'prior')} |`);
}
say();
say(`Keep reasons seen: ${[...new Set([...rankSets, ...priorSets].flatMap((s) => s.runs.map((r) => r.record)).filter((r) => r.decision !== 'promote').map((r) => r.reason))].map((x) => `"${x}"`).join('; ')}`);
const secs = Math.round((Date.now() - t0) / 1000);
console.log(lines.join('\n'));
console.error(`\n(${secs} s)`);

if (WRITE) {
  const path = new URL('../docs/MODEL_BENCHMARK.md', import.meta.url);
  const START = '<!-- benchmark:start -->', END = '<!-- benchmark:end -->';
  const doc = readFileSync(path, 'utf8');
  const a = doc.indexOf(START), b = doc.indexOf(END);
  if (a < 0 || b < a) throw new Error('docs/MODEL_BENCHMARK.md has no benchmark markers');
  writeFileSync(path, `${doc.slice(0, a + START.length)}\n${lines.join('\n')}\n${doc.slice(b)}`);
  console.error('Wrote docs/MODEL_BENCHMARK.md');
}
