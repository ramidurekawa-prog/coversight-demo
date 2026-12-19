// A real group created on its own data (createOwnOrg with blank: true): what
// is stored holds nothing of the sample's, and every server loader and
// nightly job takes its rooms empty, then with a first week of days and a
// menu entered by hand. Nothing may throw, return NaN, or show a sample figure.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { deriveRoom } from '../lib/data/model.js';
import { SEED } from '../lib/data/seed.js';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { notifications, roomData, rooms, users } from '../server/db/schema';
import { loadForecast } from '../server/forecast';
import { JOBS, runJob, type JobName } from '../server/jobs';
import { loadDaily } from '../server/page/daily';
import { commitChecked, scopedInputs } from '../server/page/inputs';
import { loadMeeting } from '../server/page/meeting';
import { portfolioFor } from '../server/page/portfolio';
import { liveDay, liveService } from '../server/page/service';
import { staffSummary } from '../server/page/staff';
import { loadStaffing } from '../server/page/staffing';
import { loadToday } from '../server/page/today';
import { trendsSnapshot } from '../server/page/trends';
import { weekSummary } from '../server/page/week';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { brokenText, DAYS, MENU, notFinite, strings } from './helpers/own-rooms.js';

let db: Db;
let owner: { orgId: string; userId: string; role: 'owner'; rooms: null };
const now = new Date('2026-11-30T18:00:00Z');
const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'Maria', email: 'maria@example.com' });
  const org = await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] }, { blank: true });
  owner = { orgId: org.id, userId: 'u1', role: 'owner', rooms: null };
});

