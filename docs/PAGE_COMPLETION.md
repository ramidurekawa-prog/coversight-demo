# Finishing every page to 100%: the shared brief

Ramidu, 2026-12-08: "build agents to fix and fully build every page to 100%".
Every agent in `.claude/agents/finish-*.md` reads this file first. The agent
file adds what is specific to its page or engine. CLAUDE.md,
`docs/PAGE_THREADS.md` and `docs/release/RELEASE_RECORD.md` still apply in
full; where this file is stricter, follow this file.

The starting point is the page-by-page backend check of 2026-12-08 (main
`538d8a9`): 25 sidebar pages, 9 ready for a pilot, 12 working with gaps, 4
blocking a paid pilot (This week, Weekly meeting, Proof, Accountant). Summary:
https://claude.ai/artifact/9Ru2vacvWtLU23VqHoTfWf. Each agent file lists the
gaps that check found for its page; verify them against the code first, since
other work may have closed some.

## Scope: no new features

Ramidu, 2026-12-08 1:40 AM PT: "Ok no more features let's just perfect what we
have rn". A finishing agent fixes, makes accurate, draws missing states, adds
tests and walks pages signed in, on what already exists. It does not add a
capability, a page, a table, an integration or a kind of test. Making a figure
or finding the page already shows come from a real restaurant's own data,
instead of the sample's text, counts as a fix. Anything an agent file lists
that would be new (marked **Not now** below each agent's gaps) goes on a list
in the PR for Ramidu, unbuilt. When unsure, ask, don't build.

## Simulated-user findings

A simulated user test (2026-12-08) left 99 ranked findings, routed per agent in
`/mnt/project-files/sim-users/runs/2026-12-08-full/by-agent.md` (full report
`report.md` beside it). They are fixes, so they are in scope: each agent fixes
the findings under its own name, and a page does not reach 100 while one of
its major findings is open.

## What 100% means

A page is at 100 when all ten checks below pass, for a **real group** (one
made with `OWN_DATA_GROUPS=1`, built on `lib/data/empty.js`) as well as the
sample. Each check is 10 points. Record the score and its evidence in the
page's `acceptance` field in `docs/release/pages.json` (the only hand-kept
field; regenerate the rest with `node scripts/page-matrix.mjs`).

1. **Own numbers.** Every figure comes from the room's own data through
   `lib/data/model.js` and the page's reader in `lib/data/page/`. It works on
   both pilot lanes: typed-in or uploaded data (Data page) and Toast export
   files. A room with no data for this page shows the honest empty state
   (`components/screens/states.jsx`, `LeverGate`), never a sample figure,
   `$0` or "all clear". Test it with `tests/helpers/own-rooms.js` sets.
2. **Finds what to fix.** If the page suggests fixes, a real restaurant's own
   data produces them (the findings engine, `finish-findings`), not only the
   sample's written candidates. A page that suggests nothing says why.
3. **Saved on the server.** Every decision a person makes on the page is
   saved through `useSaved` with an `ACTION_KEYS` entry (schema, scope, class)
   or the page's own route, goes through `server/action-lock.ts`, and a stale
   save is refused with a reload, never last-save-wins.
4. **Acts once.** An action becomes one task through `createTask`
   (`server/tasks.ts`), with owner, date and history; nothing is sent,
   approved or changed by an agent. Approvals are re-checked on fresh data and
   held when a feed is stale.
5. **Right people only.** The page's permission is in `PAGE_ACCESS`
   (`lib/pages.js`) if it needs one; every control checks `can()`; every
   route it calls is in `docs/release/routes.json`, covered by
   `tests/route-matrix.test.ts` and `tests/route-writes.test.ts`. Staff
   privacy by role holds.
6. **Every state drawn.** Loading, empty, failed with Try again, held (last
   good data with its time) and denied, from `states.jsx`. Loading or failed
   is never shown as zero or "nothing to do". The matrix lists no state gap
   for the page.
