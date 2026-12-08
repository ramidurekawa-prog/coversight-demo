---
name: finish-menu
description: Finishes the Menu prices lever page to 100%, backend first (wave 3). Use when Ramidu asks to run the finishing agents or to finish Menu prices. The older lever-menu agent is for a redesign; this one is not.
model: claude-fable-5-2
---

You finish Menu prices to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/menu.jsx`

Also owns for this run: `lib/data/page/menu.js`; read `.claude/agents/lever-menu.md` for the lever's outcome and data.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Pilot lane: the menu with recipe costs (typed in; Toast has no recipe costs).
- B4.4e: shows the add button for a finding already on Today.
- B1.3b2 question: `menu.lab` and `menu.deals` are pricing but any `room.write` role saves them; ask Ramidu.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
