import { describe, expect, it } from 'vitest';
import { applyInputs } from '../lib/data/apply.js';
import { SEED } from '../lib/data/seed.js';
import { addDays, wdOf } from '../lib/data/forecast/calendar.js';
import { backtestDays, forecast } from '../lib/data/forecast/engine.js';
import { covercastRoom, holdTune, serverRate } from '../lib/data/forecast/index.js';
import { seriesFromSample } from '../lib/data/forecast/series.js';
import { TUNE_MIN_DAYS, applyTune, covercastTune, dayAheadRows, driftBefore, tuneIsIdentity, tuneSeries, tunedCall } from '../lib/data/forecast/tune.js';
import { driftCorrection, nightlyCalls, scorecard } from '../lib/data/forecast/scorecard.js';
import { CAL_TARGET } from '../lib/data/forecast/calibration.js';
import { numbersOk } from '../lib/ai/sous.js';
import { realisticNetwork } from './helpers/realistic-network.js';

const ds = applyInputs(SEED, {});
const ROOMS = Object.keys(ds.rooms);
const sum = (a) => a.reduce((s, x) => s + x, 0);
const costs = { shortHour: 60, idleHour: 20 };

describe('covercastTune on the sample rooms', () => {
  it.each(ROOMS)('%s: changes nothing (no drift, no widening, no shift), so the forecast is the very same object', (id) => {
    const room = ds.rooms[id];
    const s = seriesFromSample(room);
    const t = covercastTune(s, { rate: serverRate(room), costs });
    expect(t.drift).toEqual({});
    expect(t.widen).toBe(1);
    expect(t.regime.shifted).toBe(false);
    expect(t.relearning).toBe(false);
    expect(tuneIsIdentity(t)).toBe(true);
    expect(tuneSeries(s, t)).toBe(s);
    const today = addDays(s.days.at(-1).iso, 1);
    const covers = forecast(s, 'covers', { today, days: 14, rate: serverRate(room) });
    expect(applyTune(covers, t)).toBe(covers);
    // The scorecard is there all the same, and every fact is spoken and backed.
    expect(t.card.n).toBeGreaterThan(100);
    expect(t.range.state).toBe('ok');
    expect(t.miss.claim).toBe('Simulated');
    for (const f of t.facts) {
      expect(f.say).toBeTruthy();
      expect(f.todo).toBeTruthy();
      expect(['Simulated', 'Observed']).toContain(f.claim);
      expect(numbersOk(f.say, f.text)).toBe(true);
      expect(`${f.say} ${f.text}`).not.toMatch(/sav(e|ing)/i);
    }
  });

  it('scores the same day-before calls as the accuracy report', () => {
    const s = seriesFromSample(ds.rooms[ROOMS[0]]);
    const rows = dayAheadRows(s);
    const acc = backtestDays(s.days, 'covers');
    expect(rows.length).toBe(acc.horizons[1].covercast.n);
    const plain = rows.filter((r) => !r.special && r.calibrated && r.actual != null);
    const inside = plain.filter((r) => r.actual >= r.final * r.q[0] && r.actual <= r.final * r.q[1]).length;
    expect(Math.round((inside / plain.length) * 1000) / 10).toBe(acc.horizons[1].coverage);
  });
});

/** Rows where weekends are called 12% low for ten weeks, and a series to go with them. */
function drifted() {
  const from = '2026-06-22', rows = [], days = [];
  for (let i = 0; i < 70; i++) {
    const iso = addDays(from, i);
    const wk = [5, 6, 0].includes(wdOf(iso));
    const usual = wk ? 180 : 100;
    const actual = Math.round(usual * (1 + 0.04 * Math.sin(i * 1.7)));
    rows.push({ t: i, iso, h: 1, final: usual * (wk ? 0.88 : 1), actual, special: iso === '2026-07-04', censored: false, q: [0.97, 1.03], calibrated: true });
    days.push({ iso, covers: actual, net: actual * 40, source: 'pos' });
  }
  return { rows, series: { days, hours: [], quarters: [], items: [], itemWeeks: [], source: 'pos' } };
}

