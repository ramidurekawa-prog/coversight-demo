// Other providers for askClaude() (./claude.ts): OpenAI and Google, each a
// placeholder that runs only when its key is set and a job is pointed at it
// (./models.ts). Plain HTTP, no SDK: a failure of any kind comes back as a
// reason, and askClaude() then runs the job on its Claude model.
//
// Only text jobs go to another provider. A job that sends a photo or PDF
// stays on Claude, whose document reading the extract route is built on.
import type Anthropic from '@anthropic-ai/sdk';

import type { AiFailure, AiResult } from './claude';
import { keyFor, type Effort } from './models';

type Turn = { role: 'user' | 'assistant' | 'system'; text: string };
export type OtherRequest = { system: string; turns: Turn[]; schema: Record<string, unknown>; maxTokens: number; effort: Effort; timeoutMs: number };

/** The request's turns as plain text, or null when any part is not text (an image, a document). */
export function textTurns(messages: Anthropic.Beta.BetaMessageParam[]): Turn[] | null {
  const out: Turn[] = [];
  for (const m of messages) {
    if (typeof m.content === 'string') { out.push({ role: m.role, text: m.content }); continue; }
    const parts: string[] = [];
    for (const b of m.content ?? []) {
      if (b.type !== 'text') return null;
      parts.push(b.text);
    }
    out.push({ role: m.role, text: parts.join('\n\n') });
  }
  return out;
}

const byStatus = (status: number): AiFailure => (status === 401 || status === 403 ? 'auth' : status === 429 || status === 503 || status === 529 ? 'busy' : 'error');

function parse<T>(text: string | null | undefined): AiResult<T> | null {
  if (!text) return null;
  try { return { ok: true, data: JSON.parse(text) as T, model: '' }; } catch { return null; }
}

async function post(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, fetchImpl: typeof fetch) {
  try {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    let json: Record<string, any> | null = null;
    try { json = await res.json() as Record<string, any>; } catch { json = null; }
    return { status: res.status, json };
  } catch {
    return { status: 0, json: null };
  }
}

/** OpenAI's Responses API with a JSON-schema reply. */
export async function askOpenAI<T>(model: string, req: OtherRequest, fetchImpl: typeof fetch = fetch): Promise<AiResult<T>> {
  const { status, json } = await post('https://api.openai.com/v1/responses', { authorization: `Bearer ${keyFor('openai')}` }, {
    model,
    input: [{ role: 'system', content: req.system }, ...req.turns.map((t) => ({ role: t.role, content: t.text }))],
    text: { format: { type: 'json_schema', name: 'reply', schema: req.schema, strict: false } },
    reasoning: { effort: req.effort },
    max_output_tokens: req.maxTokens,
  }, req.timeoutMs, fetchImpl);
  if (status === 0) return { ok: false, reason: 'unreachable' };
  if (status !== 200 || !json) return { ok: false, reason: byStatus(status), status };
  const parts = (Array.isArray(json.output) ? json.output : []).flatMap((o: any) => (o?.type === 'message' && Array.isArray(o.content) ? o.content : []));
  if (parts.some((p: any) => p?.type === 'refusal')) return { ok: false, reason: 'declined' };
  if (json.status && json.status !== 'completed') return { ok: false, reason: 'unreadable' };
  const r = parse<T>(parts.filter((p: any) => p?.type === 'output_text').map((p: any) => String(p.text ?? '')).join(''));
  return r ? { ...r, model: `openai:${model}` } as AiResult<T> : { ok: false, reason: 'unreadable' };
}

/** Google's Gemini API (generateContent) with a JSON-schema reply. */
export async function askGemini<T>(model: string, req: OtherRequest, fetchImpl: typeof fetch = fetch): Promise<AiResult<T>> {
  const { status, json } = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': keyFor('google') }, {
    systemInstruction: { parts: [{ text: req.system }] },
    contents: req.turns.map((t) => ({ role: t.role === 'assistant' ? 'model' : 'user', parts: [{ text: t.text }] })), // a mid-conversation system note goes as the person's turn
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: req.schema, maxOutputTokens: req.maxTokens },
  }, req.timeoutMs, fetchImpl);
  if (status === 0) return { ok: false, reason: 'unreachable' };
  if (status !== 200 || !json) return { ok: false, reason: byStatus(status), status };
  if (json.promptFeedback?.blockReason) return { ok: false, reason: 'declined' };
  const c = Array.isArray(json.candidates) ? json.candidates[0] : null;
  const finish = String(c?.finishReason ?? '');
  if (/SAFETY|RECITATION|PROHIBITED|BLOCKLIST|SPII/.test(finish)) return { ok: false, reason: 'declined' };
  if (finish && finish !== 'STOP') return { ok: false, reason: 'unreadable' };
  const r = parse<T>((Array.isArray(c?.content?.parts) ? c.content.parts : []).map((p: any) => String(p?.text ?? '')).join(''));
  return r ? { ...r, model: `google:${model}` } as AiResult<T> : { ok: false, reason: 'unreadable' };
}
