// Covercast accuracy report: Covercast against the method the pages use
// today ("usual night": the average of up to 8 recent same weekdays), on the
// sample group and on a synthetic room with known growth, a step change and
// holiday effects. Every figure is a backtest: each forecast is made from the
// days before its origin only.
//
// Three periods, kept apart (lib/data/forecast/select.js): the model is PICKED
// on the first, CONFIRMED on the second, and every day-level accuracy figure
// in the tables below is REPORTED on the third only, for the model that runs.
// The pick and confirm errors are printed in the last table as the record of
// how the choice was made; they are not accuracy.
// Run: node scripts/covercast-report.mjs
import { applyInputs } from '../lib/data/apply.js';
import { backtestDays, backtestHours } from '../lib/data/forecast/engine.js';
import { seriesFromSample } from '../lib/data/forecast/series.js';
import { serverRate } from '../lib/data/forecast/index.js';
import { backtestShiftPulse } from '../lib/data/forecast/shift-pulse.js';
import { pickModels } from '../lib/data/forecast/select.js';
import { METHODS } from '../lib/data/forecast/methods.js';
import { SEED } from '../lib/data/seed.js';
import { stressRoom } from '../tests/helpers/forecast-fixture.js';

const ds = applyInputs(SEED, {});
const sets = [
  ...Object.entries(ds.rooms).map(([id, room]) => ({ name: `Sample: ${room.profile?.short ?? id}`, s: seriesFromSample(room), evalDays: 182 })),
  { name: 'Stress room (synthetic: growth, step change, holidays)', s: stressRoom(), evalDays: 365 },
];
const pct = (x) => (x == null ? 'n/a' : `${x.toFixed(1)}%`);
const gain = (a, b) => (a && b ? `${Math.round((1 - a.wape / b.wape) * 100)}%` : 'n/a');
const out = [];
out.push('| Room | Figure | Level | Usual night (now) | Covercast | Error cut |', '|---|---|---|---|---|---|');
const extra = [];
const picks = new Map();
for (const { name, s, evalDays } of sets) {
  // evalDays: the days the pick and the confirm take together; the report period follows them.
  const p = pickModels(s, { evalDays });
  picks.set(name, p);
  for (const m of ['covers', 'net']) {
    // With a pick: only the report period, and covers with the model that runs (sales always run on V1).
    const b = backtestDays(s.days, m, p.ready ? { from: p.reportFrom, model: m === 'covers' ? p.uses.day : 'v1' } : { evalDays });
    // Hours and services: the same model split by the weekday's shape, from the first day no pick read (the latest report period of the day, service and slot picks).
    const hoursFrom = p.ready ? [p.reportFrom, p.tasks.service?.reportFrom, p.tasks.slot?.reportFrom].filter((x) => typeof x === 'string').sort().at(-1) : null;
    const h = backtestHours(s.days, s.hours, m, p.ready ? { from: hoursFrom, model: m === 'covers' ? p.uses.day : 'v1' } : {});
    const label = m === 'covers' ? 'Covers' : 'Sales';
    const row = (lvl, cc, cur) => out.push(`| ${name} | ${label} | ${lvl} | ${pct(cur?.wape)} | ${pct(cc?.wape)} | ${gain(cc, cur)} |`);
    row('Day, 1 day ahead', b.horizons[1].covercast, b.horizons[1].current);
    row('Day, 7 days ahead', b.horizons[7].covercast, b.horizons[7].current);
    row('Week total', b.week.covercast, b.week.current);
    if (h) {
      row('Service (lunch/dinner)', h.shift.covercast, h.shift.current);
      row('Hour', h.hour.covercast, h.hour.current);
      for (const cut of [12, 15, 18]) row(`Rest of day, at ${cut > 12 ? cut - 12 : cut} ${cut >= 12 ? 'pm' : 'am'}`, h.intraday[cut].covercast, h.intraday[cut].current);
    }
    row('Holidays only (day ahead)', b.horizons[1].specialDays.covercast, b.horizons[1].specialDays.current);
    extra.push({ name, label, coverage: b.horizons[1].coverage, width: b.horizons[1].rangeWidth, methods: b.horizons[1].methods, from: b.from, through: b.through, model: b.model ?? 'v1', heldOut: !!b.heldOut });
  }
}
console.log(`Error is WAPE: total absolute miss ÷ total actual, over every day (or hour, or service) in the window. Lower is better.\n`);
console.log('Day and week rows are scored on the report period only (days that played no part in picking the model or confirming it). Service, hour and rest-of-day rows are the same model split by the weekday’s shape, on days outside the service and slot picks as well (fewer days, so they move more); the rest-of-day trust is tuned on the first half of the days with hours on file and scored only on later days.\n');
console.log(out.join('\n'));
console.log('\n| Room | Figure | Model scored | Days scored (report period) | 80% range held on | Range width (avg) |\n|---|---|---|---|---|---|');
for (const e of extra) console.log(`| ${e.name} | ${e.label} | ${e.model} | ${e.from} to ${e.through}${e.heldOut ? '' : ' (no pick made: whole window)'} | ${e.coverage == null ? 'n/a' : `${pct(e.coverage)} of days`} | ${e.width == null ? 'n/a' : `±${(e.width / 2).toFixed(1)}%`} |`);
console.log('\nEach method alone (day ahead, normal days, covers):\n');
console.log(`| Room | ${Object.values(METHODS).map((x) => x.label).join(' | ')} |\n|---|${Object.keys(METHODS).map(() => '---').join('|')}|`);
for (const e of extra.filter((x) => x.label === 'Covers')) console.log(`| ${e.name} | ${Object.keys(METHODS).map((k) => pct(e.methods[k]?.wape)).join(' | ')} |`);

