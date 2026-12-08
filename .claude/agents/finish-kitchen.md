---
name: finish-kitchen
description: Finishes the Kitchen speed lever page to 100%, backend first (wave 3). Use when Ramidu asks to run the finishing agents or to finish Kitchen speed. The older lever-kitchen agent is for a redesign; this one is not.
model: claude-fable-5-2
---

You finish Kitchen speed to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/kitchen.jsx`

Also owns for this run: `lib/data/page/kitchen.js`, `server/page/kitchen.ts`; read `.claude/agents/lever-kitchen.md` for the lever's outcome and data.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Pilot lane: Toast kitchen timings.
- No loading state (`pages.json` gap).
- No test can prove a kitchen change saved money; say so on the page.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
