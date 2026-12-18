// Say it on the server (server/speak.ts): the built-in reader always, Claude
// with a key, and every AI figure held to what was said.
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AI_DAILY } from '../server/ai/claude';
import type { Db } from '../server/db/client';
import { auditLog, inputs, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { readSpeech } from '../server/speak';
import { freshDb } from './helpers/db';
import { fakeClaude } from './helpers/fake-claude';

let db: Db;
let orgId: string;
const owner = () => ({ orgId, userId: 'u1' });
const today = '2026-12-09';
const said = 'yesterday we did twelve thousand four hundred in sales, 310 covers, labor was 2,150 dollars';

beforeEach(async () => {
  db = await freshDb();
  await db.insert(users).values({ id: 'u1', name: 'O', email: 'o@example.com' });
  orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
});
afterEach(() => { delete process.env.ANTHROPIC_API_KEY; });

describe('reading what was said', () => {
  it('with no key, the built-in reader answers; nothing is saved, the words are not kept', async () => {
    const c = fakeClaude({});
    const r = await readSpeech(db, owner(), { text: said, today }, c.f);
    expect(r).toMatchObject({ engine: 'rules', kind: 'days', rows: [{ date: '2026-12-08', sales: '12400', covers: '310', labor_cost: '2150' }] });
    expect(c.calls).toHaveLength(0);
    expect(await db.select().from(inputs).where(eq(inputs.orgId, orgId))).toHaveLength(0);
    const log = await db.select().from(auditLog).where(eq(auditLog.action, 'input.spoken'));
    expect(log).toHaveLength(1);
    expect(JSON.stringify(log)).not.toContain('twelve thousand');
  });

  it('with a key, Claude reads it, and a figure it made up is dropped and marked', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test-key';
    const c = fakeClaude({ kind: 'days', columns: ['date', 'sales', 'covers', 'labor_cost', 'labor_hours'], rows: [['2026-12-08', '12400', '310', '2150', '88']], unsure: [] });
    const r = await readSpeech(db, owner(), { text: said, today }, c.f);
    expect(r.engine).toBe('ai');
    expect(r.rows[0]).toMatchObject({ date: '2026-12-08', sales: '12400', covers: '310', labor_cost: '2150', labor_hours: '' });
    expect(r.unsure).toEqual([expect.objectContaining({ row: 1, k: 'labor_hours' })]);
    expect(c.calls[0]!.body.model).toBe('claude-sonnet-5-5'); // Say it's route (server/ai/models.ts)
    expect(JSON.stringify(await db.select().from(auditLog))).not.toContain('sk-test-key');
  });

  it('keeps the built-in arithmetic (a unit price from a total), and a date not said becomes today, marked', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test-key';
    const text = 'romaine 4 cases for 130 dollars';
    const c = fakeClaude({ kind: 'invoices', columns: ['item', 'unit', 'qty', 'unit_price', 'date'], rows: [['Romaine', 'case', '4', '32.5', '2026-11-02']], unsure: [] });
    const r = await readSpeech(db, owner(), { text, today, kind: 'invoices' }, c.f);
    expect(r.rows[0]).toMatchObject({ unit_price: '32.5', date: today });
    expect(r.unsure.map((u) => u.k)).toContain('date');
  });

  it('a refused key or a broken reply falls back to the built-in reader', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test-key';
    expect((await readSpeech(db, owner(), { text: said, today }, fakeClaude({}, 401).f)).engine).toBe('rules');
    expect((await readSpeech(db, owner(), { text: said, today }, fakeClaude('not json').f)).engine).toBe('rules');
  });

  it('a sample group’s AI reads stop at its allowance; the built-in reader carries on', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test-key';
    const c = fakeClaude({ kind: 'days', columns: ['date', 'sales'], rows: [['2026-12-08', '12400']], unsure: [] });
    for (let i = 0; i < AI_DAILY.speak.sample; i++) await readSpeech(db, owner(), { text: said, today }, c.f);
    expect((await readSpeech(db, owner(), { text: said, today }, c.f)).engine).toBe('rules');
    expect(c.calls).toHaveLength(AI_DAILY.speak.sample);
  });

  it('refuses empty or oversized words in plain language', async () => {
    await expect(readSpeech(db, owner(), { text: '  ', today })).rejects.toThrow(/Say or type/);
    await expect(readSpeech(db, owner(), { text: 'x'.repeat(4001), today })).rejects.toThrow(/Say or type/);
  });
});