// The Service page: Covercast against the page's old rules (mean of 4 same
// weekdays, raw pace, servers sized to the busiest of 4 weeks), per service, sample rooms.
console.log('\nService page, covers, sample rooms (old rules → Covercast):\n');
console.log('| Room | Service | Hour, day ahead | Rest of service (by cut) | Short hours | Idle server-hours |\n|---|---|---|---|---|---|');
for (const id of Object.keys(ds.rooms)) {
  const room = ds.rooms[id];
  const r = backtestShiftPulse(seriesFromSample(room), { rate: serverRate(room) });
  if (!r) continue;
  for (const sv of ['lunch', 'dinner']) {
    const live = Object.entries(r.liveScore[sv]).map(([c, x]) => `${c > 12 ? c - 12 : 12} pm ${pct(x.old?.wape)} → ${pct(x.covercast?.wape)}`).join(', ');
    const st = r.staffing[sv];
    console.log(`| ${room.profile?.short ?? id} | ${sv} | ${pct(r.plan[sv].old.wape)} → ${pct(r.plan[sv].covercast.wape)} | ${live} | ${st.old.shortHours} → ${st.covercast.shortHours} | ${st.old.spareServerHours} → ${st.covercast.spareServerHours} |`);
  }
}

// The model by task (lib/data/forecast/select.js): what each task uses and its error on the report
// period (the accuracy), then each candidate's error on the pick and confirm periods (how it was chosen).
console.log('\nModel by task ("use" = what runs; reported = its error on the report period, beside V1; candidates = error on the pick period / the confirm period, not accuracy):\n');
for (const { name } of sets) {
  const p = picks.get(name);
  if (!p.ready) continue;
  console.log(`**${name}** (picked ${p.from} up to ${p.splitAt}, confirmed up to ${p.reportFrom}, reported ${p.reportFrom} to ${p.through})\n`);
  console.log('| Task | Use | Reported (report period) | Candidates (pick / confirm) |\n|---|---|---|---|');
  for (const [k, t] of Object.entries(p.tasks)) {
    if (!t?.candidates) continue;
    const c = Object.entries(t.candidates).map(([key, x]) => `${key} ${pct(x.pick?.wape)} / ${pct(x.check?.wape)}`).join(', ');
    const r = t.report ? `${pct(t.report.use.wape)} (V1 ${pct(t.report.base?.wape)}, n ${t.report.n}, from ${t.reportFrom})` : 'n/a';
    console.log(`| ${k} (${t.unit}) | ${t.use}${t.use !== t.pick ? ` (picked ${t.pick}, didn't hold up)` : ''}${t.applied === false ? ' (scored only: the live forecast splits the day forecast)' : ''} | ${r} | ${c} |`);
  }
  const n = p.tasks.nights.v1;
  console.log(`\nNights (V1, day ahead, report period from ${p.tasks.nights.from}): busy ${pct(n.busy.wape)} (old ${pct(n.busy.oldWape)}, above range ${n.busy.aboveRange}%, n ${n.busy.n}) · special ${pct(n.special.wape)} (old ${pct(n.special.oldWape)}, n ${n.special.n}) · ordinary ${pct(n.ordinary.wape)} (old ${pct(n.ordinary.oldWape)}, n ${n.ordinary.n})\n`);
}

// Restaurants like yours (docs/NETWORK_LAYER.md): the network prior and ranking trained on the
// made-up network in tests/helpers/synthetic-network.js. There are no real restaurants in the
// network yet, so every figure below is Simulated and says nothing about any real restaurant.
{
  const { syntheticNetwork } = await import('../tests/helpers/synthetic-network.js');
  const { shareablePattern, regionOf } = await import('../lib/ai/patterns.js');
  const { PRIOR_TRAINER } = await import('../lib/data/forecast/network-prior.js');
  const { rankerTrainer } = await import('../lib/ai/network-ranker.js');
  const { trainStep } = await import('../lib/ai/train/promote.js');
  console.log('\n## Restaurants like yours (Simulated)\n');
  console.log('Made-up restaurants only. Not a real result, never shown as one.\n');
  console.log('| Network | Model | Metric | Candidate | Baseline | Held out | Decision | Reason |\n|---|---|---|---|---|---|---|---|');
  for (const [label, opts] of [['Shaped by kind of place', { seed: 7, restaurants: 60, groups: 15, signal: 'cohort' }], ['Noise only', { seed: 7, restaurants: 60, groups: 15, signal: 'none' }]]) {
    const net = syntheticNetwork(opts);
    for (const trainer of [PRIOR_TRAINER, rankerTrainer({ regionOf })]) {
      const { record: r } = trainStep(trainer, net, null, { now: new Date('2026-12-01T12:00:00Z'), validate: shareablePattern });
      const v = (x) => (x == null ? 'n/a' : x.toFixed(3));
      console.log(`| ${label} | ${trainer.id} | ${r.metric} | ${v(r.value)} | ${r.baseline.name} ${v(r.baseline.value)} | ${r.heldOut.restaurants} restaurants, ${r.heldOut.groups} groups | ${r.decision} | ${r.reason} |`);
    }
  }
}