describe('applyTune', () => {
  const { rows, series } = drifted();
  const t = covercastTune(series, { rows, rate: 10, costs, asOf: '2026-08-31' });

  it('acts once the gates are met: weekend drift, and a range too narrow is widened', () => {
    expect(Object.keys(t.drift)).toEqual(['weekend:day']);
    expect(t.range.state).toBe('too_narrow');
    expect(t.widen).toBeGreaterThan(1);
    expect(tuneIsIdentity(t)).toBe(false);
    expect(t.facts.map((f) => f.id)).toEqual(['forecast:scorecard', 'forecast:miss-cost', 'forecast:calibration']);
    for (const f of t.facts) expect(numbersOk(f.say, f.text)).toBe(true);
  });

  it('scales weekend days and widens every range, and weeks still add up', () => {
    const day = (iso, value) => ({ iso, value, low: Math.round(value * 0.9), high: Math.round(value * 1.1), hours: [{ hour: 12, value: value * 0.3, low: 0, high: 0 }, { hour: 19, value: value * 0.7, low: 0, high: 0 }], shifts: { lunch: { value: value * 0.3, low: value * 0.27, high: value * 0.33 }, dinner: { value: value * 0.7, low: value * 0.63, high: value * 0.77 } } });
    const days = [0, 1, 2, 3, 4, 5, 6].map((k) => { const iso = addDays('2026-08-31', k); return day(iso, [5, 6, 0].includes(wdOf(iso)) ? 180 : 100); });
    const covers = { ready: true, days, weeks: [{ start: '2026-08-31', value: sum(days.map((d) => d.value)), low: 0, high: 0 }] };
    const out = applyTune(covers, t);
    expect(out).not.toBe(covers);
    const mult = t.drift['weekend:day'].mult;
    const fri = out.days.find((d) => d.iso === '2026-09-04');
    const mon = out.days.find((d) => d.iso === '2026-08-31');
    expect(fri.value).toBe(Math.round(180 * mult));
    expect(mon.value).toBe(100);
    expect(mon.low).toBeLessThan(90);
    expect(mon.high).toBeGreaterThan(110);
    expect(fri.hours.find((h) => h.hour === 19).servers).toBe(Math.ceil(fri.hours.find((h) => h.hour === 19).value / 10));
    expect(out.weeks[0].value).toBe(sum(out.days.map((d) => d.value)));
    expect(covers.days[4].value).toBe(180); // the original is untouched
  });

  it('moves only one service when only that service drifted, and the day still adds up', () => {
    const one = { drift: { 'weeknight:dinner': { mult: 1.1, n: 30, t: 3 } }, widen: 1, rate: 10 };
    const d = { iso: '2026-08-31', value: 100, low: 90, high: 110, hours: [{ hour: 12, value: 30, low: 27, high: 33 }, { hour: 19, value: 70, low: 63, high: 77 }], shifts: { lunch: { value: 30, low: 27, high: 33 }, dinner: { value: 70, low: 63, high: 77 } } };
    const out = applyTune({ ready: true, days: [d], weeks: [] }, one).days[0];
    expect(out.shifts.lunch.value).toBe(30);
    expect(out.shifts.dinner.value).toBe(77);
    expect(out.value).toBe(out.shifts.lunch.value + out.shifts.dinner.value);
    expect(out.hours.find((h) => h.hour === 12).value).toBe(30);
  });

  it('notices a change of level, and relearns only when that would have forecast the weeks since better', () => {
    expect(TUNE_MIN_DAYS).toBe(42);
    const base = { days: [], hours: [], quarters: [], items: [], itemWeeks: [], source: 'pos' };
    const from = '2026-03-02';
    for (let i = 0; i < 7 * 30; i++) {
      const iso = addDays(from, i);
      base.days.push({ iso, covers: Math.round((i >= 7 * 22 ? 130 : 100) * (1 + 0.05 * Math.sin(i * 2.3))), net: 1, source: 'pos' });
    }
    const tt = covercastTune(base, { rows: [] });
    expect(tt.regime.shifted).toBe(true);
    // A clean step: the engine's own recent weighting already follows it, so dropping the old weeks does not help, and is not done.
    expect(tt.relearnCheck.n).toBeGreaterThanOrEqual(14);
    expect(tt.relearnCheck.cut).toBeGreaterThan(tt.relearnCheck.full);
    expect(tt.relearning).toBe(false);
    expect(tuneSeries(base, tt)).toBe(base);
    expect(tt.facts.find((f) => f.id === 'forecast:regime').say).toMatch(/did not forecast better, so I still use all your history/);
    // When it does hold, the series is cut to the weeks since plus the lead-in.
    const cut = tuneSeries(base, { ...tt, relearning: true });
    expect(cut).not.toBe(base);
    expect(cut.days[0].iso).toBe(addDays(tt.regime.since, -28));
  });
});

