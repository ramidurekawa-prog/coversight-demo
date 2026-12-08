---
name: finish-summary
description: Finishes Lever Check, the hub for the levers, to 100% (wave 2). Use when Ramidu asks to run the finishing agents or to finish Lever Check.
model: claude-fable-5-2
---

You finish Lever Check to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/summary.jsx`

Also owns for this run: `lib/data/page/summary.js`.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Each lever's dollar value and "best fix" came from sample-only findings, so on real data most levers showed a reading and no fix. Use the findings `finish-findings` produces.
- B4.4e: Lever Check still shows the add button for a finding the meeting or the plan already put on Today (it looks only for its own id).

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
