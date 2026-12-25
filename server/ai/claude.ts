// The one AI engine. Every AI feature in Coversight (Sous, the brief, photo
// reading, the crew's copilots) calls Claude through askClaude() and nowhere
// else, so the model, the key handling, the daily allowance and the failure
// words live in one place.
//
// It is a placeholder that switches on with a key: with no ANTHROPIC_API_KEY
// every caller gets { ok: false, reason: 'off' } and uses its built-in path,
// so the product works the same with the provider off or down. The key is
// read from the environment and never logged, returned or stored.
import Anthropic from '@anthropic-ai/sdk';
import { and, eq, gt, inArray, sql } from 'drizzle-orm';

import type { Db } from '../db/client';
import { auditLog, orgs } from '../db/schema';

import { AI_MODEL, BRAIN_MODEL, hasKey, jobConfigured, routeFor, type AiJob } from './models';
import { askGemini, askOpenAI, textTurns } from './providers';
import { aiAllowed, noteEgress, type ForGroup } from '../egress';

// Which model does which job lives in ./models.ts; these stay exported here for the callers that name them.
export { AI_MODEL, BRAIN_MODEL };

/** True when AI can run: for a job, when its model's provider (or Claude, its fallback) has a key; else when Claude has one. */
export const aiConfigured = (job?: AiJob) => (job ? jobConfigured(job) : hasKey('anthropic'));

export type AiFailure = 'off' | 'auth' | 'busy' | 'unreachable' | 'declined' | 'unreadable' | 'error';
/** On success, `model` is the model that answered (another provider's as 'openai:<id>' or 'google:<id>'). */
export type AiResult<T> = { ok: true; data: T; model: string } | { ok: false; reason: AiFailure; status?: number };

type AskRequest = {
  /** Who Claude is here and the rules it works under. Kept stable so it caches. */
  system: string;
  /** The turns so far, ending with the user's. */
  messages: Anthropic.Beta.BetaMessageParam[];
  /** The shape of the answer. Claude's reply is constrained to it. */
  schema: Record<string, unknown>;
  maxTokens?: number;
  /** How hard to think. Quick answers run at low; reading a document at medium. */
  effort?: 'low' | 'medium' | 'high';
  timeoutMs?: number;
  /** Which job this is (./models.ts): picks the model, the effort and any other provider. Required, so no call names a model of its own. */
  job: AiJob;
  /** Whose data this carries: the owner's AI choice is checked and the send is logged for that group (server/egress.ts). */
  group: ForGroup;
};

/** Failures worth one more try on the default model: the cheaper model was busy, down or wrote something unreadable. */
const RETRY: AiFailure[] = ['busy', 'unreachable', 'unreadable', 'error'];
/** Models that take the server-side refusal fallback (Claude Haiku 5.5 has none). */
const FALLS_BACK = /^claude-(fable|mythos|opus|sonnet)-5/;

/**
 * One question to Claude, answered as JSON in the given shape. Never throws:
 * a missing key, a refused key, a busy or unreachable provider and an
 * unreadable reply all come back as a reason the caller turns into its own
 * plain words or its built-in fallback. An owner who said no to AI gets
 * 'off' too: nothing of the group's is sent.
 */
