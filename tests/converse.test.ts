// A conversation with Sous on the server (server/ai/sous.ts talkSous, POST
// /api/sous/converse): the thread is the person's own and saved by the server,
// the built-in path is complete with no key, the AI may only re-word what
// passes the checks, a floor manager is never led to an approval, and the
// nightly job follows up when the data shows news.
import { readFileSync } from 'node:fs';

import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { saveAction } from '../server/actions';
import { loadSous, loadTalkFor, runSous, talkSous } from '../server/ai/sous';
import type { Db } from '../server/db/client';
import { actions, auditLog, memberships, notifications, orgs, outbox, snapshots, users } from '../server/db/schema';
import { jobStatus } from '../server/jobs';
import { commitInput, createSampleOrg } from '../server/org';
import { freshDb } from './helpers/db';
import { fakeClaude, rewordReply } from './helpers/fake-claude';
import { unlocked } from './helpers/unlocked';

const NOW = new Date('2026-10-28T03:15:00Z');
let db: Db;
let orgId: string;
const owner = (userId = 'u1') => ({ orgId, userId, role: 'owner' as const, rooms: null });
const floor = () => ({ orgId, userId: 'u3', role: 'floor' as const, rooms: ['oakland'] });
const gm = () => ({ orgId, userId: 'u2', role: 'gm' as const, rooms: ['berkeley'] });

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values([{ id: 'u1', name: 'Maria Reyes', email: 'maria@example.com' }, { id: 'u2', name: 'Sam Lee', email: 'sam@example.com' }, { id: 'u3', name: 'Ana Cruz', email: 'ana@example.com' }]);
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
  await db.insert(memberships).values([{ orgId, userId: 'u2', role: 'gm', rooms: ['berkeley'] }, { orgId, userId: 'u3', role: 'floor', rooms: ['oakland'] }]);
});
afterEach(() => { delete process.env.ANTHROPIC_API_KEY; });

const saved = async (roomId: string, key: string) => (await db.select().from(actions).where(and(eq(actions.orgId, orgId), eq(actions.roomId, roomId), eq(actions.key, key)))).map((r) => r.value);
const logged = async (action: string) => (await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, action))));

/** The scripted Oakland purchasing conversation, through the server. */
async function purchasingToPlan(v = owner(), opts: { fetchImpl?: typeof fetch } = {}) {
  const say = (body: Record<string, unknown>) => talkSous(db, v, { roomId: 'oakland', page: 'purchasing', ...body }, { now: NOW, ...opts });
  const t1 = await say({ text: 'How can I save money on purchasing?' });
  const t2 = await say({ answer: 'free' });
  const t3 = await say({ text: 'they are good, I want to keep them' });
  const t4 = await say({ text: 'yes, Pacific Seafood' });
  const t5 = await say({ text: 'yes, do that' });
  return { t1, t2, t3, t4, t5, say };
}

