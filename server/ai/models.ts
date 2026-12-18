// Which model does which AI job. One table, read by askClaude() in ./claude.ts.
//
// The defaults are the per-job picks from the model comparison (Dec 2026,
// docs/AI_MODELS.md): Claude everywhere, the strongest model where a person
// reads the answer or a misread costs money, a cheaper one where the job is
// mechanical and every figure is checked anyway. Accuracy beats price here.
//
// Any job can be pointed at another model with one environment setting,
// AI_MODEL_<JOB> (for example AI_MODEL_SOUS_ASK=openai:gpt-6.2-sol). Another
// provider is a placeholder that switches on only when its key is set
// (OPENAI_API_KEY, GEMINI_API_KEY); with no key, or when its call fails, the
// job runs on its Claude model as before. Keys are read from the environment
// and never logged, returned or stored.

/** The model every in-app AI call used before routing, and the last fallback for a job that fails on a cheaper model. */
export const AI_MODEL = 'claude-opus-5-5';
/** The model Mise, the restaurant's brain (server/ai/mise.ts), thinks with. One setting: change it here. */
export const BRAIN_MODEL = 'claude-fable-5-2';

export type Effort = 'low' | 'medium' | 'high';
export type Provider = 'anthropic' | 'openai' | 'google';

/** Every job that calls a language model, its Claude model and how hard it thinks. */
export const AI_JOBS = {
  /** Sous answers a typed question from the room's records (server/ai/sous.ts askSous). */
  'sous.ask': { model: AI_MODEL, effort: 'low', why: 'Most-read AI answer; the strongest model at this price.' },
  /** Sous re-words a consultant's built-in conversation turn (rewordTurn). */
  'sous.talk': { model: AI_MODEL, effort: 'low', why: 'Same reader and records as Sous answers.' },
  /** Sous reads a typed reply as one of 2 to 4 offered quick answers (readReply). */
  'sous.reply': { model: 'claude-haiku-5-5', effort: 'low', why: 'A pick from a fixed list, checked against its ids; the fastest model.' },
  /** The morning brief (writeBrief). */
  'sous.brief': { model: AI_MODEL, effort: 'low', why: 'The first thing an owner reads.' },
  /** Mise's nightly read of the room (server/ai/mise.ts). */
  'mise.read': { model: BRAIN_MODEL, effort: 'medium', why: 'The brain model, Ramidu’s choice.' },
  /** Say it: spoken or loose words into rows (server/speak.ts). */
  'speak': { model: 'claude-sonnet-5-5', effort: 'low', why: 'Mechanical copying of said figures; every figure is held to the words.' },
  /** A photo or PDF into rows (server/extract.ts). */
  'extract': { model: AI_MODEL, effort: 'medium', why: 'Rows become the figures the restaurant runs on.' },
  /** The Staff coach (server/page/staff.ts). */
  'staff.coach': { model: AI_MODEL, effort: 'low', why: 'Talks about a real person; care matters more than price.' },
  /** The crew copilot re-words its built-in answer (server/agents/service.ts). */
  'agents.ask': { model: 'claude-sonnet-5-5', effort: 'low', why: 'Re-words a fixed list of facts; every figure is checked by line.' },
} as const satisfies Record<string, { model: string; effort: Effort; why: string }>;

export type AiJob = keyof typeof AI_JOBS;

/** Each provider's key. Only its presence is ever read outside the call itself. */
const KEYS: Record<Provider, string> = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', google: 'GEMINI_API_KEY' };
export const hasKey = (p: Provider) => !!process.env[KEYS[p]];
export const keyFor = (p: Provider) => process.env[KEYS[p]] ?? '';

/** The setting that overrides a job's model: 'sous.ask' reads AI_MODEL_SOUS_ASK. */
export const overrideName = (job: AiJob) => `AI_MODEL_${job.replace(/[^a-z0-9]+/gi, '_').toUpperCase()}`;

const MODEL_ID = /^[a-z0-9][a-z0-9.\-]{1,63}$/i;

/** Reads 'openai:gpt-6.2-sol', 'google:gemini-3.8-flash' or a bare Claude id. Anything else is ignored. */
export function parseModel(raw: string | undefined | null): { provider: Provider; model: string } | null {
  const v = String(raw ?? '').trim();
  if (!v) return null;
  const [head, ...rest] = v.split(':');
  const provider = (rest.length ? head.toLowerCase() : 'anthropic') as Provider;
  const model = rest.length ? rest.join(':') : head;
  if (!(provider in KEYS) || !MODEL_ID.test(model)) return null;
  if (provider === 'anthropic' && !model.startsWith('claude-')) return null;
  return { provider, model };
}

export type Route = {
  job: AiJob;
  effort: Effort;
  /** The Claude model the job runs on (an Anthropic override replaces the default). */
  claude: string;
  /** Another provider's model, tried first only while its key is set. */
  other: { provider: Exclude<Provider, 'anthropic'>; model: string } | null;
};

/** Where a job runs right now. */
export function routeFor(job: AiJob): Route {
  const spec = AI_JOBS[job];
  const o = parseModel(process.env[overrideName(job)]);
  if (o && o.provider === 'anthropic') return { job, effort: spec.effort, claude: o.model, other: null };
  return { job, effort: spec.effort, claude: spec.model, other: o && o.provider !== 'anthropic' ? { provider: o.provider, model: o.model } : null };
}

/** True when the job can reach a model: its other provider's key, or Anthropic's. */
export function jobConfigured(job: AiJob): boolean {
  const r = routeFor(job);
  return hasKey('anthropic') || (!!r.other && hasKey(r.other.provider));
}

/** The model a job will most likely answer with now, for display: the other provider when its key is set. */
export function modelFor(job: AiJob): string {
  const r = routeFor(job);
  return r.other && hasKey(r.other.provider) ? `${r.other.provider}:${r.other.model}` : r.claude;
}

/** Every job, its model now and why it has it: what an admin screen or a report shows. No key is read but its presence. */
export function aiRoutes() {
  return (Object.keys(AI_JOBS) as AiJob[]).map((job) => {
    const r = routeFor(job);
    return { job, model: modelFor(job), claude: r.claude, effort: r.effort, other: r.other, why: AI_JOBS[job].why, setting: overrideName(job) };
  });
}
