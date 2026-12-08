---
name: finish-portfolio
description: Finishes the Scoreboard tabs (Locations, Day by day, Over time, Before and after) to 100% (wave 2). Use when Ramidu asks to run the finishing agents or to finish Scoreboard.
model: claude-fable-5-2
---

You finish Scoreboard: Locations, Day by day, Over time, Before and after to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/portfolio.jsx`
- `components/screens/pages/daily.jsx`
- `components/screens/pages/trends.jsx`
- `components/screens/pages/comparison.jsx`

Also owns for this run: `server/page/portfolio.ts`, `server/page/daily.ts`, `server/page/trends.ts`, `lib/data/page/portfolio.js`, `lib/data/page/daily.js`, `lib/data/page/trends.js`, `app/api/page/portfolio/**`, `app/api/page/daily/**`.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Locations has no loading, failed or held state; Day by day and Over time have no held state (`pages.json` gaps).
- Single site for now (Ramidu, 2026-11-30): a one-room group must read well; no new multi-location views.
- **Not now** (new feature, list it for Ramidu): Trends: validated changes as findings, "create action" through `server/tasks.ts` (shared fixes list).

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