describe('a conversation with the AI engine off', () => {
  it('is complete: diagnose, questions, choices, the draft and the follow-up', async () => {
    const { t1, t2, t4, t5, say } = await purchasingToPlan();
    expect(t1).toMatchObject({ engine: 'builtin', roomId: 'oakland' });
    expect(t1.turn.say).toMatch(/^Salmon fillet from Bay Fish Co\. went up 20%\./);
    expect(t1.turn.ask.id).toBe('contract');
    expect(t2.turn.ask.id).toBe('keep');
    expect(t4.turn.stage).toBe('options');
    expect(t4.turn.options.map((o: { id: string }) => o.id)).toEqual(['ask-back', 'hold', 'ask-other', 'quotes']);
    expect(t5.turn.stage).toBe('plan');
    expect(t5.turn.act).toMatchObject({ kind: 'email', to: 'Bay Fish Co.' });
    const sent = await say({ answer: 'sent' });
    expect(sent.turn.stage).toBe('follow');
    const wait = await say({ text: 'did it work?' });
    expect(wait.turn.check.status).toBe('waiting');
    // Nothing was asked of the model.
    expect(await logged('sous.talk')).toHaveLength(0);
    expect((await logged('sous.turn')).every((r) => (r.detail as { engine: string }).engine === 'builtin')).toBe(true);
  }, 60_000);

  it('saves the thread for that person only, and resumes it', async () => {
    await purchasingToPlan();
    const mine = await loadTalkFor(db, owner(), 'oakland');
    expect(mine.thread?.area).toBe('purchasing');
    expect(mine.thread?.stage).toBe('plan');
    expect(mine.open).toMatchObject({ id: 'talk:purchasing', todo: 'Send the email, then tell me.' });
    expect(mine.last).toMatchObject({ by: 'sous', stage: 'plan' });
    // Another member of the same group sees none of it.
    await db.insert(memberships).values({ orgId, userId: 'u4', role: 'owner', rooms: null }).catch(() => null);
    await db.insert(users).values({ id: 'u4', name: 'Lee Park', email: 'lee@example.com' }).catch(() => null);
    expect((await loadTalkFor(db, owner('u4'), 'oakland')).thread).toBeNull();
    // The thread is stored under the person, never the room, and no browser may write it.
    expect(await saved('oakland', 'sous.thread')).toEqual([]);
    expect((await saved('user:u1', 'sous.thread')).length).toBeGreaterThan(0);
    await expect(saveAction(db, owner(), { key: 'sous.thread', value: { oakland: { thread: null, at: NOW.toISOString() } } })).rejects.toThrow(/saved by Sous/);
    // Start over clears it.
    const fresh = await talkSous(db, owner(), { roomId: 'oakland', reset: true }, { now: NOW });
    expect(fresh.thread).toBeNull();
    expect((await loadTalkFor(db, owner(), 'oakland')).thread).toBeNull();
  }, 60_000);

  it('logs the choice like an acted move: sous.learn, an opened tap, then approved only once it is sent', async () => {
    const { say } = await purchasingToPlan();
    const learn = (await saved('oakland', 'sous.learn')).at(-1) as { topic: string; id: string }[];
    expect(learn[0]).toMatchObject({ topic: 'purchasing', id: 'talk:purchasing:ask-back' });
    let taps = (await saved('oakland', 'brain.signals')).at(-1) as { id: string; act: string; day?: string }[];
    expect(taps.map((t) => t.act)).toEqual(['opened']);
    const calls = (await saved('oakland', 'sous.calls')).at(-1) as { id: string }[];
    expect(calls.some((c) => c.id === 'talk:purchasing:ask-back')).toBe(true);
    await say({ answer: 'sent' });
    taps = (await saved('oakland', 'brain.signals')).at(-1) as { id: string; act: string; day?: string }[];
    expect(taps[0]).toMatchObject({ id: 'talk:purchasing:ask-back', act: 'approved' });
    // The room's own day (Pacific time), as the Pass's taps are: 03:15 UTC on Oct 28 is still Oct 27 in Oakland.
    expect(taps[0]!.day).toBe('2026-10-27');
  }, 60_000);

  it('an accountant’s conversation writes no tap into the room’s log, and the room’s taps stand (review 2026-12-04)', async () => {
    await db.insert(users).values({ id: 'u9', name: 'Books', email: 'books@example.com' });
    await db.insert(memberships).values({ orgId, userId: 'u9', role: 'accountant', rooms: null });
    await purchasingToPlan();
    const before = await saved('oakland', 'brain.signals');
    expect(before.length).toBeGreaterThan(0);
    // The accountant talks the same choice through to the plan and says it is sent: nothing is refused, and no tap is written.
    const { t5, say } = await purchasingToPlan({ orgId, userId: 'u9', role: 'accountant' as never, rooms: null });
    expect(t5.turn.stage).toBe('plan');
    expect((await say({ answer: 'sent' })).turn.stage).toBe('follow');
    expect(await saved('oakland', 'brain.signals')).toEqual(before);
    expect((await db.select().from(actions).where(and(eq(actions.orgId, orgId), eq(actions.key, 'brain.signals')))).every((r) => r.userId !== 'u9')).toBe(true);
    // And they cannot write the log on /api/actions either: the tap log is the room's work.
    await expect(saveAction(db, { orgId, userId: 'u9', role: 'accountant' as never, rooms: null }, { roomId: 'oakland', key: 'brain.signals', value: [] })).rejects.toMatchObject({ status: 403 });
  }, 60_000);

  it('saves the plan’s email to the drafts once, keeps one row per person, and picks up with the quotes it saved', async () => {
    const { say } = await purchasingToPlan();
    const drafts = async () => (await db.select().from(outbox).where(eq(outbox.orgId, orgId))).filter((r) => r.status === 'draft');
    expect(await drafts()).toHaveLength(1);
    // Showing the plan again, or picking it back up, never saves another copy.
    const again = await say({ text: 'hmm ok' });
    expect(again.turn.draftSaved).toBe(true);
    const back = await talkSous(db, owner(), { roomId: 'oakland', page: 'purchasing', resume: true }, { now: NOW });
    expect(back.turn).toMatchObject({ stage: 'plan', draftSaved: true, act: { kind: 'email' } });
    expect(await drafts()).toHaveLength(1);
    // One row per person, updated in place, however long the talk runs.
    expect(await saved('user:u1', 'sous.thread')).toHaveLength(1);
    // A quote added, the match picked: picking up re-shows that plan from the saved quote, and moves nothing.
    await talkSous(db, owner(), { roomId: 'oakland', quote: { vendor: 'Pacific Seafood', text: 'Item,Unit,Price\nSalmon fillet,lb,11.90' } }, { now: NOW });
    const picked = await say({ pick: 'match' });
    expect(picked.turn.act.kind).toBe('email');
    const before = (await loadTalkFor(db, owner(), 'oakland')).thread;
    const resumed = await talkSous(db, owner(), { roomId: 'oakland', resume: true }, { now: NOW });
    expect(resumed.turn).toMatchObject({ stage: 'plan', act: { kind: 'email' } });
    expect((await loadTalkFor(db, owner(), 'oakland')).thread).toEqual(before);
  }, 90_000);

  it('keeps lasting answers in the room notebook', async () => {
    await talkSous(db, owner(), { roomId: 'oakland', text: 'Can you scan for better supplier options?' }, { now: NOW });
    const r = await talkSous(db, owner(), { roomId: 'oakland', text: 'yes, until June' }, { now: NOW });
    expect(r.saved).toEqual({ note: 'We have a price deal with Bay Fish Co.: until June' });
    const notes = (await saved('oakland', 'sous.notes')).at(-1) as { text: string }[];
    expect(notes.map((n) => n.text)).toContain('We have a price deal with Bay Fish Co.: until June');
  }, 60_000);

  it('uses a pasted quote in the choices without touching the invoices', async () => {
    const before = await db.select().from(actions).where(eq(actions.orgId, orgId));
    await purchasingToPlan();
    const r = await talkSous(db, owner(), { roomId: 'oakland', quote: { vendor: 'Pacific Seafood', text: 'Item,Unit,Price\nSalmon fillet,lb,11.90\nRomaine hearts,case,40\nUnknown thing,each,3' } }, { now: NOW });
    expect(r.turn.stage).toBe('options');
    expect(r.turn.say).toMatch(/^Your quote is in\./);
    expect(r.turn.options.map((o: { id: string }) => o.id)).toEqual(expect.arrayContaining(['match']));
    expect(r.quotes[0]).toMatchObject({ vendor: 'Pacific Seafood', rows: 3, unmatched: 1 });
    const bad = await talkSous(db, owner(), { roomId: 'oakland', quote: { text: 'hello there' } }, { now: NOW });
    expect(bad.turn.say).toMatch(/could not read that quote/);
    // The only new rows are the conversation's own keys: no input was written.
    const after = await db.select().from(actions).where(eq(actions.orgId, orgId));
    expect(new Set(after.slice(before.length).map((a) => a.key))).toEqual(new Set(['sous.thread', 'sous.notes', 'sous.learn', 'brain.signals', 'sous.calls']));
  }, 60_000);

  it('refuses a room the person cannot see, and another group’s', async () => {
    await expect(talkSous(db, gm(), { roomId: 'oakland', text: 'How can I save on supplier prices?' }, { now: NOW })).rejects.toThrow(/not one of yours/);
    await expect(loadTalkFor(db, gm(), 'oakland')).rejects.toThrow(/not one of yours/);
    await talkSous(db, owner(), { roomId: 'oakland', text: 'How can I save on supplier prices?' }, { now: NOW });
    const other = (await createSampleOrg(db, { ownerId: 'u2' })).id;
    // Signed in to their own group, u1's conversation in this one is not theirs to read, and a made-up room is refused.
    expect((await loadTalkFor(db, { orgId: other, userId: 'u2', role: 'owner', rooms: null }, 'oakland')).thread).toBeNull();
    await expect(talkSous(db, { orgId: other, userId: 'u2', role: 'owner', rooms: null }, { roomId: 'not-a-room', text: 'hi' }, { now: NOW })).rejects.toThrow(/not one of yours/);
    await expect(talkSous(db, owner(), { roomId: 'oakland' }, { now: NOW })).rejects.toThrow(/Say something to Sous/);
  }, 60_000);

  it('never leads a floor manager to an approval sheet', async () => {
    const say = (v: ReturnType<typeof owner> | ReturnType<typeof floor>, body: Record<string, unknown>) => talkSous(db, v, { roomId: 'oakland', page: 'menu', ...body }, { now: NOW });
    const ownerSees = (await say(owner(), { text: 'Should I raise any menu prices?' }));
    const kinds = async (v: ReturnType<typeof owner> | ReturnType<typeof floor>) => {
      let r = await say(v, { text: 'Should I raise any menu prices?' });
      for (let i = 0; i < 4 && r.turn.stage === 'ask'; i++) r = await say(v, { answer: r.turn.ask.answers[0].id });
      return r;
    };
    expect(ownerSees.turn.area).toBe('menu');
    const o = await kinds(owner());
    expect(o.turn.options.some((x: { act: { kind: string } | null }) => x.act?.kind === 'approve')).toBe(true);
    const f = await kinds(floor());
    expect(f.turn.options.length).toBeGreaterThan(0);
    expect(f.turn.options.some((x: { act: { kind: string } | null }) => x.act?.kind === 'approve')).toBe(false);
    const priced = f.turn.options.find((x: { id: string }) => x.id === 'price');
    expect(priced.act).toMatchObject({ kind: 'go', forManager: true });
    const plan = await say(floor(), { pick: 'price' });
    expect(plan.turn.act).toMatchObject({ kind: 'go', forManager: true });
    expect(plan.turn.say).toMatch(/needs a manager/);
  }, 60_000);
});

