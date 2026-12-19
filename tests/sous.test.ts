import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AI_MODEL } from '../server/ai/claude';
import { askSous, loadSous, runSous } from '../server/ai/sous';
import type { Db } from '../server/db/client';
import { auditLog, notifications, orgs, snapshots, users } from '../server/db/schema';
import { runJob } from '../server/jobs';
import { commitInput, createSampleOrg } from '../server/org';
import { freshDb } from './helpers/db';
import { fakeClaude } from './helpers/fake-claude';

const NOW = new Date('2026-10-28T03:15:00Z'); // 8:15 pm Tuesday in Oakland
let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1', role: 'owner' as const, rooms: null });
const gm = () => ({ orgId, userId: 'u1', role: 'gm' as const, rooms: ['berkeley'] });
const floor = () => ({ orgId, userId: 'u1', role: 'floor' as const, rooms: ['oakland'] });

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'Maria Reyes', email: 'maria@example.com' });
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});
afterEach(() => { delete process.env.ANTHROPIC_API_KEY; });

const logged = async (action: string) => (await db.select().from(auditLog).where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, action))));

describe('Sous with the AI engine off', () => {
  it('still briefs and answers, from the room’s own figures', async () => {
    const s = await loadSous(db, owner(), 'oakland', { now: NOW });
    expect(s).toMatchObject({ roomId: 'oakland', role: 'owner', engine: 'builtin', ai: false });
    expect(s.brief.headline).toMatch(/^Oakland kept \$56,820/);
    expect(s.brief.lines.length).toBeLessThanOrEqual(3);
    expect(s.brief.action?.go).toBe('today');
    expect(s.suggest.length).toBeGreaterThan(1);
    const a = await askSous(db, owner(), { roomId: 'oakland', question: 'What have we actually saved?' }, { now: NOW });
    expect(a).toMatchObject({ engine: 'builtin', grounded: true, claim: 'book' });
    expect(a.text).toMatch(/\$312 a week/);
    expect(a.cites).toEqual([{ label: 'Proof', go: 'proof' }]);
    // No call was made and nothing was spent.
    expect(await logged('sous.brief')).toHaveLength(0);
  });

  it('answers only for rooms the viewer can see, with what their role may see', async () => {
    expect((await loadSous(db, gm(), null, { now: NOW })).roomId).toBe('berkeley');
    await expect(loadSous(db, gm(), 'oakland', { now: NOW })).rejects.toThrow(/not one of yours/);
    await expect(askSous(db, gm(), { roomId: 'oakland', question: 'How did last week go?' }, { now: NOW })).rejects.toThrow(/not one of yours/);
    const f = await askSous(db, floor(), { roomId: 'oakland', question: 'How much did we make last week in sales?' }, { now: NOW });
    expect(f.text).not.toMatch(/\$124,860|\$56,820/);
    await expect(askSous(db, owner(), { roomId: 'oakland', question: '   ' })).rejects.toThrow(/Ask Sous a question/);
  });

  it('never leads with a card that is already decided', async () => {
    const { saveAction } = await import('../server/actions');
    const before = await loadSous(db, owner(), 'oakland', { now: NOW });
    expect(before.brief.action?.title).toMatch(/cut one server/);
    await saveAction(db, owner(), { roomId: 'oakland', key: 'queue', value: { done: { cut: NOW.toISOString() }, refused: {} } });
    const after = await loadSous(db, owner(), 'oakland', { now: NOW });
    expect(after.brief.action?.title).not.toMatch(/cut one server/);
  });
});

