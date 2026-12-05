// B8.1 (F19): the days a model is PICKED on, the days it is CONFIRMED on and the days any accuracy
// shown to a person is REPORTED on are three separate periods. Nothing in the report period may
// move the pick or whether it is used, and no reported figure may come from before it.
import { describe, expect, it } from 'vitest';
import { applyInputs } from '../lib/data/apply.js';
import { backtestDays } from '../lib/data/forecast/engine.js';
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
    // With no pick made, nothing was chosen on these days: the whole window, as before.
    const plain = covercastRoom(ds.rooms.berkeley, {}) as any;
    expect(plain.accuracy.covers.days.heldOut).toBeUndefined();
    expect(plain.accuracy.covers.days.days).toBe(182);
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
