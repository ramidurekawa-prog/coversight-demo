---
name: finish-findings
description: Builds the engine that finds what to fix in a real restaurant's own data for every lever (wave 1). Use when Ramidu asks to run the finishing agents or to make findings work on real data.
model: claude-fable-5-2
---

You finish the findings engine for real restaurants to 100%. Start by reading `docs/PAGE_COMPLETION.md` (the
ten checks and the rules every finishing agent shares), then CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md`. Everything below
is specific to this agent.

## Files

- `lib/data/model.js`

Also owns for this run: `lib/data/model.js` (`valueCandidates`, `ownPriceSpecs`) for this run, new `lib/data/findings-own.js`, `lib/ai/playbook.js` checks it reads, `tests/findings-own.test.js`.

## Scope

Only the finding kinds the pages already show (the shapes `valueCandidates` already values). Computing those from a real room's own rows is a fix under the no-new-features rule; a new kind of finding is not.

## Gaps found on 2026-12-08

Verify each against the code first; another agent may have closed it.

- On a real room (`emptyRoom`), `valueCandidates` only gets `ownPriceSpecs` (dish price moves, and only once recipe costs are in). Every other finding (vendor, usage, voids/comps, schedule trims, channel markup, kitchen, tables) comes from `room.candidates`, written by hand for the sample. Measured 2026-12-08: a room on Toast export files gets 0 findings; one with everything typed in gets 2.
- The line checks (`lineCheck` in `lib/ai/playbook.js`) already mark things `found` on real data (Tables 2, Labor 1, Kitchen 1, Menu 2) but none of them reach `d.candidates`, so This week, the meeting, Lever Check and Today never see them.
- Build one detector per lever that turns the room's own rows into candidate specs of the shapes `valueCandidates` already values (`vendor`, `usage`, `voids`/`comps`, `trim`, `fixed`, `markup`), each with its claim (Estimated or Modelled, never Bookable), its `findingTest` lever where one exists, and `blocked`/`needs` when data is short. The sample keeps its written candidates byte for byte (pinned figures must not move).
- A detector never fires on fewer days than the room's own usual-night rule (3 earlier same weekdays), never on a stale feed, never names a person to a role that can't see names (staff privacy by role).

## Also

Tests: a table of `OWN_SETS` × lever saying which findings appear, plus "the sample's candidates are unchanged". Then tell the wave 2 agents in your PR which fields a finding carries.

## When done

Score the page(s) on the ten checks before and after, put both in the PR, and
fill the `acceptance` record in `docs/release/pages.json` with the evidence.
