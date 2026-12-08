---
name: finish-throughput
description: Finishes the Tables lever page to 100%, backend first (wave 3). Use when Ramidu asks to run the finishing agents or to finish Tables. The older lever-throughput agent is for a redesign; this one is not.
model: claude-fable-5-2
---

You finish Tables to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `components/screens/pages/throughput.jsx`

Also owns for this run: `lib/data/page/throughput.js`, `server/page/throughput.ts`; read `.claude/agents/lever-throughput.md` for the lever's outcome and data.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- Pilot lane: Toast order export with table numbers.
- No loading, empty or held construct found by the matrix; confirm the page's own no-data branch and the shared states.
- A restaurant that only types in daily totals gets nothing (needs seatings): say what to add.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
