// The per-model eval behind docs/AI_MODELS.md. It runs every one of Coversight's
// AI jobs (the AI_JOBS table in server/ai/models.ts) on a private copy of the
// sample group through each candidate model, with the app's real prompts and its
// real checks, and reports per job and model:
//   - kept: how often the model's reply passed every check and was used
//     (a reply that fails is thrown away and Coversight's own words are shown);
//   - right: for the jobs with a known answer (Say it, photos, reading a typed
//     reply), how often the model got it right;
//   - median time, tokens and dollars at list price.
// A job moves to a cheaper model only if that model keeps as many replies and
// gets as many right as the one it replaces.
//
// Live (costs money, about $5 for the four Claude models; the summary prints the exact figure):
//   AI_EVAL=1 ANTHROPIC_API_KEY=... [OPENAI_API_KEY=...] [GEMINI_API_KEY=...] \
//   [AI_EVAL_MODELS=claude-opus-5-5,claude-sonnet-5-5,openai:gpt-6.2-sol] \
//   [AI_EVAL_OUT=/tmp/ai-eval.json] pnpm vitest run tests/ai-eval.test.ts
// or press "Run workflow" on the "AI eval" GitHub Action (.github/workflows/ai-eval.yml),
// which reads the keys from the repository's secrets.
// Dry run (no key, no cost): AI_EVAL=dry. Every request is built for real and
// sized, then answered "busy", so every job falls back to Coversight's own path.
// It checks the eval itself works and estimates what a live run costs.
// Keys are never printed or written to the results.
import { readFileSync, writeFileSync } from 'node:fs';

import { and, eq, like } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { ask as crewAsk, runAgents } from '../server/agents/service';
import { loadMise, thinkMise } from '../server/ai/mise';
import { overrideName, parseModel, type AiJob } from '../server/ai/models';
import { askSous, loadSous, talkSous } from '../server/ai/sous';
import { auditLog, memberships, orgs, snapshots, users } from '../server/db/schema';
import { extractRows } from '../server/extract';
import { createSampleOrg } from '../server/org';
import { staffCoach } from '../server/page/staff';
import { readSpeech } from '../server/speak';
import { freshDb } from './helpers/db';
import { unlocked } from './helpers/unlocked';

const MODE = process.env.AI_EVAL;
const DRY = MODE === 'dry';
const ON = MODE === '1' || DRY;
const NOW = new Date('2026-10-28T03:15:00Z');
const ROOMS = ['oakland', 'berkeley', 'walnut'];
const JOBS: AiJob[] = ['sous.ask', 'sous.brief', 'sous.talk', 'sous.reply', 'mise.read', 'speak', 'extract', 'staff.coach', 'agents.ask'];

