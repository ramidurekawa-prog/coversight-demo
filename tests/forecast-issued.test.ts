// Release record B8.1 (5), finding F19: what Covercast issued is kept (one row a room, a forecast day and an issue
// day, written only by the nightly pass), and scored once the day is in the room's data. The live record comes from
// those scored rows alone and is Observed; the backtest beside it is unchanged.
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { score } from '../lib/data/forecast/engine.js';
import { ISSUED, inputsPrint, issuedRecord, issuesOf, scoreIssue } from '../lib/data/forecast/issued.js';
import { addDays } from '../lib/data/forecast/calendar.js';
import type { Db } from '../server/db/client';
import { freshDb } from './helpers/db';

/** Rows of a raw query, on PGlite ({ rows }) and on postgres-js (the list itself). */
const rowsOf = <T,>(r: unknown): T[] => ((r as { rows?: T[] }).rows ?? (r as T[]));

describe('the table of issued forecasts', () => {
  let db: Db;
  beforeAll(async () => { db = await freshDb(); });

  it('is there after the migrations, with the columns an issue and its score need', async () => {
    const cols = await db.execute(sql`select column_name, is_nullable from information_schema.columns where table_name = 'forecast_issues'`);
    const by = Object.fromEntries(rowsOf<{ column_name: string; is_nullable: string }>(cols).map((c) => [c.column_name, c.is_nullable]));
    for (const c of ['org_id', 'room_id', 'target_day', 'issue_day', 'issued_at', 'data_through', 'horizon', 'source', 'engine', 'model', 'special', 'inputs_hash']) expect(by[c], c).toBe('NO');
    for (const c of ['covers', 'covers_low', 'covers_high', 'net', 'net_low', 'net_high', 'actual_covers', 'actual_net', 'covers_error', 'net_error', 'covers_inside', 'net_inside', 'scored_at']) expect(by[c], c).toBe('YES');
  });

  it('holds one row for a room, a forecast day and an issue day', async () => {
    const { id } = rowsOf<{ id: string }>(await db.execute(sql`insert into orgs (name, sample) values ('Harbor', false) returning id`))[0]!;
    const row = sql`insert into forecast_issues (org_id, room_id, target_day, issue_day, data_through, horizon, source, engine, model, inputs_hash) values (${id}, 'grill', '2026-11-18', '2026-11-18', '2026-11-17', 1, 'toast', 'covercast-1', 'v1', 'h')`;
    await db.execute(row);
    await expect(db.execute(row)).rejects.toThrow();
    // The same day issued the next morning is another row: each night's forecast is kept as it was made.
    await db.execute(sql`insert into forecast_issues (org_id, room_id, target_day, issue_day, data_through, horizon, source, engine, model, inputs_hash) values (${id}, 'grill', '2026-11-19', '2026-11-18', '2026-11-17', 2, 'toast', 'covercast-1', 'v1', 'h')`);
    // The rows go with the group.
    await db.execute(sql`delete from orgs where id = ${id}`);
    expect(rowsOf(await db.execute(sql`select 1 from forecast_issues`))).toHaveLength(0);
  });
});

