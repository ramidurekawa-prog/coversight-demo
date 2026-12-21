// Which model does which AI job (server/ai/models.ts), and how askClaude()
// (server/ai/claude.ts) routes a job: Claude by default, another provider only
// while a job is pointed at it and its key is set, and back to Claude whenever
// that provider fails.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { AI_MODEL, BRAIN_MODEL, aiConfigured, askClaude } from '../server/ai/claude';
import { AI_JOBS, aiRoutes, modelFor, overrideName, parseModel, routeFor, type AiJob } from '../server/ai/models';
import { orgs } from '../server/db/schema';
import type { ForGroup } from '../server/egress';
import { freshDb } from './helpers/db';

let group: ForGroup;
beforeAll(async () => {
  const db = await freshDb();
  const [org] = await db.insert(orgs).values({ name: 'Test group' }).returning({ id: orgs.id });
  group = { db, orgId: org!.id };
});

const ENV = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', ...Object.keys(AI_JOBS).map((j) => overrideName(j as AiJob))];
afterEach(() => { for (const k of ENV) delete process.env[k]; });

const schema = { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string' } } };
const ask = (job: AiJob, extra: Record<string, unknown> = {}) => ({ job, group, system: 'You answer.', schema, messages: [{ role: 'user' as const, content: 'Hello' }], ...extra });

/** One fake for every provider: records each call by host, answers each host with its own reply or status. */
function fakeAll(replies: { anthropic?: number; openai?: number | unknown; google?: number | unknown } = {}) {
  const calls: { host: string; body: Record<string, any>; headers: Headers }[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const f = (async (url: string | URL, init: { body: string; headers: HeadersInit }) => {
    const host = new URL(String(url)).host;
    const body = JSON.parse(init.body);
    calls.push({ host, body, headers: new Headers(init.headers) });
    if (host === 'api.anthropic.com') {
      if (replies.anthropic && replies.anthropic !== 200) return json({ type: 'error', error: { type: 'api_error', message: 'no' } }, replies.anthropic);
      return json({ id: 'msg', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text: JSON.stringify({ answer: `from ${body.model}` }) }], usage: { input_tokens: 1, output_tokens: 1 } });
    }
    if (host === 'api.openai.com') {
      if (typeof replies.openai === 'number') return json({ error: { message: 'no' } }, replies.openai);
      return json(replies.openai ?? { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ answer: 'from openai' }) }] }] });
    }
    if (typeof replies.google === 'number') return json({ error: { message: 'no' } }, replies.google);
    return json(replies.google ?? { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ answer: 'from google' }) }] } }] });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('the model for each job', () => {
  it('keeps Claude everywhere: Opus where people read it or a misread costs money, cheaper models for mechanical jobs', () => {
    expect(Object.fromEntries((Object.keys(AI_JOBS) as AiJob[]).map((j) => [j, routeFor(j).claude]))).toEqual({
      'sous.ask': AI_MODEL, 'sous.talk': AI_MODEL, 'sous.brief': AI_MODEL, 'extract': AI_MODEL, 'staff.coach': AI_MODEL,
      'mise.read': BRAIN_MODEL,
      'sous.reply': 'claude-haiku-5-5',
      'speak': 'claude-sonnet-5-5', 'agents.ask': 'claude-sonnet-5-5',
    });
    expect(AI_MODEL).toBe('claude-opus-5-5');
    expect(BRAIN_MODEL).toBe('claude-fable-5-2');
    expect(routeFor('extract').effort).toBe('medium');
    expect(routeFor('mise.read').effort).toBe('medium');
    for (const r of aiRoutes()) { expect(r.why.length).toBeGreaterThan(10); expect(r.other).toBeNull(); }
  });

  it('reads one setting per job, and ignores anything it cannot read', () => {
    expect(overrideName('sous.ask')).toBe('AI_MODEL_SOUS_ASK');
    expect(parseModel('openai:gpt-6.2-sol')).toEqual({ provider: 'openai', model: 'gpt-6.2-sol' });
    expect(parseModel('google:gemini-3.8-flash')).toEqual({ provider: 'google', model: 'gemini-3.8-flash' });
    expect(parseModel('claude-sonnet-5-5')).toEqual({ provider: 'anthropic', model: 'claude-sonnet-5-5' });
    for (const bad of ['', 'gpt-6.2-sol', 'mistral:large', 'openai:', 'openai:../../x', 'openai:a b']) expect(parseModel(bad)).toBeNull();
    process.env.AI_MODEL_SOUS_ASK = 'claude-sonnet-5-5';
    expect(routeFor('sous.ask')).toMatchObject({ claude: 'claude-sonnet-5-5', other: null });
    process.env.AI_MODEL_SPEAK = 'openai:gpt-6.2-sol';
    expect(routeFor('speak')).toMatchObject({ claude: 'claude-sonnet-5-5', other: { provider: 'openai', model: 'gpt-6.2-sol' } });
    // Shown as the other model only while its key is set.
    expect(modelFor('speak')).toBe('claude-sonnet-5-5');
    process.env.OPENAI_API_KEY = 'sk-openai-test';
    expect(modelFor('speak')).toBe('openai:gpt-6.2-sol');
    expect(JSON.stringify(aiRoutes())).not.toContain('sk-openai-test');
  });

  it('is configured for a job when that job can reach a model', () => {
    expect(aiConfigured('speak')).toBe(false);
    process.env.GEMINI_API_KEY = 'g-test';
    expect(aiConfigured('speak')).toBe(false); // a key alone points nothing at Google
    process.env.AI_MODEL_SPEAK = 'google:gemini-3.8-flash';
    expect(aiConfigured('speak')).toBe(true);
    expect(aiConfigured('sous.ask')).toBe(false);
    expect(aiConfigured()).toBe(false); // with no job: Claude's key, as before
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    expect(aiConfigured('sous.ask')).toBe(true);
    expect(aiConfigured()).toBe(true);
  });
});