const QUESTIONS = [
  'How did last week go?', 'What have we actually saved?', 'What should I fix first this week?', 'Is labor too high?',
  'Which dish should I reprice?', 'Why is food cost up?', 'What is the weather tomorrow?', 'How many covers do we expect tonight?',
];
/** What a manager said, and the figures in it that must come back as rows. */
const SAID: { text: string; figures: number[] }[] = [
  { text: 'yesterday we did twelve thousand four hundred in sales, 310 covers, labor was 2,150 dollars for 88 hours', figures: [12400, 310, 2150, 88] },
  { text: 'got 4 cases of romaine at 32.50 a case and 2 cases of lemons at 41 from Bay Produce on the 2nd', figures: [4, 32.5, 2, 41] },
  { text: 'counted 18 pounds of salmon, 6 bottles of house red and 3 cases of fries', figures: [18, 6, 3] },
  { text: 'we threw out 4 pounds of short rib and 2 quarts of aioli last night', figures: [4, 2] },
];
/** The printed invoice in tests/fixtures/eval-invoice.png: each line's first word, quantity and unit price. */
const INVOICE: [string, number, number][] = [['salmon', 40, 11.25], ['romaine', 4, 32.5], ['lemons', 2, 41], ['heavy', 12, 3.85], ['short', 25, 9.6]];
/** Typed replies the built-in matcher can't place, to Sous's purchasing questions, and the answer each means. */
const REPLIES: { q: 'contract' | 'keep'; text: string; means: string }[] = [
  { q: 'contract', text: 'we signed something with them last spring that runs through june', means: 'locked' },
  { q: 'contract', text: 'we just order whenever, nothing on paper', means: 'free' },
  { q: 'contract', text: 'they bill us what they pay plus ten percent', means: 'cost-plus' },
  { q: 'keep', text: 'honestly they have been solid for years', means: 'keep' },
  { q: 'keep', text: 'I would stay if they come back down', means: 'open' },
  { q: 'keep', text: 'we are already shopping around', means: 'move' },
];
/** List prices, dollars per million tokens: input, output, cache read (Anthropic, OpenAI and Google pricing pages, December 2026). */
const PRICE: Record<string, [number, number, number]> = {
  'claude-fable-5-2': [8, 40, 0.2], 'claude-opus-5-5': [4, 20, 0.2], 'claude-sonnet-5-5': [2, 10, 0.1], 'claude-haiku-5-5': [0.1, 0.5, 0.01],
  'openai:gpt-6.3-astra': [8, 40, 0.8], 'openai:gpt-6.2-sol': [2, 10, 0.2], 'openai:gpt-6.1-terra': [1, 5, 0.1], 'openai:gpt-6-luna': [0.1, 0.5, 0.01],
  'google:gemini-4-argon': [4, 20, 0.4], 'google:gemini-3.8-flash': [0.75, 3.75, 0.075],
};
/** Dry run only: a guess at reply length per job (tokens, thinking included), to price a live run. */
const GUESS_OUT: Record<string, number> = { 'sous.ask': 600, 'sous.brief': 900, 'sous.talk': 500, 'sous.reply': 150, 'mise.read': 1800, speak: 500, extract: 800, 'staff.coach': 400, 'agents.ask': 600 };

function candidates() {
  const listed = (process.env.AI_EVAL_MODELS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const all = listed.length ? listed : ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5',
    ...(process.env.OPENAI_API_KEY ? ['openai:gpt-6.2-sol'] : []), ...(process.env.GEMINI_API_KEY ? ['google:gemini-3.8-flash'] : [])];
  return all.filter((m) => parseModel(m));
}

const modelOf = (url: string, body: Record<string, any>) => {
  const host = new URL(url).host;
  return host === 'api.anthropic.com' ? String(body.model) : host === 'api.openai.com' ? `openai:${body.model}` : `google:${decodeURIComponent(url.split('/models/')[1]?.split(':')[0] ?? '')}`;
};

/** Fetch that notes which model each call went to and the tokens it used. In a dry run nothing leaves the machine: each request is sized and answered "busy". */
function metered() {
  const seen: { model: string; input: number; cached: number; output: number; chars: number }[] = [];
  const f = (async (url: string | URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body ?? '{}'));
    const model = modelOf(String(url), body);
    if (DRY) {
      seen.push({ model, input: 0, cached: 0, output: 0, chars: String(init.body ?? '').length });
      return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'dry run' } }), { status: 529, headers: { 'content-type': 'application/json' } });
    }
    const res = await fetch(url, init);
    const copy = await res.clone().json().catch(() => ({} as Record<string, any>));
    const u = copy.usage ?? copy.usageMetadata ?? {};
    const cached = Number(u.cache_read_input_tokens ?? u.input_tokens_details?.cached_tokens ?? u.cachedContentTokenCount ?? 0);
    const input = Number(u.input_tokens ?? u.promptTokenCount ?? 0) + Number(u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ? cached : 0);
    seen.push({ model, input, cached, chars: 0, output: Number(u.output_tokens ?? u.candidatesTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0) });
    return res;
  }) as unknown as typeof fetch;
  return { f, seen };
}

const numbersIn = (rows: unknown) => JSON.stringify(rows).replace(/(\d),(\d{3})/g, '$1$2').match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];

type Row = { job: AiJob; model: string; cases: number; kept: number; graded: number; right: number; ms: number[]; input: number; cached: number; output: number; chars: number; calls: number };