describe('an issue, its score and the live record (pure)', () => {
  const day = (iso: string, horizon: number, value: number, extra: object = {}) => ({ iso, horizon, value, low: value * 0.8, high: value * 1.2, calibrated: true, adjustments: [], ...extra });
  const cast = {
    ready: true, version: 'covercast-1',
    covers: { ready: true, model: 'v2', through: '2026-11-17', days: [day('2026-11-18', 1, 100), day('2026-11-19', 2, 0, { adjustments: [{ kind: 'closed' }] }), day('2026-11-20', 3, 140, { calibrated: false, adjustments: [{ kind: 'event' }] })] },
    sales: { ready: true, model: 'v1', through: '2026-11-17', days: [day('2026-11-18', 1, 5000), day('2026-11-19', 2, 0, { adjustments: [{ kind: 'closed' }] }), day('2026-11-20', 3, 7000)] },
  };

  it('takes one issue a forecast day from the forecast as made, and none for a day entered as closed', () => {
    const rows = issuesOf(cast);
    expect(rows.map((r: { targetDay: string }) => r.targetDay)).toEqual(['2026-11-18', '2026-11-20']);
    expect(rows[0]).toEqual({ targetDay: '2026-11-18', dataThrough: '2026-11-17', horizon: 1, engine: 'covercast-1', model: 'v2', special: false, covers: 100, coversLow: 80, coversHigh: 120, coversCalibrated: true, net: 5000, netLow: 4000, netHigh: 6000, netCalibrated: true });
    expect(rows[1]).toMatchObject({ horizon: 3, special: true, coversCalibrated: false, netCalibrated: true });
    expect(issuesOf({ ready: false })).toEqual([]);
    expect(issuesOf(null)).toEqual([]);
  });

  it('fingerprints everything the forecast read: a changed day, signal or model is a different print', () => {
    const series = { days: [{ iso: '2026-11-17', covers: 90, net: 4000 }], hours: [] };
    const base = { series, signals: { events: [] }, model: 'v1', days: 14 };
    const p = inputsPrint(base);
    expect(inputsPrint({ ...base })).toBe(p);
    expect(inputsPrint({ ...base, series: { days: [{ iso: '2026-11-17', covers: 91, net: 4000 }], hours: [] } })).not.toBe(p);
    expect(inputsPrint({ ...base, signals: { events: [{ date: '2026-11-20', name: 'Street fair' }] } })).not.toBe(p);
    expect(inputsPrint({ ...base, model: 'v2' })).not.toBe(p);
    // A print, never the inputs: a typed event name is not readable from it.
    expect(inputsPrint({ ...base, signals: { events: [{ date: '2026-11-20', name: 'Street fair' }] } })).not.toMatch(/street|fair/i);
  });

  it('scores an issue against the day: forecast less actual, and whether the actual fell inside the range', () => {
    const [row] = issuesOf(cast);
    expect(scoreIssue(row, { covers: 110, net: 6100 })).toEqual({ actualCovers: 110, actualNet: 6100, coversError: -10, netError: -1100, coversInside: true, netInside: false });
    // A figure the day does not have is unknown, never zero; a day with neither is not scored.
    expect(scoreIssue(row, { covers: null, net: 5000 })).toEqual({ actualCovers: null, actualNet: 5000, coversError: null, netError: 0, coversInside: null, netInside: true });
    expect(scoreIssue(row, { covers: null, net: null })).toBeNull();
    expect(scoreIssue(row, undefined)).toBeNull();
  });

  const scored = (n: number, horizon: number, miss = 10) => Array.from({ length: n }, (_, i) => {
    const targetDay = addDays('2026-09-01', i);
    const row = { targetDay, horizon, special: false, covers: 100, coversLow: 85, coversHigh: 115, coversCalibrated: true, net: 5000, netLow: 4500, netHigh: 5500, netCalibrated: true };
    return { ...row, scoredAt: 'x', ...scoreIssue(row, { covers: 100 + (i % 2 ? miss : -miss) * (i % 5 === 0 ? 2 : 1), net: 5000 + (i % 2 ? 300 : -700) })! };
  });

  it('says how many days are scored, and no figure, below the floor', () => {
    const rows = [...scored(ISSUED.floor - 1, 1), { targetDay: '2026-12-20', horizon: 1, covers: 100, scoredAt: null }, { targetDay: '2026-10-30', horizon: 1, covers: 100, scoredAt: null }];
    const r = issuedRecord(rows, { today: '2026-12-01' });
    expect(r).toMatchObject({ status: 'collecting', claim: null, floor: ISSUED.floor, counts: { issued: ISSUED.floor + 1, scored: ISSUED.floor - 1, waiting: 1, ahead: 1 } });
    expect(r.horizons[1].covers).toEqual({ n: ISSUED.floor - 1, need: ISSUED.floor, enough: false });
    expect(JSON.stringify(r)).not.toMatch(/wape|mape|coverage/);
    expect(issuedRecord([], { today: '2026-12-01' })).toMatchObject({ status: 'none', claim: null, counts: { issued: 0, scored: 0 } });
  });

  it('at the floor, the figures are the engine’s own score of the scored issues, labelled Observed', () => {
    const rows = [...scored(ISSUED.floor, 1), ...scored(3, 7)];
    const r = issuedRecord(rows, { today: '2026-12-01' });
    expect(r).toMatchObject({ status: 'ready', claim: 'Observed', from: '2026-09-01', through: addDays('2026-09-01', ISSUED.floor - 1) });
    const h1 = rows.filter((x) => x.horizon === 1);
    const want = score(h1.map((x) => ({ actual: x.actualCovers, f: x.covers })), (x: { f: number }) => x.f)!;
    expect(r.horizons[1].covers).toMatchObject({ enough: true, n: ISSUED.floor, wape: want.wape, mape: want.mape, bias: want.bias });
    const inside = h1.filter((x) => x.coversInside).length;
    expect(r.horizons[1].covers.coverage).toBe(Math.round((inside / h1.length) * 1000) / 10);
    expect(inside).toBeLessThan(h1.length); // the fixture misses the range on some days, so this is not a constant
    // Seven days ahead has three scored days: counted, no figure.
    expect(r.horizons[7].covers).toEqual({ n: 3, need: ISSUED.floor, enough: false });
  });

  it('leaves a day with nobody in (actual 0) and a special day out of what it cannot fairly score', () => {
    const base = scored(ISSUED.floor, 1);
    const zero = { ...base[0]!, targetDay: '2026-11-01', ...scoreIssue(base[0]!, { covers: 0, net: 0 })! };
    const special = { ...base[1]!, targetDay: '2026-11-02', special: true, coversInside: false };
    const r = issuedRecord([...base, zero, special], { today: '2026-12-01' });
    expect(r.counts.scored).toBe(ISSUED.floor + 2);
    // The empty day cannot be a share of nothing; the special day counts in the error and not in the range's hit rate.
    expect(r.horizons[1].covers.n).toBe(ISSUED.floor + 1);
    expect(r.horizons[1].covers.rangeN).toBe(ISSUED.floor);
    expect(Number.isFinite(r.horizons[1].covers.mape)).toBe(true);
  });
});