describe('askClaude routes each job', () => {
  it('with no key at all, every job is off and nothing is sent', async () => {
    const c = fakeAll();
    expect(await askClaude(ask('sous.ask'), c.f)).toEqual({ ok: false, reason: 'off' });
    expect(c.calls).toHaveLength(0);
  });

  it('sends each job to its own Claude model and effort, and says which model answered', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const c = fakeAll();
    const r = await askClaude<{ answer: string }>(ask('speak'), c.f);
    expect(r).toEqual({ ok: true, data: { answer: 'from claude-sonnet-5-5' }, model: 'claude-sonnet-5-5' });
    expect(c.calls[0]!.body).toMatchObject({ model: 'claude-sonnet-5-5', output_config: { effort: 'low' }, fallbacks: 'default' });
    await askClaude(ask('extract'), c.f);
    expect(c.calls[1]!.body).toMatchObject({ model: AI_MODEL, output_config: { effort: 'medium' } });
    await askClaude(ask('mise.read'), c.f);
    expect(c.calls[2]!.body).toMatchObject({ model: BRAIN_MODEL, output_config: { effort: 'medium' } });
    // Haiku 5.5 has no server-side refusal fallback, so none is asked for.
    await askClaude(ask('sous.reply'), c.f);
    expect(c.calls[3]!.body.model).toBe('claude-haiku-5-5');
    expect(c.calls[3]!.body.fallbacks).toBeUndefined();
    expect(c.calls[3]!.headers.get('anthropic-beta') ?? '').not.toContain('server-side-fallback');
  });

  it('a job on a cheaper model that fails gets one more try on the default model', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    let n = 0;
    const base = fakeAll();
    const f = (async (url: string | URL, init: { body: string; headers: HeadersInit }) => (n++ === 0
      ? new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }), { status: 529, headers: { 'content-type': 'application/json' } })
      : base.f(url, init))) as unknown as typeof fetch;
    const r = await askClaude<{ answer: string }>(ask('speak'), f);
    expect(r).toMatchObject({ ok: true, model: AI_MODEL });
    // A refused key is not retried: the second model would be refused too.
    const bad = fakeAll({ anthropic: 401 });
    expect(await askClaude(ask('speak'), bad.f)).toMatchObject({ ok: false, reason: 'auth' });
    expect(bad.calls).toHaveLength(1);
  });

  it('runs a job on OpenAI only while it is pointed there and the key is set, and falls back to Claude', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.AI_MODEL_SOUS_ASK = 'openai:gpt-6.2-sol';
    const off = fakeAll();
    expect(await askClaude(ask('sous.ask'), off.f)).toMatchObject({ ok: true, model: AI_MODEL });
    expect(off.calls.map((x) => x.host)).toEqual(['api.anthropic.com']);

    process.env.OPENAI_API_KEY = 'sk-openai-test';
    const on = fakeAll();
    const r = await askClaude<{ answer: string }>(ask('sous.ask'), on.f);
    expect(r).toEqual({ ok: true, data: { answer: 'from openai' }, model: 'openai:gpt-6.2-sol' });
    expect(on.calls).toHaveLength(1);
    expect(on.calls[0]!.headers.get('authorization')).toBe('Bearer sk-openai-test');
    expect(on.calls[0]!.body).toMatchObject({ model: 'gpt-6.2-sol', reasoning: { effort: 'low' }, text: { format: { type: 'json_schema', schema } } });
    expect(on.calls[0]!.body.input[0]).toEqual({ role: 'system', content: 'You answer.' });

    for (const reply of [500, 429, { status: 'incomplete', output: [] }, { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] }, { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'not json' }] }] }]) {
      const down = fakeAll({ openai: reply });
      expect(await askClaude(ask('sous.ask'), down.f)).toMatchObject({ ok: true, model: AI_MODEL });
      expect(down.calls.map((x) => x.host)).toEqual(['api.openai.com', 'api.anthropic.com']);
    }
  });

  it('runs a job on Gemini the same way', async () => {
    process.env.AI_MODEL_AGENTS_ASK = 'google:gemini-3.8-flash';
    process.env.GEMINI_API_KEY = 'g-test';
    const on = fakeAll();
    const r = await askClaude<{ answer: string }>(ask('agents.ask', { messages: [{ role: 'user', content: [{ type: 'text', text: 'Facts' }, { type: 'text', text: 'Question' }] }] }), on.f);
    expect(r).toEqual({ ok: true, data: { answer: 'from google' }, model: 'google:gemini-3.8-flash' });
    expect(on.calls[0]!.headers.get('x-goog-api-key')).toBe('g-test');
    expect(on.calls[0]!.body).toMatchObject({ systemInstruction: { parts: [{ text: 'You answer.' }] }, contents: [{ role: 'user', parts: [{ text: 'Facts\n\nQuestion' }] }], generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema } });
    // Blocked, cut off or down: Claude answers if it has a key, else the caller's built-in path.
    for (const reply of [{ promptFeedback: { blockReason: 'SAFETY' } }, { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"ans' }] } }] }, 503]) {
      const down = fakeAll({ google: reply });
      expect(await askClaude(ask('agents.ask'), down.f)).toEqual({ ok: false, reason: 'off' });
    }
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    const back = fakeAll({ google: 503 });
    expect(await askClaude(ask('agents.ask'), back.f)).toMatchObject({ ok: true, model: 'claude-sonnet-5-5' });
  });

  it('keeps a photo or PDF on Claude, whatever the job is pointed at', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-test';
    process.env.OPENAI_API_KEY = 'sk-openai-test';
    process.env.AI_MODEL_EXTRACT = 'openai:gpt-6.2-sol';
    const c = fakeAll();
    const r = await askClaude(ask('extract', { messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'text', text: 'Read it' }] }] }), c.f);
    expect(r).toMatchObject({ ok: true, model: AI_MODEL });
    expect(c.calls.map((x) => x.host)).toEqual(['api.anthropic.com']);
  });
});

describe('one place names the models', () => {
  it('no app file names an AI model or calls a provider outside server/ai/models.ts and providers.ts', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const files: string[] = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx|js|jsx|mjs)$/.test(f)) files.push(p); } };
    for (const d of ['app', 'server', 'lib', 'components']) walk(d);
    const MODEL = /['"`](claude-(opus|sonnet|haiku|fable|mythos)[\w.-]*|gpt-\d[\w.-]*|gemini-\d[\w.-]*)['"`]/;
    const CALL = /new Anthropic\(|api\.openai\.com|generativelanguage\.googleapis\.com/;
    const own = new Set([join('server', 'ai', 'models.ts'), join('server', 'ai', 'providers.ts'), join('server', 'ai', 'claude.ts'),
      // The register of outside services names their hosts and calls none of them.
      join('lib', 'data', 'governance.js')]);
    const found = files.filter((f) => !own.has(f)).filter((f) => { const s = readFileSync(f, 'utf8'); return MODEL.test(s) || CALL.test(s); });
    expect(found).toEqual([]);
  });
});
