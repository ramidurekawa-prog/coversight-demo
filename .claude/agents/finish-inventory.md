---
name: finish-inventory
description: Finishes the Food & drink used lever page to 100%, backend first (wave 3). Use when Ramidu asks to run the finishing agents or to finish Food & drink used. The older lever-inventory agent is for a redesign; this one is not.
model: claude-fable-5-2
---

You finish Food & drink used to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/inventory.jsx`

Also owns for this run: `lib/data/page/inventory.js`; read `.claude/agents/lever-inventory.md` for the lever's outcome and data.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Pilot lane: inventory and bar counts.
- No tests of its own at all, no saved decisions and no held state (`pages.json` gaps).
- No test can prove a waste fix; say so on the page.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
