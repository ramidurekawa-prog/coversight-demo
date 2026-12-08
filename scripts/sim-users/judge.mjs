// The screenshot judge: a restaurant person looks at a screen and says what
// they understood, what confused them and what they would fix. With
// ANTHROPIC_API_KEY set and --judge, claude-opus-5-5 judges each picture (the
// same model and call shape as the app's own AI, server/ai/claude.ts). With no
// key nothing is sent anywhere: the run writes judge-pack.json (the pictures,
// the prompt and the answer format) so a Claude Code session can judge the
// same pictures and save judgments.json in the same format
// (.claude/agents/sim-user-tester.md says how).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import Anthropic from '@anthropic-ai/sdk';

import { DEVICES, PERSONAS } from './personas.mjs';
import { TASKS } from './tasks.mjs';

export const MODEL = 'claude-opus-5-5';

export const RULES = [
  'An 8-year-old should understand everything on the screen: everyday words, no jargon.',
  'Visuals over text: clearly labeled charts, bars and colors instead of blocks of words and numbers; one number per item; detail behind a tap.',
  'The page answers first: the headline says what is happening, and there is one clear next step (one filled main button).',
  'Fixes happen on the page itself; sending someone to another page to fix something is a flaw.',
  'Every dollar shows how sure it is (Estimated, Modeled, Proven...) with its mark; potential is never called saved.',
  'Positive or potentially positive things are green, real problems red, caution amber.',
  'People scan, do not read, and use two or three pages; they give up fast.',
];

export const JUDGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['understood_in_5_seconds', 'what_i_think_this_screen_is', 'what_i_would_press_next', 'scores', 'issues', 'best_thing'],
  properties: {
    understood_in_5_seconds: { type: 'boolean' },
    what_i_think_this_screen_is: { type: 'string', description: 'One sentence, in the person\'s own words.' },
    what_i_would_press_next: { type: 'string', description: 'The exact label they would press, or "nothing".' },
    scores: {
      type: 'object',
      additionalProperties: false,
      required: ['layout', 'clarity', 'visuals', 'wording', 'ease'],
      properties: {
        layout: { type: 'integer', description: '1 (bad) to 5 (great)' },
        clarity: { type: 'integer', description: '1 to 5: do I know what is happening and what to do' },
        visuals: { type: 'integer', description: '1 to 5: charts, color, emphasis, polish' },
        wording: { type: 'integer', description: '1 to 5: plain, short, no jargon' },
        ease: { type: 'integer', description: '1 to 5: easy to act on with this device' },
      },
    },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['area', 'severity', 'problem', 'quote', 'fix'],
        properties: {
          area: { type: 'string', enum: ['layout', 'visuals', 'wording', 'navigation', 'understanding', 'accessibility'] },
          severity: { type: 'string', enum: ['blocker', 'major', 'minor', 'polish'] },
          problem: { type: 'string', description: 'What goes wrong for this person, one sentence.' },
          quote: { type: 'string', description: 'The exact words on screen this is about, or empty.' },
          fix: { type: 'string', description: 'A concrete change, one sentence.' },
        },
      },
    },
    best_thing: { type: 'string', description: 'What works well on this screen, one sentence.' },
  },
};

export function judgeSystem() {
  return [
    'You are playing a real restaurant person testing a restaurant operations app called Coversight, looking at one screenshot of it.',
    'Stay in character: react the way this person would in the moment, not like a designer. Only talk about what is visible in the picture. Quote on-screen words exactly. Never invent numbers.',
    'Judge the screen against these product rules:',
    ...RULES.map((r) => `- ${r}`),
    'List at most 6 issues, most important first. Severity: blocker = this person cannot do their task; major = slows or misleads them; minor = annoying; polish = looks unfinished.',
  ].join('\n');
}

export function judgePrompt(item) {
  const p = PERSONAS.find((x) => x.id === item.persona);
  const t = item.task ? TASKS.find((x) => x.id === item.task) : null;
  return [
    `You are ${p.name}. ${p.voice}`,
    `Device: ${DEVICES[item.device].label}. Screen: the "${item.page}" page${item.stuck ? ', where you got stuck and gave up' : ''}.`,
    t ? `You came here to: ${t.goal}` : 'You opened this page to see how things are going.',
    `Measured on this screen: ${item.facts}`,
    'Look at the screenshot and answer in the required JSON format.',
  ].join('\n');
}

function pickPersona(device, role) {
  return (PERSONAS.find((p) => p.role === role && p.device === device) || PERSONAS.find((p) => p.role === role && (p.alsoOn || []).includes(device)) || PERSONAS.find((p) => p.role === role)).id;
}

/** Which pictures to judge: every page seen on a phone and on a desktop (most-visited first), then where people got stuck most. */
export function chooseItems(pages, results, max) {
  const visits = new Map();
  for (const r of results) for (const p of r.path) visits.set(p, (visits.get(p) || 0) + 1);
  const touch = (d) => DEVICES[d].hasTouch;
  const byPage = new Map();
  for (const a of pages) {
    const k = `${a.page}|${touch(a.device) ? 'touch' : 'desk'}`;
    if (!byPage.has(k) || a.role === 'owner') byPage.set(k, a);
  }
  const screens = [...byPage.values()].sort((a, b) => (visits.get(b.page) || 0) - (visits.get(a.page) || 0)).map((a) => ({
    kind: 'screen', page: a.page, device: a.device, role: a.role, shot: a.shot, persona: pickPersona(a.device, a.role),
    facts: `${a.wordsFirstScreen} words and ${a.numbersFirstScreen} numbers on the first screen, ${a.screens} screens long, ${a.primaryFirstScreen} filled main buttons in view.`,
  }));
  const stuckCount = new Map();
  for (const r of results.filter((x) => !x.success && x.stuckShot)) {
    const k = `${r.task}|${r.path[r.path.length - 1]}`;
    if (!stuckCount.has(k)) stuckCount.set(k, { n: 0, r });
    stuckCount.get(k).n++;
  }
  const stuck = [...stuckCount.values()].sort((a, b) => b.n - a.n).slice(0, Math.ceil(max / 4)).map(({ n, r }) => ({
    kind: 'stuck', page: r.path[r.path.length - 1], device: r.device, role: r.role, shot: r.stuckShot, persona: r.persona, task: r.task, stuck: true,
    facts: `${n} simulated people got stuck here on this task. Their last steps: ${r.steps.slice(-3).map((s) => s.did).join('; ')}.`,
  }));
  const screensMax = max - stuck.length;
  return [...screens.slice(0, screensMax), ...stuck];
}

