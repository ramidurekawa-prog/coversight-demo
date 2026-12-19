import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BRAIN_MODEL } from '../server/ai/claude';
import { loadMise, thinkMise } from '../server/ai/mise';
import { runJob } from '../server/jobs';
import type { Db } from '../server/db/client';
import { auditLog, notifications, orgs, snapshots, testWindows, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { freshDb } from './helpers/db';
import { fakeClaude } from './helpers/fake-claude';

const NOW = new Date('2026-10-28T03:15:00Z');
let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'Maria Reyes', email: 'maria@example.com' });
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});
afterEach(() => { delete process.env.ANTHROPIC_API_KEY; });

const logged = async () => db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'mise.read')));

describe('Mise, the restaurant’s brain', () => {
  it('runs on one brain model setting', () => {
    expect(BRAIN_MODEL).toBe('claude-fable-5-2');
  });

  it('without a key, stands on its built-in reads and spends nothing', async () => {
    const m = await loadMise(db, owner(), 'oakland', { now: NOW });
    expect(m).toMatchObject({ roomId: 'oakland', ai: false, engine: 'builtin' });
    expect(await logged()).toHaveLength(0);
  });

  it('with a key, asks the brain model, keeps only grounded lines and caches them', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const { f, calls } = fakeClaude({
      levels: [
        // B8.2: a read's figures now need the record they come from (`used`); this reply cited none before the source-linked check.
        { id: 'location', read: 'Oakland does about $124,860 a week, and Tuesdays drag.', used: ['know:location'] },
        { id: 'team', read: 'Your team brings in $999,999 a night.' }, // not in the records
      ],
      consultants: [{ page: 'labour', read: 'Roster Coach has the most results here.' }],
    });
    const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
    expect(calls).toHaveLength(1);
    expect(calls[0].body.model).toBe(BRAIN_MODEL);
    expect(m).toMatchObject({ ai: true, engine: 'ai', model: BRAIN_MODEL });
    expect(m.reads.levels.location).toMatch(/\$124,860/);
    expect(m.reads.levels.team).toBeUndefined(); // failed the figure check, discarded
    expect(m.reads.consultants.labour).toMatch(/Roster Coach/);
    expect(await logged()).toHaveLength(1);

    // The same room and records: read from the cache, no second call.
    const again = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
    expect(calls).toHaveLength(1);
    expect(again.reads.levels.location).toBe(m.reads.levels.location);
  });

  it('keeps a read only when each figure is in a record the read cited (B8.2)', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    // $652 a week verified is the group's and the labor consultant's record; $124,860 is this location's weekly sales.
    const { f, calls } = fakeClaude({
      levels: [
        { id: 'location', read: 'Oakland has $652 a week in verified savings.', used: ['know:location'] }, // a true figure, from a record it did not cite
        { id: 'group', read: 'Your group has $652 a week verified saved.', used: ['know:group'] },
        { id: 'team', read: 'Your team sells $124,860 a week.' }, // cites nothing
        { id: 'management', read: 'Marcus runs Oakland day to day.', used: [] }, // no figure, nothing to cite
      ],
      consultants: [
        { page: 'menu', read: 'I have $652 a week verified.', used: ['track:menu'] }, // the labor consultant's figure
        { page: 'labour', read: 'I have $652 a week verified across your rooms.', used: ['track:labour', 'not-a-record'] },
      ],
    });
    const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
    expect(m.reads.levels.location).toBeUndefined();
    expect(m.reads.levels.team).toBeUndefined();
    expect(m.reads.consultants.menu).toBeUndefined();
    expect(m.reads.levels.group).toBe('Your group has $652 a week verified saved.');
    expect(m.reads.levels.management).toBe('Marcus runs Oakland day to day.');
    expect(m.reads.consultants.labour).toBe('I have $652 a week verified across your rooms.');
    // The model is told to cite, and the reply's shape carries the ids.
    const body = calls[0]!.body;
    expect(body.system[0].text).toMatch(/record you list/);
    expect(body.output_config.format.schema.properties.levels.items.required).toContain('used');
    expect(body.output_config.format.schema.properties.consultants.items.required).toContain('used');
  });

  it('a dollar figure must be in the read’s own record: its level’s, or the consultant’s own track record (B8.2e)', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    // From the review: "Oakland has $652 a week in verified savings" passed by also citing the group's record.
    const { f } = fakeClaude({
      levels: [
        { id: 'location', read: 'Oakland has $652 a week in verified savings.', used: ['know:location', 'know:group'] }, // the group's figure, said of the location
        { id: 'group', read: 'Your group has $652 a week verified saved.', used: ['know:group', 'know:location'] }, // its own figure; citing more is fine
      ],
      consultants: [
        { page: 'menu', read: 'I have $652 a week verified.', used: ['track:menu', 'track:labour'] }, // the labor consultant's figure, said by another
        { page: 'labour', read: 'I have $652 a week verified across your rooms.', used: ['track', 'track:labour'] },
      ],
    });
    const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
    expect(m.reads.levels.location).toBeUndefined();
    expect(m.reads.consultants.menu).toBeUndefined();
    expect(m.reads.levels.group).toBe('Your group has $652 a week verified saved.');
    expect(m.reads.consultants.labour).toBe('I have $652 a week verified across your rooms.');
  });

  it('money written without a dollar sign must be the read’s own too: a bare number, “bucks”, “USD” (review of B8.2e)', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    // $652 a week is the group's and the labor consultant's figure. Each line says it of something else, written so
    // that nothing marks it as dollars, and cites the record that does hold it beside its own.
    const said = [
      ['Oakland has 652 a week in verified savings.', 'I have 652 a week verified.'],
      ['Oakland saves 652 bucks a week.', 'I have 652 bucks a week verified.'],
      ['Oakland has USD 652 a week in verified savings.', 'I have USD 652 a week verified.'],
      ['Oakland has verified savings of 652 a week.', 'I have verified savings of 652 a week.'],
    ];
    const kept: string[] = [];
    for (const [level, consultant] of said) {
      // a read that is kept is cached for the room: clear it, so each line is judged on its own
      await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
      const { f } = fakeClaude({
        levels: [{ id: 'location', read: level, used: ['know:location', 'know:group'] }],
        consultants: [{ page: 'menu', read: consultant, used: ['track:menu', 'track:labour'] }],
      });
      const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
      if (m.reads.levels.location) kept.push(m.reads.levels.location);
      if (m.reads.consultants.menu) kept.push(m.reads.consultants.menu);
    }
    expect(kept).toEqual([]);
    // Said of the one whose record holds it, the same words are kept. (Changed on purpose, 2026-12-19: a read the checks threw out
    // is now kept for the same records too, so it is cleared here like the ones above.)
    await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
    const { f } = fakeClaude({
      levels: [{ id: 'group', read: 'Your group has verified savings of 652 a week.', used: ['know:group', 'know:location'] }],
      consultants: [{ page: 'labour', read: 'I have 652 bucks a week verified across your rooms.', used: ['track', 'track:labour'] }],
    });
    const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
    expect(m.reads.levels.group).toBe('Your group has verified savings of 652 a week.');
    expect(m.reads.consultants.labour).toBe('I have 652 bucks a week verified across your rooms.');
  // Several reads of the room in one test: past vitest's 5 s default on a plain `vitest run`.
  }, 60_000);

  it('money spelled out in words must be the read’s own too: “six hundred fifty-two a week”, “six fifty-two” (review of B9.3c)', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    // $652 a week is the group's and the labor consultant's figure. Spelled out with no unit, no check read it as a
    // number at all: said of the location (or by another consultant) beside a citation of the record that holds it, it was kept.
    const said = [
      ['Oakland has six hundred fifty-two a week in verified savings.', 'I have six hundred fifty-two a week verified.'],
      ['Oakland has six fifty-two a week in verified savings.', 'I have six fifty-two a week verified.'],
      ['Oakland has six hundred and fifty-two a week in verified savings.', 'I have six five two a week verified.'],
    ];
    const kept: string[] = [];
    for (const [level, consultant] of said) {
      await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
      const { f } = fakeClaude({
        levels: [{ id: 'location', read: level, used: ['know:location', 'know:group'] }],
        consultants: [{ page: 'menu', read: consultant, used: ['track:menu', 'track:labour'] }],
      });
      const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
      if (m.reads.levels.location) kept.push(m.reads.levels.location);
      if (m.reads.consultants.menu) kept.push(m.reads.consultants.menu);
    }
    expect(kept).toEqual([]);
    // Said of the one whose record holds it, the same words are kept; and a word that is no number ("the one thing") is not read as one.
    await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
    const { f } = fakeClaude({
      levels: [{ id: 'group', read: 'Your group has six hundred fifty-two a week in verified savings.', used: ['know:group', 'know:location'] }],
      consultants: [{ page: 'labour', read: 'The one thing I have verified is six fifty-two a week.', used: ['track', 'track:labour'] }],
    });
    const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
    expect(m.reads.levels.group).toBe('Your group has six hundred fifty-two a week in verified savings.');
    expect(m.reads.consultants.labour).toBe('The one thing I have verified is six fifty-two a week.');
  // Several reads of the room in one test: past vitest's 5 s default on a plain `vitest run`.
  }, 60_000);

  it('a number run together or said in slang is held to the read’s own record too: “sixhundred fiftytwo”, “half a grand” (review of B9.3d)', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    // The spelled-number rule read whole number words only, so the group's $652 written "sixhundred fiftytwo" was
    // no number to it; and an amount in slang ("half a grand") is in no record at all, so nothing could hold it to one.
    const said = [
      ['Oakland has sixhundred fiftytwo a week in verified savings.', 'I have sixhundredfiftytwo a week verified.'],
      ['Oakland has six hundred fiftytwo a week in verified savings.', 'I have Sixhundred and Fiftytwo a week verified.'],
      ['Oakland has half a grand a week in verified savings.', 'I have about half a grand a week verified.'],
      ['Oakland has a couple hundred a week in verified savings.', 'I have a few hundred bucks a week verified.'],
      ['Oakland has a grand a week in verified savings.', 'I have 5 grand a year verified.'],
    ];
    const kept: string[] = [];
    for (const [level, consultant] of said) {
      await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
      const { f } = fakeClaude({
        levels: [{ id: 'location', read: level, used: ['know:location', 'know:group'] }],
        consultants: [{ page: 'menu', read: consultant, used: ['track:menu', 'track:labour'] }],
      });
      const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
      if (m.reads.levels.location) kept.push(m.reads.levels.location);
      if (m.reads.consultants.menu) kept.push(m.reads.consultants.menu);
    }
    expect(kept).toEqual([]);
    // Slang is refused wherever it is said, even of the record that holds the money: no record says "half a grand".
    await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
    const slang = fakeClaude({ levels: [{ id: 'group', read: 'Your group has about half a grand a week in verified savings.', used: ['know:group'] }], consultants: [] });
    expect((await loadMise(db, owner(), 'oakland', { fetchImpl: slang.f, now: NOW })).reads.levels.group).toBeUndefined();
    // The pinned positives stand: the same number, in whole words or run together, said of the one whose record holds it.
    await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
    const { f } = fakeClaude({
      levels: [{ id: 'group', read: 'Your group has sixhundred fiftytwo a week in verified savings.', used: ['know:group', 'know:location'] }],
      consultants: [{ page: 'labour', read: 'The one thing I have verified is six fifty-two a week.', used: ['track', 'track:labour'] }],
    });
    const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
    expect(m.reads.levels.group).toBe('Your group has sixhundred fiftytwo a week in verified savings.');
    expect(m.reads.consultants.labour).toBe('The one thing I have verified is six fifty-two a week.');
  // Several reads of the room in one test: past vitest's 5 s default on a plain `vitest run`.
  }, 60_000);

  it('number words joined by “and”, and slang written with hyphens, are held too: “sixhundredandfiftytwo”, “half-a-grand” (review of B9.3e)', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    // The run-together rule read number words only, so an "and" inside the one word made it no number again; and the
    // slang list wanted spaces between its words, so "half-a-grand" was not on it.
    const said = [
      ['Oakland has sixhundredandfiftytwo a week in verified savings.', 'I have Sixhundredandfiftytwo a week verified.'],
      ['Oakland has half-a-grand a week in verified savings.', 'I have about half-a-grand a week verified.'],
      ['Oakland has a couple-hundred a week in verified savings.', 'I have 5-grand a year verified.'],
    ];
    const kept: string[] = [];
    for (const [level, consultant] of said) {
      await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
      const { f } = fakeClaude({
        levels: [{ id: 'location', read: level, used: ['know:location', 'know:group'] }],
        consultants: [{ page: 'menu', read: consultant, used: ['track:menu', 'track:labour'] }],
      });
      const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
      if (m.reads.levels.location) kept.push(m.reads.levels.location);
      if (m.reads.consultants.menu) kept.push(m.reads.consultants.menu);
    }
    expect(kept).toEqual([]);
    // Said of the one whose record holds it, the joined word is the same number and is kept; a word that only holds
    // "and" between other letters ("thousands", "grandstand") is not read as a number or as slang.
    await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
    const { f } = fakeClaude({
      levels: [{ id: 'group', read: 'Your group has sixhundredandfiftytwo a week in verified savings.', used: ['know:group', 'know:location'] }],
      consultants: [{ page: 'labour', read: 'No grandstand here: I have 652 a week verified.', used: ['track', 'track:labour'] }],
    });
    const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
    expect(m.reads.levels.group).toBe('Your group has sixhundredandfiftytwo a week in verified savings.');
    expect(m.reads.consultants.labour).toBe('No grandstand here: I have 652 a week verified.');
  }, 60_000);

  it('a dash that is not the keyboard’s hyphen, “and” twice inside the word, and slang with no gap are held too: “half\u2011a\u2011grand”, “sixhundredandandfiftytwo”, “halfagrand” (review of B9.3f)', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    // The number-word checks split on a space or the ASCII hyphen only, so the same words joined by a non-breaking
    // hyphen, an en dash or a figure dash were not read; the run-together rule took one "and" between number words,
    // not two; and the slang list wanted a gap between its words.
    const said = [
      ['Oakland has half\u2011a\u2011grand a week in verified savings.', 'I have about half\u2013a\u2013grand a week verified.'],
      ['Oakland has a couple\u2010hundred a week in verified savings.', 'I have 5\u2012grand a year verified.'],
      ['Oakland has sixhundredandandfiftytwo a week in verified savings.', 'I have Sixhundredandandfiftytwo a week verified.'],
      ['Oakland has halfagrand a week in verified savings.', 'I have about halfagrand a week verified.'],
      ['Oakland has a couplehundred a week in verified savings.', 'I have a fewthousand a year verified.'],
      ['Oakland has six hundred fifty\u2011two a week in verified savings.', 'I have six hundred and fifty\u2013two a week verified.'],
      // From the review of B9.3h: dashes outside the first list, characters that show nothing, and "of a".
      ['Oakland has half\u2043a\u2043grand a week in verified savings.', 'I have about half\u2E3Aa\u2E3Agrand a week verified.'],
      ['Oakland has half\u200Ba\u200Bgrand a week in verified savings.', 'I have about half\u2060a\uFE31grand a week verified.'],
      ['Oakland has halfofagrand a week in verified savings.', 'I have about half of a grand a week verified.'],
    ];
    const kept: string[] = [];
    for (const [level, consultant] of said) {
      await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
      const { f } = fakeClaude({
        levels: [{ id: 'location', read: level, used: ['know:location', 'know:group'] }],
        consultants: [{ page: 'menu', read: consultant, used: ['track:menu', 'track:labour'] }],
      });
      const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
      if (m.reads.levels.location) kept.push(m.reads.levels.location);
      if (m.reads.consultants.menu) kept.push(m.reads.consultants.menu);
    }
    expect(kept).toEqual([]);
    // Negatives. Said of the one whose record holds it, the number joined by another dash is the same number and is
    // kept as written; and a word that only begins like slang ("halfback", "quarterback", "fewer", "several") is not slang.
    await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
    const dash = fakeClaude({
      levels: [{ id: 'group', read: 'Your group has six hundred fifty\u2011two a week in verified savings.', used: ['know:group', 'know:location'] }],
      consultants: [{ page: 'labour', read: 'No halfback or quarterback here, and fewer guesses: I have 652 a week verified.', used: ['track', 'track:labour'] }],
    });
    const m = await loadMise(db, owner(), 'oakland', { fetchImpl: dash.f, now: NOW });
    expect(m.reads.levels.group).toBe('Your group has six hundred fifty\u2011two a week in verified savings.');
    expect(m.reads.consultants.labour).toBe('No halfback or quarterback here, and fewer guesses: I have 652 a week verified.');
    // "and" twice is still the same number when it is said of the record that holds it; a dash between two plain
    // words, or in a range of days, makes no number of them.
    await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
    const twice = fakeClaude({
      levels: [{ id: 'group', read: 'Your group has sixhundredandandfiftytwo a week in verified savings.', used: ['know:group', 'know:location'] }],
      consultants: [{ page: 'labour', read: 'A well\u2011run week, Tuesday\u2013Thursday: I have 652 a week verified.', used: ['track', 'track:labour'] }],
    });
    const m2 = await loadMise(db, owner(), 'oakland', { fetchImpl: twice.f, now: NOW });
    expect(m2.reads.levels.group).toBe('Your group has sixhundredandandfiftytwo a week in verified savings.');
    expect(m2.reads.consultants.labour).toBe('A well\u2011run week, Tuesday\u2013Thursday: I have 652 a week verified.');
  }, 60_000);

  it('does not reuse a read kept from before the source-linked check (B8.2)', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const first = fakeClaude({ levels: [{ id: 'management', read: 'Marcus runs Oakland day to day.', used: [] }], consultants: [] });
    await loadMise(db, owner(), 'oakland', { fetchImpl: first.f, now: NOW });
    // What these records hashed to before the check (sousHash: FNV-1a over the record sheet, which the request carries word for word).
    const sheet = String(first.calls[0]!.body.messages[0].content[0].text).split('\n').slice(1).join('\n');
    let h = 2166136261;
    for (const ch of sheet) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 16777619); }
    const before = (h >>> 0).toString(36);
    // A read stored under that hash was written under the figure match alone: it is not shown again.
    await db.update(snapshots).set({ data: { hash: before, reads: { levels: { team: 'Your team sells $124,860 a week.' }, consultants: {} } } }).where(and(eq(snapshots.orgId, orgId), eq(snapshots.roomId, 'oakland'), eq(snapshots.kind, 'mise')));
    const again = await loadMise(db, owner(), 'oakland', { fetchImpl: first.f, now: NOW });
    expect(again.reads.levels.team).toBeUndefined();
    expect(again.reads.levels.management).toBe('Marcus runs Oakland day to day.');
    expect(first.calls).toHaveLength(2);
  });

  it('falls back to the built-in reads when the provider is down', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const { f } = fakeClaude({}, 500);
    const m = await loadMise(db, owner(), 'oakland', { fetchImpl: f, now: NOW });
    expect(m).toMatchObject({ engine: 'builtin', reads: { levels: {}, consultants: {} } });
  });

  it('a read the checks threw out is not asked for again until the records change; a failed call is (AI walk, 2026-12-19)', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const made = fakeClaude({ levels: [{ id: 'group', read: 'Your group keeps $9,999,999 a week.', used: ['know:group'] }], consultants: [] });
    expect(await loadMise(db, owner(), 'oakland', { fetchImpl: made.f, now: NOW })).toMatchObject({ engine: 'builtin', reads: { levels: {}, consultants: {} } });
    expect(await loadMise(db, owner(), 'oakland', { fetchImpl: made.f, now: NOW })).toMatchObject({ engine: 'builtin', reads: { levels: {}, consultants: {} } });
    expect(made.calls).toHaveLength(1);
    await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
    const down = fakeClaude({}, 529);
    await loadMise(db, owner(), 'oakland', { fetchImpl: down.f, now: NOW });
    const first = down.calls.length; // the brain model's busy reply is retried once on Opus 5.5 (server/ai/claude.ts)
    expect(first).toBeGreaterThan(0);
    await loadMise(db, owner(), 'oakland', { fetchImpl: down.f, now: NOW });
    expect(down.calls).toHaveLength(first * 2);
  });

  it('only reads rooms the viewer can see', async () => {
    await expect(loadMise(db, { orgId, userId: 'u1', role: 'gm', rooms: ['berkeley'] }, 'oakland', { now: NOW })).rejects.toThrow(/not one of yours/);
  });
});