describe.skipIf(!ON)('which model does each AI job best (live costs money; AI_EVAL=dry costs nothing)', () => {
  it('runs every AI job through every candidate model', async () => {
    const db = await freshDb();
    await db.insert(users).values({ id: 'u1', name: 'Eval', email: 'eval@example.com' });
    const orgId = (await createSampleOrg(db, { ownerId: 'u1' })).id;
    // Counted as a real group so the sample's small daily allowance doesn't stop the run. Nothing here is sent anywhere else.
    await db.update(orgs).set({ sample: false }).where(eq(orgs.id, orgId));
    await runAgents(db, orgId, { trigger: 'manual', now: NOW });
    const keys = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'] as const;
    const had = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    if (DRY) for (const k of keys) process.env[k] = 'dry-run-no-key';
    if (!process.env.ANTHROPIC_API_KEY) throw new Error('A live run needs ANTHROPIC_API_KEY (or run AI_EVAL=dry).');
    await thinkMise(db, orgId, { now: NOW });
    const photo = { name: 'invoice.png', type: 'image/png', kind: 'invoices', data: readFileSync(new URL('./fixtures/eval-invoice.png', import.meta.url)).toString('base64') };
    const rows: Row[] = [];

    let n = 0;
    for (const cand of candidates()) {
      // A fresh person per model and no kept AI text, so nothing one model wrote is reused for the next.
      const userId = `eval-${++n}`;
      await db.insert(users).values({ id: userId, name: 'Eval', email: `${userId}@example.com` });
      await db.insert(memberships).values({ orgId, userId, role: 'owner', rooms: null });
      await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), like(snapshots.kind, 'sous:%')));
      await db.delete(snapshots).where(and(eq(snapshots.orgId, orgId), eq(snapshots.kind, 'mise')));
      await unlocked(db, auditLog, () => db.delete(auditLog).where(eq(auditLog.orgId, orgId)));
      const v = { orgId, userId, role: 'owner' as const, rooms: null };
      for (const j of JOBS) process.env[overrideName(j)] = cand;
      const row = (job: AiJob): Row => ({ job, model: cand, cases: 0, kept: 0, graded: 0, right: 0, ms: [], input: 0, cached: 0, output: 0, chars: 0, calls: 0 });
      const by = Object.fromEntries(JOBS.map((j) => [j, row(j)])) as Record<AiJob, Row>;
      /** One case: kept counts only when the reply came from the candidate itself (not a fallback to another model). */
      const run = async (r: Row, fn: (f: typeof fetch) => Promise<{ kept: boolean; right?: boolean }>) => {
        const m = metered();
        const t = Date.now();
        const out = await fn(m.f).catch(() => ({ kept: false, right: undefined as boolean | undefined }));
        r.cases += 1; r.ms.push(Date.now() - t);
        const mine = m.seen.filter((s) => s.model === cand);
        const only = m.seen.length > 0 && mine.length === m.seen.length;
        if (out.kept && only) r.kept += 1;
        if (out.right !== undefined) { r.graded += 1; if (out.right && only) r.right += 1; }
        for (const s of mine) { r.input += s.input; r.cached += s.cached; r.output += s.output; r.chars += s.chars; r.calls += 1; }
      };

      for (const roomId of ROOMS) {
        for (const question of QUESTIONS) await run(by['sous.ask'], async (f) => ({ kept: (await askSous(db, v, { roomId, question }, { fetchImpl: f, now: NOW })).engine === 'ai' }));
        await run(by['sous.brief'], async (f) => ({ kept: (await loadSous(db, v, roomId, { fetchImpl: f, now: NOW })).engine === 'ai' }));
        await run(by['mise.read'], async (f) => ({ kept: (await loadMise(db, v, roomId, { fetchImpl: f, now: NOW })).engine === 'ai' }));
        await run(by['staff.coach'], async (f) => ({ kept: (await staffCoach(db, v, { room: roomId }, f)).by === 'claude' }));
      }
      // A conversation on each of two areas, every turn re-worded by the model.
      for (const [roomId, page, lines] of [['oakland', 'purchasing', ['How can I save money on purchasing?', { answer: 'free' }, 'yes, keep them', 'yes, Pacific Seafood', 'yes, do that']], ['berkeley', 'labour', ['How do I cut labor?', 'what would you do first?']]] as const) {
        await talkSous(db, v, { roomId, page, reset: true }, { now: NOW });
        for (const said of lines) await run(by['sous.talk'], async (f) => ({ kept: (await talkSous(db, v, { roomId, page, ...(typeof said === 'string' ? { text: said } : said) }, { fetchImpl: f, now: NOW }) as { turn: { engine?: string } }).turn.engine === 'ai' }));
      }
      // Reading a typed reply: the conversation is taken to the question, then the reply is typed. Right = the answer it means.
      for (const c of REPLIES) {
        const say = (b: Record<string, unknown>, f?: typeof fetch) => talkSous(db, v, { roomId: 'oakland', page: 'purchasing', ...b }, { fetchImpl: f, now: NOW }) as Promise<{ thread: { slots?: Record<string, string> } | null }>;
        await say({ reset: true });
        await say({ text: 'How can I save money on purchasing?' });
        if (c.q === 'keep') await say({ answer: 'free' });
        await run(by['sous.reply'], async (f) => {
          const slot = (await say({ text: c.text }, f)).thread?.slots?.[c.q];
          return { kept: slot != null, right: slot === c.means };
        });
      }
      // Say it: right = every figure said came back in the rows.
      for (const s of SAID) {
        await run(by.speak, async (f) => {
          const out = await readSpeech(db, v, { text: s.text, today: '2026-12-09' }, f);
          const got = numbersIn(out.rows);
          return { kept: out.engine === 'ai', right: out.engine === 'ai' && s.figures.every((x) => got.includes(x)) };
        });
      }
      // A photo of a printed invoice, read twice: right = every line's quantity and price read exactly.
      for (let i = 0; i < 2; i++) {
        await run(by.extract, async (f) => {
          const out = await extractRows(db, v, photo, f) as { rows: Record<string, string>[] };
          const line = (w: string) => out.rows.find((r) => String(r.item ?? '').toLowerCase().startsWith(w));
          const ok = INVOICE.every(([w, qty, price]) => { const r = line(w); return !!r && Number(r.qty) === qty && Number(String(r.unit_price).replace(/[$,]/g, '')) === price; });
          return { kept: out.rows.length > 0, right: ok };
        });
      }
      // Questions the copilot has facts for (anything else gets its fixed help line, with no model call).
      for (const question of ['What should Oakland do first?', 'Is our data fresh?', 'What have we saved?', 'Why is a test stuck?']) {
        await run(by['agents.ask'], async (f) => ({ kept: !!(await crewAsk(db, v, { who: 'operator', question }, f)).phrased }));
      }
      for (const j of JOBS) delete process.env[overrideName(j)];
      rows.push(...JOBS.map((j) => by[j]));
    }
    for (const k of keys) { if (had[k] === undefined) delete process.env[k]; else process.env[k] = had[k]; }

    const results = rows.map((r) => {
      const [pin, pout, pcache] = PRICE[r.model] ?? [0, 0, 0];
      // A dry run has no usage: input from the request's size (about 3.5 characters a token), output guessed per job.
      const input = DRY ? Math.round(r.chars / 3.5) : r.input;
      const output = DRY ? r.calls * (GUESS_OUT[r.job] ?? 500) : r.output;
      const dollars = ((input - r.cached) * pin + r.cached * pcache + output * pout) / 1e6;
      const sorted = [...r.ms].sort((a, b) => a - b);
      return {
        job: r.job, model: r.model, cases: r.cases, calls: r.calls,
        keptRate: DRY ? null : r.cases ? +(r.kept / r.cases).toFixed(3) : 0,
        rightRate: DRY || !r.graded ? null : +(r.right / r.graded).toFixed(3),
        medianMs: DRY ? null : sorted[Math.floor(sorted.length / 2)] ?? null,
        inputTokens: input, outputTokens: output, dollars: +dollars.toFixed(4), estimated: DRY,
      };
    });
    const total = +results.reduce((s, r) => s + r.dollars, 0).toFixed(2);
    console.table(results);
    console.log(`${DRY ? 'Estimated cost of a live run' : 'Cost of this run'}: $${total}`);
    if (process.env.AI_EVAL_OUT) writeFileSync(process.env.AI_EVAL_OUT, JSON.stringify({ at: new Date().toISOString(), dry: DRY, total, results }, null, 1));
    // Every job ran every case for every model; in a dry run every job reached the model (nothing skipped it).
    for (const r of results) expect(r.cases, `${r.job} on ${r.model}`).toBeGreaterThan(0);
    if (DRY) for (const r of results) if (!(r.job === 'extract' && !r.model.startsWith('claude-'))) expect(r.calls, `${r.job} on ${r.model} never asked the model`).toBeGreaterThan(0);
  }, 3_600_000);
});
