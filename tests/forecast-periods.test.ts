// B8.1 (F19): the days a model is PICKED on, the days it is CONFIRMED on and the days any accuracy
// shown to a person is REPORTED on are three separate periods. Nothing in the report period may
// move the pick or whether it is used, and no reported figure may come from before it.
import { describe, expect, it } from 'vitest';
import { applyInputs } from '../lib/data/apply.js';
import { backtestDays, backtestHours } from '../lib/data/forecast/engine.js';
import { covercastRoom, seriesFromSample } from '../lib/data/forecast/index.js';
import { choose, pickModels } from '../lib/data/forecast/select.js';
import { SEED } from '../lib/data/seed.js';

const ds = applyInputs(SEED as never, {} as never) as any;
const series = () => seriesFromSample(ds.rooms.berkeley)! as any;
/** What the choice is made of: the pick, what runs, and every candidate's pick and confirm errors. */
const chosen = (p: any) => Object.fromEntries(Object.entries(p.tasks).filter(([, t]: any) => t?.candidates).map(([k, t]: any) => [k, { pick: t.pick, use: t.use, check: t.check, candidates: t.candidates }]));

describe('Covercast keeps picking, confirming and reporting apart', () => {
  const s = series();
  const p = pickModels(s) as any;

  it('names three periods in date order that do not overlap', () => {
    expect(p.ready).toBe(true);
    expect(typeof p.reportFrom).toBe('string');
    expect(p.from < p.splitAt).toBe(true);
    expect(p.splitAt < p.reportFrom).toBe(true);
    expect(p.reportFrom <= p.through).toBe(true);
  });

  /** The same room with every day from `iso` on half as busy again: days, hours, quarters and item counts. */
  const busierFrom = (iso: string) => {
    const bump = (rows: any[] | undefined, key: 'covers' | 'qty') => (rows ?? []).map((r: any) => ((r.iso ?? r.week) >= iso ? { ...r, [key]: Math.round(r[key] * 1.5) } : r));
    return { ...s, days: bump(s.days, 'covers'), hours: bump(s.hours, 'covers'), quarters: bump(s.quarters, 'covers'), itemWeeks: bump(s.itemWeeks, 'qty'), items: bump(s.items, 'qty') };
  };

  it('no day in the report period moves the day pick, what runs, or a pick or confirm error', () => {
    // The day model is the one the forecast runs and the one whose accuracy is shown.
    const q = pickModels(busierFrom(p.reportFrom)) as any;
    expect(q.reportFrom).toBe(p.reportFrom);
    expect(chosen(q).day).toEqual(chosen(p).day);
    // …and the report period itself did change, so the test is reading it.
    expect(q.tasks.day.report.use.wape).not.toBe(p.tasks.day.report.use.wape);
  }, 120_000);

  it('a task scored on fewer days keeps its own report period apart, never earlier than the room’s', () => {
    const own = ['day', 'service', 'slot', 'prep'].map((k) => p.tasks[k].reportFrom as string);
    for (const iso of own) expect(iso >= p.reportFrom).toBe(true);
    expect(p.tasks.day.reportFrom >= p.reportFrom).toBe(true);
    const latest = [...own].sort().at(-1)!;
    const q = pickModels(busierFrom(latest)) as any;
    expect(chosen(q)).toEqual(chosen(p));
  }, 120_000);

  it('choose() reads the report rows only for the report', () => {
    const rows = (third: (t: number) => Record<string, number>) => Array.from({ length: 300 }, (_, t) => ({ t, half: t < 100 ? 0 : t < 200 ? 1 : 2, quarter: t < 50 ? 0 : t < 100 ? 1 : t < 200 ? 2 : 3, actual: 100, ...(t < 200 ? { v1: 110, b: 103 } : third(t)) }));
    const a = choose(rows(() => ({ v1: 110, b: 103 })), ['v1', 'b']) as any;
    const b = choose(rows(() => ({ v1: 101, b: 140 })), ['v1', 'b']) as any;
    for (const k of ['pick', 'use', 'check', 'candidates']) expect(b[k]).toEqual(a[k]);
    expect(a.use).toBe('b');
    // What runs is reported on the last period alone, beside the base, however it did there.
    expect(a.report).toMatchObject({ n: 100, use: { wape: 3 }, base: { wape: 10 } });
    expect(b.report).toMatchObject({ n: 100, use: { wape: 40 }, base: { wape: 1 } });
  });

  it('each task reports what runs on days from the report period on, and nights are scored there only', () => {
    for (const k of ['day', 'service', 'slot', 'prep']) {
      const t = p.tasks[k];
      expect(t.report.n).toBeGreaterThan(0);
      expect(t.report.use.wape).toBeGreaterThan(0);
    }
    const days = s.days.filter((d: any) => d.iso >= p.reportFrom).length;
    expect(p.tasks.nights.from).toBe(p.reportFrom);
    const n = p.tasks.nights.v1;
    expect(n.busy.n + n.special.n + n.ordinary.n + n.censored).toBeLessThanOrEqual(days);
  });

  it('the accuracy returned with a pick is scored on the report period only, for the model that runs', () => {
    const r = covercastRoom(ds.rooms.berkeley, { models: true }) as any;
    const d = r.accuracy.covers.days;
    expect(r.models.reportFrom).toBe(p.reportFrom);
    expect(d.from).toBe(p.reportFrom);
    expect(d.heldOut).toBe(true);
    expect(d.model).toBe(r.models.uses.day);
    expect(r.covers.model).toBe(d.model);
    expect(d.horizons[1].covercast.n).toBeLessThanOrEqual(d.days);
    expect(r.accuracy.net.days.from).toBe(p.reportFrom);
    // With no pick made (the browser's sample path) the day figures are still V1 on the report period, so a page
    // shows one held-out figure signed in or not (Ramidu's call, 2026-12-08: the last 91 days held out, everywhere).
    const plain = covercastRoom(ds.rooms.berkeley, {}) as any;
    expect(plain.accuracy.covers.days).toMatchObject({ from: p.reportFrom, heldOut: true, model: 'v1' });
    expect(plain.accuracy.covers.days.days).toBe(d.days);
    expect(plain.accuracy.covers.days.days).toBeLessThan(182);
  }, 120_000);

  // B8.1 open point (2): the hour, service and rest-of-day accuracy was V1 on every day with hours on file, whatever
  // day model runs, and on days the service and slot picks were made and confirmed on.
  it('the hour and service accuracy returned with a pick is scored on days no pick read, for the model that runs', () => {
    const r = covercastRoom(ds.rooms.berkeley, { models: true }) as any;
    const plain = covercastRoom(ds.rooms.berkeley, {}) as any;
    // Outside the day pick and outside the service and slot picks: the latest of their report periods.
    const from = [r.models.reportFrom, r.models.tasks.service.reportFrom, r.models.tasks.slot.reportFrom].sort().at(-1)!;
    expect(from > r.models.reportFrom).toBe(true);
    for (const m of ['covers', 'net'] as const) {
      const h = r.accuracy[m].hours, was = plain.accuracy[m].hours;
      expect(h).toMatchObject({ from, heldOut: true, model: m === 'covers' ? r.models.uses.day : 'v1' });
      const days = new Set(s.hours.filter((x: any) => x.iso >= from).map((x: any) => x.iso)).size;
      expect(h.days).toBeGreaterThan(0);
      expect(h.days).toBeLessThanOrEqual(days);
      expect(h.days).toBeLessThan(was.days);
      expect(h.hour.covercast.n).toBeLessThan(was.hour.covercast.n);
      expect(h.shift.covercast.n).toBeLessThanOrEqual(2 * days);
      for (const cut of Object.keys(was.intraday)) {
        // What the live re-forecast runs on (the pace trust and its range) is not touched by this: only what is scored.
        expect([h.intraday[cut].kappa, h.intraday[cut].q]).toEqual([was.intraday[cut].kappa, was.intraday[cut].q]);
        expect(h.intraday[cut].covercast.n).toBeLessThanOrEqual(days);
      }
    }
    // With no pick made, nothing was chosen on these days: every day with hours on file, as before.
    expect(plain.accuracy.covers.hours.heldOut).toBeUndefined();
    expect(plain.accuracy.covers.hours).toEqual(backtestHours(s.days, s.hours, 'covers'));
  }, 120_000);

  it('backtestHours scores the day model that runs, split by the weekday’s shape, from a given day on', () => {
    const from = p.tasks.service.reportFrom as string;
    const full = backtestHours(s.days, s.hours, 'covers') as any;
    const v1 = backtestHours(s.days, s.hours, 'covers', { from, model: 'v1' }) as any;
    const v2 = backtestHours(s.days, s.hours, 'covers', { from, model: 'v2' }) as any;
    const usual = backtestHours(s.days, s.hours, 'covers', { from, model: 'current' }) as any;
    expect(v1).toMatchObject({ from, heldOut: true, model: 'v1' });
    expect([v2.model, usual.model]).toEqual(['v2', 'current']);
    // The same days and the same reference for every model; only Covercast's side differs.
    for (const x of [v2, usual]) {
      expect(x.days).toBe(v1.days);
      expect(x.shift.current).toEqual(v1.shift.current);
      expect(x.hour.current).toEqual(v1.hour.current);
      expect(x.shift.covercast.wape).not.toBe(v1.shift.covercast.wape);
    }
    expect(v1.days).toBeLessThan(full.days);
    // V1 on every day is V1's backtest as it was: the model and the day are what narrow it.
    expect(backtestHours(s.days, s.hours, 'covers', { model: 'v1' }) as any).toMatchObject({ days: full.days, hour: full.hour, shift: full.shift, byShift: full.byShift, intraday: full.intraday, heldOut: false });
  }, 120_000);

  it('backtestDays scores one method alone from a given day on', () => {
    const b = backtestDays(s.days, 'covers', { from: p.reportFrom, model: 'current' }) as any;
    expect(b).toMatchObject({ from: p.reportFrom, model: 'current', heldOut: true });
    // The usual-night method alone is the usual-night reference, on the same normal days.
    expect(b.horizons[1].normalDays.covercast).toEqual(b.horizons[1].normalDays.current);
    expect(b.horizons[1].coverage).toBeNull();
    // V1 from that day on is V1's full backtest restricted to those days, not a different forecast.
    const v1 = backtestDays(s.days, 'covers', { from: p.reportFrom }) as any, full = backtestDays(s.days, 'covers') as any;
    expect(v1.days).toBeLessThan(full.days);
    expect(v1.model).toBe('v1');
  });
});