async function askJudge(client, out, item) {
  const data = readFileSync(join(out, item.shot)).toString('base64');
  const res = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: [{ type: 'text', text: judgeSystem(), cache_control: { type: 'ephemeral' } }],
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: JUDGE_SCHEMA } },
    messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }, { type: 'text', text: judgePrompt(item) }] }],
  });
  if (res.stop_reason === 'refusal') return null;
  const text = res.content.find((b) => b.type === 'text')?.text;
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

/**
 * Judge the run's pictures. Writes judge-pack.json always; judgments.json when the model judged them.
 * A judgments.json already in the folder (written by a Claude Code session) is kept.
 */
export async function judgeAll({ out, pages, results, enabled, max }) {
  const items = chooseItems(pages, results, max).map((it, i) => ({ id: `j${i + 1}`, ...it }));
  writeFileSync(join(out, 'judge-pack.json'), JSON.stringify({ model: MODEL, system: judgeSystem(), schema: JUDGE_SCHEMA, items: items.map((it) => ({ ...it, prompt: judgePrompt(it) })) }, null, 1));
  if (existsSync(join(out, 'judgments.json'))) return;
  if (!enabled) { console.log(`Screenshot judge off: ${items.length} pictures listed in judge-pack.json (run with --judge and ANTHROPIC_API_KEY, or let the sim-user-tester agent judge them).`); return; }
  if (!process.env.ANTHROPIC_API_KEY) { console.log('Screenshot judge skipped: ANTHROPIC_API_KEY is not set. judge-pack.json lists the pictures.'); return; }
  const client = new Anthropic({ maxRetries: 2, timeout: 120_000 });
  const judged = [];
  let i = 0;
  const work = async () => {
    for (let it = items[i++]; it; it = items[i++]) {
      try {
        const j = await askJudge(client, out, it);
        if (j) judged.push({ ...it, by: MODEL, ...j });
      } catch (e) {
        if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) { console.log('Screenshot judge: the API key was refused.'); i = items.length; return; }
        console.log(`Screenshot judge: ${it.id} failed (${e instanceof Anthropic.APIError ? e.status : 'network'}).`);
      }
    }
  };
  await Promise.all([work(), work(), work()]);
  writeFileSync(join(out, 'judgments.json'), JSON.stringify(judged, null, 1));
  console.log(`Screenshot judge: ${judged.length} of ${items.length} pictures judged by ${MODEL}.`);
}

const NAV_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'index', 'thought', 'confused_by'],
  properties: {
    action: { type: 'string', enum: ['press', 'scroll', 'back', 'give_up'] },
    index: { type: 'integer', description: 'The number of the control to press, or -1.' },
    thought: { type: 'string', description: 'What goes through your head, in a few words.' },
    confused_by: { type: 'string', description: 'Exact on-screen words that confused you, or empty.' },
  },
};

/** --llm-nav: the model, in character, picks each press from what is on the screen. */
export function llmNavigator() {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('--llm-nav needs ANTHROPIC_API_KEY.');
  const client = new Anthropic({ maxRetries: 2, timeout: 60_000 });
  return async ({ page, state, task, persona, memory, device }) => {
    const shot = (await page.screenshot()).toString('base64');
    const list = state.controls.filter((c) => c.view && c.name).slice(0, 80);
    const text = [
      `You are ${persona.name}. ${persona.voice}`,
      `On a ${DEVICES[device].label}. Your goal: ${task.goal}`,
      `You have pressed or scrolled ${memory.path.length} times so far; you give up after ${persona.patience}.`,
      'Things you can press on this screen:',
      ...list.map((c, i) => `${i}. "${c.name.slice(0, 70)}"`),
      'Choose what you would really do next, in character. Answer in the JSON format.',
    ].join('\n');
    try {
      const res = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 1500,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: 'You are simulating a real, busy restaurant person using an app. Behave like them: scan, do not read everything, give up when lost.',
        output_config: { effort: 'low', format: { type: 'json_schema', schema: NAV_SCHEMA } },
        messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: shot } }, { type: 'text', text }] }],
      });
      const j = JSON.parse(res.content.find((b) => b.type === 'text')?.text || '{}');
      if (j.action === 'press' && list[j.index]) return { kind: 'click', control: list[j.index], score: 1, why: j.thought + (j.confused_by ? ` (confused by "${j.confused_by}")` : '') };
      if (j.action === 'scroll') return { kind: 'scroll' };
      if (j.action === 'back') return { kind: 'back' };
      return { kind: 'give-up', why: j.thought || 'gave up' };
    } catch {
      return { kind: 'give-up', why: 'model unavailable' };
    }
  };
}
