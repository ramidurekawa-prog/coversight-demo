// Release record B8.1 (5), finding F19: what Covercast issued is kept (one row a room, a forecast day and an issue
// day, written only by the nightly pass), and scored once the day is in the room's data. The live record comes from
// those scored rows alone and is Observed; the backtest beside it is unchanged.
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { score } from '../lib/data/forecast/engine.js';
import { dayStartsAt, ISSUED, inputsPrint, issuableToday, issuedRecord, issuesOf, scoreIssue } from '../lib/data/forecast/issued.js';
import { addDays } from '../lib/data/forecast/calendar.js';
import { seriesFromOrders } from '../lib/data/forecast/series.js';
import { mapToastDay } from '../lib/data/toast-api.js';
import type { Db } from '../server/db/client';
import { forecastIssues, jobRuns, posDays, users } from '../server/db/schema';
import { loadForecast } from '../server/forecast';
import { issuedFor, keepForecasts, SAID } from '../server/forecast-issued';
import { runJob, runUnit } from '../server/jobs';
import { createSampleOrg } from '../server/org';
import { createOwnOrg } from '../server/team';
import { and, asc, eq } from 'drizzle-orm';
import { ordersFor } from './helpers/fake-toast';

// The route is called as a signed-in person: the viewer is handed in here, everything behind it is the real code.
const who: { v: unknown } = { v: null };
vi.mock('../server/session', async (actual) => ({ ...(await actual<typeof import('../server/session')>()), viewerFor: async () => who.v }));
import { GET } from '../app/api/forecast/route';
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

  it('the print also covers what Covercast\'s self-check reads: a Trends note or a test case is a different print, none is the old print', () => {
    // After the merge with main (B9.3k) the forecast also reads the room's Trends notes and its test cases (server/forecast.ts).
    const series = { days: [{ iso: '2026-11-17', covers: 90, net: 4000 }], hours: [] };
    const base = { series, signals: { events: [] }, model: 'v1', days: 14 };
    const p = inputsPrint(base);
    const note = { '2026-W44:covers': { cause: 'changed', text: 'New patio opened' } };
    expect(inputsPrint({ ...base, notes: note })).not.toBe(p);
    expect(inputsPrint({ ...base, notes: note })).toBe(inputsPrint({ ...base, notes: { ...note } }));
    expect(inputsPrint({ ...base, cases: [{ id: 'c1', room: 'grill', outcome: 'held' }] })).not.toBe(p);
    // Nothing to read is the print as it was, so rows already kept still compare.
    expect(inputsPrint({ ...base, notes: {}, cases: [] })).toBe(p);
    expect(inputsPrint({ ...base, notes: null, cases: null })).toBe(p);
    expect(inputsPrint({ ...base, notes: note })).not.toMatch(/patio/i);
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

const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
const TZ = 'America/Los_Angeles';
const ordersOf = (day: string, like = day) => mapToastDay({ orders: ordersFor(like) as never[], tz: TZ }).orders;
const putDay = (db: Db, orgId: string, roomId: string, day: string, like = day) =>
  db.insert(posDays).values({ orgId, roomId, day, items: [], orders: ordersOf(day, like), time: [], payments: [] })
    .onConflictDoUpdate({ target: [posDays.orgId, posDays.roomId, posDays.day], set: { orders: ordersOf(day, like) } });
/** 4:30 am Pacific on a day: Mise's nightly slot. */
const night = (day: string) => new Date(`${day}T12:30:00Z`);
const R = 'harbor-grill';
const FIRST = '2026-10-06';

describe('the nightly pass keeps what Covercast issued, and scores it when the day is in', () => {
  let db: Db;
  let orgId: string;
  const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
  const all = () => db.select().from(forecastIssues).where(and(eq(forecastIssues.orgId, orgId), eq(forecastIssues.roomId, R))).orderBy(asc(forecastIssues.issueDay), asc(forecastIssues.targetDay));
  const nightly = (day: string) => runUnit(db, 'mise', orgId, { now: night(day), nightly: true, fetchImpl: offline });

  beforeAll(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Maria', email: 'maria@example.com' });
    orgId = (await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] }, { blank: true })).id;
    for (let i = 0; i < 42; i++) await putDay(db, orgId, R, addDays(FIRST, i)); // through 2026-11-16
  }, 120_000);

  it('a page read keeps nothing: only the nightly pass does', async () => {
    const r = await loadForecast(db, owner(), R, { now: night('2026-11-17'), fetchImpl: offline });
    expect(r).toMatchObject({ source: 'toast', sample: false, today: '2026-11-17' });
    expect(r.forecast.covers!.ready).toBe(true);
    who.v = owner();
    expect((await GET(new Request(`http://x/api/forecast?room=${R}`))).status).toBe(200);
    // Run now is a person's press, not the night: it keeps nothing either.
    await runJob(db, 'mise', { orgId, trigger: 'manual', now: night('2026-11-17'), fetchImpl: offline });
    expect(await all()).toHaveLength(0);
  }, 120_000);

  it('the night writes one issue a forecast day, as the forecast was made, and the run says so', async () => {
    const res = await nightly('2026-11-17');
    expect(res.ok).toBe(true);
    expect((res.detail as { forecasts: unknown }).forecasts).toMatchObject({ kept: true, rooms: 1, issued: 14, scored: 0, failed: 0 });
    const rows = await all();
    expect(rows.map((x) => x.targetDay)).toEqual(Array.from({ length: 14 }, (_, i) => addDays('2026-11-17', i)));
    expect(rows.map((x) => x.horizon)).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
    const f = (await loadForecast(db, owner(), R, { now: night('2026-11-17'), fetchImpl: offline })).forecast;
    const c = f.covers!.days[0]!, n = f.sales!.days[0]!;
    expect(rows[0]).toMatchObject({
      issueDay: '2026-11-17', dataThrough: '2026-11-16', source: 'toast', engine: f.version, model: f.covers!.model,
      covers: c.value, coversLow: c.low, coversHigh: c.high, net: n.value, netLow: n.low, netHigh: n.high,
      actualCovers: null, actualNet: null, coversError: null, coversInside: null, scoredAt: null,
    });
    expect(rows[0]!.issuedAt.toISOString()).toBe(night('2026-11-17').toISOString());
    expect(rows[0]!.inputsHash).toMatch(/^[0-9a-z.]+$/);
    expect(new Set(rows.map((x) => x.inputsHash)).size).toBe(1);
    // Recorded with Mise's run, where System and the health summary already look.
    const [run] = await db.select().from(jobRuns).where(and(eq(jobRuns.orgId, orgId), eq(jobRuns.job, 'mise'), eq(jobRuns.trigger, 'schedule')));
    expect((run!.detail as { forecasts: { issued: number } }).forecasts.issued).toBe(14);
  }, 120_000);

  it('a second pass the same day, even after the data changed, writes nothing and changes no issue', async () => {
    const before = await all();
    await putDay(db, orgId, R, '2026-11-10', '2026-11-14'); // a past day re-pulled with other orders
    const res = await nightly('2026-11-17');
    expect((res.detail as { forecasts: unknown }).forecasts).toMatchObject({ issued: 0, scored: 0 });
    expect(await all()).toEqual(before);
    await putDay(db, orgId, R, '2026-11-10');
  }, 120_000);

  it('the next night scores the day that is now in the data, and keeps that night’s own issues beside the first', async () => {
    const first = (await all())[0]!;
    await putDay(db, orgId, R, '2026-11-17');
    const res = await nightly('2026-11-18');
    expect((res.detail as { forecasts: unknown }).forecasts).toMatchObject({ issued: 14, scored: 1 });
    const rows = await all();
    expect(rows).toHaveLength(28);
    const actual = seriesFromOrders([{ day: '2026-11-17', orders: ordersOf('2026-11-17') }]).days[0]!;
    const scored = rows.find((x) => x.id === first.id)!;
    expect(scored).toMatchObject({
      actualCovers: actual.covers, actualNet: actual.net,
      coversError: Math.round((first.covers! - actual.covers) * 100) / 100,
      coversInside: actual.covers >= first.coversLow! && actual.covers <= first.coversHigh!,
      netInside: actual.net >= first.netLow! && actual.net <= first.netHigh!,
    });
    expect(scored.scoredAt!.toISOString()).toBe(night('2026-11-18').toISOString());
    // What was issued is as it was: only the score columns moved.
    const forecastOf = ({ actualCovers, actualNet, coversError, netError, coversInside, netInside, scoredAt, ...rest }: typeof first) => rest;
    expect(forecastOf(scored)).toEqual(forecastOf(first));
    // The day issued twice (on the 17th two days out, on the 18th one day out) is two rows, each with its own horizon.
    expect(rows.filter((x) => x.targetDay === '2026-11-18').map((x) => [x.issueDay, x.horizon])).toEqual([['2026-11-17', 2], ['2026-11-18', 1]]);
    // Nothing else is scored: those days have not happened.
    expect(rows.filter((x) => x.scoredAt).length).toBe(1);
  }, 120_000);

  it('a day corrected after it was scored is scored again on what the data now says', async () => {
    await putDay(db, orgId, R, '2026-11-17', '2026-11-14'); // re-pulled: a Saturday’s orders
    await putDay(db, orgId, R, '2026-11-18');
    const res = await nightly('2026-11-19');
    const now = seriesFromOrders([{ day: '2026-11-17', orders: ordersOf('2026-11-17', '2026-11-14') }]).days[0]!;
    const row = (await all()).find((x) => x.targetDay === '2026-11-17')!;
    expect(row.actualCovers).toBe(now.covers);
    expect(row.coversError).toBe(Math.round((row.covers! - now.covers) * 100) / 100);
    // The 17th again, and both issues for the 18th.
    expect((res.detail as { forecasts: unknown }).forecasts).toMatchObject({ scored: 3, issued: 14 });
  }, 120_000);

  it('the route gives the live record beside the backtest: counts and no figure below the floor', async () => {
    who.v = owner();
    vi.useFakeTimers({ now: night('2026-11-19'), toFake: ['Date'] });
    const body = await (await GET(new Request(`http://x/api/forecast?room=${R}`))).json();
    vi.useRealTimers();
    expect(body.issued).toMatchObject({ status: 'collecting', claim: null, floor: ISSUED.floor });
    expect(body.issued.horizons[1].covers).toEqual({ n: 2, need: ISSUED.floor, enough: false });
    expect(body.issued.say).toBe(`2 of ${ISSUED.floor} scored days so far, a day ahead. No accuracy figure until then.`);
    expect(JSON.stringify(body.issued)).not.toMatch(/wape|mape|coverage|Observed/);
    // The backtest is where it was, and is not the live record.
    expect(body.forecast.accuracy.covers.days.horizons[1].covercast.wape).toBeGreaterThan(0);
    expect(body.forecast.accuracy.covers.days).not.toHaveProperty('issued');
  }, 120_000);

  it('at the floor, the figure is the score of the kept issues and nothing else, labelled Observed', async () => {
    // Twenty-eight issues a day ahead with their days in, written as the night writes them (a fixture: no forecast is run 28 times).
    const made = Array.from({ length: ISSUED.floor }, (_, i) => {
      const issue = { targetDay: addDays('2026-08-01', i), dataThrough: addDays('2026-07-31', i), horizon: 1, engine: 'covercast-1', model: 'v1', special: false, covers: 100, coversLow: 85, coversHigh: 115, coversCalibrated: true, net: 5000, netLow: 4400, netHigh: 5600, netCalibrated: true };
      return { ...issue, orgId, roomId: 'second-room', issueDay: issue.targetDay, source: 'toast', inputsHash: 'x', scoredAt: night(addDays(issue.targetDay, 1)), ...scoreIssue(issue, { covers: 90 + (i % 7) * 5, net: 4300 + (i % 5) * 400 })! };
    });
    await db.insert(forecastIssues).values(made);
    const r = await issuedFor(db, owner(), { roomId: 'second-room', today: '2026-11-19', sample: false, source: 'toast' });
    const want = score(made.map((x) => ({ actual: x.actualCovers, f: x.covers })), (x: { f: number }) => x.f)!;
    expect(r).toMatchObject({ status: 'ready', claim: 'Observed', say: SAID.ready, counts: { issued: ISSUED.floor, scored: ISSUED.floor, waiting: 0, ahead: 0 } });
    expect(r.horizons![1].covers).toMatchObject({ enough: true, n: ISSUED.floor, wape: want.wape, mape: want.mape, bias: want.bias });
    expect(r.horizons![1].covers.coverage).toBe(Math.round((made.filter((x) => x.coversInside).length / made.length) * 1000) / 10);
    // Another room's record is not this room's, and a person without the room is given nothing of it.
    expect((await issuedFor(db, owner(), { roomId: R, today: '2026-11-19', sample: false, source: 'toast' })).status).toBe('collecting');
    expect(await issuedFor(db, { orgId, rooms: [R] }, { roomId: 'second-room', today: '2026-11-19', sample: false, source: 'toast' })).toMatchObject({ status: 'none', horizons: null });
  }, 120_000);
});

