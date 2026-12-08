---
name: finish-meeting
description: Finishes the Weekly meeting page to 100%, backend first (wave 2). Use when Ramidu asks to run the finishing agents or to finish the Weekly meeting.
model: claude-fable-5-2
---

You finish Weekly meeting to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/meeting.jsx`

Also owns for this run: `server/page/meeting.ts`, `lib/data/page/meeting.js`, `app/api/page/meeting/**`.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Blocks a paid pilot today: the agenda comes from the same findings list, so a real room's meeting was nearly empty. Use the findings `finish-findings` produces.
- Recap emails go through the outbox and send only once mail is set (Ramidu's setup); the page must say plainly when mail is off.
- Founder questions in the release record (B4.4 a to j) are open: ask Ramidu in a small batch with a recommendation; don't decide them silently.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
