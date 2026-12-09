// What is said about a real group's room on its own data, outside the pages:
// Sous, the day loop, the week, All rooms, the agent crew and the notes they
// send. With nothing entered, and with a first two weeks typed in, none of
// them may state something the room's own rows do not support: an "all
// clear", a "usual night", a "steady week" or the sample's own wording.
// (docs/release/RELEASE_RECORD.md, B3.1e6.)
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataChecks, LOOP, openingChecks } from '../lib/ai/loop.js';
import { deriveRoom } from '../lib/data/model.js';
import { weeklySummary } from '../lib/data/page/portfolio.js';
import { agentStatus, ask as askCrew, runAgents } from '../server/agents/service';
import { askSous, loadSous } from '../server/ai/sous';
import { loadDataset } from '../server/dataset';
import type { Db } from '../server/db/client';
import { notifications, users } from '../server/db/schema';
import { commitChecked } from '../server/page/inputs';
import { portfolioFor, runPortfolio } from '../server/page/portfolio';
import { weekSummary } from '../server/page/week';
import { createOwnOrg } from '../server/team';
import { freshDb } from './helpers/db';
import { day, DAYS, MENU } from './helpers/own-rooms.js';

let db: Db;
let owner: { orgId: string; userId: string; role: 'owner'; rooms: null };
/* Monday Nov 30 2026, 10 am in the room: the day after the last day typed in. */
const now = new Date('2026-11-30T18:00:00Z');
const offline = (async () => { throw new Error('offline'); }) as unknown as typeof fetch;
const R = 'harbor-grill';

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'Maria', email: 'maria@example.com' });
  const org = await createOwnOrg(db, 'u1', { name: 'Harbor Hospitality', rooms: [{ name: 'Harbor Grill', seats: 90 }] }, { blank: true });
  owner = { orgId: org.id, userId: 'u1', role: 'owner', rooms: null };
});

/** Two weeks of days and a two-dish menu, typed in on the Data page. */
const typeIn = async (days: unknown[] = DAYS) => {
  await commitChecked(db, owner, { roomId: R, kind: 'days', rows: days });
  await commitChecked(db, owner, { roomId: R, kind: 'recipes', rows: MENU });
};
const ask = async (question: string, page = 'today') => (await askSous(db, owner, { roomId: R, question, page }, { now, fetchImpl: offline })) as { text: string; short?: string; todo?: string | null };
/** The room as the model derives it from what the group has stored. */
const room = async () => deriveRoom((await loadDataset(db, owner.orgId))!.ds, R);

describe('“What needs me before we open?” on a room on its own data', () => {
  it('with nothing entered: says what it could not check, never that the day is staffed and the data current', async () => {
    const a = await ask('What needs me before we open?');
    expect(`${a.text} ${a.short}`).not.toMatch(/staffed to the forecast|data is current|Nothing to fix|Nothing is open from yesterday/);
    expect(a.text).toMatch(/no daily sales on file/);
    expect(a.short).toMatch(/could not check/);
    expect(a.todo).toMatch(/a day’s sales and covers/);
  });

  it('with two weeks typed in: still names the checks that wait on data', async () => {
    await typeIn();
    const a = await ask('What needs me before we open?');
    expect(`${a.text} ${a.short}`).not.toMatch(/staffed to the forecast|data is current/);
    expect(a.text).toMatch(/Covercast needs more days of sales/);
  });
});

describe('whether approved changes got made, on a room where nothing was ever approved', () => {
  it('is not said: “every change you approved has been made” needs a change that was approved', async () => {
    const d = await room();
    expect(openingChecks(d, { now: now.getTime(), tasks: [] }).map((c: { id: string }) => c.id)).not.toContain('follow');
    const a = await ask('What did we approve that never got done?');
    expect(`${a.text} ${a.short}`).not.toMatch(/Every change you approved has been made|Nothing approved is stuck/);
  });

  it('is said once a change was approved and the data confirms it', async () => {
    const d = await room();
    const done = { id: 't1', roomId: R, status: 'verified', title: 'Raise the burger', createdAt: '2026-11-20T18:00:00Z' };
    const c = openingChecks(d, { now: now.getTime(), tasks: [done] }).find((x: { id: string }) => x.id === 'follow');
    expect(c).toMatchObject({ status: 'clear', say: 'Every change you approved has been made.' });
    expect(c.text).toBe('Nothing approved is stuck waiting to be made, and 1 change is confirmed by the data.');
  });
});