describe('a sample group, the sample’s days, and a database without the table', () => {
  let db: Db;
  beforeAll(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Maria', email: 'maria@example.com' });
  }, 120_000);

  it('a sample group never has an issue, even with Toast days stored, and is told so instead of a record', async () => {
    const orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
    for (let i = 0; i < 42; i++) await putDay(db, orgId, 'walnut', addDays(FIRST, i));
    expect(await keepForecasts(db, orgId, { now: night('2026-11-17'), fetchImpl: offline })).toEqual({ kept: false, why: SAID.sample });
    const res = await runUnit(db, 'mise', orgId, { now: night('2026-11-17'), nightly: true, fetchImpl: offline });
    expect(res.ok).toBe(true);
    expect(await db.select().from(forecastIssues)).toHaveLength(0);
    const reply = await loadForecast(db, { orgId, userId: 'u1', role: 'owner', rooms: null }, 'walnut', { now: night('2026-11-17'), fetchImpl: offline });
    expect(reply).toMatchObject({ sample: true, source: 'toast' });
    // Even if rows were somehow there, a sample group is never shown them.
    const issue = { targetDay: '2026-11-01', dataThrough: '2026-10-31', horizon: 1, engine: 'covercast-1', model: 'v1', covers: 100, coversLow: 80, coversHigh: 120, net: null, netLow: null, netHigh: null };
    await db.insert(forecastIssues).values({ ...issue, orgId, roomId: 'walnut', issueDay: '2026-11-01', source: 'toast', inputsHash: 'x', scoredAt: new Date(), ...scoreIssue(issue, { covers: 90 })! });
    expect(await issuedFor(db, { orgId, rooms: null }, reply)).toEqual({ status: 'sample', claim: null, floor: ISSUED.floor, horizons: null, say: SAID.sample });
    await db.delete(forecastIssues);
  }, 120_000);

  it('a real group’s room still on the sample’s days has nothing issued', async () => {
    const org = await createOwnOrg(db, 'u1', { name: 'Pier Group', rooms: [{ name: 'Pier One', seats: 80 }] });
    const reply = await loadForecast(db, { orgId: org.id, userId: 'u1', role: 'owner', rooms: null }, 'pier-one', { now: night('2026-11-17'), fetchImpl: offline });
    expect(reply).toMatchObject({ sample: false, source: 'sample' });
    expect(await keepForecasts(db, org.id, { now: night('2026-11-17'), fetchImpl: offline })).toMatchObject({ kept: true, rooms: 0, issued: 0, skipped: 1, failed: 0 });
    expect(await db.select().from(forecastIssues)).toHaveLength(0);
    expect(await issuedFor(db, { orgId: org.id, rooms: null }, reply)).toMatchObject({ status: 'none', claim: null, say: SAID.none });
  }, 120_000);

  it('on a database from before the migration nothing is kept, the night still runs and the route still answers', async () => {
    const old = await freshDb();
    await old.insert(users).values({ id: 'u1', name: 'Maria', email: 'maria@example.com' });
    const orgId = (await createOwnOrg(old, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] }, { blank: true })).id;
    for (let i = 0; i < 42; i++) await putDay(old, orgId, R, addDays(FIRST, i));
    await old.execute(sql`drop table forecast_issues`);
    const res = await runUnit(old, 'mise', orgId, { now: night('2026-11-17'), nightly: true, fetchImpl: offline });
    expect(res.ok).toBe(true);
    expect((res.detail as { forecasts: unknown }).forecasts).toEqual({ kept: false, why: SAID.off });
    who.v = { orgId, userId: 'u1', role: 'owner', rooms: null };
    const body = await (await GET(new Request(`http://x/api/forecast?room=${R}`))).json();
    expect(body.forecast.ready).toBe(true);
    expect(body.issued).toEqual({ status: 'off', claim: null, floor: ISSUED.floor, horizons: null, say: SAID.off });
  }, 120_000);
});