describe('a conversation with the AI engine on', () => {
  beforeEach(() => { process.env.ANTHROPIC_API_KEY = 'sk-test-key'; });

  it('re-words a turn with Sous’s model, from the turn and its records only', async () => {
    const c = fakeClaude(rewordReply({ say: 'Bay Fish Co. put salmon up 20%. All told that is about $1,279 a week.' }));
    const r = await talkSous(db, owner(), { roomId: 'oakland', page: 'purchasing', text: 'How can I save money on purchasing?' }, { fetchImpl: c.f, now: NOW });
    expect(r.engine).toBe('ai');
    expect(r.turn.say).toBe('Bay Fish Co. put salmon up 20%. All told that is about $1,279 a week.');
    expect(r.turn.ask.id).toBe('contract');
    const body = c.calls[0]!.body;
    expect(body.model).toBe('claude-opus-5-5');
    expect(body.output_config.format.type).toBe('json_schema');
    expect(JSON.stringify(body.messages)).not.toContain('sk-test-key');
    // The same turn again is read from the cache: no second call.
    await talkSous(db, owner(), { roomId: 'oakland', reset: true }, { now: NOW });
    await talkSous(db, owner(), { roomId: 'oakland', page: 'purchasing', text: 'How can I save money on purchasing?' }, { fetchImpl: c.f, now: NOW });
    expect(c.calls).toHaveLength(1);
    const audit = await logged('sous.talk');
    expect(audit.every((a) => !JSON.stringify(a.detail).includes('purchasing?'))).toBe(true);
  }, 60_000);

  it('keeps a person’s re-worded turn with them only: never in the group’s snapshots, the System screen or the shared brief', async () => {
    const c = fakeClaude((body: Record<string, any>) => (JSON.stringify(body.output_config.format.schema).includes('headline') ? { headline: '', lines: [] } : { say: 'Bay Fish Co. put salmon up 20%. All told that is about $1,279 a week.', detail: '', ask: '' }));
    await purchasingToPlan(owner(), { fetchImpl: c.f });
    const snaps = await db.select().from(snapshots).where(eq(snapshots.orgId, orgId));
    expect(snaps.filter((x) => x.kind.startsWith('sous.talk'))).toEqual([]);
    const entry = ((await saved('user:u1', 'sous.thread')).at(-1) as Record<string, { reword?: { hash: string } }>).oakland;
    expect(entry?.reword?.hash).toBeTruthy();
    const status = await jobStatus(db, orgId, ['oakland']);
    expect(Object.keys(status.snapshots).some((k) => k.includes('sous.talk'))).toBe(false);
    // The brief is cached for every owner: it is written without this person's conversation in its records.
    const before = c.calls.length;
    await loadSous(db, owner(), 'oakland', { fetchImpl: c.f, now: NOW });
    const briefCalls = c.calls.slice(before);
    expect(briefCalls.length).toBeGreaterThan(0);
    for (const call of briefCalls) expect(JSON.stringify(call.body.messages)).not.toContain('You and I are working on');
  }, 90_000);

  it('throws the model’s words away when they add a figure or a choice', async () => {
    const figure = fakeClaude(rewordReply({ say: 'You are losing $5,044 a week on salmon.', detail: 'Trust me, 37% of it.' }));
    const a = await talkSous(db, owner(), { roomId: 'oakland', text: 'How can I save money on purchasing?' }, { fetchImpl: figure.f, now: NOW });
    expect(a.engine).toBe('builtin');
    expect(a.turn.say).toMatch(/^Salmon fillet from Bay Fish Co\. went up 20%\./);
    await talkSous(db, owner(), { roomId: 'oakland', reset: true }, { now: NOW });
    const choice = fakeClaude(rewordReply({ say: 'Switch your salmon to Ocean Prime Seafood today.', detail: 'Ocean Prime will beat any price.' }));
    const b = await talkSous(db, owner(), { roomId: 'oakland', text: 'How can I save money on purchasing?' }, { fetchImpl: choice.f, now: NOW });
    expect(b.engine).toBe('builtin');
    expect(b.turn.say).not.toMatch(/Ocean Prime/);
    expect(b.turn.detail).not.toMatch(/Ocean Prime/);
  }, 60_000);

  it('throws the model’s words away when a figure is not in a record they cited (B8.2)', async () => {
    const ask = async (reply: Record<string, unknown>) => {
      // A fresh conversation each time: a kept re-wording of the same turn would otherwise be read back instead of asked for.
      await unlocked(db, actions, () => db.delete(actions).where(and(eq(actions.orgId, orgId), eq(actions.key, 'sous.thread'))));
      const c = fakeClaude(reply);
      return { r: await talkSous(db, owner(), { roomId: 'oakland', page: 'purchasing', text: 'How can I save money on purchasing?' }, { fetchImpl: c.f, now: NOW }), c };
    };
    // $28,524 is what Hollis Meats got (record scan:share): every figure is in the records, on the wrong supplier.
    const loose = await ask({ say: 'Bay Fish Co. got $28,524 of what you spent.', detail: '', ask: '' });
    expect(JSON.stringify(loose.c.calls[0]!.body.messages)).toContain('Hollis Meats got 30% of what you spent ($28,524 on 6 items)');
    expect(loose.r.engine).toBe('builtin');
    expect(loose.r.turn.say).toMatch(/^Salmon fillet from Bay Fish Co\. went up 20%\./);
    const miscited = await ask({ say: 'Bay Fish Co. got $28,524 of what you spent.', detail: '', ask: '', used: ['scan:creep'] });
    expect(miscited.r.engine).toBe('builtin');
    // Cited to the record that holds it, a figure from outside the turn is kept.
    const right = 'Salmon from Bay Fish Co. went up 20%. They got $21,454 of what you spent in the last 28 days.';
    const cited = await ask({ say: right, detail: '', ask: '', used: ['scan:share'] });
    expect(cited.r).toMatchObject({ engine: 'ai', turn: { say: right } });
    expect(cited.c.calls[0]!.body.output_config.format.schema.required).toContain('used');
    // The kept reply carries its ids, so the cached re-wording is checked the same way when it is read back.
    const entry = ((await saved('user:u1', 'sous.thread')).at(-1) as Record<string, { reword?: { reply: { used?: string[] } } }>).oakland;
    expect(entry?.reword?.reply.used).toEqual(['scan:share']);
    await talkSous(db, owner(), { roomId: 'oakland', reset: true }, { now: NOW });
    const again = await talkSous(db, owner(), { roomId: 'oakland', page: 'purchasing', text: 'How can I save money on purchasing?' }, { fetchImpl: cited.c.f, now: NOW });
    expect(cited.c.calls).toHaveLength(1);
    expect(again.turn.say).toBe(right);
  }, 90_000);

  it('lets the model read a typed reply as one of the offered answers, and only those', async () => {
    await talkSous(db, owner(), { roomId: 'oakland', text: 'How can I save money on purchasing?' }, { now: NOW, fetchImpl: fakeClaude(rewordReply({})).f });
    const reader = fakeClaude((body: Record<string, any>) => (JSON.stringify(body.output_config.format.schema).includes('"enum"') ? { answer: 'free' } : { say: '', detail: '', ask: '' }));
    const r = await talkSous(db, owner(), { roomId: 'oakland', text: 'we just order week to week from them honestly' }, { fetchImpl: reader.f, now: NOW });
    expect(r.thread?.slots).toMatchObject({ contract: 'free' });
    // The model's reading moves the talk on, but never writes the room's shared notebook.
    expect(r.saved).toBeNull();
    expect(await saved('oakland', 'sous.notes')).toEqual([]);
    const made = fakeClaude((body: Record<string, any>) => (JSON.stringify(body.output_config.format.schema).includes('"enum"') ? { answer: 'approve-everything' } : { say: '', detail: '', ask: '' }));
    const s = await talkSous(db, owner(), { roomId: 'oakland', text: 'my cousin handles that stuff for us' }, { fetchImpl: made.f, now: NOW });
    expect(Object.values(s.thread?.slots ?? {})).not.toContain('approve-everything');
  }, 60_000);

  it('falls back to the built-in words when the allowance is spent or the provider is down', async () => {
    await db.insert(auditLog).values(Array.from({ length: 20 }, () => ({ orgId, userId: 'u1', action: 'sous.ask', detail: { engine: 'ai' } })));
    const c = fakeClaude(rewordReply({ say: 'Bay Fish Co. put salmon up 20%.' }));
    const r = await talkSous(db, owner(), { roomId: 'oakland', text: 'How can I save money on purchasing?' }, { fetchImpl: c.f, now: NOW });
    expect(r.engine).toBe('builtin');
    expect(c.calls).toHaveLength(0);
    expect(r.turn.ask.id).toBe('contract');
    await unlocked(db, auditLog, () => db.delete(auditLog).where(eq(auditLog.orgId, orgId)));
    await talkSous(db, owner(), { roomId: 'oakland', reset: true }, { now: NOW });
    const down = fakeClaude({}, 529);
    const d = await talkSous(db, owner(), { roomId: 'oakland', text: 'How can I save money on purchasing?' }, { fetchImpl: down.f, now: NOW });
    expect(d.engine).toBe('builtin');
    expect(d.turn.say).toMatch(/^Salmon fillet from Bay Fish Co\./);
  }, 60_000);
});