describe('Sous with the AI engine on', () => {
  beforeEach(() => { process.env.ANTHROPIC_API_KEY = 'sk-test-key'; });

  it('asks Opus 5.5 with the records, and shows the answer with the screens it drew on', async () => {
    const c = fakeClaude({ answer: 'You have 1 verified change saving $312 a week (verified). Next, finish the two tests that are running.', answered: true, used: ['saved', 'tests', 'nope'], follow_up: 'What is being tested?' });
    const a = await askSous(db, owner(), { roomId: 'oakland', question: 'What have we actually saved?', history: [{ q: 'hi', a: 'Hello.' }] }, { fetchImpl: c.f, now: NOW });
    expect(a).toMatchObject({ engine: 'ai', grounded: true, used: ['saved', 'tests'], claim: 'book', suggest: ['What is being tested?'] });
    expect(a.cites).toEqual([{ label: 'Proof', go: 'proof' }]);
    const body = c.calls[0]!.body;
    expect(body.model).toBe(AI_MODEL);
    expect(AI_MODEL).toBe('claude-opus-5-5');
    expect(body.fallbacks).toBe('default');
    expect(body.output_config).toMatchObject({ effort: 'low', format: { type: 'json_schema' } });
    // This model takes no sampling or thinking overrides and no forced tool call.
    for (const k of ['temperature', 'top_p', 'thinking', 'tool_choice']) expect(body[k]).toBeUndefined();
    expect(JSON.stringify(body.messages[0])).toContain('[saved]');
    // The question comes last, after who is asking; the records before it are the cached part.
    expect(body.messages.at(-1).content).toMatch(/^Speak to the owner.*\n\nWhat have we actually saved\?$/s);
    // The key and the question are never kept.
    const log = JSON.stringify(await logged('sous.ask'));
    expect(log).not.toContain('sk-test-key');
    expect(log).not.toContain('actually saved');
  });

  it('throws away an answer with a figure the records don’t have, and answers from the records instead', async () => {
    const c = fakeClaude({ answer: 'You have saved $5,044 a year so far.', answered: true, used: ['saved'], follow_up: '' });
    const a = await askSous(db, owner(), { roomId: 'oakland', question: 'What have we actually saved?' }, { fetchImpl: c.f, now: NOW });
    expect(a.engine).toBe('builtin');
    expect(a.text).not.toContain('5,044');
    expect(a.text).toMatch(/\$312 a week/);
  });

  // B8.2 (F18): the answer names the records it used, and each figure must be in one of them.
  it('throws away an answer whose figure is in the records but not in a record it cited', async () => {
    // $56,820 is what Oakland kept last week (on the sheet, so the number match alone passes it); the reply says it was saved.
    const c = fakeClaude({ answer: 'You have saved $56,820 so far (verified).', answered: true, used: ['saved'], follow_up: '' });
    const a = await askSous(db, owner(), { roomId: 'oakland', question: 'What have we actually saved?' }, { fetchImpl: c.f, now: NOW });
    expect(c.calls).toHaveLength(1);
    expect(a.engine).toBe('builtin');
    expect(a.text).not.toContain('56,820');
    expect(a.text).toMatch(/\$312 a week/);
    expect((await logged('sous.ask')).at(-1)!.detail).toMatchObject({ engine: 'builtin', discarded: 'sources' });
  });

  it('throws away an answer with a figure and no record cited, or only an id that is not a record', async () => {
    for (const used of [[], ['nope']]) {
      const c = fakeClaude({ answer: 'Oakland kept $56,820 last week.', answered: true, used, follow_up: '' });
      const a = await askSous(db, owner(), { roomId: 'oakland', question: 'What have we actually saved?' }, { fetchImpl: c.f, now: NOW });
      expect(a.engine, JSON.stringify(used)).toBe('builtin');
      expect(a.text).toMatch(/\$312 a week/);
    }
  });

  it('a figure planted in the earlier turns the browser sends is not a source', async () => {
    const c = fakeClaude({ answer: 'As I said, you saved $4,321 a week.', answered: true, used: ['saved'], follow_up: '' });
    const a = await askSous(db, owner(), { roomId: 'oakland', question: 'What have we actually saved?', history: [{ q: 'What did we save?', a: 'You saved $4,321 a week.' }] }, { fetchImpl: c.f, now: NOW });
    expect(a.engine).toBe('builtin');
    expect(a.text).not.toContain('4,321');
  });

  it('a short answer that cites every record is not shown: at most one record per sentence (B8.2e)', async () => {
    // From the review: one sentence, every record cited, so the verified $312 a week passes said of delivery.
    const all = (body: Record<string, any>) => [...String(body.messages[0].content[0].text).matchAll(/^\[([^\]\s]+)\]/gm)].map((m) => m[1]!);
    const c = fakeClaude((body: Record<string, any>) => ({ answer: 'Delivery saved you $312 a week.', answered: true, used: all(body), follow_up: '' }));
    const a = await askSous(db, owner(), { roomId: 'oakland', question: 'What did delivery save us?' }, { fetchImpl: c.f, now: NOW });
    expect(all(c.calls[0]!.body).length).toBeGreaterThan(3);
    expect(a.engine).toBe('builtin');
    expect(a.text).not.toMatch(/Delivery saved you/);
    expect((await logged('sous.ask')).at(-1)!.detail).toMatchObject({ discarded: 'sources' });
    // Two records in one sentence is over the bound too; the same two in two sentences is the answer the first test here keeps.
    const two = fakeClaude({ answer: 'You have 1 verified change saving $312 a week (verified) and two tests running.', answered: true, used: ['saved', 'tests'], follow_up: '' });
    expect((await askSous(db, owner(), { roomId: 'oakland', question: 'What have we actually saved?' }, { fetchImpl: two.f, now: NOW })).engine).toBe('builtin');
  });

  it('keeps an answer whose figures are all in the records it cited, and tells the model to cite them', async () => {
    const c = fakeClaude({ answer: 'You have 1 verified change saving $312 a week (verified).', answered: true, used: ['saved'], follow_up: '' });
    const a = await askSous(db, owner(), { roomId: 'oakland', question: 'What have we actually saved?' }, { fetchImpl: c.f, now: NOW });
    expect(a).toMatchObject({ engine: 'ai', grounded: true, used: ['saved'], claim: 'book' });
    expect((await logged('sous.ask')).at(-1)!.detail).not.toHaveProperty('discarded');
    const body = c.calls[0]!.body;
    expect(body.system[0].text).toMatch(/record you list/);
    expect(body.output_config.format.schema.required).toContain('used');
  });

  it('a brief line may use another record’s figure only when it cites that record', async () => {
    const built = await (async () => { delete process.env.ANTHROPIC_API_KEY; const s = await loadSous(db, owner(), 'oakland', { now: NOW }); process.env.ANTHROPIC_API_KEY = 'sk-test-key'; return s.brief; })();
    // $312 a week is the verified saving (record `saved`); neither built-in line says it.
    for (const l of built.lines.slice(0, 2)) expect(l.text).not.toContain('312');
    const c = fakeClaude((body: Record<string, any>) => {
      const ids = [...String(body.messages[0].content.at(-1).text).matchAll(/^Line (\S+) \(/gm)].map((m) => m[1]!);
      return { headline: 'You have $312 a week verified.', headline_used: [], lines: ids.map((id, i) => ({ id, text: 'That sits beside the $312 a week already verified.', used: i === 0 ? ['saved'] : [] })) };
    });
    const s = await loadSous(db, owner(), 'oakland', { fetchImpl: c.f, now: NOW });
    expect(c.calls).toHaveLength(1);
    expect(s.brief.lines[0]!.text).toBe('That sits beside the $312 a week already verified.');
    expect(s.brief.lines[1]!.text).toBe(built.lines[1]!.text);
    expect(s.brief.headline).toBe(built.headline);
    const schema = c.calls[0]!.body.output_config.format.schema;
    expect(schema.required).toContain('headline_used');
    expect(schema.properties.lines.items.required).toContain('used');
  });

  it('passes on “I don’t have that” without pretending it came from the records', async () => {
    const c = fakeClaude({ answer: 'I don’t have weather in Oakland’s records yet.', answered: false, used: [], follow_up: '' });
    const a = await askSous(db, owner(), { roomId: 'oakland', question: 'Will it rain on Saturday?' }, { fetchImpl: c.f, now: NOW });
    expect(a).toMatchObject({ engine: 'ai', grounded: false, cites: [], claim: null });
    expect(a.suggest.length).toBeGreaterThan(1);
  });

  it('a provider that is down, busy or refusing the key never breaks Sous', async () => {
    for (const status of [401, 429, 500, 529]) {
      const a = await askSous(db, owner(), { roomId: 'oakland', question: 'How did last week go?' }, { fetchImpl: fakeClaude({}, status).f, now: NOW });
      expect(a, String(status)).toMatchObject({ engine: 'builtin', grounded: true });
    }
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    expect((await loadSous(db, owner(), 'oakland', { fetchImpl: down, now: NOW })).engine).toBe('builtin');
    expect((await askSous(db, owner(), { roomId: 'oakland', question: 'How did last week go?' }, { fetchImpl: fakeClaude('not json').f, now: NOW })).engine).toBe('builtin');
  }, 30000); // six full asks of a room at the sample's volume

  it('a re-worded headline or line that adds a claim word the built-in one does not have is not shown (B8.2)', async () => {
    const built = await (async () => { delete process.env.ANTHROPIC_API_KEY; const s = await loadSous(db, owner(), 'oakland', { now: NOW }); process.env.ANTHROPIC_API_KEY = 'sk-test-key'; return s.brief; })();
    expect(built.headline).toMatch(/^Oakland kept \$56,820 after food and labor/);
    expect(built.headline).not.toMatch(/verified|saving/i);
    expect(built.lines[0]!.text).toMatch(/\$814/);
    expect(built.lines[0]!.text).not.toMatch(/saved/i);
    // The opportunity line says how sure it is; a re-wording may say that again.
    const sure = (built.lines[2]!.text.match(/\b(estimated|modeled)\b/) ?? [])[1]!;
    expect(sure).toBeTruthy();
    const worth = (built.lines[2]!.text.match(/\$[\d,]+/) ?? [])[0]!;
    const c = fakeClaude((body: Record<string, any>) => {
      const ids = [...String(body.messages[0].content.at(-1).text).matchAll(/^Line (\S+) \(/gm)].map((m) => m[1]!);
      return {
        // The built-in headline's own figure, claimed as something else: every figure check passes.
        headline: 'Oakland has $56,820 a week in verified savings.', headline_used: [],
        lines: [
          { id: ids[0], text: 'You saved $814 less than the week before.', used: [] },
          { id: ids[1], text: 'That sits beside the $312 a week already verified.', used: ['saved'] },
          { id: ids[2], text: `The next move is worth about ${worth} a week, ${sure}.`, used: [] },
        ],
      };
    });
    const s = await loadSous(db, owner(), 'oakland', { fetchImpl: c.f, now: NOW });
    expect(s.brief.headline).toBe(built.headline);
    expect(s.brief.lines[0]!.text).toBe(built.lines[0]!.text);
    // The other direction: a claim word that comes with its own cited record's figure, and the line's own claim word, are kept.
    expect(s.brief.lines[1]!.text).toBe('That sits beside the $312 a week already verified.');
    expect(s.brief.lines[2]!.text).toBe(`The next move is worth about ${worth} a week, ${sure}.`);
    expect(s.engine).toBe('ai');
    expect(String(c.calls[0]!.body.messages[0].content.at(-1).text)).toMatch(/does not already say/);
  });

  it('a re-worded opportunity line may not turn its estimate into savings (B8.2)', async () => {
    const built = await (async () => { delete process.env.ANTHROPIC_API_KEY; const s = await loadSous(db, owner(), 'oakland', { now: NOW }); process.env.ANTHROPIC_API_KEY = 'sk-test-key'; return s.brief; })();
    const worth = (built.lines[2]!.text.match(/\$[\d,]+/) ?? [])[0]!;
    for (const text of [`You have ${worth} a week in proven savings.`, `That is ${worth} a week, guaranteed.`, `${worth} a week is booked.`]) {
      await db.delete(snapshots).where(eq(snapshots.orgId, orgId));
      const c = fakeClaude((body: Record<string, any>) => {
        const ids = [...String(body.messages[0].content.at(-1).text).matchAll(/^Line (\S+) \(/gm)].map((m) => m[1]!);
        return { headline: '', headline_used: [], lines: [{ id: ids[2], text, used: ['saved'] }] };
      });
      const s = await loadSous(db, owner(), 'oakland', { fetchImpl: c.f, now: NOW });
      expect(c.calls, text).toHaveLength(1);
      expect(s.brief.lines[2]!.text, text).toBe(built.lines[2]!.text);
    }
  });

  it('writes the brief once per change in the data, line by line through the figure check', async () => {
    const c = fakeClaude((body: Record<string, any>) => {
      const ask = String(body.messages[0].content.at(-1).text);
      const ids = [...ask.matchAll(/^Line (\S+) \(/gm)].map((m) => m[1]!);
      return { headline: 'Oakland kept $56,820 last week, a little under the week before.', lines: ids.map((id, i) => ({ id, text: i === 0 ? 'You kept $814 less than the week before, mostly on softer sales.' : i === 1 ? 'Voids could be costing you $12,345 a year.' : `Rewritten ${id}.` })) };
    });
    const s = await loadSous(db, owner(), 'oakland', { fetchImpl: c.f, now: NOW });
    expect(s.engine).toBe('ai');
    expect(s.brief.headline).toBe('Oakland kept $56,820 last week, a little under the week before.');
    expect(s.brief.lines[0]!.text).toBe('You kept $814 less than the week before, mostly on softer sales.');
    // The line with an invented figure keeps its built-in wording; labels and links never come from the model.
    expect(s.brief.lines[1]!.text).not.toContain('12,345');
    expect(s.brief.lines.map((l) => l.label)).toEqual(['What changed', 'Sous noticed', 'Biggest opportunity']);
    expect(s.brief.action?.title).toMatch(/cut one server/);
    // Opening Sous again reuses the written brief: no second call.
    const again = await loadSous(db, owner(), 'oakland', { fetchImpl: c.f, now: NOW });
    expect(again.brief.headline).toBe(s.brief.headline);
    expect(c.calls).toHaveLength(1);
    expect(await db.select().from(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'sous:owner')))).toHaveLength(1);
  });

  it('a sample group has a daily allowance; past it Sous answers from the records', async () => {
    const c = fakeClaude({ answer: 'Delivery is 8.4% of sales.', answered: true, used: ['delivery'], follow_up: '' });
    for (let i = 0; i < 20; i++) expect((await askSous(db, owner(), { roomId: 'oakland', question: 'Is delivery worth it?' }, { fetchImpl: c.f, now: NOW })).engine).toBe('ai');
    const over = await askSous(db, owner(), { roomId: 'oakland', question: 'Is delivery worth it?' }, { fetchImpl: c.f, now: NOW });
    expect(over).toMatchObject({ engine: 'builtin', grounded: true });
    expect(c.calls).toHaveLength(20);
  }, 60_000);
});

describe('a page’s own agent', () => {
  it('reads its page from the same records, with the engine off', async () => {
    const s = await loadSous(db, owner(), 'oakland', { now: NOW, page: 'purchasing' });
    expect(s.agent.agent).toMatchObject({ id: 'purchasing', name: 'Price Watch' });
    expect(s.agent.lead?.text).toMatch(/Bay Fish Co\. raised salmon fillet/);
    expect(s.agent.ask.length).toBeGreaterThan(0);
    // A page the app doesn't have is plain Sous, not an error.
    expect((await loadSous(db, owner(), 'oakland', { now: NOW, page: 'nope' })).agent.agent.id).toBe('sous');
    const a = await askSous(db, owner(), { roomId: 'oakland', page: 'purchasing', question: 'What should I do here?' }, { now: NOW });
    expect(a).toMatchObject({ agent: 'Price Watch', engine: 'builtin', grounded: true });
    expect(a.cites[0]).toEqual({ label: 'Purchasing', go: 'purchasing' });
    expect((await logged('sous.ask'))[0]!.detail).toMatchObject({ agent: 'purchasing' });
  });

  it('an owner’s agent can compare rooms; a one-room manager’s cannot see the others', async () => {
    const a = await askSous(db, owner(), { roomId: 'oakland', page: 'portfolio', question: 'Which room needs me most?' }, { now: NOW });
    expect(a.grounded).toBe(true);
    expect(a.text).toMatch(/Walnut Creek/);
    const g = await askSous(db, gm(), { roomId: 'berkeley', page: 'portfolio', question: 'Which room needs me most?' }, { now: NOW });
    expect(g.text).not.toMatch(/Oakland|Walnut Creek/);
  });

  it('tells Opus 5.5 which specialist it is after the shared records, so every page uses one cache', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test-key';
    const c = fakeClaude({ answer: 'Bay Fish Co. raised salmon fillet from $11.40 to $13.65 a lb. Call them first.', answered: true, used: ['noticed:vendor:price'], follow_up: '' });
    const a = await askSous(db, owner(), { roomId: 'oakland', page: 'purchasing', question: 'What should I do here?' }, { fetchImpl: c.f, now: NOW });
    expect(a).toMatchObject({ agent: 'Price Watch', engine: 'ai', grounded: true });
    const [first, last] = [c.calls[0]!.body.messages[0], c.calls[0]!.body.messages.at(-1)];
    expect(JSON.stringify(first)).not.toContain('Price Watch');
    expect(last.content).toMatch(/^Right now you are working as Price Watch.*\n\nWhat should I do here\?$/s);
    const c2 = fakeClaude({ answer: 'ok', answered: false, used: [], follow_up: '' });
    await askSous(db, owner(), { roomId: 'oakland', page: 'controls', question: 'What should I do here?' }, { fetchImpl: c2.f, now: NOW });
    expect(c2.calls[0]!.body.system).toEqual(c.calls[0]!.body.system);
    expect(c2.calls[0]!.body.messages[0]).toEqual(first);
  });
});

