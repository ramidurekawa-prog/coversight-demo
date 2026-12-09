---
name: finish-channels
description: Finishes the Sales channels lever page to 100%, backend first (wave 3). Use when Ramidu asks to run the finishing agents or to finish Sales channels. The older lever-channels agent is for a redesign; this one is not.
model: claude-fable-5-2
---

You finish Sales channels to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/channels.jsx`

Also owns for this run: `lib/data/page/channels.js`; read `.claude/agents/lever-channels.md` for the lever's outcome and data.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Pilot lane: typed-in sales by channel, commissions and packaging.
- The "fix your delivery prices" finding was sample-only (comes from `finish-findings` now).
- No test can prove a channel change; say so on the page.
- No held state (`pages.json` gap).

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
