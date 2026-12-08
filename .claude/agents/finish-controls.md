---
name: finish-controls
description: Finishes the Giveaways lever page to 100%, backend first (wave 3). Use when Ramidu asks to run the finishing agents or to finish Giveaways. The older lever-controls agent is for a redesign; this one is not.
model: claude-fable-5-2
---

You finish Giveaways to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/controls.jsx`

Also owns for this run: `lib/data/page/controls.js`; read `.claude/agents/lever-controls.md` for the lever's outcome and data.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Pilot lane: Toast exceptions (voids, comps, discounts).
- The "who to talk to" finding was sample-only (comes from `finish-findings` now).
- Only one test file names the page; no held state.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