describe('a usual night and a normal range need earlier days of the same weekday', () => {
  type Check = { id: string; status: string; say?: string; text: string; needs?: string };
  const lastNight = (cs: Check[]) => cs.find((c) => c.id === 'last-night')!;
  const typos = (cs: Check[]) => cs.find((c) => c.id === 'odd-days')!;

  it('two weeks typed in: one earlier Sunday is not “a usual Sunday”, no forecast is not “as planned”, and no day is called normal', async () => {
    await typeIn();
    const d = await room();
    const n = lastNight(openingChecks(d, { now: now.getTime() }));
    expect(n.text).toMatch(/^Yesterday \(Sun, Nov 29\) did 50 covers\./);
    expect(`${n.say} ${n.text}`).not.toMatch(/as planned|usual/);
    expect(n.say).toMatch(/no forecast/);
    const t = typos(dataChecks(d, { now: now.getTime() }));
    expect(t.status).toBe('needs');
    expect(`${t.say} ${t.text}`).not.toMatch(/normal range|looks like a typo/);
    expect(t.needs).toMatch(new RegExp(`^At least ${LOOP.usualDays + 1} weeks of daily sales`));
    const a = await ask('What happened last night?');
    expect(`${a.text} ${a.short}`).not.toMatch(/as planned|a usual Sunday/);
  });

  it('five weeks typed in: the same lines are said, now from the room’s own weekdays', async () => {
    /* Mon Oct 26 to Sun Nov 29 2026: four earlier days of every weekday behind the last week. */
    const start = Date.parse('2026-10-26T00:00:00Z');
    const five = Array.from({ length: 35 }, (_, i) => day(new Date(start + i * 86_400_000).toISOString().slice(0, 10), 1000));
    await typeIn(five);
    const d = await room();
    expect(lastNight(openingChecks(d, { now: now.getTime() })).text).toMatch(/a usual Sunday/);
    expect(typos(dataChecks(d, { now: now.getTime() }))).toMatchObject({ status: 'clear', text: 'Every day in the last four weeks that has earlier weeks to compare is in a normal range for its weekday.' });
  });
});

describe('the morning brief on a room on its own data', () => {
  type Read = { brief: { headline: string }; agent: { lead?: { text: string } | null; more?: { text: string }[] } };
  const read = async (role: 'owner' | 'floor') => (await loadSous(db, { ...owner, role } as never, R, { now, fetchImpl: offline })) as unknown as Read;

  it('with nothing entered: says the room has no data yet, never that nothing is waiting', async () => {
    for (const role of ['owner', 'floor'] as const) {
      const s = await read(role);
      const said = [s.brief.headline, s.agent.lead?.text, ...(s.agent.more ?? []).map((m) => m.text)].join(' ');
      expect(said, role).not.toMatch(/Nothing is waiting on you/);
      expect(s.brief.headline, role).toBe('Harbor Grill has no data yet, so there is nothing to report.');
    }
    const a = await ask('What needs me today?');
    expect(a.text).not.toMatch(/Nothing is waiting on you/);
    expect(a.text).toMatch(/has no data yet/);
  });

  it('with two weeks typed in: the headline is the room’s own week', async () => {
    await typeIn();
    expect((await read('owner')).brief.headline).toBe('Harbor Grill kept $3,877 after food and labor in the week of Nov 23.');
  });
});

describe('This week on a room on its own data', () => {
  type Week = { view: { comparators: { id: string; label: string; desc: string; available: boolean; reason: string | null }[] }; digest: { title: string; body: string } };
  const week = async () => (await weekSummary(db, owner, R, now)) as unknown as Week;
  const matched = (w: Week) => w.view.comparators.find((c) => c.id === 'matched')!;

  it('with nothing entered: the week’s note has a title that reads, and matched weeks are not described as the sample’s six', async () => {
    const w = await week();
    expect(w.digest.title).toBe('Harbor Grill: no week of data yet');
    expect(matched(w)).toMatchObject({ label: 'Matched weeks', desc: 'Weeks picked from your own history to match this one', available: false, reason: 'Needs a year of your own data to pick matched weeks.' });
  });

  it('with two weeks typed in: the title names the room’s week; matched weeks still say nothing of last year or late September', async () => {
    await typeIn();
    const w = await week();
    expect(w.digest.title).toBe('Harbor Grill: the week of Nov 23 – 29');
    expect(`${matched(w).label} ${matched(w).desc}`).not.toMatch(/\b6\b|Six|last year|September/);
  });
});

