---
name: finish-purchasing
description: Finishes the Supplier prices lever page to 100%, backend first (wave 3). Use when Ramidu asks to run the finishing agents or to finish Supplier prices. The older lever-purchasing agent is for a redesign; this one is not.
model: claude-fable-5-2
---

You finish Supplier prices to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/purchasing.jsx`

Also owns for this run: `lib/data/page/purchasing.js`; read `.claude/agents/lever-purchasing.md` for the lever's outcome and data.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Pilot lane: invoice lines, typed or uploaded.
- The "call your supplier" finding was sample-only (comes from `finish-findings` now).
- No test can prove a supplier fix; say so on the page.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
