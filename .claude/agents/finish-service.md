---
name: finish-service
description: Finishes the Service page to 100%, backend first (wave 2). Use when Ramidu asks to run the finishing agents or to finish Service.
model: claude-fable-5-2
---

You finish Service to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/service.jsx`

Also owns for this run: `server/page/service.ts`, `server/page/staffing.ts`, `lib/data/page/service.js`, `app/api/page/service/**`, `app/api/page/staffing/**`.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- No failed-load state (`pages.json` gap): a failed load must say so with Try again, never a blank or "caught up".
- Service's Toast pull is kept in memory per server instance (B4.2); the call Today shows and the call Service shows must come from one stored snapshot.
- 7shifts has never run on a real account: the manual servers-per-hour path must carry the whole page.
- Open offer from the UX pass: the first ~2.6 s blank while Covercast computes on the main thread.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
