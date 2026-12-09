---
name: finish-staff
description: Finishes the Staff lever page to 100%, backend first (wave 3). Use when Ramidu asks to run the finishing agents or to finish Staff. The older lever-staff agent is for a redesign; this one is not.
model: claude-fable-5-2
---

You finish Staff to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/staff.jsx`

Also owns for this run: `lib/data/page/staff.js`, `server/page/staff.ts`; read `.claude/agents/lever-staff.md` for the lever's outcome and data.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Pilot lane: Toast export (employees, sales, voids, comps).
- No loading or held state (`pages.json` gaps).
- Staff privacy by role must hold on every new read.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
