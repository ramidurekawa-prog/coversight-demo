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

`tests/ai-eval.test.ts` runs all nine jobs on a private copy of the sample
group through each candidate model, with the app's real prompts and checks:
Sous answers (3 rooms x 8 questions), the morning brief and Mise's read (each
room), a two-area conversation (7 turns), six typed replies with a known
meaning, Say it (4 sentences with known figures), a photo of a printed invoice
(`tests/fixtures/eval-invoice.png`, read twice), the Staff coach (each room)
and the crew copilot (4 questions). Per job and model it reports:

- **Kept**: the reply passed every check and was used (only when the candidate
  itself answered, never a fallback).
- **Right**, where there is a known answer: every figure said came back
  (Say it), every invoice line's quantity and price read exactly (photos), the
  typed reply read as the answer it means.
- Median time, tokens and dollars at list price.

A job moves to a cheaper model only if that model is no lower on Kept and
Right than the one it replaces.

Ways to run it:

- **GitHub**: the "AI eval" action (`.github/workflows/ai-eval.yml`, Run
  workflow). It reads `ANTHROPIC_API_KEY` (needed), `OPENAI_API_KEY` and
  `GEMINI_API_KEY` (optional) from the repository's Actions secrets and posts
  the table as the run's summary.
- **Locally**: `AI_EVAL=1 ANTHROPIC_API_KEY=... [AI_EVAL_MODELS=...] pnpm vitest
  run tests/ai-eval.test.ts`.
- **Dry run, no key and no cost**: `AI_EVAL=dry`. Every request is built and
  sized but answered "busy", so each job falls back to Coversight's own path.
  It proves the eval reaches every job and estimates a live run's cost
  (December 2026: about $4.04 Fable 5.2, $2.03 Opus 5.5, $1.01 Sonnet 5.5,
  $0.05 Haiku 5.5, $0.92 GPT-6.2 Sol, $0.34 Gemini 3.8 Flash; about $8.40 for
  all six, Estimated, images counted high).
