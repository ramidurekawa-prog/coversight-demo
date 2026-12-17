// The per-model eval behind docs/AI_MODELS.md. It runs Coversight's own
// grounded AI jobs on the sample group through each candidate model, with the
// app's real prompts and real figure checks, and reports for each model how
// often its reply was kept (passed every check), how long it took and how many
// tokens it used. A job moves to a cheaper model only if that model keeps as
// many replies as the one it replaces.
//
// It calls the real APIs, so it is skipped unless AI_EVAL=1 and spends money
// when it runs (about a dollar for the default candidates). Run it with:
//   AI_EVAL=1 ANTHROPIC_API_KEY=... [OPENAI_API_KEY=...] [GEMINI_API_KEY=...] \
//   [AI_EVAL_MODELS=claude-opus-5-5,claude-sonnet-5-5,openai:gpt-6.2-sol] \
//   [AI_EVAL_OUT=/tmp/ai-eval.json] pnpm vitest run tests/ai-eval.test.ts
// Keys are never printed or written to the results.
import { writeFileSync } from 'node:fs';

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { ask as crewAsk, runAgents } from '../server/agents/service';
import { askSous } from '../server/ai/sous';
import { overrideName, parseModel, type AiJob } from '../server/ai/models';
import { orgs, users } from '../server/db/schema';
import { createSampleOrg } from '../server/org';
import { readSpeech } from '../server/speak';
import { freshDb } from './helpers/db';

const ON = process.env.AI_EVAL === '1';
const NOW = new Date('2026-10-28T03:15:00Z');

const QUESTIONS = [
  'How did last week go?', 'What have we actually saved?', 'What should I fix first this week?', 'Is labor too high?',
  'Which dish should I reprice?', 'Why is food cost up?', 'What is the weather tomorrow?', 'How many covers do we expect tonight?',
];
const SAID = [
  'yesterday we did twelve thousand four hundred in sales, 310 covers, labor was 2,150 dollars for 88 hours',
  'got 4 cases of romaine at 32.50 a case and 2 cases of lemons at 41 from Bay Produce on the 2nd',
  'counted 18 pounds of salmon, 6 bottles of house red and 3 cases of fries',
  'we threw out 4 pounds of short rib and 2 quarts of aioli last night',
];

function candidates() {
  const listed = (process.env.AI_EVAL_MODELS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const all = listed.length ? listed : ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5',
    ...(process.env.OPENAI_API_KEY ? ['openai:gpt-6.2-sol'] : []), ...(process.env.GEMINI_API_KEY ? ['google:gemini-3.8-flash'] : [])];
  return all.filter((m) => parseModel(m));
}

/** Real fetch, counting which model each call went to and the tokens it used. */
function metered() {
  const seen: { model: string; input: number; output: number }[] = [];
  const f = (async (url: string | URL, init: RequestInit) => {
    const res = await fetch(url, init);
    const host = new URL(String(url)).host;
    const body = JSON.parse(String(init.body ?? '{}'));
    const copy = await res.clone().json().catch(() => ({} as Record<string, any>));
    const u = copy.usage ?? copy.usageMetadata ?? {};
    const model = host === 'api.anthropic.com' ? body.model : host === 'api.openai.com' ? `openai:${body.model}` : `google:${decodeURIComponent(String(url).split('/models/')[1]?.split(':')[0] ?? '')}`;
    seen.push({ model, input: Number(u.input_tokens ?? u.promptTokenCount ?? 0) + Number(u.cache_read_input_tokens ?? 0), output: Number(u.output_tokens ?? u.candidatesTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0) });
    return res;
  }) as unknown as typeof fetch;
  return { f, seen };
}

describe.skipIf(!ON)('which model keeps the most grounded answers (live, costs money)', () => {
  it('runs every candidate on Sous answers, Say it and the crew copilot', async () => {
    const db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Eval', email: 'eval@example.com' });
    const orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
    // Counted as a real group so the sample's small daily allowance doesn't stop the run. Nothing here is sent anywhere else.
    await db.update(orgs).set({ sample: false }).where(eq(orgs.id, orgId));
    await runAgents(db, orgId, { trigger: 'manual', now: NOW });
    const owner = { orgId, userId: 'u1', role: 'owner' as const, rooms: null };
    const rooms = ['oakland', 'berkeley', 'walnut'];
    const results: Record<string, unknown>[] = [];

    for (const cand of candidates()) {
      const jobs: AiJob[] = ['sous.ask', 'speak', 'agents.ask'];
      for (const j of jobs) process.env[overrideName(j)] = cand;
      const tally = (job: string) => ({ job, model: cand, cases: 0, kept: 0, onlyCandidate: 0, ms: [] as number[], input: 0, output: 0 });
      const rows = [tally('sous.ask'), tally('speak'), tally('agents.ask')];
      const run = async (row: ReturnType<typeof tally>, fn: (f: typeof fetch) => Promise<boolean>) => {
        const m = metered();
        const t = Date.now();
        const kept = await fn(m.f).catch(() => false);
        row.cases += 1; row.ms.push(Date.now() - t);
        // Kept by the candidate itself: every call went to it (no fallback to another model answered).
        const only = m.seen.length > 0 && m.seen.every((s) => s.model === cand);
        if (kept && only) row.kept += 1;
        if (only) row.onlyCandidate += 1;
        for (const s of m.seen) { row.input += s.input; row.output += s.output; }
      };
      for (const roomId of rooms) for (const question of QUESTIONS) {
        await run(rows[0]!, async (f) => (await askSous(db, owner, { roomId, question }, { fetchImpl: f, now: NOW })).engine === 'ai');
      }
      for (const text of SAID) await run(rows[1]!, async (f) => (await readSpeech(db, owner, { text, today: '2026-12-09' }, f)).engine === 'ai');
      for (const question of ['What should Oakland do first?', 'Where is labor over plan?', 'What changed in food cost?']) {
        await run(rows[2]!, async (f) => !!(await crewAsk(db, owner, { who: 'operator', question }, f)).phrased);
      }
      for (const j of jobs) delete process.env[overrideName(j)];
      for (const r of rows) {
        const sorted = [...r.ms].sort((a, b) => a - b);
        results.push({ job: r.job, model: r.model, cases: r.cases, kept: r.kept, keptRate: r.cases ? +(r.kept / r.cases).toFixed(3) : 0, medianMs: sorted[Math.floor(sorted.length / 2)] ?? null, inputTokens: r.input, outputTokens: r.output });
      }
    }
    console.table(results);
    if (process.env.AI_EVAL_OUT) writeFileSync(process.env.AI_EVAL_OUT, JSON.stringify({ at: new Date().toISOString(), results }, null, 1));
    expect(results.length).toBeGreaterThan(0);
  }, 3_600_000);
});