export async function askClaude<T>(req: AskRequest, fetchImpl?: typeof fetch): Promise<AiResult<T>> {
  const route = routeFor(req.job);
  if (!hasKey('anthropic') && !(route.other && hasKey(route.other.provider))) return { ok: false, reason: 'off' };
  if (!(await aiAllowed(req.group.db, req.group.orgId))) return { ok: false, reason: 'off' };
  const sent = JSON.stringify(req.messages);
  const effort = req.effort ?? route.effort;
  // Another provider first, only when the job is pointed at it, its key is set and the request is text. Any failure
  // (a refusal included) runs the job on Claude instead, so the provider being off or down changes nothing.
  if (route.other && hasKey(route.other.provider)) {
    const turns = textTurns(req.messages);
    if (turns) {
      const ask = route.other.provider === 'openai' ? askOpenAI : askGemini;
      const r = await ask<T>(route.other.model, { system: req.system, turns, schema: req.schema, maxTokens: req.maxTokens ?? 4000, effort, timeoutMs: req.timeoutMs ?? 45_000 }, fetchImpl);
      await noteEgress(req.group, route.other.provider, req.job, sent, r.ok);
      if (r.ok) return r;
    }
  }
  const model = route.claude;
  if (!hasKey('anthropic')) return { ok: false, reason: 'off' };
  const r = await askAnthropic<T>(req, model, effort, fetchImpl);
  await noteEgress(req.group, 'anthropic', req.job, sent, r.ok);
  // A job on a cheaper model that fails gets one more try on the default model before the caller's built-in path.
  if (!r.ok && model !== AI_MODEL && RETRY.includes(r.reason)) {
    const again = await askAnthropic<T>(req, AI_MODEL, effort, fetchImpl);
    await noteEgress(req.group, 'anthropic', req.job, sent, again.ok);
    return again;
  }
  return r;
}

async function askAnthropic<T>(req: AskRequest, model: string, effort: 'low' | 'medium' | 'high', fetchImpl?: typeof fetch): Promise<AiResult<T>> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { ok: false, reason: 'off' };
  const client = new Anthropic({ apiKey: key, maxRetries: fetchImpl ? 0 : 1, timeout: req.timeoutMs ?? 45_000, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  try {
    const res = await client.beta.messages.create({
      model,
      max_tokens: req.maxTokens ?? 4000,
      // If the model declines a request on policy grounds, the API retries it on its default fallback model.
      ...(FALLS_BACK.test(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
      output_config: { effort, format: { type: 'json_schema', schema: req.schema } },
      messages: req.messages,
    });
    if (res.stop_reason === 'refusal') return { ok: false, reason: 'declined' };
    const text = res.content.find((b) => b.type === 'text')?.text;
    if (!text || res.stop_reason === 'max_tokens') return { ok: false, reason: 'unreadable' };
    try {
      return { ok: true, data: JSON.parse(text) as T, model: res.model || model };
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return { ok: false, reason: 'auth', status: err.status };
    if (err instanceof Anthropic.RateLimitError) return { ok: false, reason: 'busy', status: 429 };
    if (err instanceof Anthropic.APIConnectionError) return { ok: false, reason: 'unreachable' };
    if (err instanceof Anthropic.APIError) return { ok: false, reason: err.status === 529 ? 'busy' : 'error', status: err.status };
    return { ok: false, reason: 'error' };
  }
}

/** AI calls a group may make in 24 hours, by feature. A sample visitor gets a taste, a real group a working allowance. */
export const AI_DAILY = {
  ask: { sample: 20, real: 500, actions: ['sous.ask', 'agents.ask', 'sous.talk'] },
  brief: { sample: 12, real: 200, actions: ['sous.brief'] },
  mise: { sample: 6, real: 60, actions: ['mise.read'] },
  /** Reading what someone said into rows (server/speak.ts). The built-in reader takes over once it's used up. */
  speak: { sample: 20, real: 400, actions: ['input.spoken'] },
  hear: { sample: 20, real: 400, actions: ['input.heard'] },
} as const;

/** True while this group still has allowance for the feature today. Counted from the audit log, so it needs no table of its own. */
export async function aiAllowance(db: Db, orgId: string, feature: keyof typeof AI_DAILY) {
  const spec = AI_DAILY[feature];
  const [org] = await db.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
  const [used] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLog)
    .where(and(eq(auditLog.orgId, orgId), inArray(auditLog.action, [...spec.actions]), gt(auditLog.at, new Date(Date.now() - 864e5)), sql`${auditLog.detail}->>'engine' = 'ai'`));
  return (used?.n ?? 0) < (org?.sample ? spec.sample : spec.real);
}