const R = 'harbor-grill';
const loaders = (): Record<string, () => Promise<unknown>> => ({
  today: () => loadToday(db, owner, R, now),
  week: () => weekSummary(db, owner, R, now),
  allRooms: () => portfolioFor(db, owner, { now: now.getTime() }),
  daily: () => loadDaily(db, owner, R),
  meeting: () => loadMeeting(db, owner, R, now),
  service: () => liveService(db, owner, R, { now, fetchImpl: offline }),
  serviceDay: () => liveDay(db, owner, R, { now, fetchImpl: offline }),
  staff: () => staffSummary(db, owner, R),
  staffing: () => loadStaffing(db, owner, { roomId: R }, { now, fetchImpl: offline }),
  trends: () => trendsSnapshot(db, owner.orgId, R),
  forecast: () => loadForecast(db, owner, R, { now, fetchImpl: offline }),
  inputs: () => scopedInputs(db, owner),
});
/** Every sample name a real group must never be shown. */
const SAMPLE_WORDS = new RegExp([
  'Rosewood', 'Telegraph', 'Shattuck', 'Marcus Rivera', 'Devon Clarke', 'Priya Shah', 'Bay Fish',
  ...Object.values((SEED as unknown as { rooms: Record<string, { menu: { name: string; balancing?: boolean }[]; staff: { name: string }[] }> }).rooms)
    .flatMap((r) => [...r.menu.filter((m) => !m.balancing).map((m) => m.name), ...r.staff.map((p) => p.name)]),
].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'));

async function sweep() {
  const problems: string[] = [];
  for (const [name, run] of Object.entries(loaders())) {
    let out: unknown;
    try { out = await run(); } catch (e) { problems.push(`${name}: threw ${(e as Error).message}`); continue; }
    for (const p of notFinite(out)) problems.push(`${name}: not a number at ${p}`);
    for (const t of brokenText(out)) problems.push(`${name}: ${t}`);
    for (const [p, s] of strings(out) as [string, string][]) if (SAMPLE_WORDS.test(s)) problems.push(`${name}: sample name at ${p}: ${s.slice(0, 100)}`);
  }
  return problems;
}

describe('a group created on its own data', () => {
  it('stores nothing of the sample’s: no address, manager, menu, team, history or matched weeks', async () => {
    const stored = await db.select().from(roomData).where(eq(roomData.orgId, owner.orgId));
    const locs = await db.select().from(rooms).where(eq(rooms.orgId, owner.orgId));
    expect(JSON.stringify([stored.map((r) => r.data), locs.map((l) => l.loc)])).not.toMatch(SAMPLE_WORDS);
    const kinds = Object.fromEntries(stored.map((r) => [r.kind, r.data]));
    expect(kinds).toMatchObject({ blank: true, ownBase: true, menu: [], staff: [], history: [], invoices: [], counts: [], channels: [] });
    const loaded = await loadDataset(db, owner.orgId);
    expect(loaded!.ds).toMatchObject({ matchedWeeks: [], proof: [], vendors: [] });
    const d = deriveRoom(loaded!.ds, R);
    expect(d).toMatchObject({ blank: true });
    expect(d.week).toMatchObject({ net: 0, food: null, labour: null, earned: null });
    expect(d.room.profile).toMatchObject({ name: 'Harbor Grill', seats: 90, gm: '', city: '' });
  });

  it('empty: every page loader answers, with no NaN, no broken figure and no sample name', async () => {
    expect(await sweep()).toEqual([]);
    expect(await loadToday(db, owner, R, now)).toMatchObject({ dataThrough: null, cards: [] });
    const all = await portfolioFor(db, owner, { now: now.getTime() }) as unknown as { view: { rooms: { state: string; summary: string }[]; open: { title: string }[] } };
    expect(all.view.rooms[0]).toMatchObject({ state: 'nodata', summary: 'No data yet.' });
    expect(all.view.open.map((o) => o.title)).toEqual(['Add Harbor Grill\'s sales']);
    expect(JSON.stringify(all.view)).not.toMatch(/[Ss]ample numbers|Toast/);
  });

  it('after a first two weeks of days and a menu typed in: the loaders answer from those rows only', async () => {
    await commitChecked(db, owner, { roomId: R, kind: 'days', rows: DAYS });
    await commitChecked(db, owner, { roomId: R, kind: 'recipes', rows: MENU });
    const loaded = await loadDataset(db, owner.orgId);
    const d = deriveRoom(loaded!.ds, R);
    expect(d.blank).toBe(false);
    expect(d.hist.rows.map((r: { iso: string; net: number }) => [r.iso, r.net])).toEqual([['2026-11-16', 7000], ['2026-11-23', 8400]]);
    expect(d.week.net).toBe(8400);
    expect(await sweep()).toEqual([]);
    const week = await weekSummary(db, owner, R, now) as unknown as { view: { awaiting: boolean; dataThrough: string; earned: { net: number }; contribution: { source: string; claim: string; limitations: string[] } } };
    expect(week.view.awaiting).toBe(false);
    expect(week.view.earned.net).toBe(8400);
    // Labor typed in by day is measured labor: no "add Toast TimeEntries", no "starting staff list".
    expect(week.view.dataThrough).toBe('2026-11-29');
    expect(week.view.contribution).toMatchObject({ source: 'Your data through 2026-11-29', claim: 'mod' }); // Changed on purpose (teardown P2-02): food is modeled, so kept takes its weakest label.
    expect(week.view.contribution.limitations.join(' ')).not.toMatch(/Toast|starting staff/);
    // Today is built from the room's own data (the sample's written queue never stands in), dated to its last entered day.
    const td = await loadToday(db, owner, R, now) as unknown as { dataThrough: string; cards: { id: string }[] };
    expect(td.dataThrough).toBe('2026-11-29');
    expect(td.cards.map((c) => c.id)).toEqual(['find:own-price-1', 'find:own-price-2']);
    // All rooms: a room with its own typed-in weeks is live, never "sample numbers" or "connect Toast".
    const all = await portfolioFor(db, owner, { now: now.getTime() }) as unknown as { view: { rooms: { state: string; summary: string; dataThrough: string; money: { revenue: { value: number; status: string; source: string } } }[]; open: { title: string; body: string }[] } };
    expect(all.view.rooms[0]).toMatchObject({ state: 'live', dataThrough: '2026-11-29' });
    expect(all.view.rooms[0]!.money.revenue).toMatchObject({ value: 8400, status: 'observed', source: 'Entered by hand: net sales' });
    expect(JSON.stringify(all.view)).not.toMatch(/[Ss]ample numbers|Connect Harbor/);
    // Covercast reads the days typed in: the sample's days never stand in, and it says where its days came from.
    const fc = await loadForecast(db, owner, R, { now, fetchImpl: offline }) as unknown as { source: string; sample: boolean };
    expect(fc.source).toBe('manual');
    expect(fc.sample).toBe(false);
  });

  it('every nightly job runs on it, empty and with data, and tells nobody a sample figure', async () => {
    // Training is about the whole pool and is refused for one group by design (manual: false), so it is not in a group's run.
    const jobs = (Object.keys(JOBS) as JobName[]).filter((j) => j !== 'cleanup' && (JOBS[j] as { manual?: boolean }).manual !== false);
    const failed: string[] = [];
    const runAll = async (stage: string) => {
      for (const job of jobs) {
        for (const res of await runJob(db, job, { orgId: owner.orgId, now, fetchImpl: offline })) {
          if (!res.ok) failed.push(`${stage} ${job}: ${JSON.stringify(res.detail).slice(0, 200)}`);
        }
      }
    };
    await runAll('empty');
    await commitChecked(db, owner, { roomId: R, kind: 'days', rows: DAYS });
    await commitChecked(db, owner, { roomId: R, kind: 'recipes', rows: MENU });
    await runAll('with data');
    expect(failed).toEqual([]);
    const notes = await db.select().from(notifications).where(eq(notifications.orgId, owner.orgId));
    const said = JSON.stringify(notes.map((n) => [n.title, n.body]));
    // The data is two days old on Nov 30, never "no new data since" the sample's date.
    expect(said).not.toMatch(/2026-10-2\d|not measured|sample/i);
    expect(said).not.toMatch(SAMPLE_WORDS);
    expect(said).not.toMatch(/\bNaN\b|undefined|\$null/);
  });
});
