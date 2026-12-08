---
name: finish-shared
description: Fixes the shared shell and cross-page items every page relies on (wave 1). Use when Ramidu asks to run the finishing agents or to fix shared page gaps.
model: claude-fable-5-2
---

You finish shared shell and cross-page fixes to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/shell.jsx`

Also owns for this run: `components/shell.jsx`, `components/screens/core.jsx`, `lib/data/queue.js`, `lib/data/levers.js`, `lib/pages.js` for this run.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Sidebar groups follow the demo role picker (`CV_ROLES[role].nav`) instead of the signed-in person's real role in a real group; page access already follows the real role. Make the groups follow `eng.viewer.role` for a real group.
- `lib/data/queue.js`: a card's minutes are `hours × 10`; a half-hour task reads 5 min. It should be `× 60`; check every caller and test.
- **Not now** (new feature, list it for Ramidu): No `calc` claim kind in `CV_CLAIM` (`core.jsx`) for figures that are plain arithmetic on the room's own rows.
- The Levers math page (`levers`, `lib/data/levers.js`) reads `levers.serviceHours`, a separate synthetic hourly set that disagrees with the Labor schedule. One schedule only (`numbers-accuracy`).
- Re-check the rest of MEMORY.md's "Shared fixes queued" list and close what is still open.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
