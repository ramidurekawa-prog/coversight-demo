# Which AI model does which job

Every AI call goes through `askClaude()` (`server/ai/claude.ts`) with a `job`.
The job picks its model and effort in one table, `AI_JOBS` in
`server/ai/models.ts`. The comparison behind it (prices, public scores,
measured request sizes, monthly cost per restaurant) is the doc
"Which AI model for each Coversight job" (Dec 17, 2026).

| Job | Model | Effort | Why |
| --- | --- | --- | --- |
| `sous.ask` Sous answers | `claude-opus-5-5` | low | Most-read AI answer |
| `sous.talk` Sous conversations | `claude-opus-5-5` | low | Same reader and records |
| `sous.brief` Morning brief | `claude-opus-5-5` | low | First thing an owner reads |
| `extract` Photo or PDF into rows | `claude-opus-5-5` | medium | Rows become the restaurant's figures |
| `staff.coach` Staff coach | `claude-opus-5-5` | low | Talks about a real person |
| `mise.read` Mise's read | `claude-fable-5-2` (`BRAIN_MODEL`) | medium | The brain model |
| `speak` Say it | `claude-sonnet-5-5` | low | Mechanical; every figure held to the words |
| `agents.ask` Crew copilot | `claude-sonnet-5-5` | low | Re-words fixed facts; figures checked by line |
| `sous.reply` Reading a typed reply | `claude-haiku-5-5` | low | A pick from 2 to 4 offered answers |

Rules:

- Accuracy and honesty come before price. A job moves to a cheaper model only
  when `tests/ai-eval.test.ts` shows that model keeps (passes every figure
  check) at least as many replies as the current one.
- A job on a cheaper Claude model that fails (busy, down, unreadable) gets one
  more try on `AI_MODEL` (Opus 5.5) before the caller's built-in path.
- Any job can be pointed elsewhere with `AI_MODEL_<JOB>` (`sous.ask` reads
  `AI_MODEL_SOUS_ASK`): a Claude id, `openai:<model>` or `google:<model>`.
  OpenAI and Google are placeholders: they run only while that setting and
  their key (`OPENAI_API_KEY`, `GEMINI_API_KEY`) are both set, only for text
  jobs (a photo or PDF stays on Claude), and any failure, a refusal included,
  runs the job on its Claude model. Adding one sends restaurant records to
  another company: check the privacy terms first.
- Every AI reply is still checked by its caller (`numbersOk`, `sourcedOk`,
  `holdToWords`, ...) whatever model wrote it.
- A new AI job is a new entry in `AI_JOBS` and `job:` on its call.

Speech to text for Say it is not routed here: today it is the browser's;
server hearing lives with PR 169.

## The eval

`AI_EVAL=1 ANTHROPIC_API_KEY=... pnpm vitest run tests/ai-eval.test.ts` runs
Sous answers (3 rooms x 8 questions), Say it (4 sentences) and the crew
copilot (3 questions) through each candidate (`AI_EVAL_MODELS`, default the
three current Claude models plus OpenAI/Google when their keys are set) and
prints kept rate, median time and tokens per model. It calls the real APIs
and costs money; it is skipped otherwise.