describe('Mise, always on', () => {
  const state = async () => (await db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise.state'))));
  const learned = async () => (await db.select().from(notifications).where(and(eq(notifications.orgId, orgId), eq(notifications.kind, 'mise.learned'))));

  it('takes stock of every room without anyone opening a page, and re-reads only what changed', async () => {
    const first = await thinkMise(db, orgId, { now: NOW });
    expect(first).toEqual({ rooms: 3, changed: 3, learned: 0 });
    const st = await state();
    expect(st).toHaveLength(3);
    const oak = st.find((x) => x.roomId === 'oakland')!.data as { known: number; smarter: string[]; at: string };
    expect(oak.known).toBe(18);
    expect(oak.smarter[0]).toBe('7shifts, brought up to date');
    expect((await loadMise(db, owner(), 'oakland', { now: NOW })).thought).toBe(NOW.toISOString());
    expect(await thinkMise(db, orgId, { now: NOW })).toEqual({ rooms: 3, changed: 0, learned: 0 });
  }, 60_000);

  it('tells the room what it learned when a test closes, once', async () => {
    await db.update(orgs).set({ sample: false }).where(eq(orgs.id, orgId));
    const [w] = await db.insert(testWindows).values({ orgId, roomId: 'oakland', lever: 'labour', metric: 'labour', title: 'Trim Monday lunch by one server', direction: 'down', baseline: 1, centsPerUnitWeek: 100, startedAt: '2026-09-01', guard: {}, status: 'running', day: 14 }).returning();
    await thinkMise(db, orgId, { now: NOW });
    expect(await learned()).toHaveLength(0); // still running: nothing to learn yet
    await db.update(testWindows).set({ status: 'verified', pointCents: 9000, lowCents: 2000, bookedCents: 6000, closedAt: new Date('2026-10-01') }).where(eq(testWindows.id, w.id));
    const r = await thinkMise(db, orgId, { now: NOW });
    expect(r.learned).toBe(1);
    const [n] = await learned();
    expect(n).toMatchObject({ roomId: 'oakland', title: 'Mise learned from “Trim Monday lunch by one server”', link: '/consultants' });
    expect(n.body).toMatch(/^Held up at Oakland/);
    await db.update(testWindows).set({ day: 28 }).where(eq(testWindows.id, w.id));
    await thinkMise(db, orgId, { now: NOW });
    expect(await learned()).toHaveLength(1);
  }, 60_000);

  it('runs as its own nightly job and after new data lands', async () => {
    await db.update(orgs).set({ sample: false }).where(eq(orgs.id, orgId));
    const [r] = await runJob(db, 'mise', { orgId, now: NOW });
    expect(r.ok).toBe(true);
    expect(await state()).toHaveLength(3);
    await db.delete(snapshots).where(eq(snapshots.kind, 'mise.state'));
    await runJob(db, 'proof', { orgId, now: NOW });
    expect(await state()).toHaveLength(3);
  }, 60_000);
});