describe('All rooms and the owner’s weekly note on a group on its own data', () => {
  type All = { view: { rooms: { summary: string; money: Record<'revenue' | 'labour', { source: string; status: string }> }[] } };
  const all = async () => (await portfolioFor(db, owner, { now: now.getTime() })) as unknown as All;

  it('with nothing entered: no figure names a source it does not have, and the room is not called steady', async () => {
    const a = await all();
    expect(a.view.rooms[0]!.money.revenue).toMatchObject({ status: 'unavailable', source: 'No data yet' });
    expect(a.view.rooms[0]!.money.labour).toMatchObject({ status: 'unavailable', source: 'No data yet' });
    const s = weeklySummary(a.view, 'Harbor Hospitality');
    expect(`${s.title} ${s.body}`).not.toMatch(/steady|Nothing needs you/);
    expect(s.body).toMatch(/^Nothing is flagged this week\. Harbor Grill does not have enough history of its own to compare yet\./);
  });

  it('with two weeks typed in: one earlier week is no baseline, so the note does not say “every room is steady”', async () => {
    await typeIn();
    const a = await all();
    expect(a.view.rooms[0]!.summary).toBe('No baseline yet.');
    expect(a.view.rooms[0]!.money.revenue.source).toBe('Entered by hand: net sales');
    await runPortfolio(db, owner.orgId, now);
    const [note] = (await db.select().from(notifications).where(eq(notifications.orgId, owner.orgId))).filter((n) => n.kind === 'portfolio.weekly');
    expect(note).toBeTruthy();
    expect(`${note!.title} ${note!.body}`).not.toMatch(/steady|Nothing needs you/);
    expect(note!.title).toBe('Harbor Hospitality: nothing flagged this week');
    expect(note!.body).toMatch(/Contribution after food and labor: \$3,877 from 1 of 1 rooms/);
  });
});

describe('the agent crew on a room on its own data', () => {
  type Status = { proposals: { kind: string; title: string; body: string }[]; crew: { id: string; lastCycle?: { notes?: string[] } | null }[] };
  const cycle = async () => {
    await runAgents(db, owner.orgId, { now, fetchImpl: offline });
    return (await agentStatus(db, owner.orgId, null, 'owner')) as unknown as Status;
  };

  it('with nothing entered: ranks nothing and briefs nobody, because there is nothing to read', async () => {
    const s = await cycle();
    expect(s.proposals.filter((p) => p.kind === 'ranking')).toEqual([]);
    expect(JSON.stringify(s.proposals)).not.toMatch(/Nothing fits this week/);
    expect(JSON.stringify(s.crew.map((a) => a.lastCycle?.notes ?? []))).not.toMatch(/morning brief/);
  });

  it('with two weeks typed in: ranks the room’s own findings and briefs from its own last day', async () => {
    await typeIn();
    const s = await cycle();
    expect(s.proposals.filter((p) => p.kind === 'ranking').map((p) => p.body)).toEqual(['2 fit in 2 manager-hours: Raise the burger from $20 to $21; Raise the salad from $12 to $12.75.'] /* a new room starts with 2 manager-hours (lib/data/empty.js) */);
    const brief = (await db.select().from(notifications).where(eq(notifications.orgId, owner.orgId))).find((n) => n.kind === 'agent.briefing');
    expect(brief?.body).toMatch(/^Data: fresh to 2026-11-29\./);
  });
});

describe('the operator copilot asked whether the data is fresh, on a room on its own data', () => {
  const fresh = async () => (await askCrew(db, owner, { who: 'operator', question: 'Is my data fresh?', roomId: R }, offline)).text;

  it('with nothing entered: says there is no data yet, never “data to null” or “your Toast data”', async () => {
    const t = await fresh();
    expect(t).not.toMatch(/null|Toast data|sample data/);
    expect(t).toMatch(/^Harbor Grill: no data yet\./);
  });

  it('with two weeks typed in: says where the data came from, and it is not Toast', async () => {
    await typeIn();
    // How old the data is depends on today's date, so the day is pinned to the day after the typed weeks end
    // (from 2026-12-09 it also said "10 days old"). Only Date is faked: the database's own timers keep running.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const t = await fresh();
    expect(t).toMatch(/^Harbor Grill: data to 2026-11-29 \(entered by hand\)\./);
    expect(t).not.toMatch(/your Toast data|sample data/);
  });
  afterEach(() => { vi.useRealTimers(); });
});

// From the review of B3.1e6: a group of two rooms, and the line a person reads first.
describe('a real group with two rooms, and the short line on Today', () => {
  it('rooms with no week of sales are not ranked: no "NaN%", and one room with data is not "the most" of two', async () => {
    await db.insert(users).values({ id: 'u2', name: 'Lena', email: 'lena@example.com' });
    const org = await createOwnOrg(db, 'u2', { name: 'Pier Group', rooms: [{ name: 'Pier Grill', seats: 90 }, { name: 'Pier House', seats: 60 }] }, { blank: true });
    const v = { orgId: org.id, userId: 'u2', role: 'owner' as const, rooms: null };
    const said = async () => JSON.stringify(await loadSous(db, v as never, 'pier-grill', { now, fetchImpl: offline, page: 'sources' }));
    expect(await said()).not.toMatch(/NaN|keeps the most of each sales dollar/);
    await commitChecked(db, v, { roomId: 'pier-grill', kind: 'days', rows: DAYS });
    await commitChecked(db, v, { roomId: 'pier-grill', kind: 'recipes', rows: MENU });
    expect(await said()).not.toMatch(/NaN|keeps the most of each sales dollar/);
  }, 60_000);

  it('with nothing entered, the short line does not say nothing needs you', async () => {
    const a = await ask('What did we approve that never got done?');
    expect(`${a.short} ${a.text}`).not.toMatch(/Nothing needs you today/);
  });
});