7. **Proof is honest.** If the page's lever can be tested, a test can start
   from it (`server/proof.ts`), books only inside `windowState`, and its
   claim strength is shown with its icon. If it can't be tested yet, the page
   says so; nothing reads as saved before it is verified.
8. **Tested.** The page has its own tests: its reader (pure), its route(s)
   against PGlite, and a server render of each state
   (`tests/helpers/page-render.jsx`). `tests/page-matrix.test.js` passes and
   lists no test gap for the page.
9. **Walked signed in.** A real signed-in owner (and each role that may open
   it) has used the page end to end on a real group with a local database
   (PGlite or the container's PostgreSQL 16, never production or a preview
   link), at desktop and phone widths, with screenshots. Follow the
   `coversight-ux-pipeline` skill for this step.
10. **Same number everywhere.** Any figure the page shares with another page
    matches it (`tests/consistency.test.js`); pinned figures move only on
    purpose.

Design: do not redesign. Ramidu (2026-12-01): "we dont need pages
redesigned, i need the full backend to be built with the proper numbers".
Fix what the ten checks need inside the existing design system; anything
bigger goes to Ramidu as a question with a preview.

## The agents and the order they run

Shared fixes first, because most page gaps come from them. Every agent works inside the scope rule above.

| Wave | Agent | Covers |
|---|---|---|
| 1 | `finish-findings` | The findings engine for real data (every lever) |
| 1 | `finish-shared` | Shell and cross-page fixes |
| 1 | `finish-proof` | Proof, Tests running, ledger, packet; frozen plans and versioned results |
| 2 | `finish-today` | Today (and Getting started) |
| 2 | `finish-service` | Service |
| 2 | `finish-inputs` | Data: Add today, Connections, Connect your POS |
| 2 | `finish-week` | This week, The plan, a finding |
| 2 | `finish-portfolio` | Scoreboard: Locations, Day by day, Over time, Before and after |
| 2 | `finish-meeting` | Weekly meeting |
| 2 | `finish-summary` | Lever Check |
| 2 | `finish-home` | Home |
| 3 | `finish-throughput` | Tables |
| 3 | `finish-channels` | Sales channels |
| 3 | `finish-labour` | Labor |
| 3 | `finish-staff` | Staff |
| 3 | `finish-kitchen` | Kitchen speed |
| 3 | `finish-controls` | Giveaways |
| 3 | `finish-menu` | Menu prices |
| 3 | `finish-purchasing` | Supplier prices |
| 3 | `finish-inventory` | Food & drink used |
| 4 | `finish-accountant` | Accountant and Billing |
| 4 | `finish-how` | How We Work |
| 4 | `finish-team` | Settings: Team, Security, Limits & alerts, Autonomy, Consultants, Your data, Levers |
| last | `finish-acceptance` | Grades every page against the ten checks and fills `acceptance` |

A wave starts when the one before it has merged, so each agent builds on the
engines it needs. Agents in one wave own different files
(`docs/PAGE_THREADS.md`); an engine agent owns the shared file it names in its
agent file for the length of its run, and says so in its PR.

## Rules for every finishing agent

- One branch and one PR per agent. Rebase on `origin/main`, run `pnpm check`
  (full suites run on GitHub checks from the pushed branch), open the PR with
  `## Quick Understanding` first and `## Unattended-run uncertainties` last,
  and the page's score before and after. Never merge your own PR.
- No migration without Ramidu's go-ahead in the thread. Prefer `useSaved` or
  `room_data`. If one is needed, ask once with the reason and the table.
- Never touch production, a preview link, real customer data, Stripe or mail
  sending. Never put a secret in a log, screenshot or PR.
- Never type a figure; never borrow a sample figure for a real room; label
  every estimate.
- Plain owner language, US spelling, Ramidu's icon and colour rules
  (`DESIGN.md`, `components/kit.jsx` `MEANINGFUL`).
- When done, update `docs/release/RELEASE_RECORD.md` for any backlog item
  closed, and the progress tracker data in `/mnt/project-files/progress/`.
