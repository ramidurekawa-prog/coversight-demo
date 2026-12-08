---
name: finish-week
description: Finishes This week, The plan and the finding page to 100%, backend first (wave 2). Use when Ramidu asks to run the finishing agents or to finish This week.
model: claude-fable-5-2
---

You finish This week, The plan and a finding to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/week.jsx`
- `components/screens/pages/plan.jsx`
- `components/screens/pages/finding.jsx`

Also owns for this run: `server/page/week.ts`, `lib/data/page/week.js`, `app/api/page/week/**`.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Blocks a paid pilot today: the plan is built from findings, and a real room only had dish price moves. Wire in the findings `finish-findings` produces, with honest empty and "needs data" states.
- B4.4c: a committed plan shows an emptied owner as a blank chip.
- The plan uses the default 8% price fence while Menu uses the room's saved fence (page-grades LEFT).
- The plan has no failed-load state; a finding has no held state (`pages.json` gaps).

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
