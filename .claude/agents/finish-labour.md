---
name: finish-labour
description: Finishes the Labor lever page to 100%, backend first (wave 3). Use when Ramidu asks to run the finishing agents or to finish Labor. The older lever-labour agent is for a redesign; this one is not.
model: claude-fable-5-2
---

You finish Labor to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/labour.jsx`

Also owns for this run: `lib/data/page/labour.js`; read `.claude/agents/lever-labour.md` for the lever's outcome and data.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Pilot lane: typed-in labor by day or Toast time entries, pay rules by state.
- Schedule trim findings were sample-only (`trim` specs); they come from `finish-findings` now.
- **Not now** (new feature, list it for Ramidu): B3.2c: a room with no register cannot run a labor test; decide with Ramidu which hand-typed figures should open it.
- The Levers math page reads a different hourly set (fixed by `finish-shared`; check the two agree).

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
