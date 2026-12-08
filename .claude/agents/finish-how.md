---
name: finish-how
description: Finishes the How We Work page to 100% (wave 4). Use when Ramidu asks to run the finishing agents or to finish How We Work.
model: claude-fable-5-2
---

You finish How We Work to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/how.jsx`

Also owns for this run: nothing beyond its page files.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Covercast accuracy reads 182 days here and 91 days on Labor (B8.1a question): ask Ramidu which, then make both read one figure.
- B1.3b2: `how.jsx` should ask the one roles list.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