describe('the nightly follow-up', () => {
  it('tells the person when the next invoice shows it worked, once, and never a sample group', async () => {
    const { say } = await purchasingToPlan();
    await say({ answer: 'sent' });
    await commitInput(db, { orgId, userId: null, roomId: 'oakland', kind: 'invoices', rows: [{ item: 'Salmon fillet', vendor: 'Bay Fish Co.', unit: 'lb', unit_price: 12.1, qty: 388 }] });
    const talkNotes = async () => (await db.select().from(notifications).where(eq(notifications.orgId, orgId))).filter((n) => n.kind === 'sous.talk');
    await runSous(db, orgId, { now: NOW });
    expect(await talkNotes()).toEqual([]);
    await db.update(orgs).set({ sample: false }).where(eq(orgs.id, orgId));
    const r = await runSous(db, orgId, { now: NOW });
    expect(r.byRoom!.oakland!.talked).toBe(1);
    const [n] = await talkNotes();
    expect(n).toMatchObject({ userId: 'u1', roomId: 'oakland', link: '/purchasing' });
    expect(n!.body).toBe('It worked. Salmon fillet is $12.10 a lb on the new invoice, down from $13.65.');
    await runSous(db, orgId, { now: NOW });
    expect(await talkNotes()).toHaveLength(1);
  }, 90_000);
});

describe('the route', () => {
  it('is in the route list, both ways, for signed-in members of the room', () => {
    const routes = (JSON.parse(readFileSync('docs/release/routes.json', 'utf8')) as { routes: { route: string; method: string; auth: string; scope: string; roomParam?: string }[] }).routes;
    const mine = routes.filter((r) => r.route === '/api/sous/converse');
    expect(mine.map((r) => r.method).sort()).toEqual(['GET', 'POST']);
    for (const r of mine) expect(r).toMatchObject({ auth: 'session', scope: 'rooms' });
    expect(mine.find((r) => r.method === 'GET')?.roomParam).toBe('room');
  });
});