// Review of B8.1c: a day counts once per horizon; a day is scored only once its actuals are complete; today's
// issue is written only before the room's day starts. Each of these failed on the tree before its change.
describe('the live record counts a day once per horizon (pure)', () => {
  const issue = (issueDay: string, targetDay: string, covers: number, actual: number | null) => {
    const row = { targetDay, issueDay, horizon: 7, special: false, covers, coversLow: covers - 15, coversHigh: covers + 15, coversCalibrated: true, net: null, netLow: null, netHigh: null, netCalibrated: false };
    return actual == null ? { ...row, scoredAt: null } : { ...row, scoredAt: 'x', ...scoreIssue(row, { covers: actual })! };
  };

  it('a day issued on several nights from the same stale data is one scored day, read from its first issue', () => {
    // The feed stood still: four nights each kept a forecast for the 23rd at the same horizon.
    const rows = [issue('2026-11-19', '2026-11-23', 120, 103), issue('2026-11-17', '2026-11-23', 106, 103), issue('2026-11-18', '2026-11-23', 110, 103), issue('2026-11-20', '2026-11-23', 130, 103)];
    const r = issuedRecord(rows, { today: '2026-11-24' });
    expect(r.horizons[7].covers).toEqual({ n: 1, need: ISSUED.floor, enough: false });
    expect(r.counts).toMatchObject({ issued: 1, scored: 1, waiting: 0, ahead: 0 });
    // At the floor the figure is the score of the first issue of each day, not of every row.
    const many = Array.from({ length: ISSUED.floor }, (_, i) => {
      const d = addDays('2026-09-01', i);
      return [issue(addDays(d, -1), d, 150, 100), issue(addDays(d, -2), d, 104, 100)];
    }).flat();
    const full = issuedRecord(many, { today: '2026-12-01' });
    expect(full.horizons[7].covers).toMatchObject({ enough: true, n: ISSUED.floor, wape: 4 });
    // A day still open is one day waiting or ahead, however many nights issued it.
    const open = issuedRecord([issue('2026-11-17', '2026-11-23', 106, null), issue('2026-11-18', '2026-11-23', 106, null), issue('2026-11-18', '2026-11-25', 99, null), issue('2026-11-19', '2026-11-25', 99, null)], { today: '2026-11-24' });
    expect(open.counts).toEqual({ issued: 2, scored: 0, waiting: 1, ahead: 1 });
  });

  it('the room’s day starts at the earliest hour it has taken an order in its last four weeks, else at the fallback hour', () => {
    const hours = [{ iso: '2026-11-10', hour: 17, covers: 4 }, { iso: '2026-11-11', hour: 11, covers: 2 }, { iso: '2026-11-11', hour: 1, covers: 3 }, { iso: '2026-09-01', hour: 7, covers: 9 }];
    // 1 am is the tail of the night before (the business day runs 4 am to 4 am); a day outside four weeks is not read.
    expect(dayStartsAt({ hours }, '2026-11-17')).toBe(11);
    expect(dayStartsAt({ hours: [] }, '2026-11-17')).toBe(ISSUED.startHour);
    expect(dayStartsAt(null, '2026-11-17')).toBe(ISSUED.startHour);
    expect(issuableToday(4, { hours }, '2026-11-17')).toBe(true);
    expect(issuableToday(11, { hours }, '2026-11-17')).toBe(false);
    expect(issuableToday(21, { hours }, '2026-11-17')).toBe(false);
    expect(issuableToday(ISSUED.startHour - 1, null, '2026-11-17')).toBe(true);
    expect(issuableToday(ISSUED.startHour, null, '2026-11-17')).toBe(false);
  });
});

