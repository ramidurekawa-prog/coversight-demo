---
name: finish-today
description: Finishes Today (and Getting started, which opens from it) to 100%, backend first (wave 2). Use when Ramidu asks to run the finishing agents or to finish Today.
model: claude-fable-5-2
---

You finish Today and Getting started to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/today.jsx`
- `components/screens/pages/start.jsx`

Also owns for this run: `components/screens/tasks.jsx`, `server/tasks.ts`, `app/api/tasks/**`, `server/page/today.ts`, `lib/data/page/today.js`.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Apart from staffing and dish prices, a real room gets almost no "fix this" cards (its `room.queue` is empty and findings were sample-only). Read the findings `finish-findings` now produces.
- **Not now** (new feature, list it for Ramidu): Getting started (`start`) has no tests of its own; make it the checklist on Today (page-grades LEFT item) only if Ramidu agrees.
- **Not now** (new feature, list it for Ramidu): B4.3: approvals re-checked on server truth and held with "what to enter" when data is stale.
- Today's tonight tile and Service's call must stay one read (B4.2).

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