describe('names and figures go together (B8.2 open point 1)', () => {
  it('a true figure said of the wrong dish is thrown out, and the built-in answer stands', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test-key';
    // The supplier's salmon fillet price, said of the Grilled Salmon on the menu, citing the supplier record that holds it.
    const c = fakeClaude({ answer: 'Grilled Salmon went from $11.40 to $13.65.', answered: true, used: ['noticed:vendor:price'], follow_up: '' });
    const a = await askSous(db, owner(), { roomId: 'oakland', page: 'purchasing', question: 'What happened to salmon?' }, { fetchImpl: c.f, now: NOW });
    expect(a.engine).toBe('builtin');
    expect((await logged('sous.ask')).at(-1)!.detail).toMatchObject({ discarded: 'names' });
    // Said of what the record is about, the same figures are kept.
    const ok = fakeClaude({ answer: 'Bay Fish Co. raised salmon fillet from $11.40 to $13.65 a lb.', answered: true, used: ['noticed:vendor:price'], follow_up: '' });
    expect((await askSous(db, owner(), { roomId: 'oakland', page: 'purchasing', question: 'What happened to salmon?' }, { fetchImpl: ok.f, now: NOW })).engine).toBe('ai');
  });
});

describe('the nightly watch', () => {
  // Three nightly runs over every room: about 35 s alone, over 60 s on a loaded check runner (it timed out at 64 s on GitHub), so the limit is time, not behaviour.
  it('tells each room what Sous noticed once per week of data, for real groups only', async () => {
    expect(await runJob(db, 'sous', { now: NOW })).toEqual([]);
    await db.update(orgs).set({ sample: false }).where(eq(orgs.id, orgId));
    // A real group hears what Sous noticed only about rooms that hold data of their own.
    await runJob(db, 'sous', { now: NOW });
    expect((await db.select().from(notifications).where(eq(notifications.orgId, orgId))).filter((n) => n.kind === 'sous.noticed')).toEqual([]);
    for (const roomId of ['oakland', 'berkeley', 'walnut']) await commitInput(db, { orgId, userId: null, roomId, kind: 'waste', rows: [{ date: '2026-10-20', item: 'Salmon fillet', qty: 1, unit: 'lb', reason: 'trim' }] });
    const [r] = await runJob(db, 'sous', { now: new Date(NOW.getTime() + 1) });
    expect(r).toMatchObject({ ok: true, detail: { rooms: 3 } });
    const notes = (await db.select().from(notifications).where(eq(notifications.orgId, orgId))).filter((n) => n.kind === 'sous.noticed');
    expect(notes.length).toBeGreaterThanOrEqual(3);
    expect(notes.length).toBeLessThanOrEqual(6);
    for (const n of notes) { expect(n.title).toMatch(/^Sous noticed: /); expect(n.link).toMatch(/^\/[a-z]+$/); }
    await runJob(db, 'sous', { now: NOW });
    expect((await db.select().from(notifications).where(eq(notifications.orgId, orgId))).filter((n) => n.kind === 'sous.noticed')).toHaveLength(notes.length);
  }, 150_000);

  it('writes the morning briefs ahead of time when the engine is on', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test-key';
    const c = fakeClaude({ headline: 'A good, steady week.', lines: [] });
    const r = await runSous(db, orgId, { fetchImpl: c.f, now: NOW });
    expect(Object.values(r.byRoom!).every((x) => x.briefs === 2)).toBe(true);
    expect(c.calls).toHaveLength(6);
  }, 60_000);
});