describe('the nightly pass on a stale feed, a partial day and a late run', () => {
  let db: Db;
  const keep = (orgId: string, at: Date) => keepForecasts(db, orgId, { now: at, fetchImpl: offline });
  const rowsOfOrg = (orgId: string) => db.select().from(forecastIssues).where(eq(forecastIssues.orgId, orgId)).orderBy(asc(forecastIssues.issueDay), asc(forecastIssues.targetDay));
  const group = async (name: string) => {
    const orgId = (await createOwnOrg(db, 'u1', { name, rooms: [{ name: 'Harbor Grill', seats: 90 }] }, { blank: true })).id;
    for (let i = 0; i < 42; i++) await putDay(db, orgId, R, addDays(FIRST, i)); // through 2026-11-16
    return orgId;
  };
  const reply = (today: string) => ({ roomId: R, today, sample: false, source: 'toast' });

  beforeAll(async () => {
    db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Maria', email: 'maria@example.com' });
  }, 120_000);

  it('four nights with no new data, then the days arrive: each day is one scored day at its horizon', async () => {
    const orgId = await group('Stale Feed Group');
    for (const d of ['2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20']) expect(await keep(orgId, night(d))).toMatchObject({ issued: 14, failed: 0 });
    for (let i = 0; i < 7; i++) await putDay(db, orgId, R, addDays('2026-11-17', i)); // the 17th to the 23rd
    await keep(orgId, night('2026-11-24'));
    // What each night issued is all kept: four rows for the 23rd, a week past the same last day of data.
    const week = (await rowsOfOrg(orgId)).filter((x) => x.targetDay === '2026-11-23' && x.horizon === 7);
    expect(week.map((x) => x.issueDay)).toEqual(['2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20']);
    expect(week.every((x) => x.scoredAt && x.dataThrough === '2026-11-16')).toBe(true);
    // The record counts the 23rd once a week ahead, and the 17th once a day ahead.
    const r = await issuedFor(db, { orgId, rooms: null }, reply('2026-11-24'));
    expect(r.horizons![7].covers).toEqual({ n: 1, need: ISSUED.floor, enough: false });
    expect(r.horizons![1].covers).toEqual({ n: 1, need: ISSUED.floor, enough: false });
  }, 300_000);

  let partial = '';
  it('a day pulled while it was still under way is not scored: it waits until a pull after the day closed', async () => {
    const orgId = partial = await group('Partial Day Group');
    await keep(orgId, night('2026-11-17'));
    // The sync pulled the 17th at 2 pm Pacific (3 of its orders so far); the next night's pull failed.
    const some = ordersOf('2026-11-17').slice(0, 3);
    await db.insert(posDays).values({ orgId, roomId: R, day: '2026-11-17', items: [], orders: some, time: [], payments: [], fetchedAt: new Date('2026-11-17T22:00:00Z') });
    expect(await keep(orgId, night('2026-11-18'))).toMatchObject({ scored: 0, failed: 0 });
    const waiting = (await rowsOfOrg(orgId)).find((x) => x.targetDay === '2026-11-17' && x.issueDay === '2026-11-17')!;
    expect(waiting).toMatchObject({ scoredAt: null, actualCovers: null, coversError: null });
    const r = await issuedFor(db, { orgId, rooms: null }, reply('2026-11-18'));
    expect(r.horizons![1].covers.n).toBe(0);
    expect(r).toMatchObject({ counts: { waiting: 1 } });
    // The day re-pulled after it closed (4 am the next morning in the room's zone) is scored on the whole day.
    await db.update(posDays).set({ orders: ordersOf('2026-11-17'), fetchedAt: new Date('2026-11-19T10:20:00Z') }).where(and(eq(posDays.orgId, orgId), eq(posDays.roomId, R), eq(posDays.day, '2026-11-17')));
    expect(await keep(orgId, night('2026-11-19'))).toMatchObject({ scored: 1 });
    const whole = seriesFromOrders([{ day: '2026-11-17', orders: ordersOf('2026-11-17') }]).days[0]!;
    expect((await rowsOfOrg(orgId)).find((x) => x.id === waiting.id)).toMatchObject({ actualCovers: whole.covers });
  }, 300_000);

  it('a pass late in the room’s day writes no issue for that day; the next morning’s pass still does', async () => {
    const orgId = partial;
    // A pass late in the room's day (9:30 pm Pacific on the 20th) writes no issue for the 20th: it issues from tomorrow on.
    const late = new Date('2026-11-21T05:30:00Z');
    expect(await keep(orgId, late)).toMatchObject({ issued: 13, failed: 0 });
    const made = (await rowsOfOrg(orgId)).filter((x) => x.issueDay === '2026-11-20');
    expect(made.map((x) => x.targetDay)).toEqual(Array.from({ length: 13 }, (_, i) => addDays('2026-11-21', i)));
    expect(made.every((x) => x.issuedAt.getTime() === late.getTime())).toBe(true);
    // The morning pass of the 21st still keeps that day, a day ahead.
    await keep(orgId, night('2026-11-21'));
    expect((await rowsOfOrg(orgId)).filter((x) => x.targetDay === '2026-11-21').map((x) => x.issueDay)).toEqual(['2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21']);
  }, 300_000);
});