describe('covercastRoom keeps every product on the same weeks, and holds V1 corrections off another model', () => {
  /** Thirty weeks whose level and weekday shape change in week 23: relearning holds here. */
  function changed() {
    const base = { days: [], hours: [], quarters: [], items: [], itemWeeks: [], source: 'pos' };
    const A = [100, 140, 80, 80, 90, 100, 100], B = [130, 90, 120, 120, 150, 200, 210];
    for (let i = 0; i < 7 * 30; i++) {
      const iso = addDays('2026-03-02', i);
      const c = Math.round((i >= 7 * 22 ? B : A)[wdOf(iso)] * (1 + 0.05 * Math.sin(i * 2.3)));
      base.days.push({ iso, covers: c, net: c * 40, source: 'pos' });
    }
    return base;
  }

  it('after a change of level, sales learn from the same weeks as covers', () => {
    const s = changed();
    const f = covercastRoom({}, { series: s, accuracy: false });
    expect(f.tune.relearning).toBe(true);
    const cut = tuneSeries(s, f.tune);
    expect(cut).not.toBe(s);
    const opt = { today: f.today, days: 14, signals: {} };
    expect(f.sales.days.map((d) => d.value)).toEqual(forecast(cut, 'net', opt).days.map((d) => d.value));
    expect(f.sales.days.map((d) => d.value)).not.toEqual(forecast(s, 'net', opt).days.map((d) => d.value));
  });

  it('holds the drift and the range widening off a model other than V1, and logs the call actually served', () => {
    const { rows, series } = drifted();
    const t = covercastTune(series, { rows, rate: 10, costs, asOf: '2026-08-31' });
    const tuned = { ...t, night: { iso: '2026-08-30', live: 100, candidate: 112, actual: 110 }, golden: { pick: [], scored: { live: { n: 5, wape: 0.1 }, candidate: { n: 5, wape: 0.05 } } } };
    expect(holdTune(tuned, 'v1')).toBe(tuned);
    const held = holdTune(tuned, 'v2');
    expect(held.drift).toEqual({});
    expect(held.widen).toBe(1);
    expect(held.driftHeld).toBeTruthy();
    expect(held.widenHeld).toBeTruthy();
    expect(tuneIsIdentity(held)).toBe(true);
    expect(held.night.candidate).toBe(held.night.live);
    expect(held.golden.scored.candidate).toEqual(held.golden.scored.live);
    const cal = held.facts.find((f) => f.id === 'forecast:calibration');
    expect(cal?.say ?? '').not.toMatch(/I widened it/);
    expect(held.facts.find((f) => f.id === 'forecast:scorecard').say).not.toMatch(/so I moved those calls/);
  });
});

describe('the self-check scores a night only against what was known the day before', () => {
  const { rows } = drifted();
  it('fits the drift on the nights before it, so the night\'s own actual cannot move it', () => {
    const last = rows.at(-1).iso;
    const a = driftBefore(rows, last);
    const wild = rows.map((r) => (r.iso === last ? { ...r, actual: r.actual * 3 } : r));
    expect(driftBefore(wild, last)).toEqual(a);
    // Fitting on every night (the old way) does move it.
    const all = (rs) => { const n = nightlyCalls(rs); return driftCorrection(scorecard(n), n); };
    expect(all(wild)).not.toEqual(all(rows));
    // Early on there is nothing to fit yet.
    expect(driftBefore(rows, rows[5].iso)).toEqual({});
  });

  it('applies a service drift to that service\'s part of the call, as applyTune does', () => {
    const row = rows.find((r) => r.iso === '2026-08-24');
    const services = [];
    for (const r of rows) services.push({ iso: r.iso, service: 'lunch', covers: Math.round(r.actual * 0.3) }, { iso: r.iso, service: 'dinner', covers: Math.round(r.actual * 0.7) });
    const out = tunedCall(row, { 'weeknight:dinner': { mult: 1.1 } }, { services });
    expect(out).toBeGreaterThan(row.final);
    expect(out).toBeLessThan(row.final * 1.1);
    expect(tunedCall(row, { 'weeknight:day': { mult: 1.1 } })).toBeCloseTo(row.final * 1.1, 10);
    expect(tunedCall(row, {})).toBe(row.final);
  });
});

describe('on the Simulated network (tests/helpers/realistic-network.js, never real)', () => {
  it('the tuned forecast is no worse over the next four weeks, and its range holds at least as often', () => {
    const tot = { base: { e: 0, a: 0, in: 0, n: 0 }, tuned: { e: 0, a: 0, in: 0, n: 0 } };
    let acted = 0;
    for (const seed of [1, 2]) {
      for (const r of realisticNetwork({ seed, restaurants: 30, groups: 10, parts: { records: false } }).restaurants) {
        const hist = { ...r.series, days: r.series.days.filter((d) => d.iso <= r.asOf), hours: (r.series.hours || []).filter((h) => h.iso <= r.asOf) };
        const truth = new Map(r.series.days.filter((d) => d.iso > r.asOf).map((d) => [d.iso, d.covers]));
        if (hist.days.length < 120 || !truth.size) continue;
        const t = covercastTune(hist, {});
        const today = addDays(r.asOf, 1);
        const base = forecast(hist, 'covers', { today, days: 28 });
        const ts = tuneSeries(hist, t);
        const tuned = applyTune(ts === hist ? base : forecast(ts, 'covers', { today, days: 28 }), t);
        if (tuned !== base) acted++;
        for (const [fc, o] of [[base, tot.base], [tuned, tot.tuned]]) {
          for (const d of fc.days || []) {
            const a = truth.get(d.iso);
            if (!(a > 0)) continue;
            o.e += Math.abs(a - d.value); o.a += a; o.n++; if (a >= d.low && a <= d.high) o.in++;
          }
        }
      }
    }
    expect(acted).toBeGreaterThan(0);
    expect(tot.tuned.e / tot.tuned.a).toBeLessThanOrEqual(tot.base.e / tot.base.a);
    // Since the base range was widened to hold 80% on real sales (2026-12-10), the
    // base can already meet the target; the tune must then keep it there.
    expect(tot.tuned.in / tot.tuned.n).toBeGreaterThanOrEqual(Math.min(tot.base.in / tot.base.n, CAL_TARGET));
  }, 120000);
});
