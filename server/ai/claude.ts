// The one AI engine. Every AI feature in Coversight (Sous, the brief, photo
// reading, the crew's copilots) calls Claude through askClaude() and nowhere
// else, so the model, the key handling, the daily allowance and the failure
// words live in one place.
//
// It is a placeholder that switches on with a key: with no ANTHROPIC_API_KEY
// every caller gets { ok: false, reason: 'off' } and uses its built-in path,
// so the product works the same with the provider off or down. The key is
// read from the environment and never logged, returned or stored.
import { randomUUID } from 'node:crypto';

import Anthropic from '@anthropic-ai/sdk';

import { and, eq, gt, inArray, lte, sql } from 'drizzle-orm';

import type { Db } from '../db/client';
import { auditLog, orgs, verifications } from '../db/schema';

import { AI_MODEL, BRAIN_MODEL, hasKey, jobConfigured, routeFor, type AiJob } from './models';
import { askGemini, askOpenAI, textTurns } from './providers';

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
};

/** Failures worth one more try on the default model: the cheaper model was busy, down or wrote something unreadable. */
const RETRY: AiFailure[] = ['busy', 'unreachable', 'unreadable', 'error'];
/** Models that take the server-side refusal fallback (Claude Haiku 5.5 has none). */
const FALLS_BACK = /^claude-(fable|mythos|opus|sonnet)-5/;

/**
 * One question to Claude, answered as JSON in the given shape. Never throws:
 * a missing key, a refused key, a busy or unreachable provider and an
 * unreadable reply all come back as a reason the caller turns into its own
 * plain words or its built-in fallback.
 */
export async function askClaude<T>(req: AskRequest, fetchImpl?: typeof fetch): Promise<AiResult<T>> {
  const route = routeFor(req.job);
  const effort = req.effort ?? route.effort;
  // Another provider first, only when the job is pointed at it, its key is set and the request is text. Any failure
  // (a refusal included) runs the job on Claude instead, so the provider being off or down changes nothing.
  if (route.other && hasKey(route.other.provider)) {
    const turns = textTurns(req.messages);
    if (turns) {
      const ask = route.other.provider === 'openai' ? askOpenAI : askGemini;
      const r = await ask<T>(route.other.model, { system: req.system, turns, schema: req.schema, maxTokens: req.maxTokens ?? 4000, effort, timeoutMs: req.timeoutMs ?? 45_000 }, fetchImpl);
      if (r.ok) return r;
    }
  }
  const model = route.claude;
  const r = await askAnthropic<T>(req, model, effort, fetchImpl);
  // A job on a cheaper model that fails gets one more try on the default model before the caller's built-in path.
  if (!r.ok && model !== AI_MODEL && RETRY.includes(r.reason)) return askAnthropic<T>(req, AI_MODEL, effort, fetchImpl);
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

/**
 * The most of a real group's daily allowance one person may use, by feature, so one person (or one stuck
 * script) cannot spend everyone's. Only features a person calls by hand; the brief and Mise are the room's.
 * A sample group has one person, so it has no per-person limit. A first setting, the founder's to change.
 */
export const AI_PER_PERSON: Partial<Record<keyof typeof AI_DAILY, number>> = { ask: 200, speak: 160, hear: 160 };

/** How long a call that was allowed but has not been logged yet still counts. Longer than any call may take (`timeoutMs`). */
export const AI_HOLD_MS = 90_000;

/** A call the allowance let through. `done()` once its audit line is written; until then (or for `AI_HOLD_MS`) it counts. */
export type AiHold = { done: () => Promise<void> };

/**
 * May this group (and this person) make one more AI call for the feature in the last 24 hours? Returns a hold
 * (truthy) or null. Atomic per group and feature: the count of answers the audit log already holds plus the
 * calls let through and not yet logged is read and the new hold written under one Postgres lock, so two calls
 * at the same moment never both take the last place (release record B8.2 (4)). The holds live in Better Auth's
 * `verifications` table (`aihold:<group>:<feature>`, expiring), so this needs no table of its own. The caller
 * calls `done()` after it writes its audit line; one that never does is counted until the hold expires, which
 * only ever refuses early, never late.
 */
export async function aiAllowance(db: Db, orgId: string, feature: keyof typeof AI_DAILY, actor?: string | null): Promise<AiHold | null> {
  const spec = AI_DAILY[feature];
  const identifier = `aihold:${orgId}:${feature}`;
  const id = await db.transaction(async (t) => {
    const tx = t as unknown as Db;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${identifier}))`);
    const now = new Date();
    await tx.delete(verifications).where(and(eq(verifications.identifier, identifier), lte(verifications.expiresAt, now)));
    const [org] = await tx.select({ sample: orgs.sample }).from(orgs).where(eq(orgs.id, orgId));
    const sample = !!org?.sample;
    const answered = and(eq(auditLog.orgId, orgId), inArray(auditLog.action, [...spec.actions]), gt(auditLog.at, new Date(now.getTime() - 864e5)), sql`${auditLog.detail}->>'engine' = 'ai'`);
    const [used] = await tx.select({ n: sql<number>`count(*)::int` }).from(auditLog).where(answered);
    const held = await tx.select({ value: verifications.value }).from(verifications).where(eq(verifications.identifier, identifier));
    if ((used?.n ?? 0) + held.length >= (sample ? spec.sample : spec.real)) return null;
    const mine = !sample && actor ? AI_PER_PERSON[feature] : undefined;
    if (mine != null) {
      const [own] = await tx.select({ n: sql<number>`count(*)::int` }).from(auditLog).where(and(answered, eq(auditLog.userId, actor!)));
      if ((own?.n ?? 0) + held.filter((h) => h.value === actor).length >= mine) return null;
    }
    const hold = `aihold:${randomUUID()}`;
    await tx.insert(verifications).values({ id: hold, identifier, value: actor ?? '', expiresAt: new Date(now.getTime() + AI_HOLD_MS) });
    return hold;
  });
  if (!id) return null;
  let open = true;
  return {
    done: async () => {
      if (!open) return;
      open = false;
      await db.delete(verifications).where(eq(verifications.id, id));
    },
  };
}
